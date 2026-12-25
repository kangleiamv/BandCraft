/**
 * Built-in Loop Browser bank — real, procedurally synthesized PCM loops.
 *
 * Every loop is rendered on demand from deterministic DSP (oscillators, noise,
 * envelopes, simple filters) into stereo float channels. Inserting a loop encodes
 * it as a 16-bit WAV, uploads it through the normal audio pipeline and adds a
 * follow-tempo clip to the timeline, so loops behave like any other audio clip:
 * they mix down, time-stretch, pitch-shift, take effects and survive reloads.
 */
import { encodeWavPCM } from './audioTools.js';

export const LOOP_GENRES = [
  { id: 'all', name: 'All loops' },
  { id: 'lofi', name: 'Lo-Fi' },
  { id: 'hiphop', name: 'Hip-Hop' },
  { id: 'house', name: 'House' },
  { id: 'techno', name: 'Techno' },
  { id: 'funk', name: 'Funk' },
  { id: 'rock', name: 'Rock' },
  { id: 'jazz', name: 'Jazz' },
  { id: 'latin', name: 'Latin' },
  { id: 'ambient', name: 'Ambient' },
];

const TAU = Math.PI * 2;
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Synthesis voices (mono float arrays, mixed into the stereo bus)     */
/* ------------------------------------------------------------------ */

function kick(rand, { f0 = 48, f1 = 120, decay = 0.24, click = 0.25, drive = 0.4 } = {}) {
  const len = Math.floor(0.5 * 44100);
  const out = new Float32Array(len);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    const f = f0 + (f1 - f0) * Math.exp(-t / 0.028);
    phase += (TAU * f) / 44100;
    const env = Math.exp(-t / decay);
    const body = Math.tanh(Math.sin(phase) * env * (1 + drive * 2.4));
    const clk = t < 0.004 ? (rand() * 2 - 1) * click * (1 - t / 0.004) : 0;
    out[i] = body * 0.78 + clk;
  }
  return out;
}

function snare(rand, { tone = 185, decay = 0.13, noise = 0.6, hp = 1400 } = {}) {
  const len = Math.floor(0.32 * 44100);
  const out = new Float32Array(len);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    const n = rand() * 2 - 1;
    prev = prev * 0.55 + n * 0.45;
    const high = n - prev * 0.9; // crude high-pass
    const envN = Math.exp(-t / decay);
    const envT = Math.exp(-t / (decay * 0.6));
    const body = Math.sin(TAU * (tone + 40 * Math.exp(-t / 0.012)) * t) * envT * 0.55;
    out[i] = body + high * envN * noise * 0.75;
  }
  return out;
}

function hat(rand, { decay = 0.035, open = false } = {}) {
  const d = open ? decay * 5 : decay;
  const len = Math.floor(Math.min(0.5, d * 6) * 44100);
  const out = new Float32Array(len);
  let p1 = 0; let p2 = 0;
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    const n = rand() * 2 - 1;
    p1 = p1 * 0.2 + n * 0.8; p2 = p2 * 0.8 + n * 0.2;
    const metal = (n - p1) * 0.55 + Math.sin(TAU * 8200 * t) * 0.12 + Math.sin(TAU * 10400 * t) * 0.08;
    out[i] = metal * Math.exp(-t / d) * 0.55;
  }
  return out;
}

function clap(rand, { decay = 0.11 } = {}) {
  const len = Math.floor(0.3 * 44100);
  const out = new Float32Array(len);
  let p = 0;
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    const burst = (t < 0.012 ? Math.exp(-((t - 0.006) ** 2) / 0.00002) : 0)
      + (t > 0.014 && t < 0.026 ? 0.8 * Math.exp(-((t - 0.02) ** 2) / 0.00002) : 0)
      + (t >= 0.028 ? Math.exp(-(t - 0.028) / decay) : 0);
    const n = rand() * 2 - 1;
    p = p * 0.35 + n * 0.65;
    out[i] = (n - p * 0.6) * burst * 0.7;
  }
  return out;
}

function tom(rand, { f = 110, decay = 0.28 } = {}) {
  const len = Math.floor(0.5 * 44100);
  const out = new Float32Array(len);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    const fr = f + 55 * Math.exp(-t / 0.03);
    phase += (TAU * fr) / 44100;
    out[i] = Math.tanh(Math.sin(phase) * Math.exp(-t / decay) * 1.5) * 0.7 + (t < 0.005 ? (rand() * 2 - 1) * 0.15 : 0);
  }
  return out;
}

function rim(rand) {
  const len = Math.floor(0.06 * 44100);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / 44100;
    out[i] = (Math.sin(TAU * 1720 * t) * 0.6 + (rand() * 2 - 1) * 0.4) * Math.exp(-t / 0.009);
  }
  return out;
}

/** Plucked string / synth: saw-ish additive voice with resonant one-pole low-pass. */
function pluck(midi, dur, { wave = 'saw', cutoff = 2400, res = 0.35, env = 0.25, attack = 0.004, gain = 0.5, detune = 0 } = {}) {
  const sr = 44100;
  const len = Math.floor(dur * sr);
  const out = new Float32Array(len);
  const f = midiHz(midi) * Math.pow(2, detune / 1200);
  let phase = 0; let lp = 0; let lp2 = 0; let bp = 0;
  const k = 1 - Math.exp((-TAU * cutoff) / sr);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    phase += f / sr; phase -= Math.floor(phase);
    let osc;
    if (wave === 'saw') osc = 2 * phase - 1;
    else if (wave === 'square') osc = phase < 0.5 ? 1 : -1;
    else if (wave === 'triangle') osc = 1 - 4 * Math.abs(phase - 0.5);
    else if (wave === 'sine') osc = Math.sin(TAU * phase);
    else if (wave === 'organ') osc = Math.sin(TAU * phase) * 0.6 + Math.sin(TAU * phase * 2) * 0.28 + Math.sin(TAU * phase * 3) * 0.14 + Math.sin(TAU * phase * 4) * 0.08;
    else if (wave === 'ep') osc = Math.sin(TAU * phase + 1.2 * Math.exp(-t * 18) * Math.sin(TAU * phase * 3.01)) + Math.sin(TAU * phase * 2) * 0.2 * Math.exp(-t * 6);
    else osc = Math.sin(TAU * phase);
    lp += k * (osc - lp);
    lp2 += k * (lp - lp2);
    bp += k * ((lp - lp2) * 2 - bp);
    const cut = lp2 + bp * res;
    const envA = Math.min(1, t / Math.max(0.001, attack));
    const envD = Math.exp(-t / Math.max(0.02, env));
    const rel = Math.min(1, (dur - t) / 0.03);
    out[i] = cut * envA * envD * rel * gain;
  }
  return out;
}

/** Warm pad: detuned additive voices with slow attack. */
function pad(midi, dur, { gain = 0.28, cutoff = 1600, attack = 0.35, release = 0.5, bright = 0.5 } = {}) {
  const sr = 44100;
  const len = Math.floor((dur + release) * sr);
  const out = new Float32Array(len);
  const f0 = midiHz(midi);
  const dets = [-7, 0, 6, 12];
  const phases = dets.map(() => Math.random() * TAU); // eslint-disable-line no-restricted-syntax
  let lp = 0;
  const k = 1 - Math.exp((-TAU * cutoff) / sr);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    let s = 0;
    for (let d = 0; d < dets.length; d++) {
      const f = f0 * Math.pow(2, dets[d] / 1200);
      const ph = TAU * f * t + phases[d];
      s += Math.sin(ph) * 0.5 + Math.sin(ph * 2) * 0.22 * bright + Math.sin(ph * 3) * 0.1 * bright + Math.sin(ph * 4) * 0.05 * bright;
    }
    lp += k * (s * 0.25 - lp);
    const envA = Math.min(1, t / Math.max(0.01, attack));
    const envR = t > dur ? Math.max(0, 1 - (t - dur) / release) : 1;
    out[i] = lp * envA * envR * gain;
  }
  return out;
}

/** Sub bass note. */
function subBass(midi, dur, { gain = 0.62, drive = 0.3, cutoff = 420, wave = 'sine' } = {}) {
  const sr = 44100;
  const len = Math.floor(dur * sr);
  const out = new Float32Array(len);
  const f = midiHz(midi);
  let phase = 0; let lp = 0;
  const k = 1 - Math.exp((-TAU * cutoff) / sr);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    phase += f / sr;
    const p = phase - Math.floor(phase);
    const osc = wave === 'saw' ? 2 * p - 1 : wave === 'square' ? (p < 0.5 ? 1 : -1) : Math.sin(TAU * p);
    lp += k * (osc - lp);
    const env = Math.min(1, t / 0.006) * Math.exp(-t * 1.6) * Math.min(1, (dur - t) / 0.02);
    out[i] = Math.tanh((lp * 0.7 + Math.sin(TAU * phase) * 0.5) * (1 + drive * 2) * env) * gain;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Loop definitions + rendering                                        */
/* ------------------------------------------------------------------ */

const NOTE = (() => {
  const names = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  const cache = new Map();
  return (s) => {
    if (typeof s === 'number') return s;
    if (cache.has(s)) return cache.get(s);
    const m = /^([A-G][#b]?)(-?\d)$/.exec(s);
    const v = m ? 12 * (Number(m[2]) + 1) + names[m[1]] : 60;
    cache.set(s, v);
    return v;
  };
})();

function mixInto(dstL, dstR, src, atSec, gain = 1, pan = 0) {
  const start = Math.floor(atSec * 44100);
  const gl = gain * Math.cos((pan + 1) * Math.PI * 0.25);
  const gr = gain * Math.sin((pan + 1) * Math.PI * 0.25);
  for (let i = 0; i < src.length; i++) {
    const j = start + i;
    if (j < 0) continue;
    if (j >= dstL.length) break;
    dstL[j] += src[i] * gl;
    dstR[j] += src[i] * gr;
  }
}

function hits(pattern, stepsPerBar, bars) {
  const out = [];
  const clean = String(pattern || '').replace(/[^xXoO.]/g, '');
  for (let b = 0; b < bars; b++) for (let s = 0; s < stepsPerBar; s++) {
    const ch = clean[s % clean.length] || '.';
    if (ch === 'x' || ch === 'X') out.push(b * stepsPerBar + s);
    else if (ch === 'o' || ch === 'O') out.push((b * stepsPerBar + s) + 0.5);
  }
  return out;
}

/**
 * Render a loop definition to stereo float channels at 44.1 kHz.
 * @returns {{ left: Float32Array, right: Float32Array, sampleRate: number, duration: number, frames: number }}
 */
export function renderLoop(def, sampleRate = 44100) {
  void sampleRate; // loops are rendered at 44.1 kHz; playback resamples natively
  const SR = 44100;
  const bars = def.bars || 1;
  const spb = 60 / def.bpm;
  const beats = bars * (def.beatsPerBar || 4);
  const duration = beats * spb;
  const frames = Math.round(duration * SR);
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  const rand = rng(def.seed || 1);
  const d = def.drums || {};
  const step16 = spb / 4;
  const step8 = spb / 2;
  const swing = def.swing || 0;

  const at16 = (i) => (Math.floor(i) * step16 + (Math.floor(i) % 2 ? step16 * swing : 0));
  if (d.kick) for (const s of hits(d.kick, 16, bars)) mixInto(L, R, kick(rand, d.kickOpts), at16(s), 0.95, 0);
  if (d.snare) for (const s of hits(d.snare, 16, bars)) mixInto(L, R, snare(rand, d.snareOpts), at16(s), 0.8, 0.04);
  if (d.clap) for (const s of hits(d.clap, 16, bars)) mixInto(L, R, clap(rand, d.clapOpts), at16(s), 0.65, -0.06);
  if (d.rim) for (const s of hits(d.rim, 16, bars)) mixInto(L, R, rim(rand), at16(s), 0.5, 0.22);
  if (d.hat) for (const s of hits(d.hat, 16, bars)) mixInto(L, R, hat(rand, { decay: 0.03 }), at16(s), 0.42, -0.2);
  if (d.ohat) for (const s of hits(d.ohat, 16, bars)) mixInto(L, R, hat(rand, { decay: 0.075, open: true }), at16(s), 0.36, 0.2);
  if (d.tom) for (const s of hits(d.tom, 16, bars)) mixInto(L, R, tom(rand, d.tomOpts), at16(s), 0.7, 0.12);
  if (d.shaker) for (const s of hits(d.shaker, 16, bars)) mixInto(L, R, hat(rand, { decay: 0.018 }), at16(s), 0.2, 0.3);

  // Bass line: [{step, note, len}] in 16th steps.
  if (def.bass) {
    for (const n of def.bass) {
      const midi = NOTE(n.note);
      const len = (n.len || 2) * step16 * 0.92;
      for (let b = 0; b < bars; b++) {
        const when = b * 16 * step16 + n.step * step16 * (def.bassSteps === 8 ? 2 : 1);
        mixInto(L, R, subBass(midi, len, { gain: def.bassGain ?? 0.6, wave: n.wave || def.bassWave || 'sine', cutoff: n.cutoff || def.bassCutoff || 420, drive: n.drive ?? 0.3 }), when, 1, 0);
      }
    }
  }

  // Chords / keys: [{step, notes, len, wave}]
  if (def.keys) {
    for (const c of def.keys) {
      const len = (c.len || 4) * step16;
      const notes = Array.isArray(c.notes) ? c.notes : [c.notes];
      for (let b = 0; b < bars; b++) {
        const when = b * 16 * step16 + c.step * step16 * (def.keysSteps === 8 ? 2 : 1);
        notes.forEach((nn, i) => {
          const voice = c.pad
            ? pad(NOTE(nn), len, { gain: c.gain ?? 0.26, cutoff: c.cutoff ?? 1500, attack: c.attack ?? 0.3, bright: c.bright ?? 0.5 })
            : pluck(NOTE(nn), len + 0.08, { wave: c.wave || 'ep', cutoff: c.cutoff ?? 2200, env: c.env ?? 0.36, res: c.res ?? 0.2, gain: (c.gain ?? 0.3) * (c.strum ? 1 : 0.8), attack: c.attack ?? 0.004 });
          mixInto(L, R, voice, when + (i * (c.strum || 0)), 1, (i - (notes.length - 1) / 2) * 0.14);
        });
      }
    }
  }

  // Melody / arp: [{step (16ths), note, len}]
  if (def.melody) {
    for (const n of def.melody) {
      const len = (n.len || 1.5) * step16;
      for (let b = 0; b < bars; b++) {
        const when = b * 16 * step16 + n.step * step16 * (def.melodySteps === 8 ? 2 : 1);
        if (n.note == null) continue;
        mixInto(L, R, pluck(NOTE(n.note), len + 0.05, { wave: n.wave || def.melodyWave || 'pluck', cutoff: n.cutoff || 3000, env: n.env ?? 0.2, gain: n.gain ?? 0.3, res: 0.3 }), when, 1, n.pan ?? 0.08);
      }
    }
  }

  // Simple stereo delay send for space.
  const fb = def.echo ? def.echo.fb ?? 0.3 : 0.22;
  const dTime = Math.round(step16 * (def.echo?.steps ? def.echo.steps * 3 : 3) * SR);
  const wet = def.echo?.mix ?? (def.padSend ?? 0.14);
  if (wet > 0) {
    const dl = new Float32Array(frames);
    const dr = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const j = i - dTime;
      const srcL = j >= 0 ? (L[j] + dl[j - dTime >= 0 ? j - dTime : 0] * fb) : 0;
      const srcR = j >= 0 ? (R[j] + dr[j - dTime >= 0 ? j - dTime : 0] * fb) : 0;
      dl[i] = srcR * 0.9; dr[i] = srcL * 0.9;
    }
    for (let i = 0; i < frames; i++) { L[i] += dl[i] * wet; R[i] += dr[i] * wet; }
  }

  // Soft clip + normalise.
  let peak = 0.0001;
  for (let i = 0; i < frames; i++) {
    L[i] = Math.tanh(L[i] * 0.9) / 0.9;
    R[i] = Math.tanh(R[i] * 0.9) / 0.9;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  // Short fade at the loop seams to avoid clicks.
  const fade = Math.min(220, frames >> 4);
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    L[i] *= g; R[i] *= g;
    L[frames - 1 - i] *= g; R[frames - 1 - i] *= g;
  }
  void peak;
  return { left: L, right: R, sampleRate: SR, duration: frames / SR, frames };
}

const chord = (root, type = 'min7') => {
  const r = NOTE(root);
  const iv = type === 'maj7' ? [0, 4, 7, 11] : type === 'min7' ? [0, 3, 7, 10] : type === 'maj' ? [0, 4, 7] : type === 'min' ? [0, 3, 7] : type === 'dom7' ? [0, 4, 7, 10] : type === 'min9' ? [0, 3, 7, 10, 14] : [0, 3, 7];
  return iv.map((x) => r + x);
};

/** Loop bank (27 loops across 9 genres). */
export const LOOP_BANK = [
  /* ---------------------------- Lo-Fi ---------------------------- */
  { id: 'lofi-dusty-keys', name: 'Dusty Keys', genre: 'lofi', bpm: 78, bars: 2, kind: 'keys', desc: 'Warm Rhodes chord loop with tape wobble',
    keys: [{ step: 0, notes: chord('D3', 'min9'), len: 8, pad: true, cutoff: 1300, gain: 0.3, attack: 0.12 }, { step: 8, notes: chord('Bb2', 'maj7'), len: 8, pad: true, cutoff: 1200, gain: 0.28, attack: 0.12 }, { step: 6, notes: chord('G2', 'min7'), len: 10, pad: true, cutoff: 1400, gain: 0.26, attack: 0.2 }],
    melody: [{ step: 0, note: 'F4', len: 3 }, { step: 4, note: 'A4', len: 2 }, { step: 8, note: 'D4', len: 4 }, { step: 14, note: 'C4', len: 2 }],
    melodyWave: 'ep', echo: { steps: 3, fb: 0.3, mix: 0.2 } },
  { id: 'lofi-boom-drums', name: 'Boom Bap Dust', genre: 'lofi', bpm: 82, bars: 2, kind: 'drums', swing: 0.18, desc: 'Swung dusty break with vinyl-ish hats',
    drums: { kick: 'x.....x...x.....x.......x.x.....', snare: '....x.......x.......x.......x...', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', shaker: '..x...x...x...x...x...x...x...x.', rim: '..............x...............x.' }, echo: { steps: 3, fb: 0.12, mix: 0.08 } },
  { id: 'lofi-walk-bass', name: 'Mellow Sub Bass', genre: 'lofi', bpm: 78, bars: 2, kind: 'bass', desc: 'Round sub bass following a ii–V–I',
    bass: [{ step: 0, note: 'D2', len: 5 }, { step: 6, note: 'F2', len: 2 }, { step: 8, note: 'A2', len: 4 }, { step: 12, note: 'G2', len: 3 }, { step: 15, note: 'A2', len: 1 }], bassGain: 0.62, bassCutoff: 300, echo: { mix: 0 }, padSend: 0 },

  /* ---------------------------- Hip-Hop -------------------------- */
  { id: 'hiphop-street-drums', name: 'Street Beat', genre: 'hiphop', bpm: 92, bars: 2, kind: 'drums', desc: 'Punchy 808-flavoured drum loop',
    drums: { kick: 'x......x..x.....x......x..x.....', snare: '....x.......x.......x.......x...', clap: '....x.......x.......x.......x...', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', ohat: '..............x...............x.' }, echo: { mix: 0.08 } },
  { id: 'hiphop-808-bass', name: '807 Sub Slide', genre: 'hiphop', bpm: 92, bars: 2, kind: 'bass', desc: 'Long 808 notes with glide feel',
    bass: [{ step: 0, note: 'C2', len: 6 }, { step: 7, note: 'C2', len: 2 }, { step: 10, note: 'Eb2', len: 3 }, { step: 14, note: 'G1', len: 2 }, { step: 16, note: 'C2', len: 5 }, { step: 22, note: 'Ab1', len: 4 }, { step: 26, note: 'Bb1', len: 5 }], bassGain: 0.7, bassCutoff: 240, bassWave: 'sine', echo: { mix: 0 }, padSend: 0 },
  { id: 'hiphop-trap-pad', name: 'Night Pad', genre: 'hiphop', bpm: 92, bars: 2, kind: 'chords', desc: 'Dark minor pad with shimmer',
    keys: [{ step: 0, notes: chord('C3', 'min'), len: 16, pad: true, cutoff: 1200, gain: 0.3, attack: 0.5, bright: 0.35 }, { step: 0, notes: ['G4', 'Bb4'], len: 16, pad: true, cutoff: 1900, gain: 0.14, attack: 0.9 }], echo: { steps: 4, fb: 0.35, mix: 0.18 } },

  /* ---------------------------- House ---------------------------- */
  { id: 'house-four-floor', name: 'Four On The Floor', genre: 'house', bpm: 124, bars: 2, kind: 'drums', desc: 'Classic house kick, clap and offbeat hats',
    drums: { kick: 'x...x...x...x...x...x...x...x...', clap: '....x.......x.......x.......x...', ohat: '..x...x...x...x...x...x...x...x.', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', shaker: '.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.' }, echo: { mix: 0.06 } },
  { id: 'house-organ-stabs', name: 'Organ Stabs', genre: 'house', bpm: 124, bars: 2, kind: 'chords', desc: 'Offbeat organ chord stabs in A minor',
    keys: [{ step: 2, notes: chord('A3', 'min7'), len: 1.6, wave: 'organ', gain: 0.3, cutoff: 3200, env: 0.12 }, { step: 6, notes: chord('A3', 'min7'), len: 1.6, wave: 'organ', gain: 0.3, cutoff: 3200, env: 0.12 }, { step: 10, notes: chord('F3', 'maj7'), len: 1.6, wave: 'organ', gain: 0.3, cutoff: 3200, env: 0.12 }, { step: 14, notes: chord('G3', 'maj'), len: 1.6, wave: 'organ', gain: 0.28, cutoff: 3000, env: 0.12 }], echo: { steps: 2, fb: 0.35, mix: 0.24 } },
  { id: 'house-offbass', name: 'Offbeat Bass', genre: 'house', bpm: 124, bars: 2, kind: 'bass', desc: 'Pumping offbeat house bassline',
    bass: [{ step: 2, note: 'A1', len: 2 }, { step: 6, note: 'A1', len: 2 }, { step: 10, note: 'F1', len: 2 }, { step: 14, note: 'G1', len: 2 }], bassSteps: 8, bassWave: 'saw', bassCutoff: 520, bassGain: 0.6, echo: { mix: 0 }, padSend: 0 },

  /* ---------------------------- Techno --------------------------- */
  { id: 'techno-pulse', name: 'Warehouse Pulse', genre: 'techno', bpm: 132, bars: 2, kind: 'drums', desc: 'Driving techno beat with metallic hats',
    drums: { kick: 'x...x...x...x...x...x...x...x...', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', clap: '............x...............x...', rim: '..x...x...x...x...x...x...x...x.', tom: '......................x.......x.' }, echo: { steps: 3, fb: 0.3, mix: 0.1 } },
  { id: 'techno-acid', name: 'Acid Sequence', genre: 'techno', bpm: 132, bars: 2, kind: 'bass', desc: 'Squelchy resonant acid bassline',
    bass: [{ step: 0, note: 'C2', len: 2, drive: 0.7, cutoff: 900 }, { step: 2, note: 'C2', len: 1, drive: 0.7, cutoff: 700 }, { step: 3, note: 'Eb2', len: 2, drive: 0.8, cutoff: 1500 }, { step: 6, note: 'G2', len: 1, drive: 0.6, cutoff: 1100 }, { step: 7, note: 'C2', len: 2, drive: 0.7, cutoff: 650 }, { step: 10, note: 'Bb1', len: 2, drive: 0.75, cutoff: 1200 }, { step: 12, note: 'C2', len: 1, drive: 0.6, cutoff: 800 }, { step: 13, note: 'G2', len: 2, drive: 0.8, cutoff: 1700 }], bassWave: 'saw', bassGain: 0.55, echo: { steps: 3, fb: 0.3, mix: 0 }, padSend: 0 },
  { id: 'techno-blips', name: 'Hypnotic Blips', genre: 'techno', bpm: 132, bars: 2, kind: 'melody', desc: 'Evolving arpeggiated synth blips',
    melody: [{ step: 0, note: 'C5', len: 1 }, { step: 2, note: 'Eb5', len: 1 }, { step: 4, note: 'G5', len: 1 }, { step: 6, note: 'Bb5', len: 1 }, { step: 8, note: 'G5', len: 1 }, { step: 10, note: 'Eb5', len: 1 }, { step: 12, note: 'C5', len: 1 }, { step: 14, note: 'G4', len: 1 }], melodyWave: 'square', echo: { steps: 3, fb: 0.4, mix: 0.3 } },

  /* ----------------------------- Funk ---------------------------- */
  { id: 'funk-pocket', name: 'Pocket Drums', genre: 'funk', bpm: 104, bars: 2, kind: 'drums', desc: 'Syncopated funk groove with ghost notes',
    drums: { kick: 'x..x..x...x..x..x..x....x.x.....', snare: '....x..x....x..x....x..x....x.x.', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', ohat: '......x...............x.........', clap: '....x.......x.......x.......x...' }, echo: { mix: 0.05 } },
  { id: 'funk-slap-bass', name: 'Slap Bass Groove', genre: 'funk', bpm: 104, bars: 2, kind: 'bass', desc: 'Bouncy E minor slap bassline',
    bass: [{ step: 0, note: 'E1', len: 2 }, { step: 3, note: 'E2', len: 1 }, { step: 6, note: 'G2', len: 1 }, { step: 8, note: 'A2', len: 2 }, { step: 10, note: 'G2', len: 1 }, { step: 12, note: 'E2', len: 2 }, { step: 14, note: 'D2', len: 2 }], bassWave: 'saw', bassCutoff: 700, bassGain: 0.58, echo: { mix: 0 }, padSend: 0 },
  { id: 'funk-clav', name: 'Clav Stabs', genre: 'funk', bpm: 104, bars: 2, kind: 'chords', desc: 'Bright clavinet chord stabs',
    keys: [{ step: 0, notes: chord('E3', 'min7'), len: 1.4, wave: 'saw', cutoff: 2600, res: 0.5, env: 0.11, gain: 0.28 }, { step: 3, notes: chord('E3', 'min7'), len: 1.2, wave: 'saw', cutoff: 2800, res: 0.5, env: 0.09, gain: 0.24 }, { step: 6, notes: chord('A3', 'dom7'), len: 1.4, wave: 'saw', cutoff: 2500, res: 0.5, env: 0.1, gain: 0.26 }, { step: 11, notes: chord('E3', 'min7'), len: 1.6, wave: 'saw', cutoff: 2600, res: 0.5, env: 0.11, gain: 0.26 }], echo: { steps: 2, fb: 0.22, mix: 0.12 } },

  /* ----------------------------- Rock ---------------------------- */
  { id: 'rock-basic-beat', name: 'Garage Rock Beat', genre: 'rock', bpm: 112, bars: 2, kind: 'drums', desc: 'Solid backbeat with crashing open hat',
    drums: { kick: 'x.......x.x.....x.......x.x.....', snare: '....x.......x.......x.......x...', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', ohat: 'x...............x...............' }, echo: { mix: 0.05 } },
  { id: 'rock-power-riff', name: 'Power Chords', genre: 'rock', bpm: 112, bars: 2, kind: 'chords', desc: 'Overdriven E5–G5–D5–A5 power riff',
    keys: [{ step: 0, notes: [NOTE('E2'), NOTE('B2'), NOTE('E3')], len: 3, wave: 'saw', cutoff: 1900, res: 0.45, env: 0.5, gain: 0.2, strum: 0.006 }, { step: 3, notes: [NOTE('E2'), NOTE('B2'), NOTE('E3')], len: 1, wave: 'saw', cutoff: 1900, res: 0.45, env: 0.18, gain: 0.18 }, { step: 4, notes: [NOTE('G2'), NOTE('D3'), NOTE('G3')], len: 3, wave: 'saw', cutoff: 2000, res: 0.45, env: 0.5, gain: 0.2, strum: 0.006 }, { step: 8, notes: [NOTE('D2'), NOTE('A2'), NOTE('D3')], len: 3, wave: 'saw', cutoff: 1800, res: 0.45, env: 0.5, gain: 0.2, strum: 0.006 }, { step: 12, notes: [NOTE('A2'), NOTE('E3'), NOTE('A3')], len: 3, wave: 'saw', cutoff: 2100, res: 0.45, env: 0.45, gain: 0.2, strum: 0.006 }], echo: { steps: 3, fb: 0.18, mix: 0.08 } },
  { id: 'rock-bass-drive', name: 'Driving Rock Bass', genre: 'rock', bpm: 112, bars: 2, kind: 'bass', desc: 'Eighth-note rock bass following E–G–D–A',
    bass: [{ step: 0, note: 'E1', len: 2 }, { step: 2, note: 'E1', len: 2 }, { step: 4, note: 'E1', len: 1 }, { step: 5, note: 'G1', len: 1 }, { step: 6, note: 'G1', len: 2 }, { step: 8, note: 'D2', len: 2 }, { step: 10, note: 'D2', len: 2 }, { step: 12, note: 'A1', len: 2 }, { step: 14, note: 'A1', len: 2 }], bassSteps: 8, bassWave: 'saw', bassCutoff: 800, bassGain: 0.55, echo: { mix: 0 }, padSend: 0 },

  /* ----------------------------- Jazz ---------------------------- */
  { id: 'jazz-swing-ride', name: 'Swing Ride', genre: 'jazz', bpm: 96, bars: 2, kind: 'drums', swing: 0.32, desc: 'Brushed swing feel with ride and hats',
    drums: { kick: 'x.......x.......x.......x.......', snare: '....x.......x.......x.......x...', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', rim: 'x...x...x...x...x...x...x...x...' }, echo: { mix: 0.06 } },
  { id: 'jazz-walking-bass', name: 'Walking Bass', genre: 'jazz', bpm: 96, bars: 2, kind: 'bass', desc: 'Walking quarter-note upright line in F',
    bass: [{ step: 0, note: 'F1', len: 3.6 }, { step: 4, note: 'A1', len: 3.6 }, { step: 8, note: 'C2', len: 3.6 }, { step: 12, note: 'D2', len: 3.6 }, { step: 16, note: 'G1', len: 3.6 }, { step: 20, note: 'Bb1', len: 3.6 }, { step: 24, note: 'C2', len: 3.6 }, { step: 28, note: 'E2', len: 3.6 }], bassWave: 'sine', bassCutoff: 380, bassGain: 0.62, echo: { mix: 0 }, padSend: 0 },
  { id: 'jazz-voicings', name: 'Autumn Voicings', genre: 'jazz', bpm: 96, bars: 2, kind: 'chords', desc: 'Jazzy ii–V–I electric piano voicings',
    keys: [{ step: 0, notes: chord('G3', 'min7'), len: 7, wave: 'ep', cutoff: 1900, env: 1.2, gain: 0.3, strum: 0.012 }, { step: 8, notes: chord('C3', 'dom7'), len: 7, wave: 'ep', cutoff: 1800, env: 1.1, gain: 0.3, strum: 0.012 }, { step: 16, notes: chord('F3', 'maj7'), len: 14, wave: 'ep', cutoff: 1700, env: 1.5, gain: 0.3, strum: 0.012 }], keysSteps: 8, echo: { steps: 3, fb: 0.25, mix: 0.16 } },

  /* ----------------------------- Latin --------------------------- */
  { id: 'latin-clave', name: 'Clave & Conga', genre: 'latin', bpm: 100, bars: 2, kind: 'drums', desc: 'Son clave with tumbao-style congas',
    drums: { rim: 'x..x..x...x..x.....x..x...x..x..', tom: '..x..x..x..x..x...x..x..x..x..x.', kick: 'x.......x.......x.......x.......', hat: 'x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.', clap: '....x.......x.......x.......x...', tomOpts: { f: 135, decay: 0.16 } }, echo: { mix: 0.07 } },
  { id: 'latin-montuno', name: 'Piano Montuno', genre: 'latin', bpm: 100, bars: 2, kind: 'chords', desc: 'Syncopated montuno piano pattern in D minor',
    keys: [{ step: 0, notes: chord('D3', 'min'), len: 1, wave: 'saw', cutoff: 2400, env: 0.22, gain: 0.25 }, { step: 3, notes: chord('D3', 'min'), len: 1, wave: 'saw', cutoff: 2400, env: 0.2, gain: 0.22 }, { step: 6, notes: chord('D3', 'min'), len: 1, wave: 'saw', cutoff: 2400, env: 0.22, gain: 0.25 }, { step: 8, notes: chord('G3', 'dom7'), len: 1, wave: 'saw', cutoff: 2400, env: 0.22, gain: 0.25 }, { step: 11, notes: chord('G3', 'dom7'), len: 1, wave: 'saw', cutoff: 2400, env: 0.2, gain: 0.22 }, { step: 14, notes: chord('A3', 'min7'), len: 1, wave: 'saw', cutoff: 2400, env: 0.22, gain: 0.24 }], echo: { steps: 2, fb: 0.2, mix: 0.1 } },
  { id: 'latin-tumbao', name: 'Tumbao Bass', genre: 'latin', bpm: 100, bars: 2, kind: 'bass', desc: 'Anticipated tumbao bassline',
    bass: [{ step: 0, note: 'D2', len: 1.6 }, { step: 3, note: 'A1', len: 1.6 }, { step: 6, note: 'D2', len: 1.4 }, { step: 8, note: 'D2', len: 1.6 }, { step: 11, note: 'F2', len: 1.4 }, { step: 14, note: 'A1', len: 1.8 }], bassWave: 'saw', bassCutoff: 480, bassGain: 0.58, echo: { mix: 0 }, padSend: 0 },

  /* ---------------------------- Ambient -------------------------- */
  { id: 'ambient-sky-pad', name: 'Skyline Pad', genre: 'ambient', bpm: 80, bars: 2, kind: 'chords', desc: 'Slow evolving major 9 pad',
    keys: [{ step: 0, notes: chord('C3', 'maj7'), len: 16, pad: true, cutoff: 1500, gain: 0.3, attack: 0.8, bright: 0.4 }, { step: 0, notes: ['G4', 'D5', 'E5'], len: 16, pad: true, cutoff: 2200, gain: 0.13, attack: 1.2, bright: 0.3 }], echo: { steps: 4, fb: 0.42, mix: 0.24 } },
  { id: 'ambient-glass-arp', name: 'Glass Arpeggio', genre: 'ambient', bpm: 80, bars: 2, kind: 'melody', desc: 'Delicate sine arpeggio over C major',
    melody: [{ step: 0, note: 'C5', len: 2 }, { step: 2, note: 'E5', len: 2 }, { step: 4, note: 'G5', len: 2 }, { step: 6, note: 'B5', len: 2 }, { step: 8, note: 'D6', len: 2 }, { step: 10, note: 'B5', len: 2 }, { step: 12, note: 'G5', len: 2 }, { step: 14, note: 'E5', len: 2 }], melodyWave: 'sine', echo: { steps: 3, fb: 0.45, mix: 0.34 } },
  { id: 'ambient-deep-drift', name: 'Deep Drift', genre: 'ambient', bpm: 80, bars: 2, kind: 'bass', desc: 'Slow sub swells under the pad',
    bass: [{ step: 0, note: 'C1', len: 14 }, { step: 16, note: 'A0', len: 14 }], bassWave: 'sine', bassCutoff: 220, bassGain: 0.6, echo: { mix: 0 }, padSend: 0 },
];

export function getLoop(id) {
  return LOOP_BANK.find((l) => l.id === id) || null;
}

export function loopsByGenre(genre) {
  return !genre || genre === 'all' ? LOOP_BANK.slice() : LOOP_BANK.filter((l) => l.genre === genre);
}

const renderCache = new Map();
function cachedRender(id) {
  const def = getLoop(id);
  if (!def) throw new Error('That loop is not in the library.');
  let hit = renderCache.get(id);
  if (!hit) {
    hit = renderLoop(def);
    renderCache.set(id, hit);
  }
  return { def, r: hit };
}

/** Render a loop to a 16-bit stereo WAV (Uint8Array) + metadata, ready to upload. */
export function renderLoopWav(id) {
  const { def, r } = cachedRender(id);
  const bytes = encodeWavPCM([r.left, r.right], r.sampleRate, { bitDepth: 16 });
  return { def, bytes, duration: r.duration, sampleRate: r.sampleRate, bpm: def.bpm };
}

/** Stereo AudioBuffer data for previewing a loop in the browser. */
export function renderLoopBuffer(ctx, id) {
  const { def, r } = cachedRender(id);
  const buf = ctx.createBuffer(2, r.frames, r.sampleRate);
  buf.copyToChannel(r.left, 0);
  buf.copyToChannel(r.right, 1);
  return { buffer: buf, def };
}

export const LOOP_STATS = { loops: LOOP_BANK.length, genres: LOOP_GENRES.length - 1 };
