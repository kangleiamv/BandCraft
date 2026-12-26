/**
 * Studio data model helpers: normalization, serialization, waveform paths, filenames.
 * A studio project's persisted data lives under
 * { version, bpm, timeSignature, tempoMap, tracks, clips, groups, buses, masterEffects, settings }.
 */
import { normalizeEffects } from './effectsModel.js';
import { normalizeTimeSignature, normalizeTempoMap, DEFAULT_TIME_SIGNATURE } from './tempo.js';
import { normalizeAutomation } from './automation.js';
import {
  DEFAULT_INSTRUMENT_ID, getInstrument, instrumentExists, normalizeInstrumentControls,
} from './instrumentsCatalog.js';
import { defaultAutoPitch, normalizeAutoPitch } from './autopitchCatalog.js';
import { normalizeVocalTune } from './vocalTuneCatalog.js';
import { normalizeFlayrTune } from './flayrTuneCatalog.js';
import {
  BUILTIN_SOUNDFONT_META, registerDocSoundfonts,
} from './soundfontRegistry.js';

export const TRACK_H = 92;
export const MIN_CLIP = 0.2;
export const MAX_TRACKS = 128;
export const MAX_CLIPS = 1200;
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

export const DEFAULT_SETTINGS = {
  metronome: false, metronomeLevel: 0.7, countIn: false, countInBars: 1, loop: false,
  punchIn: false, punchInTime: 0, punchOut: false, punchOutTime: 0,
  monitoring: false, inputDevice: '', outputDevice: '',
  exportFormat: 'wav', bitDepth: 24, float: null, sampleRate: 44100, stems: false,
  language: 'en',
};
export const EXPORT_FORMATS = ['wav', 'aiff', 'flac'];
export const FLAC_DEPTHS = ['16', '24'];
export const EXPORT_SAMPLE_RATES = [44100, 48000, 96000, 192000];
export const EXPORT_DEPTHS = ['16', '24', '32', '32f', '64f'];

export function normalizeSettings(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const num = (v, min, max, fb) => Math.round(clampNum(v, min, max, fb) * 1000) / 1000;
  const depth = String(r.bitDepth ?? '') === '32' && r.float === '32f' ? '32f'
    : (String(r.bitDepth) === '64' || r.float === '64f' || String(r.bitDepth) === '64f') ? '64f'
      : ['16', '24', '32', '32f'].includes(String(r.bitDepth ?? r.depth ?? '')) ? String(r.bitDepth ?? r.depth)
        : (r.float === '32f' ? '32f' : '24');
  const bitDepth = depth === '64f' ? 64 : depth === '32f' ? 32 : Number(depth);
  const rate = Number(r.sampleRate);
  return {
    metronome: Boolean(r.metronome),
    metronomeLevel: num(r.metronomeLevel, 0, 1, 0.7),
    countIn: Boolean(r.countIn),
    countInBars: Math.round(clampNum(r.countInBars, 1, 4, 1)),
    loop: Boolean(r.loop),
    punchIn: Boolean(r.punchIn),
    punchInTime: num(r.punchInTime, 0, 3600, 0),
    punchOut: Boolean(r.punchOut),
    punchOutTime: num(r.punchOutTime, 0, 3600, 0),
    monitoring: Boolean(r.monitoring),
    inputDevice: typeof r.inputDevice === 'string' ? r.inputDevice.slice(0, 120) : '',
    outputDevice: typeof r.outputDevice === 'string' ? r.outputDevice.slice(0, 120) : '',
    exportFormat: ['wav', 'aiff', 'flac'].includes(r.exportFormat) ? r.exportFormat : 'wav',
    bitDepth: r.exportFormat === 'flac' ? (depth === '16' ? 16 : 24) : bitDepth,
    float: r.exportFormat === 'flac' ? null : depth === '32f' ? '32f' : depth === '64f' ? '64f' : null,
    sampleRate: EXPORT_SAMPLE_RATES.includes(rate) ? rate : 44100,
    stems: Boolean(r.stems),
    language: typeof r.language === 'string' && /^[a-z]{2}$/.test(r.language) ? r.language : 'en',
  };
}

export function normalizeBuses(raw, trackIds) {
  const out = [];
  const seen = new Set();
  for (const b of Array.isArray(raw) ? raw : []) {
    if (!b || typeof b !== 'object' || out.length >= 24) continue;
    let id = typeof b.id === 'string' && b.id ? b.id.slice(0, 80) : uid('bus');
    if (seen.has(id)) id = uid('bus');
    seen.add(id);
    out.push({
      id,
      name: String(b.name || '').trim().slice(0, 40) || `Bus ${out.length + 1}`,
      color: isHexColor(b.color) ? b.color : trackColorAt(out.length),
      volume: Math.round(clampNum(b.volume, 0, 1.5, 0.85) * 100) / 100,
      pan: Math.round(clampNum(b.pan, -1, 1, 0) * 100) / 100,
      muted: Boolean(b.muted),
      solo: Boolean(b.solo),
      effects: normalizeEffects(b.effects),
    });
  }
  void trackIds;
  return out;
}

export function normalizeGroups(raw) {
  const out = [];
  const seen = new Set();
  for (const g of Array.isArray(raw) ? raw : []) {
    if (!g || typeof g !== 'object' || out.length >= 32) continue;
    let id = typeof g.id === 'string' && g.id ? g.id.slice(0, 80) : uid('grp');
    if (seen.has(id)) id = uid('grp');
    seen.add(id);
    out.push({
      id,
      name: String(g.name || '').trim().slice(0, 40) || `Group ${out.length + 1}`,
      color: isHexColor(g.color) ? g.color : trackColorAt(out.length + 4),
      muted: Boolean(g.muted),
    });
  }
  return out;
}

function normalizeSends(raw, busIds) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(raw) ? raw : []) {
    if (!s || typeof s !== 'object' || !busIds.has(s.busId) || seen.has(s.busId)) continue;
    seen.add(s.busId);
    out.push({ busId: s.busId, level: Math.round(clampNum(s.level, 0, 1, 0) * 100) / 100 });
  }
  return out.slice(0, 16);
}

function audioClipExtras(c) {
  const dur = clampNum(c.duration, MIN_CLIP, 1800, 1);
  let fadeIn = clampNum(c.fadeIn, 0, 1800, 0);
  let fadeOut = clampNum(c.fadeOut, 0, 1800, 0);
  // Fades live inside the clip window: together they can cover at most its full length.
  if (fadeIn + fadeOut > dur) {
    const k = dur / (fadeIn + fadeOut);
    fadeIn *= k; fadeOut *= k;
  }
  return {
    gain: Math.round(clampNum(c.gain, 0, 4, 1) * 100) / 100,
    timeStretch: Math.round(clampNum(c.timeStretch, 0.25, 4, 1) * 100) / 100,
    pitchShift: Math.round(clampNum(c.pitchShift, -24, 24, 0) * 100) / 100,
    followTempo: Boolean(c.followTempo),
    origBpm: Math.round(clampNum(c.origBpm, 0, 240, 0)),
    fadeIn: Math.round(fadeIn * 1000) / 1000,
    fadeOut: Math.round(fadeOut * 1000) / 1000,
  };
}

/** Normalize the project's attached SoundFont list (built-in bank is always present first). */
export function normalizeSoundfonts(raw) {
  const out = [{
    id: BUILTIN_SOUNDFONT_META.id, name: BUILTIN_SOUNDFONT_META.name, url: '', builtin: true,
    presets: BUILTIN_SOUNDFONT_META.presets.map((p) => ({ ...p })),
  }];
  const seen = new Set([BUILTIN_SOUNDFONT_META.id]);
  for (const sf of Array.isArray(raw) ? raw : []) {
    if (!sf || typeof sf !== 'object' || out.length >= 24) continue;
    const id = typeof sf.id === 'string' ? sf.id.trim().slice(0, 80) : '';
    if (!id || seen.has(id)) continue;
    if (sf.builtin) continue;
    const url = typeof sf.url === 'string' && sf.url.startsWith('/uploads/') ? sf.url.slice(0, 300) : '';
    if (!url) continue;
    seen.add(id);
    const presets = (Array.isArray(sf.presets) ? sf.presets : []).slice(0, 128).map((p, i) => ({
      index: i,
      name: String(p?.name || `Preset ${i + 1}`).trim().slice(0, 60) || `Preset ${i + 1}`,
      bank: Math.round(clampNum(p?.bank, 0, 16383, 0)),
      program: Math.round(clampNum(p?.program, 0, 127, 0)),
      zoneCount: Math.max(0, Math.round(clampNum(p?.zoneCount, 0, 999, 0))),
    }));
    if (!presets.length) continue;
    out.push({ id, name: (String(sf.name || `${id}.sf2`).trim().slice(0, 80)) || `${id}.sf2`, url, builtin: false, presets });
  }
  return out;
}

export function emptyDoc(bpm = 92) {
  return {
    version: 1, bpm, timeSignature: { ...DEFAULT_TIME_SIGNATURE }, tempoMap: [],
    tracks: [], clips: [], groups: [], buses: [], masterEffects: [], settings: normalizeSettings(null),
    soundfonts: normalizeSoundfonts([]),
  };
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
  const timeSignature = normalizeTimeSignature(src.timeSignature);
  const tempoMap = normalizeTempoMap(src.tempoMap, bpm);
  const groups = normalizeGroups(src.groups);
  const groupIds = new Set(groups.map((g) => g.id));
  const buses = normalizeBuses(src.buses);
  const busIds = new Set(buses.map((b) => b.id));
  const masterEffects = normalizeEffects(src.masterEffects);
  const settings = normalizeSettings(src.settings);
  const soundfonts = normalizeSoundfonts(src.soundfonts);
  registerDocSoundfonts({ soundfonts });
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
      pan: Math.round(clampNum(t.pan, -1, 1, 0) * 100) / 100,
      muted: Boolean(t.muted),
      solo: Boolean(t.solo),
      groupId: typeof t.groupId === 'string' && groupIds.has(t.groupId) ? t.groupId : null,
      output: typeof t.output === 'string' && busIds.has(t.output) ? t.output : 'master',
      sends: normalizeSends(t.sends, busIds),
      automation: normalizeAutomation(t.automation),
      effects: normalizeEffects(t.effects),
    };
    if (type === 'instrument') {
      base.instrument = normalizeInstrumentState(t.instrument);
      base.autopitch = null;
    } else {
      base.autopitch = normalizeAutoPitch(t.autopitch);
      base.flayrTune = normalizeFlayrTune(t.flayrTune);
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
      kind: ['beat', 'vocal', 'file', 'remix', 'loop'].includes(c.kind) ? c.kind : 'file',
      vocalTune: normalizeVocalTune(c.vocalTune, finalSource),
      ...audioClipExtras(c),
    });
  }
  return { version: 1, bpm, timeSignature, tempoMap, tracks, clips, groups, buses, masterEffects, settings, soundfonts };
}

export function serializeTrack(t) {
  const isInst = t.type === 'instrument';
  const out = {
    id: t.id, name: t.name, type: isInst ? 'instrument' : 'audio', color: t.color,
    volume: t.volume, pan: Math.round(clampNum(t.pan, -1, 1, 0) * 100) / 100,
    muted: t.muted, solo: t.solo, groupId: t.groupId || null, output: t.output || 'master',
    sends: normalizeSends(t.sends, new Set((t.sends || []).map((s) => s.busId))),
    automation: normalizeAutomation(t.automation),
    effects: normalizeEffects(t.effects),
  };
  if (isInst) out.instrument = normalizeInstrumentState(t.instrument);
  else {
    out.autopitch = normalizeAutoPitch(t.autopitch);
    out.flayrTune = normalizeFlayrTune(t.flayrTune);
  }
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
    ...audioClipExtras(c),
  };
}

/** Persisted project data (without the title, which the API stores separately). */
export function docData(doc) {
  return {
    version: 1,
    bpm: doc.bpm,
    timeSignature: normalizeTimeSignature(doc.timeSignature),
    tempoMap: normalizeTempoMap(doc.tempoMap, doc.bpm),
    tracks: (doc.tracks || []).map(serializeTrack),
    clips: (doc.clips || []).map(serializeClip),
    groups: normalizeGroups(doc.groups),
    buses: normalizeBuses(doc.buses),
    masterEffects: normalizeEffects(doc.masterEffects),
    settings: normalizeSettings(doc.settings),
    soundfonts: normalizeSoundfonts(doc.soundfonts),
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

/**
 * Continuous mirrored waveform envelope from real peak buckets in a 240x40 viewBox
 * (stretch with preserveAspectRatio=none). Every stored peak is used — no bar cap —
 * so long/zoomed clips stay a smooth audio graph instead of giant blocks.
 */
function buildWavePath(peaks, maxPoints, w = 240, h = 40) {
  if (!Array.isArray(peaks) || peaks.length === 0) return '';
  let max = 0;
  for (let i = 0; i < peaks.length; i++) if (peaks[i] > max) max = peaks[i];
  if (max <= 0.0001) max = 1;
  const srcLen = peaks.length;
  const cap = Math.floor(maxPoints || 0);
  const n = Math.max(2, Math.min(srcLen, cap >= 8 ? cap : srcLen));
  const mid = h / 2;
  const half = (h - 2.4) / 2;
  const minHalf = 0.35;
  let top = '';
  let bottom = '';
  for (let i = 0; i < n; i++) {
    let v;
    if (n === srcLen) v = peaks[i];
    else {
      // Downsample by taking the real max of the covered buckets so peaks stay visible.
      const a = Math.floor((i * srcLen) / n);
      const b = Math.max(a + 1, Math.floor(((i + 1) * srcLen) / n));
      v = 0;
      for (let j = a; j < b && j < srcLen; j++) if (peaks[j] > v) v = peaks[j];
    }
    const t = n === 1 ? 0.5 : i / (n - 1);
    const x = t * w;
    const amp = Math.min(1, Math.max(0, v / max));
    const bh = Math.max(minHalf, amp * half);
    const xt = x.toFixed(2);
    if (i === 0) {
      top = `M${xt} ${(mid - bh).toFixed(2)}`;
      bottom = `L${xt} ${(mid + bh).toFixed(2)}`;
    } else {
      top += `L${xt} ${(mid - bh).toFixed(2)}`;
      bottom = `L${xt} ${(mid + bh).toFixed(2)}` + bottom;
    }
  }
  // bottom was built right-to-left by prepending, so it starts at the last peak.
  return `${top}${bottom}Z`;
}

/** Cached SVG path of a continuous mirrored waveform in a 240x40 viewBox. */
export function waveformPath(peaks, maxPoints = 0) {
  const cap = Math.max(0, Math.floor(Number(maxPoints) || 0));
  if (peaks && typeof peaks === 'object') {
    const hit = pathCache.get(peaks);
    if (hit && hit.cap === cap) return hit.d;
    const d = buildWavePath(peaks, cap, 240, 40);
    pathCache.set(peaks, { cap, d });
    return d;
  }
  return buildWavePath(peaks, cap, 240, 40);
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
