/**
 * FLAC encoder — a JS port of Honeydew's `crates/audio/src/flac_writer.rs`
 * (github.com/daijro/honeydew). It writes a real `.flac` stream:
 *
 *   - "fLaC" + one STREAMINFO block (MD5 left unknown), then frames of 4096
 *     samples (the last one shorter), each inside FLAC's streamable subset
 *     (frame header carries sample rate and bit depth; LPC order ≤ 12, Rice
 *     partition order ≤ 8);
 *   - a stereo frame takes the cheapest of independent, left/side, right/side
 *     and mid/side;
 *   - each subframe is the cheapest of VERBATIM, the best FIXED order 0…4 and
 *     the best LPC order 1…12, with its residual in the cheapest Rice
 *     partitioning (each partition its own parameter or escape code; when a
 *     parameter passes 14 the 5-bit parameter method is used);
 *   - LPC is Levinson–Durbin on the f64 autocorrelation under a Tukey(0.5)
 *     window, coefficients quantized to 15 bits with the rounding error carried
 *     forward; residuals are computed from the integer coefficients, so the
 *     float math only steers the choice and never affects losslessness.
 *
 * Supports 16-bit and 24-bit PCM, 1–8 channels, any rate in 1…655350 Hz.
 * No dependencies; runs in the browser and in Node.
 */

const BLOCK = 4096;
const MAX_RICE = 30;
const MAX_LPC = 12;
const MAX_PARTITION = 8;
const PRECISION = 15;

const POW2 = new Array(57);
for (let i = 0; i <= 56; i++) POW2[i] = 2 ** i;

/** MSB-first bit sink (number-based: pending ≤ 7 after flush, acc < 2^31). */
class Bits {
  constructor() {
    this.out = [];
    this.acc = 0;
    this.pending = 0;
  }

  /** Low `bits` (0…24) of `value`. */
  putSmall(value, bits) {
    if (bits <= 0) return;
    const mod = POW2[bits];
    this.acc = this.acc * mod + (((value % mod) + mod) % mod);
    this.pending += bits;
    while (this.pending >= 8) {
      this.pending -= 8;
      const div = POW2[this.pending];
      const byte = Math.floor(this.acc / div) & 0xff;
      this.out.push(byte);
      this.acc -= byte * div;
    }
  }

  /** Low `bits` (≤ 56) of `value`. */
  put(value, bits) {
    if (bits <= 24) { this.putSmall(value, bits); return; }
    const hiBits = bits - 24;
    const div = POW2[24];
    const hi = Math.floor(value / div);
    const lo = value % div;
    this.put(hi, hiBits);
    this.putSmall(lo, 24);
  }

  /** `q` zeros then a one. */
  unary(q) {
    let n = q;
    while (n >= 24) { this.putSmall(0, 24); n -= 24; }
    this.putSmall(1, n + 1);
  }

  /** FLAC's UTF-8 style frame number (1…7 bytes, < 2^36). */
  utf8(n) {
    if (n < 0x80) { this.put(n, 8); return; }
    let len = 0;
    for (let l = 2; l <= 7; l++) {
      if (Math.floor(n / POW2[5 * l + 1]) === 0) { len = l; break; }
    }
    if (!len) throw new Error('FLAC frame number out of range');
    const first = ((0xff00 >> len) & 0xff) | Math.floor(n / POW2[6 * (len - 1)]);
    this.put(first, 8);
    for (let i = len - 2; i >= 0; i--) {
      this.put(0x80 | (Math.floor(n / POW2[6 * i]) % 64), 8);
    }
  }

  /** Bits written so far. */
  len() {
    return this.out.length * 8 + this.pending;
  }

  append(other) {
    for (const b of other.out) this.put(b, 8);
    if (other.pending > 0) this.put(other.acc, other.pending);
  }

  pad() {
    if (this.pending > 0) this.put(0, 8 - this.pending);
  }
}

/* ------------------------------- CRCs -------------------------------- */

function crc8(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xff) : ((crc << 1) & 0xff);
  }
  return crc;
}

const CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = (i << 8) & 0xffff;
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000) ? (((crc << 1) ^ 0x8005) & 0xffff) : ((crc << 1) & 0xffff);
    table[i] = crc;
  }
  return table;
})();

function crc16(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (((crc << 8) & 0xffff) ^ CRC16_TABLE[((crc >> 8) & 0xff) ^ bytes[i]]) & 0xffff;
  }
  return crc;
}

/* ------------------------------ helpers ------------------------------ */

function zigzag(r) {
  return (((r << 1) ^ (r >> 31)) >>> 0);
}

function ilog2Floor(n) {
  // Exact floor(log2(n)) for integers 0..2^53.
  if (n < 1) return 0;
  let k = Math.floor(Math.log2(n));
  while (POW2[k] > n) k -= 1;
  while (k < 55 && POW2[k + 1] <= n) k += 1;
  return k;
}

function roundHalfAway(x) {
  return x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5);
}

function putSigned(w, value, bits) {
  w.put(value < 0 ? value + POW2[bits] : value, bits);
}

/** How a residual block is entropy coded. */
// { kind: 'param', k } | { kind: 'escape', width }

/** The cheapest coding of `res` (never empty) in one partition and its size in bits, parameter field included. */
function ricePlan(res) {
  const n = res.length;
  let sumZ = 0;
  let width = 0;
  let quotients = 0;
  // Sum and zigzag widths in one pass; the exact quotient cost for a k is accumulated on demand.
  for (let i = 0; i < n; i++) {
    const r = res[i];
    if (r === 0) continue;
    const z = ((r << 1) ^ (r >> 31)) >>> 0;
    sumZ += z;
    quotients += z;
    const w = 33 - Math.clz32(z);
    if (w > width) width = w;
  }
  const mean = Math.floor(sumZ / n);
  // The cost is convex in k, so a walk downhill from log2(mean) finds the best of the 31 parameters in a few passes.
  let k = Math.min(MAX_RICE, ilog2Floor(mean));
  const costAt = (kk) => {
    let q = 0;
    for (let i = 0; i < n; i++) {
      const r = res[i];
      if (r !== 0) q += Math.floor((((r << 1) ^ (r >> 31)) >>> 0) / POW2[kk]);
    }
    return 4 + n * (kk + 1) + q;
  };
  let bestCost = costAt(k);
  let bestK = k;
  for (const step of [-1, 1]) {
    while (true) {
      const next = k + step;
      if (next < 0 || next > MAX_RICE) break;
      const c = costAt(next);
      if (c >= bestCost) break;
      k = next; bestCost = c; bestK = next;
    }
  }
  const escape = 4 + 5 + n * width;
  if (escape < bestCost) return { cost: escape, rice: { kind: 'escape', width } };
  return { cost: bestCost, rice: { kind: 'param', k: bestK } };
}

/** One step of FIXED prediction: `[x1-x0, x2-x1, …]`. */
function difference(res) {
  const out = new res.constructor(res.length - 1);
  for (let i = 1; i < res.length; i++) out[i - 1] = res[i] - res[i - 1];
  return out;
}

/** Rice-coding estimate (as if u >> k were u / 2^k), best of the 31 parameters from one sum. */
function riceEstimate(res) {
  const n = res.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const r = res[i];
    sum += ((r << 1) ^ (r >> 31)) >>> 0;
  }
  // Convex in k: walk downhill from log2(sum / n).
  let k = Math.min(MAX_RICE, ilog2Floor(Math.floor(sum / n)));
  const costAt = (kk) => 4 + n * (kk + 1) + Math.floor(sum / POW2[kk]);
  let best = costAt(k);
  for (let kk = k; kk > 0; kk--) {
    const c = costAt(kk - 1);
    if (c >= best) break;
    best = c;
  }
  for (let kk = k; kk < MAX_RICE; kk++) {
    const c = costAt(kk + 1);
    if (c >= best) break;
    best = c;
  }
  return best;
}

/** Split `res` into the first partition (short by the warm-up) then equal chunks of `len`. */
function partitionsList(res, first, len) {
  // Views only — no residual data is copied for each candidate partitioning.
  const view = res.subarray ? (a, b) => res.subarray(a, b) : (a, b) => res.slice(a, b);
  const out = [view(0, first)];
  for (let i = first; i < res.length; i += len) out.push(view(i, i + len));
  return out;
}

/** The Rice partitioning (order 0…8) by estimate, and each partition's exact plan. */
function partitioned(res, order) {
  const n = res.length + order;
  let bestCost = Infinity;
  let bestP = 0;
  let bestLen = 0;
  for (let p = 0; p <= MAX_PARTITION; p++) {
    const len = n >> p;
    if ((n & ((1 << p) - 1)) !== 0 || len <= order) break;
    let c = 0;
    for (const part of partitionsList(res, len - order, len)) c += riceEstimate(part);
    if (c < bestCost) { bestCost = c; bestP = p; bestLen = len; }
  }
  const plans = partitionsList(res, bestLen - order, bestLen).map((part) => ricePlan(part).rice);
  return { partitionOrder: bestP, plans };
}

/** Predictor weights of orders 1, 2 … from autocorrelation `r` (Levinson–Durbin), recent sample's first. */
function levinson(r) {
  let a = [];
  let err = r[0];
  const out = [];
  for (let i = 0; i < r.length - 1; i++) {
    if (!(err > 0)) break;
    let acc = 0;
    for (let j = 0; j < a.length; j++) acc += a[j] * r[i - j];
    const k = (r[i + 1] - acc) / err;
    const next = a.map((v, j) => v - k * a[a.length - 1 - j]);
    next.push(k);
    a = next;
    err *= 1 - k * k;
    out.push(a.slice());
  }
  return out;
}

function exponentOf(cmax) {
  // floor(log2(cmax)) read straight from the IEEE-754 exponent, as Rust's to_bits() >> 52 does.
  const buf = new ArrayBuffer(8);
  const f = new Float64Array(buf);
  const u = new BigUint64Array(buf);
  f[0] = cmax;
  return Number((u[0] >> 52n) & 0x7ffn) - 1023;
}

/** `a` as `precision`-bit integers and a right shift (0…15), each rounding error carried forward. */
function quantize(a, precision) {
  let cmax = 0;
  for (const c of a) { const v = Math.abs(c); if (v > cmax) cmax = v; }
  if (!(cmax > 0) || !Number.isFinite(cmax)) return null;
  const log2 = exponentOf(cmax);
  let shift = precision - 2 - log2;
  if (shift < 0) return null;
  if (shift > 15) shift = 15;
  const scale = POW2[shift];
  const max = POW2[precision - 1] - 1;
  const q = [];
  let carry = 0;
  for (const c of a) {
    carry += c * scale;
    let v = roundHalfAway(carry);
    if (v > max) v = max;
    if (v < -max - 1) v = -max - 1;
    carry -= v;
    q.push(v);
  }
  return { q, shift };
}

/** `x` after the warm-up minus its LPC prediction, as the decoder computes it. */
function lpcResidual(x, q, shift) {
  const order = q.length;
  const outLen = x.length - order;
  const res = new Int32Array(outLen);
  const shiftDiv = POW2[shift];
  for (let i = 0; i < outLen; i++) {
    let sum = 0;
    const base = order - 1 + i;
    for (let j = 0; j < order; j++) sum += q[j] * x[base - j];
    const pred = Math.floor(sum / shiftDiv);
    const r = x[order + i] - pred;
    if (!(r > -1073741824 && r < 1073741824)) return null;
    res[i] = r;
  }
  return res;
}

/** The best LPC predictor of order 1…12 for `x` by estimated cost, and its residual. */
function lpc(bits, x) {
  const n = x.length;
  const maxOrder = Math.min(MAX_LPC, n - 1);
  if (maxOrder < 1) return null;
  // Tukey(0.5): flat in the middle half, smoothstep taper over each outer quarter.
  const taper = Math.max(1, Math.floor(n / 4));
  const xw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = (Math.min(i, n - 1 - i) + 0.5) / taper;
    xw[i] = x[i] * (t < 1 ? t * t * (3 - 2 * t) : 1);
  }
  const r = new Array(maxOrder + 1);
  for (let lag = 0; lag <= maxOrder; lag++) {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += xw[i] * xw[i - lag];
    r[lag] = sum;
  }
  const orders = levinson(r);
  let best = null;
  for (const a of orders) {
    const qz = quantize(a, PRECISION);
    if (!qz) continue;
    const res = lpcResidual(x, qz.q, qz.shift);
    if (!res) continue;
    const cost = a.length * (bits + PRECISION) + 9 + riceEstimate(res);
    if (!best || cost < best.cost) {
      best = { cost, predictor: { kind: 'lpc', q: qz.q, precision: PRECISION, shift: qz.shift }, res };
    }
  }
  return best ? { predictor: best.predictor, res: best.res } : null;
}

/** The subframe coding `x` (1…4096 samples of `bits` each) with `predictor`, whose residual is `res`. */
function codedSubframe(bits, x, predictor, res) {
  const w = new Bits();
  const order = predictor.kind === 'fixed' ? predictor.order : predictor.q.length;
  const kind = predictor.kind === 'fixed'
    ? (0b001000 | predictor.order)
    : (0b100000 | (predictor.q.length - 1));
  w.put(kind << 1, 8); // pad, type, no wasted bits
  for (let i = 0; i < order; i++) putSigned(w, x[i], bits);
  if (predictor.kind === 'lpc') {
    w.put(predictor.precision - 1, 4);
    w.put(predictor.shift, 5);
    for (const c of predictor.q) putSigned(w, c, predictor.precision);
  }
  const { partitionOrder, plans } = partitioned(res, order);
  // Method 1 (5-bit parameters) only when a partition needs a parameter past method 0's 14.
  const field = plans.some((r) => r.kind === 'param' && r.k > 14) ? 5 : 4;
  w.put(field - 4, 2);
  w.put(partitionOrder, 4);
  const len = x.length >> partitionOrder;
  const parts = partitionsList(res, len - order, len);
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    const plan = plans[pi];
    if (plan.kind === 'param') {
      const k = plan.k;
      w.put(k, field);
      const remDiv = POW2[k];
      for (const r of part) {
        const u = zigzag(r);
        w.unary(Math.floor(u / remDiv));
        if (k > 0) w.put(u % remDiv, k);
      }
    } else {
      w.put(POW2[field] - 1, field);
      w.put(plan.width, 5);
      for (const r of part) putSigned(w, r, plan.width);
    }
  }
  return w;
}

/** The shortest subframe for `x`: best FIXED, best LPC, or VERBATIM (ties to the simpler coding). */
function subframe(bits, x) {
  let best = null;
  const consider = (cand) => { if (!best || cand.len() < best.len()) best = cand; };
  // FIXED orders 0…4 (the warm-up is counted in the estimated cost, the exact coded size decides).
  let fb = null;
  let res = x.slice();
  for (let order = 0; order <= Math.min(4, x.length - 1); order++) {
    if (order > 0) res = difference(res);
    const cost = order * bits + riceEstimate(res);
    if (!fb || cost < fb.cost) fb = { cost, order, res: res.slice() };
  }
  consider(codedSubframe(bits, x, { kind: 'fixed', order: fb.order }, fb.res));
  const lp = lpc(bits, x);
  if (lp) consider(codedSubframe(bits, x, lp.predictor, lp.res));
  // VERBATIM.
  const verbatim = new Bits();
  verbatim.put(0b00000010, 8); // pad, VERBATIM, no wasted bits
  for (const s of x) putSigned(verbatim, s, bits);
  consider(verbatim);
  return best;
}

/** Frame header sample-rate code + the escape value its width in bits. */
function rateCode(rate) {
  switch (rate) {
    case 88200: return [1, 0, 0];
    case 176400: return [2, 0, 0];
    case 192000: return [3, 0, 0];
    case 8000: return [4, 0, 0];
    case 16000: return [5, 0, 0];
    case 22050: return [6, 0, 0];
    case 24000: return [7, 0, 0];
    case 32000: return [8, 0, 0];
    case 44100: return [9, 0, 0];
    case 48000: return [10, 0, 0];
    case 96000: return [11, 0, 0];
    default: break;
  }
  if (rate % 1000 === 0 && rate / 1000 <= 255) return [12, rate / 1000, 8];
  if (rate <= 65535) return [13, rate, 16];
  if (rate % 10 === 0) return [14, rate / 10, 16];
  return [0, 0, 0];
}

/** One frame: `block` holds the quantized samples of every channel, all of one length (1…4096). */
function encodeFrame(number, rate, bits, block) {
  const n = block[0].length;
  const sizeCode = n === BLOCK ? 12 : (n <= 256 ? 6 : 7);
  let w = new Bits();
  w.put(0xfff8, 16); // sync, reserved, fixed block size
  w.put(sizeCode, 4);
  const [rcode, rvalue, rbits] = rateCode(rate);
  w.put(rcode, 4);

  // Independent channels, or for stereo the cheapest of L/S (8), R/S (9) and M/S (10).
  const subframes = block.map((x) => subframe(bits, x));
  let assignment = block.length - 1;
  if (block.length === 2) {
    const [l, r] = block;
    const sideArr = new Int32Array(n);
    const midArr = new Int32Array(n);
    for (let i = 0; i < n; i++) { sideArr[i] = l[i] - r[i]; midArr[i] = (l[i] + r[i]) >> 1; }
    const side = subframe(bits + 1, sideArr);
    const mid = subframe(bits, midArr);
    const [left, right] = subframes;
    const costs = [left.len() + right.len(), left.len() + side.len(), side.len() + right.len(), mid.len() + side.len()];
    let pick = 0;
    for (let i = 1; i < 4; i++) if (costs[i] < costs[pick]) pick = i;
    if (pick === 1) { assignment = 8; subframes[1] = side; }
    else if (pick === 2) { assignment = 9; subframes[0] = side; }
    else if (pick === 3) { assignment = 10; subframes.length = 0; subframes.push(mid, side); }
  }
  w.put(assignment, 4);
  w.put(bits === 16 ? 0b100 : 0b110, 3);
  w.put(0, 1);
  w.utf8(number);
  if (sizeCode === 6) w.put(n - 1, 8);
  else if (sizeCode === 7) w.put(n - 1, 16);
  if (rbits > 0) w.put(rvalue, rbits);
  const headerCrc = crc8(w.out);
  w.put(headerCrc, 8);
  for (const s of subframes) w.append(s);
  w.pad();
  const crc = crc16(w.out);
  w.put(crc, 16);
  return w.out;
}

function quantizeChannels(channels, bits) {
  const scale = POW2[bits - 1] - 1;
  const out = [];
  for (const ch of channels) {
    const q = new Int32Array(ch.length);
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i] * scale;
      let t = Number.isNaN(v) ? 0 : Math.trunc(v);
      if (t > scale) t = scale;
      else if (t < -scale) t = -scale;
      q[i] = t;
    }
    out.push(q);
  }
  return out;
}

/** VORBIS_COMMENT block data (little-endian lengths) for FLAC metadata. */
function vorbisComment(vendor, tags) {
  const enc = new TextEncoder();
  const vendorBytes = enc.encode(vendor);
  const chunks = [];
  const u32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  chunks.push(Uint8Array.from(u32(vendorBytes.length)), vendorBytes);
  chunks.push(Uint8Array.from(u32(tags.length)));
  for (const [key, value] of tags) {
    const b = enc.encode(`${String(key).toUpperCase()}=${value}`);
    chunks.push(Uint8Array.from(u32(b.length)), b);
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Encode Float32/Float64 PCM channels as a FLAC file.
 *
 * @param {ArrayLike<ArrayLike<number>>} channels 1…8 equal-length channels
 * @param {number} sampleRate 1…655350 Hz
 * @param {object} [opts]
 * @param {16|24} [opts.bitDepth=16]
 * @param {Array<[string,string]>} [opts.tags] optional Vorbis comment tags (TITLE, ARTIST …)
 * @returns {Uint8Array}
 */
export function encodeFlac(channels, sampleRate, { bitDepth = 16, tags = null } = {}) {
  const channelsIn = Array.from(channels || []);
  const rawRate = Number(sampleRate);
  const rate = Math.round(rawRate);
  const bits = Number(bitDepth) === 24 ? 24 : 16;
  if (!channelsIn.length || channelsIn.length > 8) throw new Error('FLAC supports 1…8 channels.');
  if (!Number.isFinite(rawRate) || !(rate >= 1 && rate <= 655350)) throw new Error('FLAC sample rate must be between 1 and 655350 Hz.');
  const n = Math.min(...channelsIn.map((c) => c.length));
  if (!n) throw new Error('There are no samples to encode.');
  const quantized = quantizeChannels(channelsIn.map((c) => c.subarray ? c.subarray(0, n) : Array.prototype.slice.call(c, 0, n)), bits);

  const body = [];
  let frames = 0;
  let blocks = 0;
  let smallest = Infinity;
  let largest = 0;
  for (let at = 0; at < n; at += BLOCK) {
    const take = Math.min(BLOCK, n - at);
    const block = quantized.map((q) => q.subarray(at, at + take));
    const bytes = encodeFrame(blocks, rate, bits, block);
    if (bytes.length < smallest) smallest = bytes.length;
    if (bytes.length > largest) largest = bytes.length;
    body.push(bytes);
    frames += take;
    blocks += 1;
  }
  if (!Number.isFinite(smallest)) smallest = 0;

  // STREAMINFO (34 bytes).
  const info = new Bits();
  info.put(BLOCK, 16);
  info.put(BLOCK, 16);
  info.put(smallest, 24);
  info.put(largest, 24);
  info.put(rate, 20);
  info.put(channelsIn.length - 1, 3);
  info.put(bits - 1, 5);
  info.put(frames, 36);
  for (let i = 0; i < 16; i++) info.put(0, 8); // MD5 unknown

  const comment = Array.isArray(tags) && tags.length ? vorbisComment('BandCraft Studio', tags) : null;
  const bodyLen = body.reduce((s, b) => s + b.length, 0);
  const commentLen = comment ? 4 + comment.length : 0;
  const out = new Uint8Array(4 + 4 + 34 + commentLen + bodyLen);
  let pos = 0;
  out.set([0x66, 0x4c, 0x61, 0x43], pos); pos += 4; // "fLaC"
  // STREAMINFO is the first metadata block: last flag only when no VORBIS_COMMENT follows.
  out[pos++] = comment ? 0x00 : 0x80;
  out[pos++] = 0x00; out[pos++] = 0x00; out[pos++] = 34;
  for (let i = 0; i < info.out.length; i++) out[pos++] = info.out[i];
  if (comment) {
    out[pos++] = 0x84; // last metadata block, type 4 (VORBIS_COMMENT)
    const len = comment.length;
    out[pos++] = (len >>> 16) & 0xff; out[pos++] = (len >>> 8) & 0xff; out[pos++] = len & 0xff;
    out.set(comment, pos); pos += len;
  }
  for (const b of body) { out.set(b, pos); pos += b.length; }
  return out;
}

export const FLAC_BLOCK_SIZE = BLOCK;
export const FLAC_BIT_DEPTHS = [16, 24];
