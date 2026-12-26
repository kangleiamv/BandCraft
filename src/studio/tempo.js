/**
 * Tempo map + time signature helpers.
 *
 * doc.bpm is the tempo at time 0. doc.tempoMap holds later tempo points:
 *   { id, time (seconds, > 0), bpm, gradual }
 * When a point has `gradual: true`, the tempo ramps linearly from the previous
 * point's BPM up to this point's BPM across the preceding interval; otherwise it
 * steps to the new BPM exactly at `time`.
 * doc.timeSignature = { num, den } (e.g. { num: 4, den: 4 } or { num: 6, den: 8 }).
 */
function clampNum(v, min, max, fallback = min) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
function uid(prefix = 'id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export const MIN_BPM = 40;
export const MAX_BPM = 240;
export const MAX_TEMPO_POINTS = 64;
export const DEFAULT_TIME_SIGNATURE = { num: 4, den: 4 };
export const TIME_SIGNATURE_DENS = [2, 4, 8, 16];
export const COMMON_TIME_SIGNATURES = [
  { num: 4, den: 4, label: '4/4' }, { num: 3, den: 4, label: '3/4' },
  { num: 2, den: 4, label: '2/4' }, { num: 6, den: 8, label: '6/8' },
  { num: 5, den: 4, label: '5/4' }, { num: 7, den: 8, label: '7/8' },
  { num: 12, den: 8, label: '12/8' }, { num: 9, den: 8, label: '9/8' },
  { num: 2, den: 2, label: '2/2' }, { num: 3, den: 8, label: '3/8' },
];

export function normalizeTimeSignature(raw, fallback = DEFAULT_TIME_SIGNATURE) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const fb = fallback || DEFAULT_TIME_SIGNATURE;
  const num = Math.round(clampNum(r.num, 1, 16, fb.num));
  const denRaw = Math.round(clampNum(r.den, 2, 16, fb.den));
  let den = fb.den;
  for (const d of TIME_SIGNATURE_DENS) if (Math.abs(denRaw - d) <= Math.abs(denRaw - den)) den = d;
  return { num, den };
}

export function formatTimeSignature(sig) {
  const s = normalizeTimeSignature(sig);
  return `${s.num}/${s.den}`;
}

/** Normalize explicit tempo-change points (time 0 is always doc.bpm itself). */
export function normalizeTempoMap(raw, bpm = 92) {
  const base = Math.round(clampNum(bpm, MIN_BPM, MAX_BPM, 92));
  const src = Array.isArray(raw) ? raw : [];
  const out = [];
  const times = [];
  for (const p of src) {
    if (!p || typeof p !== 'object') continue;
    if (out.length >= MAX_TEMPO_POINTS) break;
    const time = Math.round(clampNum(p.time, 0, 36000, 0) * 1000) / 1000;
    if (time < 0.05) continue;
    // Reject duplicate/super-close points (keep the later definition).
    const dup = times.findIndex((t) => Math.abs(t - time) < 0.02);
    if (dup >= 0) {
      out[dup] = { id: typeof p.id === 'string' && p.id ? p.id : uid('tempo'), time, bpm: Math.round(clampNum(p.bpm, MIN_BPM, MAX_BPM, base)), gradual: Boolean(p.gradual) };
      times[dup] = time;
      continue;
    }
    times.push(time);
    out.push({
      id: typeof p.id === 'string' && p.id ? p.id : uid('tempo'),
      time,
      bpm: Math.round(clampNum(p.bpm, MIN_BPM, MAX_BPM, base)),
      gradual: Boolean(p.gradual),
    });
  }
  out.sort((a, b) => a.time - b.time);
  void base;
  return out;
}

/** Piecewise tempo segments covering [0, ∞): [{ start, end, bpmStart, bpmEnd }]. */
export function tempoSegments(doc) {
  const base = Math.round(clampNum(doc?.bpm, MIN_BPM, MAX_BPM, 92));
  const map = Array.isArray(doc?.tempoMap) ? doc.tempoMap.filter((p) => p && Number.isFinite(Number(p.time)) && Number(p.time) >= 0.05).sort((a, b) => a.time - b.time) : [];
  const segs = [];
  let prevTime = 0;
  let prevBpm = base;
  for (const p of map) {
    const time = Number(p.time);
    const bpm = clampNum(p.bpm, MIN_BPM, MAX_BPM, base);
    if (time <= prevTime + 0.001) { prevBpm = bpm; continue; }
    segs.push({ start: prevTime, end: time, bpmStart: prevBpm, bpmEnd: p.gradual ? bpm : prevBpm });
    prevTime = time;
    prevBpm = bpm;
  }
  segs.push({ start: prevTime, end: Infinity, bpmStart: prevBpm, bpmEnd: prevBpm });
  return segs;
}

export function bpmAtTime(doc, t) {
  const time = Math.max(0, Number(t) || 0);
  const segs = tempoSegments(doc);
  for (const s of segs) {
    if (time < s.end) {
      if (s.end === Infinity || s.bpmStart === s.bpmEnd) return s.bpmStart;
      const x = clampNum((time - s.start) / (s.end - s.start), 0, 1, 0);
      return s.bpmStart + (s.bpmEnd - s.bpmStart) * x;
    }
  }
  return segs[segs.length - 1].bpmStart;
}

/** Quarter-note beats elapsed from t=0 to time t (integral of BPM/60). */
export function quarterAtTime(doc, t) {
  const time = Math.max(0, Number(t) || 0);
  let q = 0;
  for (const s of tempoSegments(doc)) {
    if (time <= s.start) break;
    const endAt = Math.min(time, s.end === Infinity ? time : s.end);
    const dt = endAt - s.start;
    if (dt <= 0) continue;
    const span = s.end === Infinity ? Infinity : s.end - s.start;
    const bpmEndAt = span === Infinity || s.bpmStart === s.bpmEnd
      ? s.bpmStart
      : s.bpmStart + (s.bpmEnd - s.bpmStart) * Math.min(1, dt / span);
    q += ((s.bpmStart + bpmEndAt) / 2 / 60) * dt;
  }
  return q;
}

/** Seconds at which `q` quarter-note beats have elapsed (inverse of quarterAtTime). */
export function timeAtQuarter(doc, q) {
  const target = Math.max(0, Number(q) || 0);
  if (target === 0) return 0;
  let acc = 0;
  for (const s of tempoSegments(doc)) {
    const dur = s.end === Infinity ? Infinity : s.end - s.start;
    const segBeats = ((s.bpmStart + s.bpmEnd) / 2 / 60) * dur;
    if (acc + segBeats >= target - 1e-9) {
      const need = target - acc;
      if (s.end === Infinity || s.bpmStart === s.bpmEnd) return s.start + (need * 60) / s.bpmStart;
      // Bisection inside a ramp segment (monotonic in time).
      let lo = 0; let hi = dur;
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        const x = mid / dur;
        const beats = ((s.bpmStart + (s.bpmEnd - s.bpmStart) * (x / 2)) / 60) * mid;
        if (beats < need) lo = mid; else hi = mid;
      }
      return s.start + (lo + hi) / 2;
    }
    acc += segBeats;
  }
  return 0;
}

/** Seconds per quarter note at time t (60 / live BPM). */
export function quarterDurationAt(doc, t = 0) {
  return 60 / bpmAtTime(doc, t);
}

/** Seconds per counted beat (denominator value) in the current meter. */
export function beatDurationAt(doc, t = 0) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  return quarterDurationAt(doc, t) * (4 / sig.den);
}

/** Bar length in quarter notes. */
export function barQuarters(doc) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  return sig.num * (4 / sig.den);
}

/** Bar / beat (1-based) at a time in seconds. */
export function barBeatAtTime(doc, t) {
  const time = Math.max(0, Number(t) || 0);
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const unitQ = 4 / sig.den;
  const barLen = sig.num * unitQ;
  const q = quarterAtTime(doc, time);
  const bar = Math.floor((q + 1e-7) / barLen) + 1;
  const inBar = Math.max(0, q - (bar - 1) * barLen);
  const beat = Math.floor((inBar + 1e-7) / unitQ) + 1;
  const frac = Math.max(0, (inBar - (beat - 1) * unitQ) / unitQ);
  return {
    bar, beat: Math.min(sig.num, beat), frac, quarter: q,
    bpm: bpmAtTime(doc, time), sig, quarterInBar: inBar,
  };
}

/** Time at which a given 1-based bar begins. */
export function barStartTime(doc, bar) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const lenQ = sig.num * (4 / sig.den);
  return timeAtQuarter(doc, Math.max(0, (Math.max(1, Math.round(bar)) - 1) * lenQ));
}

/**
 * Snap a time (seconds) to the nearest musical grid position, respecting the
 * time signature and tempo map. `divisions` = grid steps per counted beat
 * (4 = sixteenth notes in 4/4, eighth-note triplets in 6/8, etc).
 */
export function snapTimeTempo(doc, t, divisions = 4) {
  const time = Math.max(0, Number(t) || 0);
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const unitQ = 4 / sig.den;
  const stepQ = unitQ / Math.max(1, divisions);
  const q = quarterAtTime(doc, time);
  const snapped = Math.round(q / stepQ) * stepQ;
  return Math.max(0, timeAtQuarter(doc, snapped));
}

/** All bar ticks within [fromTime, toTime] for the timeline ruler. */
export function barTicksBetween(doc, fromTime, toTime, maxTicks = 400) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const lenQ = sig.num * (4 / sig.den);
  const from = Math.max(0, Number(fromTime) || 0);
  const to = Math.max(from, Number(toTime) || 0);
  const startQ = quarterAtTime(doc, from);
  const endQ = quarterAtTime(doc, to) + 1e-6;
  let bar = Math.floor(startQ / lenQ + 1e-9) + 1;
  const out = [];
  while (out.length < maxTicks) {
    const q = (bar - 1) * lenQ;
    if (q > endQ) break;
    out.push({ bar, time: timeAtQuarter(doc, q), quarter: q });
    bar += 1;
  }
  return out;
}

/** Beat ticks (counted beats) within a time range, for metronome + ruler. */
export function beatTicksBetween(doc, fromTime, toTime, maxTicks = 4000) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const unitQ = 4 / sig.den;
  const barQ = sig.num * unitQ;
  const from = Math.max(0, Number(fromTime) || 0);
  const to = Math.max(from, Number(toTime) || 0);
  const startQ = quarterAtTime(doc, from);
  const endQ = quarterAtTime(doc, to) + 1e-6;
  let idx = Math.floor(startQ / unitQ + 1e-9);
  const out = [];
  while (out.length < maxTicks) {
    const q = idx * unitQ;
    if (q > endQ) break;
    const inBar = Math.round((q % barQ) / unitQ) % sig.num;
    out.push({ time: timeAtQuarter(doc, q), accent: Math.abs(inBar) < 0.5, beatIndex: idx, quarter: q });
    idx += 1;
  }
  return out;
}

/**
 * Metronome click schedule in [fromTime, toTime].
 * Returns [{ time, accent, label }]. Labels/counts follow the counted beat
 * index in the meter, so starting mid-bar still numbers beats correctly.
 */
export function metronomeEvents(doc, fromTime, toTime) {
  const from = Math.max(0, Number(fromTime) || 0);
  const to = Math.max(from, Number(toTime) || 0);
  const beats = beatTicksBetween(doc, from - 1e-6, to + 1e-6);
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const out = [];
  for (const b of beats) {
    if (b.time < from - 0.005) continue;
    const beatInBar = ((Math.round(b.beatIndex ?? 0) % sig.num) + sig.num) % sig.num + 1;
    out.push({ time: b.time, accent: beatInBar === 1, label: String(beatInBar) });
  }
  return out;
}

/**
 * Count-in click schedule for `bars` bars at the tempo/time signature active
 * at the timeline start. Uses the counted beat duration for the meter
 * denominator (e.g. eighth-note beats in 6/8) so the count-in lasts exactly
 * the same length as the bars it counts.
 * Returns { events: [{ time, accent, label, beat, bar }], duration, beatDuration, beatsPerBar, bars }.
 */
export function countInSchedule(doc, bars = 1) {
  const sig = normalizeTimeSignature(doc?.timeSignature);
  const nBars = Math.max(1, Math.round(Number(bars) || 1));
  const bpm0 = bpmAtTime(doc, 0) || Number(doc?.bpm) || 92;
  const beatDuration = (60 / Math.max(MIN_BPM, bpm0)) * (4 / sig.den);
  const events = [];
  const total = sig.num * nBars;
  for (let i = 0; i < total; i++) {
    const beat = (i % sig.num) + 1;
    events.push({
      time: i * beatDuration,
      accent: beat === 1,
      label: String(beat),
      beat,
      bar: Math.floor(i / sig.num) + 1,
    });
  }
  return { events, duration: total * beatDuration, beatDuration, beatsPerBar: sig.num, bars: nBars };
}

/** Total number of bars in a duration, rounded up. */
export function barsInDuration(doc, duration) {
  const lenQ = barQuarters(doc);
  const q = quarterAtTime(doc, Math.max(0, Number(duration) || 0));
  return Math.max(1, Math.ceil((q - 1e-6) / lenQ));
}

/** Beats (quarter notes) spanned by a duration in seconds. */
export function beatsInDuration(doc, duration) {
  return quarterAtTime(doc, Math.max(0, Number(duration) || 0));
}

/** Musical duration (in seconds) of `beats` quarter notes starting at `atTime`. */
export function durationForBeats(doc, beats, atTime = 0) {
  const q0 = quarterAtTime(doc, atTime);
  return Math.max(0, timeAtQuarter(doc, q0 + Math.max(0, Number(beats) || 0)) - Math.max(0, atTime));
}
