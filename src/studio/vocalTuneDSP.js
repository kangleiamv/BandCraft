/**
 * Vocal Tune Studio — real DSP renderer.
 *
 * Renders a source-audio window into a tuned AudioBuffer using TD-PSOLA
 * (pitch-synchronous overlap-add) per detected note plus time-offset
 * placement for notes and timing slices:
 *
 *   - Pitch:       each note is resynthesised from phase-locked analysis
 *                  grains at the target pitch. Retune Amount scales how far
 *                  the note is corrected (0% = untouched, 100% = full shift).
 *                  Retune Time (ms) glides the correction from the original
 *                  pitch onto the target at every note start (0 ms = instant).
 *   - Formant:     Formant corr. blends between plain PSOLA grains (formants
 *                  stay put while pitch moves, 100%) and read-rate-scaled
 *                  grains (formants move with pitch, 0%).
 *   - Vibrato:     per-note sine pitch modulation (Rate Hz, Depth cents)
 *                  layered onto the correction ratio.
 *   - Volume:      per-note gain in dB.
 *   - Time:        each note/slice is placed at sourceTime + offset, with
 *                  click-free crossfades against the untouched audio between
 *                  notes. Uncovered audio is copied sample-for-sample.
 *
 * Works synchronously with plain Float32Arrays, so the exact same renderer
 * feeds live transport playback, preview in the editor and offline mixdown.
 */
import { normalizeVocalTune } from './vocalTuneCatalog.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(Number(v)) ? Number(v) : a));
const dbToGain = (db) => Math.pow(10, clamp(db, -24, 24) / 20);
const TAU = Math.PI * 2;

/** Estimate the local period near `center` with normalised autocorrelation, phase-locked to the previous period. */
function refineLag(x, len, center, guess, wide) {
  const lo = Math.max(4, Math.round(guess * (wide ? 0.78 : 0.88)));
  const hi = Math.max(lo + 2, Math.round(guess * (wide ? 1.25 : 1.12)));
  if (center < 0 || center >= len) return guess;
  const avail = len - center - hi - 2;
  if (avail < 12) return guess;
  const w = Math.max(12, Math.min(Math.round(guess * 0.95), avail));
  const stride = Math.max(1, Math.floor(w / 72));
  const count = hi - lo + 1;
  const scores = new Float32Array(count);
  let bestI = 0;
  let bestScore = -Infinity;
  for (let li = 0; li < count; li++) {
    const lag = lo + li;
    let dot = 0; let e1 = 0; let e2 = 0;
    for (let j = 0; j < w; j += stride) {
      const s1 = x[center + j];
      const s2 = x[center + j + lag];
      dot += s1 * s2; e1 += s1 * s1; e2 += s2 * s2;
    }
    const score = dot / Math.sqrt(e1 * e2 + 1e-12);
    scores[li] = score;
    if (score > bestScore) { bestScore = score; bestI = li; }
  }
  if (bestScore < 0.12) return guess;
  let lag = lo + bestI;
  if (bestI > 0 && bestI < count - 1) {
    const a = scores[bestI - 1];
    const b = scores[bestI];
    const c = scores[bestI + 1];
    const den = a - 2 * b + c;
    if (Math.abs(den) > 1e-9) {
      const delta = 0.5 * (a - c) / den;
      if (delta > -1 && delta < 1) lag += delta;
    }
  }
  return lag;
}

/**
 * Build phase-locked analysis grain marks covering a note region [a, b).
 * Marks follow the local pitch period (autocorrelation, initialised from the
 * note's detected fundamental) and are phase-locked to the strongest waveform
 * transition in each cycle (the glottal excitation instant for voiced audio).
 * Locking every mark to the same point of the cycle keeps the harmonics of
 * the rebuilt spectrum phase-coherent, which is what makes formant-corrected
 * shifts clean and full-level.
 */
function buildPitchMarks(x, len, sr, a, b, T0avg) {
  const T0 = clamp(T0avg, sr / 1300, sr / 50);
  const marks = [];
  const alignSlope = (pred, radius) => {
    const lo = Math.max(a, Math.floor(pred - radius));
    const hi = Math.min(len - 2, Math.ceil(pred + radius));
    if (hi <= lo) return clamp(pred, 0, len - 1);
    let best = pred;
    let bestV = -1;
    for (let i = lo; i <= hi; i++) {
      const d = Math.abs(x[i + 1] - x[i]);
      if (d > bestV) { bestV = d; best = i; }
    }
    return best + 0.5;
  };
  let cf = alignSlope(a + T0 * 0.5, T0 * 0.5);
  let guess = T0;
  let first = true;
  let guard = 0;
  while (cf < b + T0 * 0.3 && guard < 40000) {
    guard += 1;
    const c = Math.max(0, Math.min(len - 1, Math.round(cf)));
    let P = refineLag(x, len, c, guess, first);
    if (!Number.isFinite(P) || P < 4) P = guess;
    P = clamp(P, guess * 0.72, guess * 1.4);
    const center = alignSlope(cf, P * 0.22);
    marks.push({ center, period: P });
    cf = center + P;
    guess = P;
    first = false;
  }
  return marks;
}

/** Copy a raw source region to out[outStart...] with gain and short edge fades (slices / untuned notes). */
function addCopySegment(x, a, b, out, outStart, L, gain, sr, fadeSec) {
  const M = b - a;
  const fade = Math.min(Math.floor(sr * fadeSec), Math.floor(M / 2));
  for (let i = 0; i < M; i++) {
    const di = outStart + i;
    if (di < 0) continue;
    if (di >= L) break;
    let g = gain;
    if (fade > 0) {
      if (i < fade) g *= i / fade;
      else if (i >= M - fade) g *= (M - 1 - i) / fade;
    }
    out[di] += x[a + i] * g;
  }
}

function readLinear(x, len, pos) {
  const s0 = Math.floor(pos);
  const frac = pos - s0;
  if (s0 >= 0 && s0 + 1 < len) return x[s0] * (1 - frac) + x[s0 + 1] * frac;
  if (s0 >= 0 && s0 < len) return x[s0];
  if (s0 + 1 === len && s0 + 1 >= 0 && frac === 0) return x[s0];
  return 0;
}

/**
 * PSOLA-resynthesise one note for one channel.
 *
 * Grain k sits at output time t_k and reads a Hann-windowed source grain
 * around the phase-locked analysis mark nearest to source time a + t_k. The
 * window half-width in the output equals the local synthesis hop P/r(t), so
 * the grains always overlap-add with constant COLA gain. Two grain reading
 * paths are mixed inside each grain by `formant`:
 *   - path A reads at the pitch ratio r(t)  -> formants move with the pitch
 *     (classic varispeed character, exact for every interval)
 *   - path B reads at the natural source rate 1 -> the spectrum is rebuilt at
 *     the new period while the formant envelope stays anchored to absolute
 *     frequency (used for intervals where that reconstruction is stable)
 * Their blend is normalised by the Hann sum, so Retune Amount, Retune Time,
 * Vibrato, Formant corr. and Volume all act on real resynthesised audio.
 *
 * opts: { R, retuneSec, formant, vibOn, vibRate, vibDepth }
 */
function renderPitchNote(x, len, sr, marks, a, b, opts, out, outStart, L, gain) {
  const M = b - a;
  if (M <= 0 || !marks.length) return;
  const segA = new Float32Array(M);
  const normA = new Float32Array(M);
  const segB = new Float32Array(M);
  const normB = new Float32Array(M);
  const { R, retuneSec, formant, vibOn, vibRate, vibDepth } = opts;
  const glide = retuneSec > 0.0005 && Math.abs(R - 1) > 1e-5;
  // Formant-preserving path weight: depends on the note's overall pitch
  // ratio R (not the per-grain glide/vibrato ratio) so every grain blends
  // the two paths with one constant weight. Path B rebuilds the harmonic
  // series at the new period; it is well conditioned for natural tuning
  // intervals and fades out below ~4 semitones of downshift.
  let cw = 0;
  if (formant > 0) {
    const bw = clamp((R - 0.58) / 0.14, 0, 1);
    cw = formant * bw * bw * (3 - 2 * bw);
  }
  const useB = cw > 0.001;
  let gi = 0;
  let t = 0;
  let iter = 0;
  const maxIter = Math.ceil(M * 2.4) + 256;
  while (t < M && iter < maxIter) {
    iter += 1;
    // Local pitch ratio at output time t: Retune Time glide, Retune Amount
    // (already folded into R) and Vibrato modulation.
    let r = R;
    if (glide) {
      const u = Math.min(1, Math.max(0, (t / sr) / retuneSec));
      r = 1 + (R - 1) * (u * u * (3 - 2 * u));
    }
    if (vibOn) r *= Math.pow(2, (vibDepth * Math.sin(TAU * vibRate * (t / sr))) / 1200);
    r = clamp(r, 0.45, 2.2);

    // Phase-locked analysis mark nearest to the ideal source position a + t.
    const target = a + t;
    while (gi + 1 < marks.length
      && Math.abs(marks[gi + 1].center - target) <= Math.abs(marks[gi].center - target)) gi++;
    const mk = marks[gi];
    const P = mk.period;
    const hop = P / r; // synthesis hop: yields the local output pitch ratio

    // Path A (pitch-following, varispeed): read at the local ratio r with the
    // synthesis-hop Hann window. Always COLA-normalised, clean for every r.
    {
      const H = hop;
      const i0 = Math.max(0, Math.ceil(t - H));
      const i1 = Math.min(M - 1, Math.floor(t + H));
      for (let oi = i0; oi <= i1; oi++) {
        const u = oi - t;
        const v = u / H;
        if (v <= -1 || v >= 1) continue;
        const w = 0.5 * (1 + Math.cos(Math.PI * v));
        segA[oi] += readLinear(x, len, mk.center + u * r) * w;
        normA[oi] += w;
      }
    }
    // Path B (formant-preserving): read at the natural source rate 1 with a
    // window at least one full source period wide (P for up/shared ratios,
    // hop for downward ratios), so upward shifts stay full-level and clean.
    if (useB) {
      const H = r >= 1 ? P : hop;
      const i0 = Math.max(0, Math.ceil(t - H));
      const i1 = Math.min(M - 1, Math.floor(t + H));
      for (let oi = i0; oi <= i1; oi++) {
        const u = oi - t;
        const v = u / H;
        if (v <= -1 || v >= 1) continue;
        const w = 0.5 * (1 + Math.cos(Math.PI * v));
        segB[oi] += readLinear(x, len, mk.center + u) * w;
        normB[oi] += w;
      }
    }
    t += hop;
  }
  const fade = Math.min(Math.floor(sr * 0.005), Math.floor(M / 2));
  const wB = cw;
  const wA = 1 - cw;
  for (let i = 0; i < M; i++) {
    const nA = normA[i];
    const nB = useB ? normB[i] : 0;
    let v = 0;
    if (nA >= 0.002) v += wA * (segA[i] / nA);
    if (useB && nB >= 0.002) v += wB * (segB[i] / nB);
    if (v === 0) continue;
    v *= gain;
    if (fade > 0) {
      if (i < fade) v *= i / fade;
      else if (i >= M - fade) v *= (M - 1 - i) / fade;
    }
    const di = outStart + i;
    if (di < 0) continue;
    if (di >= L) break;
    out[di] += v;
  }
}

/** Normalise a window of raw mono decimated samples by its RMS/peak for analysis helpers. */
export function midiToFreqForTune(midi) {
  return 440 * Math.pow(2, (clamp(midi, 0, 127) - 69) / 12);
}

/**
 * Pure channel-level renderer — the heart of Vocal Tune Studio playback.
 * @param {Float32Array[]} channels source channel data (1-2 channels, equal length)
 * @param {number} sr sample rate
 * @param {object} tuneRaw raw/normalized vocalTune document
 * @param {number} winStartSec analysis/render window start in source seconds
 * @param {number} winEndSec analysis/render window end in source seconds
 * @param {number} sourceDurSec total source duration (for normalization bounds)
 * @returns {Float32Array[]} processed channels for the window
 */
export function processTunedChannels(channels, sr, tuneRaw, winStartSec, winEndSec, sourceDurSec) {
  const nCh = Math.max(1, Math.min(2, channels.length || 1));
  const x0 = channels[0];
  const len = x0.length;
  const s0 = clamp(Math.floor(winStartSec * sr), 0, Math.max(0, len - 1));
  const s1 = clamp(Math.ceil(winEndSec * sr), s0 + 1, len);
  const L = s1 - s0;
  const outs = [];
  for (let c = 0; c < nCh; c++) outs.push(new Float32Array(L));
  const tune = normalizeVocalTune(tuneRaw, sourceDurSec || len / sr);
  if (!tune.enabled || !tune.notes.length) {
    for (let c = 0; c < nCh; c++) {
      const src = channels[Math.min(c, channels.length - 1)];
      outs[c].set(src.subarray(s0, s1));
    }
    return outs;
  }

  // 1. Mark source regions covered by notes/slices and build render plans.
  const keep = new Float32Array(L).fill(1);
  const plans = [];
  for (const note of tune.notes) {
    const a = clamp(Math.round(note.start * sr), 0, len);
    const b = clamp(Math.round((note.start + note.duration) * sr), 0, len);
    if (b - a < 24) continue;
    const x0r = a - s0;
    const x1r = b - s0;
    const z0 = Math.max(0, x0r);
    const z1 = Math.min(L, x1r);
    for (let i = z0; i < z1; i++) keep[i] = 0;
    const outStart = x0r + Math.round(note.offset * sr);
    if (outStart >= L || outStart + (b - a) <= 0) continue;
    plans.push({ note, a, b, outStart });
  }

  // 2. Crossfade mask (4 ms smoothing) for raw audio around covered regions.
  const rad = Math.max(1, Math.round(sr * 0.004));
  const pre = new Float64Array(L + 1);
  for (let i = 0; i < L; i++) pre[i + 1] = pre[i] + keep[i];
  const rawGain = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    const lo = i - rad < 0 ? 0 : i - rad;
    const hi = i + rad + 1 > L ? L : i + rad + 1;
    rawGain[i] = (pre[hi] - pre[lo]) / (hi - lo);
  }

  // 3. Raw (untouched) audio for gaps between notes.
  for (let c = 0; c < nCh; c++) {
    const src = channels[Math.min(c, channels.length - 1)];
    const o = outs[c];
    for (let i = 0; i < L; i++) o[i] = src[s0 + i] * rawGain[i];
  }

  // 4. Process every note/slice at its (possibly time-shifted) position.
  for (const plan of plans) {
    const { note, a, b, outStart } = plan;
    const gain = dbToGain(note.volume);
    if (note.kind === 'slice') {
      for (let c = 0; c < nCh; c++) {
        addCopySegment(channels[Math.min(c, channels.length - 1)], a, b, outs[c], outStart, L, gain, sr, 0.003);
      }
      continue;
    }
    const shiftRaw = clamp(note.targetMidi - note.detectedMidi, -12, 12);
    const shiftSemi = shiftRaw * clamp(note.retuneAmount, 0, 100) / 100;
    const R = Math.pow(2, shiftSemi / 12);
    const vibOn = Boolean(note.vibrato) && note.vibratoDepth > 0;
    const needsPitch = Math.abs(R - 1) > 0.0005 || vibOn;
    if (!needsPitch) {
      for (let c = 0; c < nCh; c++) {
        addCopySegment(channels[Math.min(c, channels.length - 1)], a, b, outs[c], outStart, L, gain, sr, 0.004);
      }
      continue;
    }
    const freq = midiToFreqForTune(clamp(note.detectedMidi, 34, 98));
    const T0avg = clamp(sr / freq, sr / 1300, sr / 50);
    const marks = buildPitchMarks(x0, len, sr, a, b, T0avg);
    if (!marks.length) continue;
    const opts = {
      R: clamp(R, 0.5, 2),
      retuneSec: clamp(note.retuneTime, 0, 200) / 1000,
      formant: clamp(note.formantCorr, 0, 100) / 100,
      vibOn,
      vibRate: clamp(note.vibratoRate, 0.5, 16),
      vibDepth: clamp(note.vibratoDepth, 0, 200),
    };
    for (let c = 0; c < nCh; c++) {
      renderPitchNote(channels[Math.min(c, channels.length - 1)], len, sr, marks, a, b, opts, outs[c], outStart, L, gain);
    }
  }
  return outs;
}

/**
 * Render a tuned window of an AudioBuffer into a new AudioBuffer at the source
 * sample rate. Works with live AudioContext and OfflineAudioContext alike.
 */
export function renderTunedWindow(ctx, sourceBuffer, tuneRaw, winStartSec, winEndSec) {
  const sr = sourceBuffer.sampleRate;
  const len = sourceBuffer.length;
  const nCh = Math.max(1, Math.min(2, sourceBuffer.numberOfChannels || 1));
  const channels = [];
  for (let c = 0; c < nCh; c++) channels.push(sourceBuffer.getChannelData(c));
  const outs = processTunedChannels(channels, sr, tuneRaw, winStartSec, winEndSec, len / sr);
  const L = outs[0].length;
  let tuned = null;
  try {
    tuned = new AudioBuffer({ length: L, numberOfChannels: nCh, sampleRate: sr });
  } catch {
    if (ctx && typeof ctx.createBuffer === 'function') tuned = ctx.createBuffer(nCh, L, sr);
  }
  if (!tuned) throw new Error('AudioBuffer is not available.');
  for (let c = 0; c < nCh; c++) {
    try { tuned.copyToChannel(outs[c], c); } catch { tuned.getChannelData(c).set(outs[c]); }
  }
  return tuned;
}
