/**
 * AutoPitch™ catalog — vocal presets, keys, scales and normalized settings.
 * Preset names follow BandLab's four AutoPitch Vocal Effect categories
 * (Essentials, Hip Hop, Hyperpop, Sci-Fi). Harmony intervals are snapped to the
 * selected key/scale by the worklet, so every preset stays in key.
 */

export const AUTOPITCH_KEYS = [
  { id: 'C', pc: 0 }, { id: 'C#', pc: 1 }, { id: 'D', pc: 2 }, { id: 'Eb', pc: 3 },
  { id: 'E', pc: 4 }, { id: 'F', pc: 5 }, { id: 'F#', pc: 6 }, { id: 'G', pc: 7 },
  { id: 'Ab', pc: 8 }, { id: 'A', pc: 9 }, { id: 'Bb', pc: 10 }, { id: 'B', pc: 11 },
];

export const AUTOPITCH_SCALES = [
  { id: 'major', name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'minor', name: 'Natural Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'harmonicMinor', name: 'Harmonic Minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: 'melodicMinor', name: 'Melodic Minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'phrygian', name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { id: 'lydian', name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: 'mixolydian', name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: 'locrian', name: 'Locrian', steps: [0, 1, 3, 5, 6, 8, 10] },
  { id: 'majorPentatonic', name: 'Major Pentatonic', steps: [0, 2, 4, 7, 9] },
  { id: 'minorPentatonic', name: 'Minor Pentatonic', steps: [0, 3, 5, 7, 10] },
  { id: 'blues', name: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
  { id: 'chromatic', name: 'Chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { id: 'custom', name: 'Custom Scale', steps: [0, 2, 3, 5, 7, 8, 10] },
];

export const AUTOPITCH_ALGORITHMS = [
  { id: 'original', name: 'Original', desc: 'Fast, stylised pitch correction — the classic AutoPitch character.' },
  { id: 'lowLatency', name: 'Low-Latency', desc: 'Shortest grain window for minimal delay while monitoring.' },
  { id: 'formant', name: 'Formant-Preserving (Beta)', desc: 'Keeps the vocal body natural while correcting pitch.' },
];

export const AUTOPITCH_CATEGORIES = [
  { id: 'essentials', name: 'Essentials' },
  { id: 'hiphop', name: 'Hip Hop' },
  { id: 'hyperpop', name: 'Hyperpop' },
  { id: 'scifi', name: 'Sci-Fi' },
];

/** main/raw are wet-mix gains; layers are harmony intervals (semitones snapped to scale). */
export const AUTOPITCH_PRESETS = {
  classic: {
    id: 'classic', name: 'Classic', category: 'essentials',
    desc: 'The iconic pitch-correction effect heard on countless records — tight, confident and right on the note.',
    main: 1, raw: 0.24, layers: [], fx: { lp: 9500, hp: 55, drive: 0.35 },
  },
  natural: {
    id: 'natural', name: 'Natural', category: 'essentials',
    desc: 'Clean, modern-pop tuning with a subtle enhancement that keeps plenty of your original voice.',
    main: 0.72, raw: 0.5, layers: [], fx: { lp: 11000, hp: 50, drive: 0.1 }, speed: 1.3,
  },
  duet: {
    id: 'duet', name: 'Duet', category: 'essentials',
    desc: 'Two-tone harmony built for flawless vocal doubling and a tight, polished duet.',
    main: 0.9, raw: 0.2, layers: [{ semi: 0, gain: 0.4 }, { semi: 4, gain: 0.24 }], fx: { lp: 8500, hp: 60, drive: 0.25 },
  },
  third: {
    id: 'third', name: 'Third', category: 'essentials',
    desc: 'A smooth third-down harmony that adds warmth, body and a richer, thicker vocal texture.',
    main: 0.92, raw: 0.22, layers: [{ semi: -3, gain: 0.44 }], fx: { lp: 8200, hp: 60, drive: 0.2 },
  },
  bigHarmony: {
    id: 'bigHarmony', name: 'Big Harmony', category: 'essentials',
    desc: 'Stacks tuned harmonies across the scale for the huge, anthemic chorus sound of modern pop.',
    main: 0.82, raw: 0.18, layers: [{ semi: 0, gain: 0.34 }, { semi: 4, gain: 0.26 }, { semi: 7, gain: 0.24 }, { semi: -12, gain: 0.18 }], fx: { lp: 8000, hp: 70, drive: 0.22, chorus: 0.25 },
  },
  chip: {
    id: 'chip', name: 'Chip', category: 'essentials',
    desc: 'A crisp, high chipmunk-style layer for playful hooks and helium-infused pop moments.',
    main: 1, raw: 0.1, layers: [{ semi: 12, gain: 0.58 }, { semi: 7, gain: 0.18 }], fx: { lp: 10500, hp: 260, drive: 0.2, speed: 1.2 },
  },
  modernRap: {
    id: 'modernRap', name: 'Modern Rap', category: 'hiphop',
    desc: 'Blends your natural voice with an octave-lower tuned layer for deep, modern rap weight.',
    main: 0.9, raw: 0.26, layers: [{ semi: -12, gain: 0.48 }, { semi: 0, gain: 0.2 }], fx: { lp: 7200, hp: 45, drive: 0.45 },
  },
  stone: {
    id: 'stone', name: 'Stone', category: 'hiphop',
    desc: 'A melodic fourth-up harmony that lifts every bar into chart-topping territory.',
    main: 0.92, raw: 0.2, layers: [{ semi: 5, gain: 0.44 }, { semi: -12, gain: 0.16 }], fx: { lp: 9000, hp: 60, drive: 0.25 },
  },
  yummy: {
    id: 'yummy', name: 'Yummy', category: 'hiphop',
    desc: 'Mumble-rap inspired tuning with a fifth-down harmony and a mellow, hazy top end.',
    main: 0.92, raw: 0.24, layers: [{ semi: -5, gain: 0.48 }], fx: { lp: 5600, hp: 50, drive: 0.3 },
  },
  playCard: {
    id: 'playCard', name: 'Play Card', category: 'hiphop',
    desc: 'Octave and fourth-down harmonies glued together with heavy compression for a polished, punchy vocal.',
    main: 0.86, raw: 0.16, layers: [{ semi: -12, gain: 0.36 }, { semi: 5, gain: 0.3 }], fx: { lp: 7600, hp: 55, drive: 0.75 },
  },
  ocean: {
    id: 'ocean', name: 'Ocean', category: 'hiphop',
    desc: 'A gentle third-down harmony washed in dreamy chorus — warm, fluid and weightless.',
    main: 0.9, raw: 0.26, layers: [{ semi: -3, gain: 0.44 }, { semi: -12, gain: 0.14 }], fx: { lp: 6000, hp: 55, drive: 0.15, chorus: 0.55, trem: 0.12 },
  },
  telephone: {
    id: 'telephone', name: 'Telephone', category: 'hiphop',
    desc: 'Crisp, lo-fi radio texture with a narrow bandpass and retro overdrive.',
    main: 0.95, raw: 0.08, layers: [{ semi: 0, gain: 0.24 }], fx: { hp: 520, lp: 2900, drive: 0.7, crush: 10, ring: 0.1 },
  },
  simulacrum: {
    id: 'simulacrum', name: 'Simulacrum', category: 'hyperpop',
    desc: 'A slightly uncanny, densely harmonised variation on Big Harmony with bright hyperpop sheen.',
    main: 0.84, raw: 0.14, layers: [{ semi: 4, gain: 0.34 }, { semi: 3, gain: 0.2 }, { semi: 0, gain: 0.28 }, { semi: 12, gain: 0.16 }], fx: { lp: 10500, hp: 90, drive: 0.35, chorus: 0.3, speed: 1.25 },
  },
  ultrashift: {
    id: 'ultrashift', name: 'Ultrashift', category: 'hyperpop',
    desc: 'Dynamic fifth-up and fourth-down harmonies that flip and shimmer around the lead.',
    main: 0.88, raw: 0.12, layers: [{ semi: 7, gain: 0.36 }, { semi: -5, gain: 0.32 }, { semi: 12, gain: 0.2 }], fx: { lp: 11500, hp: 110, drive: 0.3, chorus: 0.2 },
  },
  hyper: {
    id: 'hyper', name: 'Hyper', category: 'hyperpop',
    desc: 'Distorted hyperpop energy fused with a duet layer for a loud, inventive vocal twist.',
    main: 0.9, raw: 0.12, layers: [{ semi: 0, gain: 0.36 }, { semi: 4, gain: 0.26 }], fx: { lp: 10000, hp: 120, drive: 1.25, crush: 9, chorus: 0.2 },
  },
  bitz: {
    id: 'bitz', name: 'Bitz', category: 'hyperpop',
    desc: 'Bit-crushed, sample-held vocal glitch that gives your voice a distinctive digital edge.',
    main: 0.98, raw: 0.1, layers: [{ semi: 0, gain: 0.3 }, { semi: 12, gain: 0.14 }], fx: { lp: 7800, hp: 140, drive: 0.4, crush: 5.5, ring: 0.15 },
  },
  amped: {
    id: 'amped', name: 'Amped', category: 'hyperpop',
    desc: 'Bold, robotic tone with mild distortion and a gentle stereo chorus for extra width.',
    main: 0.94, raw: 0.12, layers: [{ semi: 0, gain: 0.3 }, { semi: -12, gain: 0.18 }], fx: { lp: 6800, hp: 110, drive: 0.95, chorus: 0.45, ring: 0.22 },
  },
  appleX: {
    id: 'appleX', name: 'AppleX', category: 'hyperpop',
    desc: 'Warm, rich tone with a subtle third-down harmony for a deep, massively wide sound.',
    main: 0.9, raw: 0.16, layers: [{ semi: -3, gain: 0.42 }, { semi: -12, gain: 0.22 }, { semi: 0, gain: 0.24 }], fx: { lp: 7000, hp: 50, drive: 0.3, chorus: 0.65 },
  },
  robot: {
    id: 'robot', name: 'Robot', category: 'scifi',
    desc: 'Vocoder-style ring modulation and crushed harmonics turn your voice into a synth robot.',
    main: 0.92, raw: 0.08, layers: [{ semi: 0, gain: 0.45 }, { semi: -12, gain: 0.24 }], fx: { lp: 4800, hp: 180, drive: 0.7, ring: 0.9, ringHz: 58, crush: 7 },
  },
  futurescape: {
    id: 'futurescape', name: 'Futurescape', category: 'scifi',
    desc: 'Lush chorus and in-key harmonisation across fifths and octaves for a futuristic vocal texture.',
    main: 0.85, raw: 0.14, layers: [{ semi: 4, gain: 0.32 }, { semi: 7, gain: 0.26 }, { semi: -12, gain: 0.24 }, { semi: 12, gain: 0.16 }], fx: { lp: 10000, hp: 95, drive: 0.2, chorus: 0.6 },
  },
  krafty: {
    id: 'krafty', name: 'Krafty', category: 'scifi',
    desc: 'Iconic electronic flavours with auto-filter sweeps and crunchy modulation.',
    main: 0.92, raw: 0.12, layers: [{ semi: 0, gain: 0.32 }, { semi: 7, gain: 0.2 }], fx: { lp: 8200, hp: 130, drive: 0.5, crush: 8, wah: 0.85, ring: 0.25, ringHz: 42 },
  },
  gorgon: {
    id: 'gorgon', name: 'Gorgon', category: 'scifi',
    desc: 'Shifts an octave down into a deeper, darker presence with growling saturation.',
    main: 0.94, raw: 0.1, layers: [{ semi: -12, gain: 0.54 }, { semi: -7, gain: 0.25 }], fx: { lp: 4200, hp: 40, drive: 0.95, ring: 0.18 },
  },
  halo: {
    id: 'halo', name: 'Halo', category: 'scifi',
    desc: 'Lush synth-like stacked chords around your vocal for a crisp, electronic, modern halo.',
    main: 0.8, raw: 0.12, layers: [{ semi: 4, gain: 0.3 }, { semi: 7, gain: 0.26 }, { semi: 12, gain: 0.22 }, { semi: 16, gain: 0.14 }], fx: { lp: 12000, hp: 120, drive: 0.15, chorus: 0.5 },
  },
  drone: {
    id: 'drone', name: 'Drone', category: 'scifi',
    desc: 'Bright, deep octave and twelfth layers create a spacious, ethereal vocal drone.',
    main: 0.86, raw: 0.1, layers: [{ semi: -12, gain: 0.42 }, { semi: -19, gain: 0.24 }, { semi: 12, gain: 0.18 }], fx: { lp: 5200, hp: 45, drive: 0.2, chorus: 0.7, trem: 0.1 },
  },
};

export const AUTOPITCH_PRESET_LIST = Object.values(AUTOPITCH_PRESETS);
export const AUTOPITCH_STATS = {
  presets: AUTOPITCH_PRESET_LIST.length,
  categories: AUTOPITCH_CATEGORIES.length,
  keys: AUTOPITCH_KEYS.length,
  scales: AUTOPITCH_SCALES.length,
};

const SCALE_BY_ID = new Map(AUTOPITCH_SCALES.map((s) => [s.id, s]));
const KEY_BY_ID = new Map(AUTOPITCH_KEYS.map((k) => [k.id, k]));

export function getAutoPitchPreset(id) {
  return AUTOPITCH_PRESETS[id] || AUTOPITCH_PRESETS.classic;
}

export function getScale(id) {
  return SCALE_BY_ID.get(id) || SCALE_BY_ID.get('minor');
}

export function keyPc(key) {
  return KEY_BY_ID.get(key)?.pc ?? 0;
}

/** Allowed pitch classes (0-11) for a key + scale (+ custom notes for 'custom'). */
export function scalePitchClasses(key, scale, customNotes) {
  const root = keyPc(key);
  if (scale === 'custom') {
    const notes = Array.isArray(customNotes) ? [...new Set(customNotes.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 11))] : [];
    return (notes.length ? notes : [0, 2, 3, 5, 7, 8, 10]).sort((a, b) => a - b);
  }
  return getScale(scale).steps.map((s) => (root + s) % 12).sort((a, b) => a - b);
}

/** Nearest allowed MIDI note to a (possibly fractional) MIDI value. */
export function nearestScaleMidi(midi, pcs) {
  const list = pcs && pcs.length ? pcs : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const center = Math.round(midi);
  let best = center;
  let bestDist = Infinity;
  for (let cand = center - 12; cand <= center + 12; cand++) {
    const pc = ((cand % 12) + 12) % 12;
    if (!list.includes(pc)) continue;
    const d = Math.abs(cand - midi);
    if (d < bestDist - 1e-9) { bestDist = d; best = cand; }
  }
  return best;
}

export function defaultAutoPitch() {
  return {
    enabled: false,
    presetId: 'classic',
    level: 65,
    key: 'C',
    scale: 'minor',
    customNotes: [0, 2, 3, 5, 7, 8, 10],
    algorithm: 'original',
    harmonyMix: 70,
  };
}

export function normalizeAutoPitch(raw) {
  const base = defaultAutoPitch();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const presetId = AUTOPITCH_PRESETS[raw.presetId] ? raw.presetId : base.presetId;
  const level = Math.round(Math.min(100, Math.max(0, Number.isFinite(Number(raw.level)) ? Number(raw.level) : base.level)));
  const key = KEY_BY_ID.has(raw.key) ? raw.key : base.key;
  const scale = SCALE_BY_ID.has(raw.scale) ? raw.scale : base.scale;
  const customNotes = Array.isArray(raw.customNotes)
    ? [...new Set(raw.customNotes.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 11))].sort((a, b) => a - b)
    : base.customNotes.slice();
  const algorithm = AUTOPITCH_ALGORITHMS.some((a) => a.id === raw.algorithm) ? raw.algorithm : base.algorithm;
  const harmonyMix = Math.round(Math.min(100, Math.max(0, Number.isFinite(Number(raw.harmonyMix)) ? Number(raw.harmonyMix) : base.harmonyMix)));
  return {
    enabled: raw.enabled === true,
    presetId, level, key, scale,
    customNotes: customNotes.length ? customNotes : base.customNotes.slice(),
    algorithm, harmonyMix,
  };
}

/** Worklet parameter payload from a normalized AutoPitch config. */
export function autopitchDSPParams(config) {
  const cfg = normalizeAutoPitch(config);
  const preset = getAutoPitchPreset(cfg.presetId);
  const allowedPcs = scalePitchClasses(cfg.key, cfg.scale, cfg.customNotes);
  return {
    enabled: cfg.enabled,
    level: cfg.level / 100,
    allowedPcs,
    layers: (preset.layers || []).map((l) => ({ semi: l.semi, gain: l.gain })),
    mainGain: preset.main,
    rawGain: preset.raw,
    harmonyMix: cfg.harmonyMix / 100,
    algorithm: cfg.algorithm,
    speed: preset.speed || 1,
    fx: {
      lp: preset.fx?.lp || 0, hp: preset.fx?.hp || 0, drive: preset.fx?.drive || 0,
      crush: preset.fx?.crush || 0, ring: preset.fx?.ring || 0, ringHz: preset.fx?.ringHz || 50,
      chorus: preset.fx?.chorus || 0, trem: preset.fx?.trem || 0, wah: preset.fx?.wah || 0,
    },
  };
}

/** BandLab AutoKey-style detection from decoded AudioBuffers (24 major/minor keys). */
const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export function detectKeyFromBuffers(buffers) {
  const chroma = new Float64Array(12);
  let voiced = 0;
  const SR = 11025;
  for (const buf of buffers || []) {
    if (!buf || !buf.length) continue;
    const ratio = buf.sampleRate / SR;
    const totalFrames = Math.floor(buf.length / ratio);
    const maxFrames = Math.min(totalFrames, SR * 45);
    if (maxFrames < 2048) continue;
    const mono = new Float32Array(maxFrames);
    const chans = Math.min(2, buf.numberOfChannels || 1);
    const ch0 = buf.getChannelData(0);
    const ch1 = chans > 1 ? buf.getChannelData(1) : null;
    for (let i = 0; i < maxFrames; i++) {
      const src = Math.min(buf.length - 1, Math.floor(i * ratio));
      mono[i] = ch1 ? (ch0[src] + ch1[src]) * 0.5 : ch0[src];
    }
    const W = 2048, hop = 1024, minLag = Math.floor(SR / 1000), maxLag = Math.floor(SR / 65);
    for (let off = 0; off + W + maxLag < maxFrames; off += hop) {
      let energy = 0;
      for (let i = 0; i < W; i++) energy += mono[off + i] * mono[off + i];
      if (Math.sqrt(energy / W) < 0.012) continue;
      let bestLag = 0, bestR = 0;
      const rs = new Float32Array(maxLag + 1);
      for (let lag = minLag; lag <= maxLag; lag++) {
        let num = 0, e1 = 0, e2 = 0;
        for (let i = 0; i < W; i += 2) {
          const a = mono[off + i], b = mono[off + i + lag];
          num += a * b; e1 += a * a; e2 += b * b;
        }
        const r = num / Math.sqrt(e1 * e2 + 1e-12);
        rs[lag] = r;
        if (r > bestR) { bestR = r; bestLag = lag; }
      }
      if (bestR < 0.5 || !bestLag) continue;
      for (let lag = minLag + 1; lag < bestLag; lag++) {
        if (rs[lag] > rs[lag - 1] && rs[lag] >= rs[lag + 1] && rs[lag] > bestR * 0.86) { bestLag = lag; break; }
      }
      let lag = bestLag;
      if (lag > minLag && lag < maxLag) {
        const a = rs[lag - 1], b = rs[lag], c = rs[lag + 1];
        const den = a - 2 * b + c;
        if (Math.abs(den) > 1e-9) lag += 0.5 * (a - c) / den;
      }
      const freq = SR / lag;
      if (freq < 65 || freq > 1000) continue;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      chroma[pc] += bestR;
      voiced += 1;
    }
  }
  if (voiced < 2) return null;
  let best = null;
  for (let root = 0; root < 12; root++) {
    for (const mode of ['major', 'minor']) {
      const prof = mode === 'major' ? KRUMHANSL_MAJOR : KRUMHANSL_MINOR;
      // Rotate profile so index 0 aligns with the candidate tonic.
      let dot = 0, na = 0, nb = 0;
      for (let pc = 0; pc < 12; pc++) {
        const c = chroma[(pc + root) % 12];
        dot += c * prof[pc]; na += c * c; nb += prof[pc] * prof[pc];
      }
      const score = dot / Math.sqrt(na * nb + 1e-12);
      if (!best || score > best.score) best = { root, mode, score };
    }
  }
  if (!best) return null;
  return { key: AUTOPITCH_KEYS[best.root].id, scale: best.mode, confidence: Math.max(0, Math.min(1, best.score)) };
}
