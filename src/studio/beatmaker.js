/**
 * Beat Maker engine.
 * A step sequencer (1/16, 1/8, 1/8 triplet and 1/16 triplet grids, swing, and
 * per-row custom samples) whose 8 instrument rows are synthesized with Web
 * Audio — or played from your own decoded samples — and offline-rendered to a
 * real stereo AudioBuffer.
 */
import { midiToFreq } from './audio.js';

export const SUBDIVISIONS = [
  { id: '16', label: '1/16', name: 'Sixteenths', stepsPerBeat: 4, stepsPerBar: 16 },
  { id: '8', label: '1/8', name: 'Eighths', stepsPerBeat: 2, stepsPerBar: 8 },
  { id: '8t', label: '1/8T', name: 'Eighth triplets', stepsPerBeat: 3, stepsPerBar: 12 },
  { id: '16t', label: '1/16T', name: 'Sixteenth triplets', stepsPerBeat: 6, stepsPerBar: 24 },
];
export const MAX_SWING = 75;

export function getSubdivision(id) {
  return SUBDIVISIONS.find((s) => s.id === id) || SUBDIVISIONS[0];
}

export function clampSwing(v, gridId = '16') {
  const n = Math.max(0, Math.min(MAX_SWING, Math.round(Number(v) || 0)));
  // Triplet grids already divide the beat in three — swing only applies to even grids.
  return getSubdivision(gridId).stepsPerBeat % 2 === 0 ? n : 0;
}

export function patternGrid(pattern) {
  return getSubdivision(pattern?.grid);
}

export function patternStepsPerBar(pattern) {
  return patternGrid(pattern).stepsPerBar;
}

export function patternTotalSteps(pattern) {
  const bars = [1, 2, 4, 8].includes(Number(pattern?.bars)) ? Number(pattern.bars) : 1;
  return bars * patternStepsPerBar(pattern);
}

/** Seconds per step for a BPM + grid (grid id, e.g. '16' or '8t'). */
export function gridStepDur(bpm, gridId = '16') {
  const safeBpm = Math.min(240, Math.max(40, Number(bpm) || 92));
  return 60 / safeBpm / getSubdivision(gridId).stepsPerBeat;
}

/** Loop length in seconds for a pattern at a tempo. */
export function patternDuration(pattern, bpm) {
  return patternTotalSteps(pattern) * gridStepDur(bpm, pattern?.grid || '16');
}

export const ROWS = [
  { id: 'kick', name: 'Kick', group: 'Drums', color: '#ff7a1a' },
  { id: 'snare', name: 'Snare', group: 'Drums', color: '#fb923c' },
  { id: 'clap', name: 'Clap', group: 'Drums', color: '#f472b6' },
  { id: 'hat', name: 'Closed Hat', group: 'Drums', color: '#facc15' },
  { id: 'openhat', name: 'Open Hat', group: 'Drums', color: '#fde047' },
  { id: 'bass', name: 'Sub Bass', group: 'Melodic', color: '#a855f7' },
  { id: 'keys', name: 'Warm Keys', group: 'Melodic', color: '#38bdf8' },
  { id: 'pluck', name: 'Pluck Synth', group: 'Melodic', color: '#34d399' },
];

/**
 * Per-groove sound design for the procedural Beat Maker voices.
 * `renderPattern` reads these values for every hit, so switching grooves
 * changes the actual synthesis (drum tuning/decay/drive, filter, melodic
 * voices, delay character and master colour) — not just the step pattern.
 */
export const DEFAULT_KIT_SOUND = {
  master: { gain: 0.8, threshold: -12, knee: 16, ratio: 3, attack: 0.004, release: 0.18, drive: 0, lowpass: 0 },
  delay: { mix: 0.22, timeSteps: 1.5, feedback: 0.27, tone: 2600 },
  kick: { wave: 'sine', startHz: 168, midHz: 54, endHz: 42, pitchTime: 0.085, decay: 0.42, level: 0.98, attack: 0.004, drive: 0, clickLevel: 0.22, clickHp: 1100, clickDecay: 0.022 },
  snare: { noise: 1850, q: 0.7, decay: 0.2, noiseLevel: 0.56, bodyHz: 205, bodyEndHz: 155, bodyDecay: 0.13, bodyLevel: 0.32, bodyWave: 'triangle', send: 0.12, drive: 0 },
  clap: { freq: 1180, q: 1.05, level: 0.4, burstLevel: 0.28, burstDecay: 0.022, tailDecay: 0.21, offsets: [0, 0.012, 0.024, 0.038], send: 0.14, drive: 0 },
  hat: { hp: 7600, openHp: 6200, peak: 9500, peakGain: 4, q: 0.8, closedDecay: 0.048, openDecay: 0.3, closedLevel: 0.26, openLevel: 0.23, metal: 0.35, metalBase: 540, metalLevel: 0.35 },
  bass: { subWave: 'sine', wave: 'sawtooth', waveLevel: 0.27, subLevel: 1, detune: 3, pitchDrop: 0, pitchTime: 0.05, filterStart: 560, filterEnd: 150, q: 2, level: 0.52, attack: 0.012, decayScale: 1, drive: 0 },
  keys: { voices: 'ep', level: 0.56, attack: 0.014, cutoff: 2500, q: 0.5, detune: -4, partialRatio: 2.002, partialGain: 0.22, durSteps: 4.2, minDur: 0.5, maxDur: 1.15, send: 0.2, drive: 0, fmRatio: 3.5, fmIndex: 0 },
  pluck: { wave: 'sawtooth', wave2: 'triangle', wave2Ratio: 1, wave2Gain: 0.45, detune: 8, filterStart: 2900, filterEnd: 430, q: 3, level: 0.22, attack: 0.006, decayScale: 1, release: 0.08, send: 0.34, drive: 0, fmRatio: 2, fmIndex: 0, subGain: 0 },
};

export const KIT_SOUNDS = {
  boombap: {
    master: { gain: 0.84, threshold: -10, ratio: 4, attack: 0.003, release: 0.22, drive: 0.16 },
    delay: { mix: 0.18, timeSteps: 1.5, feedback: 0.24, tone: 2100 },
    kick: { startHz: 150, midHz: 52, endHz: 41, pitchTime: 0.075, decay: 0.44, level: 1.05, attack: 0.003, drive: 0.24, clickLevel: 0.13, clickHp: 950, clickDecay: 0.018 },
    snare: { noise: 1550, q: 0.62, decay: 0.21, noiseLevel: 0.62, bodyHz: 198, bodyEndHz: 148, bodyDecay: 0.14, bodyLevel: 0.4, bodyWave: 'triangle', send: 0.14, drive: 0.16 },
    clap: { freq: 1080, q: 0.95, level: 0.38, burstLevel: 0.26, burstDecay: 0.024, tailDecay: 0.23, offsets: [0, 0.011, 0.023, 0.036], send: 0.16 },
    hat: { hp: 6900, openHp: 6000, peak: 8800, peakGain: 3.2, q: 0.8, closedDecay: 0.052, openDecay: 0.29, closedLevel: 0.24, openLevel: 0.21, metal: 0.28, metalBase: 500, metalLevel: 0.28 },
    bass: { subWave: 'sine', wave: 'sawtooth', waveLevel: 0.18, subLevel: 1, detune: 2, pitchDrop: 0.4, pitchTime: 0.05, filterStart: 460, filterEnd: 120, q: 1.6, level: 0.56, attack: 0.01, decayScale: 0.96, drive: 0.18 },
    keys: { voices: 'ep', level: 0.62, attack: 0.016, cutoff: 2150, q: 0.55, detune: -5, partialRatio: 2.002, partialGain: 0.24, durSteps: 4.4, minDur: 0.55, maxDur: 1.2, send: 0.16, drive: 0.08 },
    pluck: { wave: 'sawtooth', wave2: 'triangle', wave2Ratio: 1, wave2Gain: 0.38, detune: 7, filterStart: 2100, filterEnd: 430, q: 2.5, level: 0.22, attack: 0.006, decayScale: 1, release: 0.08, send: 0.22 },
  },
  trap: {
    master: { gain: 0.86, threshold: -9, ratio: 3.2, knee: 12, attack: 0.002, release: 0.14, drive: 0.06 },
    delay: { mix: 0.16, timeSteps: 1.5, feedback: 0.18, tone: 4200 },
    kick: { startHz: 195, midHz: 56, endHz: 38, pitchTime: 0.085, decay: 0.5, level: 1.08, attack: 0.002, drive: 0.34, clickLevel: 0.36, clickHp: 2100, clickDecay: 0.016 },
    snare: { noise: 2350, q: 0.85, decay: 0.105, noiseLevel: 0.54, bodyHz: 232, bodyEndHz: 178, bodyDecay: 0.075, bodyLevel: 0.28, bodyWave: 'triangle', send: 0.1, drive: 0.22 },
    clap: { freq: 1580, q: 1.3, level: 0.42, burstLevel: 0.3, burstDecay: 0.014, tailDecay: 0.125, offsets: [0, 0.008, 0.016, 0.025], send: 0.12, drive: 0.12 },
    hat: { hp: 9000, openHp: 8200, peak: 11200, peakGain: 5, q: 1, closedDecay: 0.026, openDecay: 0.18, closedLevel: 0.27, openLevel: 0.22, metal: 0.5, metalBase: 610, metalLevel: 0.46 },
    bass: { subWave: 'sine', wave: 'triangle', waveLevel: 0.1, subLevel: 1, detune: 0, pitchDrop: 2, pitchTime: 0.06, filterStart: 950, filterEnd: 170, q: 1.4, level: 0.66, attack: 0.004, decayScale: 1.1, drive: 0.42 },
    keys: { voices: 'bell', level: 0.46, attack: 0.004, cutoff: 3000, q: 0.5, detune: 0, partialRatio: 2.004, partialGain: 0.16, fmRatio: 3.5, fmIndex: 1.2, durSteps: 5.2, minDur: 0.65, maxDur: 1.35, send: 0.28, drive: 0.04 },
    pluck: { wave: 'sawtooth', wave2: 'square', wave2Ratio: 2.01, wave2Gain: 0.24, detune: 5, filterStart: 3600, filterEnd: 720, q: 3.8, level: 0.2, attack: 0.003, decayScale: 0.82, release: 0.05, send: 0.38 },
  },
  house: {
    master: { gain: 0.85, threshold: -10, ratio: 3.5, knee: 14, attack: 0.003, release: 0.16, drive: 0.14 },
    delay: { mix: 0.2, timeSteps: 1.5, feedback: 0.26, tone: 3400 },
    kick: { startHz: 175, midHz: 58, endHz: 46, pitchTime: 0.06, decay: 0.35, level: 1.06, attack: 0.002, drive: 0.38, clickLevel: 0.4, clickHp: 2500, clickDecay: 0.012 },
    snare: { noise: 2050, q: 0.75, decay: 0.14, noiseLevel: 0.55, bodyHz: 212, bodyEndHz: 162, bodyDecay: 0.095, bodyLevel: 0.34, bodyWave: 'triangle', send: 0.12, drive: 0.18 },
    clap: { freq: 1320, q: 1.15, level: 0.46, burstLevel: 0.3, burstDecay: 0.018, tailDecay: 0.18, offsets: [0, 0.011, 0.022, 0.034], send: 0.2, drive: 0.1 },
    hat: { hp: 7900, openHp: 7300, peak: 9800, peakGain: 4.4, q: 0.9, closedDecay: 0.032, openDecay: 0.27, closedLevel: 0.25, openLevel: 0.3, metal: 0.4, metalBase: 570, metalLevel: 0.38 },
    bass: { subWave: 'sine', wave: 'sawtooth', waveLevel: 0.34, subLevel: 0.9, detune: 4, pitchDrop: 0.35, pitchTime: 0.035, filterStart: 1450, filterEnd: 260, q: 3.6, level: 0.58, attack: 0.006, decayScale: 0.72, drive: 0.24 },
    keys: { voices: 'stab', level: 0.58, attack: 0.003, cutoff: 4300, q: 0.8, detune: 2, partialRatio: 2, partialGain: 0.18, durSteps: 2.1, minDur: 0.26, maxDur: 0.6, send: 0.24, drive: 0.08 },
    pluck: { wave: 'sawtooth', wave2: 'square', wave2Ratio: 1, wave2Gain: 0.32, detune: -6, filterStart: 3100, filterEnd: 780, q: 5, level: 0.2, attack: 0.003, decayScale: 0.85, release: 0.045, send: 0.42 },
  },
  lofi: {
    master: { gain: 0.8, threshold: -14, ratio: 2.4, knee: 20, attack: 0.006, release: 0.24, drive: 0.1, lowpass: 5200 },
    delay: { mix: 0.26, timeSteps: 1.75, feedback: 0.34, tone: 1900 },
    kick: { startHz: 128, midHz: 50, endHz: 42, pitchTime: 0.09, decay: 0.46, level: 0.98, attack: 0.004, drive: 0.1, clickLevel: 0.055, clickHp: 780, clickDecay: 0.015 },
    snare: { noise: 1250, q: 0.5, decay: 0.23, noiseLevel: 0.5, bodyHz: 178, bodyEndHz: 132, bodyDecay: 0.15, bodyLevel: 0.3, bodyWave: 'sine', send: 0.16, drive: 0.08 },
    clap: { freq: 960, q: 0.8, level: 0.3, burstLevel: 0.22, burstDecay: 0.03, tailDecay: 0.25, offsets: [0, 0.015, 0.031, 0.05], send: 0.18 },
    hat: { hp: 5000, openHp: 4400, peak: 6400, peakGain: 2.4, q: 0.7, closedDecay: 0.058, openDecay: 0.34, closedLevel: 0.2, openLevel: 0.18, metal: 0.1, metalBase: 460, metalLevel: 0.16 },
    bass: { subWave: 'sine', wave: 'triangle', waveLevel: 0.3, subLevel: 1, detune: 1, pitchDrop: 0.15, pitchTime: 0.06, filterStart: 420, filterEnd: 115, q: 1.2, level: 0.52, attack: 0.016, decayScale: 1.05, drive: 0.12 },
    keys: { voices: 'lofi', level: 0.58, attack: 0.04, cutoff: 1400, q: 0.65, detune: 6, partialRatio: 2, partialGain: 0.14, durSteps: 4.8, minDur: 0.6, maxDur: 1.25, send: 0.22, drive: 0.08 },
    pluck: { wave: 'sine', wave2: 'triangle', wave2Ratio: 2, wave2Gain: 0.3, detune: 4, filterStart: 1750, filterEnd: 420, q: 1.6, level: 0.24, attack: 0.008, decayScale: 1.3, release: 0.14, send: 0.3, fmRatio: 2, fmIndex: 0.45 },
  },
};

export const KITS = [
  {
    id: 'boombap',
    name: 'Boom Bap',
    blurb: 'Dusty head-nod drums, round sub and late-night keys.',
    accent: '#ff7a1a',
    sound: KIT_SOUNDS.boombap,
    base: {
      kick: [0, 7, 10], snare: [4, 12], clap: [], hat: [0, 2, 4, 6, 8, 10, 12, 14], openhat: [14],
      bass: [0, 7, 10], keys: [0, 6, 10], pluck: [2, 5, 9, 12, 15],
    },
    alt: { openhat: [6], pluck: [4, 13] },
    fill: { kick: [14], snare: [13, 15], hat: [13, 15], openhat: [14], bass: [14, 15], pluck: [12, 14] },
  },
  {
    id: 'trap',
    name: 'Trap',
    blurb: 'Hard 808-style kicks, snappy claps and rolling hi-hats.',
    accent: '#a855f7',
    base: {
      kick: [0, 3, 6, 10], snare: [4, 12], clap: [12], hat: [0, 2, 4, 6, 7, 8, 10, 12, 13, 14, 15], openhat: [8],
      bass: [0, 3, 6, 10, 14], keys: [0, 8], pluck: [4, 12],
    },
    alt: { hat: [1, 3, 5, 9, 11], kick: [11], pluck: [6, 14] },
    fill: { kick: [14], snare: [15], clap: [4, 15], hat: [11, 13, 14, 15], openhat: [15], bass: [13, 15], pluck: [11, 15] },
  },
  {
    id: 'house',
    name: 'House',
    blurb: 'Four-on-the-floor kick, open hats and piano stabs.',
    accent: '#0ea5e9',
    base: {
      kick: [0, 4, 8, 12], snare: [], clap: [4, 12], hat: [1, 3, 5, 7, 9, 11, 13, 15], openhat: [2, 6, 10, 14],
      bass: [0, 3, 6, 8, 11, 14], keys: [0, 6, 10, 12], pluck: [2, 5, 7, 10, 15],
    },
    alt: { openhat: [6, 14], clap: [4, 12], pluck: [4, 11] },
    fill: { kick: [14], openhat: [15], clap: [13, 15], keys: [14], pluck: [13, 14, 15], bass: [15] },
  },
  {
    id: 'lofi',
    name: 'Lo-Fi',
    blurb: 'Soft swing, mellow chords and sparse sparkling plucks.',
    accent: '#22c55e',
    base: {
      kick: [0, 7, 10], snare: [4, 12], clap: [], hat: [0, 2, 3, 6, 8, 10, 11, 14], openhat: [6],
      bass: [0, 7, 10], keys: [0, 5, 10], pluck: [2, 7, 12, 15],
    },
    alt: { keys: [0, 4, 10], openhat: [14], pluck: [3, 9] },
    fill: { kick: [14], hat: [13, 15], openhat: [14], pluck: [8, 11, 13, 15], keys: [12] },
  },
];

export const ROOTS = [
  { id: 'C', offset: 0 }, { id: 'C#', offset: 1 }, { id: 'D', offset: 2 }, { id: 'Eb', offset: 3 },
  { id: 'E', offset: 4 }, { id: 'F', offset: 5 }, { id: 'F#', offset: 6 }, { id: 'G', offset: 7 },
  { id: 'Ab', offset: 8 }, { id: 'A', offset: 9 }, { id: 'Bb', offset: 10 }, { id: 'B', offset: 11 },
];

export const MINOR = [0, 2, 3, 5, 7, 8, 10];
const BASS_DEGREES = [0, 0, 2, 0, 0, 4, 0, 2, 0, 0, 6, 0, 0, 4, 0, 2];
const CHORD_TABLE = [[0, 2, 4, 6], [1, 3, 5, 0], [2, 4, 6, 1], [3, 5, 0, 2], [4, 6, 1, 3], [0, 2, 4, 5]];
const CHORD_PICK = [0, 1, 2, 1, 3, 2, 1, 0, 4, 1, 3, 2, 1, 0, 2, 5];
const PLUCK_DEGREES = [0, 2, 4, 6, 4, 2, 1, 4, 0, 2, 5, 6, 4, 2, 3, 1];

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, over) {
  const out = {};
  for (const k of Object.keys(base)) {
    out[k] = Array.isArray(base[k]) ? [...base[k]] : isPlainObject(base[k]) ? deepMerge(base[k], {}) : base[k];
  }
  if (!isPlainObject(over)) return out;
  for (const k of Object.keys(over)) {
    if (isPlainObject(over[k]) && isPlainObject(out[k])) out[k] = deepMerge(out[k], over[k]);
    else if (Array.isArray(over[k])) out[k] = [...over[k]];
    else out[k] = over[k];
  }
  return out;
}

export function getKit(id) {
  return KITS.find((k) => k.id === id) || KITS[0];
}

/** Fully resolved voice config for a kit (defaults merged with kit overrides). */
export function getKitSound(id) {
  const kitId = KITS.some((k) => k.id === id) ? id : KITS[0].id;
  return deepMerge(DEFAULT_KIT_SOUND, KIT_SOUNDS[kitId] || {});
}

for (const kit of KITS) kit.sound = getKitSound(kit.id);

export function getRoot(key) {
  return ROOTS.find((r) => r.id === key) || ROOTS[0];
}

const mapStep = (stepFrom16, stepsPerBar) => Math.min(stepsPerBar - 1, Math.max(0, Math.round((stepFrom16 * stepsPerBar) / 16)));

/**
 * Build a pattern from a kit preset, repeating the one-bar groove for N bars.
 * opts: { grid: subdivision id, swing: 0..75, samples: { rowId: filename } }
 */
export function buildPattern(kitId = 'boombap', bars = 1, key = 'C', opts = {}) {
  const kit = getKit(kitId);
  const barCount = [1, 2, 4, 8].includes(Number(bars)) ? Number(bars) : 1;
  const grid = getSubdivision(opts.grid);
  const stepsPerBar = grid.stepsPerBar;
  const total = barCount * stepsPerBar;
  const rows = {};
  for (const row of ROWS) {
    const arr = new Array(total).fill(false);
    const base = kit.base[row.id] || [];
    const alt = kit.alt?.[row.id] || [];
    const fill = kit.fill?.[row.id] || [];
    for (let b = 0; b < barCount; b++) {
      for (const s of base) arr[b * stepsPerBar + mapStep(s, stepsPerBar)] = true;
      if (b % 2 === 1) for (const s of alt) arr[b * stepsPerBar + mapStep(s, stepsPerBar)] = true;
      if (b === barCount - 1 && barCount > 1) for (const s of fill) arr[b * stepsPerBar + mapStep(s, stepsPerBar)] = true;
    }
    rows[row.id] = arr;
  }
  const pattern = {
    kitId: kit.id, bars: barCount, key: getRoot(key).id, grid: grid.id,
    swing: clampSwing(opts.swing ?? 0, grid.id), rows,
  };
  if (opts.samples && typeof opts.samples === 'object') {
    const names = {};
    for (const row of ROWS) if (typeof opts.samples[row.id] === 'string' && opts.samples[row.id]) names[row.id] = opts.samples[row.id].slice(0, 80);
    if (Object.keys(names).length) pattern.samples = names;
  }
  return pattern;
}

export function toggleStep(pattern, rowId, step) {
  const total = patternTotalSteps(pattern);
  const prev = Array.isArray(pattern.rows[rowId]) ? pattern.rows[rowId] : new Array(total).fill(false);
  const base = new Array(total).fill(false);
  for (let i = 0; i < total; i++) base[i] = Boolean(prev[i]);
  if (step >= 0 && step < total) base[step] = !base[step];
  return { ...pattern, rows: { ...pattern.rows, [rowId]: base } };
}

export function clearPattern(pattern) {
  const total = patternTotalSteps(pattern);
  const rows = {};
  for (const row of ROWS) rows[row.id] = new Array(total).fill(false);
  return { ...pattern, rows };
}

/** Resize a pattern to new bars/grid, zooming existing hits onto the new step grid. */
export function resizePattern(pattern, nextBars, nextGrid) {
  const barCount = [1, 2, 4, 8].includes(Number(nextBars)) ? Number(nextBars) : 1;
  const grid = getSubdivision(nextGrid || pattern.grid);
  const oldSpb = patternStepsPerBar(pattern);
  const newSpb = grid.stepsPerBar;
  const oldTotal = patternTotalSteps(pattern);
  const total = barCount * newSpb;
  const rows = {};
  for (const row of ROWS) {
    const prev = pattern.rows[row.id] || [];
    const arr = new Array(total).fill(false);
    for (let i = 0; i < total; i++) {
      const bar = Math.floor(i / newSpb);
      const inBar = i % newSpb;
      const oldBar = bar % Math.max(1, Math.round(pattern.bars || 1));
      if (oldSpb === newSpb) {
        const oldIdx = oldBar * oldSpb + inBar;
        arr[i] = oldIdx < oldTotal ? Boolean(prev[oldIdx]) : Boolean(prev[inBar + Math.floor(i / (pattern.bars * oldSpb)) * oldSpb]);
      } else {
        // Map this step's relative position in the bar back to the old grid.
        const oldInBar = Math.min(oldSpb - 1, Math.round((inBar * oldSpb) / newSpb));
        const near = [oldInBar, oldInBar - 1, oldInBar + 1].filter((x) => x >= 0 && x < oldSpb);
        arr[i] = near.some((x) => Boolean(prev[oldBar * oldSpb + x]));
      }
    }
    rows[row.id] = arr;
  }
  return { ...pattern, bars: barCount, grid: grid.id, swing: clampSwing(pattern.swing, grid.id), rows };
}

export function patternHitCount(pattern) {
  let n = 0;
  for (const row of ROWS) for (const v of pattern.rows[row.id] || []) if (v) n++;
  return n;
}

/**
 * Render a pattern to a stereo AudioBuffer using OfflineAudioContext.
 * The returned clip includes a short tail so delay/release tails are not cut off.
 */
export async function renderPattern(pattern, bpm = 92, opts = {}) {
  const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtor) throw new Error('Offline rendering is not supported in this browser.');
  if (patternHitCount(pattern) === 0) throw new Error('Turn on at least one step in the grid first.');
  const safeBpm = Math.min(240, Math.max(40, Number(bpm) || 92));
  const grid = patternGrid(pattern);
  const stepsPerBar = grid.stepsPerBar;
  const stepDur = 60 / safeBpm / grid.stepsPerBeat;
  const totalSteps = patternTotalSteps(pattern);
  const loopDur = totalSteps * stepDur;
  const swingAmt = clampSwing(pattern.swing, grid.id) / 100;
  const tail = 1.5;
  const sampleRate = 44100;
  const frames = Math.ceil((loopDur + tail) * sampleRate);
  const ctx = new OfflineCtor(2, frames, sampleRate);

  /* Per-kit sound design (all voices below read this config). */
  const sound = getKitSound(pattern.kitId);

  const shaperFor = (amount) => {
    const amt = Math.max(0, Number(amount) || 0);
    if (amt <= 0.01) return null;
    const shaper = ctx.createWaveShaper();
    const k = 1 + amt * 8;
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * k) / Math.tanh(k);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    return shaper;
  };
  const routeOut = (node, dest, amount) => {
    const shaper = shaperFor(amount);
    if (shaper) { node.connect(shaper); shaper.connect(dest); } else node.connect(dest);
  };

  /* Master chain: gain → glue compressor → kit drive → kit tone filter */
  const master = ctx.createGain();
  master.gain.value = sound.master.gain;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = sound.master.threshold;
  comp.knee.value = sound.master.knee;
  comp.ratio.value = sound.master.ratio;
  comp.attack.value = sound.master.attack;
  comp.release.value = sound.master.release;
  master.connect(comp);
  let masterOut = comp;
  const masterDrive = shaperFor(sound.master.drive);
  if (masterDrive) { masterOut.connect(masterDrive); masterOut = masterDrive; }
  if (sound.master.lowpass > 0) {
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = sound.master.lowpass;
    tone.Q.value = 0.7;
    masterOut.connect(tone);
    masterOut = tone;
  }
  masterOut.connect(ctx.destination);

  /* Tempo delay bus */
  const delaySend = ctx.createGain();
  delaySend.gain.value = sound.delay.mix;
  const delay = ctx.createDelay(1.0);
  delay.delayTime.value = Math.min(0.65, Math.max(0.12, stepDur * sound.delay.timeSteps));
  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.value = sound.delay.tone;
  const feedback = ctx.createGain();
  feedback.gain.value = sound.delay.feedback;
  delaySend.connect(delay);
  delay.connect(delayFilter);
  delayFilter.connect(master);
  delayFilter.connect(feedback);
  feedback.connect(delay);

  /* Shared white noise */
  const noiseLen = Math.floor(sampleRate * 2);
  const noise = ctx.createBuffer(1, noiseLen, sampleRate);
  const noiseData = noise.getChannelData(0);
  for (let i = 0; i < noiseLen; i++) noiseData[i] = Math.random() * 2 - 1;
  const noiseSource = (t, maxDur) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const offset = Math.random() * Math.max(0, 1.9 - maxDur);
    src.start(t, offset, Math.min(maxDur, 1.6));
    return src;
  };

  /* ---------------------------- Instruments ---------------------------- */

  const kCfg = sound.kick;
  const kick = (t, vel = 1) => {
    const osc = ctx.createOscillator();
    osc.type = kCfg.wave || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, kCfg.startHz), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, kCfg.midHz), t + Math.max(0.005, kCfg.pitchTime));
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, kCfg.endHz),
      t + Math.max(kCfg.pitchTime + 0.04, kCfg.decay * 0.82),
    );
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, kCfg.level * vel), t + Math.max(0.001, kCfg.attack));
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.06, kCfg.decay));
    osc.connect(g);
    routeOut(g, master, kCfg.drive);
    osc.start(t);
    osc.stop(t + Math.max(0.08, kCfg.decay) + 0.04);

    if (kCfg.clickLevel > 0.005) {
      const click = noiseSource(t, kCfg.clickDecay + 0.01);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = kCfg.clickHp;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(Math.max(0.0001, kCfg.clickLevel * vel), t);
      cg.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.006, kCfg.clickDecay));
      click.connect(hp);
      hp.connect(cg);
      cg.connect(master);
    }
  };

  const sCfg = sound.snare;
  const snare = (t, vel = 1) => {
    const sShaper = shaperFor(sCfg.drive);
    const src = noiseSource(t, Math.max(0.26, sCfg.decay + 0.08));
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = sCfg.noise;
    bp.Q.value = sCfg.q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.001, sCfg.noiseLevel * vel), t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.05, sCfg.decay));
    src.connect(bp);
    bp.connect(g);
    if (sShaper) { g.connect(sShaper); sShaper.connect(master); } else g.connect(master);
    const send = ctx.createGain();
    send.gain.value = sCfg.send;
    g.connect(send);
    send.connect(delaySend);

    const body = ctx.createOscillator();
    body.type = sCfg.bodyWave || 'triangle';
    body.frequency.setValueAtTime(Math.max(30, sCfg.bodyHz), t);
    body.frequency.exponentialRampToValueAtTime(
      Math.max(25, sCfg.bodyEndHz),
      t + Math.max(0.02, sCfg.bodyDecay * 0.77),
    );
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t);
    bg.gain.linearRampToValueAtTime(Math.max(0.001, sCfg.bodyLevel * vel), t + 0.002);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.03, sCfg.bodyDecay));
    body.connect(bg);
    if (sShaper) bg.connect(sShaper); else bg.connect(master);
    body.start(t);
    body.stop(t + Math.max(0.05, sCfg.bodyDecay) + 0.03);
  };

  const cCfg = sound.clap;
  const clap = (t, vel = 1) => {
    const offsets = Array.isArray(cCfg.offsets) && cCfg.offsets.length ? cCfg.offsets : [0, 0.012, 0.024, 0.038];
    const maxTail = Math.max(0.05, cCfg.tailDecay);
    offsets.forEach((off, i) => {
      const last = i === offsets.length - 1;
      const src = noiseSource(t + off, maxTail + 0.12);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = cCfg.freq;
      bp.Q.value = cCfg.q;
      const g = ctx.createGain();
      const tone = last ? cCfg.level : cCfg.burstLevel;
      const decay = last ? maxTail : Math.max(0.008, cCfg.burstDecay);
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.linearRampToValueAtTime(Math.max(0.001, tone * vel), t + off + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + decay);
      src.connect(bp);
      bp.connect(g);
      routeOut(g, master, cCfg.drive);
      if (last) {
        const send = ctx.createGain();
        send.gain.value = cCfg.send;
        g.connect(send);
        send.connect(delaySend);
      }
    });
  };

  const hCfg = sound.hat;
  const hat = (t, vel = 1, open = false) => {
    const decay = Math.max(0.02, open ? hCfg.openDecay : hCfg.closedDecay);
    const src = noiseSource(t, decay + 0.06);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = open ? hCfg.openHp : hCfg.hp;
    const bp = ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.value = hCfg.peak;
    bp.gain.value = hCfg.peakGain;
    bp.Q.value = hCfg.q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.001, (open ? hCfg.openLevel : hCfg.closedLevel) * vel), t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(master);

    // Metallic square partials give each kit's hat its own character.
    if (hCfg.metal > 0.01 && hCfg.metalLevel > 0.01) {
      const metalHp = ctx.createBiquadFilter();
      metalHp.type = 'highpass';
      metalHp.frequency.value = Math.max(2000, hCfg.metalBase * 2);
      const mg = ctx.createGain();
      mg.gain.value = Math.max(0.001, hCfg.metal * hCfg.metalLevel * 0.18 * vel);
      for (const ratio of [1, 1.47, 1.83]) {
        const o = ctx.createOscillator();
        o.type = 'square';
        o.frequency.value = hCfg.metalBase * ratio;
        o.connect(metalHp);
        o.start(t);
        o.stop(t + decay + 0.03);
      }
      metalHp.connect(mg);
      mg.connect(g);
    }
  };

  const bCfg = sound.bass;
  const bass = (t, midi, dur, vel = 1) => {
    const f = midiToFreq(midi);
    const endT = Math.max(0.07, dur * (bCfg.decayScale || 1));
    const drop = Math.max(0, Number(bCfg.pitchDrop) || 0);
    const startF = f * Math.pow(2, drop / 12);

    const sub = ctx.createOscillator();
    sub.type = bCfg.subWave || 'sine';
    sub.frequency.setValueAtTime(Math.max(20, startF), t);
    if (drop > 0.001) sub.frequency.exponentialRampToValueAtTime(Math.max(20, f), t + Math.max(0.01, bCfg.pitchTime));

    const saw = ctx.createOscillator();
    saw.type = bCfg.wave || 'sawtooth';
    saw.frequency.setValueAtTime(Math.max(20, startF), t);
    if (drop > 0.001) saw.frequency.exponentialRampToValueAtTime(Math.max(20, f), t + Math.max(0.01, bCfg.pitchTime));
    saw.detune.value = bCfg.detune;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = bCfg.q;
    lp.frequency.setValueAtTime(Math.max(40, bCfg.filterStart), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(40, bCfg.filterEnd), t + Math.max(0.08, endT));

    const subGain = ctx.createGain();
    subGain.gain.value = bCfg.subLevel;
    const sawGain = ctx.createGain();
    sawGain.gain.value = bCfg.waveLevel;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.001, bCfg.level * vel), t + Math.max(0.002, bCfg.attack));
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(endT, bCfg.attack + 0.03));
    sub.connect(subGain);
    subGain.connect(g);
    saw.connect(lp);
    lp.connect(sawGain);
    sawGain.connect(g);
    routeOut(g, master, bCfg.drive);
    sub.start(t);
    saw.start(t);
    sub.stop(t + endT + 0.05);
    saw.stop(t + endT + 0.05);
  };

  const eCfg = sound.keys;
  const keys = (t, midis, dur, vel = 1) => {
    const voice = eCfg.voices || 'ep';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = eCfg.cutoff;
    lp.Q.value = eCfg.q;
    routeOut(lp, master, eCfg.drive);
    const send = ctx.createGain();
    send.gain.value = eCfg.send;
    lp.connect(send);
    send.connect(delaySend);

    const peak = Math.min(0.22, (eCfg.level / Math.max(1, midis.length)) * vel);
    for (const m of midis) {
      const f = midiToFreq(m);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(Math.max(0.0005, peak), t + Math.max(0.001, eCfg.attack));
      if (voice === 'stab') {
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.34), t + Math.max(0.06, dur * 0.42));
        g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.1, dur));
      } else {
        g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.12, dur));
      }
      g.connect(lp);

      const o1 = ctx.createOscillator();
      o1.type = voice === 'bell' ? 'sine' : voice === 'stab' ? 'sawtooth' : 'triangle';
      o1.frequency.value = f;
      o1.detune.value = eCfg.detune;
      o1.connect(g);
      o1.start(t);
      o1.stop(t + dur + 0.08);

      const partial = ctx.createOscillator();
      partial.type = voice === 'stab' ? 'square' : 'sine';
      partial.frequency.value = f * eCfg.partialRatio;
      partial.detune.value = voice === 'stab' ? -eCfg.detune * 0.5 : 0;
      const pg = ctx.createGain();
      pg.gain.value = eCfg.partialGain;
      partial.connect(pg);
      pg.connect(g);
      partial.start(t);
      partial.stop(t + dur + 0.08);

      if (voice === 'bell' && eCfg.fmIndex > 0) {
        const mod = ctx.createOscillator();
        mod.type = 'sine';
        mod.frequency.value = f * eCfg.fmRatio;
        const mg = ctx.createGain();
        mg.gain.value = f * eCfg.fmIndex * 0.7;
        mod.connect(mg);
        mg.connect(o1.frequency);
        mod.start(t);
        mod.stop(t + dur + 0.08);
      }
      if (voice === 'ep' || voice === 'lofi') {
        const sub = ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.value = f * 0.5;
        const sg = ctx.createGain();
        sg.gain.value = voice === 'lofi' ? 0.24 : 0.1;
        sub.connect(sg);
        sg.connect(g);
        sub.start(t);
        sub.stop(t + dur + 0.08);
      }
    }
  };

  const pCfg = sound.pluck;
  const pluck = (t, midi, dur, vel = 1) => {
    const f = midiToFreq(midi);
    const bodyDur = Math.max(0.08, dur * (pCfg.decayScale || 1));
    const endT = t + bodyDur + Math.max(0.02, pCfg.release);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = pCfg.q;
    lp.frequency.setValueAtTime(Math.max(60, pCfg.filterStart), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(60, pCfg.filterEnd), t + bodyDur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.001, pCfg.level * vel), t + Math.max(0.001, pCfg.attack));
    g.gain.exponentialRampToValueAtTime(0.0001, endT);

    const sources = [];
    const osc = ctx.createOscillator();
    osc.type = pCfg.wave || 'sawtooth';
    osc.frequency.value = f;
    osc.connect(lp);
    sources.push(osc);
    if (pCfg.wave2Gain > 0.001) {
      const osc2 = ctx.createOscillator();
      osc2.type = pCfg.wave2 || 'triangle';
      osc2.frequency.value = f * (pCfg.wave2Ratio || 1);
      osc2.detune.value = pCfg.detune;
      const o2g = ctx.createGain();
      o2g.gain.value = pCfg.wave2Gain;
      osc2.connect(o2g);
      o2g.connect(lp);
      sources.push(osc2);
    }
    if (pCfg.subGain > 0.001) {
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = f * 0.5;
      const sg = ctx.createGain();
      sg.gain.value = pCfg.subGain;
      sub.connect(sg);
      sg.connect(lp);
      sources.push(sub);
    }
    if (pCfg.fmIndex > 0.001) {
      const mod = ctx.createOscillator();
      mod.type = 'sine';
      mod.frequency.value = f * (pCfg.fmRatio || 2);
      const mg = ctx.createGain();
      mg.gain.value = f * pCfg.fmIndex;
      mod.connect(mg);
      mg.connect(osc.frequency);
      sources.push(mod);
    }
    lp.connect(g);
    routeOut(g, master, pCfg.drive);
    const send = ctx.createGain();
    send.gain.value = pCfg.send;
    g.connect(send);
    send.connect(delaySend);
    for (const src of sources) {
      src.start(t);
      src.stop(endT + 0.04);
    }
  };

  /* --------------------------- Custom samples -------------------------- */
  // User-uploaded samples replace the procedural voice on their row. They are
  // decoded AudioBuffers supplied by Beat Maker (or a pattern's stored buffers).
  const samples = {};
  for (const row of ROWS) {
    const buf = opts?.samples?.[row.id];
    if (buf && typeof buf.getChannelData === 'function' && buf.length > 0) samples[row.id] = buf;
  }
  const playSample = (buf, t, vel = 1) => {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = 0.92 * vel;
    src.connect(g);
    g.connect(master);
    src.start(t);
  };

  /* ------------------------------ Sequence ----------------------------- */

  const rows = pattern.rows;
  const root = getRoot(pattern.key).offset;
  const idx16 = (s) => Math.min(15, Math.floor((s * 16) / stepsPerBar));
  for (let step = 0; step < totalSteps; step++) {
    // Swing pushes every second step later (max 2/3 of a step at 75%).
    const t = step * stepDur + (step % 2 === 1 ? stepDur * swingAmt * (2 / 3) : 0);
    const s = step % stepsPerBar;
    const m = idx16(s);
    if (rows.kick?.[step]) { if (samples.kick) playSample(samples.kick, t, 1); else kick(t, 1); }
    if (rows.snare?.[step]) { if (samples.snare) playSample(samples.snare, t, 0.95); else snare(t, 0.95); }
    if (rows.clap?.[step]) { if (samples.clap) playSample(samples.clap, t, 0.95); else clap(t, 0.95); }
    if (rows.hat?.[step]) {
      // Alternate velocities a little so the hat groove breathes.
      const vel = s % 4 === 0 ? 0.92 : s % 2 === 0 ? 0.74 : 0.62;
      if (samples.hat) playSample(samples.hat, t, vel); else hat(t, vel, false);
    }
    if (rows.openhat?.[step]) { if (samples.openhat) playSample(samples.openhat, t, 0.9); else hat(t, 0.9, true); }
    if (rows.bass?.[step]) {
      if (samples.bass) playSample(samples.bass, t, 1);
      else {
        const deg = BASS_DEGREES[m];
        const midi = 36 + root + MINOR[deg % 7];
        bass(t, midi, Math.min(grid.stepsPerBeat >= 6 ? 0.34 : 0.62, stepDur * (grid.stepsPerBeat >= 6 ? 2.15 : 2.15)));
      }
    }
    if (rows.keys?.[step]) {
      if (samples.keys) playSample(samples.keys, t, 1);
      else {
        const chord = CHORD_TABLE[CHORD_PICK[m]];
        const notes = chord.map((di) => 60 + root + MINOR[di % 7] + 12 * Math.floor(di / 7));
        const kDur = Math.max(sound.keys.minDur, Math.min(sound.keys.maxDur, stepDur * sound.keys.durSteps));
        keys(t, notes, kDur);
      }
    }
    if (rows.pluck?.[step]) {
      if (samples.pluck) playSample(samples.pluck, t, 1);
      else {
        const deg = PLUCK_DEGREES[m];
        const midi = 72 + root + MINOR[deg % 7];
        pluck(t, midi, Math.max(0.14, Math.min(0.34, stepDur * 1.35)));
      }
    }
  }

  return ctx.startRendering();
}

export function kitTrackName(pattern, bpm) {
  return `${getKit(pattern.kitId).name} Beat · ${bpm} BPM`;
}
