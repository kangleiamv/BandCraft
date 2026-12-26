/**
 * BandCraft Studio — Flayr Tune pitch-correction editor.
 *
 * Holds the exact 1200×640 Flayr Tune stage (ported from FlayrLabs/flayr-tune,
 * AGPL-3.0) inside a BandCraft modal that adds the per-track host controls:
 * audio-track picker, On/Off bypass, play/pause and close. Every change is saved
 * on the track (`track.flayrTune`) and drives the real `bl-flayr-tune` worklet in
 * playback and mixdown. In Graph mode the editor also edits the captured pitch
 * trace and persists sparse graph edits + a compact captured input trace.
 */
import React, {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import {
  Activity, AudioWaveform, ExternalLink, Pause, Play, Power, X,
} from 'lucide-react';
import {
  FLAYR_INPUT_TYPES, FLAYR_KEYS, FLAYR_PARAMS, FLAYR_PRESETS, FLAYR_SCALE_NAMES,
  applyFlayrPreset, flayrEstimateKey, flayrKnobNorm, flayrKnobValueFromNorm,
  flayrQuantizeValue, flayrScalePitchClasses, formatFlayrValue,
  normalizeFlayrTune,
} from './flayrTuneCatalog.js';
import { flayrStudioLatencySamples } from './flayrTune.js';
import {
  FLAYR_UI, brighter, fitCanvas, juceRound, localPoint, noteName, rgba, roundRect, setUiFont,
} from './flayrCanvas.js';
import FlayrGraphEditor from './FlayrGraphEditor.jsx';

const lineBright = brighter(FLAYR_UI.line, 0.35);
const lineHover = brighter(FLAYR_UI.line, 0.2);
const accentBright = brighter(FLAYR_UI.accent, 0.3);

const KNOB_TIPS = {
  retune: 'How fast notes are pulled to pitch. 0 = hard tune effect',
  humanize: 'Slower correction on sustained notes so long notes keep their natural drift',
  expression: 'Only correct notes that are already close to the target; leaves scoops and bends alone',
  formantShift: "Moves the voice's formants: up = brighter, smaller voice; down = deeper, bigger voice",
};

const TIPS = {
  live: 'Live mode: near-zero latency (about 1.5 to 10 ms, depending on the voice) for tracking and performing. Studio has the best quality on big shifts',
  graph: 'Graph mode: capture the vocal along the song, then draw exact pitch, lines or notes',
  learn: 'Play or sing the part, then click again: sets Key and Scale from what it heard',
  formant: "Preserve formants so shifted notes keep the singer's natural tone",
  midi: 'Use notes from the side-chain MIDI input as targets',
};

const smooth = (p) => Math.max(0, Math.min(1, p));
const pct = (hex, a) => rgba(hex, a);

function pushDisplay(rt, p) {
  if (!p) return;
  rt.lastVoiced = !!p.voiced;
  if (p.voiced && Number.isFinite(p.inNote) && Number.isFinite(p.targetNote)) {
    rt.lastIn = p.inNote;
    rt.lastTarget = p.targetNote;
  }
  rt.hist[rt.head] = p;
  rt.head = (rt.head + 1) % 900;
  if (!p.voiced || !Number.isFinite(p.outNote)) return;
  if (!rt.hasCentre) {
    rt.centre = rt.targetCentre = Math.round(p.outNote);
    rt.hasCentre = true;
  } else if (Math.abs(p.outNote - rt.targetCentre) > 5) {
    rt.targetCentre = Math.round(p.outNote);
  }
}

/* ------------------------------------------------------------------ */
/* Knob — exact JUCE rotary drawing                                    */
/* ------------------------------------------------------------------ */

function FlayrKnob({ paramKey, value, onChange, disabled = false }) {
  const spec = FLAYR_PARAMS[paramKey];
  const [dialSize, setDialSize] = useState(0);
  const dialRef = useRef(null);
  const dragRef = useRef(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const tip = KNOB_TIPS[paramKey];

  /* Wheel/key repeat events can arrive faster than React re-renders; advance from
     a ref so every step is kept (JUCE reads the parameter value synchronously). */
  const applyValue = (next0) => {
    const next = flayrQuantizeValue(paramKey, next0);
    if (next === valueRef.current) return;
    valueRef.current = next;
    onChange(next);
  };

  useEffect(() => {
    const el = dialRef.current;
    if (!el) return undefined;
    const measure = () => {
      const s = Math.floor(Math.min(el.clientWidth, el.clientHeight));
      if (s > 0) setDialSize((prev) => (prev === s ? prev : s));
    };
    measure();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    return () => { if (ro) ro.disconnect(); };
  }, []);

  /* Wheel adjusts by one step (Shift ×10); native listener so it can block scroll. */
  useEffect(() => {
    const el = dialRef.current;
    if (!el || disabled) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const step = paramKey === 'transpose' ? 1 : (spec.step || 1);
      const dir = e.deltaY < 0 ? 1 : -1;
      const mult = e.shiftKey ? 10 : 1;
      applyValue(Number(valueRef.current) + dir * step * mult);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramKey, spec.step, disabled, onChange]);

  if (!spec) return null;
  const display = formatFlayrValue(paramKey, value);

  const onPointerDown = (e) => {
    if (disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = dialRef.current;
    try { el?.focus({ preventScroll: true }); } catch { /* noop */ }
    try { el?.setPointerCapture(e.pointerId); } catch { /* noop */ }
    dragRef.current = {
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      startNorm: flayrKnobNorm(paramKey, valueRef.current),
    };
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId || disabled) return;
    e.preventDefault();
    const delta = (d.startY - e.clientY) + (e.clientX - d.startX);
    const next = flayrKnobValueFromNorm(paramKey, smooth(d.startNorm + delta / 200));
    applyValue(next);
  };
  const onPointerUp = (e) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try { dialRef.current?.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };
  const onKeyDown = (e) => {
    if (disabled) return;
    const step = (paramKey === 'transpose' ? 1 : (spec.step || 1)) * (e.shiftKey ? 10 : 1);
    const base = Number(valueRef.current);
    let next = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = base + step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = base - step;
    else if (e.key === 'PageUp') next = base + step * 10;
    else if (e.key === 'PageDown') next = base - step * 10;
    else if (e.key === 'Home') next = spec.min;
    else if (e.key === 'End') next = spec.max;
    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      applyValue(next);
    }
  };

  /* Geometry matching ui::LookAndFeel::drawRotarySlider. */
  const side = dialSize;
  const c = side / 2;
  const r = Math.max(1, side / 2 - 4);
  const thick = Math.max(3, r * 0.09);
  const arcR = Math.max(0.5, r - thick);
  const kr = Math.max(0.5, r - thick * 2.6);
  const startA = 1.2 * Math.PI;
  const endA = 2.8 * Math.PI;
  const pos = flayrKnobNorm(paramKey, value);
  const ang = startA + pos * (endA - startA);
  const from = spec.bipolar ? (startA + endA) * 0.5 : startA;
  const arcPoint = (a) => ({ x: c + arcR * Math.sin(a), y: c - arcR * Math.cos(a) });
  const arcPath = (a0, a1) => {
    if (Math.abs(a1 - a0) < 1e-4) return '';
    const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
    const p0 = arcPoint(lo), p1 = arcPoint(hi);
    return `M ${p0.x} ${p0.y} A ${arcR} ${arcR} 0 ${(hi - lo) > Math.PI ? 1 : 0} 1 ${p1.x} ${p1.y}`;
  };

  return (
    <div className={`ft-knob ${disabled ? 'is-disabled' : ''}`} title={tip || undefined}>
      <span className="ft-knob-label">{spec.label}</span>
      <div
        ref={dialRef}
        className="ft-knob-dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={spec.label}
        aria-valuemin={spec.min}
        aria-valuemax={spec.max}
        aria-valuenow={value}
        aria-valuetext={display}
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={(e) => {
          if (disabled) return;
          e.preventDefault();
          applyValue(spec.def);
        }}
      >
        {side > 0 && (
          <svg width={side} height={side} viewBox={`0 0 ${side} ${side}`} aria-hidden="true" focusable="false">
            <defs>
              <linearGradient id={`ftkg-${uid}`} gradientUnits="userSpaceOnUse" x1={c - r} y1={c} x2={c + r} y2={c}>
                <stop offset="0%" stopColor={FLAYR_UI.accent} />
                <stop offset="100%" stopColor={FLAYR_UI.accent2} />
              </linearGradient>
              <linearGradient id={`ftkb-${uid}`} gradientUnits="userSpaceOnUse" x1={c} y1={c - kr} x2={c} y2={c + kr}>
                <stop offset="0%" stopColor="#3a4252" />
                <stop offset="100%" stopColor="#171a21" />
              </linearGradient>
            </defs>
            <path d={arcPath(startA, endA)} fill="none" stroke={FLAYR_UI.line} strokeWidth={thick} strokeLinecap="round" />
            <path d={arcPath(from, ang)} fill="none" stroke={`url(#ftkg-${uid})`} strokeWidth={thick} strokeLinecap="round" />
            <circle cx={c} cy={c} r={kr} fill={`url(#ftkb-${uid})`} stroke="rgba(0,0,0,0.5)" strokeWidth={1} />
            <rect
              x={-1.5} y={-kr + 3} width={3} height={Math.max(0.5, kr * 0.42)} rx={1.5}
              fill={FLAYR_UI.text}
              transform={`translate(${c} ${c}) rotate(${ang * 180 / Math.PI})`}
            />
          </svg>
        )}
      </div>
      <span className="ft-knob-value" aria-hidden="true">{display}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pitch history graph                                                 */
/* ------------------------------------------------------------------ */

function FlayrPitchGraph({ rtRef, scaleFallbackRef }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    let alive = true;
    const paint = () => {
      if (!alive) return;
      const fit = fitCanvas(canvasRef.current);
      if (!fit) return;
      const { ctx, w: W, h: H } = fit;
      const rt = rtRef.current;
      rt.centre += 0.2 * (rt.targetCentre - rt.centre);
      if (Math.abs(rt.targetCentre - rt.centre) < 0.01 || !Number.isFinite(rt.centre)) rt.centre = rt.targetCentre;

      roundRect(ctx, 0, 0, W, H, 8);
      ctx.fillStyle = FLAYR_UI.panel;
      ctx.fill();

      const span = 8;
      const lo = rt.centre - span, hi = rt.centre + span;
      const plotX = 44, plotW = W - 52;
      const yOf = (note) => H - 8 - ((note - lo) / (hi - lo)) * (H - 16);
      const mask = Number.isFinite(rt.activeMask) ? rt.activeMask : (scaleFallbackRef.current || 0);

      setUiFont(ctx, 11, false);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      for (let n = Math.trunc(lo); n <= Math.trunc(hi); n++) {
        const pc = ((n % 12) + 12) % 12;
        const on = ((mask >> pc) & 1) !== 0;
        const y = yOf(n);
        ctx.strokeStyle = on ? lineBright : rgba(FLAYR_UI.line, 0.45);
        ctx.lineWidth = 1;
        ctx.beginPath();
        const ly = Math.trunc(y) + 0.5;
        ctx.moveTo(plotX, ly); ctx.lineTo(plotX + plotW, ly);
        ctx.stroke();
        ctx.fillStyle = on ? rgba(FLAYR_UI.text, 0.85) : rgba(FLAYR_UI.dim, 0.5);
        ctx.fillText(noteName(n), plotX - 4, y);
      }

      const n = 900;
      const drawTrace = (output, colour, width) => {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let drawing = false;
        for (let i = 0; i < n; i++) {
          const p = rt.hist[(rt.head + i) % n];
          const v = output ? p.outNote : p.inNote;
          if (!p.voiced || !Number.isFinite(v) || v < lo - 2 || v > hi + 2) {
            drawing = false;
            continue;
          }
          const x = plotX + plotW * (i / (n - 1));
          const y = Math.max(0, Math.min(H, yOf(v)));
          if (drawing) ctx.lineTo(x, y);
          else { ctx.moveTo(x, y); drawing = true; }
        }
        ctx.stroke();
      };
      drawTrace(false, rgba(FLAYR_UI.dim, 0.7), 1.4);
      drawTrace(true, FLAYR_UI.accent, 2.4);

      setUiFont(ctx, 11, true);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = FLAYR_UI.dim;
      ctx.fillText('INPUT', plotX + plotW - 90, 6 + 7);
      ctx.fillStyle = FLAYR_UI.accent;
      ctx.fillText('CORRECTED', plotX + plotW - 6, 6 + 7);
    };
    paint();
    const id = window.setInterval(paint, 25);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && canvasRef.current) {
      ro = new ResizeObserver(paint);
      ro.observe(canvasRef.current);
    }
    return () => {
      alive = false;
      window.clearInterval(id);
      if (ro) ro.disconnect();
    };
  }, [rtRef, scaleFallbackRef]);
  return <div className="ft-pitchgraph"><canvas ref={canvasRef} role="img" aria-label="Pitch history: input and corrected notes" /></div>;
}

/* ------------------------------------------------------------------ */
/* Note strip (scale / remove notes)                                   */
/* ------------------------------------------------------------------ */

const WHITE_INDEX = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const isBlackPc = (pc) => pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;

function noteKeyRect(pc, W, H) {
  const ww = W / 7;
  if (!isBlackPc(pc)) return { x: ww * WHITE_INDEX[pc], y: 0, w: ww, h: H };
  const bw = ww * 0.6;
  return { x: ww * (WHITE_INDEX[pc] + 1) - bw * 0.5, y: 0, w: bw, h: H * 0.6 };
}

function FlayrNoteStrip({ rtRef, cfgRef, scaleFallbackRef, onTogglePc }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    let alive = true;
    const paint = () => {
      if (!alive) return;
      const fit = fitCanvas(canvasRef.current);
      if (!fit) return;
      const { ctx, w: W, h: H } = fit;
      const rt = rtRef.current;
      const cfg = cfgRef.current || {};
      ctx.clearRect(0, 0, W, H);
      const scaleMask = flayrScalePitchClasses(cfg.key, cfg.scale);
      const activeMask = Number.isFinite(rt.activeMask) ? rt.activeMask : (scaleFallbackRef.current || 0);
      const target = rt.lastVoiced && rt.lastTarget >= 0 ? ((Math.trunc(rt.lastTarget) % 12) + 12) % 12 : -1;
      const drawKey = (pc) => {
        const rect = noteKeyRect(pc, W, H);
        const x = rect.x + 1.5, y = rect.y + 1.5, w = rect.w - 3, h = rect.h - 3;
        const inScale = ((scaleMask >> pc) & 1) !== 0;
        const isRemoved = !!cfg.removed?.[pc];
        const active = ((activeMask >> pc) & 1) !== 0;
        const isTarget = pc === target;
        let fill = isBlackPc(pc) ? '#20242d' : '#2b313c';
        if (active) fill = rgba(FLAYR_UI.accent, isBlackPc(pc) ? 0.45 : 0.30);
        if (isTarget && active) fill = FLAYR_UI.accent;
        roundRect(ctx, x, y, w, h, 4);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = FLAYR_UI.bg;
        ctx.lineWidth = 1;
        ctx.stroke();

        const labelH = 18;
        const innerH = h - labelH;
        setUiFont(ctx, 11, true);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isTarget && active ? FLAYR_UI.bg : (inScale ? FLAYR_UI.text : rgba(FLAYR_UI.dim, 0.5));
        ctx.fillText(FLAYR_KEYS[pc], x + w / 2, y + h - labelH / 2);

        if (isRemoved && inScale) {
          const cx = x + w / 2;
          const cy = y + (innerH - 4) / 2;
          const s = Math.min(w, innerH) * 0.18;
          ctx.strokeStyle = FLAYR_UI.removed;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(cx - s, cy - s); ctx.lineTo(cx + s, cy + s);
          ctx.moveTo(cx - s, cy + s); ctx.lineTo(cx + s, cy - s);
          ctx.stroke();
        }
      };
      for (let pc = 0; pc < 12; pc++) if (!isBlackPc(pc)) drawKey(pc);
      for (let pc = 0; pc < 12; pc++) if (isBlackPc(pc)) drawKey(pc);
    };
    paint();
    const id = window.setInterval(paint, 25);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && canvasRef.current) {
      ro = new ResizeObserver(paint);
      ro.observe(canvasRef.current);
    }
    return () => {
      alive = false;
      window.clearInterval(id);
      if (ro) ro.disconnect();
    };
  }, [rtRef, cfgRef, scaleFallbackRef]);

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    const lp = localPoint(e, canvas);
    let hit = -1;
    for (let pc = 0; pc < 12; pc++) {
      if (!isBlackPc(pc)) continue;
      const r = noteKeyRect(pc, W, H);
      if (lp.x >= r.x && lp.x < r.x + r.w && lp.y >= r.y && lp.y < r.y + r.h) { hit = pc; break; }
    }
    if (hit < 0) {
      for (let pc = 0; pc < 12; pc++) {
        if (isBlackPc(pc)) continue;
        const r = noteKeyRect(pc, W, H);
        if (lp.x >= r.x && lp.x < r.x + r.w && lp.y >= r.y && lp.y < r.y + r.h) { hit = pc; break; }
      }
    }
    if (hit < 0) return;
    e.preventDefault();
    onTogglePc?.(hit);
  };

  return (
    <div className="ft-notestrip">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        role="group"
        aria-label="Notes in scale — click a key to remove or restore that note"
        title="Click a key to remove or restore it from the scale"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Readouts (latency, target note, cents)                              */
/* ------------------------------------------------------------------ */

function FlayrReadout({ rtRef, cfgRef, getSampleRate }) {
  const latRef = useRef(null);
  const noteRef = useRef(null);
  const centsRef = useRef(null);
  useEffect(() => {
    const tick = () => {
      const rt = rtRef.current;
      const cfg = cfgRef.current || {};
      const latEl = latRef.current, noteEl = noteRef.current, centsEl = centsRef.current;
      if (!latEl || !noteEl || !centsEl) return;
      const sr = Number.isFinite(rt.sampleRate) && rt.sampleRate > 0
        ? rt.sampleRate : (getSampleRate?.() || 48000);
      if (cfg.live) {
        const ms = Number.isFinite(rt.liveDelayMs) ? rt.liveDelayMs : 0;
        latEl.textContent = `LIVE  ${ms.toFixed(1)} ms`;
        latEl.style.color = FLAYR_UI.accent;
      } else {
        const ms = 1000 * flayrStudioLatencySamples(sr) / sr;
        latEl.textContent = `STUDIO  ${juceRound(ms)} ms (compensated)`;
        latEl.style.color = FLAYR_UI.dim;
      }
      if (rt.lastVoiced && rt.lastTarget >= 0) {
        noteEl.textContent = noteName(Math.trunc(rt.lastTarget));
        const c = juceRound((rt.lastIn - rt.lastTarget) * 100);
        centsEl.textContent = `${c > 0 ? '+' : ''}${c} cents in`;
        centsEl.style.color = Math.abs(c) <= 10 ? FLAYR_UI.accent : FLAYR_UI.accent2;
      } else {
        noteEl.textContent = '--';
        centsEl.textContent = rt.lastVoiced ? 'no target' : 'listening';
        centsEl.style.color = FLAYR_UI.dim;
      }
    };
    tick();
    const id = window.setInterval(tick, 25);
    return () => window.clearInterval(id);
  }, [rtRef, cfgRef, getSampleRate]);
  return (
    <div className="ft-readout">
      <div ref={latRef} className="ft-lat">STUDIO  57 ms (compensated)</div>
      <div ref={noteRef} className="ft-note">--</div>
      <div ref={centsRef} className="ft-cents">listening</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Learn key button (LISTENING / X MAJ? / X MIN?)                      */
/* ------------------------------------------------------------------ */

function FlayrLearnButton({ learning, onClick, rtRef }) {
  const labelRef = useRef(null);
  useEffect(() => {
    const tick = () => {
      const el = labelRef.current;
      if (!el) return;
      let text = 'LEARN KEY';
      if (learning) {
        const est = flayrEstimateKey(rtRef.current?.keyHist || []);
        text = est.ok ? `${FLAYR_KEYS[est.key]} ${est.minor ? 'MIN?' : 'MAJ?'}` : 'LISTENING';
      }
      if (el.textContent !== text) el.textContent = text;
    };
    tick();
    const id = window.setInterval(tick, 25);
    return () => window.clearInterval(id);
  }, [learning, rtRef]);
  return (
    <button
      type="button"
      className={`ft-btn ft-learn ${learning ? 'is-on' : ''}`}
      onClick={onClick}
      aria-pressed={learning}
      title={TIPS.learn}
    ><span ref={labelRef}>LEARN KEY</span></button>
  );
}

/* ------------------------------------------------------------------ */
/* Stage (mounted per audio track)                                     */
/* ------------------------------------------------------------------ */

function FlayrStage({
  track, cfg, cfgRef, playing, playhead, onTogglePlay,
  patch, subscribeMeter, getFlayrMeter, getFlayrChain,
}) {
  const rtRef = useRef(null);
  if (!rtRef.current) {
    rtRef.current = {
      hist: Array.from({ length: 900 }, () => ({ inNote: 0, outNote: 0, targetNote: -1, voiced: 0 })),
      head: 0, centre: 60, targetCentre: 60, hasCentre: false,
      lastVoiced: false, lastIn: 0, lastTarget: -1,
      liveDelayMs: NaN, activeMask: null, meter: null, keyHist: null,
      sampleRate: 0, estimated: false, hostPlaying: false,
    };
  }
  const patchRef = useRef(patch);
  patchRef.current = patch;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const getChainRef = useRef(getFlayrChain);
  getChainRef.current = getFlayrChain;
  const cfgLocalRef = useRef(cfg);
  cfgLocalRef.current = cfg;

  const scaleFallback = useMemo(() => {
    let m = flayrScalePitchClasses(cfg.key, cfg.scale);
    for (let pc = 0; pc < 12; pc++) if (cfg.removed?.[pc]) m &= ~(1 << pc);
    return m & 0x0fff;
  }, [cfg.key, cfg.scale, cfg.removed]);
  const scaleFallbackRef = useRef(scaleFallback);
  scaleFallbackRef.current = scaleFallback;

  /* Live meter stream → hist / readouts / learning histogram. */
  useEffect(() => {
    if (typeof subscribeMeter !== 'function') return undefined;
    const rt = rtRef.current;
    const onMsg = (msg) => {
      if (!msg) return;
      rt.meter = msg;
      if (Array.isArray(msg.displays)) {
        for (const p of msg.displays) pushDisplay(rt, p);
      }
      if (Number.isFinite(msg.activeMask)) rt.activeMask = msg.activeMask & 0x0fff;
      if (Number.isFinite(msg.sampleRate) && msg.sampleRate > 0) rt.sampleRate = msg.sampleRate;
      if (Number.isFinite(msg.liveDelay)) {
        const sr = rt.sampleRate || 48000;
        const now = 1000 * msg.liveDelay / sr;
        if (cfgLocalRef.current?.live) {
          rt.liveDelayMs = Number.isFinite(rt.liveDelayMs)
            ? rt.liveDelayMs + 0.15 * (now - rt.liveDelayMs) : now;
        }
      }
      rt.estimated = !!msg.estimated;
      rt.hostPlaying = !!msg.hostPlaying;
      if (Array.isArray(msg.keyHist)) rt.keyHist = msg.keyHist;
    };
    const unsub = subscribeMeter(track.id, onMsg);
    return typeof unsub === 'function' ? unsub : undefined;
  }, [track.id, subscribeMeter]);

  const getSampleRate = useCallback(() => {
    const ch = getChainRef.current?.(track.id);
    return ch?.sampleRate || rtRef.current?.sampleRate || 48000;
  }, [track.id]);

  /* ---- Key learn ---- */
  const [learning, setLearning] = useState(false);
  const learningRef = useRef(false);
  learningRef.current = learning;
  const learnBeganRef = useRef(false);
  const learnSeenPlayingRef = useRef(false);

  const stopLearning = useCallback(async (applyKey) => {
    if (!learningRef.current) return;
    learningRef.current = false;
    setLearning(false);
    const rt = rtRef.current;
    let est = null;
    const ch = getChainRef.current?.(track.id) || null;
    if (ch && learnBeganRef.current) {
      try { est = await ch.endKeyLearn(); } catch { est = null; }
    }
    learnBeganRef.current = false;
    if (!est || !est.ok) {
      const hist = rt?.keyHist;
      if (Array.isArray(hist) || ArrayBuffer.isView(hist)) est = flayrEstimateKey(Array.from(hist || []));
    }
    if (applyKey && est && est.ok) {
      patchRef.current?.(
        { key: est.key, scale: est.minor ? 2 : 1 },
        { coalesceKey: 'flayr-key-learn', coalesceMs: 300 },
      );
    }
  }, [track.id]);

  const onLearnClick = useCallback(() => {
    if (learningRef.current) { stopLearning(true); return; }
    learningRef.current = true;
    setLearning(true);
    learnBeganRef.current = false;
    learnSeenPlayingRef.current = !!playingRef.current;
    const rt = rtRef.current;
    if (rt) rt.keyHist = new Array(12).fill(0);
    if (!cfgLocalRef.current?.enabled) {
      patchRef.current?.({ enabled: true }, { coalesceKey: 'flayr-learn', coalesceMs: 250 });
    }
    const isPlaying = !!playingRef.current;
    const ch = getChainRef.current?.(track.id) || null;
    if (ch && isPlaying) {
      try { ch.beginKeyLearn(); } catch { /* noop */ }
      learnBeganRef.current = true;
    } else if (!isPlaying) {
      onTogglePlay?.();
    }
  }, [onTogglePlay, stopLearning]);

  useEffect(() => {
    if (!learning) return undefined;
    const poll = window.setInterval(() => {
      if (!learningRef.current) return;
      const rt = rtRef.current;
      const isPlaying = !!playingRef.current;
      if (isPlaying) learnSeenPlayingRef.current = true;
      const ch = getChainRef.current?.(track.id) || null;
      if (ch && isPlaying && !learnBeganRef.current) {
        try { ch.beginKeyLearn(); } catch { /* noop */ }
        learnBeganRef.current = true;
        if (rt) rt.keyHist = new Array(12).fill(0);
      }
      if (!cfgLocalRef.current?.enabled) { stopLearning(false); return; }
      if (learnSeenPlayingRef.current && !isPlaying) stopLearning(true);
    }, 60);
    return () => window.clearInterval(poll);
  }, [learning, stopLearning, track.id]);

  /* Stop a pending learn session if the editor closes / track changes. */
  useEffect(() => () => {
    if (!learningRef.current) return;
    learningRef.current = false;
    const ch = getChainRef.current?.(track.id) || null;
    if (ch && learnBeganRef.current) {
      try { ch.endKeyLearn(); } catch { /* noop */ }
    }
    learnBeganRef.current = false;
  }, [track.id]);

  /* ---- Patch helpers ---- */
  const cfgNow = cfg;
  const validPreset = FLAYR_PRESETS.some((p) => p.id === cfgNow.preset) ? cfgNow.preset : '';
  const patchKnob = (key) => (v) => patch(
    { [key]: v },
    { coalesceKey: `flayr-${key}`, coalesceMs: 900 },
  );
  const toggleRemoved = useCallback((pc) => {
    const next = Array.from(cfgLocalRef.current?.removed || new Array(12).fill(false));
    next[pc] = !next[pc];
    patchRef.current?.({ removed: next }, { coalesceKey: 'flayr-removed', coalesceMs: 400 });
  }, []);
  const pickPreset = (e) => {
    const id = e.target.value;
    if (!id) return;
    const next = applyFlayrPreset(cfgNow, id);
    patch({
      preset: next.preset,
      retune: next.retune,
      humanize: next.humanize,
      expression: next.expression,
      natvib: next.natvib,
      formantShift: next.formantShift,
      transpose: next.transpose,
      vibDepth: next.vibDepth,
      formant: next.formant,
      enabled: true,
    }, { coalesceKey: 'flayr-preset', coalesceMs: 400 });
  };

  return (
    <div className="ft-stage" data-track-id={track.id}>
      <header className="ft-header">
        <div className="ft-title">FLAYR TUNE</div>
        <div className="ft-controls">
          <select
            className="ft-sel ft-key"
            aria-label="Key"
            value={cfg.key}
            onChange={(e) => patch({ key: Number(e.target.value) })}
          >
            {FLAYR_KEYS.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
          <select
            className="ft-sel ft-scale"
            aria-label="Scale"
            value={cfg.scale}
            onChange={(e) => patch({ scale: Number(e.target.value) })}
          >
            {FLAYR_SCALE_NAMES.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
          <FlayrLearnButton learning={learning} onClick={onLearnClick} rtRef={rtRef} />
          <select
            className="ft-sel ft-input"
            aria-label="Input type"
            value={cfg.inputType}
            onChange={(e) => patch({ inputType: Number(e.target.value) })}
          >
            {FLAYR_INPUT_TYPES.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
          <select
            className={`ft-sel ft-preset ${validPreset ? '' : 'is-placeholder'}`}
            aria-label="Preset"
            value={validPreset}
            onChange={pickPreset}
          >
            <option value="" disabled>Presets</option>
            {FLAYR_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button
            type="button"
            className={`ft-btn ft-graph ${cfg.graph ? 'is-on' : ''}`}
            onClick={() => patch({ graph: !cfg.graph })}
            aria-pressed={cfg.graph}
            title={TIPS.graph}
          >GRAPH</button>
          <button
            type="button"
            className={`ft-btn ft-live ${cfg.live ? 'is-on' : ''}`}
            onClick={() => patch({ live: !cfg.live })}
            aria-pressed={cfg.live}
            title={TIPS.live}
          >LIVE</button>
          <button
            type="button"
            className={`ft-btn ft-formant ${cfg.formant ? 'is-on' : ''}`}
            onClick={() => patch({ formant: !cfg.formant })}
            aria-pressed={cfg.formant}
            title={TIPS.formant}
          >FORMANT</button>
          <button
            type="button"
            className={`ft-btn ft-midi ${cfg.midiTarget ? 'is-on' : ''}`}
            onClick={() => patch({ midiTarget: !cfg.midiTarget })}
            aria-pressed={cfg.midiTarget}
            title={TIPS.midi}
          >MIDI NOTES</button>
        </div>
      </header>

      <div className="ft-body">
        <div className="ft-top">
          <div className="ft-left">
            {cfg.graph ? (
              <FlayrGraphEditor
                key={track.id}
                trackId={track.id}
                cfg={cfg}
                cfgRef={cfgLocalRef}
                rtRef={rtRef}
                scaleFallbackRef={scaleFallbackRef}
                patch={patch}
                subscribeMeter={subscribeMeter}
                getChain={getFlayrChain}
                playing={playing}
                playhead={playhead}
              />
            ) : (
              <>
                <FlayrPitchGraph rtRef={rtRef} scaleFallbackRef={scaleFallbackRef} />
                <FlayrNoteStrip
                  rtRef={rtRef}
                  cfgRef={cfgLocalRef}
                  scaleFallbackRef={scaleFallbackRef}
                  onTogglePc={toggleRemoved}
                />
              </>
            )}
          </div>
          <div className="ft-stats">
            <FlayrReadout rtRef={rtRef} cfgRef={cfgLocalRef} getSampleRate={getSampleRate} />
            <div className="ft-stat-retune">
              <FlayrKnob paramKey="retune" value={cfg.retune} onChange={patchKnob('retune')} />
            </div>
            <div className="ft-stat-small">
              <div className="ft-stat-half">
                <FlayrKnob paramKey="humanize" value={cfg.humanize} onChange={patchKnob('humanize')} />
              </div>
              <div className="ft-stat-half">
                <FlayrKnob paramKey="expression" value={cfg.expression} onChange={patchKnob('expression')} />
              </div>
            </div>
          </div>
        </div>

        <div className="ft-bottoms">
          <section className="ft-panel ft-voice" aria-label="Voice controls">
            <span className="ft-panel-title">VOICE</span>
            <div className="ft-panel-row">
              <div className="ft-knob-cell"><FlayrKnob paramKey="formantShift" value={cfg.formantShift} onChange={patchKnob('formantShift')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="transpose" value={cfg.transpose} onChange={patchKnob('transpose')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="concertA" value={cfg.concertA} onChange={patchKnob('concertA')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="tracking" value={cfg.tracking} onChange={patchKnob('tracking')} /></div>
            </div>
          </section>
          <section className="ft-panel ft-vib" aria-label="Vibrato controls">
            <span className="ft-panel-title">VIBRATO</span>
            <div className="ft-panel-row">
              <div className="ft-knob-cell"><FlayrKnob paramKey="natvib" value={cfg.natvib} onChange={patchKnob('natvib')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="vibRate" value={cfg.vibRate} onChange={patchKnob('vibRate')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="vibDepth" value={cfg.vibDepth} onChange={patchKnob('vibDepth')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="vibDelay" value={cfg.vibDelay} onChange={patchKnob('vibDelay')} /></div>
            </div>
          </section>
          <section className="ft-panel ft-out" aria-label="Output controls">
            <span className="ft-panel-title">OUTPUT</span>
            <div className="ft-panel-row">
              <div className="ft-knob-cell"><FlayrKnob paramKey="mix" value={cfg.mix} onChange={patchKnob('mix')} /></div>
              <div className="ft-knob-cell"><FlayrKnob paramKey="output" value={cfg.output} onChange={patchKnob('output')} /></div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Editor modal                                                        */
/* ------------------------------------------------------------------ */

function calcFit() {
  if (typeof window === 'undefined') return { scale: 1, mobile: false };
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w < 900) return { scale: 1, mobile: true };
  const availW = w - 24 - 2;
  const availH = h - 24 - 46 - 2;
  const scale = Math.max(0.2, Math.min(1, availW / 1200, availH / 640));
  return { scale, mobile: false };
}

export default function FlayrTuneEditor({
  open, onClose, tracks = [], selectedTrackId = null,
  onPickTrack, onSetFlayrTune, playing = false, playhead = 0, onTogglePlay,
  subscribeFlayrMeter, getFlayrMeter, getFlayrChain,
}) {
  const audioTracks = useMemo(() => tracks.filter((t) => t.type !== 'instrument'), [tracks]);
  const selectedIsAudio = audioTracks.some((t) => t.id === selectedTrackId);
  const track = selectedIsAudio
    ? audioTracks.find((t) => t.id === selectedTrackId) || null
    : (audioTracks[0] || null);
  const cfg = useMemo(() => normalizeFlayrTune(track?.flayrTune), [track?.flayrTune]);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;

  const [fit, setFit] = useState(calcFit);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => setFit(calcFit());
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [open]);

  const patch = useCallback((p, opts) => {
    if (!track) return;
    onSetFlayrTune?.(track.id, p, opts);
  }, [onSetFlayrTune, track]);

  const playingRef = useRef(playing);
  playingRef.current = playing;

  /* Keyboard: Esc closes, Space toggles playback (when not typing / on a button). */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.code !== 'Space') return;
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || t?.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      onTogglePlay?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, onTogglePlay]);

  if (!open) return null;

  const chromePlay = () => {
    if (track && !playing && !cfg.enabled) patch({ enabled: true }, { coalesceKey: 'flayr-enable', coalesceMs: 300 });
    onTogglePlay?.();
  };
  const togglePower = () => {
    if (!track) return;
    patch({ enabled: !cfg.enabled }, { coalesceKey: 'flayr-enable', coalesceMs: 300 });
  };

  const scaledW = 1200 * fit.scale;
  const scaledH = 640 * fit.scale;

  return (
    <div
      className="ft-overlay"
      role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        className={`ft-modal ${fit.mobile ? 'is-mobile' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Flayr Tune pitch correction"
        style={fit.mobile ? undefined : { width: `${scaledW + 2}px` }}
      >
        <div className="ft-chrome">
          <span className="ft-chrome-logo" aria-hidden="true"><Activity size={14} /></span>
          <strong className="ft-chrome-name">Flayr Tune</strong>
          <span className="ft-chrome-tag">Pitch correction</span>
          <span className="ft-chrome-sep" aria-hidden="true" />
          {track && (
            <>
              <span className="ft-chrome-dot" style={{ background: track.color || '#35e0c4' }} aria-hidden="true" />
              <select
                className="ft-chrome-track"
                aria-label="Flayr Tune track"
                value={track.id}
                onChange={(e) => onPickTrack?.(e.target.value)}
                title="Audio track with Flayr Tune"
              >
                {audioTracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button
                type="button"
                className={`ft-chrome-power ${cfg.enabled ? 'is-on' : ''}`}
                role="switch"
                aria-checked={cfg.enabled}
                aria-label={`Flayr Tune ${cfg.enabled ? 'on' : 'off'} for ${track.name}`}
                onClick={togglePower}
                title={cfg.enabled ? 'Bypass Flayr Tune on this track' : 'Turn Flayr Tune on for this track'}
              >
                <Power size={12} /><span>{cfg.enabled ? 'On' : 'Off'}</span>
              </button>
            </>
          )}
          <span className="ft-chrome-spacer" aria-hidden="true" />
          {track && (
            <button
              type="button"
              className={`ft-chrome-play ${playing ? 'is-playing' : ''}`}
              onClick={chromePlay}
              title="Play / pause (Space)"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
              <span>{playing ? 'Pause' : 'Play'}</span>
            </button>
          )}
          <a
            className="ft-chrome-link"
            href="https://github.com/FlayrLabs/flayr-tune"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Flayr Tune by Flayr Labs on GitHub (AGPL-3.0)"
            title="Flayr Tune by Flayr Labs on GitHub (AGPL-3.0)"
          >
            <span>Flayr Labs</span><ExternalLink size={11} />
          </a>
          <button
            type="button"
            className="ft-chrome-close"
            onClick={onClose}
            aria-label="Close Flayr Tune"
            title="Close Flayr Tune (Esc)"
          ><X size={16} /></button>
        </div>

        {!track ? (
          <div className="ft-empty">
            <span className="ft-empty-icon" aria-hidden="true"><AudioWaveform size={24} /></span>
            <strong>Add an audio track to use Flayr Tune</strong>
            <p>Record a vocal take or import an audio clip first — then Flayr Tune corrects its pitch to your key, with Studio or Live mode, vibrato, formant shifting and Graph editing.</p>
          </div>
        ) : (
          <div className="ft-scroll">
            <div
              className="ft-scale-box"
              style={fit.mobile ? undefined : { width: `${scaledW}px`, height: `${scaledH}px` }}
            >
              <div
                className="ft-stage-wrap"
                style={fit.mobile ? undefined : { transform: `scale(${fit.scale})` }}
              >
                <FlayrStage
                  key={track.id}
                  track={track}
                  cfg={cfg}
                  cfgRef={cfgRef}
                  playing={playing}
                  playhead={playhead}
                  onTogglePlay={onTogglePlay}
                  patch={patch}
                  subscribeMeter={subscribeFlayrMeter}
                  getFlayrMeter={getFlayrMeter}
                  getFlayrChain={getFlayrChain}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
