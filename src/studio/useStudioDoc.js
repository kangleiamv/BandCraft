/**
 * Studio project state: loading, history (undo/redo), autosave, audio import/record/beat
 * uploads, mixdown and publishing. UI lives in pages/StudioPage.jsx.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, uploadAudioBlob } from '../api.js';
import { useToast } from '../context/ToastContext.jsx';
import {
  bufferToWavBlob, cacheBuffer, computePeaks, decodeBlob, loadAudioBuffer, peekBuffer, renderMix, resumeAudio,
} from './audio.js';
import { getKit } from './beatmaker.js';
import { PRESETS } from './effectsCatalog.js';
import {
  MAX_EFFECTS_PER_TRACK, makeEffect, normalizeParamValue, paramDef, presetToEffects,
} from './effectsModel.js';
import {
  DEFAULT_CONTROLS, DEFAULT_INSTRUMENT_ID, getInstrument, instrumentExists, normalizeInstrumentControls,
} from './instrumentsCatalog.js';
import {
  defaultAutoPitch, detectKeyFromBuffers, getScale, normalizeAutoPitch,
} from './autopitchCatalog.js';
import {
  AUDIO_NAME_EXT, AUDIO_UPLOAD_MIME, MAX_CLIPS, MAX_TRACKS, MIN_CLIP, ZOOMS, docContentEnd, normalizeAudioMime,
  normalizeDoc, normalizeMidiNotes, round3, safeFileName, savePayload, serializeSave, snapTime, trackColorAt, uid,
} from './model.js';
import { useTransport } from './transport.js';
import { analyzeTuneAudio } from './vocalTuneAnalysis.js';
import { normalizeTuneNotes, normalizeVocalTune } from './vocalTuneCatalog.js';

function snapshot(d) {
  return { title: d.title, bpm: d.bpm, tracks: d.tracks, clips: d.clips };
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
    volume: 0.85, muted: false, solo: false, effects: [], autopitch: defaultAutoPitch(),
  };
}

function makeInstrumentTrack(doc, instrumentId) {
  const ins = getInstrument(instrumentId || DEFAULT_INSTRUMENT_ID);
  const same = doc.tracks.filter((t) => t.type === 'instrument' && t.instrument?.id === ins.id).length;
  const name = (same ? `${ins.name} ${same + 1}` : ins.name).slice(0, 40);
  return {
    id: uid('trk'), name, type: 'instrument', color: trackColorAt(doc.tracks.length),
    volume: 0.85, muted: false, solo: false, effects: [],
    instrument: { id: ins.id, controls: normalizeInstrumentControls(ins.controls, DEFAULT_CONTROLS) },
  };
}

const notesJson = (notes) => JSON.stringify((notes || []).map((n) => [n.id, n.midi, n.start, n.duration, n.velocity]));

function pickClipFields(src) {
  return {
    id: src.id, trackId: src.trackId, name: src.name, audioUrl: src.audioUrl, start: src.start,
    offset: src.offset, duration: src.duration, sourceDuration: src.sourceDuration, peaks: src.peaks, kind: src.kind,
    vocalTune: src.vocalTune,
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
  const midiRecRef = useRef(null);
  const midiRecordingRef = useRef(false);
  const apMaskRef = useRef('');
  const finishMidiRecordRef = useRef(null);

  const onStudioError = useCallback((msg) => toast(msg, 'error'), [toast]);
  const transport = useTransport({ docRef, onError: onStudioError });
  const {
    playing, playhead, toggle: transportToggle, pause: transportPause, stop: transportStop,
    seek: transportSeek, setPlayhead, scheduleReschedule, playingRef, playheadRef,
    refreshEffects, getPosition, play: transportPlay,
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
    if (h.past.length > 60) h.past.shift();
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
      if (pushTo.length > 60) pushTo.shift();
    }
    const restored = { ...next };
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

  // Re-schedule playback when the mix balance or instrument setup changes while playing.
  const mixKey = useMemo(() => (doc ? doc.tracks.map((t) => {
    const inst = t.type === 'instrument'
      ? `${t.instrument?.id || DEFAULT_INSTRUMENT_ID}:${JSON.stringify(t.instrument?.controls || {})}`
      : (t.autopitch?.enabled ? 'ap1' : 'ap0');
    return `${t.id}:${t.muted ? 1 : 0}:${t.solo ? 1 : 0}:${t.volume}:${t.type}:${inst}`;
  }).join('|') : ''), [doc]);
  useEffect(() => {
    if (playingRef.current) scheduleReschedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixKey]);

  // Live effects: push chain changes into the running graph without restarting playback.
  const fxSig = useMemo(() => (doc
    ? `${doc.bpm}|` + doc.tracks.map((t) => (t.effects || []).map((e) => `${e.id}:${e.slug}:${e.bypass ? 1 : 0}:${JSON.stringify(e.params)}`).join(';')).join('|')
    : ''), [doc]);
  useEffect(() => {
    if (playingRef.current) refreshEffects(docRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxSig]);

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

  /* ------------------------------------------------------------------ */
  /* Track effects                                                       */
  /* ------------------------------------------------------------------ */

  const fxLimitToast = useCallback(() => {
    toast(`Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)`, 'info');
  }, [toast]);

  const addEffect = useCallback((trackId, effectSlug, opts = {}) => {
    const entry = makeEffect(effectSlug, opts);
    if (!entry) return false;
    let added = false;
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track) return cur;
      const effects = track.effects || [];
      if (effects.length >= MAX_EFFECTS_PER_TRACK) return cur;
      added = true;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, effects: [...effects, entry] } : t)) };
    });
    if (!added) {
      const track = docRef.current?.tracks.find((t) => t.id === trackId);
      if (track && (track.effects || []).length >= MAX_EFFECTS_PER_TRACK) fxLimitToast();
    }
    return added;
  }, [runEdit, fxLimitToast]);

  /** Append a factory preset's chain (or replace the track chain). */
  const applyPreset = useCallback((trackId, presetSlug, { replace = false } = {}) => {
    const preset = PRESETS[presetSlug];
    const chain = presetToEffects(presetSlug);
    if (!preset || !chain.length) return false;
    let ok = false;
    let blocked = false;
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track) return cur;
      const existing = track.effects || [];
      if (!replace && existing.length + chain.length > MAX_EFFECTS_PER_TRACK) { blocked = true; return cur; }
      ok = true;
      return {
        ...cur,
        tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, effects: replace ? chain : [...existing, ...chain] } : t)),
      };
    });
    if (blocked) { fxLimitToast(); return false; }
    if (ok) {
      toast(`${replace ? 'Replaced chain with' : 'Added'} “${preset.name}” preset (${chain.length} effect${chain.length === 1 ? '' : 's'})`, 'success');
    }
    return ok;
  }, [runEdit, fxLimitToast, toast]);

  const removeEffect = useCallback((trackId, effectId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || !(track.effects || []).some((e) => e.id === effectId)) return cur;
      return {
        ...cur,
        tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, effects: (t.effects || []).filter((e) => e.id !== effectId) } : t)),
      };
    });
  }, [runEdit]);

  const toggleEffectBypass = useCallback((trackId, effectId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || !(track.effects || []).some((e) => e.id === effectId)) return cur;
      return {
        ...cur,
        tracks: cur.tracks.map((t) => (t.id === trackId
          ? { ...t, effects: (t.effects || []).map((e) => (e.id === effectId ? { ...e, bypass: !e.bypass } : e)) }
          : t)),
      };
    });
  }, [runEdit]);

  /** Set one effect parameter (validated + clamped). Consecutive tweaks on the same pedal coalesce into one undo step. */
  const setEffectParam = useCallback((trackId, effectId, paramSlug, value) => {
    const cur0 = docRef.current;
    const fx0 = cur0?.tracks.find((t) => t.id === trackId)?.effects?.find((e) => e.id === effectId);
    if (!fx0) return;
    const d = paramDef(fx0.slug, paramSlug);
    if (!d) return;
    const v = normalizeParamValue(d, value);
    if (fx0.params[paramSlug] === v) return;
    const key = `${trackId}:${effectId}`;
    const now = Date.now();
    const last = lastFxPushRef.current;
    if (last.key === key && now - last.t < 950) {
      last.t = now;
    } else {
      pushHistory();
      lastFxPushRef.current = { key, t: now };
    }
    patchDocLive((cur) => ({
      ...cur,
      tracks: cur.tracks.map((t) => (t.id !== trackId ? t : {
        ...t,
        effects: (t.effects || []).map((e) => (e.id === effectId ? { ...e, params: { ...e.params, [paramSlug]: v } } : e)),
      })),
    }));
  }, [patchDocLive, pushHistory]);

  /** Move an effect inside the chain (drag reorder or accessible up/down buttons). */
  const moveEffect = useCallback((trackId, from, to) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track) return cur;
      const effects = track.effects || [];
      if (from === to || from < 0 || to < 0 || from >= effects.length || to >= effects.length) return cur;
      const next = effects.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, effects: next } : t)) };
    });
  }, [runEdit]);

  const clearTrackEffects = useCallback((trackId) => {
    runEdit((cur) => {
      const track = cur.tracks.find((t) => t.id === trackId);
      if (!track || !(track.effects || []).length) return cur;
      return { ...cur, tracks: cur.tracks.map((t) => (t.id === trackId ? { ...t, effects: [] } : t)) };
    });
  }, [runEdit]);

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
    const bpm = Math.round(Math.min(240, Math.max(40, Number(value) || 92)));
    runEdit((cur) => (cur.bpm === bpm ? cur : { ...cur, bpm }));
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
      if (patch.trackId !== undefined && patch.trackId !== clip.trackId) {
        const target = cur.tracks.find((t) => t.id === patch.trackId);
        const compatible = target && ((isMidi && target.type === 'instrument') || (!isMidi && target.type !== 'instrument'));
        if (compatible) next.trackId = patch.trackId;
      }
      const changed = isMidi
        ? next.start !== clip.start || next.duration !== clip.duration || next.trackId !== clip.trackId || notesJson(next.notes) !== notesJson(clip.notes)
        : next.start !== clip.start || next.duration !== clip.duration || next.offset !== clip.offset || next.trackId !== clip.trackId;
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
    const first = { ...clip, duration: round3(left) };
    const second = {
      ...clip, id: uid('clip'), start: round3(pos), offset: round3(clip.offset + left),
      duration: round3(right), name: `${clip.name} (B)`.slice(0, 60),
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

    const step = 60 / (fresh.bpm || 92) / 4;
    const startAt = snapTime(playheadRef.current, step);
    // The rendered buffer carries a short reverb/delay tail; the clip itself spans
    // exactly the musical bars so copies line up on the grid. The tail stays in the
    // source and can be revealed by dragging the clip's right trim edge.
    const loopDur = round3((pattern.bars || 1) * 16 * step);
    const clip = {
      id: uid('clip'), trackId: track.id, name: `${kit.name} · ${pattern.bars} bar${pattern.bars > 1 ? 's' : ''}`,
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

  const handleMixdown = useCallback(async () => {
    const cur = docRef.current;
    if (!cur || mixingRef.current) return;
    if (!cur.clips.length) { toast('Add some audio to the timeline before mixing down.', 'error'); return; }
    mixingRef.current = true;
    setMixing(true);
    try {
      try { await resumeAudio(); } catch { /* offline render does not need resumed context */ }
      const mix = await renderMix(cur.tracks, cur.clips, { bpm: cur.bpm });
      const filename = `${safeFileName(cur.title, 'bandlab-mix')} - Mix.wav`;
      const url = URL.createObjectURL(mix.blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(() => { try { a.remove(); } catch { /* noop */ } URL.revokeObjectURL(url); }, 5000);
      toast(`Mixdown exported as “${filename}” (${(mix.blob.size / 1048576).toFixed(1)} MB WAV)`, 'success');
    } catch (err) {
      toast(err?.message || 'Could not render the mix. Check your clips and try again.', 'error');
    } finally {
      mixingRef.current = false;
      setMixing(false);
    }
  }, [toast]);

  const handlePublish = useCallback(async (meta, onStage) => {
    const cur = docRef.current;
    if (!cur) throw new Error('The project is still loading.');
    if (!cur.clips.length) throw new Error('Add audio clips to the timeline before publishing.');
    onStage?.('Saving project');
    await api(`/projects/${projectId}`, { method: 'PATCH', body: savePayload(cur) });
    lastSavedRef.current = serializeSave(cur);
    setSaveState('saved'); setLastSavedAt(Date.now());

    onStage?.('Rendering mix');
    const mix = await renderMix(cur.tracks, cur.clips, { bpm: cur.bpm });

    onStage?.('Uploading master');
    const up = await uploadAudioBlob(mix.blob, {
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
  }, [finishMidiRecord, transportPause]);

  const stop = useCallback(() => {
    if (midiRecordingRef.current) finishMidiRecord();
    transportStop();
  }, [finishMidiRecord, transportStop]);

  const seek = useCallback((t) => {
    if (midiRecordingRef.current) finishMidiRecord();
    transportSeek(t);
  }, [finishMidiRecord, transportSeek]);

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
    updateClipVocalTune, analyzeClipVocalTune,
    addEffect, applyPreset, removeEffect, toggleEffectBypass, setEffectParam, moveEffect, clearTrackEffects,
    handleDropFiles, handleImportFiles, handleAddBeat, handleRecorded, handleMixdown, handlePublish,
    openBeat, openRecord, openPublish, reload,
  };
}

export { pickClipFields };
