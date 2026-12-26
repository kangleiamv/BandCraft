/**
 * Studio project state: loading, history (undo/redo), autosave, audio import/record/beat
 * uploads, mixdown and publishing. UI lives in pages/StudioPage.jsx.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, uploadAudioBlob, uploadBinary } from '../api.js';
import { useToast } from '../context/ToastContext.jsx';
import {
  bufferToWavBlob, cacheBuffer, clipStretchRate, computePeaks, decodeBlob, loadAudioBuffer, peekBuffer, renderMix, resumeAudio,
} from './audio.js';
import { detectOnsets, encodeWavPCM, normalizeGain, resampleChannels, sliceChannels } from './audioTools.js';
import {
  MAX_AUTOMATION_LANES, clampAutomationValue, removeAutomationPoint as removeAutoPoint, updateAutomationPointShape,
  upsertAutomationPoint,
} from './automation.js';
import { getKit, gridStepDur, patternTotalSteps } from './beatmaker.js';
import { PRESETS } from './effectsCatalog.js';
import {
  MAX_EFFECTS_PER_TRACK, makeEffect, normalizeEffectEntry, normalizeParamValue, paramDef, presetToEffects,
} from './effectsModel.js';
import { storeLanguage } from './i18n.js';
import {
  DEFAULT_CONTROLS, DEFAULT_INSTRUMENT_ID, getInstrument, instrumentExists, normalizeInstrumentControls,
} from './instrumentsCatalog.js';
import {
  defaultAutoPitch, detectKeyFromBuffers, getScale, normalizeAutoPitch,
} from './autopitchCatalog.js';
import {
  FLAYR_INPUT_MAX_SAMPLES, decodeFlayrInput, defaultFlayrTune, encodeFlayrInput,
  normalizeFlayrTune,
} from './flayrTuneCatalog.js';
import { getLoop, renderLoopWav } from './loops.js';
import { encodeMidi, parseMidi } from './midiFile.js';
import {
  AUDIO_NAME_EXT, AUDIO_UPLOAD_MIME, MAX_CLIPS, MAX_TRACKS, MIN_CLIP, ZOOMS, docContentEnd, docData, downloadBlob, normalizeAudioMime,
  normalizeDoc, normalizeMidiNotes, normalizeSettings, normalizeSoundfonts, round3, safeFileName, savePayload, serializeSave, snapTime, trackColorAt, uid,
} from './model.js';
import {
  buildProjectBundle, buildStemsZip, encodeMixBuffer, exportLabel, fetchProjectAudio, parseProjectBundle, remapProjectAudio, resolveExportOptions,
} from './projectFile.js';
import { parseSoundfontInstrumentId, unregisterSoundfont } from './soundfontRegistry.js';
import { initBuiltinSoundfont, registerSoundfontFile } from './soundfont.js';
import {
  MAX_BPM, MAX_TEMPO_POINTS, MIN_BPM, bpmAtTime, normalizeTempoMap, normalizeTimeSignature,
} from './tempo.js';
import { useTransport } from './transport.js';
import { analyzeTuneAudio } from './vocalTuneAnalysis.js';
import { normalizeTuneNotes, normalizeVocalTune } from './vocalTuneCatalog.js';

// Built-in SoundFont bank (6 procedurally sampled presets) is always available.
try { initBuiltinSoundfont(); } catch { /* noop */ }

const HISTORY_LIMIT = 1000;

function snapshot(d) {
  return {
    title: d.title, bpm: d.bpm, timeSignature: d.timeSignature, tempoMap: d.tempoMap,
    tracks: d.tracks, clips: d.clips, groups: d.groups, buses: d.buses,
    masterEffects: d.masterEffects, settings: d.settings, soundfonts: d.soundfonts,
  };
}

/* Effect chain scopes: 'master' | 'bus:<busId>' | <trackId> */
function parseScope(scope) {
  if (scope === 'master') return { kind: 'master', id: null };
  if (typeof scope === 'string' && scope.startsWith('bus:')) return { kind: 'bus', id: scope.slice(4) };
  return { kind: 'track', id: scope };
}

function scopeEffects(cur, scope) {
  if (!cur) return null;
  const { kind, id } = parseScope(scope);
  if (kind === 'master') return cur.masterEffects || [];
  if (kind === 'bus') {
    const bus = (cur.buses || []).find((b) => b.id === id);
    return bus ? (bus.effects || []) : null;
  }
  const track = (cur.tracks || []).find((t) => t.id === id);
  return track ? (track.effects || []) : null;
}

function withScopeEffects(cur, scope, effects) {
  const { kind, id } = parseScope(scope);
  if (kind === 'master') return { ...cur, masterEffects: effects };
  if (kind === 'bus') return { ...cur, buses: (cur.buses || []).map((b) => (b.id === id ? { ...b, effects } : b)) };
  return { ...cur, tracks: (cur.tracks || []).map((t) => (t.id === id ? { ...t, effects } : t)) };
}

function findScopeEffect(cur, scope, effectId) {
  return (scopeEffects(cur, scope) || []).find((e) => e.id === effectId) || null;
}

/** Rescale follow-tempo clip lengths when the tempo map changes so their audio still fits. */
function rescaleFollowClips(prevDoc, nextDoc) {
  if (!nextDoc || !prevDoc) return nextDoc;
  if (!(nextDoc.clips || []).some((c) => c.followTempo && Number(c.origBpm) > 0)) return nextDoc;
  let changed = false;
  const clips = nextDoc.clips.map((c) => {
    if (c.kind === 'midi' || !c.followTempo || !(Number(c.origBpm) > 0)) return c;
    const oldBpm = bpmAtTime(prevDoc, c.start);
    const newBpm = bpmAtTime(nextDoc, c.start);
    if (!(oldBpm > 0) || !(newBpm > 0) || Math.abs(oldBpm - newBpm) < 1e-6) return c;
    const duration = round3(Math.min(1800, Math.max(MIN_CLIP, c.duration * (oldBpm / newBpm))));
    if (duration === c.duration) return c;
    changed = true;
    return { ...c, duration };
  });
  return changed ? { ...nextDoc, clips } : nextDoc;
}

function pickUploadMime(file) {
  const type = normalizeAudioMime(file?.type);
  if (AUDIO_UPLOAD_MIME[type]) return { supported: true, type, ext: AUDIO_UPLOAD_MIME[type] };
  const nameExt = String(file?.name || '').split('.').pop().toLowerCase();
  if (AUDIO_NAME_EXT[nameExt]) {
    const ext = nameExt === 'oga' ? 'ogg' : nameExt === 'wave' ? 'wav' : nameExt === 'mp4' ? 'm4a' : nameExt;
    return { supported: true, type: AUDIO_NAME_EXT[nameExt], ext };
  }
  return { supported: false };
}

function makeTrack(doc, name) {
  return {
    id: uid('trk'), name: String(name).slice(0, 40), type: 'audio', color: trackColorAt(doc.tracks.length),
    volume: 0.85, pan: 0, muted: false, solo: false, groupId: null, output: 'master', sends: [], automation: [],
    effects: [], autopitch: defaultAutoPitch(), flayrTune: defaultFlayrTune(),
  };
}

function makeInstrumentTrack(doc, instrumentId) {
  const ins = getInstrument(instrumentId || DEFAULT_INSTRUMENT_ID);
  const same = doc.tracks.filter((t) => t.type === 'instrument' && t.instrument?.id === ins.id).length;
  const name = (same ? `${ins.name} ${same + 1}` : ins.name).slice(0, 40);
  return {
    id: uid('trk'), name, type: 'instrument', color: trackColorAt(doc.tracks.length),
    volume: 0.85, pan: 0, muted: false, solo: false, groupId: null, output: 'master', sends: [], automation: [],
    effects: [],
    instrument: { id: ins.id, controls: normalizeInstrumentControls(ins.controls, DEFAULT_CONTROLS) },
  };
}

const notesJson = (notes) => JSON.stringify((notes || []).map((n) => [n.id, n.midi, n.start, n.duration, n.velocity]));

function pickClipFields(src) {
  return {
    id: src.id, trackId: src.trackId, name: src.name, audioUrl: src.audioUrl, start: src.start,
    offset: src.offset, duration: src.duration, sourceDuration: src.sourceDuration, peaks: src.peaks, kind: src.kind,
    vocalTune: src.vocalTune,
    gain: src.gain ?? 1, timeStretch: src.timeStretch ?? 1, pitchShift: src.pitchShift ?? 0,
    followTempo: Boolean(src.followTempo), origBpm: src.origBpm ?? 0,
  };
}

export function useStudioDoc({ projectId, autoBeat = false }) {
  const { toast } = useToast();
  const [doc, setDoc] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [projectInfo, setProjectInfo] = useState({ publishedTrack: null, forkedFrom: null, forkedFromTrack: null });

  const [selectedClipId, setSelectedClipId] = useState(null);
  const [selectedTrackId, setSelectedTrackId] = useState(null);
  const [saveState, setSaveState] = useState('saved');
  const [lastSavedAt, setLastSavedAt] = useState(0);
  const [importing, setImporting] = useState(false);
  const [mixing, setMixing] = useState(false);
  const [beatOpen, setBeatOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [recordStartAt, setRecordStartAt] = useState(0);
  const [zoomIndex, setZoomIndex] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 700 ? 2 : 3));
  const [bpmDraft, setBpmDraft] = useState('92');
  const [midiRecording, setMidiRecording] = useState(false);
  const [midiRecordStartAt, setMidiRecordStartAt] = useState(0);
  const [, setHistVersion] = useState(0);

  const docRef = useRef(null);
  docRef.current = doc;
  const selectedTrackIdRef = useRef(null);
  selectedTrackIdRef.current = selectedTrackId;
  const loadedRef = useRef(false);
  const lastSavedRef = useRef('');
  const saveTimerRef = useRef(0);
  const savingRef = useRef(false);
  const saveAgainRef = useRef(false);
  const saveNowRef = useRef(null);
  const historyRef = useRef({ past: [], future: [] });
  const importingRef = useRef(false);
  const mixingRef = useRef(false);
  const autoBeatRef = useRef(autoBeat);
  autoBeatRef.current = autoBeat;
  const lastVolPushRef = useRef({ id: '', t: 0 });
  const lastFxPushRef = useRef({ key: '', t: 0 });
  const lastInstPushRef = useRef({ key: '', t: 0 });
  const lastApPushRef = useRef({ key: '', t: 0 });
  const lastNotesPushRef = useRef({ key: '', t: 0 });
  const lastVtPushRef = useRef({ key: '', t: 0 });
  const lastPanPushRef = useRef({ id: '', t: 0 });
  const lastSendPushRef = useRef({ key: '', t: 0 });
  const lastBusPushRef = useRef({ key: '', t: 0 });
  const lastSettingsPushRef = useRef({ key: '', t: 0 });
  const lastClipAudioPushRef = useRef({ key: '', t: 0 });
  const lastAutoShapePushRef = useRef({ key: '', t: 0 });
  const lastFlayrPushRef = useRef({ key: '', t: 0 });
  const midiRecRef = useRef(null);
  const midiRecordingRef = useRef(false);
  const apMaskRef = useRef('');
  const flayrMaskRef = useRef('');
  const flayrMetersRef = useRef(new Map());
  const flayrMeterSubsRef = useRef(new Map());
  const flayrInputCacheRef = useRef(new Map());
  const flayrDirtyTracksRef = useRef(new Set());
  const flayrInputTimerRef = useRef(0);
  const finishMidiRecordRef = useRef(null);

  /* Flayr Tune: persist captured graph pitch into the track's compact graphInput. */
  const flushFlayrInputs = useCallback(() => {
    if (flayrInputTimerRef.current) {
      clearTimeout(flayrInputTimerRef.current);
      flayrInputTimerRef.current = 0;
    }
    const dirty = flayrDirtyTracksRef.current;
    if (!dirty.size) return;
    const ids = Array.from(dirty);
    dirty.clear();
    const cur = docRef.current;
    if (!cur) return;
    let changed = false;
    const tracks = cur.tracks.map((t) => {
      if (!ids.includes(t.id) || t.type === 'instrument') return t;
      const entry = flayrInputCacheRef.current.get(t.id);
      if (!entry) return t;
      entry.dirty = false;
      const encoded = encodeFlayrInput(entry.samples);
      const cfg = normalizeFlayrTune(t.flayrTune);
      if ((cfg.graphInput || '') === encoded) return t;
      changed = true;
      return { ...t, flayrTune: { ...cfg, graphInput: encoded } };
    });
    if (!changed) return;
    const next = { ...cur, tracks };
    docRef.current = next;
    setDoc(next);
  }, []);

  const onFlayrMeter = useCallback((trackId, msg) => {
    if (!msg) return;
    flayrMetersRef.current.set(trackId, msg);
    const subs = flayrMeterSubsRef.current.get(trackId);
    if (subs && subs.size) {
      for (const fn of Array.from(subs)) {
        try { fn(msg); } catch { /* noop */ }
      }
    }
    const caps = msg.captures;
    if (!Array.isArray(caps) || !caps.length) return;
    let entry = flayrInputCacheRef.current.get(trackId);
    if (!entry) {
      const cur = docRef.current;
      const tr = cur?.tracks.find((t) => t.id === trackId);
      const dec = decodeFlayrInput(tr?.flayrTune?.graphInput || '', { maxSamples: FLAYR_INPUT_MAX_SAMPLES });
      const samples = new Float32Array(FLAYR_INPUT_MAX_SAMPLES);
      samples.fill(NaN);
      const n = Math.min(dec.samples.length, FLAYR_INPUT_MAX_SAMPLES);
      for (let i = 0; i < n; i++) samples[i] = dec.samples[i];
      entry = { samples, dirty: false };
      flayrInputCacheRef.current.set(trackId, entry);
    }
    let touched = false;
    for (let ci = 0; ci < caps.length; ci++) {
      const pair = caps[ci];
      if (!Array.isArray(pair)) continue;
      const idx = Number(pair[0]) | 0;
      if (idx < 0 || idx >= FLAYR_INPUT_MAX_SAMPLES) continue;
      const raw = pair[1];
      const note = raw === null || raw === undefined ? NaN : Number(raw);
      const v = Number.isFinite(note) ? note : NaN;
      const prev = entry.samples[idx];
      if ((Number.isNaN(prev) && Number.isNaN(v)) || prev === v) continue;
      entry.samples[idx] = v;
      touched = true;
    }
    if (touched) {
      entry.dirty = true;
      flayrDirtyTracksRef.current.add(trackId);
      if (!flayrInputTimerRef.current) {
        flayrInputTimerRef.current = setTimeout(() => {
          flayrInputTimerRef.current = 0;
          flushFlayrInputs();
        }, 1400);
      }
    }
  }, [flushFlayrInputs]);

  const subscribeFlayrMeter = useCallback((trackId, fn) => {
    if (typeof fn !== 'function') return () => {};
    let set = flayrMeterSubsRef.current.get(trackId);
    if (!set) { set = new Set(); flayrMeterSubsRef.current.set(trackId, set); }
    set.add(fn);
    const latest = flayrMetersRef.current.get(trackId);
    if (latest) { try { fn(latest); } catch { /* noop */ } }
    return () => {
      set.delete(fn);
      if (!set.size) flayrMeterSubsRef.current.delete(trackId);
    };
  }, []);

  const getFlayrMeter = useCallback((trackId) => flayrMetersRef.current.get(trackId) || null, []);

  const onStudioError = useCallback((msg) => toast(msg, 'error'), [toast]);
  const transport = useTransport({ docRef, onError: onStudioError, onFlayrMeter });
  const {
    playing, playhead, toggle: transportToggle, pause: transportPause, stop: transportStop,
    seek: transportSeek, setPlayhead, scheduleReschedule, playingRef, playheadRef,
    refreshEffects, refreshMetronome, getPosition, play: transportPlay, getFlayrChain,
  } = transport;

  /* ------------------------------------------------------------------ */
  /* Load                                                                */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    let cancelled = false;
    loadedRef.current = false;
    setLoading(true); setLoadError(''); setNotFound(false); setDoc(null);
    setSelectedClipId(null); setSelectedTrackId(null); setProjectInfo({ publishedTrack: null, forkedFrom: null, forkedFromTrack: null });
    setBeatOpen(false); setRecordOpen(false); setPublishOpen(false);
    midiRecRef.current = null; midiRecordingRef.current = false; setMidiRecording(false);
    apMaskRef.current = '';
    flayrMaskRef.current = '';
    flayrMetersRef.current = new Map();
    flayrInputCacheRef.current = new Map();
    flayrDirtyTracksRef.current = new Set();
    if (flayrInputTimerRef.current) { clearTimeout(flayrInputTimerRef.current); flayrInputTimerRef.current = 0; }
    historyRef.current = { past: [], future: [] };
    setHistVersion((v) => v + 1);
    lastSavedRef.current = '';
    setPlayhead(0);

    api(`/projects/${projectId}`)
      .then((d) => {
        if (cancelled) return;
        const p = d.project;
        const normalized = normalizeDoc(p.data || {});
        const loaded = { ...normalized, title: String(p.title || 'Untitled project').slice(0, 80) };
        lastSavedRef.current = serializeSave(loaded);
        docRef.current = loaded;
        setDoc(loaded);
        setBpmDraft(String(loaded.bpm));
        setSelectedTrackId(loaded.tracks[0]?.id || null);
        setProjectInfo({
          publishedTrack: p.publishedTrack ? { ...p.publishedTrack } : null,
          forkedFrom: p.forkedFrom || null,
          forkedFromTrack: null,
          createdAt: p.createdAt, updatedAt: p.updatedAt,
        });
        setSaveState('saved');
        setLastSavedAt(Date.now());
        loadedRef.current = true;
        setLoading(false);

        if (p.forkedFrom) {
          api(`/tracks/${p.forkedFrom}`).then((td) => {
            if (cancelled || !td?.track) return;
            setProjectInfo((pi) => ({
              ...pi,
              forkedFromTrack: { id: td.track.id, title: td.track.title, artistName: td.track.artist?.displayName || td.track.artist?.username || '' },
            }));
          }).catch(() => {});
        }

        if (autoBeatRef.current && loaded.clips.length === 0) setBeatOpen(true);

        // Backfill waveform peaks for clips that were saved without them.
        for (const clip of loaded.clips.filter((c) => !c.peaks || c.peaks.length === 0)) {
          loadAudioBuffer(clip.audioUrl).then((buffer) => {
            if (cancelled) return;
            const peaks = computePeaks(buffer, 380);
            const cur = docRef.current;
            if (!cur) return;
            let touched = false;
            const clips = cur.clips.map((c) => {
              if (c.id === clip.id && (!c.peaks || c.peaks.length === 0)) {
                touched = true;
                return { ...c, peaks, sourceDuration: round3(Math.max(c.sourceDuration || 0, buffer.duration)) };
              }
              return c;
            });
            if (touched) {
              const next = { ...cur, clips };
              docRef.current = next;
              setDoc(next);
            }
          }).catch(() => {});
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        if (err?.status === 404) setNotFound(true);
        else setLoadError(err?.message || 'Could not load this project.');
      });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  /* ------------------------------------------------------------------ */
  /* Selection sync + bpm draft                                          */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    if (doc && selectedClipId && !doc.clips.some((c) => c.id === selectedClipId)) setSelectedClipId(null);
  }, [doc, selectedClipId]);

  useEffect(() => {
    if (doc) setBpmDraft(String(doc.bpm));
  }, [doc?.bpm]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoom = ZOOMS[zoomIndex];
  const zoomIn = useCallback(() => setZoomIndex((i) => Math.min(ZOOMS.length - 1, i + 1)), []);
  const zoomOut = useCallback(() => setZoomIndex((i) => Math.max(0, i - 1)), []);

  /* ------------------------------------------------------------------ */
  /* History                                                             */
  /* ------------------------------------------------------------------ */

  const pushHistory = useCallback(() => {
    const cur = docRef.current;
    if (!cur) return;
    const h = historyRef.current;
    h.past.push(snapshot(cur));
    if (h.past.length > HISTORY_LIMIT) h.past.shift();
    h.future = [];
    setHistVersion((v) => v + 1);
  }, []);

  const runEdit = useCallback((producer) => {
    const cur = docRef.current;
    if (!cur) return null;
    const next = producer(cur);
    if (!next || next === cur) return null;
    pushHistory();
    docRef.current = next;
    setDoc(next);
    return next;
  }, [pushHistory]);

  const patchDocLive = useCallback((updater) => {
    const cur = docRef.current;
    if (!cur) return null;
    const next = updater(cur);
    if (!next || next === cur) return null;
    docRef.current = next;
    setDoc(next);
    return next;
  }, []);

  const restore = useCallback((next, pushTo) => {
    const cur = docRef.current;
    if (pushTo && cur) {
      pushTo.push(snapshot(cur));
      if (pushTo.length > HISTORY_LIMIT) pushTo.shift();
    }
    const restored = { ...normalizeDoc(next), title: next.title };
    docRef.current = restored;
    setDoc(restored);
    setSelectedClipId((id) => (id && restored.clips.some((c) => c.id === id) ? id : null));
    setSelectedTrackId((id) => (id && restored.tracks.some((t) => t.id === id) ? id : (restored.tracks[0]?.id || null)));
    setHistVersion((v) => v + 1);
  }, []);

  const undo = useCallback(() => {
    const cur = docRef.current;
    const h = historyRef.current;
    if (!cur || !h.past.length) return;
    const prev = h.past.pop();
    restore(prev, h.future);
  }, [restore]);

  const redo = useCallback(() => {
    const cur = docRef.current;
    const h = historyRef.current;
    if (!cur || !h.future.length) return;
    const next = h.future.pop();
    restore(next, h.past);
  }, [restore]);

  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;

  /* ------------------------------------------------------------------ */
  /* Autosave                                                            */
  /* ------------------------------------------------------------------ */

  const saveNow = useCallback(async () => {
    const cur = docRef.current;
    if (!cur || !loadedRef.current) return true;
    clearTimeout(saveTimerRef.current);
    const json = serializeSave(cur);
    if (json === lastSavedRef.current) {
      setSaveState('saved');
      return true;
    }
    if (savingRef.current) {
      saveAgainRef.current = true;
      return true;
    }
    savingRef.current = true;
    setSaveState('saving');
    try {
      await api(`/projects/${projectId}`, { method: 'PATCH', body: savePayload(cur) });
      lastSavedRef.current = json;
      setLastSavedAt(Date.now());
      const latest = docRef.current;
      if (latest && serializeSave(latest) !== json) {
        setSaveState('dirty');
        saveTimerRef.current = setTimeout(() => { saveNowRef.current?.(); }, 120);
      } else {
        setSaveState('saved');
      }
      return true;
    } catch {
      setSaveState('error');
      saveAgainRef.current = false;
      return false;
    } finally {
      savingRef.current = false;
      if (saveAgainRef.current) {
        saveAgainRef.current = false;
        saveTimerRef.current = setTimeout(() => { saveNowRef.current?.(); }, 40);
      }
    }
  }, [projectId]);
  saveNowRef.current = saveNow;

  useEffect(() => {
    if (!doc || !loadedRef.current) return undefined;
    const json = serializeSave(doc);
    if (json === lastSavedRef.current) return undefined;
    setSaveState((s) => (s === 'saving' ? s : 'dirty'));
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { saveNowRef.current?.(); }, 750);
    return () => clearTimeout(saveTimerRef.current);
  }, [doc]);

  // Flush unsaved work when leaving the editor; also retry when the tab is hidden.
  useEffect(() => {
    const flush = () => {
      const cur = docRef.current;
      if (!loadedRef.current || !cur) return;
      if (serializeSave(cur) === lastSavedRef.current) return;
      api(`/projects/${projectId}`, { method: 'PATCH', body: savePayload(cur) }).then(() => {
        lastSavedRef.current = serializeSave(cur);
      }).catch(() => {});
    };
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearTimeout(saveTimerRef.current);
      if (!savingRef.current) flush();
    };
  }, [projectId]);

  const handleManualSave = useCallback(async () => {
    const ok = await saveNow();
    toast(ok ? 'Project saved to your library' : 'Could not save right now — check your connection and try again.', ok ? 'success' : 'error');
    return ok;
  }, [saveNow, toast]);

  // Re-schedule playback when the mix balance, routing, tempo, clips or instrument setup changes.
  const mixKey = useMemo(() => {
    if (!doc) return '';
    const tracks = doc.tracks.map((t) => {
      const inst = t.type === 'instrument'
        ? `${t.instrument?.id || DEFAULT_INSTRUMENT_ID}:${JSON.stringify(t.instrument?.controls || {})}`
        : `${t.autopitch?.enabled ? 'ap1' : 'ap0'}:${t.flayrTune?.enabled ? 'fl1' : 'fl0'}`;
      const sends = (t.sends || []).map((x) => `${x.busId}=${x.level}`).join(',');
      return `${t.id}:${t.muted ? 1 : 0}:${t.solo ? 1 : 0}:${t.volume}:${t.pan || 0}:${t.groupId || ''}:${t.output || 'master'}:${sends}:${t.type}:${inst}`;
    }).join('|');
    const groups = (doc.groups || []).map((g) => `${g.id}:${g.muted ? 1 : 0}`).join(',');
    const buses = (doc.buses || []).map((b) => `${b.id}:${b.muted ? 1 : 0}:${b.solo ? 1 : 0}:${b.volume}:${b.pan || 0}`).join('|');
    const clips = doc.clips.map((c) => (c.kind === 'midi'
      ? `m:${c.id}:${c.trackId}:${c.start}:${c.duration}:${(c.notes || []).map((n) => `${n.midi}@${n.start}+${n.duration}v${n.velocity}`).join(',')}`
      : `a:${c.id}:${c.trackId}:${c.start}:${c.duration}:${c.offset}:${c.audioUrl}:${c.gain ?? 1}:${c.timeStretch ?? 1}:${c.pitchShift ?? 0}:${c.followTempo ? 1 : 0}:${c.origBpm ?? 0}:${c.vocalTune?.enabled ? JSON.stringify(c.vocalTune) : ''}`)).join('|');
    const sf = (doc.soundfonts || []).map((x) => `${x.id}:${x.url}:${(x.presets || []).map((p) => p.name).join(',')}`).join(',');
    return `${doc.bpm}|${JSON.stringify(doc.timeSignature || null)}|${JSON.stringify(doc.tempoMap || [])}|${tracks}|${groups}|${buses}|${clips}|${sf}`;
  }, [doc]);
  useEffect(() => {
    if (playingRef.current) scheduleReschedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixKey]);

  // Live effects: push chain changes into the running graph without restarting playback.
  const fxSig = useMemo(() => (doc
    ? `${doc.bpm}|${JSON.stringify(doc.tempoMap || [])}|`
      + doc.tracks.map((t) => (t.effects || []).map((e) => JSON.stringify(e)).join(';')).join('|')
      + `#master:${(doc.masterEffects || []).map((e) => JSON.stringify(e)).join(';')}`
      + `#buses:${(doc.buses || []).map((b) => (b.effects || []).map((e) => JSON.stringify(e)).join(';')).join('|')}`
    : ''), [doc]);
  useEffect(() => {
    if (playingRef.current) refreshEffects(docRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxSig]);

  // Live metronome toggle / click level changes while transport is running.
  const clickSig = useMemo(() => (doc
    ? `${doc.settings?.metronome ? 1 : 0}:${doc.settings?.metronomeLevel ?? 0.7}`
    : ''), [doc]);
  useEffect(() => {
    if (playingRef.current) refreshMetronome(docRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clickSig]);

  // Live AutoPitch: push preset/level/key/scale changes into running chains; rebuild only
  // when the set of enabled tracks changes (wet chain has to be inserted/removed).
  const apSig = useMemo(() => (doc
    ? doc.tracks.map((t) => (t.type === 'instrument' ? '' : JSON.stringify(t.autopitch || null))).join('|')
    : ''), [doc]);
  const apMask = useMemo(() => (doc
    ? doc.tracks.map((t) => (t.type !== 'instrument' && t.autopitch?.enabled ? '1' : '0')).join('')
    : ''), [doc]);
  useEffect(() => {
    if (!playing) { apMaskRef.current = ''; return; }
    apMaskRef.current = apMask;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);
  useEffect(() => {
    if (!playingRef.current) return;
    refreshEffects(docRef.current);
    if (apMaskRef.current && apMaskRef.current !== apMask) {
      apMaskRef.current = apMask;
      scheduleReschedule();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apSig]);

  // Live Flayr Tune: push parameter/graph edits into running chains; rebuild when the
  // set of enabled tracks changes (same pattern as AutoPitch). Captured graphInput is
  // excluded so background capture saves never touch the live audio graph.
  const flayrSig = useMemo(() => (doc
    ? doc.tracks.map((t) => {
      if (t.type === 'instrument') return '';
      const cfg = normalizeFlayrTune(t.flayrTune);
      const { graphInput, ...rest } = cfg;
      return JSON.stringify(rest);
    }).join('|')
    : ''), [doc]);
  // Live mode changes the worklet's latency, so its compensation delay has to be
  // rebuilt too; encode enabled + live mode in the structural mask.
  const flayrMask = useMemo(() => (doc
    ? doc.tracks.map((t) => {
      if (t.type === 'instrument') return '0';
      const cfg = normalizeFlayrTune(t.flayrTune);
      return cfg.enabled ? (cfg.live ? 'l' : 's') : '0';
    }).join('')
    : ''), [doc]);
  useEffect(() => {
    if (!playing) { flayrMaskRef.current = ''; flushFlayrInputs(); return; }
    flayrMaskRef.current = flayrMask;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);
  useEffect(() => {
    if (!playingRef.current) return;
    refreshEffects(docRef.current);
    if (flayrMaskRef.current && flayrMaskRef.current !== flayrMask) {
      flayrMaskRef.current = flayrMask;
      scheduleReschedule();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flayrSig]);
  useEffect(() => () => {
    if (flayrInputTimerRef.current) { clearTimeout(flayrInputTimerRef.current); flayrInputTimerRef.current = 0; }
  }, []);

  /* ------------------------------------------------------------------ */
  /* Track effects                                                       */
  /* ------------------------------------------------------------------ */

  const fxLimitToast = useCallback(() => {
    toast(`Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)`, 'info');
  }, [toast]);

  const addEffect = useCallback((scope, effectSlug, opts = {}) => {
    const entry = makeEffect(effectSlug, opts);
    if (!entry) return false;
    let added = false;
    let full = false;
    runEdit((cur) => {
      const effects = scopeEffects(cur, scope);
      if (effects === null) return cur;
      if (effects.length >= MAX_EFFECTS_PER_TRACK) { full = true; return cur; }
      added = true;
      return withScopeEffects(cur, scope, [...effects, entry]);
    });
    if (full) fxLimitToast();
    return added;
  }, [runEdit, fxLimitToast]);

  /** Append a factory preset's chain to a track, bus:&lt;id&gt; or master (or replace the chain). */
  const applyPreset = useCallback((scope, presetSlug, { replace = false } = {}) => {
    const preset = PRESETS[presetSlug];
    const chain = presetToEffects(presetSlug);
    if (!preset || !chain.length) return false;
    let ok = false;
    let blocked = false;
    runEdit((cur) => {
      const existing = scopeEffects(cur, scope);
      if (existing === null) return cur;
      if (!replace && existing.length + chain.length > MAX_EFFECTS_PER_TRACK) { blocked = true; return cur; }
      ok = true;
      return withScopeEffects(cur, scope, replace ? chain : [...existing, ...chain]);
    });
    if (blocked) { fxLimitToast(); return false; }
    if (ok) {
      toast(`${replace ? 'Replaced chain with' : 'Added'} “${preset.name}” preset (${chain.length} effect${chain.length === 1 ? '' : 's'})`, 'success');
    }
    return ok;
  }, [runEdit, fxLimitToast, toast]);

  const removeEffect = useCallback((scope, effectId) => {
    runEdit((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects || !effects.some((e) => e.id === effectId)) return cur;
      return withScopeEffects(cur, scope, effects.filter((e) => e.id !== effectId));
    });
  }, [runEdit]);

  const toggleEffectBypass = useCallback((scope, effectId) => {
    runEdit((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects || !effects.some((e) => e.id === effectId)) return cur;
      return withScopeEffects(cur, scope, effects.map((e) => (e.id === effectId ? { ...e, bypass: !e.bypass } : e)));
    });
  }, [runEdit]);

  /**
   * Update an effect's non-parameter settings (routing serial/parallel, parallel mix,
   * sidechain source, built-in LFO or several params at once). Drags coalesce into one undo step.
   */
  const updateEffect = useCallback((scope, effectId, patch = {}) => {
    const cur0 = docRef.current;
    const fx0 = findScopeEffect(cur0, scope, effectId);
    if (!fx0 || !patch || typeof patch !== 'object') return false;
    const patchParams = patch.params && typeof patch.params === 'object' ? patch.params : null;
    const candidate = normalizeEffectEntry({
      ...fx0, ...patch, id: fx0.id,
      params: patchParams ? { ...fx0.params, ...patchParams } : fx0.params,
      lfo: Object.prototype.hasOwnProperty.call(patch, 'lfo') ? patch.lfo : fx0.lfo,
    }, new Set());
    if (!candidate) return false;
    if (JSON.stringify(candidate) === JSON.stringify(fx0)) return false;
    const key = `${scope}:${effectId}`;
    const now = Date.now();
    const last = lastFxPushRef.current;
    if (last.key === key && now - last.t < 950) last.t = now;
    else { pushHistory(); lastFxPushRef.current = { key, t: now }; }
    patchDocLive((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects || !effects.some((e) => e.id === effectId)) return cur;
      return withScopeEffects(cur, scope, effects.map((e) => (e.id === effectId ? candidate : e)));
    });
    return true;
  }, [patchDocLive, pushHistory]);

  /** Set one effect parameter (validated + clamped). Consecutive tweaks on the same pedal coalesce into one undo step. */
  const setEffectParam = useCallback((scope, effectId, paramSlug, value) => {
    const cur0 = docRef.current;
    const fx0 = findScopeEffect(cur0, scope, effectId);
    if (!fx0) return;
    const d = paramDef(fx0.slug, paramSlug);
    if (!d) return;
    const v = normalizeParamValue(d, value);
    if (fx0.params[paramSlug] === v) return;
    const key = `${scope}:${effectId}`;
    const now = Date.now();
    const last = lastFxPushRef.current;
    if (last.key === key && now - last.t < 950) {
      last.t = now;
    } else {
      pushHistory();
      lastFxPushRef.current = { key, t: now };
    }
    patchDocLive((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects) return cur;
      return withScopeEffects(cur, scope, effects.map((e) => (e.id === effectId ? { ...e, params: { ...e.params, [paramSlug]: v } } : e)));
    });
  }, [patchDocLive, pushHistory]);

  /** Move an effect inside a chain (drag reorder or accessible up/down buttons). */
  const moveEffect = useCallback((scope, from, to) => {
    runEdit((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects || from === to || from < 0 || to < 0 || from >= effects.length || to >= effects.length) return cur;
      const next = effects.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return withScopeEffects(cur, scope, next);
    });
  }, [runEdit]);

  const clearTrackEffects = useCallback((scope) => {
    runEdit((cur) => {
      const effects = scopeEffects(cur, scope);
      if (!effects || !effects.length) return cur;
      return withScopeEffects(cur, scope, []);
    });
  }, [runEdit]);

  /* ------------------------------------------------------------------ */
  /* Mixer: pan, groups, buses, sends + tempo map + automation + settings */
  /* ------------------------------------------------------------------ */

  const setTrackPan = useCallback((trackId, pan) => {
    const p = Math.round(Math.min(1, Math.max(-1, Number(pan) || 0)) * 100) / 100;
    const cur0 = docRef.current;
    const t0 = cur0?.tracks.find((t) => t.id === trackId);
    if (!t0 || (t0.pan || 0) === p) return;
    const now = Date.now();
    const last = lastPanPushRef.current;
    if (last.id === trackId && now - last.t < 900) last.t = now;
    else { pushHistory(); lastPanPushRef.current = { id: trackId, t: now }; }
    patchDocLive((cur) => ({ ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, pan: p } : t)) }));
  }, [patchDocLive, pushHistory]);

  const setTrackGroup = useCallback((trackId, groupId) => {
    runEdit((cur) => {
      const groupOk = groupId === null || (cur.groups || []).some((g) => g.id === groupId);
      if (!groupOk) return cur;
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || (track.groupId || null) === groupId) return cur;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, groupId } : t)) };
    });
  }, [runEdit]);

  const setTrackOutput = useCallback((trackId, output) => {
    runEdit((cur) => {
      const out = output && output !== 'master' && (cur.buses || []).some((b) => b.id === output) ? output : 'master';
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || (track.output || 'master') === out) return cur;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, output: out } : t)) };
    });
  }, [runEdit]);

  /** Set (or clear, at level 0) a track's post-fader aux send to a bus. Coalesced undo. */
  const setTrackSend = useCallback((trackId, busId, level) => {
    const cur0 = docRef.current;
    const track0 = cur0?.tracks.find((t) => t.id === trackId);
    if (!track0 || !(cur0.buses || []).some((b) => b.id === busId)) return;
    const lv = Math.round(Math.min(1, Math.max(0, Number(level) || 0)) * 100) / 100;
    const prev = (track0.sends || []).find((s) => s.busId === busId)?.level || 0;
    if (prev === lv) return;
    const key = `${trackId}:${busId}`;
    const now = Date.now();
    const last = lastSendPushRef.current;
    if (last.key === key && now - last.t < 900) last.t = now;
    else { pushHistory(); lastSendPushRef.current = { key, t: now }; }
    patchDocLive((cur) => ({
      ...cur,
      tracks: cur.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const rest = (t.sends || []).filter((s) => s.busId !== busId);
        return { ...t, sends: lv > 0.005 ? [...rest, { busId, level: lv }] : rest };
      }),
    }));
  }, [patchDocLive, pushHistory]);

  const addGroup = useCallback((name) => {
    const cur = docRef.current;
    if (!cur) return null;
    if ((cur.groups || []).length >= 32) { toast('Up to 32 track groups per project.', 'info'); return null; }
    const group = {
      id: uid('grp'), name: String(name || '').trim().slice(0, 40) || `Group ${(cur.groups || []).length + 1}`,
      color: trackColorAt((cur.groups || []).length + 4), muted: false,
    };
    const next = runEdit((c) => ({ ...c, groups: [...(c.groups || []), group] }));
    return next ? group : null;
  }, [runEdit, toast]);

  const renameGroup = useCallback((groupId, name) => {
    const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!clean) return;
    runEdit((cur) => {
      const g = (cur.groups || []).find((x) => x.id === groupId);
      if (!g || g.name === clean) return cur;
      return { ...cur, groups: cur.groups.map((x) => (x.id === groupId ? { ...x, name: clean } : x)) };
    });
  }, [runEdit]);

  const toggleGroupMute = useCallback((groupId) => {
    runEdit((cur) => {
      if (!(cur.groups || []).some((g) => g.id === groupId)) return cur;
      return { ...cur, groups: cur.groups.map((g) => (g.id === groupId ? { ...g, muted: !g.muted } : g)) };
    });
  }, [runEdit]);

  const deleteGroup = useCallback((groupId) => {
    runEdit((cur) => {
      if (!(cur.groups || []).some((g) => g.id === groupId)) return cur;
      return {
        ...cur,
        groups: cur.groups.filter((g) => g.id !== groupId),
        tracks: cur.tracks.map((t) => (t.groupId === groupId ? { ...t, groupId: null } : t)),
      };
    });
  }, [runEdit]);

  const addBus = useCallback((name) => {
    const cur = docRef.current;
    if (!cur) return null;
    if ((cur.buses || []).length >= 24) { toast('Up to 24 buses per project.', 'info'); return null; }
    const bus = {
      id: uid('bus'), name: String(name || '').trim().slice(0, 40) || `Bus ${(cur.buses || []).length + 1}`,
      color: trackColorAt((cur.buses || []).length + 2), volume: 0.85, pan: 0, muted: false, solo: false, effects: [],
    };
    const next = runEdit((c) => ({ ...c, buses: [...(c.buses || []), bus] }));
    return next ? bus : null;
  }, [runEdit, toast]);

  /** Patch a bus (name/color/volume/pan/muted/solo). Continuous volume/pan drags coalesce into one undo step. */
  const updateBus = useCallback((busId, patch = {}) => {
    const cur0 = docRef.current;
    const bus0 = (cur0?.buses || []).find((b) => b.id === busId);
    if (!bus0 || !patch || typeof patch !== 'object') return;
    const next = { ...bus0 };
    if (patch.name !== undefined) next.name = String(patch.name).trim().slice(0, 40) || bus0.name;
    if (patch.color !== undefined) next.color = patch.color;
    if (patch.volume !== undefined) next.volume = Math.round(Math.min(1.5, Math.max(0, Number(patch.volume) || 0)) * 100) / 100;
    if (patch.pan !== undefined) next.pan = Math.round(Math.min(1, Math.max(-1, Number(patch.pan) || 0)) * 100) / 100;
    if (patch.muted !== undefined) next.muted = Boolean(patch.muted);
    if (patch.solo !== undefined) next.solo = Boolean(patch.solo);
    if (JSON.stringify(next) === JSON.stringify(bus0)) return;
    const apply = (cur) => ({ ...cur, buses: (cur.buses || []).map((b) => (b.id === busId ? next : b)) });
    const keys = Object.keys(patch);
    const numericOnly = keys.every((k) => k === 'volume' || k === 'pan');
    if (!numericOnly) { runEdit(apply); return; }
    const key = `bus:${busId}:${keys.slice().sort().join(',')}`;
    const now = Date.now();
    const last = lastBusPushRef.current;
    if (last.key === key && now - last.t < 900) last.t = now;
    else { pushHistory(); lastBusPushRef.current = { key, t: now }; }
    patchDocLive(apply);
  }, [patchDocLive, pushHistory, runEdit]);

  /** Delete a bus and route its tracks back to Master (also strips sends to it). */
  const deleteBus = useCallback((busId) => {
    runEdit((cur) => {
      if (!(cur.buses || []).some((b) => b.id === busId)) return cur;
      return {
        ...cur,
        buses: cur.buses.filter((b) => b.id !== busId),
        tracks: cur.tracks.map((t) => ({
          ...t,
          output: t.output === busId ? 'master' : t.output,
          sends: (t.sends || []).filter((snd) => snd.busId !== busId),
        })),
      };
    });
  }, [runEdit]);

  /* ---- Tempo map + time signature ---- */

  const setTimeSignature = useCallback((num, den) => {
    runEdit((cur) => {
      const sig = normalizeTimeSignature({ num, den });
      const prev = normalizeTimeSignature(cur.timeSignature);
      if (sig.num === prev.num && sig.den === prev.den) return cur;
      return { ...cur, timeSignature: sig };
    });
  }, [runEdit]);

  /**
   * Add or update a tempo change at `time` seconds (time 0 edits the base BPM).
   * `gradual` ramps from the previous tempo across the preceding interval.
   */
  const setTempoPoint = useCallback((time, bpm, { gradual = false } = {}) => {
    const t = round3(Math.max(0, Number(time) || 0));
    const v = Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, Number(bpm) || 92)));
    let limited = false;
    const next = runEdit((cur) => {
      let draft;
      if (t < 0.05) {
        if (cur.bpm === v) return cur;
        draft = { ...cur, bpm: v, tempoMap: normalizeTempoMap(cur.tempoMap, v) };
      } else {
        const list = cur.tempoMap || [];
        const existing = list.find((p) => Math.abs(p.time - t) < 0.02);
        let points;
        if (existing) {
          points = list.map((p) => (p.id === existing.id ? { ...p, bpm: v, gradual: Boolean(gradual) } : p));
        } else if (list.length >= MAX_TEMPO_POINTS) {
          limited = true;
          return cur;
        } else {
          points = [...list, { id: uid('tempo'), time: t, bpm: v, gradual: Boolean(gradual) }];
        }
        const tempoMap = normalizeTempoMap(points, cur.bpm);
        if (JSON.stringify(tempoMap) === JSON.stringify(cur.tempoMap)) return cur;
        draft = { ...cur, tempoMap };
      }
      return rescaleFollowClips(cur, draft);
    });
    if (limited) toast(`Up to ${MAX_TEMPO_POINTS} tempo changes per project.`, 'info');
    return Boolean(next);
  }, [runEdit, toast]);

  const updateTempoPoint = useCallback((pointId, patch = {}) => {
    runEdit((cur) => {
      const pt = (cur.tempoMap || []).find((p) => p.id === pointId);
      if (!pt) return cur;
      const merged = { ...pt };
      if (patch.bpm !== undefined) merged.bpm = Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, Number(patch.bpm) || pt.bpm)));
      if (patch.gradual !== undefined) merged.gradual = Boolean(patch.gradual);
      if (patch.time !== undefined) merged.time = round3(Math.max(0.05, Number(patch.time) || pt.time));
      const tempoMap = normalizeTempoMap((cur.tempoMap || []).map((p) => (p.id === pointId ? merged : p)), cur.bpm);
      if (JSON.stringify(tempoMap) === JSON.stringify(cur.tempoMap)) return cur;
      return rescaleFollowClips(cur, { ...cur, tempoMap });
    });
  }, [runEdit]);

  const removeTempoPoint = useCallback((pointId) => {
    runEdit((cur) => {
      if (!(cur.tempoMap || []).some((p) => p.id === pointId)) return cur;
      const tempoMap = normalizeTempoMap((cur.tempoMap || []).filter((p) => p.id !== pointId), cur.bpm);
      return rescaleFollowClips(cur, { ...cur, tempoMap });
    });
  }, [runEdit]);

  /* ---- Automation lanes (volume / pan / effect parameter) ---- */

  /** Add an automation lane to a track (or return the existing lane's id). */
  const addAutomationLane = useCallback((trackId, opts = {}) => {
    const target = ['volume', 'pan', 'effect'].includes(opts.target) ? opts.target : 'volume';
    const effectId = target === 'effect' ? (opts.effectId || null) : null;
    const param = target === 'effect' ? (opts.param || null) : null;
    let laneId = null;
    let limitHit = false;
    let invalid = false;
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track) return cur;
      const lanes = track.automation || [];
      const existing = lanes.find((l) => l.target === target
        && (target !== 'effect' || (l.effectId === effectId && l.param === param)));
      if (existing) { laneId = existing.id; return cur; }
      if (lanes.length >= MAX_AUTOMATION_LANES) { limitHit = true; return cur; }
      if (target === 'effect') {
        const fx = (track.effects || []).find((e) => e.id === effectId);
        const def = fx ? paramDef(fx.slug, param) : null;
        if (!fx || !def || def.kind !== 'float') { invalid = true; return cur; }
      }
      const lane = { id: uid('auto'), target, ...(target === 'effect' ? { effectId, param } : {}), points: [] };
      laneId = lane.id;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, automation: [...lanes, lane] } : t)) };
    });
    if (limitHit) toast(`Up to ${MAX_AUTOMATION_LANES} automation lanes per track.`, 'info');
    else if (invalid) toast('Only continuous effect parameters can be automated.', 'info');
    return laneId;
  }, [runEdit, toast]);

  /** Add or move an automation point (time in seconds, value in the lane's own units). */
  const setAutomationPoint = useCallback((trackId, laneId, time, value, shape = undefined) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      const lane = (track?.automation || []).find((l) => l.id === laneId);
      if (!track || !lane) return cur;
      const t = round3(Math.max(0, Number(time) || 0));
      const v = clampAutomationValue(lane.target, value);
      const next = upsertAutomationPoint(lane, t, v, 0.02, shape);
      if (JSON.stringify(next.points) === JSON.stringify(lane.points)) return cur;
      return {
        ...cur,
        tracks: cur.tracks.map((tr) => (tr.id === trackId
          ? { ...tr, automation: (tr.automation || []).map((l) => (l.id === laneId ? next : l)) }
          : tr)),
      };
    });
  }, [runEdit]);

  /** Change the outgoing segment shape of one automation point; rapid edits on the same point coalesce into one undo step. */
  const setAutomationPointShape = useCallback((trackId, laneId, pointId, patch = {}) => {
    const cur = docRef.current;
    if (!cur) return;
    const track = cur.tracks.find((t) => t.id === trackId);
    const lane = (track?.automation || []).find((l) => l.id === laneId);
    if (!track || !lane) return;
    const nextLane = updateAutomationPointShape(lane, pointId, patch);
    if (nextLane === lane) return;
    const next = {
      ...cur,
      tracks: cur.tracks.map((tr) => (tr.id === trackId
        ? { ...tr, automation: (tr.automation || []).map((l) => (l.id === laneId ? nextLane : l)) }
        : tr)),
    };
    const key = `${laneId}:${pointId}`;
    const now = Date.now();
    const last = lastAutoShapePushRef.current;
    if (last.key === key && now - last.t < 900) last.t = now;
    else { pushHistory(); lastAutoShapePushRef.current = { key, t: now }; }
    docRef.current = next;
    setDoc(next);
  }, [pushHistory]);

  const removeAutomationPoint = useCallback((trackId, laneId, pointId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      const lane = (track?.automation || []).find((l) => l.id === laneId);
      if (!track || !lane || !(lane.points || []).some((p) => p.id === pointId)) return cur;
      const next = removeAutoPoint(lane, pointId);
      return {
        ...cur,
        tracks: cur.tracks.map((tr) => (tr.id === trackId
          ? { ...tr, automation: (tr.automation || []).map((l) => (l.id === laneId ? next : l)) }
          : tr)),
      };
    });
  }, [runEdit]);

  const removeAutomationLane = useCallback((trackId, laneId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || !(track.automation || []).some((l) => l.id === laneId)) return cur;
      return {
        ...cur,
        tracks: cur.tracks.map((tr) => (tr.id === trackId
          ? { ...tr, automation: (tr.automation || []).filter((l) => l.id !== laneId) }
          : tr)),
      };
    });
  }, [runEdit]);

  /** Update persisted audio/export settings. Continuous sliders coalesce into one undo step. */
  const updateSettings = useCallback((patch = {}) => {
    if (!patch || typeof patch !== 'object') return;
    const keys = Object.keys(patch);
    if (!keys.length) return;
    if (patch.language !== undefined) storeLanguage(patch.language);
    const apply = (cur) => {
      const next = normalizeSettings({ ...(cur.settings || {}), ...patch });
      if (JSON.stringify(next) === JSON.stringify(cur.settings)) return cur;
      return { ...cur, settings: next };
    };
    const numericOnly = keys.every((k) => ['metronomeLevel', 'countInBars', 'punchInTime', 'punchOutTime'].includes(k));
    if (!numericOnly) { runEdit(apply); return; }
    const key = keys.slice().sort().join(',');
    const now = Date.now();
    const last = lastSettingsPushRef.current;
    if (last.key === key && now - last.t < 900) last.t = now;
    else { pushHistory(); lastSettingsPushRef.current = { key, t: now }; }
    patchDocLive(apply);
  }, [patchDocLive, pushHistory, runEdit]);

  /* ------------------------------------------------------------------ */
  /* Virtual instrument tracks + controls                                */
  /* ------------------------------------------------------------------ */

  const addInstrumentTrack = useCallback((instrumentId) => {
    const cur = docRef.current;
    if (!cur) return null;
    if (cur.tracks.length >= MAX_TRACKS) { toast(`A project can have up to ${MAX_TRACKS} tracks.`, 'info'); return null; }
    const ins = getInstrument(instrumentId || DEFAULT_INSTRUMENT_ID);
    const track = makeInstrumentTrack(cur, ins.id);
    const next = runEdit((c) => (c.tracks.length >= MAX_TRACKS ? c : { ...c, tracks: [...c.tracks, track] }));
    if (!next) return null;
    setSelectedTrackId(track.id);
    setSelectedClipId(null);
    toast(`Added ${ins.name} instrument track`, 'success');
    return track;
  }, [runEdit, toast]);

  const setTrackInstrument = useCallback((trackId, instrumentId) => {
    if (!instrumentExists(instrumentId)) return false;
    const ins = getInstrument(instrumentId);
    let changed = false;
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== 'instrument') return cur;
      if (track.instrument?.id === ins.id) return cur;
      changed = true;
      return {
        ...cur,
        tracks: cur.tracks.map((t) => (t.id === trackId
          ? { ...t, instrument: { id: ins.id, controls: normalizeInstrumentControls(ins.controls, DEFAULT_CONTROLS) } }
          : t)),
      };
    });
    return changed;
  }, [runEdit]);

  /** Set one instrument macro control (attack / release / tone / glide) with coalesced undo. */
  const setInstrumentControls = useCallback((trackId, patch) => {
    const cur = docRef.current;
    const track = cur?.tracks.find((t) => t.id === trackId);
    if (!track || track.type !== 'instrument') return;
    const ins = getInstrument(track.instrument?.id || DEFAULT_INSTRUMENT_ID);
    const before = normalizeInstrumentControls(track.instrument?.controls, ins.controls);
    const merged = normalizeInstrumentControls({ ...before, ...(patch || {}) }, ins.controls);
    if (merged.attack === before.attack && merged.release === before.release
      && merged.tone === before.tone && merged.glide === before.glide) return;
    const now = Date.now();
    const last = lastInstPushRef.current;
    if (last.key === trackId && now - last.t < 900) last.t = now;
    else { pushHistory(); lastInstPushRef.current = { key: trackId, t: now }; }
    patchDocLive((c) => ({
      ...c,
      tracks: c.tracks.map((t) => (t.id === trackId
        ? { ...t, instrument: { id: t.instrument?.id || ins.id, controls: normalizeInstrumentControls({ ...(t.instrument?.controls || {}), ...(patch || {}) }, ins.controls) } }
        : t)),
    }));
  }, [patchDocLive, pushHistory]);

  const resetInstrumentControls = useCallback((trackId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== 'instrument') return cur;
      const ins = getInstrument(track.instrument?.id || DEFAULT_INSTRUMENT_ID);
      const fresh = normalizeInstrumentControls(ins.controls, DEFAULT_CONTROLS);
      const before = normalizeInstrumentControls(track.instrument?.controls, ins.controls);
      if (fresh.attack === before.attack && fresh.release === before.release
        && fresh.tone === before.tone && fresh.glide === before.glide) return cur;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, instrument: { ...t.instrument, id: ins.id, controls: fresh } } : t)) };
    });
  }, [runEdit]);

  /* ------------------------------------------------------------------ */
  /* AutoPitch                                                           */
  /* ------------------------------------------------------------------ */

  /** Merge an AutoPitch patch into an audio track (validated + coalesced undo for knob drags). */
  const setTrackAutoPitch = useCallback((trackId, patch) => {
    const cur = docRef.current;
    const track = cur?.tracks.find((t) => t.id === trackId);
    if (!track || track.type === 'instrument') return;
    const before = normalizeAutoPitch(track.autopitch);
    const next0 = normalizeAutoPitch({ ...before, ...(patch || {}) });
    if (JSON.stringify(next0) === JSON.stringify(before)) return;
    const now = Date.now();
    const last = lastApPushRef.current;
    if (last.key === trackId && now - last.t < 900) last.t = now;
    else { pushHistory(); lastApPushRef.current = { key: trackId, t: now }; }
    patchDocLive((c) => ({
      ...c,
      tracks: c.tracks.map((t) => (t.id === trackId
        ? { ...t, autopitch: normalizeAutoPitch({ ...normalizeAutoPitch(t.autopitch), ...(patch || {}) }) }
        : t)),
    }));
  }, [patchDocLive, pushHistory]);

  /** AutoKey: analyze the track's audio clips and snap AutoPitch to the detected key/scale. */
  const detectAutoPitchKey = useCallback(async (trackId) => {
    const cur = docRef.current;
    const track = cur?.tracks.find((t) => t.id === trackId);
    if (!track || track.type === 'instrument') return null;
    const clips = cur.clips.filter((c) => c.trackId === trackId && c.kind !== 'midi' && c.audioUrl);
    if (!clips.length) {
      toast('Add an audio clip to this track so AutoKey can listen to it.', 'info');
      return null;
    }
    const buffers = [];
    for (const clip of clips.slice(0, 8)) {
      try {
        let buf = peekBuffer(clip.audioUrl);
        if (!buf) buf = await loadAudioBuffer(clip.audioUrl);
        if (buf) buffers.push(buf);
      } catch { /* skip unreadable clip */ }
    }
    if (!docRef.current) return null;
    if (!buffers.length) {
      toast('Could not load this track’s audio for AutoKey detection.', 'error');
      return null;
    }
    const res = detectKeyFromBuffers(buffers);
    if (!res) {
      toast('AutoKey could not find a clear pitch — choose the key and scale manually.', 'info');
      return null;
    }
    setTrackAutoPitch(trackId, { key: res.key, scale: res.scale });
    const sc = getScale(res.scale);
    toast(`AutoKey detected ${res.key} ${sc?.name || res.scale}`, 'success');
    return res;
  }, [setTrackAutoPitch, toast]);

  /* ------------------------------------------------------------------ */
  /* Flayr Tune                                                          */
  /* ------------------------------------------------------------------ */

  /** Merge a Flayr Tune patch into an audio track (validated + coalesced undo for drags). */
  const setTrackFlayrTune = useCallback((trackId, patch, opts = {}) => {
    const cur = docRef.current;
    const track = cur?.tracks.find((t) => t.id === trackId);
    if (!track || track.type === 'instrument') return;
    const before = normalizeFlayrTune(track.flayrTune);
    const patchObj = typeof patch === 'function' ? patch(before) : (patch || {});
    const next0 = normalizeFlayrTune({ ...before, ...patchObj });
    if (JSON.stringify(next0) === JSON.stringify(before)) return;
    if (opts.history !== false) {
      const now = Date.now();
      const key = `${trackId}:${opts.coalesceKey || ''}`;
      const last = lastFlayrPushRef.current;
      const ms = Number(opts.coalesceMs) > 0 ? Number(opts.coalesceMs) : 900;
      if (last.key === key && now - last.t < ms) last.t = now;
      else { pushHistory(); lastFlayrPushRef.current = { key, t: now }; }
    }
    patchDocLive((c) => ({
      ...c,
      tracks: c.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const b = normalizeFlayrTune(t.flayrTune);
        const merged = normalizeFlayrTune({ ...b, ...patchObj });
        if (JSON.stringify(merged) === JSON.stringify(b)) return t;
        return { ...t, flayrTune: merged };
      }),
    }));
  }, [patchDocLive, pushHistory]);

  /* ------------------------------------------------------------------ */
  /* MIDI notes editor                                                   */
  /* ------------------------------------------------------------------ */

  /** Replace a MIDI clip's notes (validated + clamped to the clip length). Coalesces undo for drags. */
  const updateMidiNotes = useCallback((clipId, notes, { coalesceKey = null, coalesceMs = 900 } = {}) => {
    const cur = docRef.current;
    const clip = cur?.clips.find((c) => c.id === clipId);
    if (!cur || !clip || clip.kind !== 'midi') return null;
    const normalized = normalizeMidiNotes(notes, clip.duration);
    if (notesJson(normalized) === notesJson(clip.notes)) return clip;
    const now = Date.now();
    const key = coalesceKey ? `${clipId}:${coalesceKey}` : '';
    const last = lastNotesPushRef.current;
    if (key && last.key === key && now - last.t < coalesceMs) {
      last.t = now;
    } else {
      pushHistory();
      if (key) lastNotesPushRef.current = { key, t: now };
      else lastNotesPushRef.current = { key: '', t: 0 };
    }
    let updated = null;
    patchDocLive((c) => {
      const target = c.clips.find((x) => x.id === clipId);
      if (!target || target.kind !== 'midi') return c;
      const nextNotes = normalizeMidiNotes(notes, target.duration);
      updated = { ...target, notes: nextNotes };
      return { ...c, clips: c.clips.map((x) => (x.id === clipId ? updated : x)) };
    });
    return updated;
  }, [patchDocLive, pushHistory]);

  /* ------------------------------------------------------------------ */
  /* Vocal Tune Studio                                                   */
  /* ------------------------------------------------------------------ */

  /**
   * Update an audio clip's persisted Vocal Tune document (per-note pitch, time,
   * Retune Time/Amount, Volume, Formant corr., Vibrato, key/scale, power...).
   * `updater` is a patch object or (currentTune) => nextTune. Consecutive tweaks
   * with the same coalesceKey fold into one undo step (slider / drag gestures).
   * Returns the updated clip or the unchanged clip when nothing changed.
   */
  const updateClipVocalTune = useCallback((clipId, updater, { coalesceKey = null, coalesceMs = 900 } = {}) => {
    const cur = docRef.current;
    const clip = cur?.clips.find((c) => c.id === clipId);
    if (!cur || !clip || clip.kind === 'midi') return null;
    const before = normalizeVocalTune(clip.vocalTune, clip.sourceDuration);
    const apply = (base) => {
      const raw = typeof updater === 'function' ? updater(base) : { ...base, ...(updater || {}) };
      return normalizeVocalTune(raw, clip.sourceDuration);
    };
    const candidate = apply(before);
    if (JSON.stringify(candidate) === JSON.stringify(before)) return clip;
    const now = Date.now();
    const key = coalesceKey ? `${clipId}:${coalesceKey}` : '';
    const last = lastVtPushRef.current;
    if (key && last.key === key && now - last.t < coalesceMs) {
      last.t = now;
    } else {
      pushHistory();
      lastVtPushRef.current = key ? { key, t: now } : { key: '', t: 0 };
    }
    let updated = null;
    patchDocLive((c) => {
      const target = c.clips.find((x) => x.id === clipId);
      if (!target || target.kind === 'midi') return c;
      const base = normalizeVocalTune(target.vocalTune, target.sourceDuration);
      const nextTune = apply(base);
      if (JSON.stringify(nextTune) === JSON.stringify(base)) return c;
      updated = { ...target, vocalTune: nextTune };
      return { ...c, clips: c.clips.map((x) => (x.id === clipId ? updated : x)) };
    });
    return updated || clip;
  }, [patchDocLive, pushHistory]);

  /**
   * Analyze an audio clip with real YIN pitch tracking + onset slicing and
   * replace its Vocal Tune notes. Pitched audio becomes editable notes (targets
   * snapped to key/scale in Auto mode, chromatic in Manual); unpitched audio
   * (drums, percussion, any material) becomes timing slices. One undo step.
   */
  const analyzeClipVocalTune = useCallback(async (clipId, opts = {}) => {
    const cur = docRef.current;
    const clip = cur?.clips.find((c) => c.id === clipId);
    if (!cur || !clip || clip.kind === 'midi' || !clip.audioUrl) return null;
    const tune = normalizeVocalTune(clip.vocalTune, clip.sourceDuration);
    const auto = opts.auto === undefined ? tune.auto : Boolean(opts.auto);
    const key = opts.key || tune.key;
    const scale = opts.scale || tune.scale;
    let buffer = peekBuffer(clip.audioUrl);
    if (!buffer) {
      try {
        buffer = await loadAudioBuffer(clip.audioUrl);
      } catch {
        toast('Could not load this clip’s audio for analysis.', 'error');
        return null;
      }
    }
    if (!buffer) return null;
    // Clip may have been deleted or the project closed while decoding.
    const latest = docRef.current?.clips.find((c) => c.id === clipId);
    if (!latest || latest.kind === 'midi') return null;
    const start = Math.max(0, Math.min(buffer.duration, Number(latest.offset) || 0));
    const end = Math.max(start, Math.min(buffer.duration, (Number(latest.offset) || 0) + (Number(latest.duration) || 0)));
    let res;
    try {
      res = analyzeTuneAudio(buffer, { start, end, auto, key, scale });
    } catch (err) {
      console.warn('[vocal-tune] analysis failed', err);
      toast('Analysis failed on this clip — try a shorter or cleaner section.', 'error');
      return null;
    }
    const mode = res.mode;
    if (!res.notes.length) {
      toast('Nothing to tune here yet — record or import a vocal take or any audio clip first.', 'info');
      return { mode: 'empty', count: 0, truncated: false, auto, key, scale };
    }
    const nextNotes = normalizeTuneNotes(res.notes, latest.sourceDuration);
    runEdit((c) => {
      const target = c.clips.find((x) => x.id === clipId);
      if (!target || target.kind === 'midi') return c;
      const prev = normalizeVocalTune(target.vocalTune, target.sourceDuration);
      const nextTune = normalizeVocalTune({
        ...prev, enabled: true, auto, key, scale, analyzed: true, notes: nextNotes,
      }, target.sourceDuration);
      return { ...c, clips: c.clips.map((x) => (x.id === clipId ? { ...x, vocalTune: nextTune } : x)) };
    });
    lastVtPushRef.current = { key: '', t: 0 };
    const n = res.notes.length;
    const trunc = res.truncated ? ' (first 90 seconds analyzed)' : '';
    if (mode === 'slices') {
      toast(`Found ${n} timing slice${n === 1 ? '' : 's'} — adjust timing and volume per slice${trunc}`, 'success');
    } else {
      toast(`Analyzed ${n} pitch note${n === 1 ? '' : 's'} — tune pitch, time, tone and vibrato per note${trunc}`, 'success');
    }
    return { mode, count: n, truncated: Boolean(res.truncated), auto, key, scale };
  }, [docRef, loadAudioBuffer, peekBuffer, runEdit, toast]);

  /* ------------------------------------------------------------------ */
  /* Title + tempo                                                       */
  /* ------------------------------------------------------------------ */

  const onTitleChange = useCallback((value) => {
    patchDocLive((cur) => ({ ...cur, title: String(value).slice(0, 80) }));
  }, [patchDocLive]);

  const onTitleBlur = useCallback(() => {
    patchDocLive((cur) => {
      const t = String(cur.title || '').trim();
      return t ? (t === cur.title ? cur : { ...cur, title: t }) : { ...cur, title: 'Untitled project' };
    });
  }, [patchDocLive]);

  const setBpm = useCallback((value) => {
    const bpm = Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, Number(value) || 92)));
    runEdit((cur) => (cur.bpm === bpm ? cur : rescaleFollowClips(cur, { ...cur, bpm })));
  }, [runEdit]);

  const commitBpm = useCallback(() => {
    const cur = docRef.current;
    if (!cur) return;
    const parsed = parseInt(bpmDraft, 10);
    if (Number.isFinite(parsed) && parsed >= 40 && parsed <= 240) {
      if (parsed !== cur.bpm) setBpm(parsed);
      else setBpmDraft(String(cur.bpm));
    } else {
      setBpmDraft(String(cur.bpm));
      toast('Tempo must be between 40 and 240 BPM.', 'info');
    }
  }, [bpmDraft, setBpm, toast]);

  const nudgeBpm = useCallback((delta) => {
    const cur = docRef.current;
    if (!cur) return;
    setBpm(cur.bpm + delta);
  }, [setBpm]);

  /* ------------------------------------------------------------------ */
  /* Track edits                                                         */
  /* ------------------------------------------------------------------ */

  const addTrack = useCallback(() => {
    const cur = docRef.current;
    if (!cur) return;
    if (cur.tracks.length >= MAX_TRACKS) { toast(`A project can have up to ${MAX_TRACKS} tracks.`, 'info'); return; }
    const track = makeTrack(cur, `Track ${cur.tracks.length + 1}`);
    const next = runEdit((c) => (c.tracks.length >= MAX_TRACKS ? c : { ...c, tracks: [...c.tracks, track] }));
    if (next) { setSelectedTrackId(track.id); setSelectedClipId(null); }
  }, [runEdit, toast]);

  const renameTrack = useCallback((trackId, name) => {
    const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!clean) return;
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || track.name === clean) return cur;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, name: clean } : t)) };
    });
  }, [runEdit]);

  const toggleMute = useCallback((trackId) => {
    runEdit((cur) => ({ ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, muted: !t.muted } : t)) }));
  }, [runEdit]);

  const toggleSolo = useCallback((trackId) => {
    runEdit((cur) => ({ ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, solo: !t.solo } : t)) }));
  }, [runEdit]);

  const setTrackVolume = useCallback((trackId, volume) => {
    const v = Math.round(Math.min(1.2, Math.max(0, Number(volume) || 0)) * 100) / 100;
    const now = Date.now();
    const last = lastVolPushRef.current;
    if (last.id === trackId && now - last.t < 900) {
      last.t = now;
    } else {
      pushHistory();
      lastVolPushRef.current = { id: trackId, t: now };
    }
    patchDocLive((cur) => ({ ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, volume: v } : t)) }));
  }, [patchDocLive, pushHistory]);

  const deleteTrack = useCallback((trackId) => {
    const cur = docRef.current;
    if (!cur) return;
    const track = cur.tracks.find((t) => t.id === trackId);
    if (!track) return;
    const count = cur.clips.filter((c) => c.trackId === trackId).length;
    if (count > 0) {
      const ok = window.confirm(`Delete “${track.name}” and its ${count} clip${count === 1 ? '' : 's'}? You can press Undo right afterwards to bring it back.`);
      if (!ok) return;
    }
    const next = runEdit((c) => ({
      ...c,
      tracks: c.tracks.filter((t) => t.id !== trackId),
      clips: c.clips.filter((cl) => cl.trackId !== trackId),
    }));
    if (!next) return;
    setSelectedTrackId((id) => (id === trackId ? (next.tracks[0]?.id || null) : id));
    setSelectedClipId((id) => (id && next.clips.some((c) => c.id === id) ? id : null));
  }, [runEdit]);

  /* ------------------------------------------------------------------ */
  /* Clip edits                                                          */
  /* ------------------------------------------------------------------ */

  const handleSelectClip = useCallback((clipId, trackId) => {
    setSelectedClipId(clipId || null);
    if (trackId) setSelectedTrackId(trackId);
  }, []);
  const handleSelectTrack = useCallback((trackId) => setSelectedTrackId(trackId || null), []);
  const deselectClip = useCallback(() => setSelectedClipId(null), []);

  const commitClip = useCallback((clipId, patch) => {
    let movedToTrack = null;
    runEdit((cur) => {
      const clip = cur.clips.find((c) => c.id === clipId);
      if (!clip) return cur;
      const isMidi = clip.kind === 'midi';
      const next = { ...clip };
      if (patch.start !== undefined) next.start = round3(Math.max(0, patch.start));
      if (patch.duration !== undefined) {
        next.duration = round3(Math.max(MIN_CLIP, patch.duration));
        if (isMidi) next.notes = normalizeMidiNotes(clip.notes, next.duration);
      }
      if (patch.offset !== undefined && !isMidi) next.offset = round3(Math.max(0, patch.offset));
      if (!isMidi && patch.fadeIn !== undefined) next.fadeIn = Math.max(0, Number(patch.fadeIn) || 0);
      if (!isMidi && patch.fadeOut !== undefined) next.fadeOut = Math.max(0, Number(patch.fadeOut) || 0);
      if (patch.trackId !== undefined && patch.trackId !== clip.trackId) {
        const target = cur.tracks.find((t) => t.id === patch.trackId);
        const compatible = target && ((isMidi && target.type === 'instrument') || (!isMidi && target.type !== 'instrument'));
        if (compatible) next.trackId = patch.trackId;
      }
      if (!isMidi) {
        // Keep fades inside the clip window after trims, stretch edits or handle drags.
        let fi = Math.max(0, Number(next.fadeIn) || 0);
        let fo = Math.max(0, Number(next.fadeOut) || 0);
        if (fi + fo > next.duration) {
          const k = next.duration / (fi + fo);
          fi *= k; fo *= k;
        }
        next.fadeIn = round3(fi);
        next.fadeOut = round3(fo);
      }
      const changed = isMidi
        ? next.start !== clip.start || next.duration !== clip.duration || next.trackId !== clip.trackId || notesJson(next.notes) !== notesJson(clip.notes)
        : next.start !== clip.start || next.duration !== clip.duration || next.offset !== clip.offset || next.trackId !== clip.trackId
          || next.fadeIn !== (Number(clip.fadeIn) || 0) || next.fadeOut !== (Number(clip.fadeOut) || 0);
      if (!changed) return cur;
      if (next.trackId !== clip.trackId) movedToTrack = next.trackId;
      return { ...cur, clips: cur.clips.map((c) => (c.id === clipId ? next : c)) };
    });
    if (movedToTrack) setSelectedTrackId(movedToTrack);
  }, [runEdit]);

  const deleteClip = useCallback((clipId) => {
    const cur = docRef.current;
    if (!cur) return;
    const clip = cur.clips.find((c) => c.id === clipId);
    if (!clip) return;
    runEdit((c) => ({ ...c, clips: c.clips.filter((x) => x.id !== clipId) }));
    setSelectedClipId((id) => (id === clipId ? null : id));
    toast('Clip deleted — press Undo to bring it back', 'info');
  }, [runEdit, toast]);

  const duplicateClip = useCallback((clipId) => {
    const cur = docRef.current;
    if (!cur) return;
    const clip = cur.clips.find((c) => c.id === clipId);
    if (!clip) return;
    if (cur.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return; }
    const copy = { ...clip, id: uid('clip'), start: round3(clip.start + clip.duration), name: `${clip.name} copy`.slice(0, 60) };
    if (clip.kind === 'midi') copy.notes = (clip.notes || []).map((n) => ({ ...n, id: uid('note') }));
    const next = runEdit((c) => (c.clips.length >= MAX_CLIPS ? c : { ...c, clips: [...c.clips, copy] }));
    if (next) {
      setSelectedClipId(copy.id);
      setSelectedTrackId(copy.trackId);
      toast('Clip duplicated right after the original', 'success');
    }
  }, [runEdit, toast]);

  const splitClip = useCallback((clipId) => {
    const cur = docRef.current;
    if (!cur) return;
    const clip = cur.clips.find((c) => c.id === clipId);
    if (!clip) return;
    if (cur.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return; }
    const pos = playheadRef.current;
    const left = pos - clip.start;
    const right = clip.start + clip.duration - pos;
    if (left < MIN_CLIP || right < MIN_CLIP) {
      toast('Move the playhead inside the clip (at least 0.2s from each edge) to split it.', 'info');
      return;
    }
    if (clip.kind === 'midi') {
      const lDur = round3(left);
      const rDur = round3(right);
      const leftNotes = [];
      const rightNotes = [];
      for (const n of clip.notes || []) {
        const ns = Number(n.start) || 0;
        const nd = Number(n.duration) || 0;
        const ne = ns + nd;
        if (ns < left - 0.001) {
          const ld = Math.min(nd, left - ns);
          if (ld >= 0.02) leftNotes.push({ ...n, id: uid('note'), duration: round3(ld) });
        }
        if (ne > left + 0.001) {
          const rs = Math.max(0, ns - left);
          const rd = ne - left - rs;
          if (rd >= 0.02) rightNotes.push({ ...n, id: uid('note'), start: round3(rs), duration: round3(rd) });
        }
      }
      const first = { ...clip, duration: lDur, notes: normalizeMidiNotes(leftNotes, lDur) };
      const second = {
        ...clip, id: uid('clip'), start: round3(pos), duration: rDur,
        notes: normalizeMidiNotes(rightNotes, rDur), name: `${clip.name} (B)`.slice(0, 60),
      };
      const next = runEdit((c) => ({
        ...c,
        clips: [...c.clips.map((x) => (x.id === clipId ? first : x)), second],
      }));
      if (next) {
        setSelectedClipId(second.id);
        setSelectedTrackId(second.trackId);
        toast('MIDI clip split at the playhead', 'success');
      }
      return;
    }
    const lDur = round3(left);
    const rDur = round3(right);
    const first = {
      ...clip, duration: lDur,
      fadeIn: round3(Math.min(Number(clip.fadeIn) || 0, lDur)), fadeOut: 0,
    };
    const second = {
      ...clip, id: uid('clip'), start: round3(pos), offset: round3(clip.offset + left),
      duration: rDur, fadeIn: 0, fadeOut: round3(Math.min(Number(clip.fadeOut) || 0, rDur)),
      name: `${clip.name} (B)`.slice(0, 60),
    };
    const next = runEdit((c) => ({
      ...c,
      clips: [...c.clips.map((x) => (x.id === clipId ? first : x)), second],
    }));
    if (next) {
      setSelectedClipId(second.id);
      setSelectedTrackId(second.trackId);
      toast('Clip split at the playhead', 'success');
    }
  }, [playheadRef, runEdit, toast]);

  /* ------------------------------------------------------------------ */
  /* Non-destructive clip tools: gain, stretch, pitch, follow-tempo,      */
  /* normalize, auto split, loop browser, MIDI import/export              */
  /* ------------------------------------------------------------------ */

  /**
   * Update an audio clip's non-destructive playback tools:
   * gain (0-4×), timeStretch (0.25-4× speed, pitch preserved), pitchShift (-24..+24 st),
   * followTempo + origBpm (loop follows song tempo), fadeIn / fadeOut (seconds inside the
   * clip window). Changing stretch/origBpm rescales the clip's timeline length so the same
   * source audio still fills it. Coalesced undo.
   */
  const updateClipAudio = useCallback((clipId, patch = {}) => {
    const cur0 = docRef.current;
    const clip0 = cur0?.clips.find((c) => c.id === clipId);
    if (!cur0 || !clip0 || clip0.kind === 'midi' || !patch || typeof patch !== 'object') return false;
    const bpmAtClip = bpmAtTime(cur0, clip0.start) || cur0.bpm || 92;
    const oldTs = Math.min(4, Math.max(0.25, Number(clip0.timeStretch) || 1));
    const oldFollow = Boolean(clip0.followTempo) && Number(clip0.origBpm) > 0;
    const oldOrig = oldFollow ? Number(clip0.origBpm) : 0;
    const changes = {};
    let dur = Number(clip0.duration) || MIN_CLIP;
    if (patch.gain !== undefined) {
      const g = Math.round(Math.min(4, Math.max(0, Number(patch.gain) || 0)) * 100) / 100;
      if (g !== (Number(clip0.gain ?? 1))) changes.gain = g;
    }
    if (patch.pitchShift !== undefined) {
      const p = Math.round(Math.min(24, Math.max(-24, Number(patch.pitchShift) || 0)) * 100) / 100;
      if (p !== (Number(clip0.pitchShift) || 0)) changes.pitchShift = p;
    }
    if (patch.timeStretch !== undefined) {
      const ts = Math.round(Math.min(4, Math.max(0.25, Number(patch.timeStretch) || 1)) * 100) / 100;
      if (Math.abs(ts - oldTs) > 0.001) { changes.timeStretch = ts; dur *= oldTs / ts; }
    }
    const wantFollow = patch.followTempo !== undefined ? Boolean(patch.followTempo) : oldFollow;
    let origBpm = patch.origBpm !== undefined
      ? Math.round(Math.min(240, Math.max(40, Number(patch.origBpm) || bpmAtClip)))
      : (oldOrig || Math.round(Math.min(240, Math.max(40, bpmAtClip))));
    if (!wantFollow) {
      if (oldFollow) {
        if (oldOrig > 0 && bpmAtClip > 0) dur *= bpmAtClip / oldOrig;
        changes.followTempo = false;
        if (patch.origBpm !== undefined) changes.origBpm = origBpm;
      } else if (patch.followTempo !== undefined || patch.origBpm !== undefined) {
        changes.followTempo = false;
        if (patch.origBpm !== undefined) changes.origBpm = origBpm;
      }
    } else {
      if (!oldFollow) {
        origBpm = patch.origBpm !== undefined ? origBpm : Math.round(Math.min(240, Math.max(40, bpmAtClip)));
        changes.followTempo = true;
        changes.origBpm = origBpm;
      } else {
        if (origBpm !== oldOrig && oldOrig > 0) dur *= origBpm / oldOrig;
        if (dur !== clip0.duration) changes.duration = round3(Math.min(1800, Math.max(MIN_CLIP, dur)));
        if (origBpm !== oldOrig) changes.origBpm = origBpm;
        if (dur === clip0.duration && origBpm !== oldOrig) changes.origBpm = origBpm;
      }
    }
    if (patch.timeStretch !== undefined || changes.followTempo !== undefined || patch.origBpm !== undefined) {
      const d = round3(Math.min(1800, Math.max(MIN_CLIP, dur)));
      if (d !== clip0.duration) changes.duration = d;
    }
    // Fade handles inside the clip window (fadeIn + fadeOut ≤ duration).
    const selFi = patch.fadeIn !== undefined;
    const selFo = patch.fadeOut !== undefined;
    if (selFi || selFo) {
      const curFi = Math.max(0, Number(clip0.fadeIn) || 0);
      const curFo = Math.max(0, Number(clip0.fadeOut) || 0);
      const durNow = changes.duration ?? (Number(clip0.duration) || MIN_CLIP);
      let fi = selFi ? Math.min(durNow, Math.max(0, Number(patch.fadeIn) || 0)) : curFi;
      let fo = selFo ? Math.min(durNow, Math.max(0, Number(patch.fadeOut) || 0)) : curFo;
      if (fi + fo > durNow) {
        if (selFi && !selFo) fo = Math.max(0, durNow - fi);
        else if (selFo && !selFi) fi = Math.max(0, durNow - fo);
        else { const k = durNow / (fi + fo || 1); fi *= k; fo *= k; }
      }
      fi = round3(fi); fo = round3(fo);
      changes.fadeIn = fi;
      changes.fadeOut = fo;
    } else if (changes.duration !== undefined) {
      // Duration changed (stretch / follow tempo): keep the fades inside the window.
      const curFi = Math.max(0, Number(clip0.fadeIn) || 0);
      const curFo = Math.max(0, Number(clip0.fadeOut) || 0);
      if (curFi > 0 || curFo > 0) {
        let fi = Math.min(curFi, changes.duration);
        let fo = Math.min(curFo, changes.duration - fi);
        changes.fadeIn = round3(fi);
        changes.fadeOut = round3(fo);
      }
    }

    // Drop no-op keys.
    for (const k of Object.keys(changes)) {
      const a = changes[k]; const b = k === 'gain' ? Number(clip0.gain ?? 1) : k === 'timeStretch' ? oldTs : k === 'pitchShift' ? (Number(clip0.pitchShift) || 0) : k === 'followTempo' ? Boolean(clip0.followTempo) : k === 'origBpm' ? (Number(clip0.origBpm) || 0) : k === 'fadeIn' ? (Number(clip0.fadeIn) || 0) : k === 'fadeOut' ? (Number(clip0.fadeOut) || 0) : clip0.duration;
      if (a === b) delete changes[k];
    }
    const keys = Object.keys(changes);
    if (!keys.length) return false;
    const key = `${clipId}:${keys.sort().join(',')}`;
    const now = Date.now();
    const last = lastClipAudioPushRef.current;
    if (last.key === key && now - last.t < 900) last.t = now;
    else { pushHistory(); lastClipAudioPushRef.current = { key, t: now }; }
    patchDocLive((c) => ({ ...c, clips: c.clips.map((x) => (x.id === clipId ? { ...x, ...changes } : x)) }));
    return true;
  }, [patchDocLive, pushHistory]);

  /** Peak-normalise a clip toward -1 dBFS (uses clip gain, or re-encodes very quiet audio). */
  const normalizeClip = useCallback(async (clipId) => {
    const cur = docRef.current;
    const clip = cur?.clips.find((c) => c.id === clipId);
    if (!cur || !clip || clip.kind === 'midi' || !clip.audioUrl) return false;
    try {
      let buffer = peekBuffer(clip.audioUrl);
      if (!buffer) buffer = await loadAudioBuffer(clip.audioUrl);
      if (!buffer) throw new Error('Could not load this clip’s audio.');
      const channels = [];
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));
      const currentGain = Math.min(4, Math.max(0.01, Number(clip.gain ?? 1) || 1));
      const { gain: norm } = normalizeGain(channels, -1);
      const targetGain = norm * currentGain;
      if (targetGain <= 4 + 1e-6) {
        const g = Math.round(Math.min(4, Math.max(0.01, targetGain)) * 100) / 100;
        runEdit((c) => (c.clips.some((x) => x.id === clipId) ? { ...c, clips: c.clips.map((x) => (x.id === clipId ? { ...x, gain: g } : x)) } : c));
        toast(`Clip normalized — peak lifted to about −1 dBFS (clip gain ×${g})`, 'success');
        return true;
      }
      // Extremely quiet material: re-encode the boosted audio itself so gain stays within 4×.
      const boosted = channels.map((d) => {
        const out = new Float32Array(d.length);
        for (let i = 0; i < d.length; i++) out[i] = Math.max(-1, Math.min(1, d[i] * targetGain));
        return out;
      });
      const bytes = encodeWavPCM(boosted, buffer.sampleRate, { bitDepth: 16 });
      const blob = new Blob([bytes], { type: 'audio/wav' });
      const decoded = await decodeBlob(blob);
      const uploaded = await uploadAudioBlob(blob, { filename: `normalized-${safeFileName(clip.name, 'clip')}.wav`, duration: decoded.duration, kind: 'clip' });
      cacheBuffer(uploaded.url, decoded);
      const peaks = computePeaks(decoded, 380);
      runEdit((c) => (c.clips.some((x) => x.id === clipId) ? {
        ...c,
        clips: c.clips.map((x) => (x.id === clipId
          ? { ...x, audioUrl: uploaded.url, gain: 1, peaks, sourceDuration: round3(Math.max(Number(x.sourceDuration) || 0, decoded.duration)) }
          : x)),
      } : c));
      toast('Clip normalized to −1 dBFS (boosted audio re-encoded)', 'success');
      return true;
    } catch (err) {
      toast(err?.message || 'Could not normalize this clip.', 'error');
      return false;
    }
  }, [runEdit, toast]);

  /** Detect transients/onsets inside a clip and cut it into separate clips at each one. */
  const autoSplitClip = useCallback(async (clipId) => {
    const cur0 = docRef.current;
    const clip0 = cur0?.clips.find((c) => c.id === clipId);
    if (!cur0 || !clip0 || clip0.kind === 'midi' || !clip0.audioUrl) return null;
    try {
      let buffer = peekBuffer(clip0.audioUrl);
      if (!buffer) buffer = await loadAudioBuffer(clip0.audioUrl);
      if (!buffer) throw new Error('Could not load this clip’s audio.');
      const channels = [];
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));
      const cur = docRef.current;
      const clip = cur?.clips.find((c) => c.id === clipId);
      if (!cur || !clip) return null;
      const bpmAtClip = bpmAtTime(cur, clip.start) || cur.bpm || 92;
      const rate = clipStretchRate(clip, bpmAtClip);
      const srcStart = Math.max(0, Number(clip.offset) || 0);
      const srcEnd = Math.min(buffer.duration, srcStart + clip.duration * rate);
      const onsets = detectOnsets(channels, buffer.sampleRate, { start: srcStart, end: srcEnd, sensitivity: 1.0, minGap: 0.12 });
      const minGapTl = Math.max(MIN_CLIP, 0.12);
      const points = [];
      for (const o of onsets) {
        const tl = clip.start + (o - srcStart) / rate;
        if (tl < clip.start + minGapTl || tl > clip.start + clip.duration - minGapTl) continue;
        if (points.length && tl - points[points.length - 1].tl < minGapTl) continue;
        points.push({ tl, src: o });
      }
      if (!points.length) {
        toast('Auto Split found no clear transients inside this clip — trim it tighter or split manually at the playhead.', 'info');
        return null;
      }
      if (cur.clips.length + points.length > MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return null; }
      const parts = [];
      const cuts = [
        ...points.map((p) => ({ tl: p.tl })),
        { tl: clip.start + clip.duration },
      ];
      let prevTl = clip.start;
      for (const cut of cuts) {
        const len = round3(cut.tl - prevTl);
        if (len < MIN_CLIP) continue;
        parts.push({
          ...clip, ...(parts.length === 0 ? {} : { id: uid('clip') }),
          name: `${clip.name} ${parts.length + 1}`.slice(0, 60),
          start: round3(prevTl), offset: round3(clip.offset + (prevTl - clip.start) * rate), duration: len,
        });
        prevTl = cut.tl;
      }
      if (parts.length < 2) { toast('Auto Split could not find a clean cut point inside this clip.', 'info'); return null; }
      // Fades stay at the outer edges of the original clip: fade-in on the first piece, fade-out on the last.
      parts.forEach((part, idx) => {
        part.fadeIn = round3(Math.min(idx === 0 ? (Number(clip.fadeIn) || 0) : 0, part.duration));
        part.fadeOut = round3(Math.min(idx === parts.length - 1 ? (Number(clip.fadeOut) || 0) : 0, part.duration - part.fadeIn));
      });
      const created = parts.slice(1);
      runEdit((c) => (c.clips.some((x) => x.id === clipId)
        ? { ...c, clips: [...c.clips.map((x) => (x.id === clipId ? parts[0] : x)), ...created] }
        : c));
      setSelectedClipId(created[0]?.id || parts[0].id);
      setSelectedTrackId(parts[0].trackId);
      toast(`Auto Split cut “${clip.name}” into ${parts.length} clips on detected transients`, 'success');
      return parts;
    } catch (err) {
      toast(err?.message || 'Could not analyze this clip for splitting.', 'error');
      return null;
    }
  }, [runEdit, toast]);

  /** Render a built-in loop, upload it and drop a follow-tempo clip on a "Loops" track. */
  const insertLoop = useCallback(async (loopId, { startAt = null } = {}) => {
    const cur = docRef.current;
    if (!cur) return null;
    if (cur.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return null; }
    const def = getLoop(loopId);
    if (!def) return null;
    try {
      try { await resumeAudio(); } catch { /* decoding works while suspended */ }
      const r = renderLoopWav(loopId);
      const blob = new Blob([r.bytes], { type: 'audio/wav' });
      const uploaded = await uploadAudioBlob(blob, { filename: `${def.id}.wav`, duration: r.duration, kind: 'clip' });
      let buffer = null;
      try { buffer = await decodeBlob(blob); cacheBuffer(uploaded.url, buffer); } catch { /* peaks stay empty */ }
      const fresh = docRef.current || cur;
      if (fresh.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return null; }
      const start = round3(Math.max(0, startAt == null ? playheadRef.current : Number(startAt) || 0));
      const bpmNow = bpmAtTime(fresh, start) || fresh.bpm || 92;
      const origBpm = def.bpm || Math.round(bpmNow);
      // Clip length at the project's tempo so the loop still fills its original bars.
      const duration = round3(Math.max(MIN_CLIP, r.duration * (origBpm / (bpmNow || origBpm))));
      let tracks = fresh.tracks;
      let track = tracks.find((t) => t.type !== 'instrument' && t.name.toLowerCase() === 'loops');
      if (!track) {
        if (tracks.length >= MAX_TRACKS) { toast(`All ${MAX_TRACKS} tracks are in use.`, 'error'); return null; }
        track = makeTrack(fresh, 'Loops');
        tracks = [...tracks, track];
      }
      const clip = {
        id: uid('clip'), trackId: track.id, name: def.name, audioUrl: uploaded.url, start, offset: 0,
        duration, sourceDuration: round3(r.duration), peaks: buffer ? computePeaks(buffer, 380) : [],
        kind: 'loop', gain: 1, timeStretch: 1, pitchShift: 0, followTempo: true, origBpm,
      };
      const next = { ...fresh, tracks, clips: [...fresh.clips, clip] };
      pushHistory();
      docRef.current = next;
      setDoc(next);
      setSelectedClipId(clip.id);
      setSelectedTrackId(track.id);
      toast(`Added “${def.name}” loop (${def.genre} · ${def.bpm} BPM) — it follows your project tempo`, 'success');
      return clip;
    } catch (err) {
      toast(err?.message || 'Could not add that loop.', 'error');
      return null;
    }
  }, [playheadRef, pushHistory, toast]);

  /** Import a Standard MIDI File: one instrument track + clip per MIDI track with notes. */
  const importMidiFile = useCallback(async (file, { startAt = null } = {}) => {
    const cur = docRef.current;
    if (!cur) return null;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseMidi(bytes, { fallbackBpm: cur.bpm });
      const withNotes = (parsed.tracks || []).filter((t) => t.notes?.length);
      if (!withNotes.length) { toast('That MIDI file has no notes to import.', 'info'); return null; }
      if (cur.clips.length + withNotes.length > MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return null; }
      if (cur.tracks.length + withNotes.length > MAX_TRACKS) { toast(`A project can have up to ${MAX_TRACKS} tracks.`, 'info'); return null; }
      const base = round3(Math.max(0, startAt == null ? playheadRef.current : Number(startAt) || 0));
      const fileBpm = parsed.bpm > 0 ? parsed.bpm : cur.bpm;
      const timeScale = fileBpm / (cur.bpm || 92);
      const ins = getInstrument(DEFAULT_INSTRUMENT_ID);
      const newTracks = [];
      const newClips = [];
      for (let i = 0; i < withNotes.length; i++) {
        const tr = withNotes[i];
        const track = makeInstrumentTrack({ ...cur, tracks: [...cur.tracks, ...newTracks] }, ins.id);
        if (tr.name) track.name = String(tr.name).trim().slice(0, 40) || track.name;
        const scaled = tr.notes.map((n) => ({
          midi: n.midi, velocity: n.velocity,
          start: (Number(n.start) || 0) * timeScale,
          duration: Math.max(0.03, (Number(n.duration) || 0.1) * timeScale),
        }));
        let end = 0;
        for (const n of scaled) end = Math.max(end, n.start + n.duration);
        const duration = round3(Math.max(MIN_CLIP, end + 0.05));
        const notes = normalizeMidiNotes(scaled, duration);
        newTracks.push(track);
        newClips.push({
          id: uid('clip'), trackId: track.id, name: `${tr.name || `MIDI ${i + 1}`} clip`.slice(0, 60),
          kind: 'midi', start: base, duration, notes,
        });
      }
      const next = { ...cur, tracks: [...cur.tracks, ...newTracks], clips: [...cur.clips, ...newClips] };
      pushHistory();
      docRef.current = next;
      setDoc(next);
      setSelectedTrackId(newTracks[newTracks.length - 1].id);
      setSelectedClipId(newClips[newClips.length - 1].id);
      const totalNotes = newClips.reduce((a, c) => a + c.notes.length, 0);
      toast(`Imported ${newClips.length} MIDI track${newClips.length === 1 ? '' : 's'} (${totalNotes} notes) from “${file.name}”`, 'success');
      return newClips;
    } catch (err) {
      toast(err?.message || 'Could not read that MIDI file.', 'error');
      return null;
    }
  }, [playheadRef, pushHistory, toast]);

  /** Export every MIDI clip as a Standard MIDI File (.mid). */
  const exportMidiFile = useCallback(() => {
    const cur = docRef.current;
    if (!cur) return false;
    const midiClips = cur.clips.filter((c) => c.kind === 'midi' && c.notes?.length);
    if (!midiClips.length) { toast('No MIDI notes to export yet.', 'info'); return false; }
    const tracks = cur.tracks.filter((t) => midiClips.some((c) => c.trackId === t.id)).map((t, i) => ({
      name: t.name, channel: i % 16,
      notes: midiClips.filter((c) => c.trackId === t.id).flatMap((c) => c.notes.map((n) => ({
        midi: n.midi, start: c.start + n.start, duration: n.duration, velocity: n.velocity,
      }))),
    }));
    const bytes = encodeMidi({ tracks, bpm: cur.bpm, timeSignature: cur.timeSignature, name: cur.title });
    downloadBlob(new Blob([bytes], { type: 'audio/midi' }), `${safeFileName(cur.title, 'bandcraft')}.mid`);
    toast('MIDI file exported (.mid)', 'success');
    return true;
  }, [toast]);

  /* ------------------------------------------------------------------ */
  /* Import audio files                                                  */
  /* ------------------------------------------------------------------ */

  const handleImportFiles = useCallback(async (files, { trackId = null, startAt = null, rejected = 0 } = {}) => {
    const list = Array.from(files || []);
    if (importingRef.current) { toast('An import is already underway — hold on a moment.', 'info'); return; }
    if (rejected > 0 && list.length === 0) {
      toast('Those files are not audio. Use WAV, MP3, M4A, OGG, WebM, AAC or FLAC.', 'error');
      return;
    }
    if (!list.length) return;
    const cur = docRef.current;
    if (!cur) return;
    if (cur.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return; }

    importingRef.current = true;
    setImporting(true);
    try { await resumeAudio(); } catch { /* decoding still works while suspended */ }

    let cursor = startAt !== null && startAt !== undefined && Number.isFinite(Number(startAt))
      ? Math.max(0, Number(startAt))
      : playheadRef.current;
    let targetTrackId = trackId || selectedTrackIdRef.current;
    let nextDoc = cur;
    let added = 0; let failed = 0; let lastError = ''; let lastName = '';
    let lastClipId = null;

    for (const file of list) {
      if (nextDoc.clips.length >= MAX_CLIPS) { lastError = 'Clip limit reached'; break; }
      try {
        if (file.size > 80 * 1024 * 1024) throw new Error(`“${file.name}” is larger than 80 MB.`);
        const buffer = await decodeBlob(file);
        if (!buffer || buffer.length < 128) throw new Error(`“${file.name}” has no usable audio.`);

        let tracks = nextDoc.tracks;
        let track = tracks.find((t) => t.id === targetTrackId && t.type !== 'instrument');
        if (!track) {
          if (tracks.length >= MAX_TRACKS) throw new Error(`Track limit of ${MAX_TRACKS} reached`);
          const base = tracks.length === 0 ? 'Audio' : `Audio ${tracks.length + 1}`;
          track = makeTrack({ ...nextDoc, tracks }, base);
          tracks = [...tracks, track];
          targetTrackId = track.id;
        }

        const mime = pickUploadMime(file);
        let blob, filename;
        if (mime.supported) {
          blob = file.type === mime.type ? file : new Blob([file], { type: mime.type });
          filename = `${safeFileName(file.name, 'audio')}.${mime.ext}`;
        } else {
          blob = bufferToWavBlob(buffer);
          filename = `${safeFileName(file.name, 'audio')}.wav`;
        }
        const uploaded = await uploadAudioBlob(blob, { filename, duration: buffer.duration, kind: 'clip' });
        cacheBuffer(uploaded.url, buffer);

        const clipName = (safeFileName(file.name, 'Audio clip') || 'Audio clip').slice(0, 60);
        const clip = {
          id: uid('clip'), trackId: track.id, name: clipName, audioUrl: uploaded.url,
          start: round3(Math.max(0, cursor)), offset: 0, duration: round3(buffer.duration),
          sourceDuration: round3(buffer.duration), peaks: computePeaks(buffer, 380), kind: 'file',
        };
        nextDoc = { ...nextDoc, tracks, clips: [...nextDoc.clips, clip] };
        cursor = clip.start + clip.duration;
        added += 1; lastClipId = clip.id; lastName = clipName;
      } catch (err) {
        failed += 1;
        lastError = err?.message || 'Could not import that file.';
      }
    }

    if (added > 0) {
      pushHistory();
      docRef.current = nextDoc;
      setDoc(nextDoc);
      if (lastClipId) setSelectedClipId(lastClipId);
      if (targetTrackId) setSelectedTrackId(targetTrackId);
      toast(added === 1 ? `Added “${lastName}” to the timeline` : `Imported ${added} audio clips to the timeline`, 'success');
    }
    if (failed > 0) toast(`${failed} file${failed === 1 ? ' was' : 's were'} skipped${lastError ? ` — ${lastError}` : ''}`, 'error');
    importingRef.current = false;
    setImporting(false);
  }, [playheadRef, pushHistory, toast]);

  const handleDropFiles = useCallback((files, info = {}) => {
    handleImportFiles(files, info);
  }, [handleImportFiles]);

  /* ------------------------------------------------------------------ */
  /* Beat Maker / Record                                                 */
  /* ------------------------------------------------------------------ */

  const handleAddBeat = useCallback(async ({ pattern, buffer }) => {
    const cur = docRef.current;
    if (!cur) throw new Error('Project is still loading.');
    if (cur.clips.length >= MAX_CLIPS) throw new Error('This project has reached its clip limit.');
    const kit = getKit(pattern.kitId);
    const blob = bufferToWavBlob(buffer);
    const filename = `${kit.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${cur.bpm}bpm-${Date.now().toString(36)}.wav`;
    const uploaded = await uploadAudioBlob(blob, { filename, duration: buffer.duration, kind: 'clip' });
    cacheBuffer(uploaded.url, buffer);
    const peaks = computePeaks(buffer, 380);

    const fresh = docRef.current || cur;
    if (fresh.clips.length >= MAX_CLIPS) throw new Error('This project has reached its clip limit.');
    const wantedName = `${kit.name} Beat`;
    let tracks = fresh.tracks;
    let track = tracks.find((t) => t.type !== 'instrument' && t.name.toLowerCase() === wantedName.toLowerCase());
    if (!track) {
      if (tracks.length >= MAX_TRACKS) {
        track = tracks.find((t) => t.id === selectedTrackIdRef.current && t.type !== 'instrument')
          || tracks.find((t) => t.type !== 'instrument');
      } else {
        track = makeTrack(fresh, wantedName);
        tracks = [...tracks, track];
      }
    }
    if (!track) throw new Error('Add an audio track before adding a beat.');

    const step = gridStepDur(fresh.bpm || 92, pattern.grid || '16');
    const startAt = snapTime(playheadRef.current, step);
    // The rendered buffer carries a short reverb/delay tail; the clip itself spans
    // exactly the musical bars so copies line up on the grid. The tail stays in the
    // source and can be revealed by dragging the clip's right trim edge.
    const loopDur = round3(patternTotalSteps(pattern) * step);
    const gridLabel = pattern.grid && pattern.grid !== '16' ? ` · ${pattern.grid === '8' ? '1/8' : pattern.grid === '8t' ? '1/8T' : '1/16T'}` : '';
    const clip = {
      id: uid('clip'), trackId: track.id, name: `${kit.name} · ${pattern.bars} bar${pattern.bars > 1 ? 's' : ''}${gridLabel}`,
      audioUrl: uploaded.url, start: round3(startAt), offset: 0, duration: loopDur,
      sourceDuration: round3(Math.max(loopDur, buffer.duration)), peaks, kind: 'beat',
    };
    const next = { ...fresh, tracks, clips: [...fresh.clips, clip] };
    pushHistory();
    docRef.current = next;
    setDoc(next);
    setSelectedClipId(clip.id);
    setSelectedTrackId(track.id);
    setPlayhead(clip.start + clip.duration);
    toast(`Added a ${kit.name} beat to “${track.name}”`, 'success');
  }, [playheadRef, pushHistory, setPlayhead, toast]);

  const handleRecorded = useCallback(async ({ blob, buffer, mime, startAt }) => {
    const cur = docRef.current;
    if (!cur) return;
    if (cur.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return; }
    try {
      const type = normalizeAudioMime(mime);
      const ext = AUDIO_UPLOAD_MIME[type];
      const uploadBlob = ext ? (blob.type === type ? blob : new Blob([blob], { type })) : bufferToWavBlob(buffer);
      const filename = `take-${Date.now().toString(36)}.${ext || 'wav'}`;
      const uploaded = await uploadAudioBlob(uploadBlob, { filename, duration: buffer.duration, kind: 'clip' });
      cacheBuffer(uploaded.url, buffer);

      const fresh = docRef.current || cur;
      if (fresh.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return; }
      let tracks = fresh.tracks;
      let track = tracks.find((t) => t.id === selectedTrackIdRef.current && t.type !== 'instrument');
      if (!track) {
        if (tracks.length >= MAX_TRACKS) { toast(`All ${MAX_TRACKS} tracks are in use — delete a track before recording.`, 'error'); return; }
        const name = tracks.some((t) => /mic|vocal|voice/i.test(t.name)) ? `Mic take ${tracks.length + 1}` : 'Mic take';
        track = makeTrack(fresh, name);
        track.volume = 0.9;
        tracks = [...tracks, track];
      }
      const takeNo = fresh.clips.filter((c) => c.kind === 'vocal').length + 1;
      const clip = {
        id: uid('clip'), trackId: track.id, name: `Take ${takeNo}`, audioUrl: uploaded.url,
        start: round3(Math.max(0, Number(startAt) || 0)), offset: 0, duration: round3(buffer.duration),
        sourceDuration: round3(buffer.duration), peaks: computePeaks(buffer, 380), kind: 'vocal',
      };
      const next = { ...fresh, tracks, clips: [...fresh.clips, clip] };
      pushHistory();
      docRef.current = next;
      setDoc(next);
      setSelectedClipId(clip.id);
      setSelectedTrackId(track.id);
      setPlayhead(clip.start + clip.duration);
      toast(`Recording saved as Take ${takeNo} on “${track.name}”`, 'success');
    } catch (err) {
      toast(err?.message || 'Could not save the recording to your project.', 'error');
    }
  }, [playheadRef, pushHistory, setPlayhead, toast]);

  /* ------------------------------------------------------------------ */
  /* MIDI recording (Virtual Instruments → timeline)                     */
  /* ------------------------------------------------------------------ */

  const startMidiRecord = useCallback(async (trackId) => {
    const cur = docRef.current;
    if (!cur) return false;
    if (midiRecordingRef.current) return true;
    let track = cur.tracks.find((t) => t.id === (trackId || selectedTrackIdRef.current));
    if (!track || track.type !== 'instrument') track = cur.tracks.find((t) => t.type === 'instrument');
    if (!track) {
      toast('Add an Instrument track first (Instruments → + New Track).', 'info');
      return false;
    }
    setSelectedTrackId(track.id);
    if (!playingRef.current) {
      await transportPlay(playheadRef.current, {
        minEnd: Math.max(120, playheadRef.current + 600),
        allowSilent: true,
      });
    }
    if (!playingRef.current) return false;
    const startAt = Math.max(0, getPosition());
    midiRecRef.current = { trackId: track.id, startAt, notes: [], active: new Map() };
    midiRecordingRef.current = true;
    setMidiRecording(true);
    setMidiRecordStartAt(startAt);
    return true;
  }, [getPosition, playingRef, toast, transportPlay]);

  const finishMidiRecord = useCallback(() => {
    const rec = midiRecRef.current;
    if (!rec) return null;
    midiRecRef.current = null;
    midiRecordingRef.current = false;
    setMidiRecording(false);
    const nowPos = getPosition();
    for (const a of rec.active.values()) {
      rec.notes.push({
        id: uid('note'), midi: a.midi, start: round3(Math.max(0, a.start)),
        duration: round3(Math.max(0.08, Math.min(32, nowPos - rec.startAt - a.start))), velocity: a.velocity,
      });
    }
    rec.active.clear();
    if (playingRef.current) transportPause();
    if (!rec.notes.length) {
      toast('No MIDI notes recorded — play the keys, pads or a MIDI keyboard while recording.', 'info');
      return null;
    }
    const fresh = docRef.current;
    if (!fresh) return null;
    if (fresh.clips.length >= MAX_CLIPS) { toast('This project has reached its clip limit.', 'error'); return null; }
    if (!fresh.tracks.some((t) => t.id === rec.trackId && t.type === 'instrument')) {
      toast('The recording track is no longer available.', 'error');
      return null;
    }
    const raw = normalizeMidiNotes(rec.notes, 1800);
    let maxEnd = 0;
    for (const n of raw) maxEnd = Math.max(maxEnd, n.start + n.duration);
    const duration = Math.max(MIN_CLIP, round3(maxEnd + 0.02));
    const notes = normalizeMidiNotes(raw, duration);
    const clip = {
      id: uid('clip'), trackId: rec.trackId,
      name: `MIDI Recording ${fresh.clips.filter((c) => c.kind === 'midi').length + 1}`,
      kind: 'midi', start: round3(Math.max(0, rec.startAt)), duration, notes,
    };
    const next = { ...fresh, clips: [...fresh.clips, clip] };
    pushHistory();
    docRef.current = next;
    setDoc(next);
    setSelectedClipId(clip.id);
    setSelectedTrackId(rec.trackId);
    toast(`Recorded ${notes.length} MIDI note${notes.length === 1 ? '' : 's'} to “${clip.name}”`, 'success');
    return clip;
  }, [getPosition, playingRef, pushHistory, toast, transportPause]);
  finishMidiRecordRef.current = finishMidiRecord;

  // If playback reaches the timeline end while recording, commit the take.
  useEffect(() => {
    if (!playing && midiRecordingRef.current) finishMidiRecordRef.current?.();
  }, [playing]);

  const midiRecordNoteOn = useCallback((midi, velocity = 0.8) => {
    const rec = midiRecRef.current;
    if (!rec) return null;
    const m = Math.max(0, Math.min(127, Math.round(Number(midi))));
    if (!Number.isFinite(m)) return null;
    const vRaw = Number(velocity);
    const vNum = vRaw <= 1 ? vRaw * 127 : vRaw;
    const vel = Math.round(Math.max(1, Math.min(127, Number.isFinite(vNum) ? vNum : 96)));
    const t = Math.max(0, getPosition() - rec.startAt);
    const token = { key: `${m}:${rec.notes.length}:${rec.active.size}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}` };
    rec.active.set(token.key, { midi: m, start: t, velocity: vel });
    return token;
  }, [getPosition]);

  const midiRecordNoteOff = useCallback((token) => {
    const rec = midiRecRef.current;
    if (!rec || !token?.key) return;
    const a = rec.active.get(token.key);
    if (!a) return;
    rec.active.delete(token.key);
    const t = Math.max(0, getPosition() - rec.startAt);
    rec.notes.push({
      id: uid('note'), midi: a.midi, start: round3(a.start),
      duration: round3(Math.max(0.06, Math.min(32, t - a.start))), velocity: a.velocity,
    });
  }, [getPosition]);

  /* ------------------------------------------------------------------ */
  /* Mixdown + Publish                                                   */
  /* ------------------------------------------------------------------ */

  /** Export one rendered file per audible track (+ master mix) as a ZIP — follows the chosen format/depth/rate. */
  const handleStemsExport = useCallback(async (overrides = {}) => {
    const cur = docRef.current;
    if (!cur || mixingRef.current) return false;
    if (!cur.clips.length) { toast('Add some audio to the timeline before exporting stems.', 'error'); return false; }
    mixingRef.current = true;
    setMixing(true);
    try {
      try { await resumeAudio(); } catch { /* offline render */ }
      const opts = resolveExportOptions(cur.settings, { ...(overrides || {}), stems: false });
      const baseOpts = {
        bpm: cur.bpm, resolveBuffer: loadAudioBuffer, timeSignature: cur.timeSignature, tempoMap: cur.tempoMap,
        masterEffects: cur.masterEffects, buses: cur.buses, groups: cur.groups, settings: cur.settings,
      };
      const anySolo = cur.tracks.some((t) => t.solo && !t.muted);
      const mutedGroups = new Set((cur.groups || []).filter((g) => g.muted).map((g) => g.id));
      const audible = cur.tracks.filter((t) => !t.muted && !(t.groupId && mutedGroups.has(t.groupId)) && (!anySolo || t.solo));
      const stemFiles = [];
      let count = 0; let skipped = 0;
      try {
        const full = await renderMix(cur.tracks, cur.clips, { ...baseOpts, sampleRate: opts.sampleRate });
        const enc = encodeMixBuffer(full.buffer, opts);
        stemFiles.push({ name: '00-Master', ext: enc.ext, bytes: enc.bytes });
      } catch (err) { console.warn('[stems] master render failed', err); }
      for (let i = 0; i < audible.length; i++) {
        const track = audible[i];
        if (!cur.clips.some((c) => c.trackId === track.id)) { skipped += 1; continue; }
        try {
          const mix = await renderMix(cur.tracks, cur.clips, {
            ...baseOpts, masterEffects: [], sampleRate: opts.sampleRate, onlyTrackIds: new Set([track.id]), ignoreMute: true,
          });
          const enc = encodeMixBuffer(mix.buffer, opts);
          stemFiles.push({ name: `${String(i + 1).padStart(2, '0')}-${track.name}`, ext: enc.ext, bytes: enc.bytes });
          count += 1;
        } catch (err) { skipped += 1; console.warn('[stems] skipped', track.name, err); }
      }
      if (!stemFiles.length) throw new Error('No audible tracks could be rendered for stems.');
      const zip = buildStemsZip(stemFiles);
      const filename = `${safeFileName(cur.title, 'bandcraft')} - Stems.zip`;
      downloadBlob(new Blob([zip], { type: 'application/zip' }), filename);
      toast(`Stems exported: ${filename} — master + ${count} track stem${count === 1 ? '' : 's'} (${exportLabel(opts)})${skipped ? `, ${skipped} skipped` : ''}`, 'success');
      return true;
    } catch (err) {
      toast(err?.message || 'Could not render stems.', 'error');
      return false;
    } finally {
      mixingRef.current = false;
      setMixing(false);
    }
  }, [toast]);

  /**
   * Render the full project (audio + MIDI instruments, AutoPitch, effects, buses,
   * automation, LFOs, tempo map) and download it in the selected format:
   * WAV (16/24/32-bit PCM or 32/64-bit float), 16-bit AIFF or 16/24-bit FLAC,
   * at 44.1 / 48 / 96 / 192 kHz.
   */
  const handleMixdown = useCallback(async (overrides = {}) => {
    const cur = docRef.current;
    if (!cur || mixingRef.current) return null;
    if (!cur.clips.length) { toast('Add some audio to the timeline before mixing down.', 'error'); return null; }
    if (overrides && overrides.stems) return handleStemsExport(overrides);
    mixingRef.current = true;
    setMixing(true);
    try {
      try { await resumeAudio(); } catch { /* offline render does not need resumed context */ }
      const opts = resolveExportOptions(cur.settings, overrides);
      const mix = await renderMix(cur.tracks, cur.clips, {
        bpm: cur.bpm, resolveBuffer: loadAudioBuffer, timeSignature: cur.timeSignature, tempoMap: cur.tempoMap,
        masterEffects: cur.masterEffects, buses: cur.buses, groups: cur.groups, settings: cur.settings, sampleRate: opts.sampleRate,
      });
      const enc = encodeMixBuffer(mix.buffer, opts);
      const filename = `${safeFileName(cur.title, 'bandcraft-mix')} - Mix.${enc.ext}`;
      downloadBlob(enc.blob, filename);
      toast(`Mixdown exported as “${filename}” (${enc.label} · ${(enc.blob.size / 1048576).toFixed(1)} MB)`, 'success');
      return enc.options;
    } catch (err) {
      toast(err?.message || 'Could not render the mix. Check your clips and try again.', 'error');
      return null;
    } finally {
      mixingRef.current = false;
      setMixing(false);
    }
  }, [handleStemsExport, toast]);

  /** Bundle the project document + every uploaded audio file into a .bcproj ZIP. */
  const exportProject = useCallback(async () => {
    const cur = docRef.current;
    if (!cur) return false;
    try {
      const audioFiles = await fetchProjectAudio(cur);
      const { zip } = buildProjectBundle({ title: cur.title, data: docData(cur) }, audioFiles);
      const filename = `${safeFileName(cur.title, 'bandcraft-project')}.bcproj`;
      downloadBlob(new Blob([zip], { type: 'application/zip' }), filename);
      toast(`Project exported as “${filename}” — ${audioFiles.length} audio file${audioFiles.length === 1 ? '' : 's'} bundled`, 'success');
      return true;
    } catch (err) {
      toast(err?.message || 'Could not export the project file.', 'error');
      return false;
    }
  }, [toast]);

  /** Import a .bcproj bundle (or a legacy .blproj export): re-upload its audio, remap clip URLs and replace the project (undoable). */
  const importProjectFile = useCallback(async (file) => {
    const cur = docRef.current;
    if (!cur || !file) return false;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const bundle = parseProjectBundle(bytes);
      const urlMap = new Map();
      let uploadedCount = 0;
      for (const asset of bundle.assets || []) {
        try {
          const name = String(asset.name || 'audio.wav').split('/').pop() || 'audio.wav';
          const blob = new Blob([asset.data], { type: 'application/octet-stream' });
          const up = await uploadAudioBlob(blob, { filename: name, duration: 0, kind: 'clip' });
          urlMap.set(asset.url, up.url);
          uploadedCount += 1;
        } catch { /* skip unreadable asset */ }
      }
      const remapped = remapProjectAudio(bundle.data, urlMap);
      const normalized = normalizeDoc(remapped);
      const next = { ...normalized, title: String(bundle.title || file.name || 'Imported project').slice(0, 80) };
      const applied = runEdit(() => next);
      if (!applied) return false;
      setSelectedClipId(null);
      setSelectedTrackId(next.tracks[0]?.id || null);
      setProjectInfo((pi) => ({ ...pi, forkedFrom: null, forkedFromTrack: null }));
      const missing = ((bundle.assets || []).length === 0 && next.clips.some((c) => c.kind !== 'midi')) ? 0 : 0;
      void missing;
      toast(`Imported project “${next.title}” — ${next.tracks.length} track${next.tracks.length === 1 ? '' : 's'}, ${next.clips.length} clip${next.clips.length === 1 ? '' : 's'}, ${uploadedCount} audio file${uploadedCount === 1 ? '' : 's'}`, 'success');
      return true;
    } catch (err) {
      toast(err?.message || 'Could not import that project file.', 'error');
      return false;
    }
  }, [runEdit, toast]);

  /** Parse a SoundFont 2 (.sf2) bank, upload it and attach its presets to the project. */
  const attachSoundfont = useCallback(async (file) => {
    if (!file) return null;
    const cur = docRef.current;
    if (!cur) return null;
    if ((cur.soundfonts || []).length >= 24) { toast('Up to 24 SoundFonts per project.', 'info'); return null; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length < 12 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'RIFF') {
        throw new Error('That file is not a SoundFont 2 (.sf2) bank.');
      }
      const filename = `${safeFileName(file.name, 'soundfont')}.sf2`;
      const uploaded = await uploadBinary('/soundfonts', new Blob([bytes], { type: 'application/octet-stream' }), {
        'X-File-Name': encodeURIComponent(filename),
      });
      const asset = await registerSoundfontFile(file.name || filename, bytes, uploaded.url, { id: uploaded.id });
      runEdit((c) => {
        const entry = {
          id: asset.id, name: asset.name, url: uploaded.url, builtin: false,
          presets: asset.presets.map((p, i) => ({
            index: i, name: p.name, bank: p.bank || 0, program: p.program || 0, zoneCount: p.zoneCount || p.zones?.length || 0,
          })),
        };
        return { ...c, soundfonts: normalizeSoundfonts([...(c.soundfonts || []).filter((sf) => sf.id !== asset.id), entry]) };
      });
      toast(`Added SoundFont “${asset.name}” — ${asset.presets.length} playable preset${asset.presets.length === 1 ? '' : 's'}`, 'success');
      return asset;
    } catch (err) {
      toast(err?.message || 'Could not read that SoundFont file.', 'error');
      return null;
    }
  }, [runEdit, toast]);

  const removeSoundfont = useCallback((assetId) => {
    if (!assetId || assetId === 'builtin-essentials') return;
    const cur = docRef.current;
    const asset = (cur?.soundfonts || []).find((sf) => sf.id === assetId);
    if (!cur || !asset) return;
    const ins = getInstrument(DEFAULT_INSTRUMENT_ID);
    let reassigned = 0;
    runEdit((c) => {
      const tracks = (c.tracks || []).map((t) => {
        const sf = parseSoundfontInstrumentId(t.instrument?.id);
        if (!sf || sf.assetId !== assetId) return t;
        reassigned += 1;
        return { ...t, instrument: { id: ins.id, controls: normalizeInstrumentControls(ins.controls, DEFAULT_CONTROLS) } };
      });
      return { ...c, tracks, soundfonts: normalizeSoundfonts((c.soundfonts || []).filter((sf) => sf.id !== assetId)) };
    });
    try { unregisterSoundfont(assetId); } catch { /* noop */ }
    toast(reassigned
      ? `Removed “${asset.name}” — ${reassigned} track${reassigned === 1 ? '' : 's'} switched back to ${ins.name}`
      : `Removed SoundFont “${asset.name}”`, 'info');
  }, [runEdit, toast]);

  const handlePublish = useCallback(async (meta, onStage) => {
    const cur = docRef.current;
    if (!cur) throw new Error('The project is still loading.');
    if (!cur.clips.length) throw new Error('Add audio clips to the timeline before publishing.');
    onStage?.('Saving project');
    await api(`/projects/${projectId}`, { method: 'PATCH', body: savePayload(cur) });
    lastSavedRef.current = serializeSave(cur);
    setSaveState('saved'); setLastSavedAt(Date.now());

    onStage?.('Rendering mix');
    const mix = await renderMix(cur.tracks, cur.clips, {
      bpm: cur.bpm, resolveBuffer: loadAudioBuffer, timeSignature: cur.timeSignature, tempoMap: cur.tempoMap,
      masterEffects: cur.masterEffects, buses: cur.buses, groups: cur.groups, settings: cur.settings, sampleRate: 44100,
    });
    const enc = encodeMixBuffer(mix.buffer, { format: 'wav', bitDepth: 24, sampleRate: 44100 });

    onStage?.('Uploading master');
    const up = await uploadAudioBlob(enc.blob, {
      filename: `${safeFileName(meta.title, 'track')}-master.wav`,
      duration: Math.max(0.1, round3(mix.duration)),
      kind: 'mix',
    });

    onStage?.('Publishing');
    const d = await api('/tracks', {
      method: 'POST',
      body: {
        projectId, audioUrl: up.url, duration: Math.max(0.1, round3(mix.duration)),
        title: meta.title, description: meta.description || '', genre: meta.genre, tags: meta.tags || [],
        coverColor: meta.coverColor,
      },
    });
    setProjectInfo((pi) => ({
      ...pi,
      publishedTrack: { id: d.track.id, title: d.track.title, plays: d.track.plays || 0, likesCount: d.track.likesCount || 0 },
    }));
    // Adopt the release title as the project title when the project is still untitled.
    const latest = docRef.current;
    if (latest && (!latest.title.trim() || latest.title === 'Untitled project')) {
      const renamed = { ...latest, title: meta.title };
      docRef.current = renamed;
      setDoc(renamed);
    }
    return d;
  }, [projectId]);

  /* ------------------------------------------------------------------ */
  /* Transport wrappers (finish MIDI recording first)                    */
  /* ------------------------------------------------------------------ */

  const toggle = useCallback(() => {
    if (midiRecordingRef.current) { finishMidiRecord(); return; }
    transportToggle();
  }, [finishMidiRecord, transportToggle]);

  const pause = useCallback(() => {
    if (midiRecordingRef.current) { finishMidiRecord(); return; }
    transportPause();
    flushFlayrInputs();
  }, [finishMidiRecord, flushFlayrInputs, transportPause]);

  const stop = useCallback(() => {
    if (midiRecordingRef.current) finishMidiRecord();
    transportStop();
    flushFlayrInputs();
  }, [finishMidiRecord, flushFlayrInputs, transportStop]);

  const seek = useCallback((t) => {
    if (midiRecordingRef.current) finishMidiRecord();
    transportSeek(t);
    flushFlayrInputs();
  }, [finishMidiRecord, flushFlayrInputs, transportSeek]);

  /* ------------------------------------------------------------------ */
  /* Modal openers                                                       */
  /* ------------------------------------------------------------------ */

  const openBeat = useCallback(() => { pause(); setBeatOpen(true); }, [pause]);
  const openRecord = useCallback(() => {
    pause();
    setRecordStartAt(playheadRef.current);
    setRecordOpen(true);
  }, [pause, playheadRef]);
  const openPublish = useCallback(() => { setPublishOpen(true); }, []);

  const reload = useCallback(() => {
    // Re-run the load by reloading the page state through the API (simple + reliable).
    setLoading(true); setLoadError(''); setNotFound(false);
    api(`/projects/${projectId}`).then((d) => {
      const p = d.project;
      const loaded = { ...normalizeDoc(p.data || {}), title: String(p.title || 'Untitled project').slice(0, 80) };
      lastSavedRef.current = serializeSave(loaded);
      docRef.current = loaded;
      setDoc(loaded);
      setSelectedTrackId(loaded.tracks[0]?.id || null);
      setSelectedClipId(null);
      setProjectInfo({ publishedTrack: p.publishedTrack ? { ...p.publishedTrack } : null, forkedFrom: p.forkedFrom || null, forkedFromTrack: null });
      loadedRef.current = true;
      setLoading(false);
      setSaveState('saved');
    }).catch((err) => {
      setLoading(false);
      if (err?.status === 404) setNotFound(true); else setLoadError(err?.message || 'Could not load this project.');
    });
  }, [projectId]);

  const selectedClip = doc && selectedClipId ? doc.clips.find((c) => c.id === selectedClipId) || null : null;
  const contentEnd = doc ? docContentEnd(doc) : 0;

  return {
    doc, loading, loadError, notFound, importing, mixing, saveState, lastSavedAt,
    projectInfo, selectedClipId, selectedTrackId, selectedClip, contentEnd,
    beatOpen, setBeatOpen, recordOpen, setRecordOpen, publishOpen, setPublishOpen, recordStartAt,
    playing, playhead, toggle, pause, stop, seek, setPlayhead, play: transportPlay, getPosition,
    midiRecording, midiRecordStartAt, startMidiRecord, finishMidiRecord, midiRecordNoteOn, midiRecordNoteOff,
    canUndo, canRedo, undo, redo, saveNow,
    zoom, zoomIndex, zoomIn, zoomOut,
    bpmDraft, setBpmDraft, commitBpm, nudgeBpm,
    onTitleChange, onTitleBlur, handleManualSave,
    handleSelectClip, handleSelectTrack, deselectClip,
    addTrack, addInstrumentTrack, deleteTrack, renameTrack, toggleMute, toggleSolo, setTrackVolume, commitClip, deleteClip, duplicateClip, splitClip,
    setTrackInstrument, setInstrumentControls, resetInstrumentControls,
    setTrackAutoPitch, detectAutoPitchKey, updateMidiNotes,
    setTrackFlayrTune, subscribeFlayrMeter, getFlayrMeter, getFlayrChain,
    updateClipVocalTune, analyzeClipVocalTune,
    addEffect, applyPreset, removeEffect, toggleEffectBypass, setEffectParam, updateEffect, moveEffect, clearTrackEffects,
    handleDropFiles, handleImportFiles, handleAddBeat, handleRecorded, handleMixdown, handleStemsExport, handlePublish,
    exportProject, importProjectFile, exportMidiFile, importMidiFile,
    setTimeSignature, setTempoPoint, updateTempoPoint, removeTempoPoint,
    addGroup, renameGroup, toggleGroupMute, deleteGroup,
    addBus, updateBus, deleteBus, setTrackPan, setTrackGroup, setTrackOutput, setTrackSend,
    addAutomationLane, setAutomationPoint, setAutomationPointShape, removeAutomationPoint, removeAutomationLane,
    updateSettings, updateClipAudio, normalizeClip, autoSplitClip, insertLoop,
    attachSoundfont, removeSoundfont,
    openBeat, openRecord, openPublish, reload,
  };
}

export { pickClipFields };
