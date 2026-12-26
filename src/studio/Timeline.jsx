import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AudioLines, AudioWaveform, Copy, Drum, KeyboardMusic, Mic2, Pencil, Plus, Scissors, SlidersHorizontal, Sparkles, Trash2, UploadCloud, Volume2, Wand2, Waves,
} from 'lucide-react';
import { clipFadeLengths, computeWaveformPeaks, loadAudioBuffer, peekBuffer } from './audio.js';
import { MAX_EFFECTS_PER_TRACK } from './effectsCatalog.js';
import { getInstrument } from './instrumentsCatalog.js';
import {
  MAX_TRACKS, MIN_CLIP, TRACK_H, docContentEnd, round3, snapTime, timelineDurationFor, waveformPath,
} from './model.js';
import { normalizeTimeSignature } from './tempo.js';

const EMPTY = [];

function audioFilesFrom(list) {
  const all = Array.from(list || []);
  return {
    total: all.length,
    files: all.filter((f) => /^audio\//i.test(f.type || '') || /\.(wav|wave|mp3|ogg|oga|webm|m4a|mp4|aac|flac)$/i.test(f.name || '')),
  };
}

/* ------------------------------------------------------------------ */
/* Clip                                                                */
/* ------------------------------------------------------------------ */

const KIND_LABEL = { beat: 'Beat', vocal: 'Voice', file: 'Audio', remix: 'Remix', midi: 'MIDI' };

const ClipView = React.memo(function ClipView({ clip, zoom, selected, onClipDown, onTrimDown, onFadeDown, onFadeReset, onOpenMidi, onOpenVocalTune }) {
  const width = Math.max(14, clip.duration * zoom);
  const left = clip.start * zoom;
  const isMidi = clip.kind === 'midi';
  const fades = isMidi ? { fadeIn: 0, fadeOut: 0 } : clipFadeLengths(clip);
  const fadeInPx = Math.min(width, fades.fadeIn * zoom);
  const fadeOutPx = Math.min(width, fades.fadeOut * zoom);
  const showFadeHandles = selected && !isMidi && width >= 34;
  const clipRef = useRef(null);
  const [detailPeaks, setDetailPeaks] = useState(null);

  /* Upgrade the stored 380-bucket outline to a high-resolution waveform from the
     real decoded audio when the clip is visible (cached per AudioBuffer). */
  useEffect(() => {
    if (isMidi || !clip.audioUrl) { setDetailPeaks(null); return undefined; }
    let cancelled = false;
    let observer = null;
    const upgrade = (buffer) => {
      if (cancelled || !buffer) return;
      try {
        const total = Math.max(1, Number(buffer.duration) || Number(clip.sourceDuration) || Number(clip.duration) || 1);
        const points = Math.max(1024, Math.min(8192, Math.round(total * 40)));
        const peaks = computeWaveformPeaks(buffer, points);
        if (!cancelled) setDetailPeaks(peaks);
      } catch { /* keep stored peaks */ }
    };
    const cached = peekBuffer(clip.audioUrl);
    if (cached) { upgrade(cached); return undefined; }
    const onBuffer = (e) => {
      if (e?.detail?.url === clip.audioUrl) upgrade(e.detail.buffer);
    };
    window.addEventListener('bandcraft:buffer', onBuffer);
    let disposed = false;
    const startLoad = () => {
      if (disposed) return;
      loadAudioBuffer(clip.audioUrl).then(upgrade).catch(() => { /* keep stored peaks */ });
    };
    const el = clipRef.current;
    if (el && typeof IntersectionObserver !== 'undefined') {
      const root = el.closest('.st-tl-scroll') || null;
      let started = false;
      const begin = () => {
        if (started || disposed) return;
        started = true;
        observer?.disconnect();
        observer = null;
        startLoad();
      };
      let visibleNow = false;
      if (root) {
        const er = el.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        visibleNow = er.right >= rr.left - 120 && er.left <= rr.right + 120
          && er.bottom >= rr.top - 120 && er.top <= rr.bottom + 120;
      }
      if (visibleNow) begin();
      else {
        observer = new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) begin();
        }, { root, rootMargin: '120px' });
        observer.observe(el);
      }
    } else startLoad();
    return () => {
      cancelled = true;
      disposed = true;
      observer?.disconnect();
      window.removeEventListener('bandcraft:buffer', onBuffer);
    };
  }, [isMidi, clip.audioUrl, clip.sourceDuration, clip.duration]);

  const waveD = useMemo(() => {
    if (isMidi) return '';
    const source = detailPeaks && detailPeaks.length ? detailPeaks : clip.peaks;
    if (!Array.isArray(source) || source.length === 0) return '';
    const total = Number(clip.sourceDuration) || Number(clip.duration) || 0;
    let visible = source;
    if (total > 0) {
      const len = source.length;
      const off = Math.max(0, Number(clip.offset) || 0);
      const end = Math.min(total, off + (Number(clip.duration) || 0));
      const a = Math.max(0, Math.min(len - 1, Math.floor((off / total) * len)));
      const b = Math.min(len, Math.max(a + 1, Math.ceil((end / total) * len)));
      if (a > 0 || b < len) visible = source.slice(a, b);
    }
    const maxPoints = Math.max(64, Math.min(2400, Math.round(width / 3)));
    return waveformPath(visible, maxPoints);
  }, [isMidi, detailPeaks, clip.peaks, clip.offset, clip.duration, clip.sourceDuration, width]);
  const label = KIND_LABEL[clip.kind] || 'Audio';
  const midiNotes = clip.notes || EMPTY;
  const midiRects = useMemo(() => {
    if (!isMidi || !midiNotes.length) return null;
    let lo = 127; let hi = 0;
    for (const n of midiNotes) { if (n.midi < lo) lo = n.midi; if (n.midi > hi) hi = n.midi; }
    const span = Math.max(4, hi - lo);
    const dur = Math.max(0.1, clip.duration);
    const rects = [];
    const maxRects = 420;
    for (let i = 0; i < midiNotes.length && rects.length < maxRects; i++) {
      const n = midiNotes[i];
      rects.push({
        id: n.id || `${i}-${n.midi}`,
        x: Math.max(0, (n.start / dur) * 240),
        w: Math.max(1.4, Math.min(240, (n.duration / dur) * 240)),
        y: 35 - ((n.midi - lo) / span) * 26.6,
      });
    }
    return rects;
  }, [isMidi, midiNotes, clip.duration]);

  return (
    <div
      ref={clipRef}
      className={`st-clip st-clip-${clip.kind || 'file'} ${isMidi ? 'st-clip-midi' : ''} ${selected ? 'selected' : ''}`}
      data-clip-id={clip.id}
      data-clip-kind={clip.kind || 'file'}
      style={{ left: `${left}px`, width: `${width}px` }}
      onPointerDown={(e) => onClipDown(e, clip)}
      onDoubleClick={(e) => {
        if (e.target.closest?.('.st-trim')) return;
        if (isMidi) { e.stopPropagation(); e.preventDefault(); onOpenMidi?.(clip); return; }
        if (onOpenVocalTune) { e.stopPropagation(); e.preventDefault(); onOpenVocalTune(clip); }
      }}
      role="button"
      tabIndex={-1}
      aria-label={isMidi
        ? `MIDI clip ${clip.name}, ${midiNotes.length} notes, starts at ${clip.start.toFixed(1)} seconds, ${clip.duration.toFixed(1)} seconds long. Double-click to open the MIDI Editor.`
        : `${label} clip ${clip.name}, starts at ${clip.start.toFixed(1)} seconds, ${clip.duration.toFixed(1)} seconds long. Double-click to open Vocal Tune Studio.`}
      aria-pressed={selected}
      title={isMidi ? 'Double-click to open the MIDI Editor' : 'Double-click to open Vocal Tune Studio — tune pitch, timing & vibrato'}
    >
      <div className="st-clip-head">
        {width > 56 && <span className="st-clip-kind">{isMidi && <KeyboardMusic size={10} aria-hidden="true" />}{label}</span>}
        {width > 40 && <span className="st-clip-name">{clip.name}</span>}
      </div>
      {isMidi ? (
        <div className="st-clip-wave st-clip-roll" aria-hidden="true">
          {midiRects ? (
            <svg viewBox="0 0 240 40" preserveAspectRatio="none" focusable="false">
              {midiRects.map((r) => (
                <rect key={r.id} x={r.x} y={r.y} width={r.w} height="3.4" rx="0.9" fill="currentColor" opacity="0.82" />
              ))}
            </svg>
          ) : (
            <span className="st-clip-pending">Empty MIDI clip — double-click to draw notes</span>
          )}
        </div>
      ) : (
        <div className="st-clip-wave" aria-hidden="true">
          {waveD
            ? <svg viewBox="0 0 240 40" preserveAspectRatio="none" focusable="false"><path d={waveD} fill="currentColor" /></svg>
            : <span className="st-clip-pending">Waveform loads on play</span>}
        </div>
      )}
      {!isMidi && (
        <>
          <span className="st-fade-shade st-fade-shade-in" aria-hidden="true" style={{ width: `${fadeInPx}px`, clipPath: 'polygon(0 0, 100% 0, 0 100%)' }} />
          <span className="st-fade-shade st-fade-shade-out" aria-hidden="true" style={{ width: `${fadeOutPx}px`, clipPath: 'polygon(0 0, 100% 0, 100% 100%)' }} />
        </>
      )}
      {showFadeHandles && (
        <>
          <button
            type="button"
            className="st-fade-handle st-fade-handle-in"
            tabIndex={-1}
            style={{ left: `${Math.max(12, Math.min(width - 12, fadeInPx))}px` }}
            aria-label={`Fade in for ${clip.name}: ${fades.fadeIn.toFixed(2)} seconds. Drag to change, double-click to reset.`}
            title={`Fade in ${fades.fadeIn.toFixed(2)} s — drag to change, double-click to reset`}
            onPointerDown={(e) => { e.stopPropagation(); onFadeDown?.(e, clip, 'in'); }}
            onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); onFadeReset?.(clip, 'in'); }}
          ><i><Waves size={8} aria-hidden="true" /></i></button>
          <button
            type="button"
            className="st-fade-handle st-fade-handle-out"
            tabIndex={-1}
            style={{ left: `${Math.max(12, Math.min(width - 12, width - fadeOutPx))}px` }}
            aria-label={`Fade out for ${clip.name}: ${fades.fadeOut.toFixed(2)} seconds. Drag to change, double-click to reset.`}
            title={`Fade out ${fades.fadeOut.toFixed(2)} s — drag to change, double-click to reset`}
            onPointerDown={(e) => { e.stopPropagation(); onFadeDown?.(e, clip, 'out'); }}
            onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); onFadeReset?.(clip, 'out'); }}
          ><i><Waves size={8} aria-hidden="true" /></i></button>
        </>
      )}
      {!isMidi && (
        <button
          type="button"
          className="st-trim st-trim-l"
          tabIndex={-1}
          aria-label={`Trim start of ${clip.name}`}
          onPointerDown={(e) => { e.stopPropagation(); onTrimDown(e, clip, 'left'); }}
        ><i /></button>
      )}
      <button
        type="button"
        className="st-trim st-trim-r"
        tabIndex={-1}
        aria-label={`Trim end of ${clip.name}`}
        onPointerDown={(e) => { e.stopPropagation(); onTrimDown(e, clip, 'right'); }}
      ><i /></button>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Lane                                                                */
/* ------------------------------------------------------------------ */

const Lane = React.memo(function Lane({
  track, index, clips, zoom, selectedClipId, dropTarget, onClipDown, onTrimDown, onFadeDown, onFadeReset, onLaneDown, onLaneSeek, onOpenMidi, onOpenVocalTune,
}) {
  const isInst = track.type === 'instrument';
  return (
    <div
      className={`st-lane ${isInst ? 'st-lane-inst' : ''} ${dropTarget ? 'drop-target' : ''}`}
      data-track-id={track.id}
      data-track-index={index}
      onPointerDown={(e) => { if (e.target.closest('.st-clip')) return; onLaneDown(track.id); }}
      onDoubleClick={(e) => {
        if (e.target.closest('.st-clip')) return;
        const rect = e.currentTarget.getBoundingClientRect();
        onLaneSeek(Math.max(0, (e.clientX - rect.left) / zoom));
      }}
    >
      {clips.length === 0 && (
        <span className="st-lane-empty" aria-hidden="true">
          {isInst ? 'Instrument lane — turn on Record MIDI in Instruments to capture notes here' : 'Drop audio here · double-click to place the playhead'}
        </span>
      )}
      {clips.map((clip) => (
        <ClipView
          key={clip.id}
          clip={clip}
          zoom={zoom}
          selected={selectedClipId === clip.id}
          onClipDown={onClipDown}
          onTrimDown={onTrimDown}
          onFadeDown={onFadeDown}
          onFadeReset={onFadeReset}
          onOpenMidi={onOpenMidi}
          onOpenVocalTune={onOpenVocalTune}
        />
      ))}
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Track header                                                        */
/* ------------------------------------------------------------------ */

const TrackHead = React.memo(function TrackHead({
  track, selected, clipCount, effectsOpen, onSelect, onOpenEffects, onToggleMute, onToggleSolo, onVolume, onRename, onDelete,
}) {
  const fxCount = track.effects?.length || 0;
  const fxActive = (track.effects || []).filter((e) => !e.bypass).length;
  const fxTitle = fxCount === 0
    ? 'Add effects to this track'
    : `Effects: ${fxCount} on chain · ${fxActive} active, ${fxCount - fxActive} bypassed — click to ${effectsOpen ? 'close' : 'open'}`;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(track.name);
  const inputRef = useRef(null);

  useEffect(() => { if (!editing) setDraft(track.name); }, [track.name, editing]);
  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commit = () => {
    const v = draft.trim().replace(/\s+/g, ' ').slice(0, 40);
    setEditing(false);
    if (v && v !== track.name) onRename(track.id, v);
    else setDraft(track.name);
  };
  const onKeyDown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); setDraft(track.name); setEditing(false); }
  };

  return (
    <div
      className={`st-tl-head ${selected ? 'selected' : ''}`}
      style={{ '--tc': track.color }}
      data-track-head={track.id}
      onPointerDown={(e) => { if (e.target.closest('button,input')) return; onSelect(track.id); }}
    >
      <div className="st-th-top">
        <span className="st-th-color" aria-hidden="true" />
        {editing ? (
          <input
            ref={inputRef}
            className="st-th-name-input"
            value={draft}
            maxLength={40}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={onKeyDown}
            aria-label="Track name"
          />
        ) : (
          <button
            type="button"
            className="st-th-name"
            onDoubleClick={() => setEditing(true)}
            onClick={(e) => { e.stopPropagation(); onSelect(track.id); }}
            title={`${track.name} — double-click to rename`}
          >
            {track.name}
          </button>
        )}
        <span className="st-th-count" title={`${clipCount} clip${clipCount === 1 ? '' : 's'} on this track`}>{clipCount}</span>
        {!editing && (
          <button
            type="button"
            className="st-th-icon st-th-edit"
            onClick={(e) => { e.stopPropagation(); setDraft(track.name); setEditing(true); }}
            aria-label={`Rename ${track.name}`}
            title="Rename track"
          ><Pencil size={12} /></button>
        )}
        <button
          type="button"
          className="st-th-icon st-th-del"
          onClick={(e) => { e.stopPropagation(); onDelete(track.id); }}
          aria-label={`Delete ${track.name}`}
          title="Delete track"
        ><Trash2 size={13} /></button>
      </div>
      {track.type !== 'instrument' && track.flayrTune?.enabled && (
        <div className="st-th-inst is-ft" title="Flayr Tune on — pitch correction active on this track">
          <Activity size={10} aria-hidden="true" />
          <span>Flayr Tune · On</span>
        </div>
      )}
      {(track.type === 'instrument' || track.autopitch?.enabled) && (
        <div
          className={`st-th-inst ${track.type === 'instrument' ? '' : 'is-ap'}`}
          title={track.type === 'instrument'
            ? `Virtual instrument: ${getInstrument(track.instrument?.id).name}`
            : `AutoPitch on · ${Math.round(track.autopitch?.level ?? 65)}% level`}
        >
          {track.type === 'instrument' ? <KeyboardMusic size={10} aria-hidden="true" /> : <AudioWaveform size={10} aria-hidden="true" />}
          <span>{track.type === 'instrument' ? getInstrument(track.instrument?.id).name : `AutoPitch · ${Math.round(track.autopitch?.level ?? 65)}%`}</span>
        </div>
      )}
      <div className="st-th-controls">
        <button
          type="button"
          className={`st-ms st-fx ${fxCount > 0 ? 'has-fx' : ''} ${effectsOpen ? 'on' : ''} ${fxCount > 0 && fxActive === 0 ? 'all-bypassed' : ''}`}
          onClick={(e) => { e.stopPropagation(); onOpenEffects(track.id); }}
          aria-pressed={effectsOpen}
          aria-label={`${effectsOpen ? 'Close' : 'Open'} effects for ${track.name} (${fxCount} effect${fxCount === 1 ? '' : 's'})`}
          title={fxTitle}
        >Fx{fxCount > 0 && <em>{fxCount}</em>}</button>
        <button
          type="button"
          className={`st-ms ${track.muted ? 'on mute' : ''}`}
          onClick={(e) => { e.stopPropagation(); onToggleMute(track.id); }}
          aria-pressed={track.muted}
          aria-label={`Mute ${track.name}`}
          title="Mute track"
        >M</button>
        <button
          type="button"
          className={`st-ms ${track.solo ? 'on solo' : ''}`}
          onClick={(e) => { e.stopPropagation(); onToggleSolo(track.id); }}
          aria-pressed={track.solo}
          aria-label={`Solo ${track.name}`}
          title="Solo track"
        >S</button>
        <div className="st-vol" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <Volume2 size={13} aria-hidden="true" />
          <input
            type="range"
            min="0"
            max="1.2"
            step="0.01"
            value={track.volume}
            onChange={(e) => onVolume(track.id, Number(e.target.value))}
            style={{ '--pct': `${Math.round((Math.min(1.2, track.volume) / 1.2) * 100)}%` }}
            aria-label={`${track.name} volume`}
            title={`Volume ${Math.round(track.volume * 100)}%`}
          />
        </div>
      </div>
      <div className="st-th-meter" aria-hidden="true"><i style={{ width: `${Math.round((Math.min(1.2, track.volume) / 1.2) * 100)}%` }} /></div>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Track tools bar — selected track Effects / Auto-tune / Instruments  */
/* ------------------------------------------------------------------ */

const TrackBar = React.memo(function TrackBar({
  track, effectsOpen, autoPitchOpen, flayrTuneOpen, onOpenEffects, onOpenAutoPitch, onOpenFlayrTune, onOpenInstruments,
}) {
  const fxCount = track.effects?.length || 0;
  const isInst = track.type === 'instrument';
  const apOn = !isInst && Boolean(track.autopitch?.enabled);
  const ftOn = !isInst && Boolean(track.flayrTune?.enabled);
  return (
    <div className="st-trackbar" role="toolbar" aria-label="Track tools">
      <div className="st-trackbar-who" title={`Selected track: ${track.name}`}>
        <i className="st-trackbar-dot" style={{ background: track.color }} aria-hidden="true" />
        <span className="st-trackbar-name">{track.name}</span>
      </div>
      <button
        type="button"
        className={`st-tb-btn st-tb-fx ${effectsOpen ? 'is-on' : ''} ${fxCount > 0 ? 'has-fx' : ''}`}
        onClick={() => onOpenEffects(track.id)}
        aria-pressed={effectsOpen}
        title={`Open the effects chain for ${track.name} (${fxCount} effect${fxCount === 1 ? '' : 's'})`}
      >
        <SlidersHorizontal size={14} /><span>Effects</span><em>{fxCount}/{MAX_EFFECTS_PER_TRACK}</em>
      </button>
      <button
        type="button"
        className={`st-tb-btn st-tb-ap ${autoPitchOpen ? 'is-on' : ''} ${apOn ? 'has-ap' : ''}`}
        onClick={onOpenAutoPitch}
        aria-pressed={autoPitchOpen}
        title={isInst
          ? 'Auto-tune — opens AutoPitch and picks an audio track'
          : `Auto-tune ${track.name} with AutoPitch (presets, key, scale, harmonies)`}
      >
        <Wand2 size={14} /><span>Auto-tune</span><em>{apOn ? 'On' : 'Off'}</em>
      </button>
      {!isInst && (
        <button
          type="button"
          className={`st-tb-btn st-tb-ft ${flayrTuneOpen ? 'is-on' : ''} ${ftOn ? 'has-ft' : ''}`}
          onClick={onOpenFlayrTune}
          aria-pressed={flayrTuneOpen}
          title={`Flayr Tune ${ftOn ? 'on' : 'off'} for ${track.name} — pitch correction: Studio/Live mode, formants, vibrato, MIDI targets and Graph editor`}
        >
          <Activity size={14} /><span>Flayr Tune</span><em>{ftOn ? 'On' : 'Off'}</em>
        </button>
      )}
      {isInst && (
        <button
          type="button"
          className="st-tb-btn st-tb-inst"
          onClick={() => onOpenInstruments(track.id)}
          title={`Open Virtual Instruments for ${track.name}`}
        >
          <KeyboardMusic size={14} /><span>Instruments</span>
        </button>
      )}
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Clip actions bar — floating toolbar for the selected clip           */
/* ------------------------------------------------------------------ */

const ClipBar = React.memo(function ClipBar({
  clip, splitOk, onOpenMidi, onOpenVocalTune, onOpenClipTools, onSplitClip, onDuplicateClip, onDeleteClip,
}) {
  const isMidi = clip.kind === 'midi';
  return (
    <div className="st-clipbar" role="toolbar" aria-label="Selected clip actions">
      <span className="st-clipbar-name" title={clip.name}>{clip.name}</span>
      <button
        type="button"
        className="st-cb-btn is-tools"
        onClick={() => onOpenClipTools?.(clip)}
        title={isMidi ? 'Clip info — MIDI clips open in the MIDI Editor' : 'Clip Tools — gain, time stretch, pitch shift, follow tempo, normalize & auto split'}
        aria-label="Open Clip Tools"
      >
        <SlidersHorizontal size={14} /><span>Tools</span>
      </button>
      {isMidi && (
        <button type="button" className="st-cb-btn is-midi" onClick={() => onOpenMidi?.(clip)} title="Open this clip in the MIDI Editor">
          <KeyboardMusic size={14} /><span>MIDI Editor</span>
        </button>
      )}
      {!isMidi && (
        <button type="button" className="st-cb-btn is-tune" onClick={() => onOpenVocalTune?.(clip)} title="Open in Vocal Tune Studio — auto or manually tune pitch, timing, formants &amp; vibrato" aria-label="Open this clip in Vocal Tune Studio">
          <AudioLines size={14} /><span>Tune</span>
        </button>
      )}
      <button
        type="button"
        className="st-cb-btn"
        onClick={() => onSplitClip(clip.id)}
        disabled={!splitOk}
        title={splitOk ? 'Split the clip at the playhead' : 'Move the playhead inside the clip to split it'}
      ><Scissors size={14} /><span>Split</span></button>
      <button type="button" className="st-cb-btn" onClick={() => onDuplicateClip(clip.id)} title="Duplicate this clip after itself">
        <Copy size={14} /><span>Duplicate</span>
      </button>
      <button type="button" className="st-cb-btn danger" onClick={() => onDeleteClip(clip.id)} title="Delete this clip">
        <Trash2 size={14} /><span>Delete</span>
      </button>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */

export default function Timeline({
  doc, zoom, playhead, playing, selectedClip, selectedClipId, selectedTrackId, effectsTrackId,
  autoPitchOpen, flayrTuneOpen, onSeek, onSelectClip, onSelectTrack, onAddTrack, onDeleteTrack, onRenameTrack,
  onToggleMute, onToggleSolo, onTrackVolume, onCommitClip, onDropFiles,
  onOpenEffects, onOpenBeatMaker, onOpenImport, onOpenRecord, onOpenMidi, onOpenInstruments,
  onOpenAutoPitch, onOpenVocalTune, onOpenFlayrTune, onOpenClipTools, onSplitClip, onDuplicateClip, onDeleteClip,
}) {
  const scrollRef = useRef(null);
  const rulerRef = useRef(null);
  const headerWidthFor = () => {
    if (typeof window === 'undefined') return 172;
    if (window.matchMedia('(max-width: 560px)').matches) return 124;
    if (window.matchMedia('(max-width: 700px)').matches) return 146;
    return 172;
  };
  const [headerW, setHeaderW] = useState(headerWidthFor);
  const [dropTrackId, setDropTrackId] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const docRef = useRef(doc); docRef.current = doc;
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const headerWRef = useRef(headerW); headerWRef.current = headerW;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mqSmall = window.matchMedia('(max-width: 560px)');
    const mqMid = window.matchMedia('(max-width: 700px)');
    const apply = () => setHeaderW(mqSmall.matches ? 124 : mqMid.matches ? 146 : 172);
    apply();
    const add = (mq) => {
      if (mq.addEventListener) mq.addEventListener('change', apply);
      else if (mq.addListener) mq.addListener(apply);
    };
    const remove = (mq) => {
      if (mq.removeEventListener) mq.removeEventListener('change', apply);
      else if (mq.removeListener) mq.removeListener(apply);
    };
    add(mqSmall);
    add(mqMid);
    return () => {
      remove(mqSmall);
      remove(mqMid);
    };
  }, []);

  const contentEnd = useMemo(() => docContentEnd(doc), [doc]);
  const timelineDuration = timelineDurationFor(contentEnd);
  const timelineDurationRef = useRef(timelineDuration); timelineDurationRef.current = timelineDuration;
  const totalWidth = Math.max(320, timelineDuration * zoom);
  const bpm = doc.bpm || 92;
  const beatDur = 60 / bpm;
  const timeSig = normalizeTimeSignature(doc.timeSignature);
  const beatsPerBar = Math.max(1, timeSig.num * (4 / timeSig.den));
  const barDur = beatDur * beatsPerBar;

  const clipsByTrack = useMemo(() => {
    const map = new Map();
    for (const t of doc.tracks) map.set(t.id, []);
    for (const c of doc.clips) {
      const arr = map.get(c.trackId);
      if (arr) arr.push(c);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.start - b.start);
    return map;
  }, [doc.tracks, doc.clips]);

  /* Ruler ticks */
  const rulerTicks = useMemo(() => {
    const barPx = barDur * zoom;
    const count = Math.max(1, Math.ceil(timelineDuration / barDur));
    let labelEvery = 1;
    while (barPx * labelEvery < 44) labelEvery *= 2;
    const ticks = [];
    for (let b = 0; b < count; b++) {
      ticks.push({ key: b, x: b * barPx, label: b % labelEvery === 0 ? b + 1 : null });
    }
    return ticks;
  }, [barDur, zoom, timelineDuration]);

  /* Follow the playhead during playback */
  useEffect(() => {
    if (!playing) return;
    const el = scrollRef.current;
    if (!el) return;
    const absX = headerW + playhead * zoom;
    const viewLeft = el.scrollLeft + headerW;
    const viewRight = el.scrollLeft + el.clientWidth;
    const laneW = Math.max(120, el.clientWidth - headerW);
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (absX + 80 > viewRight) {
      el.scrollLeft = Math.max(0, Math.min(maxScroll, absX - headerW - laneW * 0.35));
    } else if (absX < viewLeft + 16) {
      el.scrollLeft = Math.max(0, Math.min(maxScroll, absX - headerW - 28));
    }
  }, [playhead, playing, zoom, headerW]);

  /* ----------------------------- Ruler seek ----------------------------- */

  const timeFromClientX = (clientX) => {
    const el = rulerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(timelineDurationRef.current, (clientX - rect.left) / zoomRef.current));
  };

  const onRulerPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const el = rulerRef.current;
    if (!el) return;
    onSeek(timeFromClientX(e.clientX));
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    const onMove = (ev) => onSeek(timeFromClientX(ev.clientX));
    const onUp = (ev) => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      try { el.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  /* ----------------------------- Clip drag ------------------------------ */

  const startClipDrag = useCallback((e, clip) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    const target = e.currentTarget;
    const docNow = docRef.current;
    const z = zoomRef.current;
    onSelectClip(clip.id, clip.trackId);

    const step = 60 / (docNow.bpm || 92) / 4;
    const trackIndex = Math.max(0, docNow.tracks.findIndex((t) => t.id === clip.trackId));
    const startX = e.clientX;
    const startY = e.clientY;
    const scrollEl = scrollRef.current;
    const startScroll = scrollEl ? scrollEl.scrollLeft : 0;
    const prevTransform = el.style.transform;
    const prevZ = el.style.zIndex;
    let moved = false;
    let cleaned = false;
    let targetStart = clip.start;
    let targetTrackId = clip.trackId;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      el.classList.remove('st-clip-held', 'st-clip-moving');
      el.style.transform = prevTransform;
      el.style.zIndex = prevZ;
      try { target.releasePointerCapture(e.pointerId); } catch { /* noop */ }
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      setDropTrackId(null);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); cleanup(); } };
    const onMove = (ev) => {
      if (cleaned) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      if (!moved) { moved = true; el.classList.add('st-clip-moving'); }
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      el.style.zIndex = '40';
      const scrollDelta = scrollEl ? scrollEl.scrollLeft - startScroll : 0;
      const rawStart = Math.max(0, clip.start + (dx + scrollDelta) / z);
      targetStart = ev.altKey ? Math.round(rawStart * 100) / 100 : snapTime(rawStart, step);
      const list = docRef.current.tracks;
      const ti = Math.max(0, Math.min(list.length - 1, trackIndex + Math.round(dy / TRACK_H)));
      targetTrackId = list[ti]?.id || clip.trackId;
      const wanted = targetTrackId === clip.trackId ? null : targetTrackId;
      setDropTrackId((prev) => (prev === wanted ? prev : wanted));
      if (scrollEl) {
        const sr = scrollEl.getBoundingClientRect();
        const leftEdge = sr.left + headerWRef.current + 40;
        const rightEdge = sr.right - 46;
        if (ev.clientX > rightEdge) scrollEl.scrollLeft += 14;
        else if (ev.clientX < leftEdge && scrollEl.scrollLeft > 0) scrollEl.scrollLeft -= 14;
      }
    };
    const onUp = () => {
      const wasMoved = moved;
      const patch = { start: round3(targetStart), trackId: targetTrackId };
      cleanup();
      if (!wasMoved) return;
      if (Math.abs(patch.start - clip.start) > 0.0005 || patch.trackId !== clip.trackId) onCommitClip(clip.id, patch);
    };
    const onCancel = () => cleanup();

    el.classList.add('st-clip-held');
    try { target.setPointerCapture(e.pointerId); } catch { /* noop */ }
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  }, [onCommitClip, onSelectClip]);

  /* ----------------------------- Clip trim ------------------------------ */

  const startTrim = useCallback((e, clip, side) => {
    if (e.button !== undefined && e.button !== 0) return;
    const handle = e.currentTarget;
    const el = handle.parentElement;
    if (!el) return;
    const docNow = docRef.current;
    const z = zoomRef.current;
    onSelectClip(clip.id, clip.trackId);

    const step = 60 / (docNow.bpm || 92) / 4;
    const sourceDur = Math.max(clip.offset + clip.duration, Number(clip.sourceDuration) || 0);
    const startX = e.clientX;
    const prevLeft = el.style.left;
    const prevWidth = el.style.width;
    let delta = 0;
    let changed = false;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      el.classList.remove('st-clip-trimming');
      el.style.left = prevLeft;
      el.style.width = prevWidth;
      try { handle.releasePointerCapture(e.pointerId); } catch { /* noop */ }
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); cleanup(); } };
    const onMove = (ev) => {
      if (cleaned) return;
      const raw = (ev.clientX - startX) / z;
      let d;
      if (side === 'left') {
        const minD = Math.max(-clip.start, -clip.offset);
        const maxD = clip.duration - MIN_CLIP;
        const cand = ev.altKey ? raw : snapTime(clip.start + raw, step) - clip.start;
        d = Math.max(minD, Math.min(maxD, cand));
        el.style.left = `${(clip.start + d) * z}px`;
        el.style.width = `${Math.max(8, (clip.duration - d) * z)}px`;
      } else {
        const minD = MIN_CLIP - clip.duration;
        const maxD = Math.max(0, sourceDur - clip.offset - clip.duration);
        const cand = ev.altKey ? raw : snapTime(clip.duration + raw, step) - clip.duration;
        d = Math.max(minD, Math.min(maxD, cand));
        el.style.width = `${Math.max(8, (clip.duration + d) * z)}px`;
      }
      if (Math.abs(d - delta) > 0.0005) {
        delta = d;
        changed = true;
        el.classList.add('st-clip-trimming');
      }
    };
    const onUp = () => {
      const d = delta;
      const wasChanged = changed;
      cleanup();
      if (!wasChanged || Math.abs(d) < 0.0005) return;
      if (side === 'left') {
        onCommitClip(clip.id, {
          start: round3(clip.start + d), offset: round3(clip.offset + d), duration: round3(clip.duration - d),
        });
      } else {
        onCommitClip(clip.id, { duration: round3(clip.duration + d) });
      }
    };
    const onCancel = () => cleanup();

    try { handle.setPointerCapture(e.pointerId); } catch { /* noop */ }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  }, [onCommitClip, onSelectClip]);

  /* --------------------------- Clip fade handles ------------------------- */

  const startFade = useCallback((e, clip, side) => {
    if (e.button !== undefined && e.button !== 0) return;
    const handle = e.currentTarget;
    const el = handle.closest('.st-clip');
    if (!el) return;
    e.stopPropagation();
    e.preventDefault();
    const z = zoomRef.current || 1;
    onSelectClip(clip.id, clip.trackId);
    const dur = Math.max(0, Number(clip.duration) || 0);
    const width = Math.max(14, dur * z);
    const { fadeIn, fadeOut } = clipFadeLengths(clip);
    const base = side === 'in' ? fadeIn : fadeOut;
    const max = Math.max(0, side === 'in' ? dur - fadeOut : dur - fadeIn);
    const startX = e.clientX;
    const shade = el.querySelector(side === 'in' ? '.st-fade-shade-in' : '.st-fade-shade-out');
    const prevLeft = handle.style.left;
    const prevShade = shade ? shade.style.width : '';
    let value = base;
    let moved = false;
    let cleaned = false;

    const place = (v) => {
      const px = Math.max(0, Math.min(dur, v)) * z;
      const x = side === 'in' ? px : width - px;
      handle.style.left = `${Math.max(12, Math.min(width - 12, x))}px`;
      if (shade) shade.style.width = `${Math.min(width, px)}px`;
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      handle.classList.remove('is-dragging');
      el.classList.remove('st-clip-fading');
      handle.style.left = prevLeft;
      if (shade) shade.style.width = prevShade;
      try { handle.releasePointerCapture(e.pointerId); } catch { /* noop */ }
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); cleanup(); } };
    const finish = (commit) => {
      cleanup();
      if (!commit || !moved) return;
      if (Math.abs(value - base) > 0.0005) {
        onCommitClip(clip.id, side === 'in' ? { fadeIn: round3(value) } : { fadeOut: round3(value) });
      }
    };
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 2) return;
      if (!moved) {
        moved = true;
        handle.classList.add('is-dragging');
        el.classList.add('st-clip-fading');
      }
      const fine = ev.altKey ? 0.001 : 0.01;
      // Fade-in grows as its handle moves right; fade-out grows as its handle moves left.
      let v = Math.max(0, Math.min(max, side === 'in' ? base + dx / z : base - dx / z));
      v = Math.round(v / fine) * fine;
      if (v < 0.015) v = 0;
      value = Math.min(max, v);
      place(value);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    try { handle.setPointerCapture(e.pointerId); } catch { /* noop */ }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  }, [onCommitClip, onSelectClip]);

  const resetFade = useCallback((clip, side) => {
    onCommitClip(clip.id, side === 'in' ? { fadeIn: 0 } : { fadeOut: 0 });
  }, [onCommitClip]);


  /* ------------------------- Lane selection / seek ---------------------- */

  const laneDown = useCallback((trackId) => {
    onSelectTrack(trackId);
    onSelectClip(null, null);
  }, [onSelectClip, onSelectTrack]);

  const laneSeek = useCallback((t) => {
    const step = 60 / (docRef.current.bpm || 92) / 4;
    onSeek(snapTime(Math.round(t * 100) / 100, step));
  }, [onSeek]);

  /* ------------------------------ File drop ----------------------------- */

  const hasFiles = (e) => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  };
  const onDragEnter = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const onDragOver = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e) => {
    if (!hasFiles(e)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };
  const onDrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    const { files, total } = audioFilesFrom(e.dataTransfer.files);
    const laneEl = e.target.closest?.('[data-track-id]');
    const trackId = laneEl?.dataset?.trackId || null;
    const rect = laneEl?.getBoundingClientRect();
    const rawStart = rect ? (e.clientX - rect.left) / zoomRef.current : null;
    const step = 60 / (docRef.current.bpm || 92) / 4;
    const startAt = rawStart === null ? null : Math.max(0, snapTime(Math.round(rawStart * 100) / 100, step));
    onDropFiles(files, { trackId, startAt, rejected: total - files.length });
  };

  const headerStyle = { '--st-head-w': `${headerW}px`, '--px-beat': `${beatDur * zoom}px`, '--px-bar': `${barDur * zoom}px`, '--st-track-h': `${TRACK_H}px` };
  const playheadX = headerW + playhead * zoom;
  const anySolo = doc.tracks.some((t) => t.solo);
  const canAdd = doc.tracks.length < MAX_TRACKS;
  const selectedTrack = doc.tracks.find((t) => t.id === selectedTrackId) || null;
  const selectedClipLive = selectedClip || null;
  const splitOk = Boolean(selectedClipLive)
    && playhead > selectedClipLive.start + 0.25
    && playhead < selectedClipLive.start + selectedClipLive.duration - 0.25;

  return (
    <div
      className={`st-timeline-wrap ${dragOver ? 'is-dragover' : ''} ${selectedClipLive ? 'has-clipbar' : ''}`}
      style={headerStyle}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {selectedTrack && (
        <TrackBar
          track={selectedTrack}
          effectsOpen={effectsTrackId === selectedTrack.id}
          autoPitchOpen={Boolean(autoPitchOpen)}
          flayrTuneOpen={Boolean(flayrTuneOpen)}
          onOpenEffects={onOpenEffects}
          onOpenAutoPitch={onOpenAutoPitch}
          onOpenFlayrTune={onOpenFlayrTune}
          onOpenInstruments={onOpenInstruments}
        />
      )}
      <div className="st-tl-scroll" ref={scrollRef}>
        <div className="st-tl-inner" style={{ width: `${headerW + totalWidth}px` }}>
          {/* Ruler row */}
          <div className="st-tl-row st-tl-ruler-row">
            <div className="st-tl-corner">
              <span className="st-corner-label">Tracks <em>{doc.tracks.length}</em></span>
              <button type="button" className="st-corner-add" onClick={onAddTrack} disabled={!canAdd} title="Add a track">
                <Plus size={14} /> Track
              </button>
            </div>
            <div className="st-ruler" ref={rulerRef} style={{ width: `${totalWidth}px` }} onPointerDown={onRulerPointerDown} role="slider" aria-label="Timeline ruler — drag to move playhead" aria-valuemin={0} aria-valuemax={timelineDuration} aria-valuenow={Math.round(playhead * 10) / 10} tabIndex={-1}>
              {rulerTicks.map((t) => (
                <span key={t.key} className={`st-ruler-tick ${t.label !== null ? 'major' : ''}`} style={{ left: `${t.x}px` }}>
                  {t.label !== null && <em>{t.label}</em>}
                </span>
              ))}
            </div>
          </div>

          {/* Track rows */}
          {doc.tracks.map((track, i) => (
            <div className="st-tl-row" key={track.id}>
              <TrackHead
                track={track}
                selected={selectedTrackId === track.id}
                clipCount={(clipsByTrack.get(track.id) || EMPTY).length}
                effectsOpen={effectsTrackId === track.id}
                onSelect={onSelectTrack}
                onOpenEffects={onOpenEffects}
                onToggleMute={onToggleMute}
                onToggleSolo={onToggleSolo}
                onVolume={onTrackVolume}
                onRename={onRenameTrack}
                onDelete={onDeleteTrack}
              />
              <Lane
                track={track}
                index={i}
                clips={clipsByTrack.get(track.id) || EMPTY}
                zoom={zoom}
                selectedClipId={selectedClipId}
                dropTarget={dropTrackId === track.id}
                onClipDown={startClipDrag}
                onTrimDown={startTrim}
                onFadeDown={startFade}
                onFadeReset={resetFade}
                onLaneDown={laneDown}
                onLaneSeek={laneSeek}
                onOpenMidi={onOpenMidi}
                onOpenVocalTune={onOpenVocalTune}
              />
            </div>
          ))}

          {/* Add-track row (hidden while the empty-timeline card is showing) */}
          {doc.tracks.length > 0 && (
            <div className="st-tl-row st-tl-addrow">
              <div className="st-tl-head st-add-head">
                <button type="button" className="st-add-track" onClick={onAddTrack} disabled={!canAdd} title="Add a track — record, import, virtual instruments, beat or empty track">
                  <Plus size={15} /> {canAdd ? 'Add track' : 'Track limit reached'}
                </button>
              </div>
              <div className="st-lane-add">
                <span className="st-lane-add-long">{canAdd ? 'Drop audio files anywhere on the timeline — use the lanes to pick a track and position' : 'You have reached the 16-track limit'}</span>
                <span className="st-lane-add-short">{canAdd ? 'Drop audio files here' : 'Track limit reached'}</span>
              </div>
            </div>
          )}

          {/* Playhead */}
          <div className="st-playhead" style={{ transform: `translateX(${playheadX}px)`, opacity: doc.tracks.length === 0 ? 0 : 1 }} aria-hidden="true">
            <span className="st-playhead-knob" />
          </div>
        </div>

        {doc.tracks.length === 0 && (
          <div className="st-empty">
            <div className="st-empty-card">
              <span className="st-empty-kicker"><Sparkles size={13} /> Empty timeline</span>
              <h2>Lay down your first sound.</h2>
              <p>Program a beat, record with your mic or drop in an audio file. Everything lands here as real, editable audio that saves to your library.</p>
              <div className="st-empty-actions">
                <button type="button" className="st-empty-btn primary" onClick={onOpenBeatMaker}>
                  <span className="st-empty-icon"><Drum size={20} /></span>
                  <strong>Beat Maker</strong>
                  <small>Drums, bass &amp; keys from a step grid</small>
                </button>
                <button type="button" className="st-empty-btn" onClick={onOpenInstruments}>
                  <span className="st-empty-icon"><KeyboardMusic size={20} /></span>
                  <strong>Virtual Instruments</strong>
                  <small>Drums, keys, synths, guitars &amp; more</small>
                </button>
                <button type="button" className="st-empty-btn" onClick={onOpenImport}>
                  <span className="st-empty-icon"><UploadCloud size={20} /></span>
                  <strong>Import audio</strong>
                  <small>WAV, MP3, M4A, OGG, WebM</small>
                </button>
                <button type="button" className="st-empty-btn" onClick={onOpenRecord}>
                  <span className="st-empty-icon"><Mic2 size={20} /></span>
                  <strong>Record a take</strong>
                  <small>Use your device microphone</small>
                </button>
              </div>
              <span className="st-empty-tip">
                or drag &amp; drop audio files anywhere on the timeline ·{' '}
                <button type="button" className="st-empty-link" onClick={onAddTrack}>add an empty audio track</button>
              </span>
            </div>
          </div>
        )}
      </div>

      {selectedClipLive && (
        <ClipBar
          clip={selectedClipLive}
          splitOk={splitOk}
          onOpenMidi={onOpenMidi}
          onOpenVocalTune={onOpenVocalTune}
          onOpenClipTools={onOpenClipTools}
          onSplitClip={onSplitClip}
          onDuplicateClip={onDuplicateClip}
          onDeleteClip={onDeleteClip}
        />
      )}

      {dragOver && (
        <div className="st-drop-overlay" aria-hidden="true">
          <div><UploadCloud size={26} /><strong>Drop audio to add clips</strong><span>Drop on a track lane to place it there, or anywhere for the selected track</span></div>
        </div>
      )}
      <span className="st-sr" aria-live="polite">{anySolo ? 'Solo is active' : ''}</span>
    </div>
  );
}
