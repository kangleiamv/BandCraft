/**
 * Parameter automation lanes (track volume, pan and effect parameters).
 *
 * doc.tracks[].automation = [{
 *   id, target: 'volume' | 'pan' | 'effect',
 *   effectId?, param?,                         // for target === 'effect'
 *   points: [{ id, time (s), value }]          // sorted by time
 * }]
 * Values: volume 0..1.5, pan -1..1, effect params normalised 0..1
 * (mapped to the real parameter range with mapEffectNorm).
 */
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
      points.push({ id, time, value: clampAutomationValue(target, p.value) });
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

/** Linear-interpolated automation value at time t, or `fallback` when the lane has no points. */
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
  return a.value + (b.value - a.value) * x;
}

/** Add or replace a point at `time` (within `epsilon` seconds). Returns the new lane. */
export function upsertAutomationPoint(lane, time, value, epsilon = 0.02) {
  const pts = Array.isArray(lane.points) ? lane.points.slice() : [];
  const t = Math.round(Math.max(0, Number(time) || 0) * 1000) / 1000;
  const v = clampAutomationValue(lane.target, value);
  const i = pts.findIndex((p) => Math.abs(p.time - t) <= epsilon);
  if (i >= 0) pts[i] = { ...pts[i], time: t, value: v };
  else pts.push({ id: uid('pt'), time: t, value: v });
  pts.sort((a, b) => a.time - b.time);
  return { ...lane, points: pts.slice(-MAX_AUTOMATION_POINTS) };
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
 */
export function scheduleAutomationParam(param, lane, fallback, { from = 0, to = 10, whenCtx = (t) => t, startOffset = 0 } = {}) {
  if (!param || !lane || !Array.isArray(lane.points) || lane.points.length === 0) return false;
  const pts = lane.points;
  const f = Math.max(0, Number(from) || 0);
  const e = Math.max(f + 0.01, Number(to) || 0);
  const val = (t) => automationValueAt(lane, t, fallback);
  try {
    param.cancelScheduledValues(0);
    const base = whenCtx(f);
    param.setValueAtTime(val(f), base);
    // Breakpoints: every lane point inside (f, e) plus the final boundary.
    const times = pts.map((p) => p.time).filter((t) => t > f + 1e-4 && t < e - 1e-4);
    times.push(e);
    for (const t of times) {
      const tc = whenCtx(t) + (t === e ? 0 : 0);
      const v = val(t);
      if (tc <= base + 1e-6) { param.setValueAtTime(v, base + 1e-5); continue; }
      param.linearRampToValueAtTime(v, Math.max(base + 0.001, tc + startOffset * 0));
    }
    void startOffset;
    return true;
  } catch {
    return false;
  }
}

/** True when the track has any automation lane with at least one point. */
export function hasAutomation(track) {
  return (track?.automation || []).some((l) => l.points && l.points.length > 0);
}

/** True when the project contains any automation or effect LFO worth ticking. */
export function docHasModulation(doc) {
  if (!doc) return false;
  for (const t of doc.tracks || []) {
    if (t.automation?.some((l) => l.target === 'effect' && l.points?.length)) return true;
    if (t.effects?.some((e) => e.lfo?.on)) return true;
  }
  if ((doc.masterEffects || []).some((e) => e.lfo?.on)) return true;
  return false;
}
