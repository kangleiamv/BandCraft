/**
 * BandCraft Studio — MIDI Editor.
 *
 * A real piano-roll editor for MIDI clips on instrument tracks: draw / select
 * tools, drag + resize notes, double-click add/remove, velocity lane with
 * Randomize, quantize (incl. triplets), humanize, legato, transpose, fold and
 * smart scale view, copy / cut / paste, undo / redo and an in-editor preview
 * transport driven by the same virtual-instrument engine as the timeline.
 * Drum-kit tracks show their 16 named pads instead of a chromatic keyboard.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignHorizontalSpaceAround, ArrowLeftRight, ClipboardPaste, Copy, Dices, Eye, EyeOff,
  FoldVertical, Grid3x3, Info, KeyboardMusic, Minus, MousePointer2, Pencil, Play, Plus,
  Redo2, Scissors, Shuffle, Square, StretchHorizontal, Trash2, Undo2, Wand2, X,
} from 'lucide-react';
import { AUTOPITCH_KEYS, AUTOPITCH_SCALES, scalePitchClasses } from './autopitchCatalog.js';
import { drumPadLabel, getInstrument, midiNoteName } from './instrumentsCatalog.js';
import {
  MAX_NOTE_DURATION, MAX_NOTES_PER_CLIP, clampNum, normalizeMidiNotes, round3, uid,
} from './model.js';
import { preparePreview, previewNote } from './preview.js';

const ROW_H = 20;
const LANE_H = 84;
const KEY_W_MEL = 68;
const KEY_W_DRUM = 110;
const MIN_ZOOM = 30;
const MAX_ZOOM = 260;

const GRID_SNAPS = [
  { v: 0.25, label: '1/16' }, { v: 0.5, label: '1/8' }, { v: 1, label: '1/4' },
  { v: 2, label: '1/2' }, { v: 0, label: 'Off' },
];
const QUANTIZE = [
  { v: 1, label: '1/4' }, { v: 0.5, label: '1/8' }, { v: 0.25, label: '1/16' },
  { v: 0.125, label: '1/32' }, { v: 1 / 3, label: '1/8T' }, { v: 1 / 6, label: '1/16T' },
];
const SMART_SCALES = AUTOPITCH_SCALES.filter((s) => s.id !== 'custom');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export default function MidiEditorModal(props) {
  if (!props.open || !props.clip || !props.track) return null;
  return <MidiEditorInner key={props.clip.id} {...props} />;
}

function MidiEditorInner({
  clip, track, bpm = 92, onClose, onUpdateNotes, onUndo, onRedo, canUndo = false, canRedo = false,
}) {
  const notes = clip.notes || [];
  const notesRef = useRef(notes);
  notesRef.current = notes;

  const bpmSafe = clamp(Number(bpm) || 92, 40, 240);
  const secPerBeat = 60 / bpmSafe;
  const duration = Math.max(0.2, Number(clip.duration) || 0.2);
  const durationRef = useRef(duration); durationRef.current = duration;
  const secPerBeatRef = useRef(secPerBeat); secPerBeatRef.current = secPerBeat;

  const ins = useMemo(() => getInstrument(track?.instrument?.id), [track?.instrument?.id]);
  const isDrum = ins.engine === 'drum';
  const trackColor = track.color || '#f12c18';
  const controls = track.instrument?.controls || null;

  /* ------------------------------ state ------------------------------ */
  const [tool, setTool] = useState('select');
  const [selected, setSelected] = useState([]);
  const [pxPerBeat, setPxPerBeat] = useState(84);
  const [gridBeats, setGridBeats] = useState(0.25);
  const [quantBeats, setQuantBeats] = useState(0.25);
  const [fold, setFold] = useState(false);
  const [smartView, setSmartView] = useState(false);
  const [smartKey, setSmartKey] = useState('C');
  const [smartScale, setSmartScale] = useState('minor');
  const [velocityMode, setVelocityMode] = useState(false);
  const [velCap, setVelCap] = useState(127);
  const [clipCount, setClipCount] = useState(0);
  const [lastLenBeats, setLastLenBeats] = useState(1);
  const [lastVel, setLastVel] = useState(96);
  const [cursorTime, setCursorTime] = useState(0);
  const [pvPos, setPvPos] = useState(0);
  const [pvPlaying, setPvPlaying] = useState(false);
  const [foldPitches, setFoldPitches] = useState([]);
  const [flash, setFlash] = useState('');
  const [dragHint, setDragHint] = useState('');

  /* ------------------------------ refs ------------------------------- */
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const toolRef = useRef(tool); toolRef.current = tool;
  const pxPerSec = pxPerBeat * (bpmSafe / 60);
  const pxPerSecRef = useRef(pxPerSec); pxPerSecRef.current = pxPerSec;
  const gridBeatsRef = useRef(gridBeats); gridBeatsRef.current = gridBeats;
  const lastLenRef = useRef(lastLenBeats); lastLenRef.current = lastLenBeats;
  const lastVelRef = useRef(lastVel); lastVelRef.current = lastVel;
  const cursorRef = useRef(cursorTime); cursorRef.current = cursorTime;
  const clipboardRef = useRef([]);
  const draggingRef = useRef(false);
  const cancelDragRef = useRef(null);
  const scrollRef = useRef(null);
  const flashTimerRef = useRef(0);
  const pvPosRef = useRef(0);
  const pvPlayingRef = useRef(false);
  const pvRafRef = useRef(0);
  const pvPrevRef = useRef(0);
  const mountedRef = useRef(true);

  const say = useCallback((msg) => {
    setFlash(msg);
    clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => { if (mountedRef.current) setFlash(''); }, 1800);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(flashTimerRef.current);
      cancelAnimationFrame(pvRafRef.current);
    };
  }, []);

  /* ---------------------------- derived rows ------------------------- */
  const usedPitches = useMemo(() => [...new Set(notes.map((n) => n.midi))].sort((a, b) => b - a), [notes]);

  useEffect(() => {
    if (!fold || draggingRef.current) return;
    const base = isDrum ? usedPitches.filter((m) => m >= 36 && m <= 51) : usedPitches;
    setFoldPitches((prev) => (prev.length === base.length && prev.every((v, i) => v === base[i]) ? prev : base));
  }, [fold, usedPitches, isDrum]);

  const rows = useMemo(() => {
    if (isDrum) {
      if (fold && foldPitches.length) return foldPitches;
      const pads = [];
      for (let m = 51; m >= 36; m--) pads.push(m);
      return pads;
    }
    if (fold && foldPitches.length) return foldPitches;
    let lo = 48; let hi = 72;
    if (notes.length) {
      let mn = 127; let mx = 0;
      for (const n of notes) { if (n.midi < mn) mn = n.midi; if (n.midi > mx) mx = n.midi; }
      lo = Math.max(0, mn - 3); hi = Math.min(127, mx + 3);
      if (hi - lo < 24) {
        const mid = Math.round((lo + hi) / 2);
        lo = Math.max(0, mid - 12); hi = Math.min(127, lo + 24);
        if (hi - lo < 24) lo = Math.max(0, hi - 24);
      }
    }
    const out = [];
    for (let m = hi; m >= lo; m--) out.push(m);
    if (smartView) {
      const pcs = scalePitchClasses(smartKey, smartScale);
      const usedSet = new Set(notes.map((n) => n.midi));
      return out.filter((m) => pcs.includes(((m % 12) + 12) % 12) || usedSet.has(m));
    }
    return out;
  }, [isDrum, ins.id, fold, foldPitches, notes, smartView, smartKey, smartScale]);

  const rowIndex = useMemo(() => {
    const m = new Map();
    rows.forEach((pitch, i) => m.set(pitch, i));
    return m;
  }, [rows]);
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const rowIndexRef = useRef(rowIndex); rowIndexRef.current = rowIndex;

  const keyW = isDrum ? KEY_W_DRUM : KEY_W_MEL;
  const gridW = Math.max(240, Math.round(duration * pxPerSec));
  const gridH = rows.length * ROW_H;
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  /* --------------------------- commit helper ------------------------- */
  const commit = useCallback((next, opts = {}) => {
    const norm = normalizeMidiNotes(next, durationRef.current);
    notesRef.current = norm;
    if (opts.coalesceKey) onUpdateNotes?.(clip.id, norm, { coalesceKey: opts.coalesceKey, coalesceMs: opts.coalesceMs ?? 900 });
    else onUpdateNotes?.(clip.id, norm);
    return norm;
  }, [clip.id, onUpdateNotes]);

  const snapTime = useCallback((t, bypass = false) => {
    const dur = durationRef.current;
    if (bypass) return round3(clamp(t, 0, Math.max(0, dur - 0.02)));
    const gb = gridBeatsRef.current;
    if (!gb) return round3(clamp(t, 0, Math.max(0, dur - 0.02)));
    const spb = secPerBeatRef.current;
    const beats = Math.round(t / spb / gb) * gb;
    return round3(clamp(beats * spb, 0, Math.max(0, dur - 0.02)));
  }, []);

  const hasSel = useCallback(() => {
    const set = selectedRef.current;
    if (!set || !set.length) return null;
    const s = new Set(set);
    return notesRef.current.some((n) => s.has(n.id)) ? s : null;
  }, []);

  const targetsOf = useCallback((set) => {
    const cur = notesRef.current;
    if (!set) return cur;
    return cur.filter((n) => set.has(n.id));
  }, []);

  const pruneSelection = useCallback((list) => {
    const ids = new Set(list.map((n) => n.id));
    setSelected((prev) => {
      const next = prev.filter((id) => ids.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, []);

  /* --------------------------- note mutations ------------------------ */
  const addNote = useCallback((midi, t, lengthBeats, opts = {}) => {
    if (!Number.isFinite(midi)) return null;
    const cur = notesRef.current;
    if (cur.length >= MAX_NOTES_PER_CLIP) { say('This clip has reached its 4096-note limit.'); return null; }
    const dur = durationRef.current;
    const spb = secPerBeatRef.current;
    const start = snapTime(t);
    if (start >= dur - 0.025) return null;
    const lengthSec = opts.lengthSec != null ? opts.lengthSec : (lengthBeats || lastLenRef.current) * spb;
    const noteDur = round3(clamp(Math.min(MAX_NOTE_DURATION, lengthSec), 0.02, dur - start));
    const note = {
      id: uid('note'), midi: Math.round(clampNum(midi, 0, 127, 60)),
      start, duration: noteDur, velocity: clamp(Math.round(opts.velocity ?? lastVelRef.current), 1, 127),
    };
    const next = [...cur, note];
    commit(next, { coalesceKey: opts.coalesceKey, coalesceMs: opts.coalesceMs });
    setSelected([note.id]);
    setCursorTime(start);
    return note;
  }, [commit, say, snapTime]);

  const deleteSelected = useCallback(() => {
    const sel = hasSel();
    const cur = notesRef.current;
    const doomed = sel ? cur.filter((n) => sel.has(n.id)) : null;
    if (!doomed || !doomed.length) { say('Select notes to delete — or switch to Draw and double-click a note.'); return; }
    const next = cur.filter((n) => !sel.has(n.id));
    commit(next);
    setSelected([]);
    say(`Deleted ${doomed.length} note${doomed.length === 1 ? '' : 's'}`);
  }, [commit, hasSel, say]);

  const deleteNoteById = useCallback((id) => {
    const cur = notesRef.current;
    if (!cur.some((n) => n.id === id)) return;
    const next = cur.filter((n) => n.id !== id);
    commit(next);
    setSelected((prev) => prev.filter((x) => x !== id));
    setCursorTime(cur.find((n) => n.id === id)?.start ?? cursorRef.current);
  }, [commit]);

  /* ------------------------------ clipboard -------------------------- */
  const copySelected = useCallback((cut = false) => {
    const sel = hasSel();
    if (!sel) { say('Select notes first to copy.'); return; }
    const picked = notesRef.current.filter((n) => sel.has(n.id)).map((n) => ({ ...n }));
    clipboardRef.current = picked;
    setClipCount(picked.length);
    if (cut) {
      const next = notesRef.current.filter((n) => !sel.has(n.id));
      commit(next);
      setSelected([]);
    }
    say(`${cut ? 'Cut' : 'Copied'} ${picked.length} note${picked.length === 1 ? '' : 's'}`);
    return picked;
  }, [commit, hasSel, say]);

  const pasteClipboard = useCallback((atTime) => {
    const clipNotes = clipboardRef.current;
    if (!clipNotes.length) { say('Clipboard is empty — copy notes first.'); return; }
    const cur = notesRef.current;
    if (cur.length + clipNotes.length > MAX_NOTES_PER_CLIP) { say('Not enough room — 4096-note clip limit.'); return; }
    const dur = durationRef.current;
    const spb = secPerBeatRef.current;
    const rawAt = atTime == null ? cursorRef.current : atTime;
    const minStart = Math.min(...clipNotes.map((n) => n.start));
    const maxEnd = Math.max(...clipNotes.map((n) => n.start + n.duration));
    const baseAt = snapTime(rawAt);
    const delta = baseAt - minStart;
    const pasted = [];
    for (const n of clipNotes) {
      let start = round3(n.start + delta);
      if (start > dur - 0.02) start = round3(Math.max(0, dur - 0.02 - Math.min(n.duration, 0.1)));
      if (start < 0) start = 0;
      const nd = round3(clamp(Math.min(n.duration, dur - start), 0.02, MAX_NOTE_DURATION));
      pasted.push({ ...n, id: uid('note'), start, duration: nd });
    }
    const next = [...cur, ...pasted];
    commit(next);
    setSelected(pasted.map((n) => n.id));
    const nextCursor = round3(clamp(baseAt + Math.min(dur - baseAt, maxEnd - minStart), 0, Math.max(0, dur - 0.02)));
    setCursorTime(nextCursor);
    setLastVel(pasted[0].velocity);
    setLastLenBeats(clamp((maxEnd - minStart) / spb || lastLenRef.current, 0.125, 16));
    say(`Pasted ${pasted.length} note${pasted.length === 1 ? '' : 's'} at ${baseAt.toFixed(2)}s`);
  }, [commit, say, snapTime]);

  /* --------------------------- bulk operations ----------------------- */
  const transposeBy = useCallback((delta) => {
    if (isDrum || !delta) return;
    const cur = notesRef.current;
    const sel = hasSel();
    let touched = 0;
    const next = cur.map((n) => {
      if (sel && !sel.has(n.id)) return n;
      const midi = clamp(n.midi + delta, 0, 127);
      if (midi === n.midi) return n;
      touched += 1;
      return { ...n, midi };
    });
    if (!touched) return;
    commit(next);
    say(`Transposed ${touched} note${touched === 1 ? '' : 's'} ${delta > 0 ? '+' : ''}${delta} semitone${Math.abs(delta) === 1 ? '' : 's'}`);
  }, [commit, hasSel, isDrum, say]);

  const applyQuantize = useCallback(() => {
    const cur = notesRef.current;
    const sel = hasSel();
    if (!cur.length) { say('No notes to quantize.'); return; }
    const step = quantBeats * secPerBeatRef.current;
    const dur = durationRef.current;
    let touched = 0;
    const next = cur.map((n) => {
      if (sel && !sel.has(n.id)) return n;
      let start = Math.round(n.start / step) * step;
      start = round3(clamp(start, 0, Math.max(0, dur - 0.02)));
      const nd = round3(clamp(Math.min(n.duration, dur - start), 0.02, MAX_NOTE_DURATION));
      touched += 1;
      return { ...n, start, duration: nd };
    });
    commit(next);
    const label = QUANTIZE.find((q) => Math.abs(q.v - quantBeats) < 1e-6)?.label || `${quantBeats}`;
    say(`Quantized ${touched} note${touched === 1 ? '' : 's'} to ${label}`);
  }, [commit, hasSel, quantBeats, say]);

  const applyHumanize = useCallback(() => {
    const cur = notesRef.current;
    const sel = hasSel();
    if (!cur.length) { say('No notes to humanize.'); return; }
    const dur = durationRef.current;
    const jitter = Math.min(0.024, secPerBeatRef.current * 0.09);
    let touched = 0;
    const next = cur.map((n) => {
      if (sel && !sel.has(n.id)) return n;
      touched += 1;
      const start = round3(clamp(n.start + (Math.random() * 2 - 1) * jitter, 0, Math.max(0, dur - 0.02)));
      const nd = round3(clamp(Math.min(n.duration, dur - start), 0.02, MAX_NOTE_DURATION));
      const velocity = clamp(Math.round(n.velocity + (Math.random() * 2 - 1) * 10), 1, 127);
      return { ...n, start, duration: nd, velocity };
    });
    commit(next);
    say(`Humanized ${touched} note${touched === 1 ? '' : 's'} (±${Math.round(jitter * 1000)} ms, ±10 velocity)`);
  }, [commit, hasSel, say]);

  const applyLegato = useCallback(() => {
    const cur = notesRef.current;
    const sel = hasSel();
    if (!cur.length) { say('No notes for legato.'); return; }
    const dur = durationRef.current;
    const sortedAll = [...cur].sort((a, b) => a.start - b.start || a.midi - b.midi);
    const nextStartFor = (note) => {
      let best = dur;
      for (const m of sortedAll) {
        if (m.id === note.id) continue;
        if (m.start > note.start + 0.008 && m.start < best) best = m.start;
      }
      return best;
    };
    let touched = 0;
    const next = cur.map((n) => {
      if (sel && !sel.has(n.id)) return n;
      const end = Math.min(dur, nextStartFor(n));
      let nd = end - n.start;
      if (nd < 0.02) return n;
      nd = round3(clamp(Math.min(nd, MAX_NOTE_DURATION), 0.02, dur - n.start));
      if (Math.abs(nd - n.duration) < 0.001) return n;
      touched += 1;
      return { ...n, duration: nd };
    });
    if (!touched) { say('Notes already connect legato.'); return; }
    commit(next);
    say(`Connected ${touched} note${touched === 1 ? '' : 's'} legato`);
  }, [commit, hasSel, say]);

  const randomizeVelocities = useCallback((maxVel = 127) => {
    const cur = notesRef.current;
    const sel = hasSel();
    if (!cur.length) { say('No notes to randomize.'); return; }
    const cap = clamp(Math.round(maxVel), 1, 127);
    const floor = Math.max(1, Math.round(cap * 0.42));
    let touched = 0;
    const next = cur.map((n) => {
      if (sel && !sel.has(n.id)) return n;
      touched += 1;
      const velocity = clamp(Math.round(floor + Math.random() * (cap - floor)), 1, cap);
      return { ...n, velocity };
    });
    commit(next);
    say(`Randomized velocity on ${touched} note${touched === 1 ? '' : 's'} (max ${cap})`);
  }, [commit, hasSel, say]);

  /* ------------------------------ preview ---------------------------- */
  const pvAnchorRef = useRef({ wall: 0, pos: 0 });
  const fxSig = useMemo(() => {
    try { return JSON.stringify(track.effects || []); } catch { return '[]'; }
  }, [track.effects]);

  useEffect(() => {
    try { preparePreview(track, { bpm: bpmSafe }); } catch { /* noop */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.id, track.volume, fxSig, bpmSafe]);

  const stopPreview = useCallback(() => {
    pvPlayingRef.current = false;
    cancelAnimationFrame(pvRafRef.current);
    setPvPlaying(false);
    setDragHint('');
  }, []);

  useEffect(() => () => {
    pvPlayingRef.current = false;
    cancelAnimationFrame(pvRafRef.current);
  }, []);

  const audition = useCallback((midi, velocity = 0.82, durSec = null) => {
    try {
      previewNote(track, ins, midi, clamp(velocity, 0.03, 1), {
        duration: durSec != null ? durSec : (isDrum ? 0.2 : 0.45),
        controls,
      });
    } catch { /* audio unavailable */ }
  }, [track, ins, isDrum, controls]);

  const triggerPreviewNote = useCallback((n) => {
    try {
      previewNote(track, ins, n.midi, clamp(n.velocity / 127, 0.03, 1), {
        duration: isDrum ? 0.22 : Math.max(0.04, Math.min(4, n.duration)),
        controls,
      });
    } catch { /* noop */ }
  }, [track, ins, isDrum, controls]);

  const startPreview = useCallback(() => {
    if (pvPlayingRef.current) return;
    try { preparePreview(track, { bpm: bpmSafe }); } catch { /* noop */ }
    const dur = durationRef.current;
    let from = pvPosRef.current;
    if (!(from >= 0) || from >= dur - 0.03) from = 0;
    pvPrevRef.current = from;
    pvPosRef.current = from;
    setPvPos(from);
    pvAnchorRef.current = { wall: performance.now(), pos: from };
    pvPlayingRef.current = true;
    setPvPlaying(true);
    const tick = () => {
      if (!pvPlayingRef.current) return;
      const anchor = pvAnchorRef.current;
      const cur = Math.min(durationRef.current, anchor.pos + (performance.now() - anchor.wall) / 1000);
      const prev = pvPrevRef.current;
      if (cur > prev) {
        for (const n of notesRef.current) {
          const hit = (n.start > prev + 1e-6 || (prev === 0 && n.start <= 1e-6)) && n.start <= cur + 0.0005;
          if (hit) triggerPreviewNote(n);
        }
        pvPrevRef.current = cur;
        pvPosRef.current = cur;
        setPvPos(cur);
      }
      if (cur >= durationRef.current - 0.0005) {
        pvPlayingRef.current = false;
        setPvPlaying(false);
        return;
      }
      pvRafRef.current = requestAnimationFrame(tick);
    };
    pvRafRef.current = requestAnimationFrame(tick);
  }, [triggerPreviewNote, track, bpmSafe]);

  const startPreviewRef = useRef(null); startPreviewRef.current = startPreview;
  const seekPreviewTime = useCallback((t) => {
    const clamped = clamp(t, 0, durationRef.current);
    pvPrevRef.current = clamped;
    pvPosRef.current = clamped;
    setPvPos(clamped);
    if (pvPlayingRef.current) {
      pvAnchorRef.current = { wall: performance.now(), pos: clamped };
    }
  }, []);

  const onRulerPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const timeAt = (clientX) => (clientX - rect.left) / pxPerSecRef.current;
    seekPreviewTime(timeAt(e.clientX));
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    const onMove = (ev) => seekPreviewTime(timeAt(ev.clientX));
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

  /* --------------------------- nudge + select all -------------------- */
  const nudgeSelected = useCallback((dir, fine = false) => {
    const sel = hasSel();
    if (!sel) { say('Select notes to nudge.'); return; }
    const cur = notesRef.current;
    const dur = durationRef.current;
    const gb = gridBeatsRef.current || 0.25;
    const stepSec = fine ? 0.01 : gb * secPerBeatRef.current;
    const next = cur.map((n) => {
      if (!sel.has(n.id)) return n;
      const start = round3(clamp(n.start + dir * stepSec, 0, Math.max(0, dur - 0.02)));
      const nd = round3(clamp(Math.min(n.duration, dur - start), 0.02, MAX_NOTE_DURATION));
      return { ...n, start, duration: nd };
    });
    commit(next, { coalesceKey: 'me-nudge', coalesceMs: 700 });
  }, [commit, hasSel, say]);

  const selectAll = useCallback(() => {
    setSelected(notesRef.current.map((n) => n.id));
    say('Selected all notes');
  }, [say]);

  const toggleFold = useCallback(() => { setFold((v) => !v); }, []);

  /* ----------------------------- keyboard ---------------------------- */
  const handlersRef = useRef({});
  handlersRef.current = {
    deleteSelected, copySelected, pasteClipboard, transposeBy, nudgeSelected, selectAll,
    onUndo, onRedo, onClose, togglePreview: () => (pvPlayingRef.current ? stopPreview() : startPreview()),
    setTool, toggleFold,
  };
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      const h = handlersRef.current;
      if (e.key === 'Escape') {
        if (cancelDragRef.current) { e.preventDefault(); e.stopPropagation(); cancelDragRef.current(); return; }
        return; // modal-level Escape is handled here only for cancelling; the window handler below closes
      }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) h.onRedo?.(); else h.onUndo?.();
        return;
      }
      if (mod && k === 'y') { e.preventDefault(); e.stopPropagation(); h.onRedo?.(); return; }
      if (mod && k === 'c') { e.preventDefault(); e.stopPropagation(); h.copySelected?.(false); return; }
      if (mod && k === 'x') { e.preventDefault(); e.stopPropagation(); h.copySelected?.(true); return; }
      if (mod && k === 'v') { e.preventDefault(); e.stopPropagation(); h.pasteClipboard?.(null); return; }
      if (mod && k === 'a') { e.preventDefault(); e.stopPropagation(); h.selectAll?.(); return; }
      if (mod || e.altKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); h.deleteSelected?.(); return; }
      if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); h.togglePreview?.(); return; }
      if (k === 'v') { e.preventDefault(); h.setTool?.('select'); return; }
      if (k === 'b' || k === 'd') { e.preventDefault(); h.setTool?.('draw'); return; }
      if (k === 'f') { e.preventDefault(); h.toggleFold?.(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); h.transposeBy?.(e.shiftKey ? 12 : 1); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); h.transposeBy?.(e.shiftKey ? -12 : -1); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault(); e.stopPropagation();
        h.nudgeSelected?.(e.key === 'ArrowLeft' ? -1 : 1, e.altKey);
        return;
      }
      if (e.key === 'Escape' && !cancelDragRef.current) { e.preventDefault(); h.onClose?.(); }
    };
    const onKeyCapture = (e) => {
      // Escape closes the editor when nothing is being dragged.
      if (e.key !== 'Escape') return;
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if (cancelDragRef.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      handlersRef.current.onClose?.();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onKeyCapture, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onKeyCapture, true);
    };
  }, []);

  /* ----------------------- initial scroll + zoom --------------------- */
  const didInitScrollRef = useRef(false);
  useEffect(() => {
    if (didInitScrollRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    didInitScrollRef.current = true;
    let focusPitch = isDrum ? 51 : 60;
    const cur = notesRef.current;
    if (cur.length) {
      const sorted = [...cur].sort((a, b) => b.midi - a.midi);
      focusPitch = sorted[Math.floor(sorted.length / 2)].midi;
    }
    const ri = rowIndexRef.current.get(focusPitch);
    if (ri != null) el.scrollTop = Math.max(0, (ri + 4) * ROW_H - 130);
  }, [isDrum]);

  const changeZoom = (dir) => {
    setPxPerBeat((z) => clamp(Math.round(dir > 0 ? z * 1.25 : z * 0.8), MIN_ZOOM, MAX_ZOOM));
  };

  /* --------------------------- grid / note UI ------------------------ */
  const posInGrid = (e, el) => {
    const r = el.getBoundingClientRect();
    return {
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      t: (e.clientX - r.left) / pxPerSecRef.current,
      row: Math.floor((e.clientY - r.top) / ROW_H),
    };
  };

  const onGridPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest?.('.me-note')) return;
    const el = e.currentTarget;
    const { t, row } = posInGrid(e, el);
    if (row < 0 || row >= rowsRef.current.length) return;
    const midi = rowsRef.current[row];
    e.preventDefault();
    if (toolRef.current === 'draw') {
      const note = addNote(midi, t, lastLenRef.current);
      if (!note) return;
      audition(midi, note.velocity / 127, isDrum ? 0.18 : Math.min(0.5, note.duration));
      draggingRef.current = true;
      cancelDragRef.current = null;
      const startX = e.clientX;
      const noteId = note.id;
      const origStart = note.start;
      const coKey = `draw-${Date.now()}-${noteId}`;
      const gridLeft = el.getBoundingClientRect().left;
      let sized = false;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (Math.abs(dx) < 4) return;
        sized = true;
        const cur = notesRef.current;
        if (!cur.some((n) => n.id === noteId)) return;
        const durNow = durationRef.current;
        let endT = clamp((ev.clientX - gridLeft) / pxPerSecRef.current, 0, durNow);
        if (!ev.altKey) {
          const gb = gridBeatsRef.current;
          if (gb) { const spb = secPerBeatRef.current; endT = Math.round(endT / spb / gb) * gb * spb; }
        }
        const nd = round3(clamp(endT - origStart, 0.02, Math.min(MAX_NOTE_DURATION, durNow - origStart)));
        commit(cur.map((n) => (n.id === noteId ? { ...n, duration: nd } : n)), { coalesceKey: coKey, coalesceMs: 900 });
      };
      const cleanup = () => {
        draggingRef.current = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        setDragHint('');
      };
      const onUp = () => {
        cleanup();
        const cur = notesRef.current.find((n) => n.id === noteId);
        if (cur && sized) {
          const beats = round3(cur.duration / secPerBeatRef.current);
          if (beats >= 0.125) { setLastLenBeats(beats); lastLenRef.current = beats; }
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      setDragHint('Drag to set the note length · release to place');
      return;
    }
    setSelected([]);
    setCursorTime(snapTime(t, e.altKey));
    setDragHint('');
  };

  const onGridDoubleClick = (e) => {
    if (e.target.closest?.('.me-note')) return;
    if (toolRef.current !== 'select') return;
    const el = e.currentTarget;
    const { t, row } = posInGrid(e, el);
    if (row < 0 || row >= rowsRef.current.length) return;
    const midi = rowsRef.current[row];
    const note = addNote(midi, t, lastLenRef.current);
    if (note) audition(midi, note.velocity / 127, isDrum ? 0.18 : Math.min(0.45, note.duration));
  };

  const onNotePointerDown = (e, note) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const curSel = selectedRef.current;
    if (e.shiftKey) {
      setSelected((prev) => (prev.includes(note.id) ? prev.filter((x) => x !== note.id) : [...prev, note.id]));
      return;
    }
    const ids = curSel.includes(note.id) ? curSel : [note.id];
    if (!curSel.includes(note.id)) setSelected([note.id]);
    draggingRef.current = true;
    const startX = e.clientX;
    const startY = e.clientY;
    const idSet = new Set(ids.length ? ids : [note.id]);
    let orig = notesRef.current.filter((n) => idSet.has(n.id)).map((n) => ({ ...n }));
    if (!orig.some((n) => n.id === note.id)) orig.push({ ...note });
    const rowsNow = rowsRef.current;
    const rowIdxNow = rowIndexRef.current;
    const primary = orig.find((n) => n.id === note.id) || note;
    const velMode = velocityMode;
    const coKey = `${velMode ? 'vel' : 'move'}-${Date.now()}-${note.id}`;
    let moved = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      moved = true;
      const cur = notesRef.current;
      if (velMode) {
        const dv = Math.round(-dy * 0.65);
        const map = new Map(orig.map((o) => [o.id, clamp(o.velocity + dv, 1, 127)]));
        const next = cur.map((n) => {
          const v = map.get(n.id);
          return v == null ? n : { ...n, velocity: v };
        });
        commit(next, { coalesceKey: coKey, coalesceMs: 900 });
        return;
      }
      const dt = dx / pxPerSecRef.current;
      const rowDelta = Math.round(dy / ROW_H);
      const durNow = durationRef.current;
      const map = new Map();
      for (const o of orig) {
        const nd = round3(Math.min(o.duration, MAX_NOTE_DURATION, durNow - 0.02));
        let ns;
        if (ev.altKey) {
          ns = round3(clamp(o.start + dt, 0, Math.max(0, durNow - nd)));
        } else {
          ns = snapTime(o.start + dt, false);
          if (ns + nd > durNow) ns = round3(Math.max(0, durNow - nd));
        }
        let nmidi = o.midi;
        const ri = rowIdxNow.get(o.midi);
        if (ri != null) {
          nmidi = rowsNow[clamp(ri + rowDelta, 0, rowsNow.length - 1)];
        }
        map.set(o.id, { start: ns, midi: nmidi, duration: nd });
      }
      const next = cur.map((n) => {
        const p = map.get(n.id);
        return p ? { ...n, ...p } : n;
      });
      commit(next, { coalesceKey: coKey, coalesceMs: 900 });
    };
    const cleanup = () => {
      draggingRef.current = false;
      cancelDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragHint('');
    };
    const revert = () => {
      const origMap = new Map(orig.map((o) => [o.id, o]));
      const cur = notesRef.current;
      const next = cur.map((n) => (origMap.has(n.id) ? { ...n, ...origMap.get(n.id) } : n));
      commit(next, { coalesceKey: coKey, coalesceMs: 900 });
      cleanup();
    };
    const onUp = () => {
      const wasMoved = moved;
      cleanup();
      if (wasMoved) {
        const sn = notesRef.current.find((n) => n.id === note.id);
        if (!sn) return;
        if (velMode) {
          if (idSet.size === 1) { setLastVel(sn.velocity); lastVelRef.current = sn.velocity; }
        } else {
          setCursorTime(sn.start);
          if (idSet.size === 1) {
            const beats = round3(sn.duration / secPerBeatRef.current);
            if (beats >= 0.125) { setLastLenBeats(beats); lastLenRef.current = beats; }
          }
        }
      } else if (!velMode) {
        setCursorTime(primary.start);
        audition(note.midi, note.velocity / 127, isDrum ? 0.18 : Math.min(0.45, note.duration));
      }
    };
    cancelDragRef.current = revert;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    setDragHint(velMode ? 'Drag up / down to set velocity · Esc cancels' : 'Drag to move · Alt bypasses snap · Esc cancels');
  };

  const onResizePointerDown = (e, note) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setSelected([note.id]);
    draggingRef.current = true;
    const startX = e.clientX;
    const origStart = note.start;
    const origDur = note.duration;
    const coKey = `resize-${Date.now()}-${note.id}`;
    let changed = false;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) < 2) return;
      changed = true;
      const cur = notesRef.current;
      const durNow = durationRef.current;
      let endT = clamp(origStart + origDur + dx / pxPerSecRef.current, 0, durNow);
      if (!ev.altKey) {
        const gb = gridBeatsRef.current;
        if (gb) { const spb = secPerBeatRef.current; endT = Math.round(endT / spb / gb) * gb * spb; }
      }
      endT = clamp(endT, 0, durNow);
      const nd = round3(clamp(endT - origStart, 0.02, Math.min(MAX_NOTE_DURATION, durNow - origStart)));
      commit(cur.map((n) => (n.id === note.id ? { ...n, duration: nd } : n)), { coalesceKey: coKey, coalesceMs: 900 });
    };
    const cleanup = () => {
      draggingRef.current = false;
      cancelDragRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragHint('');
    };
    const revert = () => {
      const cur = notesRef.current;
      commit(cur.map((n) => (n.id === note.id ? { ...n, duration: origDur } : n)), { coalesceKey: coKey, coalesceMs: 900 });
      cleanup();
    };
    const up = () => {
      const sn = notesRef.current.find((n) => n.id === note.id);
      const wasChanged = changed;
      cleanup();
      if (!sn) return;
      if (wasChanged) {
        const beats = round3(sn.duration / secPerBeatRef.current);
        if (beats >= 0.125) { setLastLenBeats(beats); lastLenRef.current = beats; }
        setCursorTime(sn.start);
      }
    };
    cancelDragRef.current = revert;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    setDragHint('Drag to resize the note · Alt bypasses snap · Esc cancels');
  };

  const onVelBarDown = (e, note) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const lane = e.currentTarget.closest('.me-vel-lane');
    if (!lane) return;
    const rect = lane.getBoundingClientRect();
    const curSel = selectedRef.current;
    const ids = new Set(curSel.includes(note.id) && curSel.length > 1 ? curSel : [note.id]);
    if (!curSel.includes(note.id)) setSelected([note.id]);
    const coKey = `velbar-${Date.now()}-${note.id}`;
    const velFromY = (clientY) => {
      const usable = Math.max(1, rect.height - 28);
      const v = Math.round(clamp(1 - (clientY - rect.top - 10) / usable, 0, 1) * 127);
      return clamp(v || 1, 1, 127);
    };
    const apply = (clientY) => {
      const vel = velFromY(clientY);
      const cur = notesRef.current;
      const next = cur.map((n) => (ids.has(n.id) ? { ...n, velocity: vel } : n));
      commit(next, { coalesceKey: coKey, coalesceMs: 900 });
    };
    apply(e.clientY);
    const move = (ev) => apply(ev.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const sn = notesRef.current.find((n) => n.id === note.id);
      if (sn && ids.size === 1) { setLastVel(sn.velocity); lastVelRef.current = sn.velocity; }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  /* ------------------------------ ruler ------------------------------ */
  const rulerTicks = useMemo(() => {
    const spb = secPerBeat;
    const totalBeats = duration / spb;
    const out = [];
    const labelEvery = Math.max(1, Math.ceil(30 / Math.max(1, pxPerBeat * 4 / 4)) * 4);
    const maxBeat = Math.ceil(totalBeats - 1e-6);
    for (let b = 0; b <= maxBeat; b++) {
      const isBar = b % 4 === 0;
      const barNo = b / 4 + 1;
      let label = null;
      if (isBar && (barNo - 1) * 4 % labelEvery === 0) label = barNo;
      out.push({ b, x: b * pxPerBeat, isBar, label });
    }
    return out;
  }, [duration, secPerBeat, pxPerBeat]);

  /* ------------------------------ derived render data ---------------- */
  const pcs = useMemo(() => scalePitchClasses(smartKey, smartScale), [smartKey, smartScale]);
  const usedSet = useMemo(() => new Set(notes.map((n) => n.midi)), [notes]);
  const selCount = notes.reduce((acc, n) => acc + (selectedSet.has(n.id) ? 1 : 0), 0);
  const hasNotes = notes.length > 0;
  const gridStyle = {
    width: `${gridW}px`,
    height: `${gridH}px`,
    '--me-beat': `${pxPerBeat}px`,
    '--me-bar': `${pxPerBeat * 4}px`,
    '--me-sub': `${pxPerBeat * (gridBeats || 4)}px`,
    '--me-row': `${ROW_H}px`,
  };

  return (
    <div
      className="me-overlay"
      role="presentation"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div className="me" role="dialog" aria-modal="true" aria-label={`MIDI Editor — ${clip.name}`}>
        <header className="me-top">
          <div className="me-top-left">
            <span className="me-logo" aria-hidden="true"><KeyboardMusic size={16} /></span>
            <strong className="me-title">MIDI Editor</strong>
            <span className="me-clip-name" title={clip.name}>{clip.name}</span>
            <span className="me-track-chip" title={track.name}><i style={{ background: trackColor }} aria-hidden="true" />{track.name}</span>
            <span className="me-ins-chip">{isDrum ? 'Drum Kit' : 'Instrument'} · {ins.name}</span>
            <span className="me-selchip">{selCount > 0 ? `${selCount} selected` : `${notes.length} note${notes.length === 1 ? '' : 's'}`}</span>
          </div>
          <div className="me-top-right">
            <button type="button" className="me-hbtn" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl/⌘ Z)" aria-label="Undo"><Undo2 size={16} /></button>
            <button type="button" className="me-hbtn" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl/⌘ Shift Z)" aria-label="Redo"><Redo2 size={16} /></button>
            <span className="me-top-div" aria-hidden="true" />
            <button type="button" className="me-hbtn me-close" onClick={onClose} title="Close MIDI Editor (Esc)" aria-label="Close MIDI editor"><X size={17} /></button>
          </div>
        </header>

        <div className="me-tools" role="toolbar" aria-label="MIDI editing tools">
          <div className="me-tgroup" role="group" aria-label="Tool">
            <button
              type="button"
              className={`me-tbtn ${tool === 'select' ? 'is-on' : ''}`}
              onClick={() => setTool('select')}
              aria-pressed={tool === 'select'}
              title="Select tool (V) — drag notes, double-click empty grid to add"
            ><MousePointer2 size={14} /><span>Select</span></button>
            <button
              type="button"
              className={`me-tbtn ${tool === 'draw' ? 'is-on' : ''}`}
              onClick={() => setTool('draw')}
              aria-pressed={tool === 'draw'}
              title="Draw tool (B) — click empty grid to add a note, drag to set its length"
            ><Pencil size={14} /><span>Draw</span></button>
          </div>

          <span className="me-div" aria-hidden="true" />

          <div className="me-tgroup" role="group" aria-label="Clipboard">
            <button type="button" className="me-ibtn" onClick={() => copySelected(false)} disabled={!selCount} title="Copy selected notes (Ctrl/⌘ C)" aria-label="Copy notes"><Copy size={14} /></button>
            <button type="button" className="me-ibtn" onClick={() => copySelected(true)} disabled={!selCount} title="Cut selected notes (Ctrl/⌘ X)" aria-label="Cut notes"><Scissors size={14} /></button>
            <button type="button" className="me-ibtn" onClick={() => pasteClipboard(null)} disabled={!clipCount} title="Paste notes at the cursor (Ctrl/⌘ V)" aria-label="Paste notes"><ClipboardPaste size={14} /></button>
            <button type="button" className="me-ibtn danger" onClick={deleteSelected} disabled={!selCount} title="Delete selected notes (Del)" aria-label="Delete notes"><Trash2 size={14} /></button>
          </div>

          <span className="me-div" aria-hidden="true" />

          <div className="me-tgroup me-tgroup-lab" role="group" aria-label="Transpose">
            <span className="me-tlabel"><ArrowLeftRight size={13} /> Transpose</span>
            {[-12, -1, 1, 12].map((d) => (
              <button
                key={d}
                type="button"
                className="me-tbtn me-num"
                onClick={() => transposeBy(d)}
                disabled={isDrum || !hasNotes}
                title={isDrum ? 'Transpose is for pitched instruments' : `Transpose ${selCount ? 'selected' : 'all'} notes by ${d > 0 ? '+' : ''}${d} semitone${Math.abs(d) === 1 ? '' : 's'}`}
              >{d > 0 ? `+${d}` : d}</button>
            ))}
          </div>

          <span className="me-div" aria-hidden="true" />

          <div className="me-tgroup me-tgroup-lab" role="group" aria-label="Note cleanup">
            <label className="me-tlabel" title="Quantize division"><Grid3x3 size={13} /> Quantize</label>
            <select
              className="me-sel"
              aria-label="Quantize division"
              value={quantBeats}
              onChange={(e) => setQuantBeats(Number(e.target.value))}
            >
              {QUANTIZE.map((q) => <option key={q.label} value={q.v}>{q.label}</option>)}
            </select>
            <button
              type="button"
              className="me-tbtn"
              onClick={applyQuantize}
              disabled={!hasNotes}
              title="Snap note starts to the chosen division (selected notes, or all when nothing is selected)"
            ><AlignHorizontalSpaceAround size={14} /><span>Apply</span></button>
            <button
              type="button"
              className="me-tbtn"
              onClick={applyHumanize}
              disabled={!hasNotes}
              title="Add subtle timing and velocity variation to selected notes (or all)"
            ><Dices size={14} /><span>Humanize</span></button>
            <button
              type="button"
              className="me-tbtn"
              onClick={applyLegato}
              disabled={!hasNotes}
              title="Extend selected notes (or all) so each reaches the next note"
            ><StretchHorizontal size={14} /><span>Legato</span></button>
          </div>

          <span className="me-div" aria-hidden="true" />

          <div className="me-tgroup" role="group" aria-label="View">
            <button
              type="button"
              className={`me-tbtn ${fold ? 'is-on' : ''}`}
              onClick={() => setFold((v) => !v)}
              aria-pressed={fold}
              title="Fold rows to the notes in this clip (F)"
            ><FoldVertical size={14} /><span>Fold</span></button>
            <button
              type="button"
              className={`me-tbtn ${smartView ? 'is-on' : ''}`}
              onClick={() => setSmartView((v) => !v)}
              aria-pressed={smartView}
              disabled={isDrum}
              title={isDrum ? 'Smart View applies to pitched instruments' : 'Smart View — show the rows in the chosen key & scale (plus any row with notes)'}
            >{smartView ? <Eye size={14} /> : <EyeOff size={14} />}<span>Smart</span></button>
            {smartView && !isDrum && (
              <>
                <select className="me-sel" aria-label="Smart View key" value={smartKey} onChange={(e) => setSmartKey(e.target.value)}>
                  {AUTOPITCH_KEYS.map((k) => <option key={k.id} value={k.id}>{k.id}</option>)}
                </select>
                <select className="me-sel me-sel-wide" aria-label="Smart View scale" value={smartScale} onChange={(e) => setSmartScale(e.target.value)}>
                  {SMART_SCALES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </>
            )}
          </div>

          <span className="me-div" aria-hidden="true" />

          <div className="me-tgroup me-tgroup-lab" role="group" aria-label="Snap and velocity">
            <label className="me-tlabel" title="Grid snap used when adding, moving and resizing notes">Snap</label>
            <select
              className="me-sel"
              aria-label="Grid snap"
              value={gridBeats}
              onChange={(e) => setGridBeats(Number(e.target.value))}
            >
              {GRID_SNAPS.map((g) => <option key={g.label} value={g.v}>{g.label}</option>)}
            </select>
            <button
              type="button"
              className={`me-tbtn ${velocityMode ? 'is-on' : ''}`}
              onClick={() => setVelocityMode((v) => !v)}
              aria-pressed={velocityMode}
              title="Velocity mode — drag notes up/down or edit the velocity lane below the grid"
            ><AlignHorizontalSpaceAround size={14} /><span>Velocity</span></button>
            <select
              className="me-sel"
              aria-label="Randomize maximum velocity"
              value={velCap}
              onChange={(e) => setVelCap(Number(e.target.value))}
              title="Maximum velocity used by Randomize"
            >
              <option value={64}>Max 64</option>
              <option value={96}>Max 96</option>
              <option value={127}>Max 127</option>
            </select>
            <button
              type="button"
              className="me-tbtn"
              onClick={() => randomizeVelocities(velCap)}
              disabled={!hasNotes}
              title={`Randomize velocities on selected notes (or all) up to ${velCap}`}
            ><Shuffle size={14} /><span>Randomize</span></button>
          </div>

          <div className="me-tools-spacer" />

          <div className="me-tgroup" role="group" aria-label="Zoom">
            <button
              type="button"
              className="me-ibtn"
              onClick={() => changeZoom(-1)}
              disabled={pxPerBeat <= MIN_ZOOM}
              title="Zoom out"
              aria-label="Zoom out"
            ><Minus size={14} /></button>
            <span className="me-zoom-val" title="Pixels per beat">{Math.round(pxPerBeat)}</span>
            <button
              type="button"
              className="me-ibtn"
              onClick={() => changeZoom(1)}
              disabled={pxPerBeat >= MAX_ZOOM}
              title="Zoom in"
              aria-label="Zoom in"
            ><Plus size={14} /></button>
          </div>

          <div className="me-tgroup" role="group" aria-label="Preview transport">
            <button
              type="button"
              className="me-play"
              onClick={() => (pvPlaying ? stopPreview() : startPreview())}
              aria-pressed={pvPlaying}
              title={pvPlaying ? 'Stop preview (Space)' : 'Preview this clip with the track instrument (Space)'}
            >
              {pvPlaying ? <Square size={12} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
              <span>{pvPlaying ? 'Stop' : 'Preview'}</span>
            </button>
          </div>
        </div>

        <div className="me-stage">
          <div className="me-scroll" ref={scrollRef}>
            <div className="me-inner" style={{ width: `${keyW + gridW}px` }}>
              <div className="me-ruler-row">
                <div className="me-corner" style={{ width: `${keyW}px` }}>
                  <span>{isDrum ? 'Pads' : 'Pitch'}</span>
                  <em>{isDrum ? '36–51' : `${rows.length} rows`}</em>
                </div>
                <div
                  className="me-ruler"
                  style={{ width: `${gridW}px` }}
                  onPointerDown={onRulerPointerDown}
                  role="slider"
                  aria-label="Preview position"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(duration * 10) / 10}
                  aria-valuenow={Math.round(pvPos * 10) / 10}
                  title="Click or drag to move the preview playhead"
                >
                  {rulerTicks.map((t) => (
                    <span key={t.b} className={`me-tick ${t.isBar ? 'is-bar' : ''}`} style={{ left: `${t.x}px` }}>
                      {t.label != null && <em>{t.label}</em>}
                    </span>
                  ))}
                  <span className="me-ruler-head" style={{ left: `${pvPos * pxPerSec}px` }} aria-hidden="true" />
                </div>
              </div>

              <div className="me-grid-row">
                <div className="me-keys" style={{ width: `${keyW}px` }}>
                  {rows.map((m) => {
                    const pc = ((m % 12) + 12) % 12;
                    const black = !isDrum && [1, 3, 6, 8, 10].includes(pc);
                    const label = isDrum ? drumPadLabel(ins, m) : midiNoteName(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        className={`me-key ${black ? 'is-black' : ''} ${pc === 0 && !isDrum ? 'is-c' : ''} ${isDrum ? 'is-drum' : ''} ${usedSet.has(m) ? 'is-used' : ''}`}
                        style={{ height: `${ROW_H}px` }}
                        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); audition(m, 0.82, isDrum ? 0.18 : 0.5); }}
                        title={`Play ${label}`}
                        aria-label={`Play ${label}`}
                      >
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div
                  className={`me-grid ${tool === 'draw' ? 'is-draw' : ''} ${velocityMode ? 'is-velmode' : ''}`}
                  style={gridStyle}
                  onPointerDown={onGridPointerDown}
                  onDoubleClick={onGridDoubleClick}
                >
                  {notes.map((n) => {
                    const ri = rowIndex.get(n.midi);
                    if (ri == null) return null;
                    const left = n.start * pxPerSec;
                    const w = Math.max(5, n.duration * pxPerSec);
                    const sel = selectedSet.has(n.id);
                    const label = isDrum ? drumPadLabel(ins, n.midi) : midiNoteName(n.midi);
                    return (
                      <div
                        key={n.id}
                        className={`me-note ${sel ? 'is-sel' : ''} ${velocityMode ? 'is-velmode' : ''}`}
                        style={{
                          left: `${left}px`,
                          top: `${ri * ROW_H + 1}px`,
                          width: `${w}px`,
                          height: `${ROW_H - 2}px`,
                          background: trackColor,
                          opacity: sel ? 1 : 0.48 + 0.52 * (n.velocity / 127),
                        }}
                        onPointerDown={(e) => onNotePointerDown(e, n)}
                        onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); deleteNoteById(n.id); }}
                        role="button"
                        tabIndex={-1}
                        aria-label={`Note ${label}, starts ${n.start.toFixed(2)} seconds, length ${n.duration.toFixed(2)} seconds, velocity ${n.velocity}${sel ? ', selected' : ''}`}
                        aria-pressed={sel}
                        title={`${label} · ${n.start.toFixed(2)}s · ${n.duration.toFixed(2)}s · velocity ${n.velocity} — double-click to remove`}
                      >
                        {w > 34 && <span className="me-note-label">{label}</span>}
                        {velocityMode && sel && w > 60 && <span className="me-note-vel">{n.velocity}</span>}
                        <span className="me-note-handle" aria-hidden="true" onPointerDown={(e) => onResizePointerDown(e, n)} />
                      </div>
                    );
                  })}
                  {gridW > duration * pxPerSec + 1 && (
                    <div className="me-past-end" style={{ left: `${duration * pxPerSec}px` }} aria-hidden="true" />
                  )}
                  {(pvPos > 0 || pvPlaying) && (
                    <div className="me-playhead" style={{ left: `${pvPos * pxPerSec}px` }} aria-hidden="true">
                      <i />
                    </div>
                  )}
                </div>
              </div>

              {velocityMode && (
                <div className="me-vel-row">
                  <div className="me-vel-keys" style={{ width: `${keyW}px` }}>
                    <span>Velocity</span>
                    <em>1–127</em>
                  </div>
                  <div className="me-vel-lane" style={{ width: `${gridW}px`, height: `${LANE_H}px` }}>
                    {notes.map((n) => {
                      const x = Math.min(gridW - 8, Math.max(0, n.start * pxPerSec));
                      const h = Math.max(3, (n.velocity / 127) * (LANE_H - 26));
                      const sel = selectedSet.has(n.id);
                      return (
                        <button
                          key={n.id}
                          type="button"
                          className={`me-vel-bar ${sel ? 'is-sel' : ''}`}
                          style={{ left: `${x}px`, height: `${h}px`, background: trackColor }}
                          onPointerDown={(e) => onVelBarDown(e, n)}
                          title={`Velocity ${n.velocity} — drag up/down`}
                          aria-label={`Velocity ${n.velocity} for ${isDrum ? drumPadLabel(ins, n.midi) : midiNoteName(n.midi)}`}
                        />
                      );
                    })}
                    {(pvPos > 0 || pvPlaying) && (
                      <div className="me-vel-playhead" style={{ left: `${pvPos * pxPerSec}px` }} aria-hidden="true" />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <footer className="me-foot">
          <span className="me-foot-hint">
            <Info size={12} />
            {dragHint || (isDrum
              ? 'Pick a pad row and draw notes · double-click empty grid to add · double-click a note to remove · Space previews'
              : 'Double-click empty grid to add · drag notes to move · drag the right edge to resize · Alt bypasses snap · Del removes · Ctrl/⌘ C/X/V · Space previews')}
          </span>
          <span className={`me-flash ${flash ? 'is-on' : ''}`} role="status" aria-live="polite">{flash}</span>
        </footer>
      </div>
    </div>
  );
}
