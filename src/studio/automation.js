/**
 * Parameter automation lanes (track volume, pan and effect parameters).
 *
 * doc.tracks[].automation = [{
 *   id, target: 'volume' | 'pan' | 'effect',
 *   effectId?, param?,                         // for target === 'effect'
 *   points: [{ id, time (s), value, shape? }]  // sorted by time
 * }]
 * `shape` = { kind: 'linear' | 'square' | 'smooth' | 'stairs', tension: 0..100 }
 * styles the segment that STARTS at that point (Honeydew's automation curves):
 * linear is a power curve (straight at tension 50), square holds then jumps at
 * tension/100, smooth is a normalised smoothstep whose steepness follows
 * tension, stairs walks 2…16 equal steps. Missing shape = linear at 50.
 * Values: volume 0..1.5, pan -1..1, effect params normalised 0..1
 * (mapped to the real parameter range with mapEffectNorm).
 */
import { paramDef } from './effectsModel.js';
import { quarterAtTime } from './tempo.js';

function clampNum(v, min, max, fallback = min) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
function uid(prefix = 'id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export const AUTOMATION_TARGETS = ['volume', 'pan', 'effect'];
export const MAX_AUTOMATION_LANES = 24;
export const MAX_AUTOMATION_POINTS = 256;
export const AUTOMATION_VALUE_RANGE = {
  volume: { min: 0, max: 1.5 },
  pan: { min: -1, max: 1 },
  effect: { min: 0, max: 1 },
};
export const AUTOMATION_SHAPES = ['linear', 'square', 'smooth', 'stairs'];
export const DEFAULT_SHAPE = Object.freeze({ kind: 'linear', tension: 50 });
/** Samples used per curved segment when scheduling native AudioParam ramps. */
const CURVE_STEPS = 48;

/** Coerce a stored shape to `{ kind, tension }` with defaults linear / 50. */
export function normalizeShape(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    kind: AUTOMATION_SHAPES.includes(r.kind) ? r.kind : 'linear',
    tension: Math.round(clampNum(r.tension, 0, 100, 50)),
  };
}

/** Stairs step count: max(2, round(16^t)), so 2 at 0 %, 4 at 50 %, 16 at 100 %. */
export function stairsCount(tension) {
  return Math.max(2, Math.round(Math.pow(16, clampNum(tension, 0, 100, 50) / 100)));
}

/**
 * Value at fraction x (0…1) of a segment running from value a to value b with
 * `shape` — the port of Honeydew's `shape_value`. With t = tension/100 and
 * k = 8^(2t−1): linear g = x^k, square g = 0 until x reaches t then 1, smooth
 * g = normalised smoothstep(½ + k(x − ½)), stairs g = floor(x·n)/n for
 * n = stairsCount(tension). Exactly a at x ≤ 0 and b at x ≥ 1.
 */
export function shapeValue(shape, a, b, x) {
  if (!(x > 0)) return a;
  if (x >= 1) return b;
  const s = normalizeShape(shape);
  if (s.kind === 'linear' && s.tension === 50) return a + (b - a) * x;
  const t = s.tension / 100;
  const k = Math.pow(8, 2 * t - 1);
  let g;
  if (s.kind === 'square') {
    g = x >= t ? 1 : 0;
  } else if (s.kind === 'smooth') {
    const m = (v) => Math.min(1, Math.max(0, 0.5 + k * (v - 0.5)));
    const smooth = (v) => { const q = m(v); return q * q * (3 - 2 * q); };
    const s0 = smooth(0);
    g = (smooth(x) - s0) / (smooth(1) - s0);
  } else if (s.kind === 'stairs') {
    const n = stairsCount(s.tension);
    g = Math.floor(x * n) / n;
  } else {
    g = Math.pow(x, k);
  }
  return a + (b - a) * g;
}

export function clampAutomationValue(target, value) {
  const r = AUTOMATION_VALUE_RANGE[target] || AUTOMATION_VALUE_RANGE.volume;
  const n = Number(value);
  return Math.round(clampNum(Number.isFinite(n) ? n : r.min, r.min, r.max, r.min) * 10000) / 10000;
}

export function normalizeAutomation(raw) {
  const out = [];
  const seen = new Set();
  for (const lane of Array.isArray(raw) ? raw : []) {
    if (!lane || typeof lane !== 'object' || out.length >= MAX_AUTOMATION_LANES) continue;
    const target = AUTOMATION_TARGETS.includes(lane.target) ? lane.target : null;
    if (!target) continue;
    const effectId = target === 'effect' && typeof lane.effectId === 'string' && lane.effectId ? lane.effectId : null;
    const param = target === 'effect' && typeof lane.param === 'string' && lane.param ? lane.param : null;
    if (target === 'effect' && (!effectId || !param)) continue;
    const key = target === 'effect' ? `effect:${effectId}:${param}` : target;
    if (seen.has(key)) continue;
    seen.add(key);
    const points = [];
    const pseen = new Set();
    for (const p of Array.isArray(lane.points) ? lane.points : []) {
      if (!p || typeof p !== 'object' || points.length >= MAX_AUTOMATION_POINTS) continue;
      const time = Math.round(clampNum(p.time, 0, 36000, 0) * 1000) / 1000;
      let id = typeof p.id === 'string' && p.id ? p.id : uid('pt');
      if (pseen.has(id)) id = uid('pt');
      pseen.add(id);
      points.push({ id, time, value: clampAutomationValue(target, p.value), shape: normalizeShape(p.shape) });
    }
    points.sort((a, b) => a.time - b.time);
    // Drop exact duplicate timestamps (keep the later point).
    const dedup = [];
    for (const p of points) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1].time - p.time) < 0.002) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    }
    out.push({
      id: typeof lane.id === 'string' && lane.id ? lane.id : uid('auto'),
      target,
      ...(target === 'effect' ? { effectId, param } : {}),
      points: dedup,
    });
  }
  return out;
}

/** Shaped automation value at time t, or `fallback` when the lane has no points. */
export function automationValueAt(lane, t, fallback = 0) {
  const pts = lane?.points;
  if (!Array.isArray(pts) || pts.length === 0) return fallback;
  const time = Number(t) || 0;
  if (time <= pts[0].time) return pts[0].value;
  const last = pts[pts.length - 1];
  if (time >= last.time) return last.value;
  // Binary search for the segment containing t.
  let lo = 0; let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].time <= time) lo = mid; else hi = mid;
  }
  const a = pts[lo]; const b = pts[hi];
  const span = b.time - a.time;
  if (span <= 1e-9) return b.value;
  const x = (time - a.time) / span;
  return shapeValue(a.shape, a.value, b.value, x);
}

/** Add or replace a point at `time` (within `epsilon` seconds). Returns the new lane. */
export function upsertAutomationPoint(lane, time, value, epsilon = 0.02, shape = undefined) {
  const pts = Array.isArray(lane.points) ? lane.points.slice() : [];
  const t = Math.round(Math.max(0, Number(time) || 0) * 1000) / 1000;
  const v = clampAutomationValue(lane.target, value);
  const i = pts.findIndex((p) => Math.abs(p.time - t) <= epsilon);
  if (i >= 0) {
    // Moving/replacing a point keeps its outgoing shape unless a new one is supplied.
    pts[i] = { ...pts[i], time: t, value: v, ...(shape !== undefined ? { shape: normalizeShape(shape) } : {}) };
  } else {
    pts.push({ id: uid('pt'), time: t, value: v, shape: normalizeShape(shape) });
  }
  pts.sort((a, b) => a.time - b.time);
  return { ...lane, points: pts.slice(-MAX_AUTOMATION_POINTS) };
}

/** Change the segment shape that starts at `pointId`. Returns the same lane when nothing changes. */
export function updateAutomationPointShape(lane, pointId, patch = {}) {
  const pts = Array.isArray(lane.points) ? lane.points : [];
  const cur = pts.find((p) => p.id === pointId);
  if (!cur) return lane;
  const prevShape = normalizeShape(cur.shape);
  const nextShape = normalizeShape({ ...prevShape, ...(patch || {}) });
  if (nextShape.kind === prevShape.kind && nextShape.tension === prevShape.tension) return lane;
  return {
    ...lane,
    points: pts.map((p) => (p.id === pointId ? { ...p, shape: nextShape } : p)),
  };
}

export function removeAutomationPoint(lane, pointId) {
  return { ...lane, points: (lane.points || []).filter((p) => p.id !== pointId) };
}

/** Find a lane by target (and effectId/param for effect automation). */
export function findAutomationLane(track, { target, effectId = null, param = null }) {
  return (track?.automation || []).find((l) => (
    l.target === target
    && (target !== 'effect' || (l.effectId === effectId && l.param === param))
  )) || null;
}

/**
 * Schedule an automation lane on an AudioParam for [from, to] seconds of
 * project time, so offline renders and live playback follow the same curve.
 * `whenCtx(t)` converts project seconds to AudioContext time.
 *
 * Straight linear segments become one native linear ramp each. Shaped
 * segments are baked into Web Audio's linear ramp + setValueAtTime vocabulary:
 * curved segments (linear with tension ≠ 50, smooth) are sampled every
 * 1/CURVE_STEPS of the segment; square and stairs jumps are placed exactly at
 * their riser times so stepped segments stay truly stepped.
 */
export function scheduleAutomationParam(param, lane, fallback, { from = 0, to = 10, whenCtx = (t) => t } = {}) {
  if (!param || !lane || !Array.isArray(lane.points) || lane.points.length === 0) return false;
  const pts = lane.points;
  const f = Math.max(0, Number(from) || 0);
  const e = Math.max(f + 0.01, Number(to) || 0);
  const val = (t) => automationValueAt(lane, t, fallback);
  try {
    param.cancelScheduledValues(0);
    const base = whenCtx(f);
    param.setValueAtTime(val(f), base);
    const events = []; // { t, v, jump } in ascending time
    const push = (t, v, jump) => {
      if (!(t > f + 1e-5) || t > e + 1e-6) return;
      events.push({ t: Math.min(t, e), v, jump });
    };
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]; const b = pts[i + 1];
      const span = b.time - a.time;
      if (span <= 1e-6 || b.time <= f + 1e-5) continue;
      if (a.time >= e - 1e-5) break;
      const s = normalizeShape(a.shape);
      const segFrom = Math.max(f, a.time);
      const x0 = (segFrom - a.time) / span;
      const x1 = Math.min(1, (e - a.time) / span);
      // Curves ramp from the previous event, so anchor them at the segment start
      // when the window opens before it (e.g. after a square/stairs hold).
      if (a.time > f + 1e-5 && (s.kind === 'linear' || s.kind === 'smooth')
        && (events.length === 0 || events[events.length - 1].t < a.time - 1e-5)) {
        push(a.time, a.value, true);
      }
      if (s.kind === 'linear' && s.tension === 50) {
        if (x1 >= 1) push(b.time, b.value, false);
        else push(e, shapeValue(s, a.value, b.value, x1), false);
      } else if (s.kind === 'square') {
        const t = s.tension / 100;
        const jt = t < 1 ? a.time + t * span : b.time;
        push(jt, b.value, true);
      } else if (s.kind === 'stairs') {
        const n = stairsCount(s.tension);
        for (let k = 1; k < n; k++) {
          push(a.time + (k / n) * span, a.value + (b.value - a.value) * (k / n), true);
        }
        push(b.time, b.value, true);
      } else {
        // Curved: sample the segment (partially, when the window starts or ends inside it).
        const steps = Math.max(2, Math.ceil(CURVE_STEPS * (x1 - x0)));
        for (let k = 1; k <= steps; k++) {
          const x = x0 + ((x1 - x0) * k) / steps;
          push(a.time + x * span, shapeValue(s, a.value, b.value, x), false);
        }
      }
    }
    let lastTc = base;
    for (const ev of events) {
      let tc = whenCtx(ev.t);
      if (tc <= lastTc + 1e-5) tc = lastTc + 0.0002;
      if (ev.jump) param.setValueAtTime(ev.v, tc);
      else param.linearRampToValueAtTime(ev.v, Math.max(base + 0.001, tc));
      lastTc = tc;
    }
    return true;
  } catch {
    return false;
  }
}

/** True when the track has any automation lane with at least one point. */
export function hasAutomation(track) {
  return (track?.automation || []).some((l) => l.points && l.points.length > 0);
}

/* ------------------------------------------------------------------ */
/* Effect LFO modulation                                               */
/* ------------------------------------------------------------------ */

/** Bipolar LFO waveform in [-1, 1] for a phase in cycles. */
export function lfoWave(shape, phase) {
  const p = phase - Math.floor(phase);
  switch (shape) {
    case 'triangle': return p < 0.25 ? p * 4 : p < 0.75 ? 2 - p * 4 : p * 4 - 4;
    case 'square': return p < 0.5 ? 1 : -1;
    case 'saw': return p * 2 - 1;
    default: return Math.sin(p * 2 * Math.PI);
  }
}

/** Phase (cycles) of an effect LFO at project time t (seconds). */
export function lfoPhase(lfo, timeSec, tempoDoc, bpm = 92) {
  const t = Math.max(0, Number(timeSec) || 0);
  if (lfo?.sync) {
    const doc = tempoDoc || { bpm, tempoMap: [] };
    const quarters = quarterAtTime(doc, t);
    return quarters / Math.max(0.0625, Number(lfo.beats) || 1);
  }
  return t * Math.max(0.01, Number(lfo.rate) || 1);
}

/**
 * Return the effect list with every active LFO applied at project time `timeSec`.
 * Modulates a single float parameter around its stored value by `depth` of the
 * parameter's full range (bipolar). Tempo-synced LFOs follow the tempo map.
 */
export function applyLfoToEffects(effects, timeSec, tempoDoc = null, bpm = 92) {
  const list = effects || [];
  if (!list.some((e) => e?.lfo?.on && !e.bypass)) return list;
  let out = null;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e?.lfo?.on || e.bypass) continue;
    const d = paramDef(e.slug, e.lfo.param);
    if (!d || d.kind !== 'float') continue;
    const base = clampNum(e.params?.[e.lfo.param], d.min, d.max, d.def);
    const wave = lfoWave(e.lfo.shape, lfoPhase(e.lfo, timeSec, tempoDoc, bpm));
    const span = d.max - d.min;
    const v = Math.min(d.max, Math.max(d.min, base + wave * (Number(e.lfo.depth) || 0) * span * 0.5));
    if (!out) out = list.slice();
    out[i] = { ...e, params: { ...e.params, [e.lfo.param]: Math.round(v * 1e6) / 1e6 } };
  }
  return out || list;
}

export function hasActiveLfo(effects) {
  return (effects || []).some((e) => e?.lfo?.on && !e.bypass);
}

/** True when the project contains any automation or effect LFO worth ticking. */
export function docHasModulation(doc) {
  if (!doc) return false;
  for (const t of doc.tracks || []) {
    if (t.automation?.some((l) => l.points?.length)) return true;
    if (t.effects?.some((e) => e.lfo?.on && !e.bypass)) return true;
  }
  if ((doc.masterEffects || []).some((e) => e.lfo?.on && !e.bypass)) return true;
  for (const b of doc.buses || []) if ((b.effects || []).some((e) => e.lfo?.on && !e.bypass)) return true;
  return false;
}
