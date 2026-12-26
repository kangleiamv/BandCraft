/**
 * BandCraft Studio — Virtual Instruments panel.
 *
 * Real-time instrument library (178 instruments from 11 families), an on-screen
 * 2-octave piano or 16-pad drum surface, computer Musical Typing, Web MIDI input,
 * Octave / Sustain, Attack / Release / Tone / Glide macros, Smart Chords and an
 * Arpeggiator. Every note is synthesized by instruments.js through the preview bus
 * (track volume → effects → speakers) and can be captured as a MIDI clip.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Circle, Drum, Grid3x3, KeyboardMusic, Layers, Loader2, Minus, Plus, RotateCcw, Search, Shuffle,
  SlidersHorizontal, Sparkles, Square, Star, Trash2, Upload, X,
} from 'lucide-react';
import {
  AUTOPITCH_KEYS, AUTOPITCH_SCALES, scalePitchClasses,
} from './autopitchCatalog.js';
import {
  DEFAULT_INSTRUMENT_ID, INSTRUMENT_FAMILIES, allInstruments, drumPadsFor, getInstrument,
  instrumentsByFamily, midiNoteName, normalizeInstrumentControls, searchInstruments,
} from './instrumentsCatalog.js';
import { preparePreview, previewNote } from './preview.js';
import { onSoundfontsChanged } from './soundfontRegistry.js';

const MELODIC_CODES = [
  'KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY',
  'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon', 'Quote',
];
const KEY_LABELS = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P', ';', "'"];
const WHITE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_KEYS = [{ semi: 1, after: 0 }, { semi: 3, after: 1 }, { semi: 6, after: 3 }, { semi: 8, after: 4 }, { semi: 10, after: 5 }];
const ARP_RATES = [
  { id: '1/4', label: '1/4', mult: 1 }, { id: '1/8', label: '1/8', mult: 0.5 },
  { id: '1/8T', label: '1/8T', mult: 1 / 3 }, { id: '1/16', label: '1/16', mult: 0.25 },
  { id: '1/16T', label: '1/16T', mult: 1 / 6 }, { id: '1/32', label: '1/32', mult: 0.125 },
];
const ARP_PATTERNS = [
  { id: 'up', label: 'Up' }, { id: 'down', label: 'Down' }, { id: 'updown', label: 'Up-Down' },
  { id: 'downup', label: 'Down-Up' }, { id: 'random', label: 'Random' },
];
const PREVIEW_TRACK = { id: '__preview__', type: 'instrument', volume: 0.85, effects: [] };
const CONTROLS = [
  { key: 'attack', label: 'Attack' }, { key: 'release', label: 'Release' },
  { key: 'tone', label: 'Tone' }, { key: 'glide', label: 'Glide' },
];
const MODE = { kbd: 1, midi: 2 };

export default function InstrumentsPanel({
  open, blocked = false, onClose, track = null, tracks = [], bpm = 92,
  onPickTrack, onAddInstrumentTrack, onSetInstrument, onSetControl, onResetControls,
  midiRecording = false, onStartMidiRecord, onStopMidiRecord, onRecordNoteOn, onRecordNoteOff,
  soundfonts = [], onAttachSoundfont, onRemoveSoundfont,
}) {
  const [query, setQuery] = useState('');
  const [family, setFamily] = useState('all');
  const [sfTick, setSfTick] = useState(0);
  const [sfBusy, setSfBusy] = useState(false);
  const sfInputRef = useRef(null);
  const [previewId, setPreviewId] = useState(DEFAULT_INSTRUMENT_ID);
  const [octave, setOctave] = useState(0);
  const [sustain, setSustainState] = useState(false);
  const [activeCounts, setActiveCounts] = useState({});
  const [arpNote, setArpNote] = useState(-1);
  const [arpOn, setArpOn] = useState(false);
  const [arpPattern, setArpPattern] = useState('up');
  const [arpRate, setArpRate] = useState('1/8');
  const [arpNoteLen, setArpNoteLen] = useState(0.6);
  const [arpSwing, setArpSwing] = useState(20);
  const [arpLatch, setArpLatch] = useState(false);
  const [chordsOn, setChordsOn] = useState(false);
  const [chordKey, setChordKey] = useState('C');
  const [chordScale, setChordScale] = useState('major');
  const [chordXY, setChordXY] = useState({ x: 0.25, y: 0.5 });
  const [midiStatus, setMidiStatus] = useState('idle');
  const [midiInputs, setMidiInputs] = useState([]);
  const [midiInputId, setMidiInputId] = useState('');
  const midiInputIdRef = useRef('');
  midiInputIdRef.current = midiInputId;

  const isInstTrack = Boolean(track && track.type === 'instrument');
  const trackIns = isInstTrack ? getInstrument(track.instrument?.id) : null;
  const activeIns = trackIns || getInstrument(previewId);
  const previewTrack = isInstTrack ? track : PREVIEW_TRACK;
  const controls = useMemo(() => (
    isInstTrack
      ? normalizeInstrumentControls(track.instrument?.controls, activeIns.controls)
      : normalizeInstrumentControls(activeIns.controls, activeIns.controls)
  ), [isInstTrack, track?.instrument?.controls, activeIns]);
  const insTracks = useMemo(() => tracks.filter((t) => t.type === 'instrument'), [tracks]);
  const fxSig = useMemo(() => JSON.stringify(isInstTrack ? (track.effects || []) : []), [isInstTrack, track?.effects]);
  const families = useMemo(() => [
    { id: 'all', name: 'All', count: allInstruments().length },
    ...INSTRUMENT_FAMILIES.map((f) => ({ ...f, count: instrumentsByFamily(f.id).length })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [sfTick, soundfonts.length]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => searchInstruments(query, family), [query, family, sfTick, soundfonts.length]);
  const totalInstruments = allInstruments().length;

  // The SoundFont registry is a module-level singleton — refresh the list when
  // banks are registered or removed (upload, removal, project load, undo).
  useEffect(() => onSoundfontsChanged(() => setSfTick((t) => t + 1)), []);

  const pickSoundfontFile = () => { if (!sfBusy) sfInputRef.current?.click(); };
  const onSoundfontPicked = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || sfBusy) return;
    setSfBusy(true);
    try { await onAttachSoundfont?.(file); } finally { setSfBusy(false); }
  };

  /* ----------------------------- refs ---------------------------------- */
  const openRef = useRef(open); openRef.current = open;
  const blockedRef = useRef(blocked); blockedRef.current = blocked;
  const activeInsRef = useRef(activeIns); activeInsRef.current = activeIns;
  const previewTrackRef = useRef(previewTrack); previewTrackRef.current = previewTrack;
  const controlsRef = useRef(controls); controlsRef.current = controls;
  const bpmRef = useRef(bpm); bpmRef.current = bpm;
  const voicesRef = useRef(new Map());
  const sustainRef = useRef(false);
  const pointerRef = useRef(null);
  const pressRef = useRef(null);
  const releaseRef = useRef(null);
  const panicRef = useRef(null);
  const triggerTransientRef = useRef(null);
  const recordOnRef = useRef(null);
  const recordOffRef = useRef(null);
  const setSustainRef = useRef(null);
  const keyMapRef = useRef(new Map());
  const arpRef = useRef({ pool: new Map(), inputHeld: new Map(), timer: 0, counter: 0 });
  const arpSettingsRef = useRef({});
  const stepArpRef = useRef(null);
  const startArpRef = useRef(null);
  const midiAccessRef = useRef(null);
  const midiMessageRef = useRef(null);
  const chordForRef = useRef(null);
  const chordXYRef = useRef(chordXY); chordXYRef.current = chordXY;

  const bumpActive = (midi, delta) => {
    setActiveCounts((prev) => {
      const cur = prev[midi] || 0;
      const next = cur + delta;
      const out = { ...prev };
      if (next <= 0) delete out[midi]; else out[midi] = next;
      return out;
    });
  };

  /* --------------------------- sound engine ---------------------------- */
  const playVoice = (ins, targetTrack, midi, vel, duration, ctrl) => {
    try {
      return previewNote(targetTrack, ins, midi, Math.max(0.03, Math.min(1, vel)), {
        duration: duration == null ? null : Math.max(0.03, duration),
        controls: ctrl,
      });
    } catch { return null; }
  };
  const recOn = (midi, vel) => {
    if (!onRecordNoteOn) return null;
    try { return onRecordNoteOn(midi, vel); } catch { return null; }
  };
  const recOff = (token) => {
    if (!token || !onRecordNoteOff) return;
    try { onRecordNoteOff(token); } catch { /* noop */ }
  };
  recordOnRef.current = recOn;
  recordOffRef.current = recOff;

  const triggerTransient = (midis, vel, duration, opts = {}) => {
    const ins = activeInsRef.current;
    const ctrl = controlsRef.current;
    const dt = Math.max(0.04, duration);
    for (const m of midis) {
      playVoice(ins, previewTrackRef.current, m, vel, dt, ctrl);
      const token = recordOnRef.current?.(m, vel);
      if (token) setTimeout(() => recordOffRef.current?.(token), Math.max(60, dt * 1000 + 10));
      bumpActive(m, 1);
      setTimeout(() => bumpActive(m, -1), Math.max(95, Math.min(1800, dt * 1000)));
    }
    if (opts.arp) setArpNote(midis[0] ?? -1);
  };
  triggerTransientRef.current = triggerTransient;

  const releaseEntryNow = (key) => {
    const entry = voicesRef.current.get(key);
    if (!entry) return;
    voicesRef.current.delete(key);
    for (const n of entry.notes) {
      try { n.voice?.release?.(); } catch { /* noop */ }
      recOff(n.token);
      bumpActive(n.midi, -1);
    }
  };

  const releaseKey = (key) => {
    const entry = voicesRef.current.get(key);
    if (!entry) return;
    if (sustainRef.current) {
      entry.held = false;
      entry.sustained = true;
      return;
    }
    releaseEntryNow(key);
  };

  const startHeld = (key, midis, vel) => {
    if (voicesRef.current.has(key)) releaseEntryNow(key);
    const ins = activeInsRef.current;
    const ctrl = controlsRef.current;
    const notes = [];
    for (const m of midis) {
      const voice = playVoice(ins, previewTrackRef.current, m, vel, null, ctrl);
      const token = recordOnRef.current?.(m, vel);
      notes.push({ midi: m, voice, token });
      bumpActive(m, 1);
    }
    voicesRef.current.set(key, { notes, held: true, sustained: false });
  };

  const setSustain = (on) => {
    const next = Boolean(on);
    if (sustainRef.current === next) return;
    sustainRef.current = next;
    setSustainState(next);
    if (!next) {
      for (const [key, entry] of [...voicesRef.current.entries()]) {
        if (entry.sustained) releaseEntryNow(key);
      }
    }
  };
  setSustainRef.current = setSustain;

  /* --------------------------- Smart Chords ---------------------------- */
  const chordFor = (rootMidi) => {
    if (!chordsOn) return [rootMidi];
    const pcs = scalePitchClasses(chordKey, chordScale);
    const allowed = [];
    for (let m = rootMidi - 12; m <= rootMidi + 36; m++) {
      if (pcs.includes(((m % 12) + 12) % 12)) allowed.push(m);
    }
    let snapped = rootMidi; let best = 1e9;
    for (const m of allowed) { const d = Math.abs(m - rootMidi); if (d < best) { best = d; snapped = m; } }
    const idx = allowed.indexOf(snapped);
    const xy = chordXYRef.current;
    const comp = Math.max(1, Math.min(5, 1 + Math.round(xy.y * 4)));
    const tones = [];
    for (let i = 0; i < comp; i++) {
      const m = allowed[idx + i * 2];
      if (m != null) tones.push(m);
    }
    if (!tones.length) tones.push(snapped);
    const inv = Math.min(tones.length - 1, Math.floor(xy.x * tones.length));
    for (let i = 0; i < inv; i++) tones[i] += 12;
    return [...new Set(tones)].sort((a, b) => a - b);
  };
  chordForRef.current = chordFor;

  /* ----------------------------- Arp ----------------------------------- */
  const clearArpPool = () => {
    const st = arpRef.current;
    clearTimeout(st.timer); st.timer = 0;
    const mids = [...st.pool.keys()];
    st.pool.clear();
    st.inputHeld.clear();
    st.counter = 0;
    for (const m of mids) bumpActive(m, -1);
    setArpNote(-1);
  };

  const stopArp = () => {
    const st = arpRef.current;
    clearTimeout(st.timer); st.timer = 0;
    st.counter = 0;
    setArpNote(-1);
  };

  const stepArp = () => {
    const st = arpRef.current;
    const cfg = arpSettingsRef.current;
    if (!openRef.current || !cfg.on || !st.pool.size) { st.timer = 0; return; }
    let notes = [...st.pool.keys()].sort((a, b) => a - b);
    if (cfg.chordsOn && chordForRef.current) {
      const set = new Set();
      for (const m of notes) for (const c of chordForRef.current(m)) set.add(c);
      notes = [...set].sort((a, b) => a - b);
    }
    if (!notes.length) { st.timer = 0; return; }
    let seq = notes;
    if (cfg.pattern === 'down') seq = [...notes].reverse();
    else if (cfg.pattern === 'updown') seq = notes.length > 1 ? [...notes, ...notes.slice(1, -1).reverse()] : notes;
    else if (cfg.pattern === 'downup') {
      const d = [...notes].reverse();
      seq = d.length > 1 ? [...d, ...d.slice(1, -1).reverse()] : d;
    }
    const idx = st.counter;
    let midi;
    if (cfg.pattern === 'random') midi = notes[Math.floor(Math.random() * notes.length)];
    else midi = seq[idx % seq.length];
    st.counter += 1;
    const rate = ARP_RATES.find((r) => r.id === cfg.rate) || ARP_RATES[1];
    const stepSec = (60 / (cfg.bpm || 92)) * rate.mult;
    const dur = Math.max(0.04, Math.min(2.5, stepSec * cfg.noteLen));
    triggerTransientRef.current?.([midi], 0.86, dur, { arp: true });
    const swing = Math.max(0, Math.min(0.75, cfg.swing / 100));
    const delay = stepSec * 1000 * (idx % 2 === 0 ? 1 + swing * 0.5 : 1 - swing * 0.5);
    st.timer = setTimeout(() => { stepArpRef.current?.(); }, Math.max(35, delay));
  };
  stepArpRef.current = stepArp;

  const startArpIfNeeded = () => {
    const st = arpRef.current;
    if (st.timer) return;
    st.counter = 0;
    stepArpRef.current?.();
  };
  startArpRef.current = startArpIfNeeded;

  const arpAdd = (sourceKey, midi) => {
    const st = arpRef.current;
    if (st.inputHeld.has(sourceKey)) return;
    if (arpLatch && st.inputHeld.size === 0 && st.pool.size > 0) {
      const mids = [...st.pool.keys()];
      st.pool.clear();
      for (const m of mids) bumpActive(m, -1);
    }
    st.inputHeld.set(sourceKey, midi);
    let item = st.pool.get(midi);
    if (!item) {
      item = { input: 0, latched: false };
      st.pool.set(midi, item);
      bumpActive(midi, 1);
    }
    item.input += 1;
    startArpIfNeeded();
  };

  const arpRemove = (sourceKey) => {
    const st = arpRef.current;
    if (!st.inputHeld.has(sourceKey)) return;
    const midi = st.inputHeld.get(sourceKey);
    st.inputHeld.delete(sourceKey);
    const item = st.pool.get(midi);
    if (!item) return;
    item.input = Math.max(0, item.input - 1);
    if (item.input === 0) {
      if (arpLatch) { item.latched = true; }
      else { st.pool.delete(midi); bumpActive(midi, -1); }
    }
    if (!st.pool.size) stopArp();
  };

  /* --------------------------- Press / release ------------------------- */
  const press = (sourceKey, midi, velocity = 0.85) => {
    const ins = activeInsRef.current;
    if (ins.engine === 'drum') {
      triggerTransientRef.current?.([midi], velocity, 0.14, { arp: false });
      return;
    }
    if (arpSettingsRef.current.on) {
      arpAdd(sourceKey, midi);
      return;
    }
    const notes = chordForRef.current ? chordForRef.current(midi) : [midi];
    startHeld(sourceKey, notes, velocity);
  };

  const release = (sourceKey) => {
    const ins = activeInsRef.current;
    if (ins.engine === 'drum') return;
    if (arpSettingsRef.current.on) {
      arpRemove(sourceKey);
      return;
    }
    releaseKey(sourceKey);
  };
  pressRef.current = press;
  releaseRef.current = release;

  const panic = () => {
    for (const key of [...voicesRef.current.keys()]) releaseEntryNow(key);
    if (sustainRef.current) { sustainRef.current = false; setSustainState(false); }
    clearArpPool();
  };
  panicRef.current = panic;

  /* --------------------------- Settings refs --------------------------- */
  arpSettingsRef.current = {
    on: arpOn, pattern: arpPattern, rate: arpRate, noteLen: arpNoteLen,
    swing: arpSwing, latch: arpLatch, bpm, chordsOn,
  };

  /* --------------------------- Keyboard map ---------------------------- */
  const baseMidi = Math.floor((activeIns.baseOctave ?? 48) / 12) * 12 + octave * 12;
  const keyMap = useMemo(() => {
    const map = new Map();
    if (activeIns.engine === 'drum') {
      MELODIC_CODES.slice(0, 16).forEach((code, i) => map.set(code, 36 + i));
    } else {
      MELODIC_CODES.forEach((code, i) => map.set(code, baseMidi + i));
    }
    return map;
  }, [activeIns.id, activeIns.engine, baseMidi]);
  keyMapRef.current = keyMap;

  /* --------------------------- Preview bus ----------------------------- */
  useEffect(() => {
    if (!open) return;
    preparePreview(previewTrackRef.current, { bpm: bpmRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, previewTrack.id, fxSig, bpm]);

  // Switching instruments releases any sounding notes.
  const insKey = activeIns.id;
  useEffect(() => {
    panicRef.current?.();
    setOctave(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insKey]);

  // Arp toggles / latch changes.
  useEffect(() => {
    if (!arpOn) { clearArpPool(); return; }
    if (!arpLatch) {
      const st = arpRef.current;
      for (const [midi, item] of [...st.pool.entries()]) {
        if (item.input === 0) { st.pool.delete(midi); bumpActive(midi, -1); }
      }
      if (!st.pool.size) stopArp();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arpOn, arpLatch]);

  /* ---------------------- Computer Musical Typing ---------------------- */
  useEffect(() => {
    if (!open) return undefined;
    const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || t.closest?.('input,textarea,select,[contenteditable]'));
    const onDown = (e) => {
      if (!openRef.current || blockedRef.current) return;
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { setSustainRef.current?.(true); return; }
      if (e.code === 'KeyZ' || e.code === 'KeyX') {
        if (e.repeat) { e.preventDefault(); e.stopPropagation(); return; }
        const engine = activeInsRef.current.engine;
        if (engine !== 'drum') {
          e.preventDefault();
          e.stopPropagation();
          setOctave((o) => Math.max(-2, Math.min(3, o + (e.code === 'KeyZ' ? -1 : 1))));
        }
        return;
      }
      const midi = keyMapRef.current.get(e.code);
      if (midi == null) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      pressRef.current?.(`kbd:${e.code}`, midi, 0.86);
    };
    const onUp = (e) => {
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { setSustainRef.current?.(false); return; }
      if (e.code === 'KeyZ' || e.code === 'KeyX') return;
      releaseRef.current?.(`kbd:${e.code}`);
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, [open]);

  // Release everything when the panel closes or the window loses focus.
  useEffect(() => {
    if (!open) { panicRef.current?.(); return undefined; }
    const onBlur = () => panicRef.current?.();
    window.addEventListener('blur', onBlur);
    const onPtrUp = () => {
      const cur = pointerRef.current;
      if (cur) { releaseRef.current?.(cur.key); pointerRef.current = null; }
    };
    window.addEventListener('pointerup', onPtrUp);
    window.addEventListener('pointercancel', onPtrUp);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerup', onPtrUp);
      window.removeEventListener('pointercancel', onPtrUp);
      panicRef.current?.();
    };
  }, [open]);

  /* ----------------------------- Web MIDI ------------------------------ */
  useEffect(() => {
    if (!open) return undefined;
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      setMidiStatus('unsupported');
      return undefined;
    }
    let cancelled = false;
    setMidiStatus('requesting');
    const attach = (acc) => {
      if (cancelled) return;
      const list = [];
      try {
        acc.inputs.forEach((input) => {
          list.push({ id: input.id, name: input.name || input.manufacturer || 'MIDI input' });
          input.onmidimessage = (ev) => {
            if (midiInputIdRef.current && input.id !== midiInputIdRef.current) return;
            midiMessageRef.current?.(ev.data);
          };
        });
      } catch { /* noop */ }
      setMidiInputs(list);
      setMidiInputId((prev) => {
        const next = list.some((i) => i.id === prev) ? prev : (list[0]?.id || '');
        midiInputIdRef.current = next;
        return next;
      });
      setMidiStatus('ready');
    };
    navigator.requestMIDIAccess({ sysex: false }).then((acc) => {
      if (cancelled) return;
      midiAccessRef.current = acc;
      try { acc.onstatechange = () => attach(acc); } catch { /* noop */ }
      attach(acc);
    }).catch((err) => {
      if (cancelled) return;
      const n = err?.name || '';
      setMidiStatus(n === 'SecurityError' || n === 'NotAllowedError' ? 'denied' : 'error');
    });
    return () => {
      cancelled = true;
      const acc = midiAccessRef.current;
      if (acc) {
        try { acc.onstatechange = null; acc.inputs.forEach((i) => { i.onmidimessage = null; }); } catch { /* noop */ }
      }
      midiAccessRef.current = null;
      setMidiInputs([]);
    };
  }, [open]);

  const handleMidiMessage = (data) => {
    if (!openRef.current || blockedRef.current) return;
    if (!data || data.length < 2) return;
    const status = data[0] || 0;
    const type = status & 0xf0;
    const ch = status & 0x0f;
    const d1 = data[1] || 0;
    const d2 = data.length > 2 ? (data[2] || 0) : 0;
    const ins = activeInsRef.current;
    if (type === 0xb0 && d1 === 64) { setSustainRef.current?.(d2 >= 64); return; }
    if (type === 0x90 && d2 > 0) {
      let note = d1;
      if (ins.engine === 'drum') {
        if (note < 36 || note > 51) return;
      }
      pressRef.current?.(`midi:${ch}:${note}`, note, Math.max(0.05, d2 / 127));
    } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
      releaseRef.current?.(`midi:${ch}:${d1}`);
    }
  };
  midiMessageRef.current = handleMidiMessage;

  /* --------------------------- On-screen UI ---------------------------- */
  const pianoDown = (e, midi) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const cur = pointerRef.current;
    const key = `ui:${midi}`;
    if (cur && cur.key === key) return;
    if (cur) releaseRef.current?.(cur.key);
    pointerRef.current = { key, pointerId: e.pointerId };
    pressRef.current?.(key, midi, 0.86);
  };
  const pianoEnter = (e, midi) => {
    const cur = pointerRef.current;
    if (!cur) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) return;
    if (cur.key !== `ui:${midi}`) pianoDown(e, midi);
  };
  const pianoLeave = (e, midi) => {
    if (e.pointerType !== 'mouse' || (e.buttons & 1)) return;
    const cur = pointerRef.current;
    if (cur && cur.key === `ui:${midi}`) { releaseRef.current?.(cur.key); pointerRef.current = null; }
  };
  const padHit = (note) => {
    pressRef.current?.(`pad:${note}`, note, 0.92);
  };
  const addTrackForActive = () => {
    onAddInstrumentTrack?.(activeIns.id);
  };
  const pickCard = (ins) => {
    if (isInstTrack) {
      if (track.instrument?.id !== ins.id) onSetInstrument?.(track.id, ins.id);
    } else {
      setPreviewId(ins.id);
    }
  };
  const handleRecordClick = () => {
    if (midiRecording) onStopMidiRecord?.();
    else onStartMidiRecord?.(isInstTrack ? track.id : undefined);
  };
  const nudgeOctave = (d) => setOctave((o) => Math.max(-2, Math.min(3, o + d)));

  const startChordXY = (e) => {
    const el = e.currentTarget;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const update = (ev) => {
      const r = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
      const y = Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / Math.max(1, r.height)));
      setChordXY({ x, y });
    };
    update(e);
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    const onMove = (ev) => update(ev);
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

  const isDrum = activeIns.engine === 'drum';
  const pads = useMemo(() => (isDrum ? drumPadsFor(activeIns) : []), [isDrum, activeIns]);
  const whites = [];
  if (!isDrum) {
    for (let o = 0; o < 2; o++) {
      for (const s of WHITE_OFFSETS) {
        whites.push({ midi: baseMidi + o * 12 + s, isC: s === 0, octaveLabel: midiNoteName(baseMidi + o * 12 + s) });
      }
    }
  }
  const whiteW = 100 / 14;
  const blacks = [];
  if (!isDrum) {
    for (let o = 0; o < 2; o++) {
      for (const b of BLACK_KEYS) {
        blacks.push({
          midi: baseMidi + o * 12 + b.semi,
          left: `${(o * 7 + b.after + 1) * whiteW - whiteW * 0.31}%`,
          width: `${whiteW * 0.62}%`,
        });
      }
    }
  }
  const chordComp = Math.max(1, Math.min(5, 1 + Math.round(chordXY.y * 4)));
  const chordPcs = scalePitchClasses(chordKey, chordScale);
  const arpActive = arpOn;
  const midiLabel = midiStatus === 'unsupported' ? 'Web MIDI not supported'
    : midiStatus === 'denied' ? 'MIDI access blocked'
      : midiStatus === 'error' ? 'MIDI unavailable'
        : midiInputs.length ? `${midiInputs.length} MIDI device${midiInputs.length === 1 ? '' : 's'}`
          : midiStatus === 'ready' ? 'No MIDI devices found' : midiStatus === 'requesting' ? 'Checking MIDI…' : 'MIDI';

  if (!open) return null;

  return (
    <section className="vi-panel" role="region" aria-label="Virtual Instruments">
      <header className="vi-top">
        <div className="vi-top-left">
          <span className="vi-logo" aria-hidden="true"><KeyboardMusic size={15} /></span>
          <strong className="vi-title">Instruments</strong>
          <label className="vi-tracksel" title="Instrument track being played">
            <span className="vi-track-dot" style={{ background: track?.color || '#5b6472' }} aria-hidden="true" />
            <select
              aria-label="Instrument track"
              value={isInstTrack ? track.id : ''}
              onChange={(e) => {
                const v = e.target.value;
                if (v) onPickTrack?.(v);
                else onPickTrack?.(null);
              }}
            >
              <option value="">Preview · {getInstrument(previewId).name}</option>
              {insTracks.map((t) => (
                <option key={t.id} value={t.id}>{t.name} · {getInstrument(t.instrument?.id).name}</option>
              ))}
            </select>
          </label>
          <span className="vi-engine-chip">{activeIns.familyName}</span>
        </div>
        <div className="vi-top-right">
          <button
            type="button"
            className={`vi-rec ${midiRecording ? 'is-rec' : ''}`}
            onClick={handleRecordClick}
            title={midiRecording ? 'Stop MIDI recording and place the clip' : 'Arm MIDI recording on the selected instrument track'}
          >
            {midiRecording ? <Square size={11} fill="currentColor" /> : <Circle size={11} fill="currentColor" />}
            <span>{midiRecording ? 'Stop MIDI' : 'Record MIDI'}</span>
          </button>
          <button type="button" className="vi-iconbtn" onClick={onClose} aria-label="Close instruments panel" title="Close instruments (Esc)">
            <X size={17} />
          </button>
        </div>
      </header>

      <div className="vi-body">
        <aside className="vi-lib" aria-label="Instrument library">
          <div className="vi-lib-search">
            <Search size={14} aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${totalInstruments} instruments, kits, voices…`}
              aria-label="Search instruments"
              spellCheck={false}
            />
          </div>
          <div className="vi-fams" role="tablist" aria-label="Instrument families">
            {families.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={family === f.id}
                className={`vi-fam ${family === f.id ? 'is-on' : ''}`}
                onClick={() => setFamily(f.id)}
              >
                {f.name}<em>{f.count}</em>
              </button>
            ))}
          </div>
          <div className="vi-sf-strip" aria-label="SoundFont banks">
            <span className="vi-sf-label"><Layers size={12} /> SF2</span>
            {(soundfonts || []).map((sf) => (
              <span key={sf.id} className={`vi-sf-chip ${sf.builtin ? 'is-builtin' : ''}`} title={`${sf.name} · ${(sf.presets || []).length} presets`}>
                <button
                  type="button"
                  className="vi-sf-chip-main"
                  onClick={() => { setFamily('soundfonts'); setQuery(''); }}
                >
                  {sf.builtin ? 'Built-in' : sf.name.replace(/\.sf2$/i, '')}<em>{(sf.presets || []).length}</em>
                </button>
                {!sf.builtin && (
                  <button
                    type="button"
                    className="vi-sf-del"
                    onClick={() => onRemoveSoundfont?.(sf.id)}
                    aria-label={`Remove SoundFont ${sf.name}`}
                    title="Remove SoundFont (tracks using it switch back to Grand Piano)"
                  ><Trash2 size={11} /></button>
                )}
              </span>
            ))}
            <button
              type="button"
              className="vi-sf-add"
              onClick={pickSoundfontFile}
              disabled={sfBusy}
              title="Upload a SoundFont 2 bank (.sf2) — every preset becomes playable"
            >
              {sfBusy ? <Loader2 size={12} className="spin" /> : <Upload size={12} />} Upload .sf2
            </button>
            <input
              ref={sfInputRef}
              type="file"
              accept=".sf2,.sf3,audio/x-soundfont,application/octet-stream"
              className="st-file-input"
              onChange={onSoundfontPicked}
              tabIndex={-1}
              aria-hidden="true"
            />
          </div>
          <div className="vi-cards">
            {(family === 'all' || family === 'synths') && !query.trim() && (() => {
              const evo = getInstrument('evolution-one');
              return (
                <div className={`vi-featured ${activeIns.id === evo.id ? 'is-active' : ''}`}>
                  <button type="button" className="vi-featured-main" onClick={() => pickCard(evo)} title="Load the flagship Evolution One polysynth">
                    <span className="vi-featured-icon"><Star size={14} /></span>
                    <span className="vi-featured-text">
                      <strong>Evolution One <em>Flagship</em></strong>
                      <small>5-voice morphing unison · sub · FM bite · dual filter</small>
                    </span>
                    {activeIns.id === evo.id && <span className="vi-card-on">On</span>}
                  </button>
                  <button
                    type="button"
                    className="vi-card-add"
                    onClick={() => onAddInstrumentTrack?.(evo.id)}
                    title="New instrument track with Evolution One"
                    aria-label="Add Evolution One as a new instrument track"
                  ><Plus size={13} /></button>
                </div>
              );
            })()}
            {results.map((ins) => (
              <div
                key={ins.id}
                className={`vi-card ${activeIns.id === ins.id ? 'is-active' : ''}`}
                data-ins-id={ins.id}
              >
                <button
                  type="button"
                  className="vi-card-main"
                  onClick={() => pickCard(ins)}
                  title={isInstTrack ? `Load ${ins.name} on ${track.name}` : `Preview ${ins.name}`}
                >
                  <span className="vi-card-icon" aria-hidden="true">
                    {ins.engine === 'drum' ? <Drum size={15} /> : <KeyboardMusic size={15} />}
                  </span>
                  <span className="vi-card-text">
                    <strong>{ins.name}</strong>
                    <small>{ins.familyName}</small>
                  </span>
                  {activeIns.id === ins.id && <span className="vi-card-on">On</span>}
                </button>
                <button
                  type="button"
                  className="vi-card-add"
                  onClick={(e) => { e.stopPropagation(); onAddInstrumentTrack?.(ins.id); }}
                  title={`New instrument track with ${ins.name}`}
                  aria-label={`Add ${ins.name} as a new instrument track`}
                >
                  <Plus size={13} />
                </button>
              </div>
            ))}
            {results.length === 0 && (
              <p className="vi-lib-empty">No instruments match “{query}”. Try a family name or a sound like “808”, “choir” or “guitar”.</p>
            )}
          </div>
          <div className="vi-lib-foot">
            <button type="button" className="vi-newtrack" onClick={addTrackForActive}>
              <Plus size={14} /> New track · {activeIns.name}
            </button>
          </div>
        </aside>

        <div className="vi-play">
          <div className="vi-play-head">
            <div className="vi-ins-name">
              <strong>{activeIns.name}</strong>
              <span>{activeIns.desc}</span>
            </div>
            <div className="vi-head-btns">
              {!isDrum && (
                <div className="vi-oct" role="group" aria-label="Octave">
                  <span>Octave</span>
                  <button type="button" onClick={() => nudgeOctave(-1)} aria-label="Octave down" title="Octave down (Z)"><Minus size={13} /></button>
                  <em>{midiNoteName(baseMidi)}</em>
                  <button type="button" onClick={() => nudgeOctave(1)} aria-label="Octave up" title="Octave up (X)"><Plus size={13} /></button>
                </div>
              )}
              <button
                type="button"
                className={`vi-toggle ${sustain ? 'is-on' : ''}`}
                onClick={() => setSustain(!sustain)}
                aria-pressed={sustain}
                title="Sustain notes (hold Shift or your MIDI pedal)"
              >
                Sustain
              </button>
            </div>
          </div>

          <div className="vi-controls" aria-label="Instrument controls">
            {CONTROLS.map((c) => (
              <label key={c.key} className="vi-ctrl">
                <span>{c.label}<em>{Math.round(controls[c.key])}</em></span>
                <input
                  type="range"
                  min="0" max="100" step="1"
                  value={Math.round(controls[c.key])}
                  disabled={!isInstTrack}
                  onChange={(e) => { if (isInstTrack) onSetControl?.(track.id, { [c.key]: Number(e.target.value) }); }}
                  style={{ '--pct': `${controls[c.key]}%` }}
                  aria-label={`${c.label} for ${activeIns.name}`}
                />
              </label>
            ))}
            <button
              type="button"
              className="vi-reset"
              disabled={!isInstTrack}
              onClick={() => { if (isInstTrack) onResetControls?.(track.id); }}
              title="Reset Attack, Release, Tone and Glide to this instrument’s defaults"
            >
              <RotateCcw size={13} /> Reset
            </button>
          </div>

          <div className={`vi-surface ${isDrum ? 'is-drums' : 'is-keys'}`}>
            {isDrum ? (
              <div className="vi-pads" role="group" aria-label={`${activeIns.name} drum pads`}>
                {pads.map((pad, i) => (
                  <button
                    key={pad.note}
                    type="button"
                    className={`vi-pad ${activeCounts[pad.note] ? 'is-on' : ''}`}
                    onPointerDown={(e) => {
                      if (e.pointerType === 'mouse' && e.button !== 0) return;
                      e.preventDefault(); padHit(pad.note);
                    }}
                    title={`${pad.label} · MIDI ${pad.note}`}
                  >
                    <em>{KEY_LABELS[i]}</em>
                    <strong>{pad.label}</strong>
                  </button>
                ))}
              </div>
            ) : (
              <div className="vi-piano" role="group" aria-label={`${activeIns.name} piano keyboard`}>
                {whites.map((w) => (
                  <button
                    key={w.midi}
                    type="button"
                    className={`vi-key vi-white ${activeCounts[w.midi] ? 'is-on' : ''}`}
                    onPointerDown={(e) => pianoDown(e, w.midi)}
                    onPointerEnter={(e) => pianoEnter(e, w.midi)}
                    onPointerLeave={(e) => pianoLeave(e, w.midi)}
                    title={midiNoteName(w.midi)}
                    aria-label={midiNoteName(w.midi)}
                  >
                    {w.isC && <span>{w.octaveLabel}</span>}
                  </button>
                ))}
                {blacks.map((b) => (
                  <button
                    key={b.midi}
                    type="button"
                    className={`vi-key vi-black ${activeCounts[b.midi] ? 'is-on' : ''}`}
                    style={{ left: b.left, width: b.width }}
                    onPointerDown={(e) => pianoDown(e, b.midi)}
                    onPointerEnter={(e) => pianoEnter(e, b.midi)}
                    onPointerLeave={(e) => pianoLeave(e, b.midi)}
                    title={midiNoteName(b.midi)}
                    aria-label={midiNoteName(b.midi)}
                  />
                ))}
              </div>
            )}
            <p className="vi-typing-hint">
              <KeyboardMusic size={12} aria-hidden="true" />
              {isDrum
                ? 'Type A W S E D F T G Y H U J K O L P to hit the 16 pads.'
                : `Type ${KEY_LABELS.slice(0, 8).map((k) => k.toUpperCase()).join(' ')} … on your keyboard · Z / X octave · Shift sustain`}
              {' '}· MIDI {midiLabel}
              {midiInputs.length > 0 && (
                <select
                  className="vi-midi-sel"
                  aria-label="MIDI input device"
                  value={midiInputId}
                  onChange={(e) => setMidiInputId(e.target.value)}
                >
                  {midiInputs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              )}
            </p>
          </div>

          <div className="vi-options">
            <div className={`vi-opt ${chordsOn ? 'is-on' : ''}`}>
              <div className="vi-opt-head">
                <span className="vi-opt-title"><Sparkles size={13} /> Smart Chords</span>
                <button
                  type="button"
                  className={`vi-switch ${chordsOn ? 'is-on' : ''}`}
                  role="switch"
                  aria-checked={chordsOn}
                  aria-label="Smart Chords"
                  onClick={() => setChordsOn((v) => !v)}
                  disabled={isDrum}
                  title={isDrum ? 'Smart Chords works on pitched instruments' : 'Turn Smart Chords on/off'}
                ><i /></button>
              </div>
              <div className="vi-chord-row">
                <select aria-label="Smart Chords key" value={chordKey} onChange={(e) => setChordKey(e.target.value)} disabled={isDrum}>
                  {AUTOPITCH_KEYS.map((k) => <option key={k.id} value={k.id}>{k.id}</option>)}
                </select>
                <select aria-label="Smart Chords scale" value={chordScale} onChange={(e) => setChordScale(e.target.value)} disabled={isDrum}>
                  {AUTOPITCH_SCALES.filter((s) => s.id !== 'custom').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <span className="vi-chord-info">{chordComp} note{chordComp === 1 ? '' : 's'} · {chordPcs.length}/12</span>
              </div>
              <div
                className="vi-xy"
                role="slider"
                aria-label="Smart Chords XY pad — drag up for bigger chords, sideways for voicing"
                aria-valuetext={`${chordComp} notes, voicing ${Math.round(chordXY.x * 100)}%`}
                tabIndex={-1}
                onPointerDown={startChordXY}
                title="Drag: up = richer chord, sideways = voicing / inversion"
              >
                <span className="vi-xy-grid" aria-hidden="true" />
                <span className="vi-xy-dot" style={{ left: `${chordXY.x * 100}%`, top: `${(1 - chordXY.y) * 100}%` }} />
                <em>Voicing</em><em>Richer</em>
              </div>
            </div>

            <div className={`vi-opt ${arpOn ? 'is-on' : ''}`}>
              <div className="vi-opt-head">
                <span className="vi-opt-title"><Shuffle size={13} /> Arpeggiator</span>
                <div className="vi-opt-head-right">
                  <button
                    type="button"
                    className={`vi-mini ${arpLatch ? 'is-on' : ''}`}
                    onClick={() => setArpLatch((v) => !v)}
                    aria-pressed={arpLatch}
                    title="Latch arpeggios after releasing the keys"
                  >Latch</button>
                  <button
                    type="button"
                    className={`vi-switch ${arpOn ? 'is-on' : ''}`}
                    role="switch"
                    aria-checked={arpOn}
                    aria-label="Arpeggiator"
                    onClick={() => setArpOn((v) => !v)}
                    disabled={isDrum}
                    title={isDrum ? 'Arpeggiator works on pitched instruments' : 'Turn Arpeggiator on/off'}
                  ><i /></button>
                </div>
              </div>
              <div className="vi-arp-grid">
                <label>
                  <span>Pattern</span>
                  <select value={arpPattern} onChange={(e) => setArpPattern(e.target.value)} disabled={isDrum}>
                    {ARP_PATTERNS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Rate</span>
                  <select value={arpRate} onChange={(e) => setArpRate(e.target.value)} disabled={isDrum}>
                    {ARP_RATES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                  </select>
                </label>
                <label className="vi-arp-slider">
                  <span>Note Length <em>{Math.round(arpNoteLen * 100)}%</em></span>
                  <input type="range" min="10" max="150" step="5" value={Math.round(arpNoteLen * 100)} onChange={(e) => setArpNoteLen(Number(e.target.value) / 100)} style={{ '--pct': `${Math.round(((arpNoteLen - 0.1) / 1.4) * 100)}%` }} disabled={isDrum} />
                </label>
                <label className="vi-arp-slider">
                  <span>Swing <em>{arpSwing}%</em></span>
                  <input type="range" min="0" max="75" step="5" value={arpSwing} onChange={(e) => setArpSwing(Number(e.target.value))} style={{ '--pct': `${Math.round((arpSwing / 75) * 100)}%` }} disabled={isDrum} />
                </label>
              </div>
              {arpActive && !isDrum && (
                <p className="vi-arp-status">
                  <Shuffle size={11} /> Holding notes plays them {arpPattern === 'updown' ? 'up & down' : arpPattern === 'downup' ? 'down & up' : arpPattern} at {ARP_RATES.find((r) => r.id === arpRate)?.label} · {Math.round(bpm)} BPM
                  {arpNote >= 0 ? ` · now ${midiNoteName(arpNote)}` : ''}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

