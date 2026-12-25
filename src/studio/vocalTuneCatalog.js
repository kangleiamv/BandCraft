/**
 * Vocal Tune Studio catalog — normalized per-clip tuning state.
 *
 * Every audio clip can carry a persisted `clip.vocalTune` document:
 *   { enabled, auto, key, scale, analyzed, notes: [ ...per-note controls ] }
 *
 * Notes are stored in SOURCE-AUDIO seconds (the same timebase as clip.offset),
 * so trimming, moving, splitting or duplicating the clip keeps every correction
 * attached to the same piece of the recording. Each note carries the full
 * per-note feature set from Vocal Tune Studio:
 *   Retune Time, Retune Amount, Volume, Formant corr. and Vibrato controls,
 *   plus pitch (detected -> target) and note timing (offset).
 *
 * Two note kinds share one array:
 *   - 'note'  pitched vocal/instrument note (pitch + time + tone controls)
 *   - 'slice' unpitched timing slice detected for drums / any audio material
 *             (time + volume; pitch controls are inert)
 */
import {
  AUTOPITCH_KEYS, AUTOPITCH_SCALES, nearestScaleMidi, scalePitchClasses,
} from './autopitchCatalog.js';

export const VOCAL_TUNE_KEYS = AUTOPITCH_KEYS;
export const VOCAL_TUNE_SCALES = AUTOPITCH_SCALES;
export const VOCAL_TUNE_STATS = { keys: AUTOPITCH_KEYS.length, scales: AUTOPITCH_SCALES.length };

export const MAX_TUNE_NOTES = 300;
export const MAX_TUNE_NOTE_DURATION = 60;
export const TUNE_OFFSET_MAX = 0.5; // seconds a note/slice can be nudged earlier or later
export const TUNE_RETUNE_TIME_MAX = 200; // ms
export const TUNE_RETUNE_AMOUNT_MAX = 100; // %
export const TUNE_VOLUME_MAX = 12; // dB (also -12)
export const TUNE_FORMANT_MAX = 100; // %
export const TUNE_VIBRATO_RATE_MIN = 3; // Hz
export const TUNE_VIBRATO_RATE_MAX = 9; // Hz
export const TUNE_VIBRATO_DEPTH_MAX = 100; // cents
export const TUNE_PITCH_MIN = 24;
export const TUNE_PITCH_MAX = 100;

/** Default per-note tuning values (also what "Reset note" restores). */
export const TUNE_DEFAULTS = {
  retuneTime: 30, // ms — how quickly the pitch glides onto the target
  retuneAmount: 100, // % — how much of the correction is applied
  volume: 0, // dB
  formantCorr: 75, // % — formant preservation while pitch shifting
  vibrato: false,
  vibratoRate: 5.5, // Hz
  vibratoDepth: 25, // cents
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const KEY_SET = new Set(AUTOPITCH_KEYS.map((k) => k.id));
const SCALE_SET = new Set(AUTOPITCH_SCALES.map((s) => s.id));

const clamp = (v, a, b, fallback = a) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(b, Math.max(a, n));
};
const round = (v, digits = 0) => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};
const int = (v, a, b, fallback = a) => Math.round(clamp(v, a, b, fallback));

let tuneSeq = 0;
function tuneId() {
  tuneSeq += 1;
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `vtn-${crypto.randomUUID()}`;
    }
  } catch { /* insecure context */ }
  return `vtn-${Date.now().toString(36)}-${tuneSeq.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultVocalTune() {
  return {
    enabled: false,
    auto: true,
    key: 'C',
    scale: 'chromatic',
    analyzed: false,
    notes: [],
  };
}

export function midiNoteLabel(midi) {
  const m = Math.round(Number(midi) || 0);
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

export function tuneNoteName(note) {
  if (!note || note.kind === 'slice') return 'Slice';
  return midiNoteLabel(note.targetMidi);
}

/** Normalize one per-note entry (raw -> canonical shape) or null if unusable. */
export function normalizeTuneNote(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = raw.kind === 'slice' ? 'slice' : 'note';
  const start = round(clamp(raw.start, 0, 3600, 0), 3);
  const duration = round(clamp(raw.duration, 0.02, MAX_TUNE_NOTE_DURATION, 0.2), 3);
  if (duration < 0.02) return null;
  const isNote = kind === 'note';
  const detectedMidi = isNote ? round(clamp(raw.detectedMidi, TUNE_PITCH_MIN, TUNE_PITCH_MAX, 60), 3) : 0;
  const targetMidi = isNote
    ? int(raw.targetMidi === undefined || raw.targetMidi === null ? Math.round(detectedMidi) : raw.targetMidi, TUNE_PITCH_MIN, TUNE_PITCH_MAX, Math.round(detectedMidi))
    : 0;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : tuneId();
  return {
    id,
    kind,
    start,
    duration,
    detectedMidi,
    targetMidi,
    offset: round(clamp(raw.offset, -TUNE_OFFSET_MAX, TUNE_OFFSET_MAX, 0), 3),
    retuneTime: int(raw.retuneTime, 0, TUNE_RETUNE_TIME_MAX, TUNE_DEFAULTS.retuneTime),
    retuneAmount: int(raw.retuneAmount, 0, TUNE_RETUNE_AMOUNT_MAX, TUNE_DEFAULTS.retuneAmount),
    volume: round(clamp(raw.volume, -TUNE_VOLUME_MAX, TUNE_VOLUME_MAX, 0), 1),
    formantCorr: isNote ? int(raw.formantCorr, 0, TUNE_FORMANT_MAX, TUNE_DEFAULTS.formantCorr) : 0,
    vibrato: isNote ? Boolean(raw.vibrato) : false,
    vibratoRate: round(clamp(raw.vibratoRate, TUNE_VIBRATO_RATE_MIN, TUNE_VIBRATO_RATE_MAX, TUNE_DEFAULTS.vibratoRate), 1),
    vibratoDepth: isNote ? int(raw.vibratoDepth, 0, TUNE_VIBRATO_DEPTH_MAX, TUNE_DEFAULTS.vibratoDepth) : 0,
  };
}

/** Fresh note/slice with defaults merged in — used by analysis and the editor. */
export function makeTuneNote(partial = {}) {
  const kind = partial.kind === 'slice' ? 'slice' : 'note';
  const base = {
    id: partial.id || tuneId(),
    kind,
    start: partial.start ?? 0,
    duration: partial.duration ?? 0.25,
    detectedMidi: kind === 'slice' ? 0 : (partial.detectedMidi ?? 60),
    targetMidi: kind === 'slice' ? 0 : (partial.targetMidi ?? Math.round(partial.detectedMidi ?? 60)),
    offset: partial.offset ?? 0,
    ...TUNE_DEFAULTS,
    ...partial,
  };
  if (kind === 'slice') {
    base.detectedMidi = 0;
    base.targetMidi = 0;
    base.formantCorr = 0;
    base.vibrato = false;
    base.vibratoDepth = 0;
  }
  return normalizeTuneNote(base) || normalizeTuneNote({ ...base, id: tuneId() });
}

/**
 * Normalize a list of notes. Keeps source-time order, drops entries that fall
 * outside the source audio, clips durations to the remaining audio and caps
 * the list at MAX_TUNE_NOTES.
 */
export function normalizeTuneNotes(raw, maxDur = 3600) {
  const limit = Math.max(0.05, Number(maxDur) > 0 ? Number(maxDur) : 3600);
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (out.length >= MAX_TUNE_NOTES) break;
    const n = normalizeTuneNote(item);
    if (!n) continue;
    if (n.start >= limit - 0.005) continue;
    n.duration = round(Math.min(n.duration, limit - n.start), 3);
    if (n.duration < 0.02) continue;
    if (seen.has(n.id)) n.id = tuneId();
    seen.add(n.id);
    out.push(n);
  }
  out.sort((a, b) => a.start - b.start || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return out;
}

/** Normalize a clip's full Vocal Tune document. */
export function normalizeVocalTune(raw, maxDur = 3600) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = defaultVocalTune();
  return {
    enabled: Boolean(r.enabled),
    auto: r.auto === undefined ? true : Boolean(r.auto),
    key: KEY_SET.has(r.key) ? r.key : base.key,
    scale: SCALE_SET.has(r.scale) ? r.scale : base.scale,
    analyzed: Boolean(r.analyzed),
    notes: normalizeTuneNotes(r.notes, maxDur),
  };
}

/** Key/scale pitch classes for a normalized (or raw) tune document. */
export function tuneScalePcs(tune) {
  const t = normalizeVocalTune(tune);
  return scalePitchClasses(t.key, t.scale);
}

/** Snap every pitched note's target to the nearest note in the tune's key/scale. */
export function snapTuneTargets(tune) {
  const t = normalizeVocalTune(tune);
  const pcs = scalePitchClasses(t.key, t.scale);
  return {
    ...t,
    notes: t.notes.map((n) => (
      n.kind === 'note'
        ? { ...n, targetMidi: clamp(nearestScaleMidi(n.detectedMidi, pcs), TUNE_PITCH_MIN, TUNE_PITCH_MAX) }
        : n
    )),
  };
}

/** True when the clip has tuning that should be applied during playback. */
export function vocalTuneActive(tune) {
  const t = tune && typeof tune === 'object' ? tune : null;
  return Boolean(t && t.enabled && Array.isArray(t.notes) && t.notes.length > 0);
}

/** Step a note target by one allowed pitch step (scale step in auto, semitone in manual). */
export function stepTuneTarget(note, dir, auto, pcs) {
  if (!note || note.kind === 'slice') return note;
  const d = dir < 0 ? -1 : 1;
  if (!auto) {
    return { ...note, targetMidi: clamp(note.targetMidi + d, TUNE_PITCH_MIN, TUNE_PITCH_MAX) };
  }
  const allowed = Array.isArray(pcs) && pcs.length ? pcs : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let m = note.targetMidi + d;
  for (let i = 0; i < 24; i++) {
    const pc = ((m % 12) + 12) % 12;
    if (allowed.includes(pc)) break;
    m += d;
  }
  return { ...note, targetMidi: clamp(m, TUNE_PITCH_MIN, TUNE_PITCH_MAX) };
}

/** Reset one note's time/tone controls while keeping its pitch target where sensible. */
export function resetTuneNote(note, auto, pcs) {
  if (!note) return note;
  const base = {
    ...note,
    offset: 0,
    retuneTime: TUNE_DEFAULTS.retuneTime,
    retuneAmount: TUNE_DEFAULTS.retuneAmount,
    volume: TUNE_DEFAULTS.volume,
    vibrato: false,
    vibratoRate: TUNE_DEFAULTS.vibratoRate,
    vibratoDepth: TUNE_DEFAULTS.vibratoDepth,
  };
  if (note.kind === 'slice') return normalizeTuneNote({ ...base, formantCorr: 0 });
  const resnapped = auto
    ? clamp(nearestScaleMidi(note.detectedMidi, pcs || [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), TUNE_PITCH_MIN, TUNE_PITCH_MAX)
    : Math.round(note.detectedMidi);
  return normalizeTuneNote({ ...base, targetMidi: resnapped, formantCorr: TUNE_DEFAULTS.formantCorr });
}

/** Reset the per-note controls of every note in a tune document (keeps the analysis). */
export function resetAllTuneNotes(tune) {
  const t = normalizeVocalTune(tune);
  const pcs = scalePitchClasses(t.key, t.scale);
  return { ...t, notes: t.notes.map((n) => resetTuneNote(n, t.auto, pcs)) };
}
