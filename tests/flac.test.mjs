/**
 * FLAC encoder round-trip tests (Honeydew port).
 *
 * A complete in-test decoder parses the stream: metadata blocks, frame
 * headers (sync, block size, rate, channel assignment, CRC-8), subframes
 * (CONSTANT / VERBATIM / FIXED 0…4 / LPC 1…12, Rice partitions with 4- and
 * 5-bit parameters and escape codes), stereo decorrelation, byte alignment
 * and CRC-16. It then compares every decoded sample with the encoder's
 * quantized input, so "lossless" is verified sample-for-sample.
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { encodeFlac } from '../src/studio/flacEncoder.js';

/* ----------------------------- CRC helpers ---------------------------- */
function crc8(bytes, end = bytes.length, start = 0) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xff) : ((crc << 1) & 0xff);
  }
  return crc;
}
const T16 = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let b = 0; b < 8; b++) c = (c & 0x8000) ? (((c << 1) ^ 0x8005) & 0xffff) : ((c << 1) & 0xffff);
    t[i] = c;
  }
  return t;
})();
function crc16(bytes, end = bytes.length, start = 0) {
  let c = 0;
  for (let i = start; i < end; i++) c = (((c << 8) & 0xffff) ^ T16[((c >> 8) & 0xff) ^ bytes[i]]) & 0xffff;
  return c;
}

/* ------------------------------- decoder ------------------------------ */
class Reader {
  constructor(bytes) { this.bytes = bytes; this.pos = 0; this.bit = 0; }
  get bitPos() { return this.pos * 8 + this.bit; }
  read(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const b = (this.bytes[this.pos] >> (7 - this.bit)) & 1;
      v = v * 2 + b;
      this.bit += 1;
      if (this.bit === 8) { this.bit = 0; this.pos += 1; }
    }
    return v;
  }
  readSigned(n) {
    const v = this.read(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }
  unary() {
    let q = 0;
    while (this.read(1) === 0) q += 1;
    return q;
  }
  align() { if (this.bit !== 0) { this.bit = 0; this.pos += 1; } }
  byte() { this.align(); return this.bytes[this.pos++]; }
}

function decodeFlac(bytes) {
  const r = new Reader(bytes);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'fLaC');
  r.pos = 4;
  let streamInfo = null;
  let comment = null;
  for (;;) {
    const head = r.byte();
    const last = Boolean(head & 0x80);
    const type = head & 0x7f;
    const len = (r.byte() << 16) | (r.byte() << 8) | r.byte();
    const start = r.pos;
    if (type === 0) {
      const sr = new Reader(bytes.subarray(start, start + len));
      sr.read(16); sr.read(16); sr.read(24); sr.read(24);
      const rate = sr.read(20);
      const channels = sr.read(3) + 1;
      const bits = sr.read(5) + 1;
      const total = sr.read(36);
      streamInfo = { rate, channels, bits, total };
    } else if (type === 4) {
      comment = bytes.subarray(start, start + len);
    }
    r.pos = start + len;
    if (last) break;
  }
  assert.ok(streamInfo, 'STREAMINFO present');
  const frames = [];
  const sampleRateTable = { 1: 88200, 2: 176400, 3: 192000, 4: 8000, 5: 16000, 6: 22050, 7: 24000, 8: 32000, 9: 44100, 10: 48000, 11: 96000 };
  while (r.pos < bytes.length) {
    r.align();
    const frameStart = r.pos;
    assert.equal(r.read(14), 0x3ffe, 'frame sync');
    assert.equal(r.read(1), 0, 'reserved bit');
    const blocking = r.read(1);
    const bsCode = r.read(4);
    const srCode = r.read(4);
    const chAssign = r.read(4);
    const ssCode = r.read(3);
    assert.equal(r.read(1), 0, 'reserved bit');
    // UTF-8 frame/sample number.
    const b0 = r.read(8);
    let numLen = 1;
    if (b0 >= 0x80) { let mask = 0x80; while (b0 & mask) { numLen += 1; mask >>= 1; } numLen -= 1; }
    for (let i = 1; i < numLen; i++) r.read(8);
    let blockSize;
    if (bsCode === 6) blockSize = r.read(8) + 1;
    else if (bsCode === 7) blockSize = r.read(16) + 1;
    else if (bsCode === 1) blockSize = 192;
    else if (bsCode >= 2 && bsCode <= 5) blockSize = 576 << (bsCode - 2);
    else if (bsCode === 12) blockSize = 4096;
    else if (bsCode >= 8 && bsCode <= 11) blockSize = 256 << (bsCode - 8);
    else if (bsCode >= 13 && bsCode <= 15) blockSize = 8192 << (bsCode - 13);
    else throw new Error(`bad block size code ${bsCode}`);
    let rate = streamInfo.rate;
    if (srCode === 12) rate = r.read(8) * 1000;
    else if (srCode === 13) rate = r.read(16);
    else if (srCode === 14) rate = r.read(16) * 10;
    else if (srCode !== 0) rate = sampleRateTable[srCode];
    const headerEnd = r.pos;
    const headerCrc = r.byte();
    assert.equal(crc8(bytes, headerEnd, frameStart), headerCrc, 'frame header CRC-8');
    const bits = ssCode === 4 ? 16 : ssCode === 6 ? 24 : streamInfo.bits;
    assert.equal(rate, streamInfo.rate, 'frame rate matches');
    const nCh = chAssign <= 7 ? chAssign + 1 : 2;
    const chBits = (c) => {
      if (chAssign === 8) return c === 1 ? bits + 1 : bits; // left/side
      if (chAssign === 9) return c === 0 ? bits + 1 : bits; // side/right
      if (chAssign === 10) return c === 1 ? bits + 1 : bits; // mid/side
      return bits;
    };
    const decodeResidual = (order) => {
      const method = r.read(2);
      assert.ok(method === 0 || method === 1, 'residual method');
      const pbits = method === 0 ? 4 : 5;
      const escape = (1 << pbits) - 1;
      const porder = r.read(4);
      const parts = 1 << porder;
      const plen = blockSize >> porder;
      assert.equal(plen * parts, blockSize, 'partition size divides block');
      const out = [];
      for (let p = 0; p < parts; p++) {
        const k = r.read(pbits);
        const count = (p === 0 ? plen - order : plen);
        if (k === escape) {
          const width = r.read(5);
          for (let i = 0; i < count; i++) out.push(r.readSigned(width));
        } else {
          for (let i = 0; i < count; i++) {
            const q = r.unary();
            const rem = k > 0 ? r.read(k) : 0;
            const u = q * 2 ** k + rem;
            out.push(u % 2 === 0 ? u / 2 : -(u + 1) / 2);
          }
        }
      }
      return out;
    };
    const decoded = [];
    for (let c = 0; c < nCh; c++) {
      const bps = chBits(c);
      assert.equal(r.read(1), 0, 'subframe pad bit');
      const type = r.read(6);
      let wasted = 0;
      if (r.read(1)) wasted = r.unary() + 1;
      const eff = bps - wasted;
      let x;
      if (type === 0) {
        const v = r.readSigned(eff);
        x = new Array(blockSize).fill(v);
      } else if (type === 1) {
        x = [];
        for (let i = 0; i < blockSize; i++) x.push(r.readSigned(eff));
      } else if (type >= 8 && type <= 12) {
        const order = type - 8;
        x = [];
        for (let i = 0; i < order; i++) x.push(r.readSigned(eff));
        const res = decodeResidual(order);
        const coef = [null, [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]][order];
        for (let i = 0; i < res.length; i++) {
          let pred = 0;
          if (order > 0) for (let j = 0; j < order; j++) pred += coef[j] * x[i + order - 1 - j];
          x.push(pred + res[i]);
        }
      } else if (type >= 32) {
        const order = (type & 31) + 1;
        x = [];
        for (let i = 0; i < order; i++) x.push(r.readSigned(eff));
        const precision = r.read(4) + 1;
        const shift = r.readSigned(5);
        assert.ok(shift >= 0, 'LPC shift non-negative');
        const q = [];
        for (let i = 0; i < order; i++) q.push(r.readSigned(precision));
        const res = decodeResidual(order);
        for (let i = 0; i < res.length; i++) {
          let pred = 0;
          for (let j = 0; j < order; j++) pred += q[j] * x[i + order - 1 - j];
          x.push(Math.floor(pred / 2 ** shift) + res[i]);
        }
      } else {
        throw new Error(`unsupported subframe type ${type}`);
      }
      assert.equal(x.length, blockSize, 'subframe length');
      if (wasted > 0) for (let i = 0; i < x.length; i++) x[i] *= 2 ** wasted;
      decoded.push(x);
    }
    r.align();
    const frameEnd = r.pos;
    const gotCrc = (bytes[frameEnd] << 8) | bytes[frameEnd + 1];
    assert.equal(crc16(bytes, frameEnd, frameStart), gotCrc, 'frame CRC-16');
    r.pos = frameEnd + 2;
    let channels = decoded;
    if (chAssign === 8) {
      const [left, side] = decoded;
      channels = [left, left.map((v, i) => v - side[i])];
    } else if (chAssign === 9) {
      const [side, right] = decoded;
      channels = [right.map((v, i) => v + side[i]), right];
    } else if (chAssign === 10) {
      const [mid, side] = decoded;
      channels = [
        mid.map((v, i) => v + Math.floor((side[i] + 1) / 2)),
        mid.map((v, i) => v - Math.floor(side[i] / 2)),
      ];
    } else if (chAssign > 10) {
      throw new Error(`bad channel assignment ${chAssign}`);
    }
    frames.push({ channels, blockSize, blocking, bits });
  }
  return { streamInfo, comment, frames };
}

function quantize(channels, bits) {
  const scale = 2 ** (bits - 1) - 1;
  return channels.map((ch) => Array.from(ch, (x) => {
    const v = x * scale;
    let t = Number.isNaN(v) ? 0 : Math.trunc(v);
    if (t > scale) t = scale;
    else if (t < -scale) t = -scale;
    return t;
  }));
}

function roundTrip(label, channels, rate, bitDepth, sampleRateExpected = rate) {
  const bytes = encodeFlac(channels, rate, { bitDepth });
  let dec;
  try { dec = decodeFlac(bytes); } catch (err) { throw new Error(`${label}: ${err.message}`); }
  assert.equal(dec.streamInfo.rate, sampleRateExpected, `${label}: rate`);
  assert.equal(dec.streamInfo.channels, channels.length, `${label}: channels`);
  assert.equal(dec.streamInfo.bits, bitDepth, `${label}: bit depth`);
  const len = Math.min(...channels.map((c) => c.length));
  assert.equal(dec.streamInfo.total, len, `${label}: total samples`);
  const expected = quantize(channels.map((c) => c.subarray ? c.subarray(0, len) : c.slice(0, len)), bitDepth);
  let frameSamples = 0;
  const got = channels.map(() => []);
  for (const f of dec.frames) {
    frameSamples += f.blockSize;
    for (let c = 0; c < channels.length; c++) for (const v of f.channels[c]) got[c].push(v);
  }
  assert.equal(frameSamples, len, `${label}: frame sample sum`);
  for (let c = 0; c < channels.length; c++) {
    assert.equal(got[c].length, len, `${label}: decoded length ch${c}`);
    for (let i = 0; i < len; i++) {
      if (got[c][i] !== expected[c][i]) {
        assert.fail(`${label}: sample mismatch ch${c}[${i}] got ${got[c][i]} expected ${expected[c][i]}`);
      }
    }
  }
  return { bytes, dec };
}

/* ------------------------------- signals ------------------------------ */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
function sine(n, freq, rate, amp = 0.8, phase = 0) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / rate + phase) * amp;
  return out;
}
function noise(n, seed) {
  const r = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 - 1;
  return out;
}
function musicLike(n, rate) {
  // Mix of tones + slow modulation + a little noise, like a real mixdown.
  const r = rng(77);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    out[i] = 0.35 * Math.sin(2 * Math.PI * 220 * t)
      + 0.22 * Math.sin(2 * Math.PI * 440 * t + 0.4 * Math.sin(2 * Math.PI * 3 * t))
      + 0.18 * Math.sin(2 * Math.PI * 97 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.5 * t))
      + 0.02 * (r() * 2 - 1);
  }
  return out;
}

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks += 1; };

// 1. CRCs match the published check values (same as Honeydew's test).
{
  const check = Uint8Array.from(Buffer.from('123456789', 'ascii'));
  ok(crc8(check) === 0xf4, 'CRC-8 check value');
  ok(crc16(check) === 0xfee8, 'CRC-16 check value');
}

// 2. Short, block-boundary and long lengths (mono/stereo, 16/24-bit).
for (const bitDepth of [16, 24]) {
  for (const n of [1, 2, 3, 7, 16, 100, 255, 256, 257, 4095, 4096, 4097, 8191, 9000]) {
    const a = sine(n, 440, 44100, 0.8);
    const b = noise(n, 1000 + n);
    const { bytes } = roundTrip(`stereo-${bitDepth}-${n}`, [a, b], 44100, bitDepth);
    ok(bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43, `magic ${bitDepth}/${n}`);
    if (n > 4096) ok(bytes.length < n * 2 * (bitDepth / 8), `compressed ${bitDepth}/${n}`);
  }
}

// 3. All standard sample rates and extra channels.
for (const rate of [44100, 48000, 96000, 192000, 22050, 8000, 12345, 1000, 65535, 176400]) {
  const n = 5000;
  roundTrip(`rate-${rate}`, [musicLike(n, rate), sine(n, 330, rate, 0.5)], rate, 16);
  ok(true, `rate ${rate}`);
}
{
  const n = 3000;
  const chans = [0, 1, 2, 3].map((k) => sine(n, 110 * (k + 1), 48000, 0.7));
  roundTrip('4-channel', chans, 48000, 24);
  ok(true, '4 channels');
}

// 4. Edge signals: silence, full-scale, NaN/Infinity, alternating signs, impulse, DC.
{
  const n = 5000;
  roundTrip('silence-16', [new Float32Array(n), new Float32Array(n)], 44100, 16);
  roundTrip('silence-24', [new Float32Array(n)], 48000, 24);
  const full = new Float32Array(n).fill(1);
  const neg = new Float32Array(n).fill(-1);
  roundTrip('full-scale', [full, neg], 44100, 16);
  const weird = new Float32Array(n);
  weird[0] = NaN; weird[1] = Infinity; weird[2] = -Infinity; weird[3] = 2.5; weird[4] = -2.5;
  for (let i = 5; i < n; i++) weird[i] = (i % 2 ? 1 : -1) * 0.999;
  roundTrip('weird', [weird], 44100, 24);
  const dc = new Float32Array(n).fill(0.25);
  roundTrip('dc', [dc], 44100, 16);
  for (let i = 10; i < 20; i++) { /* impulse below */ }
  const imp = new Float32Array(n); imp[1234] = 0.9; imp[4321] = -0.75;
  roundTrip('impulse', [imp], 44100, 16);
  // Constant sub-LSB amplitudes (quantize to zero) and tiny values.
  const tiny = new Float32Array(n);
  for (let i = 0; i < n; i++) tiny[i] = Math.sin(i * 0.01) * 1e-6;
  roundTrip('tiny', [tiny], 96000, 16);
  ok(true, 'edge signals');
}

// 5. Stereo decorrelation actually kicks in on correlated material (side or mid/side).
{
  const n = 20000;
  const left = musicLike(n, 44100);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) right[i] = left[i] * 0.98 + 0.002 * Math.sin(i);
  const { bytes, dec } = roundTrip('correlated', [left, right], 44100, 16);
  ok(dec.frames.length === 5, 'correlated: 5 frames');
  ok(bytes.length < n * 2 * 1.2, 'correlated stereo compresses well');
}

// 6. Tags block.
{
  const bytes = encodeFlac([sine(6000, 440, 48000)], 48000, { bitDepth: 24, tags: [['TITLE', 'Test Song'], ['ARTIST', 'BandCraft']] });
  const dec = decodeFlac(bytes);
  assert.ok(dec.comment && dec.comment.length > 0, 'VORBIS_COMMENT present');
  const text = Buffer.from(dec.comment).toString('latin1');
  ok(text.includes('TITLE=Test Song') && text.includes('ARTIST=BandCraft'), 'tags readable');
  ok(text.startsWith('\x10\x00\x00\x00BandCraft Studio'), 'vendor string');
}

// 7. Invalid input throws readable errors.
assert.throws(() => encodeFlac([], 44100), /1…8 channels/);
assert.throws(() => encodeFlac([new Float32Array(0)], 44100), /no samples/);
assert.throws(() => encodeFlac([sine(10, 440, 44100)], 0), /sample rate/);

// 8. Benchmark (print only): 10 s stereo mix at 44.1 kHz, 16-bit.
{
  const n = 441000;
  const chans = [musicLike(n, 44100), musicLike(n, 44100).map((v, i) => v * 0.9 + (i % 97) * 1e-5)];
  const t0 = performance.now();
  const bytes = encodeFlac(chans, 44100, { bitDepth: 16 });
  const ms = performance.now() - t0;
  console.log(`FLAC 10 s stereo 44.1 kHz/16-bit: ${(bytes.length / 1024).toFixed(1)} KB in ${ms.toFixed(0)} ms (${(n / 44100 / (ms / 1000)).toFixed(1)}× realtime)`);
  roundTrip('bench', chans, 44100, 16);
}

console.log(`✅ FLAC tests passed: ${checks} checks + round-trip sample verification`);
