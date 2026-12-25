import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle, ArrowLeft, AudioLines, AudioWaveform, Circle, Cloud, CloudOff, CloudUpload, Download, Drum, Grid3x3,
  KeyboardMusic, Loader2, Mic2, Pause, Play, Plus, Redo2, Save, SkipBack, SlidersHorizontal, Square, Undo2,
  Upload, Wand2, ZoomIn, ZoomOut,
} from 'lucide-react';
import Logo from '../components/Logo.jsx';
import Avatar from '../components/Avatar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import AddTrackModal from '../studio/AddTrackModal.jsx';
import AutoPitchPanel from '../studio/AutoPitchPanel.jsx';
import BeatMakerModal from '../studio/BeatMakerModal.jsx';
import EffectsPanel from '../studio/EffectsPanel.jsx';
import InstrumentsPanel from '../studio/InstrumentsPanel.jsx';
import MidiEditorModal from '../studio/MidiEditorModal.jsx';
import PublishModal from '../studio/PublishModal.jsx';
import RecordModal from '../studio/RecordModal.jsx';
import Timeline from '../studio/Timeline.jsx';
import VocalTuneStudio from '../studio/VocalTuneStudio.jsx';
import { normalizeAutoPitch } from '../studio/autopitchCatalog.js';
import { DEFAULT_INSTRUMENT_ID } from '../studio/instrumentsCatalog.js';
import { MAX_EFFECTS_PER_TRACK } from '../studio/effectsModel.js';
import { formatClockPrecise } from '../studio/model.js';
import { useStudioDoc } from '../studio/useStudioDoc.js';
import StudioStart from './StudioStart.jsx';

const SAVE_META = {
  saved: { label: 'Saved', icon: Cloud },
  dirty: { label: 'Unsaved', icon: Cloud },
  saving: { label: 'Saving', icon: CloudUpload },
  error: { label: 'Save failed', icon: CloudOff },
};

function StudioError({ kind, message, onRetry }) {
  return (
    <div className="studio-page st-state-page">
      <div className="st-state-card">
        <span className="st-state-icon"><AlertCircle size={26} /></span>
        <h1>{kind === 'missing' ? 'Project not found' : 'Could not open Studio'}</h1>
        <p>{kind === 'missing' ? 'This project may have been deleted, or it belongs to another account.' : message || 'Something went wrong while loading this project.'}</p>
        <div className="st-state-actions">
          {kind !== 'missing' && <button type="button" className="btn btn-red" onClick={onRetry}>Try again</button>}
          <Link to="/studio" className="btn btn-outline-dark"><ArrowLeft size={15} /> All projects</Link>
        </div>
      </div>
    </div>
  );
}

function StudioHeader({ doc, user, saveState, lastSavedAt, canUndo, canRedo, importing, mixing, onTitleChange, onTitleBlur, onUndo, onRedo, onSave, onMixdown, onOpenPublish, onOpenBeatMaker, onOpenImport, onOpenRecord }) {
  const meta = SAVE_META[saveState] || SAVE_META.saved;
  const SaveIcon = saveState === 'saving' ? Loader2 : meta.icon;
  return (
    <header className="st-header">
      <div className="st-header-left">
        <Link to="/studio" className="st-back" aria-label="All projects" title="All projects"><ArrowLeft size={18} /></Link>
        <Link to="/discover/hot-now" className="st-brand" aria-label="BandLab home"><Logo height={22} light /></Link>
        <span className="st-badge">Studio</span>
        <div className="st-title-wrap">
          <input
            className="st-title-input"
            value={doc.title}
            onChange={(e) => onTitleChange(e.target.value)}
            onBlur={onTitleBlur}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
            maxLength={80}
            placeholder="Untitled project"
            aria-label="Project title"
            spellCheck={false}
          />
        </div>
      </div>
      <div className="st-header-right">
        <span className={`st-save ${saveState}`} title={lastSavedAt ? `Last saved ${new Date(lastSavedAt).toLocaleTimeString()}` : ''}>
          <SaveIcon size={14} className={saveState === 'saving' ? 'spin' : ''} />
          <span className="st-save-text">{meta.label}</span>
        </span>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl/⌘ Z)" aria-label="Undo"><Undo2 size={17} /></button>
        <button type="button" className="st-hbtn" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl/⌘ Shift Z)" aria-label="Redo"><Redo2 size={17} /></button>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenBeatMaker} title="Program a beat on a step grid">
          <Drum size={16} /><span>Beat Maker</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenImport} disabled={importing} title="Import audio files">
          {importing ? <Loader2 size={16} className="spin" /> : <Upload size={16} />}<span>{importing ? 'Importing…' : 'Import'}</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenRecord} title="Record with your microphone">
          <Mic2 size={16} /><span>Record</span>
        </button>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onSave} title="Save now (Ctrl/⌘ S)">
          <Save size={16} /><span>Save</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onMixdown} disabled={mixing} title="Export the mix as a WAV file">
          {mixing ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
          <span>{mixing ? 'Rendering…' : 'Mixdown WAV'}</span>
        </button>
        <button type="button" className="st-publish-btn" onClick={onOpenPublish}>
          Publish
        </button>
        {user && (
          <Link to={`/${user.username}`} className="st-avatar" aria-label="Your profile">
            <Avatar user={user} size={30} />
          </Link>
        )}
      </div>
    </header>
  );
}

function StudioToolbar({
  doc, playing, playhead, contentEnd, bpmDraft, zoom, zoomIndex, zoomMin, zoomMax, recordLabel, effectsOpen,
  instrumentsOpen, autoPitchOpen, vocalTuneOpen, midiEditorOpen, midiRecording, recordIsMidi, canEditMidi,
  onTogglePlay, onRewind, onStop, onRecord, onAddTrack, onOpenEffects, onOpenBeat, onOpenImport,
  onOpenInstruments, onOpenAutoPitch, onOpenVocalTune, onOpenMidiEditor, onBpmDraft, onBpmCommit, onBpmNudge, onZoomIn, onZoomOut,
}) {
  const beatDur = 60 / (doc.bpm || 92);
  const bar = Math.floor(playhead / (beatDur * 4)) + 1;
  const beat = Math.floor((playhead % (beatDur * 4)) / beatDur) + 1;
  return (
    <div className="st-toolbar">
      <div className="st-transport" role="group" aria-label="Transport">
        <button type="button" className="st-tbtn" onClick={onRewind} title="Return to start (Home)" aria-label="Return to start"><SkipBack size={18} fill="currentColor" /></button>
        <button type="button" className={`st-play ${playing ? 'is-playing' : ''}`} onClick={onTogglePlay} title="Play / pause (Space)" aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <button type="button" className="st-tbtn" onClick={onStop} title="Stop" aria-label="Stop"><Square size={14} fill="currentColor" /></button>
        <button
          type="button"
          className={`st-tbtn st-rec-btn ${midiRecording ? 'is-rec' : ''}`}
          onClick={onRecord}
          title={midiRecording ? 'Stop MIDI recording and place the clip' : recordIsMidi ? `Record MIDI on ${recordLabel}` : 'Record with your microphone'}
          aria-label={midiRecording ? 'Stop MIDI recording' : recordIsMidi ? `Record MIDI on ${recordLabel}` : 'Record with microphone'}
          aria-pressed={midiRecording}
        >
          {midiRecording
            ? <Square size={13} fill="#f12c18" stroke="#f12c18" />
            : <Circle size={14} fill="#f12c18" stroke="#f12c18" />}
        </button>
      </div>

      <div className="st-clock" aria-live="off">
        <span className="st-clock-main">{formatClockPrecise(playhead)}</span>
        <span className="st-clock-sub">bar {bar} · beat {beat} <em>/ {contentEnd > 0 ? formatClockPrecise(contentEnd) : '00:00.0'}</em></span>
      </div>

      <div className="st-toolbar-divider" aria-hidden="true" />

      <div className="st-toolgroup" role="group" aria-label="Add audio">
        <button type="button" className="st-tool" onClick={onOpenBeat} title="Beat Maker"><Drum size={15} /><span>Beat</span></button>
        <button type="button" className="st-tool" onClick={onOpenImport} title="Import audio files"><Upload size={15} /><span>Import</span></button>
        <button type="button" className="st-tool" onClick={onRecord} title={`Record ${recordLabel}`}><Mic2 size={15} /><span>Record</span></button>
        <button type="button" className="st-tool" onClick={onAddTrack} title="Add a track — record, import, virtual instruments, beat or empty track" aria-label="Add a track"><Plus size={15} /><span>Track</span></button>
        <button
          type="button"
          className={`st-tool st-tool-vi ${instrumentsOpen ? 'is-on' : ''}`}
          onClick={onOpenInstruments}
          aria-pressed={instrumentsOpen}
          title="Virtual Instruments — play and record drums, keys, synths, guitars and more"
        ><KeyboardMusic size={15} /><span>Instruments</span></button>
        <button
          type="button"
          className={`st-tool st-tool-ap ${autoPitchOpen ? 'is-on' : ''}`}
          onClick={onOpenAutoPitch}
          aria-pressed={autoPitchOpen}
          title="AutoPitch — vocal pitch correction, harmonies and presets"
        ><Wand2 size={15} /><span>AutoPitch</span></button>
        <button
          type="button"
          className={`st-tool st-tool-vt ${vocalTuneOpen ? 'is-on' : ''}`}
          onClick={onOpenVocalTune}
          aria-pressed={vocalTuneOpen}
          title="Vocal Tune Studio — auto or manually tune your vocals: pitch & timing per note, Retune Time, Retune Amount, Volume, Formant corr. & vibrato"
        ><AudioLines size={15} /><span>Vocal Tune</span></button>
      </div>

      <button
        type="button"
        className={`st-fx-tool ${effectsOpen ? 'is-on' : ''}`}
        onClick={onOpenEffects}
        aria-pressed={effectsOpen}
        title="Open or close the effects chain for the selected track"
      >
        <SlidersHorizontal size={15} /><span>Effects</span>
      </button>

      <button
        type="button"
        className={`st-me-tool ${midiEditorOpen ? 'is-on' : ''}`}
        onClick={onOpenMidiEditor}
        disabled={!canEditMidi && !midiEditorOpen}
        aria-pressed={midiEditorOpen}
        title={canEditMidi || midiEditorOpen
          ? 'Open or close the MIDI Editor for the selected MIDI clip'
          : 'Select a MIDI clip on an instrument track to edit its notes'}
      >
        <Grid3x3 size={15} /><span>MIDI Editor</span>
      </button>

      <div className="st-toolbar-spacer" />

      <div className="st-bpm" role="group" aria-label="Tempo">
        <span className="st-toolbar-label">BPM</span>
        <button type="button" className="st-step-btn" onClick={() => onBpmNudge(-1)} aria-label="Decrease tempo by one BPM">−</button>
        <input
          className="st-bpm-input"
          value={bpmDraft}
          onChange={(e) => onBpmDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
          onBlur={onBpmCommit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
          inputMode="numeric"
          aria-label="Tempo in beats per minute"
        />
        <button type="button" className="st-step-btn" onClick={() => onBpmNudge(1)} aria-label="Increase tempo by one BPM">+</button>
      </div>

      <div className="st-zoom" role="group" aria-label="Timeline zoom">
        <button type="button" className="st-step-btn" onClick={onZoomOut} disabled={zoomIndex <= 0} aria-label="Zoom out" title="Zoom out"><ZoomOut size={15} /></button>
        <span className="st-zoom-val">{zoom}px/s</span>
        <button type="button" className="st-step-btn" onClick={onZoomIn} disabled={zoomIndex >= zoomMax} aria-label="Zoom in" title="Zoom in"><ZoomIn size={15} /></button>
      </div>
    </div>
  );
}

export default function StudioPage() {
  const [sp, setSp] = useSearchParams();
  const projectId = sp.get('project') || '';
  const autoBeat = sp.get('beat') === '1';
  const { user } = useAuth();
  const { isPlaying: feedPlaying, toggle: toggleFeedPlayback } = usePlayer();
  const { toast } = useToast();
  const fileRef = useRef(null);
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [instrumentsOpen, setInstrumentsOpen] = useState(false);
  const [autoPitchOpen, setAutoPitchOpen] = useState(false);
  const [midiEditorClipId, setMidiEditorClipId] = useState(null);
  const [vocalTuneClipId, setVocalTuneClipId] = useState(null);
  const [apRecordTrackId, setApRecordTrackId] = useState(null);
  const [addTrackOpen, setAddTrackOpen] = useState(false);

  // Silence the site player while working in the studio.
  const feedPlayingRef = useRef(false);
  feedPlayingRef.current = feedPlaying;
  const toggleFeedRef = useRef(toggleFeedPlayback);
  toggleFeedRef.current = toggleFeedPlayback;
  useEffect(() => {
    if (feedPlayingRef.current) toggleFeedRef.current?.();
  }, []);

  const s = useStudioDoc({ projectId, autoBeat });
  const {
    doc, loading, loadError, notFound, importing, mixing, saveState, lastSavedAt,
    projectInfo, selectedClipId, selectedTrackId, selectedClip, contentEnd,
    beatOpen, setBeatOpen, recordOpen, setRecordOpen, publishOpen, setPublishOpen, recordStartAt,
    playing, playhead, toggle, pause, stop, seek, setPlayhead,
    canUndo, canRedo, undo, redo,
    zoom, zoomIndex, zoomIn, zoomOut,
    bpmDraft, setBpmDraft, commitBpm, nudgeBpm,
    onTitleChange, onTitleBlur, handleManualSave,
    handleSelectClip, handleSelectTrack, deselectClip,
    addTrack, deleteTrack, renameTrack, toggleMute, toggleSolo, setTrackVolume, commitClip, deleteClip, duplicateClip, splitClip,
    addEffect, applyPreset, removeEffect, toggleEffectBypass, setEffectParam, moveEffect, clearTrackEffects,
    handleDropFiles, handleImportFiles, handleAddBeat, handleRecorded, handleMixdown, handlePublish,
    openBeat, openRecord: openRecordRaw, openPublish, reload,
    midiRecording, startMidiRecord, finishMidiRecord, midiRecordNoteOn, midiRecordNoteOff,
    addInstrumentTrack, setTrackInstrument, setInstrumentControls, resetInstrumentControls,
    setTrackAutoPitch, detectAutoPitchKey, updateMidiNotes,
    updateClipVocalTune, analyzeClipVocalTune,
  } = s;

  const midiEditorClip = midiEditorClipId
    ? (doc?.clips || []).find((c) => c.id === midiEditorClipId && c.kind === 'midi') || null
    : null;
  const midiEditorTrack = midiEditorClip
    ? (doc?.tracks || []).find((t) => t.id === midiEditorClip.trackId) || null
    : null;
  const midiEditorOpen = Boolean(midiEditorClip && midiEditorTrack);
  const vocalTuneClip = vocalTuneClipId
    ? (doc?.clips || []).find((c) => c.id === vocalTuneClipId && c.kind !== 'midi') || null
    : null;
  const vocalTuneTrack = vocalTuneClip
    ? (doc?.tracks || []).find((t) => t.id === vocalTuneClip.trackId && t.type !== 'instrument') || null
    : null;
  const vocalTuneOpen = Boolean(vocalTuneClip && vocalTuneTrack && vocalTuneClip.audioUrl);
  const modalOpen = beatOpen || recordOpen || publishOpen || midiEditorOpen || addTrackOpen || vocalTuneOpen;
  const modalOpenRef = useRef(false);
  modalOpenRef.current = modalOpen;
  const selectedClipRef = useRef(null);
  selectedClipRef.current = selectedClip;
  const docRef = useRef(null);
  docRef.current = doc;
  const effectsOpenRef = useRef(false);
  effectsOpenRef.current = effectsOpen;
  const instrumentsOpenRef = useRef(false);
  instrumentsOpenRef.current = instrumentsOpen;
  const autoPitchOpenRef = useRef(false);
  autoPitchOpenRef.current = autoPitchOpen;
  const midiEditorClipIdRef = useRef(null);
  midiEditorClipIdRef.current = midiEditorOpen ? midiEditorClipId : null;
  const vocalTuneClipIdRef = useRef(null);
  vocalTuneClipIdRef.current = vocalTuneOpen ? vocalTuneClipId : null;
  const selectedTrackIdRef = useRef(null);
  selectedTrackIdRef.current = selectedTrackId;

  // Close the MIDI Editor automatically if its clip disappears (undo, delete, reload).
  useEffect(() => {
    if (!midiEditorClipId) return;
    if (doc && !(doc.clips || []).some((c) => c.id === midiEditorClipId && c.kind === 'midi')) {
      setMidiEditorClipId(null);
    }
  }, [doc, midiEditorClipId]);

  // Same for Vocal Tune Studio: close if its audio clip is removed (undo, delete, reload).
  useEffect(() => {
    if (!vocalTuneClipId) return;
    if (doc && !(doc.clips || []).some((c) => c.id === vocalTuneClipId && c.kind !== 'midi')) {
      setVocalTuneClipId(null);
    }
  }, [doc, vocalTuneClipId]);

  const openMicRecord = useCallback(() => {
    setApRecordTrackId(null);
    openRecordRaw();
  }, [openRecordRaw]);

  const openRecordWithAutoPitch = useCallback((trackId) => {
    const cur = docRef.current;
    const audioTracks = (cur?.tracks || []).filter((t) => t.type !== 'instrument');
    const t = audioTracks.find((x) => x.id === (trackId || selectedTrackIdRef.current)) || audioTracks[0];
    if (!t) { toast('Add an audio track before recording with AutoPitch.', 'info'); return; }
    if (selectedTrackIdRef.current !== t.id) handleSelectTrack(t.id);
    setApRecordTrackId(t.id);
    openRecordRaw();
  }, [handleSelectTrack, openRecordRaw, toast]);

  const actionsRef = useRef({});
  actionsRef.current = {
    toggle, undo, redo, handleManualSave, deleteClip, zoomIn, zoomOut, deselectClip, seek, setPlayhead, pause,
    openRecord: openMicRecord,
  };

  const notifyFxLimit = useCallback(() => {
    toast(`Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)`, 'info');
  }, [toast]);

  const openEffectsFor = useCallback((trackId) => {
    if (!trackId) {
      setEffectsOpen((open) => !open);
      return;
    }
    if (effectsOpenRef.current && selectedTrackIdRef.current === trackId) {
      setEffectsOpen(false);
      return;
    }
    if (selectedTrackIdRef.current !== trackId) handleSelectTrack(trackId);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setVocalTuneClipId(null);
    setEffectsOpen(true);
  }, [handleSelectTrack]);

  const toggleEffects = useCallback(() => {
    if (effectsOpenRef.current) { setEffectsOpen(false); return; }
    const cur = docRef.current;
    const sel = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (sel) openEffectsFor(sel.id);
    else setEffectsOpen((o) => !o);
  }, [openEffectsFor]);

  const toggleInstruments = useCallback(() => {
    if (instrumentsOpenRef.current) { setInstrumentsOpen(false); return; }
    setEffectsOpen(false);
    setAutoPitchOpen(false);
    setVocalTuneClipId(null);
    setInstrumentsOpen(true);
  }, []);

  const openAddTrack = useCallback(() => {
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setVocalTuneClipId(null);
    setAddTrackOpen(true);
  }, []);

  const toggleAutoPitch = useCallback(() => {
    if (autoPitchOpenRef.current) { setAutoPitchOpen(false); return; }
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setVocalTuneClipId(null);
    const cur = docRef.current;
    const sel = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (sel && sel.type === 'instrument') {
      const firstAudio = cur.tracks.find((t) => t.type !== 'instrument');
      if (firstAudio) handleSelectTrack(firstAudio.id);
    }
    setAutoPitchOpen(true);
  }, [handleSelectTrack]);

  const openMidiEditor = useCallback((clipOrId) => {
    const cur = docRef.current;
    if (!cur) return false;
    const id = typeof clipOrId === 'string' ? clipOrId : clipOrId?.id;
    let clip = id ? cur.clips.find((c) => c.id === id && c.kind === 'midi') : null;
    if (!clip) {
      clip = cur.clips.find((c) => c.id === selectedClipRef.current?.id && c.kind === 'midi')
        || cur.clips.find((c) => c.kind === 'midi' && c.trackId === selectedTrackIdRef.current)
        || cur.clips.find((c) => c.kind === 'midi');
    }
    if (!clip) {
      toast('No MIDI clips yet — open Instruments, record MIDI or add an instrument track to get started.', 'info');
      return false;
    }
    if (!cur.tracks.some((t) => t.id === clip.trackId && t.type === 'instrument')) return false;
    if (selectedTrackIdRef.current !== clip.trackId) handleSelectTrack(clip.trackId);
    handleSelectClip(clip.id, clip.trackId);
    setVocalTuneClipId(null);
    setMidiEditorClipId(clip.id);
    return true;
  }, [handleSelectClip, handleSelectTrack, toast]);

  const closeMidiEditor = useCallback(() => setMidiEditorClipId(null), []);

  const openVocalTune = useCallback((clipOrId) => {
    const cur = docRef.current;
    if (!cur) return false;
    const id = typeof clipOrId === 'string' ? clipOrId : clipOrId?.id;
    let clip = id ? cur.clips.find((c) => c.id === id && c.kind !== 'midi') : null;
    if (!clip) {
      clip = cur.clips.find((c) => c.id === selectedClipRef.current?.id && c.kind !== 'midi')
        || cur.clips.find((c) => c.kind !== 'midi' && c.trackId === selectedTrackIdRef.current)
        || cur.clips.find((c) => c.kind !== 'midi');
    }
    if (!clip) {
      toast('No audio yet — record or import a vocal take or any audio, then tune pitch and timing in Vocal Tune Studio.', 'info');
      return false;
    }
    const track = cur.tracks.find((t) => t.id === clip.trackId && t.type !== 'instrument');
    if (!track || !clip.audioUrl) return false;
    pause();
    if (selectedTrackIdRef.current !== clip.trackId) handleSelectTrack(clip.trackId);
    handleSelectClip(clip.id, clip.trackId);
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setAddTrackOpen(false);
    setVocalTuneClipId(clip.id);
    return true;
  }, [handleSelectClip, handleSelectTrack, pause, toast]);

  const closeVocalTune = useCallback(() => setVocalTuneClipId(null), []);

  const toggleVocalTune = useCallback(() => {
    if (vocalTuneClipIdRef.current) { setVocalTuneClipId(null); return; }
    openVocalTune(null);
  }, [openVocalTune]);

  const openMidiEditorFromToolbar = useCallback(() => {
    if (midiEditorClipIdRef.current) { setMidiEditorClipId(null); return; }
    openMidiEditor(selectedClipRef.current?.kind === 'midi' ? selectedClipRef.current.id : null);
  }, [openMidiEditor]);

  const onRecordButton = useCallback(() => {
    if (midiRecording) { finishMidiRecord(); return; }
    const cur = docRef.current;
    const selTrack = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (selTrack && selTrack.type === 'instrument') {
      setEffectsOpen(false);
      setAutoPitchOpen(false);
      setInstrumentsOpen(true);
      startMidiRecord(selTrack.id);
      return;
    }
    openMicRecord();
  }, [finishMidiRecord, midiRecording, openMicRecord, startMidiRecord]);

  useEffect(() => {
    document.title = doc?.title ? `${doc.title} — Studio — BandLab` : 'Studio — BandLab';
    return () => { document.title = 'BandLab'; };
  }, [doc?.title]);

  // The beat template opens Beat Maker once; drop the flag so reloads stay in the editor.
  useEffect(() => {
    if (!autoBeat || !doc || loading) return;
    if (sp.get('beat') !== '1') return;
    const next = new URLSearchParams(sp);
    next.delete('beat');
    setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBeat, doc, loading]);

  const pickImport = useCallback(() => {
    fileRef.current?.click();
  }, []);

  const pickAddTrack = useCallback((action) => {
    setAddTrackOpen(false);
    if (action === 'record') { openMicRecord(); return; }
    if (action === 'import') { pickImport(); return; }
    if (action === 'beat') { openBeat(); return; }
    if (action === 'instruments') {
      const track = addInstrumentTrack(DEFAULT_INSTRUMENT_ID);
      if (track) {
        setEffectsOpen(false);
        setAutoPitchOpen(false);
        setInstrumentsOpen(true);
      }
      return;
    }
    if (action === 'empty') addTrack();
  }, [addInstrumentTrack, addTrack, openBeat, openMicRecord, pickImport]);

  const onFilePicked = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) handleImportFiles(files, {});
  };

  const rewind = useCallback(() => {
    pause();
    setPlayhead(0);
  }, [pause, setPlayhead]);

  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const tag = t?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
      if (e.key === 'Escape' && !modalOpenRef.current) {
        if (effectsOpenRef.current) { e.preventDefault(); setEffectsOpen(false); return; }
        if (instrumentsOpenRef.current) { e.preventDefault(); setInstrumentsOpen(false); return; }
        if (autoPitchOpenRef.current) { e.preventDefault(); setAutoPitchOpen(false); return; }
        if (!typing) actionsRef.current.deselectClip?.();
        return;
      }
      if (typing || modalOpenRef.current) return;
      if (instrumentsOpenRef.current) return;
      const a = actionsRef.current;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') { e.preventDefault(); a.toggle?.(); return; }
      if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) a.redo?.(); else a.undo?.(); return; }
      if (mod && key === 'y') { e.preventDefault(); a.redo?.(); return; }
      if (mod && key === 's') { e.preventDefault(); a.handleManualSave?.(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (t?.closest?.('.fxe, .vi-panel, .ap-panel')) return;
        const clip = selectedClipRef.current;
        if (clip) { e.preventDefault(); a.deleteClip?.(clip.id); }
        return;
      }
      if (e.key === 'Home') { e.preventDefault(); a.pause?.(); a.setPlayhead?.(0); return; }
      if (e.key === '+' || e.key === '=') { a.zoomIn?.(); return; }
      if (e.key === '-') { a.zoomOut?.(); return; }
      if (key === 'r' && !mod && !e.altKey) { e.preventDefault(); a.openRecord?.(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e) => {
      if (saveState === 'saved') return undefined;
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saveState]);

  if (!projectId) return <StudioStart />;
  if (loading) {
    return (
      <div className="studio-page st-state-page">
        <div className="st-state-card is-loading" role="status" aria-live="polite">
          <span className="st-state-spinner"><Loader2 size={26} className="spin" /></span>
          <h1>Opening your session…</h1>
          <p>Loading tracks, clips and waveforms.</p>
        </div>
      </div>
    );
  }
  if (notFound) return <StudioError kind="missing" />;
  if (loadError || !doc) return <StudioError kind="error" message={loadError} onRetry={reload} />;

  const targetTrack = doc.tracks.find((t) => t.id === selectedTrackId);
  const selectedIsInstTrack = Boolean(targetTrack && targetTrack.type === 'instrument');
  const recordLabel = targetTrack && targetTrack.type !== 'instrument' ? targetTrack.name : 'a new audio track';
  const hasAnyMidi = doc.clips.some((c) => c.kind === 'midi');
  const apRecordTrack = apRecordTrackId
    ? doc.tracks.find((t) => t.id === apRecordTrackId && t.type !== 'instrument') || null
    : null;
  const recordAutoPitch = apRecordTrack
    ? { ...normalizeAutoPitch(apRecordTrack.autopitch), enabled: true }
    : null;
  const recordTargetLabel = apRecordTrack ? apRecordTrack.name : recordLabel;
  const otherModalOpen = beatOpen || recordOpen || publishOpen || midiEditorOpen || addTrackOpen || vocalTuneOpen;

  return (
    <div className="studio-page">
      <StudioHeader
        doc={doc}
        user={user}
        saveState={saveState}
        lastSavedAt={lastSavedAt}
        canUndo={canUndo}
        canRedo={canRedo}
        importing={importing}
        mixing={mixing}
        onTitleChange={onTitleChange}
        onTitleBlur={onTitleBlur}
        onUndo={undo}
        onRedo={redo}
        onSave={handleManualSave}
        onMixdown={handleMixdown}
        onOpenPublish={openPublish}
        onOpenBeatMaker={openBeat}
        onOpenImport={pickImport}
        onOpenRecord={openMicRecord}
      />
      <StudioToolbar
        doc={doc}
        playing={playing}
        playhead={playhead}
        contentEnd={contentEnd}
        bpmDraft={bpmDraft}
        zoom={zoom}
        zoomIndex={zoomIndex}
        zoomMin={0}
        zoomMax={6}
        recordLabel={selectedIsInstTrack ? targetTrack.name : recordLabel}
        effectsOpen={effectsOpen}
        instrumentsOpen={instrumentsOpen}
        autoPitchOpen={autoPitchOpen}
        vocalTuneOpen={vocalTuneOpen}
        midiEditorOpen={midiEditorOpen}
        midiRecording={midiRecording}
        recordIsMidi={selectedIsInstTrack}
        canEditMidi={hasAnyMidi}
        onTogglePlay={toggle}
        onRewind={rewind}
        onStop={stop}
        onRecord={onRecordButton}
        onAddTrack={openAddTrack}
        onOpenEffects={toggleEffects}
        onOpenBeat={openBeat}
        onOpenImport={pickImport}
        onOpenInstruments={toggleInstruments}
        onOpenAutoPitch={toggleAutoPitch}
        onOpenVocalTune={toggleVocalTune}
        onOpenMidiEditor={openMidiEditorFromToolbar}
        onBpmDraft={setBpmDraft}
        onBpmCommit={commitBpm}
        onBpmNudge={nudgeBpm}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
      />

      <div className="st-body">
        <main className={`st-main ${effectsOpen ? 'has-fx' : ''} ${instrumentsOpen ? 'has-vi' : ''} ${autoPitchOpen ? 'has-ap' : ''}`} aria-label="Arrangement timeline">
          <Timeline
            doc={doc}
            zoom={zoom}
            playhead={playhead}
            playing={playing}
            selectedClip={selectedClip}
            selectedClipId={selectedClipId}
            selectedTrackId={selectedTrackId}
            effectsTrackId={effectsOpen ? selectedTrackId : null}
            autoPitchOpen={autoPitchOpen}
            onSeek={seek}
            onSelectClip={handleSelectClip}
            onSelectTrack={handleSelectTrack}
            onAddTrack={openAddTrack}
            onDeleteTrack={deleteTrack}
            onRenameTrack={renameTrack}
            onToggleMute={toggleMute}
            onToggleSolo={toggleSolo}
            onTrackVolume={setTrackVolume}
            onCommitClip={commitClip}
            onDropFiles={handleDropFiles}
            onOpenEffects={openEffectsFor}
            onOpenBeatMaker={openBeat}
            onOpenImport={pickImport}
            onOpenRecord={openMicRecord}
            onOpenMidi={openMidiEditor}
            onOpenInstruments={toggleInstruments}
            onOpenAutoPitch={toggleAutoPitch}
            onOpenVocalTune={openVocalTune}
            onSplitClip={splitClip}
            onDuplicateClip={duplicateClip}
            onDeleteClip={deleteClip}
          />
          <EffectsPanel
            open={effectsOpen}
            onClose={() => setEffectsOpen(false)}
            track={targetTrack || null}
            tracks={doc.tracks}
            onPickTrack={handleSelectTrack}
            onAddEffect={(slug) => (targetTrack ? addEffect(targetTrack.id, slug) : false)}
            onApplyPreset={(slug, opts) => (targetTrack ? applyPreset(targetTrack.id, slug, opts) : false)}
            onRemoveEffect={(effectId) => { if (targetTrack) removeEffect(targetTrack.id, effectId); }}
            onToggleBypass={(effectId) => { if (targetTrack) toggleEffectBypass(targetTrack.id, effectId); }}
            onSetParam={(effectId, paramSlug, value) => { if (targetTrack) setEffectParam(targetTrack.id, effectId, paramSlug, value); }}
            onMoveEffect={(from, to) => { if (targetTrack) moveEffect(targetTrack.id, from, to); }}
            onClearEffects={() => { if (targetTrack) clearTrackEffects(targetTrack.id); }}
            onLimit={notifyFxLimit}
          />
          <InstrumentsPanel
            open={instrumentsOpen}
            blocked={otherModalOpen}
            onClose={() => setInstrumentsOpen(false)}
            track={targetTrack || null}
            tracks={doc.tracks}
            bpm={doc.bpm}
            onPickTrack={handleSelectTrack}
            onAddInstrumentTrack={addInstrumentTrack}
            onSetInstrument={setTrackInstrument}
            onSetControl={setInstrumentControls}
            onResetControls={resetInstrumentControls}
            midiRecording={midiRecording}
            onStartMidiRecord={startMidiRecord}
            onStopMidiRecord={finishMidiRecord}
            onRecordNoteOn={midiRecordNoteOn}
            onRecordNoteOff={midiRecordNoteOff}
          />
          <AutoPitchPanel
            open={autoPitchOpen}
            onClose={() => setAutoPitchOpen(false)}
            tracks={doc.tracks}
            selectedTrackId={selectedTrackId}
            onPickTrack={handleSelectTrack}
            onSetAutoPitch={setTrackAutoPitch}
            onDetectKey={detectAutoPitchKey}
            onRecordWithAutoPitch={() => openRecordWithAutoPitch()}
          />
        </main>
      </div>

      {importing && (
        <div className="st-importing" role="status" aria-live="polite">
          <Loader2 size={16} className="spin" /> Decoding &amp; uploading your audio…
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        className="st-file-input"
        accept="audio/*,.wav,.wave,.mp3,.m4a,.mp4,.ogg,.oga,.webm,.aac,.flac"
        multiple
        onChange={onFilePicked}
        tabIndex={-1}
        aria-hidden="true"
      />

      <AddTrackModal
        open={addTrackOpen}
        onClose={() => setAddTrackOpen(false)}
        onPick={pickAddTrack}
        trackCount={doc.tracks.length}
        importing={importing}
      />
      <BeatMakerModal
        open={beatOpen}
        onClose={() => setBeatOpen(false)}
        bpm={doc.bpm}
        onAdd={handleAddBeat}
      />
      <RecordModal
        open={recordOpen}
        onClose={() => { setRecordOpen(false); setApRecordTrackId(null); }}
        onRecorded={handleRecorded}
        startAt={recordStartAt}
        targetLabel={recordTargetLabel}
        autoPitch={recordAutoPitch}
      />
      <MidiEditorModal
        open={midiEditorOpen}
        clip={midiEditorClip}
        track={midiEditorTrack}
        bpm={doc.bpm}
        onClose={closeMidiEditor}
        onUpdateNotes={updateMidiNotes}
        onUndo={undo}
        onRedo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
      />
      <VocalTuneStudio
        open={vocalTuneOpen}
        clip={vocalTuneClip}
        track={vocalTuneTrack}
        bpm={doc.bpm}
        onClose={closeVocalTune}
        onUpdateTune={updateClipVocalTune}
        onAnalyze={analyzeClipVocalTune}
        onUndo={undo}
        onRedo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
        onError={(msg) => toast(msg, 'info')}
      />
      <PublishModal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        projectId={projectId}
        projectTitle={doc.title}
        existing={projectInfo.publishedTrack}
        onPublish={handlePublish}
      />
    </div>
  );
}
