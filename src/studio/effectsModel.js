/**
 * Effect-chain data helpers: catalog lookups, param normalization, presets.
 * A track's effects are stored as [{ id, slug, bypass, params }] (max 20).
 */
import { EFFECTS, MAX_EFFECTS_PER_TRACK, NOTE_BEATS, PRESETS } from './effectsCatalog.js';

const effectIds = () => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `fx-${crypto.randomUUID()}`;
  } catch { /* insecure context */ }
  return `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

export function getEffect(slug) {
  return EFFECTS[slug] || null;
}

export function paramDef(slug, paramSlug) {
  const e = EFFECTS[slug];
  if (!e) return null;
  return e.params.find((p) => p.slug === paramSlug) || null;
}

export function defaultParams(slug) {
  const e = EFFECTS[slug];
  if (!e) return {};
  const out = {};
  for (const p of e.params) out[p.slug] = p.def;
  return out;
}

export function normalizeParamValue(def, value) {
  if (!def) return value;
  if (def.kind === 'float') {
    let n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) n = def.def;
    if (n < def.min) n = def.min;
    if (n > def.max) n = def.max;
    // avoid float dust from persisted JSON
    return Math.round(n * 1e6) / 1e6;
  }
  if (def.kind === 'enum') {
    const hit = def.choices.some((c) => c[0] === value);
    return hit ? value : def.def;
  }
  if (def.kind === 'bool') {
    return typeof value === 'boolean' ? value : def.def;
  }
  return value;
}

export function normalizeEffectParams(slug, raw) {
  const e = EFFECTS[slug];
  if (!e) return {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const p of e.params) {
    out[p.slug] = Object.prototype.hasOwnProperty.call(src, p.slug)
      ? normalizeParamValue(p, src[p.slug])
      : p.def;
  }
  return out;
}

export const LFO_SHAPES = ['sine', 'triangle', 'square', 'saw'];
export const LFO_BEATS = [0.25, 0.5, 1, 2, 4, 8];

/** Normalize an effect's built-in LFO modulation (null when off/invalid). */
export function normalizeEffectLfo(raw, slug) {
  if (!raw || typeof raw !== 'object' || raw.on === false) return null;
  const defs = EFFECTS[slug]?.params || [];
  const param = typeof raw.param === 'string' && defs.some((p) => p.slug === raw.param && p.kind === 'float') ? raw.param : null;
  if (!param) return null;
  const rate = Math.round(Math.min(20, Math.max(0.05, Number(raw.rate) || 1)) * 100) / 100;
  const beats = LFO_BEATS.includes(Number(raw.beats)) ? Number(raw.beats) : 1;
  const depth = Math.round(Math.min(1, Math.max(0, Number(raw.depth) || 0)) * 100) / 100;
  const shape = LFO_SHAPES.includes(raw.shape) ? raw.shape : 'sine';
  if (raw.on !== true && depth <= 0.001) return null;
  return { on: true, param, rate, beats, sync: Boolean(raw.sync), depth, shape };
}

export function normalizeEffectEntry(raw, usedIds = new Set()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const slug = raw.slug;
  if (typeof slug !== 'string' || !EFFECTS[slug]) return null;
  let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : '';
  if (!id || usedIds.has(id)) {
    do { id = effectIds(); } while (usedIds.has(id));
  }
  usedIds.add(id);
  const mixNum = Number(raw.mix);
  return {
    id,
    slug,
    bypass: raw.bypass === true,
    params: normalizeEffectParams(slug, raw.params),
    routing: raw.routing === 'parallel' ? 'parallel' : 'serial',
    mix: Number.isFinite(mixNum) ? Math.round(Math.min(1, Math.max(0, mixNum)) * 100) / 100 : 1,
    sidechainSource: typeof raw.sidechainSource === 'string' && raw.sidechainSource ? raw.sidechainSource.slice(0, 80) : null,
    lfo: normalizeEffectLfo(raw.lfo, slug),
  };
}

export function normalizeEffects(rawList) {
  const out = [];
  const used = new Set();
  if (!Array.isArray(rawList)) return out;
  for (const raw of rawList) {
    if (out.length >= MAX_EFFECTS_PER_TRACK) break;
    const entry = normalizeEffectEntry(raw, used);
    if (entry) out.push(entry);
  }
  return out;
}

export function makeEffect(slug, overrides = {}) {
  if (!EFFECTS[slug]) return null;
  const mixNum = Number(overrides.mix);
  return {
    id: overrides.id || effectIds(),
    slug,
    bypass: Boolean(overrides.bypass),
    params: normalizeEffectParams(slug, overrides.params),
    routing: overrides.routing === 'parallel' ? 'parallel' : 'serial',
    mix: Number.isFinite(mixNum) ? Math.round(Math.min(1, Math.max(0, mixNum)) * 100) / 100 : 1,
    sidechainSource: typeof overrides.sidechainSource === 'string' && overrides.sidechainSource ? overrides.sidechainSource.slice(0, 80) : null,
    lfo: normalizeEffectLfo(overrides.lfo, slug),
  };
}

/** Convert a factory preset into a fresh effect chain (max 20 entries). */
export function presetToEffects(presetSlug) {
  const preset = PRESETS[presetSlug];
  if (!preset) return [];
  const out = [];
  const used = new Set();
  for (const fx of preset.chain) {
    if (out.length >= MAX_EFFECTS_PER_TRACK) break;
    let id = effectIds();
    while (used.has(id)) id = effectIds();
    used.add(id);
    out.push({ id, slug: fx.slug, bypass: Boolean(fx.bypass), params: normalizeEffectParams(fx.slug, fx.params) });
  }
  return out;
}

export function noteSeconds(note, bpm) {
  const beats = NOTE_BEATS[note] ?? 1;
  const tempo = Math.min(240, Math.max(40, Number(bpm) || 92));
  return (beats * 60) / tempo;
}

/** Structural signature: changes when effects are added, removed or reordered. */
export function effectStructureKey(effects) {
  if (!Array.isArray(effects) || !effects.length) return '';
  return effects.map((e) => `${e.id}/${e.slug}`).join(',');
}

/** True when the param is active given the effect's current mode selectors. */
export function isParamVisible(effectSlug, paramSlug, params) {
  const p = params || {};
  const unitSelect = p.delayUnitSelection;
  if (effectSlug === 'pingpongDelay') {
    if (paramSlug === 'delayTimeSec') return unitSelect === 'delayTimeSec';
    if (paramSlug === 'delayTimeBeats') return unitSelect !== 'delayTimeSec';
    if (paramSlug === 'delayOffsetSec') return p.delayOffsetUnitSelection === 'delayOffsetSec';
    if (paramSlug === 'delayOffsetBeats') return p.delayOffsetUnitSelection !== 'delayOffsetSec';
  }
  if (effectSlug === 'beatSyncDelay2') {
    if (paramSlug === 'delayTime') return unitSelect === 'delayTime';
    if (paramSlug === 'syncDelay') return unitSelect !== 'delayTime';
  }
  if (effectSlug === 'ddelayPlus2') {
    if (paramSlug === 'delayTimeMsec') return unitSelect === 'delayTimeMsec';
    if (paramSlug === 'delayTimeBeats') return unitSelect !== 'delayTimeMsec';
  }
  if (effectSlug === 'autoFilter') {
    if (paramSlug === 'lfoRate') return p.lfoRateUnitSelection === 'lfoRate';
    if (paramSlug === 'syncLfoRate') return p.lfoRateUnitSelection !== 'lfoRate';
  }
  if (effectSlug === 'autoPan') {
    if (paramSlug === 'rateHz') return p.rateUnitSelection === 'rateHz';
    if (paramSlug === 'rateBeats') return p.rateUnitSelection !== 'rateHz';
  }
  if (effectSlug === 'reverser') {
    if (paramSlug === 'intervalTimeSec') return p.intervalUnitSelection === 'intervalTimeSec';
    if (paramSlug === 'intervalTimeBeats') return p.intervalUnitSelection !== 'intervalTimeSec';
  }
  // Honeydew effects mirror the reference panels' mode-dependent controls.
  if (effectSlug === 'hdNoteEcho') {
    if (paramSlug === 'delay') return !p.sync;
    if (paramSlug === 'delaySync') return Boolean(p.sync);
  }
  if (effectSlug === 'hdTapeStop') {
    if (paramSlug === 'stopTime' || paramSlug === 'startTime') return !p.sync;
    if (paramSlug === 'stopBeats' || paramSlug === 'startBeats') return Boolean(p.sync);
  }
  if (effectSlug === 'hdArpeggiator') {
    if (paramSlug === 'rate') return Boolean(p.sync);
    if (paramSlug === 'rateMs') return !p.sync;
  }
  if (effectSlug === 'hdModulator') {
    const source = p.source || 'envelope';
    const env = source === 'envelope';
    if (paramSlug === 'gain' || paramSlug === 'attack' || paramSlug === 'release') return env;
    if (paramSlug === 'sync') return !env;
    if (paramSlug === 'rate') return !env && !p.sync;
    if (paramSlug === 'division') return !env && Boolean(p.sync);
    if (paramSlug === 'shape') return source === 'lfo';
    if (paramSlug === 'smooth') return source === 'random';
  }
  if (effectSlug === 'hdWaveshaper') {
    if (paramSlug === 'lfoRateFree') return !p.lfoSync;
    if (paramSlug === 'lfoRate') return Boolean(p.lfoSync);
  }
  if (effectSlug === 'hdWowFlutter') {
    if (paramSlug === 'wowRate' || paramSlug === 'flutterRate') return !p.sync;
    if (paramSlug === 'wowRateSync' || paramSlug === 'flutterRateSync') return Boolean(p.sync);
    if (paramSlug === 'randomRateSync') return false;
  }
  if (effectSlug === 'hdCombFilter') {
    const manual = (p.mode || 'manual') === 'manual';
    if (paramSlug === 'pitch') return manual && !p.snap;
    if (paramSlug === 'pitchOct' || paramSlug === 'pitchNote') return manual && Boolean(p.snap);
    if (paramSlug === 'offset') return !manual;
  }
  if (effectSlug === 'hdScale') {
    if (/^note/.test(paramSlug)) return p.scale === 'custom';
  }
  return true;
}

/** Human-readable value for a param (BandLab-style display ranges). */
export function formatParamValue(def, value) {
  if (!def) return '';
  if (def.kind === 'bool') return value ? 'On' : 'Off';
  if (def.kind === 'enum') {
    const hit = def.choices.find((c) => c[0] === value);
    return hit ? hit[1] : String(value ?? '');
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  let v = n;
  const hasDisplayRange = def.dMin !== 0 || def.dMax !== 0;
  if (hasDisplayRange) {
    // Display ranges can differ from the stored range (e.g. 0..1 shown as 0..100 %).
    // Log-scaled params map through their knob position (log space).
    let t;
    if (def.scale === 'log' && def.min > 0 && n > 0) t = Math.log(n / def.min) / Math.log(def.max / def.min);
    else {
      const span = def.max - def.min;
      t = span === 0 ? 0 : (n - def.min) / span;
    }
    t = Math.min(1, Math.max(0, t));
    v = def.dMin + t * (def.dMax - def.dMin);
  }
  let unit = def.dUnit || '';
  if (!unit && def.unit && def.unit !== 'unknown') unit = def.unit;
  if (Math.abs(v) < 0.0005) v = 0;
  const abs = Math.abs(v);
  const nearInt = Math.abs(v - Math.round(v)) < 0.005;
  let decimals;
  if (abs >= 100) decimals = 0;
  else if (abs >= 10) decimals = nearInt ? 0 : (Math.abs(v * 10 - Math.round(v * 10)) < 0.005 ? 1 : 2);
  else if (Number.isInteger(def.step) && def.step >= 1) decimals = 0;
  else if (nearInt) decimals = 0;
  else if (Math.abs(v * 10 - Math.round(v * 10)) < 0.005) decimals = 1;
  else decimals = 2;
  let text = v.toFixed(decimals);
  if (text === '-0' || text === '-0.0' || text === '-0.00') text = text.slice(1);
  return `${text}${unit ? ` ${unit}` : ''}`;
}

/** Map a 0..1 automation value to a real float parameter value (null for discrete params). */
export function normToParamValue(slug, paramSlug, norm) {
  const d = paramDef(slug, paramSlug);
  if (!d || d.kind !== 'float') return null;
  const t = Math.min(1, Math.max(0, Number(norm) || 0));
  return d.min + (d.max - d.min) * t;
}

/** Map a real float parameter value back to 0..1 automation space. */
export function paramValueToNorm(slug, paramSlug, value) {
  const d = paramDef(slug, paramSlug);
  if (!d || d.kind !== 'float') return 0;
  const span = d.max - d.min;
  if (!(span > 0)) return 0;
  return Math.min(1, Math.max(0, (Number(value) - d.min) / span));
}

export { MAX_EFFECTS_PER_TRACK };
