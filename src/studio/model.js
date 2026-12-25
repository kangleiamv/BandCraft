/**
 * Studio data model helpers: normalization, serialization, waveform paths, filenames.
 * A studio project's persisted data lives under { version, bpm, tracks, clips }.
 */
import { normalizeEffects } from './effectsModel.js';
import {
  DEFAULT_INSTRUMENT_ID, getInstrument, instrumentExists, normalizeInstrumentControls,
} from './instrumentsCatalog.js';
import { defaultAutoPitch, normalizeAutoPitch } from './autopitchCatalog.js';
import { normalizeVocalTune } from './vocalTuneCatalog.js';

export const TRACK_H = 92;
export const MIN_CLIP = 0.2;
export const MAX_TRACKS = 16;
export const MAX_CLIPS = 160;
export const MAX_NOTES_PER_CLIP = 4096;
export const MAX_NOTE_DURATION = 32;
export const ZOOMS = [24, 36, 48, 64, 84, 110, 140];
export const TRACK_COLORS = [
  '#f97316', '#8b5cf6', '#0ea5e9', '#22c55e', '#ec4899', '#eab308',
  '#14b8a6', '#ef4444', '#6366f1', '#f43f5e', '#84cc16', '#06b6d4',
];

export function uid(prefix = 'id') {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`;
  } catch { /* insecure context */ }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isHexColor(v) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

export function clampNum(v, min, max, fallback = min) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function round3(v) {
  return Math.round((Number(v) || 0) * 1000) / 1000;
}

export function snapTime(v, step) {
  if (!step || step <= 0) return Math.max(0, v);
  return Math.max(0, Math.round(v / step) * step);
}

export function trackColorAt(index) {
  return TRACK_COLORS[index % TRACK_COLORS.length];
}

export function nextTrackName(tracks, base = 'Track') {
  const names = new Set(tracks.map((t) => (t.name || '').toLowerCase()));
  for (let i = tracks.length + 1; i < tracks.length + 50; i++) {
    const n = `${base} ${i}`;
    if (!names.has(n.toLowerCase())) return n;
  }
  return `${base} ${tracks.length + 1}`;
}

export function emptyDoc(bpm = 92) {
  return { version: 1, bpm, tracks: [], clips: [] };
}

function cleanPeaks(peaks) {
  if (!Array.isArray(peaks)) return [];
  return peaks.slice(0, 480).map((v) => clampNum(v, 0, 1, 0));
}

/** Normalize a track's virtual-instrument state (id + 4 macro controls). */
export function normalizeInstrumentState(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const id = typeof r.id === 'string' && instrumentExists(r.id) ? r.id : DEFAULT_INSTRUMENT_ID;
  const ins = getInstrument(id);
  return { id, controls: normalizeInstrumentControls(r.controls, ins.controls) };
}

/** Normalize MIDI notes (relative to clip start, seconds) to canonical shape. */
export function normalizeMidiNotes(raw, maxDur = 1800) {
  const out = [];
  const seen = new Set();
  const limit = Math.max(MIN_CLIP, Number(maxDur) || 1800);
  for (const n of Array.isArray(raw) ? raw : []) {
    if (!n || typeof n !== 'object' || out.length >= MAX_NOTES_PER_CLIP) continue;
    const midi = Math.round(clampNum(n.midi, 0, 127, 60));
    const velocity = Math.round(clampNum(n.velocity, 1, 127, 96));
    const start = round3(clampNum(n.start, 0, limit, 0));
    let duration = round3(clampNum(n.duration, 0.02, MAX_NOTE_DURATION, 0.25));
    if (start >= limit - 0.005) continue;
    duration = round3(Math.min(duration, limit - start));
    if (duration < 0.02) continue;
    let id = typeof n.id === 'string' && n.id ? n.id : uid('note');
    if (seen.has(id)) id = uid('note');
    seen.add(id);
    out.push({ id, midi, start, duration, velocity });
  }
  out.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return out;
}

export function isMidiTrack(track) {
  return Boolean(track && track.type === 'instrument');
}

export function isMidiClip(clip) {
  return Boolean(clip && clip.kind === 'midi');
}

export function midiClipEndNotes(clip) {
  let end = 0;
  for (const n of clip?.notes || []) {
    const e = (Number(n.start) || 0) + (Number(n.duration) || 0);
    if (e > end) end = e;
  }
  return end;
}

/** Coerce persisted/unknown project data into the canonical studio shape. */
export function normalizeDoc(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const bpm = Math.round(clampNum(src.bpm, 40, 240, 92));
  const tracks = [];
  const trackIds = new Set();
  const trackKinds = new Map();
  for (const t of Array.isArray(src.tracks) ? src.tracks : []) {
    if (!t || typeof t !== 'object' || tracks.length >= MAX_TRACKS) continue;
    let id = typeof t.id === 'string' && t.id ? t.id : uid('trk');
    if (trackIds.has(id)) id = uid('trk');
    trackIds.add(id);
    const type = t.type === 'instrument' ? 'instrument' : 'audio';
    trackKinds.set(id, type);
    const name = String(t.name || '').trim().slice(0, 40) || `Track ${tracks.length + 1}`;
    const base = {
      id,
      name,
      type,
      color: isHexColor(t.color) ? t.color : trackColorAt(tracks.length),
      volume: Math.round(clampNum(t.volume, 0, 1.5, 0.85) * 100) / 100,
      muted: Boolean(t.muted),
      solo: Boolean(t.solo),
      effects: normalizeEffects(t.effects),
    };
    if (type === 'instrument') {
      base.instrument = normalizeInstrumentState(t.instrument);
      base.autopitch = null;
    } else {
      base.autopitch = normalizeAutoPitch(t.autopitch);
      delete base.instrument;
    }
    tracks.push(base);
  }
  const clips = [];
  const clipIds = new Set();
  for (const c of Array.isArray(src.clips) ? src.clips : []) {
    if (!c || typeof c !== 'object' || clips.length >= MAX_CLIPS) continue;
    if (!trackIds.has(c.trackId)) continue;
    const trackType = trackKinds.get(c.trackId);
    if (trackType === 'instrument') {
      // Instrument tracks hold MIDI clips only.
      const looksMidi = c.kind === 'midi' || (Array.isArray(c.notes) && !c.audioUrl);
      if (!looksMidi) continue;
      let id = typeof c.id === 'string' && c.id ? c.id : uid('clip');
      if (clipIds.has(id)) id = uid('clip');
      clipIds.add(id);
      const start = round3(Math.max(0, clampNum(c.start, 0, 3600, 0)));
      const rawNotes = Array.isArray(c.notes) ? c.notes : [];
      const declared = Number(c.duration);
      let duration = Number.isFinite(declared) && declared >= MIN_CLIP
        ? Math.min(1800, round3(declared))
        : Math.max(MIN_CLIP, round3(midiClipEndNotes({ notes: rawNotes })) || 1);
      const notesEnd = midiClipEndNotes({ notes: rawNotes });
      if (notesEnd > duration) duration = Math.min(1800, Math.max(MIN_CLIP, round3(notesEnd)));
      const notes = normalizeMidiNotes(rawNotes, duration);
      clips.push({
        id, trackId: c.trackId, name: String(c.name || 'MIDI Clip').trim().slice(0, 60) || 'MIDI Clip',
        kind: 'midi', start, duration, notes,
      });
      continue;
    }
    // Audio track clips: always require a real uploaded audio file.
    if (c.kind === 'midi') continue;
    if (typeof c.audioUrl !== 'string' || !c.audioUrl.startsWith('/uploads/audio/')) continue;
    let id = typeof c.id === 'string' && c.id ? c.id : uid('clip');
    if (clipIds.has(id)) id = uid('clip');
    clipIds.add(id);
    const offset = Math.max(0, clampNum(c.offset, 0, 3600, 0));
    const duration = clampNum(c.duration, MIN_CLIP, 1800, 1);
    const declaredSource = Number(c.sourceDuration);
    const sourceDuration = Number.isFinite(declaredSource) && declaredSource > 0
      ? Math.max(offset + duration, declaredSource)
      : offset + duration;
    const finalSource = round3(sourceDuration);
    clips.push({
      id,
      trackId: c.trackId,
      name: String(c.name || 'Audio clip').trim().slice(0, 60) || 'Audio clip',
      audioUrl: c.audioUrl,
      start: round3(Math.max(0, clampNum(c.start, 0, 3600, 0))),
      offset: round3(offset),
      duration: round3(duration),
      sourceDuration: finalSource,
      peaks: cleanPeaks(c.peaks),
      kind: ['beat', 'vocal', 'file', 'remix'].includes(c.kind) ? c.kind : 'file',
      vocalTune: normalizeVocalTune(c.vocalTune, finalSource),
    });
  }
  return { version: 1, bpm, tracks, clips };
}

export function serializeTrack(t) {
  const isInst = t.type === 'instrument';
  const out = {
    id: t.id, name: t.name, type: isInst ? 'instrument' : 'audio', color: t.color,
    volume: t.volume, muted: t.muted, solo: t.solo, effects: normalizeEffects(t.effects),
  };
  if (isInst) out.instrument = normalizeInstrumentState(t.instrument);
  else out.autopitch = normalizeAutoPitch(t.autopitch);
  return out;
}

export function serializeClip(c) {
  if (c.kind === 'midi') {
    const notes = normalizeMidiNotes(c.notes, c.duration);
    return {
      id: c.id, trackId: c.trackId, name: c.name, kind: 'midi',
      start: c.start, duration: c.duration, notes,
    };
  }
  return {
    id: c.id, trackId: c.trackId, name: c.name, audioUrl: c.audioUrl, start: c.start, offset: c.offset,
    duration: c.duration, sourceDuration: c.sourceDuration, peaks: c.peaks, kind: c.kind,
    vocalTune: normalizeVocalTune(c.vocalTune, c.sourceDuration),
  };
}

/** Persisted project data (without the title, which the API stores separately). */
export function docData(doc) {
  return {
    version: 1,
    bpm: doc.bpm,
    tracks: (doc.tracks || []).map(serializeTrack),
    clips: (doc.clips || []).map(serializeClip),
  };
}

export function serializeSave(doc) {
  return JSON.stringify({ title: String(doc.title || '').trim() || 'Untitled project', data: docData(doc) });
}

export function savePayload(doc) {
  return { title: String(doc.title || '').trim() || 'Untitled project', data: docData(doc) };
}

export function docContentEnd(doc) {
  let end = 0;
  for (const c of doc?.clips || []) end = Math.max(end, (Number(c.start) || 0) + (Number(c.duration) || 0));
  return end;
}

export function timelineDurationFor(contentEnd) {
  return Math.max(24, Math.ceil((contentEnd + 4) / 4) * 4);
}

export function isAudibleTrack(track, anySolo) {
  if (!track || track.muted) return false;
  return anySolo ? Boolean(track.solo) : true;
}

/* ------------------------------------------------------------------ */
/* Waveform path generation                                            */
/* ------------------------------------------------------------------ */

const pathCache = new WeakMap();

function buildWavePath(peaks, bars, w, h) {
  if (!Array.isArray(peaks) || peaks.length === 0) return '';
  let max = 0;
  for (let i = 0; i < peaks.length; i++) if (peaks[i] > max) max = peaks[i];
  if (max <= 0.0001) max = 1;
  const n = Math.max(8, Math.floor(bars));
  const bw = w / n;
  const barW = Math.max(0.9, bw * 0.62);
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * peaks.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * peaks.length) / n));
    let m = 0;
    for (let j = a; j < b && j < peaks.length; j++) if (peaks[j] > m) m = peaks[j];
    const amp = Math.max(0.05, Math.min(1, m / max));
    const bh = Math.max(1.4, amp * (h - 2.4));
    const y = (h - bh) / 2;
    const x = i * bw + (bw - barW) / 2;
    d += `M${x.toFixed(2)} ${y.toFixed(2)}h${barW.toFixed(2)}v${bh.toFixed(2)}h${(-barW).toFixed(2)}z`;
  }
  return d;
}

/** Cached SVG path of vertical waveform bars in a 240x40 viewBox (stretch with preserveAspectRatio=none). */
export function waveformPath(peaks, bars = 120) {
  const b = Math.max(8, Math.floor(bars));
  if (peaks && typeof peaks === 'object') {
    const hit = pathCache.get(peaks);
    if (hit && hit.bars === b) return hit.d;
    const d = buildWavePath(peaks, b, 240, 40);
    pathCache.set(peaks, { bars: b, d });
    return d;
  }
  return buildWavePath(peaks, b, 240, 40);
}

/* ------------------------------------------------------------------ */
/* Audio upload helpers                                                */
/* ------------------------------------------------------------------ */

export const AUDIO_UPLOAD_MIME = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
  'audio/flac': 'flac', 'audio/x-flac': 'flac',
};
export const AUDIO_NAME_EXT = {
  wav: 'audio/wav', wave: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg',
  webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
};

export function normalizeAudioMime(type = '') {
  return String(type || '').split(';')[0].trim().toLowerCase();
}

export function safeFileName(name = 'audio', fallback = 'audio') {
  const base = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w\s.-]+/g, '').trim().replace(/\s+/g, ' ').slice(0, 48);
  return base || fallback;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try { a.remove(); } catch { /* noop */ }
    URL.revokeObjectURL(url);
  }, 4000);
}

export function clipEnd(c) {
  return (Number(c.start) || 0) + (Number(c.duration) || 0);
}

export function formatClockPrecise(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}
