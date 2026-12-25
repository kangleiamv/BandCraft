/**
 * Pure-typed-array audio DSP + container encoders used by the studio's
 * offline tools (bounce formats, normalize, auto-split, time stretch, pitch).
 * Runs in browsers and Node (tests) without Web Audio.
 */
const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(Number(v)) ? Number(v) : a));

/* ------------------------------------------------------------------ */
/* Mono/stereo helpers                                                 */
/* ------------------------------------------------------------------ */

export function toMono(channels) {
  const ch = Array.isArray(channels) && channels.length ? channels : [new Float32Array(0)];
  if (ch.length === 1) return ch[0];
  const len = ch[0].length;
  const out = new Float32Array(len);
  for (let c = 0; c < ch.length; c++) {
    const d = ch[c];
    for (let i = 0; i < len; i++) out[i] += d[i] / ch.length;
  }
  return out;
}

export function sliceChannels(channels, start, end) {
  const s = Math.max(0, Math.floor(start));
  const e = Math.max(s, Math.min(channels[0]?.length || 0, Math.floor(end)));
  return channels.map((d) => d.slice(s, e));
}

/** Peak-normalize helper: returns the linear gain that lifts the peak to `targetDb` (-1 dBFS default). */
export function normalizeGain(channels, targetDb = -1) {
  const target = Math.pow(10, targetDb / 20);
  let peak = 0;
  for (const d of channels || []) {
    for (let i = 0; i < d.length; i++) {
      const v = d[i] < 0 ? -d[i] : d[i];
      if (v > peak) peak = v;
    }
  }
  if (peak < 1e-6) return { gain: 1, peak, target };
  return { gain: clamp(target / peak, 0.01, 64), peak, target };
}

export function peakOf(channels) {
  let peak = 0;
  for (const d of channels || []) {
    for (let i = 0; i < d.length; i++) {
      const v = d[i] < 0 ? -d[i] : d[i];
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/* ------------------------------------------------------------------ */
/* Resampling + WSOLA time stretch + pitch shift                       */
/* ------------------------------------------------------------------ */

/** Linear-interpolation resample by a speed factor (ratio > 1 = shorter/higher). */
export function resampleChannels(channels, ratio) {
  const r = clamp(ratio, 0.0625, 16);
  if (Math.abs(r - 1) < 1e-6) return channels.map((c) => c.slice());
  const inLen = channels[0]?.length || 0;
  const outLen = Math.max(1, Math.round(inLen / r));
  return channels.map((src) => {
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * r;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = src[Math.min(inLen - 1, i0)] || 0;
      const b = src[Math.min(inLen - 1, i0 + 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    return out;
  });
}

/**
 * WSOLA time stretch. `rate` = speed factor (2 = twice as fast / half length),
 * preserving pitch. Output length = input length / rate.
 */
export function timeStretchChannels(channels, sampleRate, rate, opts = {}) {
  const r = clamp(rate, 0.25, 4);
  const src = (channels || []).filter((c) => c && c.length);
  if (!src.length) return [new Float32Array(0)];
  if (Math.abs(r - 1) < 1e-4) return src.map((c) => c.slice());
  const inLen = src[0].length;
  const sr = Math.max(4000, Number(sampleRate) || 44100);
  if (inLen < 128) return resampleChannels(src, r);
  const outLen = Math.max(1, Math.round(inLen / r));
  let N = opts.frameSize || Math.round(sr * 0.046);
  N = Math.max(256, Math.min(4096, N));
  if (N % 2) N += 1;
  const Hs = N >> 1;
  const ov = Hs;
  const Ha = Hs * r;
  const guide = toMono(src);
  const numFrames = Math.ceil(outLen / Hs) + 2;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

  const starts = new Int32Array(numFrames);
  let prev = 0;
  const maxDelta = Math.floor(Hs * 0.6);
  for (let k = 1; k < numFrames; k++) {
    const target = Math.round(k * Ha);
    if (target >= inLen - 4) { starts[k] = inLen; prev = inLen; continue; }
    const natural = prev + Hs;
    const compareLen = Math.min(ov, inLen - natural);
    if (compareLen < 16) { starts[k] = Math.min(inLen - 1, target); prev = starts[k]; continue; }
    const lo = Math.max(-maxDelta, -target);
    const hi = Math.min(maxDelta, inLen - ov - target);
    if (hi < lo) { starts[k] = Math.min(inLen - 1, Math.max(0, target)); prev = starts[k]; continue; }
    const stride = Math.max(1, Math.floor(compareLen / 96));
    const eA = dotEnergy(guide, natural, natural, compareLen, stride);
    if (eA < 1e-9) { starts[k] = target; prev = target; continue; }
    const scoreAt = (d) => {
      const p = target + d;
      let dot = 0; let eB = 0;
      for (let i = 0; i < compareLen; i += stride) {
        const a = guide[natural + i];
        const b = guide[p + i];
        dot += a * b; eB += b * b;
      }
      return dot / Math.sqrt(eA * eB + 1e-9);
    };
    let bestD = lo; let best = -Infinity;
    for (let d = lo; d <= hi; d += 8) {
      const sc = scoreAt(d);
      if (sc > best) { best = sc; bestD = d; }
    }
    const rlo = Math.max(lo, bestD - 8); const rhi = Math.min(hi, bestD + 8);
    for (let d = rlo; d <= rhi; d++) {
      const sc = scoreAt(d);
      if (sc > best) { best = sc; bestD = d; }
    }
    starts[k] = target + bestD;
    prev = starts[k];
  }

  return src.map((data) => {
    const out = new Float32Array(outLen);
    const wsum = new Float32Array(outLen);
    for (let k = 0; k < numFrames; k++) {
      const st = starts[k];
      if (st >= inLen) continue;
      const s = k * Hs;
      if (s >= outLen) break;
      const nEnd = Math.min(N, outLen - s);
      for (let n = 0; n < nEnd; n++) {
        const idx = st + n;
        if (idx >= inLen) break;
        const w = win[n];
        out[s + n] += data[idx] * w;
        wsum[s + n] += w;
      }
    }
    for (let i = 0; i < outLen; i++) if (wsum[i] > 1e-4) out[i] /= wsum[i];
    return out;
  });
}

function dotEnergy(d, a, b, len, stride) {
  let e = 0;
  for (let i = 0; i < len; i += stride) { const v = d[a + i]; e += v * v; }
  void b; void len;
  return e;
}

/** Pitch shift by semitones preserving duration (resample + WSOLA). */
export function pitchShiftChannels(channels, sampleRate, semitones) {
  const semi = clamp(semitones, -24, 24);
  if (Math.abs(semi) < 0.01) return channels.map((c) => c.slice());
  const ratio = Math.pow(2, semi / 12);
  const resampled = resampleChannels(channels, ratio);
  return timeStretchChannels(resampled, sampleRate, 1 / ratio);
}

/* ------------------------------------------------------------------ */
/* Onset detection (auto split)                                        */
/* ------------------------------------------------------------------ */

/**
 * Detect note/transient onsets in a region of audio. Returns absolute buffer
 * times (seconds), sorted ascending, excluding the slice start itself.
 */
export function detectOnsets(channels, sampleRate, { start = 0, end = null, sensitivity = 1.0, minGap = 0.12 } = {}) {
  const src = (channels || []).filter((c) => c && c.length);
  const sr = Math.max(4000, Number(sampleRate) || 44100);
  if (!src.length) return [];
  const len = src[0].length;
  const s0 = Math.max(0, Math.min(len, Math.floor((Number(start) || 0) * sr)));
  const s1 = Math.max(s0, Math.min(len, Math.floor((end == null ? len / sr : Number(end)) * sr)));
  if (s1 - s0 < sr * 0.1) return [];
  const mono = toMono(src);
  const frame = 512; const hop = 256;
  const frames = Math.floor((s1 - s0 - frame) / hop) + 1;
  if (frames < 4) return [];
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const a = s0 + f * hop; let sum = 0;
    for (let i = 0; i < frame; i++) { const v = mono[a + i]; sum += v * v; }
    rms[f] = Math.sqrt(sum / frame);
  }
  const flux = new Float32Array(frames);
  for (let f = 1; f < frames; f++) flux[f] = Math.max(0, rms[f] - rms[f - 1]);
  // Adaptive threshold: mean + sensitivity * std over active flux frames.
  let mean = 0;
  for (let f = 0; f < frames; f++) mean += flux[f];
  mean /= frames;
  let variance = 0;
  for (let f = 0; f < frames; f++) { const d = flux[f] - mean; variance += d * d; }
  const std = Math.sqrt(variance / frames);
  const maxFlux = Math.max(...flux);
  const threshold = Math.max(mean + sensitivity * std, maxFlux * 0.18, 1e-4);
  const out = [];
  let lastTime = -Infinity;
  const minFrames = Math.max(2, Math.round((minGap * sr) / hop));
  for (let f = 1; f < frames - 1; f++) {
    if (flux[f] < threshold || flux[f] < flux[f - 1] || flux[f] < flux[f + 1]) continue;
    const t = (s0 + f * hop + frame / 2) / sr;
    if (t - lastTime < minGap || (t - start) < Math.max(0.08, minGap * 0.5)) continue;
    if (frames - f < minFrames) continue;
    out.push(Math.round(t * 1000) / 1000);
    lastTime = t;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* WAV / AIFF encoders                                                 */
/* ------------------------------------------------------------------ */

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/** Encode channel data as WAV: bitDepth 16 | 24 | 32 (PCM) or 32f | 64f (IEEE float). */
export function encodeWavPCM(channels, sampleRate, { bitDepth = 16, float = null } = {}) {
  const src = (channels || []).filter((c) => c && c.length);
  const chans = src.length ? src : [new Float32Array(0)];
  const numChannels = Math.min(8, chans.length);
  const frames = chans[0].length;
  let depth = bitDepth;
  let isFloat = float === null ? (depth === 32.0001) : Boolean(float);
  if (float === '64f' || depth === 64) { depth = 64; isFloat = true; }
  else if (float === '32f') { depth = 32; isFloat = true; }
  else if (isFloat && depth !== 64) { depth = 32; isFloat = true; }
  if (![16, 24, 32, 64].includes(depth)) { depth = 16; isFloat = false; }
  if (!isFloat && depth === 64) depth = 32;
  const bytesPer = depth / 8;
  const blockAlign = numChannels * bytesPer;
  const dataBytes = frames * blockAlign;
  const fmtSize = 16;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, fmtSize, true);
  view.setUint16(20, isFloat ? 3 : 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, depth, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s = chans[c][i];
      if (!Number.isFinite(s)) s = 0;
      if (isFloat) {
        if (depth === 64) { view.setFloat64(off, s, true); off += 8; }
        else { view.setFloat32(off, s, true); off += 4; }
      } else {
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        if (depth === 16) {
          view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true); off += 2;
        } else if (depth === 24) {
          const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
          view.setUint8(off, v & 0xff);
          view.setUint8(off + 1, (v >> 8) & 0xff);
          view.setUint8(off + 2, (v >> 16) & 0xff);
          off += 3;
        } else {
          view.setInt32(off, Math.round(s < 0 ? s * 0x80000000 : s * 0x7fffffff), true); off += 4;
        }
      }
    }
  }
  return new Uint8Array(buf);
}

/** Encode readable metadata from a WAV byte array (tests + validation). */
export function parseWavHeader(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const ascii = (o, n) => String.fromCharCode(...u8.subarray(o, o + n));
  if (u8.byteLength < 44 || ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return null;
  return {
    riffSize: view.getUint32(4, true),
    format: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitDepth: view.getUint16(34, true),
    dataBytes: view.getUint32(40, true),
    dataOffset: 44,
  };
}

/** 80-bit extended float for AIFF sample rate. */
function writeExtFloat80(view, offset, value) {
  const v = Math.abs(Number(value) || 44100);
  let exp = Math.floor(Math.log2(v));
  const mant = v / Math.pow(2, exp);
  const exponent = 16383 + exp;
  view.setUint16(offset, exponent & 0x7fff, false);
  // 64-bit mantissa from fractional part (1.xxx * 2^63)
  const frac = mant - 1;
  let hi = Math.floor(frac * 0x100000000);
  const rem = (frac * 0x100000000 - hi) * 0x100000000;
  let lo = Math.floor(rem);
  view.setUint32(offset + 2, hi >>> 0, false);
  view.setUint32(offset + 6, lo >>> 0, false);
  void exp;
}

/** Encode channel data as 16-bit AIFF (big-endian PCM). */
export function encodeAiff(channels, sampleRate = 44100) {
  const src = (channels || []).filter((c) => c && c.length);
  const chans = src.length ? src : [new Float32Array(0)];
  const numChannels = chans.length;
  const frames = chans[0].length;
  const dataBytes = frames * numChannels * 2;
  const ssndSize = 8 + dataBytes;
  const commSize = 18;
  const total = 4 + (8 + commSize) + (8 + ssndSize);
  const buf = new ArrayBuffer(8 + total);
  const view = new DataView(buf);
  writeAscii(view, 0, 'FORM');
  view.setUint32(4, total, false);
  writeAscii(view, 8, 'AIFF');
  writeAscii(view, 12, 'COMM');
  view.setUint32(16, commSize, false);
  view.setUint16(20, numChannels, false);
  view.setUint32(22, frames, false);
  view.setUint16(26, 16, false);
  writeExtFloat80(view, 28, sampleRate);
  writeAscii(view, 38, 'SSND');
  view.setUint32(42, ssndSize, false);
  view.setUint32(46, 0, false);
  view.setUint32(50, 0, false);
  let off = 54;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s = chans[c][i];
      if (!Number.isFinite(s)) s = 0;
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), false);
      off += 2;
    }
  }
  return new Uint8Array(buf);
}

/** Decode a 16/24/32-bit PCM or 32/64-bit float WAV into channel arrays (no Web Audio needed). */
export function decodeWavPCM(bytes) {
  const h = parseWavHeader(bytes);
  if (!h) throw new Error('Not a WAV file');
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const bytesPer = h.bitDepth / 8;
  const frames = Math.floor(h.dataBytes / (bytesPer * h.channels));
  const channels = Array.from({ length: h.channels }, () => new Float32Array(frames));
  let off = h.dataOffset;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < h.channels; c++) {
      let v = 0;
      if (h.format === 3) {
        v = h.bitDepth === 64 ? view.getFloat64(off, true) : view.getFloat32(off, true);
      } else if (h.bitDepth === 16) v = view.getInt16(off, true) / 0x8000;
      else if (h.bitDepth === 24) {
        let x = u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16);
        if (x & 0x800000) x |= ~0xffffff;
        v = x / 0x800000;
      } else if (h.bitDepth === 32) v = view.getInt32(off, true) / 0x80000000;
      channels[c][i] = v;
      off += bytesPer;
    }
  }
  return { channels, sampleRate: h.sampleRate, bitDepth: h.bitDepth, format: h.format, frames };
}

/** Simple stereo width/pan helper: pan -1..1, constant-power-ish. */
export function panGains(pan) {
  const p = clamp(pan, -1, 1);
  return [Math.cos(((p + 1) * Math.PI) / 4), Math.sin(((p + 1) * Math.PI) / 4)];
}
