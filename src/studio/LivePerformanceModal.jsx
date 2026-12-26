import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Drum, Hand, KeyboardMusic, OctagonX, Sliders, Volume2 } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import {
  allInstruments, DEFAULT_INSTRUMENT_ID, drumPadsFor, getInstrument, midiNoteName, normalizeInstrumentControls,
} from './instrumentsCatalog.js';
import { preparePreview, previewNote } from './preview.js';
import { useI18n } from './I18nContext.jsx';

const KEY_CODES = [
  ['KeyA', 'A', 0], ['KeyW', 'W', 1], ['KeyS', 'S', 2], ['KeyE', 'E', 3], ['KeyD', 'D', 4], ['KeyF', 'F', 5],
  ['KeyT', 'T', 6], ['KeyG', 'G', 7], ['KeyY', 'Y', 8], ['KeyH', 'H', 9], ['KeyU', 'U', 10], ['KeyJ', 'J', 11],
  ['KeyK', 'K', 12], ['KeyO', 'O', 13], ['KeyL', 'L', 14], ['KeyP', 'P', 15], ['Semicolon', ';', 16], ['Quote', "'", 17],
];
const CODE_TO_SEMI = new Map(KEY_CODES.map(([code, , semi]) => [code, semi]));
const WHITE_SEMIS = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19, 21, 23];
const BLACK_SEMIS = [1, 3, 6, 8, 10, 13, 15, 18, 20, 22];
const WHITE_LABELS = { 0: 'A', 2: 'S', 4: 'D', 5: 'F', 7: 'G', 9: 'H', 11: 'J', 12: 'K', 14: 'L', 16: ';', 17: "'" };
const BLACK_LABELS = { 1: 'W', 3: 'E', 6: 'T', 8: 'Y', 10: 'U', 13: 'O', 15: 'P' };
const PAD_CODES = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'Digit1', 'Digit2', 'Digit3', 'Digit4'];

function isTypingTarget(t) {
  const tag = t?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
}

/**
 * Live Performance mode — play the selected instrument track (or any instrument)
 * in real time from the screen: 2-octave piano keys, 16 velocity-sensitive drum
 * pads, computer-keyboard playing, octave shift and sustain.
 */
export default function LivePerformanceModal({
  open, onClose, doc, tracks = [], selectedTrackId = null, onPickTrack,
}) {
  const { tr } = useI18n();
  const instTracks = useMemo(() => tracks.filter((t) => t.type === 'instrument'), [tracks]);
  const [trackId, setTrackId] = useState('');
  const [previewInsId, setPreviewInsId] = useState(DEFAULT_INSTRUMENT_ID);
  const [octave, setOctave] = useState(0);
  const [velocity, setVelocity] = useState(0.85);
  const [sustain, setSustain] = useState(false);
  const [surface, setSurface] = useState('keys');
  const [held, setHeld] = useState(() => new Set());
  const [sustainCount, setSustainCount] = useState(0);
  const [error, setError] = useState('');

  const voicesRef = useRef(new Map()); // midi -> [{ voice, token, key }]
  const sustainedRef = useRef(new Map());
  const heldCountRef = useRef(new Map());
  const keyRef = useRef(new Map()); // code/pointer -> midi
  const pressedRef = useRef(new Set());
  const sustainRef = useRef(false);
  const octaveRef = useRef(0);
  const velRef = useRef(0.85);
  const trackRef = useRef(null);
  const insRef = useRef(null);
  const openRef = useRef(open);
  openRef.current = open;
  sustainRef.current = sustain;
  octaveRef.current = octave;
  velRef.current = velocity;

  const activeTrack = useMemo(() => {
    if (trackId) return tracks.find((t) => t.id === trackId && t.type === 'instrument') || null;
    if (selectedTrackId) return tracks.find((t) => t.id === selectedTrackId && t.type === 'instrument') || null;
    return instTracks[0] || null;
  }, [trackId, selectedTrackId, tracks, instTracks]);
  const PREVIEW_TRACK = useMemo(() => ({ id: '__live__', type: 'instrument', volume: 0.85, effects: [] }), []);
  const playTrack = activeTrack || PREVIEW_TRACK;
  const instrument = getInstrument(activeTrack ? activeTrack.instrument?.id : previewInsId);
  const isDrum = instrument.engine === 'drum';
  const pads = useMemo(() => drumPadsFor(instrument), [instrument]);
  const controls = useMemo(() => normalizeInstrumentControls(activeTrack?.instrument?.controls, instrument.controls), [activeTrack?.instrument?.controls, instrument]);
  trackRef.current = playTrack;
  insRef.current = instrument;

  // Default surface follows the instrument type when switching instruments.
  useEffect(() => { setSurface(isDrum ? 'pads' : 'keys'); }, [instrument.id, isDrum]);

  // Prepare the preview bus (track volume → effects → speakers) for the active track.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    preparePreview(playTrack, { bpm: doc?.bpm || 92 }).catch(() => {});
    return () => { cancelled = true; void cancelled; };
  }, [open, playTrack, doc?.bpm, instrument.id]);

  const refreshHeld = useCallback(() => { setHeld(new Set(heldCountRef.current.keys())); }, []);

  const releaseMidi = useCallback((midi) => {
    const list = voicesRef.current.get(midi);
    if (!list) return;
    voicesRef.current.delete(midi);
    if (sustainRef.current) {
      sustainedRef.current.set(midi, (sustainedRef.current.get(midi) || []).concat(list));
    } else {
      for (const v of list) { try { v.voice?.release?.(); } catch { /* noop */ } }
    }
    setSustainCount(sustainedRef.current.size);
    refreshHeld();
  }, [refreshHeld]);

  const releaseAll = useCallback(() => {
    for (const list of voicesRef.current.values()) for (const v of list) { try { v.voice?.release?.(); } catch { /* noop */ } }
    for (const list of sustainedRef.current.values()) for (const v of list) { try { v.voice?.stop?.(); } catch { /* noop */ } }
    voicesRef.current.clear(); sustainedRef.current.clear(); heldCountRef.current.clear();
    keyRef.current.clear(); pressedRef.current.clear();
    setSustainCount(0);
    refreshHeld();
  }, [refreshHeld]);

  const noteOn = useCallback((midi, vel = null) => {
    const m = Math.max(0, Math.min(127, Math.round(midi)));
    const ins = insRef.current;
    const track = trackRef.current;
    if (!ins || !track) return;
    try {
      const voice = previewNote(track, ins, m, Math.max(0.05, Math.min(1, vel ?? velRef.current)), { controls });
      const list = voicesRef.current.get(m) || [];
      list.push({ voice });
      voicesRef.current.set(m, list);
      heldCountRef.current.set(m, (heldCountRef.current.get(m) || 0) + 1);
      setError('');
      refreshHeld();
    } catch (err) {
      setError(err?.message || 'Could not start that voice.');
    }
  }, [controls, refreshHeld]);

  const noteOff = useCallback((midi) => {
    const cur = heldCountRef.current.get(midi) || 0;
    if (cur <= 1) heldCountRef.current.delete(midi); else heldCountRef.current.set(midi, cur - 1);
    releaseMidi(midi);
  }, [releaseMidi]);

  const triggerOnce = useCallback((midi, vel = null) => {
    noteOn(midi, vel);
    window.setTimeout(() => {
      // One-shot pads auto-release after a short window.
      const list = voicesRef.current.get(midi);
      if (list) { for (const v of list) { try { v.voice?.release?.(); } catch { /* noop */ } } }
      heldCountRef.current.delete(midi);
      voicesRef.current.delete(midi);
      refreshHeld();
    }, 220);
  }, [noteOn, refreshHeld]);

  /* Sustain pedal handling */
  const changeSustain = (on) => {
    sustainRef.current = on;
    setSustain(on);
    if (!on) {
      for (const [midi, list] of sustainedRef.current) {
        for (const v of list) { try { v.voice?.release?.(); } catch { /* noop */ } }
        if (!heldCountRef.current.has(midi)) heldCountRef.current.delete(midi);
      }
      sustainedRef.current.clear();
      setSustainCount(0);
      refreshHeld();
    }
  };

  /* Computer keyboard mapping */
  useEffect(() => {
    if (!open) return undefined;
    const isText = (e) => isTypingTarget(e.target);
    const onDown = (e) => {
      if (isText(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space' && surface === 'pads') {
        e.preventDefault();
        triggerOnce(pads[0]?.note ?? 36);
        return;
      }
      if (e.code === 'KeyZ' && surface === 'keys') { setOctave((o) => Math.max(-3, o - 1)); return; }
      if (e.code === 'KeyX' && surface === 'keys') { setOctave((o) => Math.min(3, o + 1)); return; }
      if (pressedRef.current.has(e.code)) return;
      const semis = CODE_TO_SEMI.get(e.code);
      if (semis == null) return;
      e.preventDefault();
      pressedRef.current.add(e.code);
      if (surface === 'pads') {
        const padIndex = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code);
        if (padIndex >= 0 && pads[padIndex]) { triggerOnce(pads[padIndex].note); pressedRef.current.delete(e.code); }
        return;
      }
      const midi = 60 + octaveRef.current * 12 + semis;
      keyRef.current.set(e.code, midi);
      noteOn(midi);
    };
    const onUp = (e) => {
      if (!pressedRef.current.has(e.code)) return;
      pressedRef.current.delete(e.code);
      const midi = keyRef.current.get(e.code);
      keyRef.current.delete(e.code);
      if (midi != null && surface === 'keys') noteOff(midi);
    };
    const onBlur = () => { releaseAll(); };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onDown); window.removeEventListener('keyup', onUp); window.removeEventListener('blur', onBlur); };
  }, [open, surface, pads, noteOn, noteOff, releaseAll, triggerOnce]);

  useEffect(() => {
    if (!open) { releaseAll(); setError(''); setTrackId(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => releaseAll(), [releaseAll]);

  if (!open || !doc) return null;

  const baseMidi = 60 + octave * 12;
  const insChoices = allInstruments();
  const whiteW = 100 / WHITE_SEMIS.length;

  const pointerDownKey = (e, midi) => {
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
    if (pressedRef.current.has(`p:${e.pointerId}`)) return;
    pressedRef.current.add(`p:${e.pointerId}`);
    keyRef.current.set(`p:${e.pointerId}`, midi);
    noteOn(midi);
  };
  const pointerUpKey = (e) => {
    const k = `p:${e.pointerId}`;
    if (!pressedRef.current.has(k)) return;
    pressedRef.current.delete(k);
    const midi = keyRef.current.get(k);
    keyRef.current.delete(k);
    if (midi != null) noteOff(midi);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('liveMode')}
      subtitle="Play your instrument track live from pads and keys. Notes run through the track's instrument, volume and effects chain."
      size="xl"
      className="live-modal"
      footer={<div className="st-modal-foot"><span className="st-hint">Computer keys: A W S E D F T G Y H U J K O L P ; ' · Z / X octave · Esc closes.</span><button type="button" className="btn btn-dark" onClick={onClose}>{tr('close')}</button></div>}
    >
      <div className="live-wrap">
        <div className="live-top">
          <label className="live-field">Track
            <select value={activeTrack ? activeTrack.id : ''} onChange={(e) => setTrackId(e.target.value)}>
              <option value="">Preview bus · {getInstrument(previewInsId).name}</option>
              {instTracks.map((t) => <option key={t.id} value={t.id}>{t.name} · {getInstrument(t.instrument?.id).name}</option>)}
            </select>
          </label>
          {!activeTrack && (
            <label className="live-field">Instrument
              <select value={previewInsId} onChange={(e) => setPreviewInsId(e.target.value)}>
                {insChoices.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </label>
          )}
          <div className="live-oct">
            <span className="live-label">Octave</span>
            <button type="button" className="st-step-btn" onClick={() => setOctave((o) => Math.max(-3, o - 1))} aria-label="Octave down">−</button>
            <span className="live-oct-val">{octave >= 0 ? `+${octave}` : octave}</span>
            <button type="button" className="st-step-btn" onClick={() => setOctave((o) => Math.min(3, o + 1))} aria-label="Octave up">+</button>
          </div>
          <label className="live-field live-vel"><Volume2 size={14} /> Velocity {Math.round(velocity * 100)}
            <input type="range" min="0.15" max="1" step="0.05" value={velocity} onChange={(e) => setVelocity(Number(e.target.value))} />
          </label>
          <label className="live-sustain">
            <input type="checkbox" checked={sustain} onChange={(e) => changeSustain(e.target.checked)} /> Sustain (hold)
          </label>
          <button type="button" className="btn btn-outline-dark btn-sm live-panic" onClick={releaseAll} title="Stop all sounding notes"><OctagonX size={14} /> Panic</button>
        </div>

        <div className="live-surface-head">
          <div className="an-seg" role="tablist" aria-label="Performance surface">
            <button type="button" role="tab" aria-selected={surface === 'keys'} className={surface === 'keys' ? 'is-on' : ''} onClick={() => setSurface('keys')}><KeyboardMusic size={14} /> Keys</button>
            <button type="button" role="tab" aria-selected={surface === 'pads'} className={surface === 'pads' ? 'is-on' : ''} onClick={() => setSurface('pads')} disabled={!pads.length} title={pads.length ? 'Drum pads' : 'Drum pads are available on drum kits'}><Drum size={14} /> Pads</button>
          </div>
          <span className="live-now"><Sliders size={13} /> {instrument.name} · {instrument.familyName}{sustain ? ` · ${sustainCount} sustained` : ''}</span>
          {error && <span className="live-err" role="alert">{error}</span>}
        </div>

        {surface === 'pads' && pads.length > 0 ? (
          <div className="live-pads" role="group" aria-label="Drum pads">
            {pads.map((pad, i) => {
              const on = held.has(pad.note);
              return (
                <button
                  key={pad.note}
                  type="button"
                  className={`live-pad ${on ? 'is-on' : ''}`}
                  data-pad-note={pad.note}
                  onPointerDown={(e) => { e.preventDefault(); heldCountRef.current.set(pad.note, 1); triggerOnce(pad.note); }}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label={`${pad.label}`}
                >
                  <span className="live-pad-code">{PAD_CODES[i]?.replace('Key', '').replace('Digit', '')}</span>
                  <strong>{pad.label}</strong>
                  <small>{midiNoteName(pad.note)}</small>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="live-keys" role="group" aria-label="Piano keys">
            {WHITE_SEMIS.map((semi) => {
              const midi = baseMidi + semi;
              const on = held.has(midi);
              const label = WHITE_LABELS[semi];
              return (
                <button
                  key={semi}
                  type="button"
                  className={`live-key white ${on ? 'is-on' : ''}`}
                  style={{ width: `${whiteW}%`, left: `${WHITE_SEMIS.indexOf(semi) * whiteW}%` }}
                  data-key-midi={midi}
                  onPointerDown={(e) => pointerDownKey(e, midi)}
                  onPointerUp={pointerUpKey}
                  onPointerCancel={pointerUpKey}
                  onPointerLeave={(e) => { if (e.buttons === 0) pointerUpKey(e); }}
                  aria-label={midiNoteName(midi)}
                >
                  {label && <kbd>{label}</kbd>}
                  <span>{midiNoteName(midi)}</span>
                </button>
              );
            })}
            {BLACK_SEMIS.map((semi) => {
              const midi = baseMidi + semi;
              const on = held.has(midi);
              const whiteBefore = WHITE_SEMIS.filter((w) => w < semi).length;
              const left = (whiteBefore - 0.32) * whiteW;
              const label = BLACK_LABELS[semi] || BLACK_LABELS[semi - 12];
              return (
                <button
                  key={semi}
                  type="button"
                  className={`live-key black ${on ? 'is-on' : ''}`}
                  style={{ left: `${left}%`, width: `${whiteW * 0.64}%` }}
                  data-key-midi={midi}
                  onPointerDown={(e) => pointerDownKey(e, midi)}
                  onPointerUp={pointerUpKey}
                  onPointerCancel={pointerUpKey}
                  onPointerLeave={(e) => { if (e.buttons === 0) pointerUpKey(e); }}
                  aria-label={midiNoteName(midi)}
                >
                  {label && <kbd>{label}</kbd>}
                </button>
              );
            })}
          </div>
        )}
        <p className="live-tip"><Hand size={13} /> {surface === 'pads' ? 'Tap pads or use Q W E R / A S D F / Z X C V / 1 2 3 4. Hold Sustain to let hits ring.' : 'Hold keys or play A W S E D F T G Y H U J K O L P ; \' on your keyboard. Use Z / X to change octave.'}</p>
      </div>
    </Modal>
  );
}
