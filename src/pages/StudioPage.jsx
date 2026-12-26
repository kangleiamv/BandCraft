import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity, AlertCircle, ArrowLeft, AudioLines, AudioWaveform, Circle, Clock3, Cloud, CloudOff, CloudUpload, Download, Drum,
  GitBranch, Grid3x3, KeyboardMusic, Languages, ListMusic, Loader2, Mic2, MoreHorizontal, Pause, Play, Plus, Radio, Redo2,
  Save, Settings, SkipBack, SlidersHorizontal, Square, Undo2, Upload, Wand2, ZoomIn, ZoomOut,
} from 'lucide-react';
import Logo from '../components/Logo.jsx';
import Avatar from '../components/Avatar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import AddTrackModal from '../studio/AddTrackModal.jsx';
import AnalyzerModal from '../studio/AnalyzerModal.jsx';
import AutoPitchPanel from '../studio/AutoPitchPanel.jsx';
import BeatMakerModal from '../studio/BeatMakerModal.jsx';
import ClipToolsModal from '../studio/ClipToolsModal.jsx';
import EffectsPanel from '../studio/EffectsPanel.jsx';
import ExportModal from '../studio/ExportModal.jsx';
import InstrumentsPanel from '../studio/InstrumentsPanel.jsx';
import LivePerformanceModal from '../studio/LivePerformanceModal.jsx';
import LoopBrowserModal from '../studio/LoopBrowserModal.jsx';
import MidiEditorModal from '../studio/MidiEditorModal.jsx';
import MixerModal from '../studio/MixerModal.jsx';
import PublishModal from '../studio/PublishModal.jsx';
import RecordModal from '../studio/RecordModal.jsx';
import SettingsModal from '../studio/SettingsModal.jsx';
import SongtreeModal from '../studio/SongtreeModal.jsx';
import TempoMeterModal from '../studio/TempoMeterModal.jsx';
import Timeline from '../studio/Timeline.jsx';
import VocalTuneStudio from '../studio/VocalTuneStudio.jsx';
import FlayrTuneEditor from '../studio/FlayrTuneEditor.jsx';
import { I18nProvider, useI18n } from '../studio/I18nContext.jsx';
import { normalizeAutoPitch } from '../studio/autopitchCatalog.js';
import { DEFAULT_INSTRUMENT_ID } from '../studio/instrumentsCatalog.js';
import { MAX_EFFECTS_PER_TRACK } from '../studio/effectsModel.js';
import { LANGUAGES } from '../studio/i18n.js';
import { MAX_TRACKS, formatClockPrecise } from '../studio/model.js';
import { barBeatAtTime, formatTimeSignature, normalizeTimeSignature } from '../studio/tempo.js';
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

function StudioHeader({ doc, user, saveState, lastSavedAt, canUndo, canRedo, importing, mixing, onTitleChange, onTitleBlur, onUndo, onRedo, onSave, onMixdown, onOpenPublish, onOpenBeatMaker, onOpenImport, onOpenRecord, onOpenSettings }) {
  const { tr } = useI18n();
  const meta = SAVE_META[saveState] || SAVE_META.saved;
  const SaveIcon = saveState === 'saving' ? Loader2 : meta.icon;
  const saveLabel = saveState === 'dirty' ? tr('unsaved') : saveState === 'error' ? tr('saveFailed') : tr(saveState || 'saved');
  return (
    <header className="st-header">
      <div className="st-header-left">
        <Link to="/studio" className="st-back" aria-label="All projects" title="All projects"><ArrowLeft size={18} /></Link>
        <Link to="/discover/hot-now" className="st-brand" aria-label="BandCraft home"><Logo height={22} light /></Link>
        <span className="st-badge">{tr('studio')}</span>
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
          <span className="st-save-text">{saveLabel}</span>
        </span>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn" onClick={onUndo} disabled={!canUndo} title={`${tr('undo')} (Ctrl/⌘ Z)`} aria-label={tr('undo')}><Undo2 size={17} /></button>
        <button type="button" className="st-hbtn" onClick={onRedo} disabled={!canRedo} title={`${tr('redo')} (Ctrl/⌘ Shift Z)`} aria-label={tr('redo')}><Redo2 size={17} /></button>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenBeatMaker} title="Program a beat on a step grid">
          <Drum size={16} /><span>{tr('beatMaker')}</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenImport} disabled={importing} title="Import audio files">
          {importing ? <Loader2 size={16} className="spin" /> : <Upload size={16} />}<span>{importing ? '…' : tr('import')}</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onOpenRecord} title="Record with your microphone">
          <Mic2 size={16} /><span>{tr('record')}</span>
        </button>
        <span className="st-header-sep" aria-hidden="true" />
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onSave} title="Save now (Ctrl/⌘ S)">
          <Save size={16} /><span>{tr('save')}</span>
        </button>
        <button type="button" className="st-hbtn st-hbtn-wide" onClick={onMixdown} disabled={mixing} title="Export mix, stems, project file or MIDI">
          {mixing ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
          <span>{mixing ? tr('saving') : 'Mixdown WAV'}</span>
        </button>
        <button type="button" className="st-publish-btn" onClick={onOpenPublish}>
          {tr('publish')}
        </button>
        <button type="button" className="st-hbtn st-hbtn-settings" onClick={onOpenSettings} title="Audio settings — metronome, count-in, punch, devices, export defaults & language" aria-label={tr('settings')}>
          <Settings size={17} />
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
  instrumentsOpen, autoPitchOpen, vocalTuneOpen, flayrTuneOpen, midiEditorOpen, midiRecording, recordIsMidi, canEditMidi,
  onTogglePlay, onRewind, onStop, onRecord, onAddTrack, onOpenEffects, onOpenBeat, onOpenImport,
  onOpenInstruments, onOpenAutoPitch, onOpenVocalTune, onOpenFlayrTune, onOpenMidiEditor, onBpmDraft, onBpmCommit, onBpmNudge, onZoomIn, onZoomOut,
  onOpenTempo, menuOpen, onToggleMenu,
}) {
  const { tr } = useI18n();
  const bb = barBeatAtTime(doc, playhead);
  const sig = normalizeTimeSignature(doc.timeSignature);
  return (
    <div className="st-toolbar">
      <div className="st-transport" role="group" aria-label="Transport">
        <button type="button" className="st-tbtn" onClick={onRewind} title="Return to start (Home)" aria-label="Return to start"><SkipBack size={18} fill="currentColor" /></button>
        <button type="button" className={`st-play ${playing ? 'is-playing' : ''}`} onClick={onTogglePlay} title="Play / pause (Space)" aria-label={playing ? tr('pause') : tr('play')}>
          {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <button type="button" className="st-tbtn" onClick={onStop} title="Stop" aria-label={tr('stop')}><Square size={14} fill="currentColor" /></button>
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

      <button
        type="button"
        className="st-clock st-clock-btn"
        onClick={onOpenTempo}
        title="Tempo, time signature & tempo map — click to edit"
        aria-label={`Position bar ${bb.bar} beat ${bb.beat} at ${Math.round(bb.bpm)} BPM in ${formatTimeSignature(sig)} time. Open Tempo & Meter.`}
      >
        <span className="st-clock-main">{formatClockPrecise(playhead)}</span>
        <span className="st-clock-sub">bar {bb.bar} · beat {bb.beat} <em>{formatTimeSignature(sig)} · {contentEnd > 0 ? formatClockPrecise(contentEnd) : '00:00.0'}</em></span>
        <span className="st-clock-compact">{Math.round(bb.bpm)} BPM</span>
      </button>

      <div className="st-toolbar-divider" aria-hidden="true" />

      <div className="st-toolgroup" role="group" aria-label="Add audio">
        <button type="button" className="st-tool" onClick={onOpenBeat} title={tr('beatMaker')}><Drum size={15} /><span>{tr('beatMaker')}</span></button>
        <button type="button" className="st-tool" onClick={onOpenImport} title="Import audio files"><Upload size={15} /><span>{tr('import')}</span></button>
        <button type="button" className="st-tool" onClick={onRecord} title={`Record ${recordLabel}`}><Mic2 size={15} /><span>{tr('record')}</span></button>
        <button type="button" className="st-tool" onClick={onAddTrack} title="Add a track — record, import, virtual instruments, beat or empty track" aria-label="Add a track"><Plus size={15} /><span>{tr('track')}</span></button>
        <button
          type="button"
          className={`st-tool st-tool-vi ${instrumentsOpen ? 'is-on' : ''}`}
          onClick={onOpenInstruments}
          aria-pressed={instrumentsOpen}
          title="Virtual Instruments — play and record drums, keys, synths, guitars and more"
        ><KeyboardMusic size={15} /><span>{tr('instruments')}</span></button>
        <button
          type="button"
          className={`st-tool st-tool-ap ${autoPitchOpen ? 'is-on' : ''}`}
          onClick={onOpenAutoPitch}
          aria-pressed={autoPitchOpen}
          title="AutoPitch — vocal pitch correction, harmonies and presets"
        ><Wand2 size={15} /><span>{tr('autoPitch')}</span></button>
        <button
          type="button"
          className={`st-tool st-tool-vt ${vocalTuneOpen ? 'is-on' : ''}`}
          onClick={onOpenVocalTune}
          aria-pressed={vocalTuneOpen}
          title="Vocal Tune Studio — auto or manually tune your vocals: pitch & timing per note, Retune Time, Retune Amount, Volume, Formant corr. & vibrato"
        ><AudioLines size={15} /><span>{tr('vocalTune')}</span></button>
        <button
          type="button"
          className={`st-tool st-tool-ft ${flayrTuneOpen ? 'is-on' : ''}`}
          onClick={onOpenFlayrTune}
          aria-pressed={flayrTuneOpen}
          title="Flayr Tune — pitch correction with Studio or Live mode, formants, vibrato, MIDI targets and Graph editor"
        ><AudioWaveform size={15} /><span>{tr('flayrTune')}</span></button>
      </div>

      <button
        type="button"
        className={`st-more-btn ${menuOpen ? 'is-on' : ''}`}
        onClick={onToggleMenu}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label="More studio tools — mixer, tempo, loops, live performance, analyzer, Songtree, export, settings, language"
        title="More tools: Mixer, Tempo & Meter, Loops, Live Performance, Analyzer & Tuner, Songtree, Export, Settings & Language"
      ><MoreHorizontal size={17} /><span>More</span></button>

      <button
        type="button"
        className={`st-fx-tool ${effectsOpen ? 'is-on' : ''}`}
        onClick={onOpenEffects}
        aria-pressed={effectsOpen}
        title="Open or close the effects chain for the selected track, bus or master"
      >
        <SlidersHorizontal size={15} /><span>{tr('effects')}</span>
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
        <Grid3x3 size={15} /><span>{tr('midiEditor')}</span>
      </button>

      <div className="st-toolbar-spacer" />

      <div className="st-bpm" role="group" aria-label="Tempo">
        <button type="button" className="st-toolbar-label st-bpm-label" onClick={onOpenTempo} title="Open Tempo & Meter">BPM</button>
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

function StudioToolsMenu({
  open, onClose, lang, onSetLanguage, onOpenMixer, onOpenTempo, onOpenLoops, onOpenLive, onOpenAnalyzer,
  onOpenSongtree, onOpenExport, onOpenSettings, hasPublished,
}) {
  const { tr } = useI18n();
  if (!open) return null;
  const items = [
    { id: 'mixer', icon: SlidersHorizontal, label: tr('mixer'), hint: 'Channel strips, pan, mute/solo, groups, buses, sends & automation', onClick: onOpenMixer },
    { id: 'tempo', icon: Clock3, label: tr('tempo'), hint: 'BPM, time signature & instant or gradual tempo changes', onClick: onOpenTempo },
    { id: 'loops', icon: ListMusic, label: tr('loopsBrowser'), hint: 'Audition loops and add follow-tempo clips', onClick: onOpenLoops },
    { id: 'live', icon: Radio, label: tr('liveMode'), hint: 'Play keys and pads live from your computer keyboard', onClick: onOpenLive },
    { id: 'analyzer', icon: Activity, label: `${tr('analyzer')} & Tuner`, hint: '2D/3D spectrum from mic or mix + chromatic tuner', onClick: onOpenAnalyzer },
    { id: 'songtree', icon: GitBranch, label: tr('songtree'), hint: hasPublished ? 'Branching collaboration on your published track' : 'Publish first, then collaborate in a Songtree', onClick: onOpenSongtree },
    { id: 'export', icon: Download, label: `${tr('export')} · Stems · MIDI`, hint: 'WAV/AIFF/FLAC mixdown, stems ZIP, project & MIDI exchange', onClick: onOpenExport },
    { id: 'settings', icon: Settings, label: tr('settings'), hint: 'Metronome, count-in, punch in/out, devices, export defaults', onClick: onOpenSettings },
  ];
  return (
    <>
      <div className="st-more-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="st-tools-menu" role="menu" aria-label="More studio tools">
        <div className="st-tools-head">
          <strong>Studio tools</strong>
          <button type="button" className="st-tools-close" onClick={onClose} aria-label="Close tools menu">×</button>
        </div>
        <div className="st-tools-list">
          {items.map(({ id, icon: Icon, label, hint, onClick }) => (
            <button key={id} type="button" role="menuitem" className={`st-tools-item is-${id}`} onClick={onClick}>
              <span className="st-tools-icon"><Icon size={16} /></span>
              <span className="st-tools-text"><strong>{label}</strong><small>{hint}</small></span>
            </button>
          ))}
        </div>
        <div className="st-tools-lang">
          <span className="st-tools-lang-label"><Languages size={13} /> Language</span>
          <div className="st-tools-lang-grid" role="group" aria-label="Studio language">
            {LANGUAGES.map((l) => (
              <button
                key={l.code}
                type="button"
                className={`st-lang-btn ${lang === l.code ? 'is-on' : ''}`}
                onClick={() => onSetLanguage(l.code)}
                aria-pressed={lang === l.code}
                title={l.label}
              >{l.short}</button>
            ))}
          </div>
        </div>
      </div>
    </>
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
  const [flayrTuneOpen, setFlayrTuneOpen] = useState(false);
  const [midiEditorClipId, setMidiEditorClipId] = useState(null);
  const [vocalTuneClipId, setVocalTuneClipId] = useState(null);
  const [apRecordTrackId, setApRecordTrackId] = useState(null);
  const [addTrackOpen, setAddTrackOpen] = useState(false);
  const [tempoOpen, setTempoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [loopsOpen, setLoopsOpen] = useState(false);
  const [analyzerOpen, setAnalyzerOpen] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const [mixerOpen, setMixerOpen] = useState(false);
  const [songtreeOpen, setSongtreeOpen] = useState(false);
  const [clipToolsClipId, setClipToolsClipId] = useState(null);
  const [fxScope, setFxScope] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);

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
    handleSelectClip, handleSelectTrack: handleSelectTrackRaw, deselectClip,
    addTrack, deleteTrack, renameTrack, toggleMute, toggleSolo, setTrackVolume, commitClip, deleteClip, duplicateClip, splitClip,
    addEffect, applyPreset, removeEffect, toggleEffectBypass, setEffectParam, updateEffect, moveEffect, clearTrackEffects,
    handleDropFiles, handleImportFiles, handleAddBeat, handleRecorded, handleMixdown, handleStemsExport, handlePublish,
    openBeat, openRecord: openRecordRaw, openPublish, reload,
    midiRecording, startMidiRecord, finishMidiRecord, midiRecordNoteOn, midiRecordNoteOff,
    addInstrumentTrack, setTrackInstrument, setInstrumentControls, resetInstrumentControls,
    setTrackAutoPitch, detectAutoPitchKey, updateMidiNotes,
    setTrackFlayrTune, subscribeFlayrMeter, getFlayrMeter, getFlayrChain,
    updateClipVocalTune, analyzeClipVocalTune,
    setTimeSignature, setTempoPoint, updateTempoPoint, removeTempoPoint,
    addGroup, renameGroup, toggleGroupMute, deleteGroup,
    addBus, updateBus, deleteBus, setTrackPan, setTrackGroup, setTrackOutput, setTrackSend,
    addAutomationLane, setAutomationPoint, setAutomationPointShape, removeAutomationPoint, removeAutomationLane,
    updateSettings, updateClipAudio, normalizeClip, autoSplitClip, insertLoop,
    attachSoundfont, removeSoundfont,
    exportProject, importProjectFile, exportMidiFile, importMidiFile,
  } = s;

  /** Select a track and point the Effects panel at it. */
  const selectTrack = useCallback((id) => {
    setFxScope(id || null);
    handleSelectTrackRaw(id);
  }, [handleSelectTrackRaw]);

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
  const clipToolsClip = clipToolsClipId
    ? (doc?.clips || []).find((c) => c.id === clipToolsClipId) || null
    : null;
  const clipToolsTrack = clipToolsClip
    ? (doc?.tracks || []).find((t) => t.id === clipToolsClip.trackId) || null
    : null;
  const clipToolsOpen = Boolean(clipToolsClip && clipToolsTrack);
  const modalOpen = beatOpen || recordOpen || publishOpen || midiEditorOpen || addTrackOpen || vocalTuneOpen || flayrTuneOpen
    || tempoOpen || settingsOpen || exportOpen || loopsOpen || analyzerOpen || liveOpen || mixerOpen || songtreeOpen || clipToolsOpen;
  const modalOpenRef = useRef(false);
  modalOpenRef.current = modalOpen;
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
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
  const flayrTuneOpenRef = useRef(false);
  flayrTuneOpenRef.current = flayrTuneOpen;
  const midiEditorClipIdRef = useRef(null);
  midiEditorClipIdRef.current = midiEditorOpen ? midiEditorClipId : null;
  const vocalTuneClipIdRef = useRef(null);
  vocalTuneClipIdRef.current = vocalTuneOpen ? vocalTuneClipId : null;
  const selectedTrackIdRef = useRef(null);
  selectedTrackIdRef.current = selectedTrackId;
  const fxScopeRef = useRef(null);
  fxScopeRef.current = fxScope;

  // ---- Effects scope: any track, any bus ('bus:<id>') or 'master' ----
  const effectiveFxScope = fxScope || selectedTrackId || 'master';
  const fxBus = effectiveFxScope.startsWith('bus:')
    ? (doc?.buses || []).find((b) => `bus:${b.id}` === effectiveFxScope) || null
    : null;
  const fxTrack = effectiveFxScope !== 'master' && !effectiveFxScope.startsWith('bus:')
    ? (doc?.tracks || []).find((t) => t.id === effectiveFxScope) || null
    : null;
  const fxTarget = fxTrack
    ? fxTrack
    : fxBus
      ? { id: `bus:${fxBus.id}`, name: `Bus · ${fxBus.name}`, color: fxBus.color || '#8b95a1', effects: fxBus.effects || [] }
      : { id: 'master', name: 'Master', color: '#f12c18', effects: doc?.masterEffects || [] };
  const fxScopeOptions = useMemo(() => {
    if (!doc) return [];
    const tracks = (doc.tracks || []).map((t) => ({ value: t.id, label: `${t.name} · ${(t.effects || []).length} fx`, group: 'Tracks' }));
    const buses = (doc.buses || []).map((b) => ({ value: `bus:${b.id}`, label: `Bus · ${b.name} · ${(b.effects || []).length} fx`, group: 'Buses' }));
    const master = [{ value: 'master', label: `Master · ${(doc.masterEffects || []).length} fx`, group: 'Master' }];
    return [...tracks, ...buses, ...master];
  }, [doc]);

  // Drop a bus/master scope that disappeared (bus deleted, project reloaded, undo).
  useEffect(() => {
    if (!fxScope || !doc) return;
    if (fxScope === 'master') return;
    if (fxScope.startsWith('bus:')) {
      if (!(doc.buses || []).some((b) => `bus:${b.id}` === fxScope)) setFxScope(null);
    } else if (!(doc.tracks || []).some((t) => t.id === fxScope)) {
      setFxScope(null);
    }
  }, [doc, fxScope]);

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

  // Clip Tools closes if its clip disappears (delete, undo, reload).
  useEffect(() => {
    if (!clipToolsClipId) return;
    if (doc && !(doc.clips || []).some((c) => c.id === clipToolsClipId)) setClipToolsClipId(null);
  }, [doc, clipToolsClipId]);

  const openMicRecord = useCallback(() => {
    setApRecordTrackId(null);
    openRecordRaw();
  }, [openRecordRaw]);

  const openRecordWithAutoPitch = useCallback((trackId) => {
    const cur = docRef.current;
    const audioTracks = (cur?.tracks || []).filter((t) => t.type !== 'instrument');
    const t = audioTracks.find((x) => x.id === (trackId || selectedTrackIdRef.current)) || audioTracks[0];
    if (!t) { toast('Add an audio track before recording with AutoPitch.', 'info'); return; }
    if (selectedTrackIdRef.current !== t.id) selectTrack(t.id);
    setApRecordTrackId(t.id);
    openRecordRaw();
  }, [selectTrack, openRecordRaw, toast]);

  const actionsRef = useRef({});
  actionsRef.current = {
    toggle, undo, redo, handleManualSave, deleteClip, zoomIn, zoomOut, deselectClip, seek, setPlayhead, pause,
    openRecord: openMicRecord,
  };

  const notifyFxLimit = useCallback(() => {
    toast(`Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)`, 'info');
  }, [toast]);

  const closeSidePanels = useCallback(() => {
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setFlayrTuneOpen(false);
    setVocalTuneClipId(null);
    setMenuOpen(false);
  }, []);

  /** Open the effects panel for a scope: a track id, a bus ('bus:<id>') or 'master'. */
  const openScopeEffects = useCallback((scope) => {
    if (!scope) return;
    setFxScope(scope);
    if (!scope.startsWith('bus:') && scope !== 'master') {
      if (docRef.current?.tracks.some((t) => t.id === scope) && selectedTrackIdRef.current !== scope) selectTrack(scope);
    }
    setMixerOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setFlayrTuneOpen(false);
    setVocalTuneClipId(null);
    setMenuOpen(false);
    setEffectsOpen(true);
  }, [selectTrack]);

  const openEffectsFor = useCallback((trackId) => {
    if (!trackId) {
      setEffectsOpen((open) => !open);
      return;
    }
    const cur = docRef.current;
    const scopeNow = fxScopeRef.current || selectedTrackIdRef.current || 'master';
    if (effectsOpenRef.current && scopeNow === trackId) {
      setEffectsOpen(false);
      return;
    }
    if (selectedTrackIdRef.current !== trackId) selectTrack(trackId);
    setFxScope(trackId);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setFlayrTuneOpen(false);
    setVocalTuneClipId(null);
    setMenuOpen(false);
    setEffectsOpen(true);
  }, [selectTrack]);

  const toggleEffects = useCallback(() => {
    if (effectsOpenRef.current) { setEffectsOpen(false); return; }
    const cur = docRef.current;
    const sel = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (sel) openEffectsFor(sel.id);
    else openScopeEffects('master');
  }, [openEffectsFor, openScopeEffects]);

  /* ---- Advanced tools & modals ---- */
  const openTempo = useCallback(() => { closeSidePanels(); setTempoOpen(true); }, [closeSidePanels]);
  const openSettings = useCallback(() => { closeSidePanels(); setSettingsOpen(true); }, [closeSidePanels]);
  const openExport = useCallback(() => { closeSidePanels(); setExportOpen(true); }, [closeSidePanels]);
  const openLoops = useCallback(() => { closeSidePanels(); setLoopsOpen(true); }, [closeSidePanels]);
  const openAnalyzer = useCallback(() => { closeSidePanels(); setAnalyzerOpen(true); }, [closeSidePanels]);
  const openLive = useCallback(() => { closeSidePanels(); setLiveOpen(true); }, [closeSidePanels]);
  const openMixer = useCallback(() => { closeSidePanels(); setMixerOpen(true); }, [closeSidePanels]);
  const openSongtree = useCallback(() => { closeSidePanels(); setSongtreeOpen(true); }, [closeSidePanels]);
  const openClipTools = useCallback((clipOrId) => {
    const id = typeof clipOrId === 'string' ? clipOrId : clipOrId?.id;
    if (!id) return;
    closeSidePanels();
    setClipToolsClipId(id);
  }, [closeSidePanels]);
  const toggleMenu = useCallback(() => setMenuOpen((v) => !v), []);
  const setLanguage = useCallback((code) => {
    updateSettings({ language: code });
    setMenuOpen(false);
  }, [updateSettings]);
  const pickFxScope = useCallback((scope) => {
    if (!scope) return;
    setFxScope(scope);
    if (!scope.startsWith('bus:') && scope !== 'master' && selectedTrackIdRef.current !== scope) selectTrack(scope);
  }, [selectTrack]);

  const toggleInstruments = useCallback(() => {
    if (instrumentsOpenRef.current) { setInstrumentsOpen(false); return; }
    setEffectsOpen(false);
    setAutoPitchOpen(false);
    setFlayrTuneOpen(false);
    setVocalTuneClipId(null);
    setInstrumentsOpen(true);
  }, []);

  const openAddTrack = useCallback(() => {
    closeSidePanels();
    setAddTrackOpen(true);
  }, [closeSidePanels]);

  const toggleAutoPitch = useCallback(() => {
    if (autoPitchOpenRef.current) { setAutoPitchOpen(false); return; }
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setFlayrTuneOpen(false);
    setVocalTuneClipId(null);
    const cur = docRef.current;
    const sel = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (sel && sel.type === 'instrument') {
      const firstAudio = cur.tracks.find((t) => t.type !== 'instrument');
      if (firstAudio) selectTrack(firstAudio.id);
    }
    setAutoPitchOpen(true);
  }, [selectTrack]);

  const openFlayrTune = useCallback(() => {
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setVocalTuneClipId(null);
    setMenuOpen(false);
    const cur = docRef.current;
    const sel = cur?.tracks.find((t) => t.id === selectedTrackIdRef.current);
    if (sel && sel.type === 'instrument') {
      const firstAudio = cur.tracks.find((t) => t.type !== 'instrument');
      if (firstAudio) selectTrack(firstAudio.id);
    }
    setFlayrTuneOpen(true);
  }, [selectTrack]);

  const toggleFlayrTune = useCallback(() => {
    if (flayrTuneOpenRef.current) { setFlayrTuneOpen(false); return; }
    openFlayrTune();
  }, [openFlayrTune]);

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
    if (selectedTrackIdRef.current !== clip.trackId) selectTrack(clip.trackId);
    handleSelectClip(clip.id, clip.trackId);
    setVocalTuneClipId(null);
    setFlayrTuneOpen(false);
    setMidiEditorClipId(clip.id);
    return true;
  }, [handleSelectClip, selectTrack, toast]);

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
    if (selectedTrackIdRef.current !== clip.trackId) selectTrack(clip.trackId);
    handleSelectClip(clip.id, clip.trackId);
    setEffectsOpen(false);
    setInstrumentsOpen(false);
    setAutoPitchOpen(false);
    setFlayrTuneOpen(false);
    setAddTrackOpen(false);
    setVocalTuneClipId(clip.id);
    return true;
  }, [handleSelectClip, selectTrack, pause, toast]);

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
      setFlayrTuneOpen(false);
      setInstrumentsOpen(true);
      startMidiRecord(selTrack.id);
      return;
    }
    openMicRecord();
  }, [finishMidiRecord, midiRecording, openMicRecord, startMidiRecord]);

  useEffect(() => {
    document.title = doc?.title ? `${doc.title} — Studio — BandCraft` : 'Studio — BandCraft';
    return () => { document.title = 'BandCraft'; };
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
        setFlayrTuneOpen(false);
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
        if (menuOpenRef.current) { e.preventDefault(); setMenuOpen(false); return; }
        if (effectsOpenRef.current) { e.preventDefault(); setEffectsOpen(false); return; }
        if (instrumentsOpenRef.current) { e.preventDefault(); setInstrumentsOpen(false); return; }
        if (autoPitchOpenRef.current) { e.preventDefault(); setAutoPitchOpen(false); return; }
        if (!typing) actionsRef.current.deselectClip?.();
        return;
      }
      if (typing || modalOpenRef.current || menuOpenRef.current) return;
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
  const otherModalOpen = beatOpen || recordOpen || publishOpen || midiEditorOpen || addTrackOpen || vocalTuneOpen || flayrTuneOpen
    || tempoOpen || settingsOpen || exportOpen || loopsOpen || analyzerOpen || liveOpen || mixerOpen || songtreeOpen || clipToolsOpen;
  const publishedTrackId = projectInfo?.publishedTrack?.id || null;
  const beatsPerBar = (() => { const sig = normalizeTimeSignature(doc.timeSignature); return Math.max(1, sig.beatsPerBar || (sig.num * (4 / sig.den))); })();
  const lang = doc.settings?.language || 'en';

  return (
    <I18nProvider lang={lang}>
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
        onMixdown={openExport}
        onOpenPublish={openPublish}
        onOpenBeatMaker={openBeat}
        onOpenImport={pickImport}
        onOpenRecord={openMicRecord}
        onOpenSettings={openSettings}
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
        flayrTuneOpen={flayrTuneOpen}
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
        onOpenFlayrTune={toggleFlayrTune}
        onOpenMidiEditor={openMidiEditorFromToolbar}
        onBpmDraft={setBpmDraft}
        onBpmCommit={commitBpm}
        onBpmNudge={nudgeBpm}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onOpenTempo={openTempo}
        menuOpen={menuOpen}
        onToggleMenu={toggleMenu}
      />

      <StudioToolsMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        lang={lang}
        onSetLanguage={setLanguage}
        onOpenMixer={openMixer}
        onOpenTempo={openTempo}
        onOpenLoops={openLoops}
        onOpenLive={openLive}
        onOpenAnalyzer={openAnalyzer}
        onOpenSongtree={openSongtree}
        onOpenExport={openExport}
        onOpenSettings={openSettings}
        hasPublished={Boolean(publishedTrackId)}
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
            effectsTrackId={effectsOpen ? (fxTrack?.id || null) : null}
            autoPitchOpen={autoPitchOpen}
            flayrTuneOpen={flayrTuneOpen}
            onSeek={seek}
            onSelectClip={handleSelectClip}
            onSelectTrack={selectTrack}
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
            onOpenFlayrTune={openFlayrTune}
            onOpenClipTools={openClipTools}
            onSplitClip={splitClip}
            onDuplicateClip={duplicateClip}
            onDeleteClip={deleteClip}
          />
          <EffectsPanel
            open={effectsOpen}
            onClose={() => setEffectsOpen(false)}
            track={fxTarget}
            tracks={doc.tracks}
            scope={effectiveFxScope}
            scopeOptions={fxScopeOptions}
            onPickScope={pickFxScope}
            onPickTrack={selectTrack}
            onAddEffect={(slug) => addEffect(effectiveFxScope, slug)}
            onApplyPreset={(slug, opts) => applyPreset(effectiveFxScope, slug, opts)}
            onRemoveEffect={(effectId) => removeEffect(effectiveFxScope, effectId)}
            onToggleBypass={(effectId) => toggleEffectBypass(effectiveFxScope, effectId)}
            onSetParam={(effectId, paramSlug, value) => setEffectParam(effectiveFxScope, effectId, paramSlug, value)}
            onMoveEffect={(from, to) => moveEffect(effectiveFxScope, from, to)}
            onClearEffects={() => clearTrackEffects(effectiveFxScope)}
            onUpdateEffect={(effectId, updatePatch) => updateEffect(effectiveFxScope, effectId, updatePatch)}
            onLimit={notifyFxLimit}
          />
          <InstrumentsPanel
            open={instrumentsOpen}
            blocked={otherModalOpen}
            onClose={() => setInstrumentsOpen(false)}
            track={targetTrack || null}
            tracks={doc.tracks}
            bpm={doc.bpm}
            onPickTrack={selectTrack}
            onAddInstrumentTrack={addInstrumentTrack}
            onSetInstrument={setTrackInstrument}
            onSetControl={setInstrumentControls}
            onResetControls={resetInstrumentControls}
            midiRecording={midiRecording}
            onStartMidiRecord={startMidiRecord}
            onStopMidiRecord={finishMidiRecord}
            onRecordNoteOn={midiRecordNoteOn}
            onRecordNoteOff={midiRecordNoteOff}
            soundfonts={doc.soundfonts || []}
            onAttachSoundfont={attachSoundfont}
            onRemoveSoundfont={removeSoundfont}
          />
          <AutoPitchPanel
            open={autoPitchOpen}
            onClose={() => setAutoPitchOpen(false)}
            tracks={doc.tracks}
            selectedTrackId={selectedTrackId}
            onPickTrack={selectTrack}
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
        maxTracks={MAX_TRACKS}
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
        doc={doc}
        settings={doc.settings || {}}
        onUpdateSettings={updateSettings}
        bpm={doc.bpm}
        beatsPerBar={beatsPerBar}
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
      <FlayrTuneEditor
        open={flayrTuneOpen}
        onClose={() => setFlayrTuneOpen(false)}
        tracks={doc.tracks}
        selectedTrackId={selectedTrackId}
        onPickTrack={selectTrack}
        onSetFlayrTune={setTrackFlayrTune}
        playing={playing}
        playhead={playhead}
        onTogglePlay={toggle}
        subscribeFlayrMeter={subscribeFlayrMeter}
        getFlayrMeter={getFlayrMeter}
        getFlayrChain={getFlayrChain}
      />
      <PublishModal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        projectId={projectId}
        projectTitle={doc.title}
        existing={projectInfo.publishedTrack}
        onPublish={handlePublish}
      />

      {/* ---- Advanced feature modals ---- */}
      <TempoMeterModal
        open={tempoOpen}
        onClose={() => setTempoOpen(false)}
        doc={doc}
        playhead={playhead}
        onSetTimeSignature={setTimeSignature}
        onSetTempoPoint={setTempoPoint}
        onUpdateTempoPoint={updateTempoPoint}
        onRemoveTempoPoint={removeTempoPoint}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        doc={doc}
        onUpdateSettings={updateSettings}
      />
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        doc={doc}
        mixing={mixing}
        onUpdateSettings={updateSettings}
        onMixdown={handleMixdown}
        onStemsExport={handleStemsExport}
        onExportProject={exportProject}
        onImportProject={importProjectFile}
        onExportMidi={exportMidiFile}
        onImportMidi={importMidiFile}
        onOpenImportAudio={pickImport}
        onOpenLoops={openLoops}
      />
      <LoopBrowserModal
        open={loopsOpen}
        onClose={() => setLoopsOpen(false)}
        doc={doc}
        playhead={playhead}
        onInsertLoop={insertLoop}
      />
      <AnalyzerModal
        open={analyzerOpen}
        onClose={() => setAnalyzerOpen(false)}
        doc={doc}
        playhead={playhead}
      />
      <LivePerformanceModal
        open={liveOpen}
        onClose={() => setLiveOpen(false)}
        doc={doc}
        tracks={doc.tracks}
        selectedTrackId={selectedTrackId}
        onPickTrack={selectTrack}
      />
      <MixerModal
        open={mixerOpen}
        onClose={() => setMixerOpen(false)}
        doc={doc}
        playhead={playhead}
        selectedTrackId={selectedTrackId}
        onSelectTrack={selectTrack}
        onSetVolume={setTrackVolume}
        onSetPan={setTrackPan}
        onToggleMute={toggleMute}
        onToggleSolo={toggleSolo}
        onSetGroup={setTrackGroup}
        onSetOutput={setTrackOutput}
        onSetSend={setTrackSend}
        onAddGroup={addGroup}
        onRenameGroup={renameGroup}
        onToggleGroupMute={toggleGroupMute}
        onDeleteGroup={deleteGroup}
        onAddBus={addBus}
        onUpdateBus={updateBus}
        onDeleteBus={deleteBus}
        onOpenEffects={openScopeEffects}
        onAddAutomationLane={addAutomationLane}
        onSetAutomationPoint={setAutomationPoint}
        onSetAutomationPointShape={setAutomationPointShape}
        onRemoveAutomationPoint={removeAutomationPoint}
        onRemoveAutomationLane={removeAutomationLane}
      />
      <SongtreeModal
        open={songtreeOpen}
        onClose={() => setSongtreeOpen(false)}
        trackId={publishedTrackId}
        trackTitle={projectInfo?.publishedTrack?.title || doc.title}
        user={user}
        onOpenPublish={openPublish}
      />
      <ClipToolsModal
        open={clipToolsOpen}
        onClose={() => setClipToolsClipId(null)}
        doc={doc}
        clip={clipToolsClip}
        track={clipToolsTrack}
        onUpdateClipAudio={updateClipAudio}
        onNormalizeClip={normalizeClip}
        onAutoSplitClip={autoSplitClip}
      />
    </div>
    </I18nProvider>
  );
}
