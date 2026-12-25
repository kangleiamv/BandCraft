/**
 * Vocal Tune Studio — auto or manually tune vocals and correct timing.
 *
 * A full-screen editor (one clip per instance, keyed by clip.id) for the
 * persisted `clip.vocalTune` document:
 *   - Analyze audio with real YIN pitch tracking: sung notes become pitch
 *     notes (with detected + target pitch) snapped to Key & Scale in Auto
 *     mode, or freely editable in Manual mode. Drums / unpitched audio become
 *     timing slices so the timing of ANY audio material can be corrected.
 *   - Draw / add notes by double-clicking the pitch grid, drag notes up/down
 *     to change target pitch and left/right to shift their timing.
 *   - Per-note controls: Retune Time, Retune Amount, Volume, Formant corr.,
 *     Vibrato (on/off, Rate, Depth) and Time offset.
 *   - In-editor preview plays the exact same PSOLA render used by timeline
 *     playback and WAV mixdown, with A/B comparison against the original.
 *
 * Every edit flows through useStudioDoc.updateClipVocalTune(), so it is an
 * undo/redo step and autosaves with the project.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight, AudioLines, AudioWaveform, Check, Clock, Gauge, Loader2, Maximize, MicVocal, Minus,
  MoveHorizontal, Play, Plus, Power, Redo2, RefreshCw, RotateCcw, ScanLine, SlidersVertical, Sparkles,
  Square, Timer, Trash2, Undo2, Volume2, WandSparkles, Waves, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { getAudioContext, loadAudioBuffer, peekBuffer, resumeAudio } from './audio.js';
import { estimatePitchMidiAt } from './vocalTuneAnalysis.js';
import { nearestScaleMidi, scalePitchClasses } from './autopitchCatalog.js';
import {
  TUNE_DEFAULTS, TUNE_FORMANT_MAX, TUNE_OFFSET_MAX, TUNE_PITCH_MAX, TUNE_PITCH_MIN, TUNE_RETUNE_AMOUNT_MAX,
  TUNE_RETUNE_TIME_MAX, TUNE_VIBRATO_DEPTH_MAX, TUNE_VIBRATO_RATE_MAX, TUNE_VIBRATO_RATE_MIN, TUNE_VOLUME_MAX,
  VOCAL_TUNE_KEYS, VOCAL_TUNE_SCALES, makeTuneNote, midiNoteLabel, normalizeVocalTune, resetAllTuneNotes,
  resetTuneNote, snapTuneTargets, stepTuneTarget, tuneNoteName,
} from './vocalTuneCatalog.js';
import { getTunedClipBuffer } from './vocalTune.js';

const ROW_H = 20;
const RULER_H = 26;
const KEYS_W = 52;
const VIEW_PAD = TUNE_OFFSET_MAX; // 0.5 s of source audio shown on each side of the clip
const MIN_PPS = 24;
const MAX_PPS = 720;
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round = (v, d = 3) => { const p = 10 ** d; return Math.round(v * p) / p; };
const signed = (v, d = 0) => `${v > 0 ? '+' : ''}${d ? Number(v).toFixed(d) : Math.round(v)}`;
const fmtClock = (sec) => {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`;
};
const fmtMs = (v) => `${v > 0 ? '+' : ''}${Math.round(v)} ms`;
const fmtMsPlain = (v) => `${Math.round(v)} ms`;
const fmtPct = (v) => `${Math.round(v)}%`;
const fmtDb = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(1).replace(/\.0$/, '')} dB`;
const fmtHz = (v) => `${Number(v).toFixed(1)} Hz`;
const fmtCents = (v) => `${Math.round(v)} cents`;

/** Label + range + live value chip (tap the chip to reset to the default). */
function VtSlider({
  icon, label, value, min, max, step, fmt, defaultValue, onChange, disabled = false, hint,
}) {
  const dirty = defaultValue !== undefined && value !== defaultValue;
  const reset = () => { if (dirty && !disabled) onChange(defaultValue); };
  const fill = max > min ? clamp(((value - min) / (max - min)) * 100, 0, 100) : 0;
  return (
    <div className={`vt-ctrl ${disabled ? 'is-disabled' : ''}`}>
      <div className="vt-ctrl-head">
        <span className="vt-ctrl-lab">{icon}{label}</span>
        <button
          type="button"
          className={`vt-ctrl-val ${dirty ? 'is-dirty' : ''}`}
          onClick={reset}
          disabled={!dirty || disabled}
          title={dirty ? `Reset ${label} to ${fmt ? fmt(defaultValue) : defaultValue}` : label}
          tabIndex={dirty && !disabled ? 0 : -1}
        >
          {fmt ? fmt(value) : value}
          {dirty && !disabled ? <RotateCcw size={10} aria-hidden="true" /> : null}
        </button>
      </div>
      <input
        type="range"
        className="vt-range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        disabled={disabled}
        style={{ '--fill': `${fill.toFixed(1)}%` }}
        aria-label={label}
        aria-valuetext={fmt ? fmt(value) : String(value)}
      />
      {hint ? <span className="vt-ctrl-hint">{hint}</span> : null}
    </div>
  );
}

export default function VocalTuneStudio(props) {
  if (!props.open || !props.clip) return null;
  return <VocalTuneStudioInner key={props.clip.id} {...props} />;
}

function VocalTuneStudioInner({
  clip, track, bpm = 92, onClose, onUpdateTune, onAnalyze, onUndo, onRedo, canUndo = false, canRedo = false, onError,
}) {
  const sourceDuration = Math.max(0.05, Number(clip.sourceDuration) || Number(clip.duration) || 0.05);
  const clipStart = clamp(Number(clip.offset) || 0, 0, Math.max(0, sourceDuration - 0.02));
  const clipEnd = Math.min(sourceDuration, clipStart + Math.max(0.02, Number(clip.duration) || 0.02));
  const tune = useMemo(() => normalizeVocalTune(clip.vocalTune, sourceDuration), [clip.vocalTune, sourceDuration]);
  const notes = tune.notes;
  const hasNotes = notes.length > 0;
  const pitched = useMemo(() => notes.filter((n) => n.kind === 'note'), [notes]);
  const slices = useMemo(() => notes.filter((n) => n.kind === 'slice'), [notes]);
  const sliceMode = pitched.length === 0 && slices.length > 0;
  const keyPcs = useMemo(() => scalePitchClasses(tune.key, tune.scale), [tune.key, tune.scale]);
  const pcsSet = useMemo(() => new Set(keyPcs), [keyPcs]);
  const beatDur = 60 / clamp(Number(bpm) || 92, 40, 240);
  const barDur = beatDur * 4;

  /* ------------------------------ state ------------------------------ */
  const [selId, setSelId] = useState(null);
  const [pps, setPpsState] = useState(() => {
    const span = Math.max(2, (Number(clip.duration) || 3) + VIEW_PAD * 2);
    return clamp(Math.round(600 / span), 54, 190);
  });
  const [playing, setPlaying] = useState(false);
  const [compare, setCompare] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [playSec, setPlaySecState] = useState(clipStart);

  /* ------------------------------ refs ------------------------------- */
  const clipRef = useRef(clip);
  clipRef.current = clip;
  const tuneRef = useRef(tune);
  tuneRef.current = tune;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const compareRef = useRef(compare);
  compareRef.current = compare;
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  const playSecRef = useRef(clipStart);
  const playingRef = useRef(false);
  const previewRef = useRef(null);
  const previewTokenRef = useRef(0);

  const scrollRef = useRef(null);
  const inspRef = useRef(null);
  const gridRef = useRef(null);
  const rulerRef = useRef(null);
  const gridPlayheadRef = useRef(null);
  const rulerPlayheadRef = useRef(null);
  const timeRef = useRef(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  /* --------------------------- view geometry ------------------------- */
  const viewStart = Math.max(0, round(clipStart - VIEW_PAD, 3));
  const viewEnd = round(clipEnd + VIEW_PAD, 3);
  const viewSpan = Math.max(0.2, viewEnd - viewStart);
  const gridW = Math.max(160, Math.round(viewSpan * pps));
  const viewStartRef = useRef(viewStart);
  viewStartRef.current = viewStart;
  const viewEndRef = useRef(viewEnd);
  viewEndRef.current = viewEnd;

  const rowsInfo = useMemo(() => {
    let lo = 48;
    let hi = 72;
    if (pitched.length) {
      let mn = 127;
      let mx = 0;
      for (const n of pitched) {
        mn = Math.min(mn, n.targetMidi, Math.round(n.detectedMidi));
        mx = Math.max(mx, n.targetMidi, Math.round(n.detectedMidi));
      }
      let span = Math.max(24, mx - mn + 10);
      span = Math.min(span, TUNE_PITCH_MAX - TUNE_PITCH_MIN);
      hi = clamp(mx + Math.ceil((span - (mx - mn)) / 2), TUNE_PITCH_MIN + span, TUNE_PITCH_MAX);
      lo = hi - span;
    }
    const list = [];
    const marked = tune.auto && tune.scale !== 'chromatic';
    for (let m = hi; m >= lo; m--) {
      const pc = ((m % 12) + 12) % 12;
      list.push({
        midi: m,
        y: (hi - m) * ROW_H,
        pc,
        black: BLACK_PCS.has(pc),
        c: pc === 0,
        inScale: marked && pcsSet.has(pc),
      });
    }
    return { list, lo, hi };
  }, [pitched, tune.auto, tune.scale, pcsSet]);

  const ticks = useMemo(() => {
    if (!hasNotes) return [];
    let step = beatDur / 8;
    let guard = 0;
    while (step * pps < 46 && guard < 40) { step *= 2; guard += 1; }
    const maxStep = viewSpan / 480;
    if (step < maxStep) step = maxStep;
    const out = [];
    const first = Math.ceil((viewStart - 1e-6) / step);
    const last = Math.floor((viewEnd + 1e-6) / step);
    for (let k = first; k <= last && out.length < 520; k++) {
      const t = round(k * step, 3);
      const modBar = Math.abs(t / barDur - Math.round(t / barDur));
      const modBeat = Math.abs(t / beatDur - Math.round(t / beatDur));
      const kind = modBar < 0.002 ? 'bar' : (modBeat < 0.002 ? 'beat' : 'sub');
      const label = step >= 1 ? `${Number(t.toFixed(1))}s` : `${Number(t.toFixed(2))}s`;
      out.push({ t, x: round((t - viewStart) * pps, 1), kind, label });
    }
    return out;
  }, [hasNotes, viewStart, viewEnd, viewSpan, pps, beatDur, barDur]);

  const selected = useMemo(() => notes.find((n) => n.id === selId) || null, [notes, selId]);
  const selectedRef = useRef(null);
  selectedRef.current = selected;
  const sliceIndex = selected && selected.kind === 'slice' ? slices.findIndex((s) => s.id === selected.id) : -1;

  const hasCustomEdits = useMemo(() => notes.some((n) => {
    const r = resetTuneNote(n, tune.auto, keyPcs);
    return r.targetMidi !== n.targetMidi || r.offset !== n.offset || r.retuneTime !== n.retuneTime
      || r.retuneAmount !== n.retuneAmount || r.volume !== n.volume || r.formantCorr !== n.formantCorr
      || r.vibrato !== n.vibrato || r.vibratoRate !== n.vibratoRate || r.vibratoDepth !== n.vibratoDepth;
  }), [notes, tune.auto, keyPcs]);

  /* --------------------------- keep selection ------------------------ */
  useEffect(() => {
    if (inspRef.current) inspRef.current.scrollTop = 0;
  }, [selId, sliceMode]);
  useEffect(() => {
    if (!notes.length) {
      if (selId) setSelId(null);
      return;
    }
    if (!notes.some((n) => n.id === selId)) {
      const first = notes.find((n) => n.kind === 'note') || notes[0];
      if (first) setSelId(first.id);
    }
  }, [notes, selId]);

  /* --------------------- keep the selected note in view --------------- */
  useEffect(() => {
    const wrap = scrollRef.current;
    if (!wrap || !selId) return undefined;
    const id = requestAnimationFrame(() => {
      const w = scrollRef.current;
      if (!w) return;
      const el = w.querySelector('.vt-note.is-sel, .vt-slice.is-sel');
      if (!el) return;
      const wr = w.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const minY = wr.top + RULER_H + 6;
      const maxY = wr.bottom - 10;
      if (er.top < minY || er.bottom > maxY) {
        const delta = (er.top + er.bottom) / 2 - (minY + maxY) / 2;
        w.scrollTop = Math.max(0, Math.min(w.scrollHeight - w.clientHeight, w.scrollTop + delta));
      }
      const minX = wr.left + KEYS_W + 18;
      const maxX = wr.right - 18;
      if (er.left < minX || er.right > maxX) {
        const delta = (er.left + er.right) / 2 - (minX + maxX) / 2;
        w.scrollLeft = Math.max(0, Math.min(w.scrollWidth - w.clientWidth, w.scrollLeft + delta));
      }
    });
    return () => cancelAnimationFrame(id);
    // Re-run on selection / add / delete / vertical range changes, but not on every drag move.
  }, [notes.length, selId, sliceMode, clip.id, rowsInfo.lo, rowsInfo.hi]);

  /* ------------------------- playhead painting ----------------------- */
  const paintPlayhead = useCallback((sec) => {
    const c = clipRef.current;
    const vs = viewStartRef.current || 0;
    const x = (sec - vs) * ppsRef.current;
    if (gridPlayheadRef.current) gridPlayheadRef.current.style.transform = `translate3d(${x}px,0,0)`;
    if (rulerPlayheadRef.current) rulerPlayheadRef.current.style.transform = `translate3d(${x}px,0,0)`;
    if (timeRef.current && c) {
      const off = Number(c.offset) || 0;
      const total = Math.max(0.02, Number(c.duration) || 0);
      timeRef.current.textContent = `${fmtClock(sec - off)} / ${fmtClock(total)}`;
    }
  }, []);

  const seekTo = useCallback((sec) => {
    const v = clamp(Number(sec) || 0, clipStart, clipEnd);
    playSecRef.current = v;
    setPlaySecState(v);
    paintPlayhead(v);
  }, [paintPlayhead, clipStart, clipEnd]);

  // Repaint whenever geometry changes (zoom, mode, sheet mounts) or a seek re-renders.
  useEffect(() => {
    paintPlayhead(playSecRef.current);
  }, [paintPlayhead, pps, viewStart, hasNotes, sliceMode, playSec, clip.id]);

  /* ----------------------------- preview ----------------------------- */
  const stopPreview = useCallback(() => {
    previewTokenRef.current += 1;
    const pr = previewRef.current;
    if (pr) {
      previewRef.current = null;
      try { pr.src.onended = null; } catch { /* ignore */ }
      try { pr.src.stop(); } catch { /* already stopped */ }
      try { pr.src.disconnect(); } catch { /* ignore */ }
      try { pr.gain.disconnect(); } catch { /* ignore */ }
      if (pr.raf) cancelAnimationFrame(pr.raf);
    }
    if (playingRef.current) {
      playingRef.current = false;
      setPlaying(false);
      setPlaySecState(playSecRef.current);
    }
  }, []);

  const startPreview = useCallback(async (fromRaw) => {
    const c = clipRef.current;
    if (!c || !c.audioUrl) {
      onErrorRef.current?.('This clip has no audio to preview.');
      return;
    }
    const cStart = Math.max(0, Number(c.offset) || 0);
    const cEnd = cStart + Math.max(0.02, Number(c.duration) || 0);
    let from = Number.isFinite(Number(fromRaw)) ? Number(fromRaw) : playSecRef.current;
    if (!(from >= cStart - 0.001) || from >= cEnd - 0.03) from = cStart;
    from = clamp(from, cStart, Math.max(cStart, cEnd - 0.02));
    stopPreview();
    const token = ++previewTokenRef.current;
    try {
      const ctx = getAudioContext();
      await resumeAudio();
      if (token !== previewTokenRef.current) return;
      const sourceBuffer = await loadAudioBuffer(c.audioUrl);
      if (token !== previewTokenRef.current) return;
      if (!sourceBuffer) throw new Error('Audio buffer unavailable');
      let buffer = sourceBuffer;
      let windowStart = 0;
      if (!compareRef.current) {
        const tuned = getTunedClipBuffer(ctx, c, sourceBuffer);
        buffer = tuned.buffer;
        windowStart = tuned.windowStart;
      }
      if (token !== previewTokenRef.current) return;
      let srcStart = from - windowStart;
      if (srcStart < 0) { from = Math.max(cStart, windowStart); srcStart = Math.max(0, from - windowStart); }
      const maxDur = Math.min(cEnd - from, buffer.duration - srcStart);
      if (maxDur <= 0.02) return;
      const gain = ctx.createGain();
      gain.gain.value = 0.92;
      gain.connect(ctx.destination);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      const startAt = ctx.currentTime + 0.03;
      src.start(startAt, srcStart, maxDur);
      const pr = { ctx, src, gain, startAt, startSec: from, dur: maxDur, raf: 0, token };
      previewRef.current = pr;
      playingRef.current = true;
      setPlaying(true);
      playSecRef.current = from;
      setPlaySecState(from);
      paintPlayhead(from);
      const finish = () => {
        if (previewRef.current !== pr) return;
        previewRef.current = null;
        playingRef.current = false;
        setPlaying(false);
        try { src.onended = null; } catch { /* ignore */ }
        try { src.disconnect(); } catch { /* ignore */ }
        try { gain.disconnect(); } catch { /* ignore */ }
        playSecRef.current = cStart;
        setPlaySecState(cStart);
        paintPlayhead(cStart);
      };
      src.onended = finish;
      const tick = () => {
        if (previewRef.current !== pr) return;
        const elapsed = ctx.currentTime - startAt;
        if (elapsed >= maxDur - 0.006) { finish(); return; }
        const cur = from + clamp(elapsed, 0, maxDur);
        playSecRef.current = cur;
        paintPlayhead(cur);
        pr.raf = requestAnimationFrame(tick);
      };
      pr.raf = requestAnimationFrame(tick);
    } catch (err) {
      if (token === previewTokenRef.current) {
        console.warn('[vocal-tune] preview failed', err);
        playingRef.current = false;
        setPlaying(false);
        onErrorRef.current?.('Could not preview this clip’s audio.');
      }
    }
  }, [paintPlayhead, stopPreview]);

  const togglePreview = useCallback(() => {
    if (playingRef.current) { stopPreview(); return; }
    const c = clipRef.current;
    if (!c) return;
    const cStart = Math.max(0, Number(c.offset) || 0);
    const cEnd = cStart + Math.max(0.02, Number(c.duration) || 0);
    let from = playSecRef.current;
    if (!(from >= cStart - 0.001) || from >= cEnd - 0.05) from = cStart;
    startPreview(from);
  }, [startPreview, stopPreview]);

  // Stop any preview when the editor unmounts (closed, clip deleted, project left).
  useEffect(() => () => { stopPreview(); }, [stopPreview]);

  // While previewing, re-render the tuned buffer shortly after a setting changes.
  const tuneKey = useMemo(() => JSON.stringify(tune), [tune]);
  useEffect(() => {
    if (!playingRef.current) return undefined;
    const at = playSecRef.current;
    const tm = setTimeout(() => {
      if (!playingRef.current) return;
      startPreview(at);
    }, 160);
    return () => clearTimeout(tm);
  }, [tuneKey, compare, startPreview]);

  /* ----------------------------- actions ----------------------------- */
  const update = (updater, opts) => { onUpdateTune?.(clip.id, updater, opts || {}); };
  const patchTune = (patch, coalesceKey) => {
    update((t) => ({ ...t, ...patch }), coalesceKey ? { coalesceKey, coalesceMs: 900 } : {});
  };
  const patchNote = (noteId, patch, coalesceKey = null) => {
    update(
      (t) => ({ ...t, notes: t.notes.map((n) => (n.id === noteId ? { ...n, ...patch } : n)) }),
      coalesceKey ? { coalesceKey, coalesceMs: 900 } : {},
    );
  };
  const patchSelected = (patch, coalesceKey = null) => {
    const n = selectedRef.current;
    if (!n) return;
    patchNote(n.id, patch, coalesceKey ? `${coalesceKey}:${n.id}` : null);
  };

  const clampNoteOffset = (note, off) => {
    const lo = Math.max(-TUNE_OFFSET_MAX, -note.start);
    const hi = Math.min(TUNE_OFFSET_MAX, Math.max(lo, sourceDuration - note.start - note.duration));
    return round(clamp(off, lo, hi), 3);
  };

  const setMode = (auto) => {
    if (tune.auto === auto) return;
    update((t) => {
      const next = { ...t, auto };
      return auto ? snapTuneTargets(next) : next;
    });
  };
  const changeKey = (key) => {
    update((t) => {
      const next = { ...t, key };
      return t.auto ? snapTuneTargets(next) : next;
    });
  };
  const changeScale = (scale) => {
    update((t) => {
      const next = { ...t, scale };
      return t.auto ? snapTuneTargets(next) : next;
    });
  };
  const snapAll = () => update((t) => snapTuneTargets({ ...t, auto: true }));
  const toggleEnabled = () => patchTune({ enabled: !tune.enabled });
  const resetAll = () => { if (hasCustomEdits) update((t) => resetAllTuneNotes(t)); };

  const resetSelected = () => {
    const n = selectedRef.current;
    if (!n) return;
    const r = resetTuneNote(n, tune.auto, keyPcs);
    patchNote(n.id, {
      offset: r.offset, retuneTime: r.retuneTime, retuneAmount: r.retuneAmount, volume: r.volume,
      formantCorr: r.formantCorr, vibrato: r.vibrato, vibratoRate: r.vibratoRate,
      vibratoDepth: r.vibratoDepth, targetMidi: r.targetMidi,
    });
  };

  const deleteNote = (noteId) => {
    if (!noteId) return;
    update((t) => ({ ...t, notes: t.notes.filter((n) => n.id !== noteId) }));
  };

  const stepSelectedPitch = (dir) => {
    const n = selectedRef.current;
    if (!n || n.kind === 'slice') return;
    const next = stepTuneTarget(n, dir, tune.auto, keyPcs);
    if (next.targetMidi === n.targetMidi) return;
    patchNote(n.id, { targetMidi: next.targetMidi }, `pitch:${n.id}`);
  };

  const nudgeSelectedTime = (dirSec) => {
    const n = selectedRef.current;
    if (!n) return;
    const off = clampNoteOffset(n, round(n.offset + dirSec * 0.01, 3));
    if (off === n.offset) return;
    patchNote(n.id, { offset: off }, `offset:${n.id}`);
  };

  const addNoteAt = (startRaw, midiRaw) => {
    const start = round(clamp(startRaw, 0, Math.max(0, sourceDuration - 0.05)), 3);
    const dur = round(Math.min(0.3, Math.max(0.05, sourceDuration - start)), 3);
    let target = clamp(Math.round(midiRaw), TUNE_PITCH_MIN, TUNE_PITCH_MAX);
    if (tune.auto) target = clamp(nearestScaleMidi(target, keyPcs), TUNE_PITCH_MIN, TUNE_PITCH_MAX);
    // Estimate the real pitch under the new note so the target transposes the source correctly.
    let detected = target;
    const srcBuf = clip.audioUrl ? peekBuffer(clip.audioUrl) : null;
    if (srcBuf) {
      const est = estimatePitchMidiAt(srcBuf, start, dur);
      if (Number.isFinite(est)) detected = round(clamp(est, TUNE_PITCH_MIN, TUNE_PITCH_MAX), 3);
    }
    const note = makeTuneNote({
      kind: 'note', start, duration: dur, detectedMidi: detected, targetMidi: target,
    });
    update((t) => ({ ...t, enabled: true, notes: [...t.notes, note] }));
    setSelId(note.id);
  };

  const addSliceAt = (startRaw) => {
    const start = round(clamp(startRaw, 0, Math.max(0, sourceDuration - 0.05)), 3);
    const dur = round(Math.min(0.22, Math.max(0.05, sourceDuration - start)), 3);
    const slice = makeTuneNote({ kind: 'slice', start, duration: dur });
    update((t) => ({ ...t, enabled: true, notes: [...t.notes, slice] }));
    setSelId(slice.id);
  };

  const addDefaultNote = () => addNoteAt(clipStart + Math.min(0.02, Math.max(0, clipEnd - clipStart - 0.1)), 60);
  const addAtPlayhead = () => {
    const t = clamp(playSecRef.current, clipStart, Math.max(clipStart, clipEnd - 0.06));
    if (sliceMode) { addSliceAt(t); return; }
    const sel = selectedRef.current;
    addNoteAt(t, sel && sel.kind === 'note' ? sel.targetMidi : 60);
  };

  const runAnalyze = async () => {
    if (analyzing || !onAnalyze) return;
    setAnalyzing(true);
    try {
      const res = await onAnalyze(clip.id, { auto: tune.auto, key: tune.key, scale: tune.scale });
      if (res && res.count > 0) {
        // New notes auto-select via the selection effect; just refit the zoom once they render.
        requestAnimationFrame(() => { fitZoomRef.current?.(); });
      }
    } finally {
      setAnalyzing(false);
    }
  };

  /* ----------------------------- zoom -------------------------------- */
  const setPps = (v) => setPpsState(clamp(Math.round(v), MIN_PPS, MAX_PPS));
  const zoomBy = (dir) => setPpsState((z) => clamp(Math.round(z * (dir > 0 ? 1.25 : 0.8)), MIN_PPS, MAX_PPS));
  const fitZoom = useCallback(() => {
    const wrap = scrollRef.current;
    if (!wrap) return;
    const avail = Math.max(180, wrap.clientWidth - KEYS_W - 16);
    const span = Math.max(0.5, viewEndRef.current - viewStartRef.current);
    setPpsState(clamp(Math.round(avail / span), MIN_PPS, MAX_PPS));
  }, []);
  const fitZoomRef = useRef(fitZoom);
  fitZoomRef.current = fitZoom;
  useEffect(() => {
    const id = requestAnimationFrame(() => fitZoomRef.current?.());
    return () => cancelAnimationFrame(id);
  }, []);

  /* -------------------------- pointer drags -------------------------- */
  const beginDrag = (e, note) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setSelId(note.id);
    const startX = e.clientX;
    const startY = e.clientY;
    const base = { offset: note.offset, target: note.targetMidi };
    const isSlice = note.kind === 'slice';
    const current = notesRef.current.find((n) => n.id === note.id) || note;
    const ppsNow = ppsRef.current;
    let lastOff = base.offset;
    let lastTarget = base.targetMidi;
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      const off = clampNoteOffset(current, base.offset + dx / ppsNow);
      let target = base.target;
      if (!isSlice) {
        const dSemi = -Math.round(dy / ROW_H);
        let cand = clamp(Math.round(base.target) + dSemi, TUNE_PITCH_MIN, TUNE_PITCH_MAX);
        if (tuneRef.current.auto) {
          const pcs = scalePitchClasses(tuneRef.current.key, tuneRef.current.scale);
          cand = clamp(nearestScaleMidi(cand, pcs), TUNE_PITCH_MIN, TUNE_PITCH_MAX);
        }
        target = cand;
      }
      if (off === lastOff && target === lastTarget) return;
      lastOff = off;
      lastTarget = target;
      patchNote(note.id, isSlice ? { offset: off } : { offset: off, targetMidi: target }, `drag:${note.id}`);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  /* ------------------------------ seeking ---------------------------- */
  const lastPointerTypeRef = useRef('mouse');
  const seekFromEvent = (e, el) => {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const raw = viewStartRef.current + (e.clientX - rect.left) / ppsRef.current;
    const t = clamp(raw, clipStart, Math.max(clipStart, clipEnd - 0.01));
    if (playingRef.current) startPreview(t);
    else seekTo(t);
  };

  const onSeekDown = (e, ref) => {
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    if (e.pointerType === 'touch') return; // let touch scroll; a tap seeks via onClick
    seekFromEvent(e, ref.current);
  };
  const onSeekClick = (e, ref) => {
    if (lastPointerTypeRef.current === 'touch') seekFromEvent(e, ref.current);
  };

  const onGridDoubleClick = (e) => {
    if (sliceMode || e.target.closest?.('.vt-note')) return;
    const el = gridRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const t = viewStartRef.current + (e.clientX - rect.left) / ppsRef.current;
    const rowIdx = Math.floor((e.clientY - rect.top) / ROW_H);
    const midi = rowsInfo.hi - rowIdx;
    addNoteAt(t, midi);
  };

  const onSliceDoubleClick = (e) => {
    if (!sliceMode || e.target.closest?.('.vt-slice')) return;
    const el = gridRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const t = viewStartRef.current + (e.clientX - rect.left) / ppsRef.current;
    addSliceAt(t);
  };

  /* ------------------------------ keyboard --------------------------- */
  const requestClose = () => {
    stopPreview();
    onClose?.();
  };
  const handlersRef = useRef({});
  handlersRef.current = {
    close: requestClose,
    preview: togglePreview,
    del: deleteNote,
    pitch: stepSelectedPitch,
    time: nudgeSelectedTime,
    undo: onUndo,
    redo: onRedo,
  };
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const tag = t?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
      const h = handlersRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        h.close?.();
        return;
      }
      if (typing) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) h.redo?.(); else h.undo?.();
        return;
      }
      if (mod && k === 'y') { e.preventDefault(); e.stopPropagation(); h.redo?.(); return; }
      if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); h.preview?.(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!selectedRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        h.del?.(selectedRef.current.id);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        h.pitch?.(e.key === 'ArrowUp' ? 1 : -1);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        h.time?.(e.key === 'ArrowRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  /* ------------------------------ derived ---------------------------- */
  const summaryText = hasNotes
    ? (sliceMode
      ? `${slices.length} timing slice${slices.length === 1 ? '' : 's'}`
      : `${pitched.length} note${pitched.length === 1 ? '' : 's'}${slices.length ? ` · ${slices.length} slice${slices.length === 1 ? '' : 's'}` : ''}`)
    : 'No notes yet';
  const shiftSt = selected && selected.kind === 'note' ? selected.targetMidi - selected.detectedMidi : 0;
  const selectedTitle = selected
    ? (selected.kind === 'slice' ? 'Slice' : `${midiNoteLabel(selected.targetMidi)} from ${midiNoteLabel(selected.detectedMidi)}`)
    : '';
  const clipOffsetX = (clipStart - viewStart) * pps;
  const clipEndX = (clipEnd - viewStart) * pps;
  const gridH = rowsInfo.list.length * ROW_H;

  return (
    <div
      className="vt-overlay"
      role="presentation"
      onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose(); }}
    >
      <div className="vt" role="dialog" aria-modal="true" aria-label={`Vocal Tune Studio — ${clip.name}`}>
        <header className="vt-top">
          <div className="vt-top-left">
            <span className="vt-logo" aria-hidden="true"><AudioLines size={16} /></span>
            <strong className="vt-title">Vocal Tune Studio</strong>
            <span className="vt-clip-name" title={clip.name}>{clip.name}</span>
            {track && (
              <span className="vt-track-chip" title={track.name}>
                <i style={{ background: track.color || '#f12c18' }} aria-hidden="true" />{track.name}
              </span>
            )}
            <span className="vt-selchip" aria-live="polite">{summaryText}{tune.analyzed ? ' · analyzed' : ''}</span>
          </div>
          <div className="vt-top-right">
            <button type="button" className="vt-hbtn" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl/⌘ Z)" aria-label="Undo"><Undo2 size={16} /></button>
            <button type="button" className="vt-hbtn" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl/⌘ Shift Z)" aria-label="Redo"><Redo2 size={16} /></button>
            <span className="vt-top-div" aria-hidden="true" />
            <button type="button" className="vt-hbtn vt-close" onClick={requestClose} title="Close Vocal Tune Studio (Esc)" aria-label="Close Vocal Tune Studio"><X size={17} /></button>
          </div>
        </header>

        <div className="vt-tools" role="toolbar" aria-label="Vocal Tune Studio tools">
          <div className="vt-seg" role="group" aria-label="Tuning mode">
            <button
              type="button"
              className={tune.auto ? 'is-on' : ''}
              onClick={() => setMode(true)}
              aria-pressed={tune.auto}
              title="Auto — notes snap to the selected key & scale"
            ><WandSparkles size={13} /><span>Auto</span></button>
            <button
              type="button"
              className={!tune.auto ? 'is-on' : ''}
              onClick={() => setMode(false)}
              aria-pressed={!tune.auto}
              title="Manual — place notes on any semitone"
            ><SlidersVertical size={13} /><span>Manual</span></button>
          </div>

          <button
            type="button"
            className={`vt-play ${playing ? 'is-playing' : ''}`}
            onClick={togglePreview}
            aria-pressed={playing}
            title={playing ? 'Stop preview (Space)' : 'Preview the tuned clip (Space)'}
          >
            {playing ? <Square size={12} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
            <span>{playing ? 'Stop' : 'Preview'}</span>
          </button>

          <button
            type="button"
            className={`vt-tbtn vt-compare ${compare ? 'is-on' : ''}`}
            onClick={() => setCompare((v) => !v)}
            aria-pressed={compare}
            title="A/B compare — listen to the original, untuned clip instead of the tuned result"
          ><ArrowLeftRight size={14} /><span>A/B</span><em>{compare ? 'Original' : 'Tuned'}</em></button>

          <span className="vt-div" aria-hidden="true" />

          <button
            type="button"
            className={`vt-tbtn vt-power ${tune.enabled ? 'is-on' : ''}`}
            onClick={toggleEnabled}
            aria-pressed={tune.enabled}
            title={tune.enabled
              ? 'Tuning is on — click to bypass tuning and hear the original during playback and mixdown'
              : 'Tuning is off — click to apply your vocal tuning edits'}
          ><Power size={14} /><span>Tuning</span><em>{tune.enabled ? 'On' : 'Off'}</em></button>

          <label className="vt-field" title="Key — Auto mode snaps every note to this key & scale">
            <span className="vt-field-lab">Key</span>
            <select className="vt-sel" value={tune.key} onChange={(e) => changeKey(e.target.value)} aria-label="Key">
              {VOCAL_TUNE_KEYS.map((k) => <option key={k.id} value={k.id}>{k.id}</option>)}
            </select>
          </label>
          <label className="vt-field" title="Scale — Auto mode snaps every note to this key & scale">
            <span className="vt-field-lab">Scale</span>
            <select className="vt-sel vt-sel-wide" value={tune.scale} onChange={(e) => changeScale(e.target.value)} aria-label="Scale">
              {VOCAL_TUNE_SCALES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="vt-tbtn"
            onClick={snapAll}
            disabled={!pitched.length}
            title="Snap every note to the nearest pitch in the selected key & scale (turns Auto on)"
          ><Check size={14} /><span>Snap to key</span></button>
          <button
            type="button"
            className="vt-tbtn"
            onClick={addAtPlayhead}
            title={sliceMode
              ? 'Add a timing slice at the playhead'
              : 'Add a pitch note at the playhead — then drag it up/down for pitch and left/right for time'}
          ><Plus size={14} /><span>{sliceMode ? 'Add slice' : 'Add note'}</span></button>

          <span className="vt-div" aria-hidden="true" />

          <button
            type="button"
            className={`vt-tbtn vt-analyze ${hasNotes ? '' : 'is-primary'}`}
            onClick={runAnalyze}
            disabled={analyzing}
            title="Analyze the clip’s audio — sung notes become tunable pitch notes, drums & unpitched audio become timing slices. Replaces the current notes."
          >
            {analyzing ? <Loader2 size={14} className="spin" /> : (tune.analyzed ? <RefreshCw size={14} /> : <ScanLine size={14} />)}
            <span>{analyzing ? 'Analyzing…' : tune.analyzed ? 'Re-analyze' : 'Analyze audio'}</span>
          </button>
          <button
            type="button"
            className="vt-tbtn"
            onClick={resetAll}
            disabled={!hasCustomEdits}
            title="Reset pitch, time, tone and vibrato of every note to defaults"
          ><RotateCcw size={14} /><span>Reset all</span></button>

          <span className="vt-tools-spacer" />

          <span className="vt-time" ref={timeRef} title="Clip time — playhead position / clip length">{fmtClock(playSec - clipStart)} / {fmtClock(clipEnd - clipStart)}</span>
        </div>

        <div className="vt-body">
          <div className={`vt-stage ${hasNotes ? '' : 'is-empty'}`}>
            {analyzing && hasNotes && (
              <div className="vt-busy" role="status"><Loader2 size={14} className="spin" /> Analyzing audio — detecting {sliceMode ? 'timing' : 'pitch'}…</div>
            )}

            {!hasNotes ? (
              <div className="vt-empty">
                <span className="vt-empty-icon" aria-hidden="true">{analyzing ? <Loader2 size={26} className="spin" /> : <MicVocal size={26} />}</span>
                <strong>{analyzing ? 'Listening for pitch…' : 'Auto or manually tune your vocals'}</strong>
                <p>
                  Analyze this clip to detect each sung note, then correct its pitch and timing — with
                  Retune Time, Retune Amount, Volume, Formant corr. and Vibrato per note. Drums and any
                  unpitched audio become timing slices, so you can fix the timing of any material.
                </p>
                <div className="vt-empty-actions">
                  <button type="button" className="vt-btn-primary" onClick={runAnalyze} disabled={analyzing}>
                    {analyzing ? <Loader2 size={15} className="spin" /> : <ScanLine size={15} />}
                    <span>{analyzing ? 'Analyzing…' : 'Analyze audio'}</span>
                  </button>
                  <button type="button" className="vt-btn" onClick={addDefaultNote} disabled={analyzing}>
                    <Plus size={15} /><span>Add note manually</span>
                  </button>
                </div>
                <div className="vt-feats" aria-label="Per-note controls included">
                  <span><Timer size={13} /> Retune Time</span>
                  <span><Gauge size={13} /> Retune Amount</span>
                  <span><Volume2 size={13} /> Volume</span>
                  <span><AudioWaveform size={13} /> Formant corr.</span>
                  <span><Waves size={13} /> Vibrato</span>
                  <span><MoveHorizontal size={13} /> Time &amp; timing</span>
                </div>
              </div>
            ) : (
              <>
                <div className="vt-scroll" ref={scrollRef}>
                  <div className="vt-sheet" style={{ width: `${KEYS_W + gridW}px` }}>
                    <div className="vt-ruler-row" style={{ height: RULER_H }}>
                      <div className="vt-corner" style={{ width: KEYS_W }} aria-hidden="true">
                        <span>{sliceMode ? 'Time' : 'Pitch'}</span>
                      </div>
                      <div
                        className="vt-ruler"
                        ref={rulerRef}
                        style={{ width: gridW, height: RULER_H }}
                        onPointerDown={(e) => onSeekDown(e, rulerRef)}
                        onClick={(e) => onSeekClick(e, rulerRef)}
                        role="slider"
                        aria-label="Timeline ruler — click to move the preview playhead"
                        aria-valuemin={clipStart}
                        aria-valuemax={clipEnd}
                        aria-valuenow={Math.round(playSec * 100) / 100}
                        tabIndex={-1}
                      >
                        {ticks.map((tk) => (
                          <div key={tk.t} className={`vt-rtick is-${tk.kind}`} style={{ left: tk.x }}>
                            <i aria-hidden="true" /><em>{tk.label}</em>
                          </div>
                        ))}
                        <div className="vt-ruler-head" ref={rulerPlayheadRef} aria-hidden="true" />
                      </div>
                    </div>

                    {sliceMode ? (
                      <div className="vt-lane-row">
                        <div className="vt-keys vt-keys-slice" style={{ width: KEYS_W }} aria-hidden="true">
                          <span>Timing</span>
                        </div>
                        <div
                          className="vt-lane"
                          ref={gridRef}
                          style={{ width: gridW }}
                          onPointerDown={(e) => onSeekDown(e, gridRef)}
                          onClick={(e) => onSeekClick(e, gridRef)}
                          onDoubleClick={onSliceDoubleClick}
                          role="application"
                          aria-label={`Timing lane — ${slices.length} slice${slices.length === 1 ? '' : 's'}. Drag slices left or right to correct timing.`}
                        >
                          <div className="vt-ticks" aria-hidden="true">
                            {ticks.map((tk) => (
                              <div key={tk.t} className={`vt-tickline is-${tk.kind}`} style={{ left: tk.x }} />
                            ))}
                          </div>
                          <div className="vt-outside" style={{ left: 0, width: Math.max(0, clipOffsetX) }} aria-hidden="true" />
                          <div className="vt-outside" style={{ left: clipEndX, width: Math.max(0, gridW - clipEndX) }} aria-hidden="true" />
                          <div className="vt-clip-edge" style={{ left: clipOffsetX }} aria-hidden="true" />
                          <div className="vt-clip-edge" style={{ left: clipEndX }} aria-hidden="true" />
                          {slices.map((n, i) => {
                            const isSel = n.id === selId;
                            const w = Math.max(24, n.duration * pps);
                            return (
                              <React.Fragment key={n.id}>
                                <div
                                  className="vt-ghost is-slice"
                                  style={{ left: (n.start - viewStart) * pps, width: Math.max(8, n.duration * pps) }}
                                  aria-hidden="true"
                                />
                                <div
                                  className={`vt-slice ${isSel ? 'is-sel' : ''} ${n.volume !== 0 ? 'has-vol' : ''}`}
                                  style={{ left: (n.start + n.offset - viewStart) * pps, width: w }}
                                  onPointerDown={(e) => beginDrag(e, n)}
                                  role="button"
                                  tabIndex={-1}
                                  title={`Slice ${i + 1} — drag left/right to adjust timing`}
                                  aria-label={`Slice ${i + 1}, ${Math.round(n.duration * 1000)} milliseconds, time offset ${Math.round(n.offset * 1000)} milliseconds, volume ${n.volume} decibels`}
                                  aria-pressed={isSel}
                                >
                                  <span className="vt-slice-name">Slice {i + 1}</span>
                                  {w > 86 && <span className="vt-slice-delta">{n.offset ? fmtMs(n.offset * 1000) : `${Math.round(n.duration * 1000)} ms`}</span>}
                                </div>
                              </React.Fragment>
                            );
                          })}
                          <div className="vt-playhead" ref={gridPlayheadRef} aria-hidden="true" />
                        </div>
                      </div>
                    ) : (
                      <div className="vt-grid-row">
                        <div className="vt-keys" style={{ width: KEYS_W }} aria-hidden="true">
                          {rowsInfo.list.map((r) => (
                            <div
                              key={r.midi}
                              className={`vt-key ${r.black ? 'is-black' : ''} ${r.inScale ? 'is-scale' : ''} ${r.c ? 'is-c' : ''}`}
                              style={{ height: ROW_H }}
                            >
                              <span>{!r.black || r.inScale || r.c ? midiNoteLabel(r.midi) : ''}</span>
                              {r.inScale ? <i aria-hidden="true" /> : null}
                            </div>
                          ))}
                        </div>
                        <div
                          className="vt-grid"
                          ref={gridRef}
                          style={{ width: gridW, height: gridH }}
                          onPointerDown={(e) => onSeekDown(e, gridRef)}
                          onClick={(e) => onSeekClick(e, gridRef)}
                          onDoubleClick={onGridDoubleClick}
                          role="application"
                          aria-label={`Pitch grid — ${pitched.length} note${pitched.length === 1 ? '' : 's'}. Drag notes up or down for pitch, left or right for timing. Double-click to add a note.`}
                        >
                          <div className="vt-rows-bg" aria-hidden="true">
                            {rowsInfo.list.map((r) => (
                              <div
                                key={r.midi}
                                className={`vt-bg-row ${r.black ? 'is-black' : ''} ${r.inScale ? 'is-scale' : ''}`}
                                style={{ top: r.y, height: ROW_H }}
                              />
                            ))}
                          </div>
                          <div className="vt-ticks" aria-hidden="true">
                            {ticks.map((tk) => (
                              <div key={tk.t} className={`vt-tickline is-${tk.kind}`} style={{ left: tk.x }} />
                            ))}
                          </div>
                          <div className="vt-outside" style={{ left: 0, width: Math.max(0, clipOffsetX) }} aria-hidden="true" />
                          <div className="vt-outside" style={{ left: clipEndX, width: Math.max(0, gridW - clipEndX) }} aria-hidden="true" />
                          <div className="vt-clip-edge" style={{ left: clipOffsetX }} aria-hidden="true" />
                          <div className="vt-clip-edge" style={{ left: clipEndX }} aria-hidden="true" />

                          {pitched.map((n) => {
                            const isSel = n.id === selId;
                            const w = Math.max(18, n.duration * pps);
                            const st = n.targetMidi - n.detectedMidi;
                            const moved = Math.abs(st) >= 0.05;
                            const shiftedTime = Math.abs(n.offset) >= 0.005;
                            return (
                              <React.Fragment key={n.id}>
                                <div
                                  className="vt-ghost"
                                  style={{
                                    left: (n.start - viewStart) * pps,
                                    top: (rowsInfo.hi - n.detectedMidi) * ROW_H + ROW_H / 2 - 1,
                                    width: Math.max(6, n.duration * pps),
                                  }}
                                  aria-hidden="true"
                                />
                                <div
                                  className={`vt-note ${isSel ? 'is-sel' : ''} ${moved ? 'is-moved' : ''} ${n.vibrato ? 'has-vib' : ''} ${shiftedTime ? 'has-time' : ''}`}
                                  style={{
                                    left: (n.start + n.offset - viewStart) * pps,
                                    top: (rowsInfo.hi - n.targetMidi) * ROW_H + 1,
                                    width: w,
                                    height: ROW_H - 2,
                                  }}
                                  onPointerDown={(e) => beginDrag(e, n)}
                                  role="button"
                                  tabIndex={-1}
                                  aria-pressed={isSel}
                                  aria-label={`${tuneNoteName(n)} note, detected ${midiNoteLabel(n.detectedMidi)}, ${Math.abs(st) >= 0.05 ? `${signed(st, 1)} semitones` : 'in tune'}, starts at ${(n.start + n.offset).toFixed(2)} seconds for ${n.duration.toFixed(2)} seconds`}
                                  title={`${midiNoteLabel(n.detectedMidi)} → ${midiNoteLabel(n.targetMidi)} · drag up/down for pitch, left/right for time`}
                                >
                                  <span className="vt-note-name">{tuneNoteName(n)}</span>
                                  {w > 86 && moved && <span className="vt-note-delta">{signed(st, 1)} st</span>}
                                  {n.vibrato && w > 66 && <Waves size={10} className="vt-note-vib" aria-hidden="true" />}
                                  {shiftedTime && w > 108 ? <span className="vt-note-time">{fmtMs(n.offset * 1000)}</span> : null}
                                </div>
                              </React.Fragment>
                            );
                          })}
                          <div className="vt-playhead" ref={gridPlayheadRef} aria-hidden="true" />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="vt-zoom" role="group" aria-label="Timeline zoom">
                  <button type="button" onClick={() => zoomBy(-1)} title="Zoom out" aria-label="Zoom out"><ZoomOut size={14} /></button>
                  <button type="button" onClick={() => zoomBy(1)} title="Zoom in" aria-label="Zoom in"><ZoomIn size={14} /></button>
                  <button type="button" onClick={fitZoom} title="Fit the clip to the window" aria-label="Fit clip"><Maximize size={13} /></button>
                  <span aria-hidden="true">{Math.round(pps)} px/s</span>
                </div>
              </>
            )}
          </div>

          {hasNotes && (
            <aside className="vt-insp" ref={inspRef} aria-label="Selected note controls">
              {selected ? (
                <>
                  <div className="vt-insp-head">
                    <div className="vt-insp-title">
                      <span className="vt-insp-kind">
                        {selected.kind === 'slice' ? `Timing slice #${sliceIndex + 1}` : 'Pitch note'}
                      </span>
                      <strong className="vt-insp-name">{selectedTitle}</strong>
                    </div>
                    {selected.kind === 'note' && (
                      <span className={`vt-shift ${Math.abs(shiftSt) >= 0.05 ? 'is-on' : ''}`}>
                        {Math.abs(shiftSt) < 0.05 ? 'In tune' : `${signed(shiftSt, 1)} st`}
                      </span>
                    )}
                  </div>

                  {selected.kind === 'note' ? (
                    <>
                      <div className="vt-pitch-edit" role="group" aria-label="Target pitch">
                        <button type="button" className="vt-step-btn" onClick={() => stepSelectedPitch(-1)} title="Lower target pitch (↓ arrow)" aria-label="Lower target pitch"><Minus size={16} /></button>
                        <div className="vt-pitch-read">
                          <strong>{midiNoteLabel(selected.targetMidi)}</strong>
                          <span>{tune.auto ? 'Auto · snaps to key & scale' : 'Manual · any semitone'}</span>
                        </div>
                        <button type="button" className="vt-step-btn" onClick={() => stepSelectedPitch(1)} title="Raise target pitch (↑ arrow)" aria-label="Raise target pitch"><Plus size={16} /></button>
                      </div>
                      <div className="vt-insp-meta">
                        <span><Clock size={11} /> {selected.start.toFixed(2)}s · {selected.duration.toFixed(2)}s</span>
                        <span>detected {midiNoteLabel(selected.detectedMidi)} ({Number(selected.detectedMidi).toFixed(2)})</span>
                      </div>

                      <div className="vt-section">
                        <div className="vt-sec-head"><span>Time</span></div>
                        <VtSlider
                          icon={<MoveHorizontal size={13} />}
                          label="Time offset"
                          value={Math.round(selected.offset * 1000)}
                          min={-TUNE_OFFSET_MAX * 1000}
                          max={TUNE_OFFSET_MAX * 1000}
                          step={10}
                          fmt={fmtMs}
                          defaultValue={0}
                          onChange={(v) => patchSelected({ offset: clampNoteOffset(selected, v / 1000) }, 'offset')}
                          hint="Shifts this note earlier or later; drag the note left/right too"
                        />
                      </div>

                      <div className="vt-section">
                        <div className="vt-sec-head"><span>Pitch correction</span></div>
                        <VtSlider
                          icon={<Timer size={13} />}
                          label="Retune Time"
                          value={selected.retuneTime}
                          min={0}
                          max={TUNE_RETUNE_TIME_MAX}
                          step={5}
                          fmt={fmtMsPlain}
                          defaultValue={TUNE_DEFAULTS.retuneTime}
                          onChange={(v) => patchSelected({ retuneTime: v }, 'retuneTime')}
                          hint="Glides from the original pitch onto the target at the note start"
                        />
                        <VtSlider
                          icon={<Gauge size={13} />}
                          label="Retune Amount"
                          value={selected.retuneAmount}
                          min={0}
                          max={TUNE_RETUNE_AMOUNT_MAX}
                          step={1}
                          fmt={fmtPct}
                          defaultValue={TUNE_DEFAULTS.retuneAmount}
                          onChange={(v) => patchSelected({ retuneAmount: v }, 'retuneAmount')}
                          hint="How much of the pitch correction is applied (100% = full snap)"
                        />
                        <VtSlider
                          icon={<AudioWaveform size={13} />}
                          label="Formant corr."
                          value={selected.formantCorr}
                          min={0}
                          max={TUNE_FORMANT_MAX}
                          step={1}
                          fmt={fmtPct}
                          defaultValue={TUNE_DEFAULTS.formantCorr}
                          onChange={(v) => patchSelected({ formantCorr: v }, 'formantCorr')}
                          hint="Keeps the natural vocal body (formants) intact while the pitch moves"
                        />
                        <VtSlider
                          icon={<Volume2 size={13} />}
                          label="Volume"
                          value={selected.volume}
                          min={-TUNE_VOLUME_MAX}
                          max={TUNE_VOLUME_MAX}
                          step={0.5}
                          fmt={fmtDb}
                          defaultValue={0}
                          onChange={(v) => patchSelected({ volume: v }, 'volume')}
                        />
                      </div>

                      <div className="vt-section">
                        <div className="vt-sec-head">
                          <span>Vibrato</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={selected.vibrato}
                            className={`vt-switch ${selected.vibrato ? 'is-on' : ''}`}
                            onClick={() => patchSelected({ vibrato: !selected.vibrato })}
                            title="Turn vibrato on or off for this note"
                          >
                            <i aria-hidden="true" /><span>{selected.vibrato ? 'On' : 'Off'}</span>
                          </button>
                        </div>
                        <VtSlider
                          icon={<Waves size={13} />}
                          label="Vibrato Rate"
                          value={selected.vibratoRate}
                          min={TUNE_VIBRATO_RATE_MIN}
                          max={TUNE_VIBRATO_RATE_MAX}
                          step={0.1}
                          fmt={fmtHz}
                          defaultValue={TUNE_DEFAULTS.vibratoRate}
                          disabled={!selected.vibrato}
                          onChange={(v) => patchSelected({ vibratoRate: v }, 'vibratoRate')}
                          hint={selected.vibrato ? 'Speed of the pitch oscillation' : 'Turn Vibrato on to shape Rate & Depth'}
                        />
                        <VtSlider
                          icon={<Waves size={13} />}
                          label="Vibrato Depth"
                          value={selected.vibratoDepth}
                          min={0}
                          max={TUNE_VIBRATO_DEPTH_MAX}
                          step={5}
                          fmt={fmtCents}
                          defaultValue={TUNE_DEFAULTS.vibratoDepth}
                          disabled={!selected.vibrato}
                          onChange={(v) => patchSelected({ vibratoDepth: v }, 'vibratoDepth')}
                          hint={selected.vibrato ? 'How far the pitch bends above and below the target' : undefined}
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="vt-slice-note">
                        Unpitched audio — Vocal Tune Studio edits its <strong>timing</strong> and <strong>volume</strong>.
                        Drag a slice left or right to move it, or use the controls below.
                      </p>
                      <div className="vt-insp-meta">
                        <span><Clock size={11} /> source {selected.start.toFixed(2)}s · {Math.round(selected.duration * 1000)} ms</span>
                      </div>
                      <div className="vt-section">
                        <div className="vt-sec-head"><span>Timing &amp; level</span></div>
                        <VtSlider
                          icon={<MoveHorizontal size={13} />}
                          label="Time offset"
                          value={Math.round(selected.offset * 1000)}
                          min={-TUNE_OFFSET_MAX * 1000}
                          max={TUNE_OFFSET_MAX * 1000}
                          step={10}
                          fmt={fmtMs}
                          defaultValue={0}
                          onChange={(v) => patchSelected({ offset: clampNoteOffset(selected, v / 1000) }, 'offset')}
                          hint="Moves this slice earlier or later to tighten the groove"
                        />
                        <VtSlider
                          icon={<Volume2 size={13} />}
                          label="Volume"
                          value={selected.volume}
                          min={-TUNE_VOLUME_MAX}
                          max={TUNE_VOLUME_MAX}
                          step={0.5}
                          fmt={fmtDb}
                          defaultValue={0}
                          onChange={(v) => patchSelected({ volume: v }, 'volume')}
                          hint="Level of this slice in dB"
                        />
                      </div>
                    </>
                  )}

                  <div className="vt-insp-foot">
                    <button type="button" className="vt-tbtn" onClick={resetSelected} title="Reset this note to its default pitch, time, tone and vibrato">
                      <RotateCcw size={14} /><span>Reset note</span>
                    </button>
                    <button type="button" className="vt-tbtn danger" onClick={() => deleteNote(selected.id)} title="Delete this note (Del)">
                      <Trash2 size={14} /><span>Delete</span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="vt-insp-empty">
                  <SlidersVertical size={18} />
                  <span>Select a note to edit its pitch, timing, tone and vibrato.</span>
                </div>
              )}
            </aside>
          )}
        </div>

        <footer className="vt-foot">
          <span className="vt-foot-hint">
            <Sparkles size={12} aria-hidden="true" />
            {sliceMode
              ? 'Drag slices left/right for timing · double-click the lane to add a slice · Space previews · Del removes the selected slice'
              : 'Drag notes up/down for pitch, left/right for time · double-click the grid to add a note · ↑/↓ pitch · ←/→ time · Space previews · Del deletes'}
          </span>
          <span className="vt-foot-right">PSOLA pitch &amp; time engine · edits save with your project</span>
        </footer>
      </div>
    </div>
  );
}
