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

export const KITS = [
  {
    id: 'boombap',
    name: 'Boom Bap',
    blurb: 'Dusty head-nod drums, round sub and late-night keys.',
    accent: '#ff7a1a',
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

export function getKit(id) {
  return KITS.find((k) => k.id === id) || KITS[0];
}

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

  /* Master chain */
  const master = ctx.createGain();
  master.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 16;
  comp.ratio.value = 3;
  comp.attack.value = 0.004;
  comp.release.value = 0.18;
  master.connect(comp);
  comp.connect(ctx.destination);

  /* Tempo delay bus */
  const delaySend = ctx.createGain();
  delaySend.gain.value = 0.22;
  const delay = ctx.createDelay(1.0);
  delay.delayTime.value = Math.min(0.52, Math.max(0.16, stepDur * 1.5));
  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.value = 2600;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.27;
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

  const kick = (t, vel = 1) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(168, t);
    osc.frequency.exponentialRampToValueAtTime(54, t + 0.085);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.38);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.98 * vel, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + 0.46);

    const click = noiseSource(t, 0.03);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1100;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.22 * vel, t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
    click.connect(hp);
    hp.connect(cg);
    cg.connect(master);
  };

  const snare = (t, vel = 1) => {
    const src = noiseSource(t, 0.26);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1850;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.56 * vel, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    src.connect(bp);
    bp.connect(g);
    g.connect(master);
    const send = ctx.createGain();
    send.gain.value = 0.12;
    g.connect(send);
    send.connect(delaySend);

    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(205, t);
    body.frequency.exponentialRampToValueAtTime(155, t + 0.1);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t);
    bg.gain.linearRampToValueAtTime(0.32 * vel, t + 0.002);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    body.connect(bg);
    bg.connect(master);
    body.start(t);
    body.stop(t + 0.16);
  };

  const clap = (t, vel = 1) => {
    const offsets = [0, 0.012, 0.024, 0.038];
    offsets.forEach((off, i) => {
      const last = i === offsets.length - 1;
      const src = noiseSource(t + off, 0.34);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1180;
      bp.Q.value = 1.05;
      const g = ctx.createGain();
      const tone = last ? 0.4 : 0.28;
      const decay = last ? 0.21 : 0.022;
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.linearRampToValueAtTime(tone * vel, t + off + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + decay);
      src.connect(bp);
      bp.connect(g);
      g.connect(master);
      if (last) {
        const send = ctx.createGain();
        send.gain.value = 0.14;
        g.connect(send);
        send.connect(delaySend);
      }
    });
  };

  const hat = (t, vel = 1, open = false) => {
    const decay = open ? 0.3 : 0.048;
    const src = noiseSource(t, decay + 0.05);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = open ? 6200 : 7600;
    const bp = ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.value = 9500;
    bp.gain.value = 4;
    bp.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime((open ? 0.23 : 0.26) * vel, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(master);
  };

  const bass = (t, midi, dur) => {
    const f = midiToFreq(midi);
    const sine = ctx.createOscillator();
    sine.type = 'sine';
    sine.frequency.value = f;
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = f;
    saw.detune.value = 3;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(560, t);
    lp.frequency.exponentialRampToValueAtTime(150, t + Math.max(0.08, dur));
    const sawGain = ctx.createGain();
    sawGain.gain.value = 0.27;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.52, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    saw.connect(lp);
    lp.connect(sawGain);
    sawGain.connect(g);
    sine.connect(g);
    g.connect(master);
    sine.start(t);
    saw.start(t);
    sine.stop(t + dur + 0.04);
    saw.stop(t + dur + 0.04);
  };

  const keys = (t, midis, dur, vel = 1) => {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2500;
    lp.Q.value = 0.5;
    lp.connect(master);
    const send = ctx.createGain();
    send.gain.value = 0.2;
    lp.connect(send);
    send.connect(delaySend);
    const peak = Math.min(0.15, (0.56 / Math.max(1, midis.length)) * vel);
    for (const m of midis) {
      const o1 = ctx.createOscillator();
      o1.type = 'triangle';
      o1.frequency.value = midiToFreq(m);
      o1.detune.value = -4;
      const o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = midiToFreq(m) * 2.002;
      const o2g = ctx.createGain();
      o2g.gain.value = 0.22;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o1.connect(g);
      o2.connect(o2g);
      o2g.connect(g);
      g.connect(lp);
      o1.start(t);
      o2.start(t);
      o1.stop(t + dur + 0.05);
      o2.stop(t + dur + 0.05);
    }
  };

  const pluck = (t, midi, dur, vel = 1) => {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = midiToFreq(midi);
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = midiToFreq(midi);
    osc2.detune.value = 8;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 3;
    lp.frequency.setValueAtTime(2900, t);
    lp.frequency.exponentialRampToValueAtTime(430, t + Math.max(0.1, dur));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.22 * vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
    osc.connect(lp);
    osc2.connect(lp);
    lp.connect(g);
    g.connect(master);
    const send = ctx.createGain();
    send.gain.value = 0.34;
    g.connect(send);
    send.connect(delaySend);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + dur + 0.12);
    osc2.stop(t + dur + 0.12);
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
        keys(t, notes, Math.max(0.5, Math.min(1.15, stepDur * 4.2)));
      }
    }
    if (rows.pluck?.[step]) {
      if (samples.pluck) playSample(samples.pluck, t, 1);
      else {
        const deg = PLUCK_DEGREES[m];
        const midi = 72 + root + MINOR[deg % 7];
        pluck(t, midi, Math.max(0.14, Math.min(0.3, stepDur * 1.35)));
      }
    }
  }

  return ctx.startRendering();
}

export function kitTrackName(pattern, bpm) {
  return `${getKit(pattern.kitId).name} Beat · ${bpm} BPM`;
}
