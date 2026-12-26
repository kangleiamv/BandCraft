/**
 * Musical key detection — a JavaScript port of Honeydew's `analysis::key`
 * (Krumhansl–Kessler key-profile correlation, issue #162/#206).
 *
 * How it works:
 *  - average the channels to mono, cut Hann windows of `rate / 3` frames rounded
 *    up to a power of two (≈2.7 Hz bins at 44.1 kHz), half overlapping, and take
 *    at most 256 windows spread evenly over the requested frame range;
 *  - in each window's FFT spectrum, every local peak above both neighbours and
 *    within −40 dB of the loudest counted bin adds its magnitude to the pitch
 *    class of its nearest semitone (C2 … B6, MIDI 36 … 95);
 *  - Pearson-correlate the resulting 12-class chroma profile with the
 *    Krumhansl–Kessler major and minor probe-tone profiles turned to each of the
 *    24 tonics. The best key wins, its correlation is the confidence (0…1), and
 *    it is "sure" at r ≥ 0.7, at least 0.05 ahead of the runner-up, and with its
 *    major/minor third holding ≥ 10 % of the strongest pitch class (so a bare
 *    fifth stays unsure). A flat profile (silence) returns null.
 *
 * One profile covers the analysed range, so a song that changes key reads as a
 * blend, and a lone pitched note reads as its root's major key.
 */

/** Pitch-class names, C first. */
export const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Krumhansl & Kessler's (1982) probe-tone ratings, tonic first. */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** The notes the profile counts, MIDI: C2 (36) … B6 (95). */
const NOTE_LO = 35.5;
const NOTE_HI = 95.5;
/** At most this many analysis windows. */
const WINDOWS = 256;
/** A peak counts from this fraction of its window's loudest counted bin (−40 dB). */
const PEAK_FLOOR = 0.01;
/** A sure key's minimum correlation, lead over the runner-up, and third's share of the strongest class. */
const SURE = 0.7;
const MARGIN = 0.05;
const THIRD = 0.1;

/** Key display name, e.g. "A minor", "C# major". */
export function keyName(tonic, minor) {
  return `${KEY_NAMES[((tonic % 12) + 12) % 12]} ${minor ? 'minor' : 'major'}`;
}

function nextPowerOfTwo(n) {
  let p = 4;
  while (p < n) p *= 2;
  return p;
}

/**
 * Plan an in-place radix-2 complex FFT of `size` samples: precomputed
 * bit-reversal indices and per-stage twiddle tables so the many windows reuse
 * the trig values. Returns `(re, im) => void`.
 */
function makeFft(size) {
  const bits = Math.round(Math.log2(size));
  const rev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r = (r << 1) | ((i >>> b) & 1);
    rev[i] = r;
  }
  const stages = [];
  for (let len = 2; len <= size; len <<= 1) {
    const half = len >>> 1;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let j = 0; j < half; j++) {
      const ang = (-2 * Math.PI * j) / len;
      cos[j] = Math.cos(ang);
      sin[j] = Math.sin(ang);
    }
    stages.push({ len, half, cos, sin });
  }
  return (re, im) => {
    for (let i = 0; i < size; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let s = 0; s < stages.length; s++) {
      const { len, half, cos, sin } = stages[s];
      for (let i = 0; i < size; i += len) {
        for (let j = 0; j < half; j++) {
          const a = i + j;
          const b = a + half;
          const rb = re[b]; const ib = im[b];
          const tr = rb * cos[j] - ib * sin[j];
          const ti = rb * sin[j] + ib * cos[j];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

/** Pearson's correlation of two 12-point profiles; NaN when either is flat. */
function correlation(x, y) {
  let mx = 0; let my = 0;
  for (let i = 0; i < 12; i++) { mx += x[i]; my += y[i]; }
  mx /= 12; my /= 12;
  let xy = 0; let xx = 0; let yy = 0;
  for (let i = 0; i < 12; i++) {
    const a = x[i] - mx; const b = y[i] - my;
    xy += a * b; xx += a * a; yy += b * b;
  }
  return xy / Math.sqrt(xx * yy);
}

/** Aggregate chroma profile and tuned key estimate from FFT windows. */
function detectFromMono(getSample, start, n, rate) {
  const size = Math.max(4, nextPowerOfTwo(Math.floor(rate / 3)));
  const bin = rate / size;
  // Bins C2 … B6 with their nearest pitch class (exact semitone rounding as in Honeydew).
  const binPc = [];
  for (let k = 1; k < size / 2; k++) {
    const note = 69 + 12 * Math.log2((k * bin) / 440);
    if (note >= NOTE_LO && note < NOTE_HI) binPc.push([k, Math.round(note) % 12]);
  }
  if (!binPc.length) return null;

  const hann = new Float64Array(size);
  for (let i = 0; i < size; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);

  const windows = Math.min(WINDOWS, Math.floor(Math.max(0, n - size) / Math.max(1, Math.floor(size / 2))) + 1);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const mag = new Float64Array(size / 2 + 1);
  const fft = makeFft(size);
  const profile = new Float64Array(12);
  const cls = binPc;

  for (let w = 0; w < windows; w++) {
    const at = start + (windows > 1 ? Math.trunc((w * (n - size)) / (windows - 1)) : 0);
    for (let i = 0; i < size; i++) {
      re[i] = at + i < start + n ? getSample(at + i) * hann[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= size / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    let loudest = 0;
    for (let c = 0; c < cls.length; c++) {
      const m = mag[cls[c][0]];
      if (m > loudest) loudest = m;
    }
    if (!(loudest > 0)) continue;
    const floor = PEAK_FLOOR * loudest;
    for (let c = 0; c < cls.length; c++) {
      const k = cls[c][0];
      const m = mag[k];
      if (m > mag[k - 1] && m >= mag[k + 1] && m >= floor) profile[cls[c][1]] += m;
    }
  }

  // Correlate against all 24 turned Krumhansl–Kessler profiles.
  const keys = [];
  for (let i = 0; i < 24; i++) {
    const tonic = i % 12;
    const minor = i >= 12;
    const ratings = minor ? MINOR : MAJOR;
    const turned = new Float64Array(12);
    for (let pc = 0; pc < 12; pc++) turned[pc] = ratings[(pc + 12 - tonic) % 12];
    keys.push({ tonic, minor, r: correlation(profile, turned) });
  }
  const ranked = keys.filter((k) => Number.isFinite(k.r)).sort((a, b) => b.r - a.r);
  if (ranked.length < 2) return null; // flat profile: silence or no pitched content
  const best = ranked[0];
  const next = ranked[1];
  let strongest = 0;
  for (let pc = 0; pc < 12; pc++) if (profile[pc] > strongest) strongest = profile[pc];
  const third = profile[(best.tonic + (best.minor ? 3 : 4)) % 12];
  return {
    tonic: best.tonic,
    minor: best.minor,
    name: keyName(best.tonic, best.minor),
    confidence: Math.max(0, best.r),
    sure: best.r >= SURE && best.r - next.r >= MARGIN && third >= THIRD * strongest,
    other: { tonic: next.tonic, minor: next.minor, name: keyName(next.tonic, next.minor) },
    secondConfidence: Math.max(0, next.r),
    profile: Array.from(profile),
  };
}

/**
 * Estimate the key of `channels` (an array of Float32Array/Float64Array channel
 * buffers, or a single buffer) over frames `[from, to)`. Returns null when
 * there is no pitched content (silence), otherwise
 * `{ tonic, minor, name, confidence, sure, other: { tonic, minor, name }, secondConfidence, profile }`.
 */
export function detectKey(channels, sampleRate, { from = 0, to } = {}) {
  const rate = Number(sampleRate);
  if (!(rate > 0) || !Number.isFinite(rate)) return null;
  let chs;
  if (Array.isArray(channels)) chs = channels;
  else if (channels && typeof channels.length === 'number') chs = [channels];
  else return null;
  chs = chs.filter((c) => c && typeof c.length === 'number' && c.length > 0);
  if (!chs.length) return null;
  let total = Infinity;
  for (const c of chs) if (c.length < total) total = c.length;
  const start = Math.max(0, Math.min(total, Math.trunc(Number(from) || 0)));
  const end = Math.max(start, Math.min(total, Math.trunc(to === undefined ? total : Number(to) || 0)));
  const n = end - start;
  if (n <= 0) return null;
  const nch = chs.length;
  const getSample = nch === 1
    ? (f) => chs[0][f]
    : (f) => {
      let s = 0;
      for (let c = 0; c < nch; c++) s += chs[c][f];
      return s / nch;
    };
  return detectFromMono(getSample, start, n, rate);
}
