/**
 * Vocal Tune Studio — audio analysis.
 *
 * Listens to an AudioBuffer window and produces editable tune events in
 * SOURCE-AUDIO seconds:
 *   - pitched material  -> notes detected with YIN pitch tracking (voiced
 *     regions split on pitch jumps / silence) with their average pitch
 *   - unpitched material (drums, percussion, noise, anything with no steady
 *     pitch) -> onset-based timing slices so the timing of ANY audio material
 *     can be corrected in the editor
 *
 * Pure JavaScript (typed arrays only) so it also runs under Node in tests.
 */
import { nearestScaleMidi, scalePitchClasses } from './autopitchCatalog.js';
import {
  MAX_TUNE_NOTES, TUNE_DEFAULTS, makeTuneNote, normalizeTuneNotes,
} from './vocalTuneCatalog.js';

export const MAX_ANALYZE_SECONDS = 90;

const HOP_SEC = 0.01;
const TARGET_RATE = 16000;
const MIN_NOTE_SEC = 0.055;
const MIN_SLICE_SEC = 0.05;
const PITCH_MIN_HZ = 65;
const PITCH_MAX_HZ = 1150;

function percentile(values, p) {
  if (!values || !values.length) return 0;
  const sorted = Float32Array.from(values).sort();
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[idx];
}

/** Copy a time window of an AudioBuffer into a decimated mono Float32Array. */
function prepareMono(buffer, startSec, endSec, targetSr = TARGET_RATE) {
  const sr = buffer.sampleRate;
  const N = buffer.length;
  const s0 = Math.max(0, Math.min(N, Math.floor(startSec * sr)));
  const s1 = Math.max(s0, Math.min(N, Math.ceil(endSec * sr)));
  const chCount = Math.max(1, Math.min(2, buffer.numberOfChannels || 1));
  const chans = [];
  for (let c = 0; c < chCount; c++) chans.push(buffer.getChannelData(c));
  const D = Math.max(1, Math.round(sr / targetSr));
  const srD = sr / D;
  const outLen = Math.floor((s1 - s0) / D);
  const mono = new Float32Array(outLen);
  const inv = 1 / (D * chCount);
  for (let i = 0, o = 0; i + D <= s1 - s0; i += D, o++) {
    let sum = 0;
    const idx = s0 + i;
    for (let c = 0; c < chCount; c++) {
      const d = chans[c];
      for (let k = 0; k < D; k++) sum += d[idx + k] || 0;
    }
    mono[o] = sum * inv;
  }
  return {
    mono, srD, D, s0, s1, sr,
    hopDec: Math.max(1, Math.round(HOP_SEC * srD)),
  };
}

/** YIN pitch estimate for one frame starting at `pos` in the decimated mono signal. */
function yinFrame(mono, pos, YW, minLag, maxLag, yin, srD) {
  let energy = 0;
  for (let j = 0; j < YW; j++) { const v = mono[pos + j]; energy += v * v; }
  const rms = Math.sqrt(energy / YW);
  if (rms < 1e-5) return NaN;
  let running = 0;
  yin[0] = 1;
  for (let tau = 1; tau <= maxLag; tau++) {
    let d = 0;
    const p = pos + tau;
    for (let j = 0; j < YW; j++) {
      const diff = mono[pos + j] - mono[p + j];
      d += diff * diff;
    }
    running += d;
    yin[tau] = running > 1e-12 ? (d * tau) / running : 1;
  }
  let tauEst = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (yin[tau] < 0.16) {
      while (tau + 1 <= maxLag && yin[tau + 1] <= yin[tau]) tau++;
      tauEst = tau;
      break;
    }
  }
  if (tauEst < 0) {
    let best = 1e9;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (yin[tau] < best) { best = yin[tau]; tauEst = tau; }
    }
    if (best > 0.32) return NaN;
  }
  let lag = tauEst;
  if (tauEst > minLag && tauEst < maxLag) {
    const a = yin[tauEst - 1];
    const b = yin[tauEst];
    const c = yin[tauEst + 1];
    const den = a - 2 * b + c;
    if (Math.abs(den) > 1e-9) {
      const delta = 0.5 * (a - c) / den;
      if (delta > -1 && delta < 1) lag += delta;
    }
  }
  if (!(lag > 0)) return NaN;
  const freq = srD / lag;
  if (!Number.isFinite(freq) || freq < PITCH_MIN_HZ || freq > PITCH_MAX_HZ) return NaN;
  const midi = 69 + 12 * Math.log2(freq / 440);
  if (midi < 34 || midi > 98) return NaN;
  return midi;
}

/** Detect monophonic pitched notes inside the decimated window. */
function detectNotes(prep, windowStart, auto, pcs) {
  const { mono, srD, hopDec } = prep;
  const hopSec = hopDec / srD;
  const YW = Math.max(120, Math.round(0.03 * srD));
  const minLag = Math.max(8, Math.floor(srD / PITCH_MAX_HZ));
  const maxLag = Math.min(340, Math.floor(srD / PITCH_MIN_HZ));
  if (mono.length < YW + maxLag + hopDec * 2) return { notes: [], voicedSec: 0, activeSec: 0, empty: true };

  const frames = Math.floor((mono.length - YW - maxLag) / hopDec) + 1;
  const prefix = new Float64Array(mono.length + 1);
  for (let i = 0; i < mono.length; i++) prefix[i + 1] = prefix[i] + mono[i] * mono[i];
  const rmsArr = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const p = i * hopDec;
    rmsArr[i] = Math.sqrt(Math.max(0, prefix[p + YW] - prefix[p]) / YW);
  }
  const p95 = percentile(rmsArr, 0.95);
  if (!(p95 > 0.0022)) return { notes: [], voicedSec: 0, activeSec: 0, empty: true };
  const gate = Math.max(0.0022, p95 * 0.075);

  const midi = new Float32Array(frames).fill(NaN);
  const yin = new Float32Array(maxLag + 2);
  for (let i = 0; i < frames; i++) {
    if (rmsArr[i] < gate) continue;
    const m = yinFrame(mono, i * hopDec, YW, minLag, maxLag, yin, srD);
    if (Number.isFinite(m)) midi[i] = m;
  }
  // 3-frame median smoothing (only blends voiced neighbours).
  const smoothed = new Float32Array(frames).fill(NaN);
  for (let i = 0; i < frames; i++) {
    const a = midi[i - 1]; const b = midi[i]; const c = midi[i + 1];
    const vals = [];
    if (Number.isFinite(a)) vals.push(a);
    if (Number.isFinite(b)) vals.push(b);
    if (Number.isFinite(c)) vals.push(c);
    if (!vals.length) continue;
    vals.sort((x, y) => x - y);
    smoothed[i] = vals[Math.floor(vals.length / 2)];
  }

  const raw = [];
  const tailSec = Math.max(0, (YW - hopDec) * 0.5) / srD;
  let cur = null;
  let activeFrames = 0;
  const flush = (endFrameExclusive) => {
    if (!cur) return;
    const dur = (endFrameExclusive - cur.startFrame) * hopSec + tailSec;
    const mean = cur.sum / cur.count;
    if (dur >= MIN_NOTE_SEC && Number.isFinite(mean)) {
      raw.push({ startFrame: cur.startFrame, start: cur.startFrame * hopSec, duration: dur, midi: mean });
    }
    cur = null;
  };
  for (let i = 0; i < frames; i++) {
    const m = smoothed[i];
    if (Number.isFinite(m)) activeFrames += 1;
    if (!Number.isFinite(m)) continue;
    if (!cur) {
      cur = { startFrame: i, lastVoiced: i, sum: m, count: 1, mean: m };
      continue;
    }
    const gap = i - cur.lastVoiced - 1;
    if (gap > 1 || Math.abs(m - cur.mean) > 0.9) {
      flush(cur.lastVoiced + 1);
      cur = { startFrame: i, lastVoiced: i, sum: m, count: 1, mean: m };
      continue;
    }
    cur.lastVoiced = i;
    cur.sum += m;
    cur.count += 1;
    cur.mean = cur.sum / cur.count;
  }
  if (cur) flush(cur.lastVoiced + 1);

  const notes = raw.map((n) => {
    const detectedMidi = Math.round(n.midi * 1000) / 1000;
    return makeTuneNote({
      kind: 'note',
      start: windowStart + n.start,
      duration: n.duration,
      detectedMidi,
      targetMidi: auto ? nearestScaleMidi(detectedMidi, pcs) : Math.round(detectedMidi),
      ...TUNE_DEFAULTS,
    });
  });
  const voicedSec = raw.reduce((s, n) => s + n.duration, 0);
  return { notes, voicedSec, activeSec: activeFrames * hopSec, empty: notes.length === 0 };
}

/** Detect onset-based timing slices for unpitched audio material. */
function detectSlices(prep, windowStart) {
  const { mono, srD, hopDec } = prep;
  const hopSec = hopDec / srD;
  const win = Math.max(32, Math.round(0.02 * srD));
  if (mono.length < win + hopDec * 4) return { notes: [], activeSec: 0, empty: true };
  const frames = Math.floor((mono.length - win) / hopDec) + 1;
  const prefix = new Float64Array(mono.length + 1);
  for (let i = 0; i < mono.length; i++) prefix[i + 1] = prefix[i] + mono[i] * mono[i];
  const rms = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const p = i * hopDec;
    rms[i] = Math.sqrt(Math.max(0, prefix[p + win] - prefix[p]) / win);
  }
  const p90 = percentile(rms, 0.9);
  if (!(p90 > 0.0018)) return { notes: [], activeSec: 0, empty: true };
  const gate = Math.max(0.0018, p90 * 0.09);
  const active = new Uint8Array(frames);
  let activeFrames = 0;
  for (let i = 0; i < frames; i++) {
    if (rms[i] > gate) { active[i] = 1; activeFrames += 1; }
  }
  if (!activeFrames) return { notes: [], activeSec: 0, empty: true };

  // Merge active runs separated by up to 3 quiet frames (30 ms).
  const regions = [];
  let regStart = -1;
  let regEnd = -1;
  let quiet = 0;
  for (let i = 0; i < frames; i++) {
    if (active[i]) {
      if (regStart < 0) regStart = i;
      regEnd = i + 1;
      quiet = 0;
    } else if (regStart >= 0) {
      quiet += 1;
      if (quiet > 3) {
        regions.push([regStart, regEnd]);
        regStart = -1;
        regEnd = -1;
        quiet = 0;
      }
    }
  }
  if (regStart >= 0) regions.push([regStart, regEnd]);

  const slices = [];
  const minGapFrames = 7;
  for (const [a, bRaw] of regions) {
    const b = Math.min(frames, bRaw + 2);
    const bounds = [a];
    let lastOnset = a;
    for (let i = a + 1; i < b; i++) {
      if (i - lastOnset < minGapFrames) continue;
      const prev = Math.max(rms[i - 1], 1e-5);
      const before = i >= 2 ? rms[i - 2] : prev;
      if (rms[i] > prev * 1.45 + gate * 0.12 && rms[i] > before * 1.35 + gate * 0.1) {
        bounds.push(i);
        lastOnset = i;
      }
    }
    bounds.push(b);
    for (let k = 0; k < bounds.length - 1; k++) {
      const f0 = bounds[k];
      const f1 = bounds[k + 1];
      let dur = (f1 - f0) * hopSec;
      if (dur < MIN_SLICE_SEC) continue;
      slices.push(makeTuneNote({
        kind: 'slice',
        start: windowStart + f0 * hopSec,
        duration: dur,
        ...TUNE_DEFAULTS,
      }));
    }
  }
  if (slices.length > MAX_TUNE_NOTES) {
    const head = slices.slice(0, MAX_TUNE_NOTES - 1);
    const tailStart = slices[MAX_TUNE_NOTES - 1].start;
    const lastEnd = slices[slices.length - 1].start + slices[slices.length - 1].duration;
    head.push(makeTuneNote({
      kind: 'slice', start: tailStart, duration: Math.max(MIN_SLICE_SEC, lastEnd - tailStart), ...TUNE_DEFAULTS,
    }));
    slices.length = 0;
    slices.push(...head);
  }
  return { notes: slices, activeSec: activeFrames * hopSec, empty: slices.length === 0 };
}

/**
 * Analyze a window of an AudioBuffer for Vocal Tune Studio.
 * @param {AudioBuffer|{sampleRate:number,length:number,numberOfChannels:number,getChannelData:Function}} buffer
 * @param {{start?:number,end?:number,auto?:boolean,key?:string,scale?:string,maxSeconds?:number}} opts
 * @returns {{mode:'notes'|'slices'|'empty', notes:Array, voicedSec:number, activeSec:number, truncated:boolean, analyzedStart:number, analyzedEnd:number}}
 */
export function analyzeTuneAudio(buffer, opts = {}) {
  if (!buffer || typeof buffer.getChannelData !== 'function') throw new Error('Audio buffer is required.');
  const sr = buffer.sampleRate || 44100;
  const total = (Number(buffer.length) || 0) / sr;
  const maxSeconds = Math.max(1, Number(opts.maxSeconds) > 0 ? Number(opts.maxSeconds) : MAX_ANALYZE_SECONDS);
  const start = Math.max(0, Math.min(total, Number(opts.start) || 0));
  const requestedEnd = opts.end === undefined ? total : Number(opts.end);
  const endRaw = Math.max(start, Math.min(total, Number.isFinite(requestedEnd) ? requestedEnd : total));
  const analyzedEnd = Math.min(endRaw, start + maxSeconds);
  const truncated = endRaw - analyzedEnd > 0.05;
  const auto = opts.auto !== false;
  const pcs = scalePitchClasses(opts.key || 'C', opts.scale || 'chromatic');
  if (analyzedEnd - start < 0.08) {
    return { mode: 'empty', notes: [], voicedSec: 0, activeSec: 0, truncated, analyzedStart: start, analyzedEnd };
  }
  const prep = prepareMono(buffer, start, analyzedEnd);
  const pitchRes = detectNotes(prep, start, auto, pcs);
  if (pitchRes.notes.length) {
    return {
      mode: 'notes',
      notes: normalizeTuneNotes(pitchRes.notes, total),
      voicedSec: Math.round(pitchRes.voicedSec * 100) / 100,
      activeSec: Math.round(pitchRes.activeSec * 100) / 100,
      truncated,
      analyzedStart: start,
      analyzedEnd,
    };
  }
  // No steady pitch found — fall back to onset timing slices for any audio material.
  const sliceRes = detectSlices(prep, start);
  if (sliceRes.notes.length) {
    return {
      mode: 'slices',
      notes: normalizeTuneNotes(sliceRes.notes, total),
      voicedSec: 0,
      activeSec: Math.round(sliceRes.activeSec * 100) / 100,
      truncated,
      analyzedStart: start,
      analyzedEnd,
    };
  }
  return { mode: 'empty', notes: [], voicedSec: 0, activeSec: 0, truncated, analyzedStart: start, analyzedEnd };
}

/**
 * Estimate the pitch (MIDI, fractional) of whatever sounds at `startSec` for
 * `durationSec` in a buffer. Used when a note is added by hand (double-click
 * on the grid) so the new target transposes relative to the real source pitch.
 * Returns null for unpitched or silent material.
 */
export function estimatePitchMidiAt(buffer, startSec, durationSec = 0.25) {
  if (!buffer || typeof buffer.getChannelData !== 'function') return null;
  const sr = buffer.sampleRate || 44100;
  const total = (Number(buffer.length) || 0) / sr;
  const start = Math.max(0, Math.min(total, Number(startSec) || 0));
  const dur = Math.max(0.08, Math.min(0.35, Number(durationSec) || 0.25, total - start));
  if (dur < 0.08) return null;
  const { mono, srD } = prepareMono(buffer, start, Math.min(total, start + dur));
  const YW = Math.max(120, Math.round(0.03 * srD));
  const minLag = Math.max(8, Math.floor(srD / PITCH_MAX_HZ));
  const maxLag = Math.min(340, Math.floor(srD / PITCH_MIN_HZ));
  if (mono.length < YW + maxLag) return null;
  const yin = new Float32Array(maxLag + 2);
  const vals = [];
  const span = mono.length - YW - maxLag;
  for (let k = 0; k < 5; k++) {
    const pos = Math.round((span * k) / 4);
    const m = yinFrame(mono, pos, YW, minLag, maxLag, yin, srD);
    if (Number.isFinite(m)) vals.push(m);
  }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}
