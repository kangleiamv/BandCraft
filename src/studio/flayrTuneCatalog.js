/**
 * Flayr Tune — pitch correction engine catalog, defaults, normalization and
 * persistence helpers.
 *
 * Ported from Flayr Tune by Flayr Labs (https://github.com/FlayrLabs/flayr-tune),
 * licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). This
 * BandCraft integration keeps the same parameter ranges, defaults, scale set,
 * presets, graph geometry and key-estimation logic as the original plug-in.
 *
 * Values are stored in the same units the UI displays (ms, %, dB, st, Hz, cents)
 * and converted to engine units by `flayrDSPParams`.
 */

export const FLAYR_KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const FLAYR_SCALE_NAMES = [
  'Chromatic', 'Major', 'Natural Minor', 'Harmonic Minor', 'Melodic Minor',
  'Dorian', 'Phrygian', 'Lydian', 'Mixolydian', 'Locrian',
  'Major Pentatonic', 'Minor Pentatonic', 'Blues',
];

export const FLAYR_INPUT_TYPES = ['Soprano', 'Alto/Tenor', 'Low Male', 'Instrument'];

/** Bit i = i semitones above the key (matches TuneEngine.h scaleIntervals). */
const SCALE_INTERVALS = [
  0x0fff, // Chromatic
  0xab5, // Major           { 0, 2, 4, 5, 7, 9, 11 }
  0x5ad, // Natural Minor   { 0, 2, 3, 5, 7, 8, 10 }
  0x9ad, // Harmonic Minor  { 0, 2, 3, 5, 7, 8, 11 }
  0xaad, // Melodic Minor   { 0, 2, 3, 5, 7, 9, 11 }
  0x6ad, // Dorian          { 0, 2, 3, 5, 7, 9, 10 }
  0x5ab, // Phrygian        { 0, 1, 3, 5, 7, 8, 10 }
  0xad5, // Lydian          { 0, 2, 4, 6, 7, 9, 11 }
  0x6b5, // Mixolydian      { 0, 2, 4, 5, 7, 9, 10 }
  0x56b, // Locrian         { 0, 1, 3, 5, 6, 8, 10 }
  0x295, // Major Pentatonic { 0, 2, 4, 7, 9 }
  0x4a9, // Minor Pentatonic { 0, 3, 5, 7, 10 }
  0x4e9, // Blues           { 0, 3, 5, 6, 7, 10 }
];

export function flayrScaleIntervals(scale) {
  const s = Math.trunc(Number(scale));
  if (!Number.isFinite(s) || s < 0 || s >= SCALE_INTERVALS.length) return 0x0fff;
  return SCALE_INTERVALS[s];
}

/** Absolute pitch-class mask (bit 0 = C) for a key + scale. */
export function flayrScalePitchClasses(key, scale) {
  const k = ((Math.trunc(Number(key)) % 12) + 12) % 12;
  const rel = flayrScaleIntervals(scale);
  let abs = 0;
  for (let i = 0; i < 12; i++) if ((rel >> i) & 1) abs |= 1 << ((i + k) % 12);
  return abs & 0x0fff;
}

/** Krumhansl-Schmuckler key estimate from a pitch-class duration histogram. */
export function flayrEstimateKey(hist) {
  const major = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minorP = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const h = new Array(12).fill(0);
  let total = 0;
  for (let i = 0; i < 12; i++) {
    const v = Number(hist?.[i]);
    h[i] = Number.isFinite(v) ? v : 0;
    total += h[i];
  }
  if (total < 0.5) return { ok: false, key: 0, minor: false };
  const corr = (profile, root) => {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += h[(i + root) % 12]; my += profile[i]; }
    mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) {
      const dx = h[(i + root) % 12] - mx;
      const dy = profile[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    return sxx > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  };
  let best = -2;
  let key = 0;
  let minor = false;
  for (let root = 0; root < 12; root++) {
    for (let m = 0; m < 2; m++) {
      const r = corr(m ? minorP : major, root);
      if (r > best) { best = r; key = root; minor = m === 1; }
    }
  }
  return { ok: true, key, minor };
}

/** UI parameter specs: range/default/step/skew/bipolar for the knobs. */
export const FLAYR_PARAMS = {
  retune: { label: 'RETUNE SPEED', unit: 'ms', min: 0, max: 400, step: 0.1, def: 20, skew: 60 },
  humanize: { label: 'HUMANIZE', unit: '%', min: 0, max: 100, step: 0.1, def: 0 },
  expression: { label: 'EXPRESSION', unit: '%', min: 0, max: 100, step: 0.1, def: 0 },
  natvib: { label: 'NATURAL VIB', unit: 'dB', min: -12, max: 12, step: 0.1, def: 0, bipolar: true },
  formantShift: { label: 'FORMANT SHIFT', unit: 'st', min: -6, max: 6, step: 0.1, def: 0, bipolar: true },
  transpose: { label: 'TRANSPOSE', unit: 'st', min: -12, max: 12, step: 1, def: 0, bipolar: true },
  concertA: { label: 'CONCERT A', unit: 'Hz', min: 430, max: 450, step: 0.1, def: 440 },
  tracking: { label: 'TRACKING', unit: '%', min: 0, max: 100, step: 0.1, def: 50 },
  vibRate: { label: 'VIB RATE', unit: 'Hz', min: 1, max: 10, step: 0.01, def: 5.5 },
  vibDepth: { label: 'VIB DEPTH', unit: 'cents', min: 0, max: 100, step: 0.1, def: 0 },
  vibDelay: { label: 'VIB ONSET', unit: 'ms', min: 0, max: 2000, step: 1, def: 400, skew: 500 },
  mix: { label: 'MIX', unit: '%', min: 0, max: 100, step: 0.1, def: 100 },
  output: { label: 'OUTPUT', unit: 'dB', min: -24, max: 12, step: 0.1, def: 0, bipolar: true },
};

/** Same 8 factory presets and values as Flayr Tune (PluginProcessor.cpp). */
export const FLAYR_PRESETS = [
  { id: 'natural-vocal', name: 'Natural Vocal', retune: 45, humanize: 40, expression: 30, natvib: 0, formantShift: 0, transpose: 0, vibDepth: 0, formant: true },
  { id: 'pop-polish', name: 'Pop Polish', retune: 15, humanize: 25, expression: 10, natvib: 0, formantShift: 0, transpose: 0, vibDepth: 0, formant: true },
  { id: 'hard-tune', name: 'Hard Tune', retune: 0, humanize: 0, expression: 0, natvib: 0, formantShift: 0, transpose: 0, vibDepth: 0, formant: true },
  { id: 'subtle-pitch-fix', name: 'Subtle Pitch Fix', retune: 120, humanize: 60, expression: 60, natvib: 0, formantShift: 0, transpose: 0, vibDepth: 0, formant: true },
  { id: 'lush-vibrato', name: 'Lush Vibrato', retune: 30, humanize: 30, expression: 20, natvib: 6, formantShift: 0, transpose: 0, vibDepth: 20, formant: true },
  { id: 'darker-voice', name: 'Darker Voice', retune: 30, humanize: 30, expression: 20, natvib: 0, formantShift: -3.2, transpose: 0, vibDepth: 0, formant: true },
  { id: 'octave-down-monster', name: 'Octave Down Monster', retune: 0, humanize: 0, expression: 0, natvib: 0, formantShift: -4.5, transpose: -12, vibDepth: 0, formant: true },
  { id: 'chipmunk', name: 'Chipmunk', retune: 10, humanize: 0, expression: 0, natvib: 0, formantShift: 0, transpose: 12, vibDepth: 0, formant: false },
];

export function getFlayrPreset(idOrName) {
  const q = String(idOrName || '').trim().toLowerCase();
  if (!q) return null;
  return FLAYR_PRESETS.find((p) => p.id === q || p.name.toLowerCase() === q) || null;
}

export const FLAYR_GRAPH_GRID_SEC = 0.005;
export const FLAYR_GRAPH_CAPACITY = 30 * 60 * 200; // 360000 samples = 30 minutes at 5 ms
export const FLAYR_GRAPH_MAX_NOTE = 127;
export const FLAYR_GRAPH_MODE_NONE = 0;
export const FLAYR_GRAPH_MODE_EXACT = 1;
export const FLAYR_GRAPH_MODE_NOTE = 2;

export function flayrGraphIndexFor(seconds) {
  const v = Number(seconds);
  return Number.isFinite(v) ? Math.round(v / FLAYR_GRAPH_GRID_SEC) : 0;
}

export function flayrGraphSecondsAt(index) {
  return (Number(index) || 0) * FLAYR_GRAPH_GRID_SEC;
}

export function defaultFlayrTune() {
  return {
    enabled: false,
    preset: '',
    retune: 20,
    humanize: 0,
    expression: 0,
    natvib: 0,
    formantShift: 0,
    transpose: 0,
    concertA: 440,
    tracking: 50,
    vibRate: 5.5,
    vibDepth: 0,
    vibDelay: 400,
    mix: 100,
    output: 0,
    key: 0,
    scale: 0,
    inputType: 1,
    formant: true,
    midiTarget: false,
    live: false,
    graph: false,
    armed: false,
    removed: new Array(12).fill(false),
    graphEdits: [],
    graphInput: '',
  };
}

const clampNum = (v, lo, hi, def) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
};

function normParam(key, raw, def) {
  const v = clampNum(raw, def.min, def.max, def.def);
  const step = def.step || 0;
  if (step > 0) {
    const r = Math.round((v - def.min) / step) * step + def.min;
    const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    return Math.round(Math.min(def.max, Math.max(def.min, r)) * 10 ** digits) / 10 ** digits;
  }
  return v;
}

/** Normalize persisted graph edits: sparse [index, note, mode] triples on the 5 ms grid. */
export function normalizeFlayrGraphEdits(raw) {
  if (!Array.isArray(raw)) return [];
  const byIndex = new Map();
  for (const e of raw) {
    if (!Array.isArray(e) || e.length < 3) continue;
    const index = Math.trunc(Number(e[0]));
    if (!Number.isFinite(index) || index < 0 || index >= FLAYR_GRAPH_CAPACITY) continue;
    const mode = Math.trunc(Number(e[2]));
    if (mode !== FLAYR_GRAPH_MODE_EXACT && mode !== FLAYR_GRAPH_MODE_NOTE) {
      byIndex.delete(index);
      continue;
    }
    const note = Number(e[1]);
    if (!Number.isFinite(note) || note < 0 || note > FLAYR_GRAPH_MAX_NOTE) continue;
    byIndex.set(index, [index, Math.round(note * 1000) / 1000, mode]);
  }
  return Array.from(byIndex.values()).sort((a, b) => a[0] - b[0]);
}

/** Merge graph edits from the live engine (full list) into persisted sparse list. */
export function mergeFlayrGraphEdits(base, edits) {
  return normalizeFlayrGraphEdits([...(base || []), ...(edits || [])]);
}

/**
 * Captured-pitch persistence (Graph mode input trace).
 *
 * The original plug-in saves its full 30-minute PitchTrack (up to ~4.3 MB).
 * BandCraft project JSON is capped at 2 MB, so the captured input trace is
 * stored compactly: a base64 Uint16 little-endian array on the same 5 ms grid,
 * quantized to 1/50 semitone (2 cents) with 65535 = no pitch. Up to 10 minutes
 * (the mixdown length limit) is persisted; longer sessions still work live.
 */
export const FLAYR_INPUT_QUANT = 50;
export const FLAYR_INPUT_SENTINEL = 65535;
export const FLAYR_INPUT_MAX_SAMPLES = 120000;
const FLAYR_INPUT_MAX_B64 = Math.ceil(FLAYR_INPUT_MAX_SAMPLES * 2 / 3) * 4 + 4;

const b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function bytesToBase64(bytes) {
  if (typeof btoa === 'function') {
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += b64Chars[b0 >> 2];
    out += b64Chars[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : b64Chars[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : b64Chars[b2 & 63];
  }
  return out;
}

function base64ToBytes(str) {
  if (typeof atob === 'function') {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const clean = str.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (b64Chars.indexOf(clean[i]) << 18) | (b64Chars.indexOf(clean[i + 1]) << 12)
      | ((clean[i + 2] ? b64Chars.indexOf(clean[i + 2]) : 0) << 6)
      | (clean[i + 3] ? b64Chars.indexOf(clean[i + 3]) : 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Encode a Float32Array of captured notes (NaN = no pitch) into base64. */
export function encodeFlayrInput(samples) {
  if (!samples || !samples.length) return '';
  let end = Math.min(samples.length, FLAYR_INPUT_MAX_SAMPLES);
  while (end > 0 && !Number.isFinite(samples[end - 1])) end--;
  if (end <= 0) return '';
  const bytes = new Uint8Array(end * 2);
  for (let i = 0; i < end; i++) {
    const v = samples[i];
    let q = FLAYR_INPUT_SENTINEL;
    if (Number.isFinite(v)) {
      q = Math.round(Math.min(127, Math.max(0, v)) * FLAYR_INPUT_QUANT);
      if (!Number.isFinite(q)) q = FLAYR_INPUT_SENTINEL;
    }
    bytes[i * 2] = q & 255;
    bytes[i * 2 + 1] = (q >> 8) & 255;
  }
  return bytesToBase64(bytes);
}

/** Decode persisted graphInput into { samples, extent } (samples: Float32Array). */
export function decodeFlayrInput(str, { maxSamples = FLAYR_INPUT_MAX_SAMPLES } = {}) {
  if (typeof str !== 'string' || !str) return { samples: new Float32Array(0), extent: 0 };
  const valid = /^[A-Za-z0-9+/]+={0,2}$/.test(str) && str.length <= FLAYR_INPUT_MAX_B64;
  if (!valid) return { samples: new Float32Array(0), extent: 0 };
  let bytes;
  try { bytes = base64ToBytes(str); } catch { return { samples: new Float32Array(0), extent: 0 }; }
  let n = Math.min(Math.floor(bytes.length / 2), Math.min(FLAYR_INPUT_MAX_SAMPLES, Math.max(0, maxSamples | 0 || 0)));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const q = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    out[i] = q === FLAYR_INPUT_SENTINEL ? NaN : q / FLAYR_INPUT_QUANT;
  }
  while (n > 0 && !Number.isFinite(out[n - 1])) n--;
  return { samples: out.subarray(0, n), extent: n };
}

export function normalizeFlayrTune(raw) {
  const d = defaultFlayrTune();
  if (!raw || typeof raw !== 'object') return d;
  const out = d;
  out.enabled = Boolean(raw.enabled);
  out.preset = typeof raw.preset === 'string' ? raw.preset.slice(0, 64) : '';
  for (const [key, spec] of Object.entries(FLAYR_PARAMS)) out[key] = normParam(key, raw[key], spec);
  out.transpose = Math.round(clampNum(raw.transpose, -12, 12, 0));
  out.key = Math.trunc(clampNum(raw.key, 0, 11, 0));
  out.scale = Math.trunc(clampNum(raw.scale, 0, 12, 0));
  out.inputType = Math.trunc(clampNum(raw.inputType, 0, 3, 1));
  out.formant = raw.formant === undefined ? d.formant : Boolean(raw.formant);
  out.midiTarget = Boolean(raw.midiTarget);
  out.live = Boolean(raw.live);
  out.graph = Boolean(raw.graph);
  out.armed = Boolean(raw.armed);
  const removed = new Array(12).fill(false);
  if (Array.isArray(raw.removed)) {
    for (let i = 0; i < 12; i++) removed[i] = Boolean(raw.removed[i]);
  } else if (raw.removed && typeof raw.removed === 'object') {
    for (let i = 0; i < 12; i++) removed[i] = Boolean(raw.removed[i]);
  }
  for (let i = 0; i < 12; i++) {
    if (raw[`rm${i}`] !== undefined) removed[i] = Boolean(raw[`rm${i}`]);
  }
  out.removed = removed;
  out.graphEdits = normalizeFlayrGraphEdits(raw.graphEdits);
  out.graphInput = (typeof raw.graphInput === 'string'
    && raw.graphInput.length > 0
    && raw.graphInput.length <= FLAYR_INPUT_MAX_B64
    && /^[A-Za-z0-9+/]+={0,2}$/.test(raw.graphInput))
    ? raw.graphInput : '';
  return out;
}

/** Apply a factory preset exactly like setCurrentProgram (only its 8 parameters). */
export function applyFlayrPreset(rawConfig, idOrName) {
  const cfg = normalizeFlayrTune(rawConfig);
  const pr = getFlayrPreset(idOrName);
  if (!pr) return cfg;
  cfg.preset = pr.id;
  cfg.retune = normParam('retune', pr.retune, FLAYR_PARAMS.retune);
  cfg.humanize = normParam('humanize', pr.humanize, FLAYR_PARAMS.humanize);
  cfg.expression = normParam('expression', pr.expression, FLAYR_PARAMS.expression);
  cfg.natvib = normParam('natvib', pr.natvib, FLAYR_PARAMS.natvib);
  cfg.formantShift = normParam('formantShift', pr.formantShift, FLAYR_PARAMS.formantShift);
  cfg.transpose = Math.round(clampNum(pr.transpose, -12, 12, 0));
  cfg.vibDepth = normParam('vibDepth', pr.vibDepth, FLAYR_PARAMS.vibDepth);
  cfg.formant = Boolean(pr.formant);
  return cfg;
}

/** Same conversion as FlayrTuneProcessor::readParams(). */
export function flayrDSPParams(config) {
  const c = normalizeFlayrTune(config);
  let removedMask = 0;
  for (let pc = 0; pc < 12; pc++) if (c.removed[pc]) removedMask |= 1 << pc;
  return {
    retuneMs: c.retune,
    humanize: c.humanize / 100,
    expression: c.expression / 100,
    naturalVibratoDb: c.natvib,
    key: c.key,
    scale: c.scale,
    removedMask,
    midiTarget: c.midiTarget,
    transpose: c.transpose,
    concertA: c.concertA,
    formantPreserve: c.formant,
    throat: 2 ** (-c.formantShift / 12),
    tracking: c.tracking / 100,
    inputType: c.inputType,
    vibRateHz: c.vibRate,
    vibDepthCents: c.vibDepth,
    vibDelayMs: c.vibDelay,
    mix: c.mix / 100,
    outputGain: 10 ** (c.output / 20),
    liveMode: c.live,
  };
}

/** A signature capturing everything that changes the worklet topology/graph. */
export function flayrTuneSignature(config) {
  const c = normalizeFlayrTune(config);
  return [
    c.enabled ? 1 : 0, c.live ? 1 : 0, c.graph ? 1 : 0, c.armed ? 1 : 0, c.midiTarget ? 1 : 0, c.formant ? 1 : 0,
    c.inputType, c.key, c.scale, c.formantShift, c.transpose, c.vibDelay,
    c.removed.map((v) => (v ? 1 : 0)).join(''),
  ].join('|');
}

/** Normalized (0..1) knob position, honoring the same skew as the plug-in range. */
export function flayrKnobNorm(key, value) {
  const spec = FLAYR_PARAMS[key];
  if (!spec) return 0;
  const v = clampNum(value, spec.min, spec.max, spec.def);
  const p = (v - spec.min) / (spec.max - spec.min);
  if (v === 0 && spec.skew) return 0;
  if (spec.skew) {
    const inner = (spec.skew - spec.min) / (spec.max - spec.min);
    if (inner > 0 && inner < 1) {
      const skew = Math.log(0.5) / Math.log(inner);
      return Math.pow(p, skew);
    }
  }
  return p;
}

/** Quantize a knob value to its step and clamp it to its range. */
export function flayrQuantizeValue(key, value) {
  const spec = FLAYR_PARAMS[key];
  if (!spec) return Number(value) || 0;
  if (key === 'transpose') return Math.round(clampNum(value, -12, 12, 0));
  return normParam(key, value, spec);
}

/** Convert a normalized knob drag position back into a quantized value. */
export function flayrKnobValueFromNorm(key, norm) {
  const spec = FLAYR_PARAMS[key];
  if (!spec) return 0;
  const n = clampNum(norm, 0, 1, 0);
  let p = n;
  if (spec.skew) {
    const inner = (spec.skew - spec.min) / (spec.max - spec.min);
    if (inner > 0 && inner < 1) {
      const skew = Math.log(0.5) / Math.log(inner);
      p = Math.pow(n, 1 / skew);
    }
  }
  return flayrQuantizeValue(key, spec.min + p * (spec.max - spec.min));
}

/** Human-readable value display for knobs. */
export function formatFlayrValue(key, value) {
  const spec = FLAYR_PARAMS[key];
  if (!spec) return String(value ?? '');
  const v = Number(value);
  if (!Number.isFinite(v)) return '0';
  const step = spec.step || 1;
  const decimals = step < 0.05 ? 2 : step < 1 ? 1 : 0;
  const unit = key === 'vibDepth' ? 'c' : spec.unit;
  const suffix = unit === '%' ? ' %' : ` ${unit}`;
  return `${v.toFixed(decimals)}${suffix}`;
}

export default {
  FLAYR_KEYS, FLAYR_SCALE_NAMES, FLAYR_INPUT_TYPES, FLAYR_PARAMS, FLAYR_PRESETS,
  defaultFlayrTune, normalizeFlayrTune, applyFlayrPreset, flayrDSPParams,
  flayrScaleIntervals, flayrScalePitchClasses, flayrEstimateKey,
  encodeFlayrInput, decodeFlayrInput, flayrKnobNorm, flayrKnobValueFromNorm,
  flayrQuantizeValue, formatFlayrValue,
};
