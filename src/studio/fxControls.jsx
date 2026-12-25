/**
 * Interactive controls for the Studio effects pedals:
 * rotary knobs, faders, switches, selects/segmented pickers, the One Knob,
 * the Boss GE-7 graphic faders, the 3-band Visual EQ graph and the 4-band
 * Multi-Band Compressor layout. Everything edits real effect params through
 * the callbacks handed down by EffectsPanel.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { normalizeParamValue } from './effectsModel.js';

export const clamp01 = (t) => Math.min(1, Math.max(0, t));

export function snapStepFor(def) {
  const span = def.max - def.min;
  if (!(span > 0)) return 1;
  const s = Number(def.step);
  if (Number.isFinite(s) && s > 0 && s <= span / 12) return s;
  if (span <= 2) return 0.01;
  if (span <= 10) return 0.05;
  if (span <= 40) return 0.1;
  if (span <= 120) return 0.5;
  return 1;
}

export function valueToNorm(def, value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return 0;
  if (def.scale === 'log' && def.min > 0 && def.max > def.min) {
    const c = Math.min(def.max, Math.max(def.min, v));
    return Math.log(c / def.min) / Math.log(def.max / def.min);
  }
  const span = def.max - def.min;
  return span > 0 ? clamp01((v - def.min) / span) : 0;
}

export function normToValue(def, t) {
  const c = clamp01(t);
  if (def.scale === 'log' && def.min > 0 && def.max > def.min) {
    return def.min * Math.pow(def.max / def.min, c);
  }
  return def.min + c * (def.max - def.min);
}

export function roundToStep(def, v, step) {
  if (def.kind !== 'float' || !Number.isFinite(v)) return v;
  if (def.scale === 'log') {
    if (def.max >= 1000) return Math.round(v);
    if (def.max >= 100) return Math.round(v * 10) / 10;
    return Math.round(v * 100) / 100;
  }
  if (!(step > 0)) return v;
  const snapped = Math.round((v - def.min) / step) * step + def.min;
  return Math.round(snapped * 1e6) / 1e6;
}

function keyStepValue(def, base, fine) {
  if (def.scale === 'log') return Math.max(0.0001, base) * (fine ? 1.01 : 1.06);
  const s = snapStepFor(def);
  return fine ? s / 10 : s;
}

function nudgeValue(def, value, dir, fine, scale1 = 1) {
  const cur = Number.isFinite(Number(value)) ? Number(value) : def.def;
  let v = cur + dir * keyStepValue(def, cur, fine) * scale1;
  const step = fine ? Math.max(0.0001, snapStepFor(def) / 10) : snapStepFor(def);
  v = roundToStep(def, v, step);
  return v;
}

export const shortFreq = (hz) => {
  const n = Number(hz);
  if (!Number.isFinite(n)) return '—';
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n)}`;
};
export const stripPrefix = (name) => String(name || '').replace(/^\d+:\s*/, '');

/* ------------------------------------------------------------------ */
/* Shared knob interaction (vertical drag + wheel + keyboard + reset)  */
/* ------------------------------------------------------------------ */

function useKnobInteraction({ def, value, onChange, normalize, disabled }) {
  const ref = useRef(null);
  const dragRef = useRef(null);
  const valRef = useRef({ def, value, onChange, normalize, disabled });
  valRef.current = { def, value, onChange, normalize, disabled };
  const norm = valueToNorm(def, value);

  const emitNorm = useCallback((t, fine) => {
    const s = valRef.current;
    if (!s.def) return;
    const step = fine ? Math.max(0.0001, snapStepFor(s.def) / 10) : snapStepFor(s.def);
    const v = roundToStep(s.def, normToValue(s.def, t), step);
    const normFn = typeof s.normalize === 'function' ? s.normalize : normalizeParamValue;
    s.onChange(normFn(s.def, v));
  }, []);

  const onPointerDown = useCallback((e) => {
    if (valRef.current.disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    try { el.focus({ preventScroll: true }); } catch { /* noop */ }
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    dragRef.current = { t: valueToNorm(valRef.current.def, valRef.current.value), x: e.clientX, y: e.clientY };
  }, []);

  const onPointerMove = useCallback((e) => {
    const d = dragRef.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    const dx = e.clientX - d.x;
    const k = e.shiftKey ? 0.0021 : 0.0062;
    d.t = clamp01(d.t + (dy + dx * 0.35) * k);
    d.x = e.clientX; d.y = e.clientY;
    emitNorm(d.t, e.shiftKey);
  }, [emitNorm]);

  const endDrag = useCallback((e) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  }, []);

  const onKeyDown = useCallback((e) => {
    const s = valRef.current;
    if (s.disabled) return;
    const fine = e.shiftKey;
    let next;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = nudgeValue(s.def, s.value, 1, fine);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = nudgeValue(s.def, s.value, -1, fine);
    else if (e.key === 'PageUp') next = nudgeValue(s.def, s.value, 1, false, 10);
    else if (e.key === 'PageDown') next = nudgeValue(s.def, s.value, -1, false, 10);
    else if (e.key === 'Home') next = roundToStep(s.def, s.def.min, fine ? snapStepFor(s.def) / 10 : snapStepFor(s.def));
    else if (e.key === 'End') next = roundToStep(s.def, s.def.max, fine ? snapStepFor(s.def) / 10 : snapStepFor(s.def));
    else return;
    e.preventDefault();
    e.stopPropagation();
    const normFn = typeof s.normalize === 'function' ? s.normalize : normalizeParamValue;
    s.onChange(normFn(s.def, next));
  }, []);

  const onDoubleClick = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    const s = valRef.current;
    if (s.disabled) return;
    const normFn = typeof s.normalize === 'function' ? s.normalize : normalizeParamValue;
    s.onChange(normFn(s.def, s.def.def));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      const s = valRef.current;
      if (s.disabled) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const dirX = e.deltaX > 0 ? 1 : -1;
      const next = nudgeValue(s.def, s.value, Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? dir : -dirX, e.shiftKey);
      const normFn = typeof s.normalize === 'function' ? s.normalize : normalizeParamValue;
      s.onChange(normFn(s.def, next));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return {
    ref, norm, onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag,
    onKeyDown, onDoubleClick,
  };
}

/* ------------------------------------------------------------------ */
/* Rotary knob                                                         */
/* ------------------------------------------------------------------ */

const KNOB_R = 25;
const KNOB_C = 32;
const KNOB_SWEEP = 270;
function polar(angleDeg, r) {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [KNOB_C + r * Math.cos(a), KNOB_C + r * Math.sin(a)];
}
function arcPath(t0, t1, r) {
  if (t1 - t0 < 0.0005) return '';
  const a0 = -135 + t0 * KNOB_SWEEP;
  const a1 = -135 + t1 * KNOB_SWEEP;
  const [x0, y0] = polar(a0, r);
  const [x1, y1] = polar(a1, r);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const KNOB_TICKS = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];

export function FxKnob({
  def, value, onChange, normalize, disabled = false, label, size = 46, compact = false, hideValue = false, icon = false,
}) {
  const k = useKnobInteraction({ def, value, onChange, normalize, disabled });
  const text = formatValue(def, value);
  const angle = -135 + k.norm * KNOB_SWEEP;
  const [ix0, iy0] = polar(angle, 4.5);
  const [ix1, iy1] = polar(angle, 16.5);
  const name = label || stripPrefix(def.name);
  return (
    <div className={`fxknob ${compact ? 'is-compact' : ''} ${disabled ? 'is-disabled' : ''}`} style={{ '--fxk-size': `${size}px` }}>
      <div
        ref={k.ref}
        className="fxknob-dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={name}
        aria-valuemin={def.min}
        aria-valuemax={def.max}
        aria-valuenow={Number(value)}
        aria-valuetext={text}
        aria-disabled={disabled || undefined}
        title={`${def.name} — drag, scroll, arrow keys · double-click to reset${def.desc ? `\n${def.desc}` : ''}`}
        onPointerDown={k.onPointerDown}
        onPointerMove={k.onPointerMove}
        onPointerUp={k.onPointerUp}
        onPointerCancel={k.onPointerCancel}
        onKeyDown={k.onKeyDown}
        onDoubleClick={k.onDoubleClick}
      >
        <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
          <path d={arcPath(0, 1, KNOB_R)} className="fxknob-arc-bg" fill="none" strokeLinecap="round" strokeWidth="4.5" />
          <path d={arcPath(0, k.norm, KNOB_R)} className="fxknob-arc" fill="none" strokeLinecap="round" strokeWidth="4.5" />
          {KNOB_TICKS.map((t) => {
            const [x0, y0] = polar(-135 + t * KNOB_SWEEP, 29.2);
            const [x1, y1] = polar(-135 + t * KNOB_SWEEP, 31.4);
            return <line key={t} x1={x0} y1={y0} x2={x1} y2={y1} className="fxknob-tick" strokeWidth="1.4" strokeLinecap="round" />;
          })}
          <circle cx={KNOB_C} cy={KNOB_C} r="19.5" className="fxknob-body" />
          <circle cx={KNOB_C} cy={KNOB_C} r="15.5" className="fxknob-cap" />
          <line x1={ix0} y1={iy0} x2={ix1} y2={iy1} className="fxknob-needle" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      </div>
      {!hideValue && <span className="fxknob-val">{text}</span>}
      {!icon && <span className="fxknob-label" title={def.name}>{name}</span>}
    </div>
  );
}

function formatValue(def, value) {
  if (!def) return String(value ?? '');
  if (def.kind === 'bool') return value ? 'On' : 'Off';
  if (def.kind === 'enum') {
    const hit = (def.choices || []).find((c) => c[0] === value);
    return hit ? hit[1] : String(value ?? '');
  }
  return formatFloat(def, value);
}

/* Local float formatter mirrors the model's display ranges so knobs stay self-contained. */
function formatFloat(def, value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  let v = n;
  const hasDisplayRange = def.dMin !== 0 || def.dMax !== 0;
  if (hasDisplayRange) {
    let t;
    if (def.scale === 'log' && def.min > 0 && n > 0) t = Math.log(n / def.min) / Math.log(def.max / def.min);
    else {
      const span = def.max - def.min;
      t = span === 0 ? 0 : (n - def.min) / span;
    }
    t = clamp01(t);
    v = def.dMin + t * (def.dMax - def.dMin);
  }
  let unit = def.dUnit || '';
  if (!unit && def.unit && def.unit !== 'unknown') unit = def.unit;
  if (Math.abs(v) < 0.0005) v = 0;
  const abs = Math.abs(v);
  const nearInt = Math.abs(v - Math.round(v)) < 0.005;
  let decimals;
  if (abs >= 100) decimals = 0;
  else if (abs >= 10) decimals = nearInt ? 0 : (Math.abs(v * 10 - Math.round(v * 10)) < 0.005 ? 1 : 2);
  else if (Number.isInteger(def.step) && def.step >= 1) decimals = 0;
  else if (nearInt) decimals = 0;
  else if (Math.abs(v * 10 - Math.round(v * 10)) < 0.005) decimals = 1;
  else decimals = 2;
  let text = v.toFixed(decimals);
  if (text === '-0' || text === '-0.0' || text === '-0.00') text = text.slice(1);
  return `${text}${unit ? ` ${unit}` : ''}`;
}

/* ------------------------------------------------------------------ */
/* One Knob (large single control)                                     */
/* ------------------------------------------------------------------ */

const BIG_R = 46;
const BIG_C = 56;
function bigPolar(angleDeg, r) {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [BIG_C + r * Math.cos(a), BIG_C + r * Math.sin(a)];
}
function bigArc(t0, t1, r) {
  if (t1 - t0 < 0.0005) return '';
  const a0 = -135 + t0 * 270;
  const a1 = -135 + t1 * 270;
  const [x0, y0] = bigPolar(a0, r);
  const [x1, y1] = bigPolar(a1, r);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export function FxBigKnob({ def, value, onChange, normalize, disabled = false }) {
  const k = useKnobInteraction({ def, value, onChange, normalize, disabled });
  const text = formatValue(def, value);
  const angle = -135 + k.norm * 270;
  const [ix0, iy0] = bigPolar(angle, 10);
  const [ix1, iy1] = bigPolar(angle, 33);
  const ticks = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <div className="fxbig">
      <div
        ref={k.ref}
        className="fxbig-dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={def.name}
        aria-valuemin={def.min}
        aria-valuemax={def.max}
        aria-valuenow={Number(value)}
        aria-valuetext={text}
        title="Drag up/down, use the scroll wheel or arrow keys · double-click to reset"
        onPointerDown={k.onPointerDown}
        onPointerMove={k.onPointerMove}
        onPointerUp={k.onPointerUp}
        onPointerCancel={k.onPointerCancel}
        onKeyDown={k.onKeyDown}
        onDoubleClick={k.onDoubleClick}
      >
        <svg viewBox="0 0 112 112" width="124" height="124" aria-hidden="true" focusable="false">
          <path d={bigArc(0, 1, BIG_R)} className="fxbig-arc-bg" fill="none" strokeLinecap="round" strokeWidth="4" />
          <path d={bigArc(0, k.norm, BIG_R)} className="fxbig-arc" fill="none" strokeLinecap="round" strokeWidth="4" />
          {ticks.map((t) => {
            const a = -135 + (t / 8) * 270;
            const [x0, y0] = bigPolar(a, 50);
            const [x1, y1] = bigPolar(a, 54.5);
            return <line key={t} x1={x0} y1={y0} x2={x1} y2={y1} className="fxbig-tick" strokeWidth="2" strokeLinecap="round" />;
          })}
          <circle cx={BIG_C} cy={BIG_C} r="38" className="fxbig-shadow" />
          <circle cx={BIG_C} cy={BIG_C} r="36" className="fxbig-cap" />
          <circle cx={BIG_C} cy={BIG_C} r="29" className="fxbig-cap-inner" />
          <line x1={ix0} y1={iy0} x2={ix1} y2={iy1} className="fxbig-needle" strokeWidth="4" strokeLinecap="round" />
        </svg>
      </div>
      <div className="fxbig-readout">
        <strong>{text}</strong>
        <span>{def.name}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Vertical fader (Boss GE-7)                                          */
/* ------------------------------------------------------------------ */

export function FxFader({ def, value, onChange, normalize, disabled = false, label }) {
  const f = useKnobInteraction({ def, value, onChange, normalize, disabled });
  const text = formatValue(def, value);
  const zeroNorm = valueToNorm(def, 0);
  return (
    <div className={`fxfader ${disabled ? 'is-disabled' : ''}`}>
      <span className="fxfader-val">{text}</span>
      <div
        ref={f.ref}
        className="fxfader-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label || def.name}
        aria-valuemin={def.min}
        aria-valuemax={def.max}
        aria-valuenow={Number(value)}
        aria-valuetext={text}
        aria-orientation="vertical"
        title={`${def.name} — drag, scroll or use arrow keys · double-click for 0 dB`}
        onPointerDown={f.onPointerDown}
        onPointerMove={f.onPointerMove}
        onPointerUp={f.onPointerUp}
        onPointerCancel={f.onPointerCancel}
        onKeyDown={f.onKeyDown}
        onDoubleClick={f.onDoubleClick}
      >
        <span className="fxfader-rail" aria-hidden="true" />
        {def.min < 0 && def.max > 0 && <span className="fxfader-zero" style={{ bottom: `${zeroNorm * 100}%` }} aria-hidden="true" />}
        <span className="fxfader-thumb" style={{ bottom: `${f.norm * 100}%` }} aria-hidden="true"><i /></span>
      </div>
      <span className="fxfader-label">{label || def.name}</span>
    </div>
  );
}

export function Ge7Control({ effectDef, params, onChange, normalize, disabled }) {
  const defs = effectDef.params;
  const bands = defs.filter((p) => p.kind === 'float' && p.slug !== 'level');
  const level = defs.find((p) => p.slug === 'level');
  return (
    <div className="fxge7">
      <div className="fxge7-faders">
        {bands.map((d) => (
          <FxFader
            key={d.slug} def={d} value={params[d.slug]} onChange={(v) => onChange(d.slug, v)}
            normalize={normalize} disabled={disabled} label={d.name.replace(/\s*Hz$/, '')}
          />
        ))}
      </div>
      {level && (
        <div className="fxge7-level">
          <FxKnob def={level} value={params.level} onChange={(v) => onChange('level', v)} normalize={normalize} disabled={disabled} label="Level" size={44} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Select / segmented / switch                                         */
/* ------------------------------------------------------------------ */

export function FxSelect({ def, value, onChange, disabled = false, label }) {
  return (
    <label className={`fxsel ${disabled ? 'is-disabled' : ''}`}>
      <span className="fxsel-label">{label || stripPrefix(def.name)}</span>
      <span className="fxsel-field">
        <select
          className="fxsel-input"
          value={String(value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          aria-label={label || def.name}
        >
          {(def.choices || []).map((c) => (
            <option key={c[0]} value={c[0]} title={c[2] || ''}>{c[1]}</option>
          ))}
        </select>
        <span className="fxsel-caret" aria-hidden="true" />
      </span>
    </label>
  );
}

export function FxSegmented({ def, value, onChange, disabled = false, label, compact = false }) {
  const choices = def.choices || [];
  const name = label || stripPrefix(def.name);
  return (
    <div className={`fxseg ${compact ? 'is-compact' : ''} ${disabled ? 'is-disabled' : ''}`}>
      <span className="fxseg-label">{name}</span>
      <div className="fxseg-group" role="group" aria-label={name}>
        {choices.map((c) => (
          <button
            key={c[0]}
            type="button"
            className={`fxseg-btn ${String(value) === String(c[0]) ? 'active' : ''}`}
            aria-pressed={String(value) === String(c[0])}
            disabled={disabled}
            title={c[2] || c[1]}
            onClick={() => onChange(c[0])}
          >{c[1]}</button>
        ))}
      </div>
    </div>
  );
}

export function FxSwitch({ def, value, onChange, disabled = false, label }) {
  const name = label || stripPrefix(def.name);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(value)}
      aria-label={name}
      disabled={disabled}
      title={def.desc || name}
      className={`fxswitch ${value ? 'on' : ''}`}
      onClick={() => onChange(!value)}
    >
      <span className="fxswitch-track" aria-hidden="true"><i /></span>
      <span className="fxswitch-label">{name}</span>
    </button>
  );
}

/** Pick the right control for a regular parameter. */
export function ParamControl({ def, value, onChange, normalize, disabled, className = '' }) {
  if (def.kind === 'enum') {
    const choices = def.choices || [];
    const seg = def.enumType === 'SegmentedControl' || def.enumType === 'MetaParamSelect' || def.enumType === 'Slider' || choices.length <= 3;
    if (seg && choices.length <= 4) {
      return <div className={`fxparam fxparam--seg ${className}`}><FxSegmented def={def} value={value} onChange={onChange} disabled={disabled} compact /></div>;
    }
    return <div className={`fxparam fxparam--sel ${className}`}><FxSelect def={def} value={value} onChange={onChange} disabled={disabled} /></div>;
  }
  if (def.kind === 'bool') {
    return <div className={`fxparam fxparam--bool ${className}`}><FxSwitch def={def} value={value} onChange={onChange} disabled={disabled} /></div>;
  }
  return <div className={`fxparam fxparam--knob ${className}`}><FxKnob def={def} value={value} onChange={onChange} normalize={normalize} disabled={disabled} /></div>;
}

/* ------------------------------------------------------------------ */
/* Visual EQ (interactive 3-band graph)                                */
/* ------------------------------------------------------------------ */

const VEQ_W = 310;
const VEQ_H = 148;
const VEQ_L = 9;
const VEQ_R = 9;
const VEQ_T = 10;
const VEQ_B = 22;
const VEQ_PW = VEQ_W - VEQ_L - VEQ_R;
const VEQ_PH = VEQ_H - VEQ_T - VEQ_B;
const VEQ_DB = 18;
const VEQ_BAND_COLORS = ['#ff6b52', '#4aa8ff', '#3ddc97'];
const VEQ_GAIN_TYPES = new Set(['peaking', 'lowshelf', 'highshelf']);
const VEQ_WIDTH_TYPES = new Set(['peaking', 'bandpass', 'notch']);
const VEQ_FREQ_GRID = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const VEQ_FREQ_LABELS = [[100, '100'], [1000, '1k'], [10000, '10k']];

const veqX = (f) => VEQ_L + (Math.log10(Math.min(20000, Math.max(20, f)) / 20) / Math.log10(1000)) * VEQ_PW;
const veqY = (db) => VEQ_T + (1 - (Math.min(VEQ_DB, Math.max(-VEQ_DB, db)) + VEQ_DB) / (2 * VEQ_DB)) * VEQ_PH;
const veqF = (x) => 20 * Math.pow(1000, Math.min(1, Math.max(0, (x - VEQ_L) / VEQ_PW)));
const veqDb = (y) => ((1 - Math.min(1, Math.max(0, (y - VEQ_T) / VEQ_PH))) * 2 * VEQ_DB) - VEQ_DB;

function veqQ(type, bw) {
  const b = Math.min(1, Math.max(0, Number(bw) || 0));
  if (type === 'peaking') return 0.3 + b * 7;
  if (type === 'lowshelf' || type === 'highshelf') return 0.707;
  return 0.5 + b * 9;
}

function bqMag(type, f0, Q, gainDb, f, sr = 48000) {
  const w0 = (2 * Math.PI * Math.min(sr * 0.48, Math.max(10, f0))) / sr;
  const cw = Math.cos(w0), sw = Math.sin(w0);
  const usesGain = type === 'peaking' || type === 'lowshelf' || type === 'highshelf';
  const A = Math.pow(10, (usesGain ? gainDb : 0) / 40);
  const alpha = sw / (2 * Math.max(0.03, Q));
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
  else if (type === 'highpass') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
  else if (type === 'bandpass') { b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
  else if (type === 'notch') { b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
  else if (type === 'allpass') { b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; }
  else if (type === 'lowshelf') {
    const sA = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) - (A - 1) * cw + sA); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sA);
    a0 = (A + 1) + (A - 1) * cw + sA; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sA;
  } else if (type === 'highshelf') {
    const sA = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) + (A - 1) * cw + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sA);
    a0 = (A + 1) - (A - 1) * cw + sA; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sA;
  } else {
    b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
  }
  const w = (2 * Math.PI * Math.min(sr * 0.49, Math.max(5, f))) / sr;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return Math.sqrt((nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di));
}

function veqRoundFreq(v) {
  const x = Math.min(20000, Math.max(20, v));
  if (x < 100) return Math.round(x);
  if (x < 1000) return Math.round(x / 5) * 5;
  if (x < 10000) return Math.round(x / 50) * 50;
  return Math.min(20000, Math.round(x / 100) * 100);
}

export function VisualEqControl({ effectDef, params, onChange, normalize, disabled }) {
  const [sel, setSel] = useState(0);
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const bands = [0, 1, 2].map((i) => ({
    active: params[`filter${i}Active`] === 'true' || params[`filter${i}Active`] === true,
    type: params[`filter${i}Type`],
    freq: Number(params[`filter${i}Freq`]),
    gain: Number(params[`filter${i}Gain`]),
    bw: Number(params[`filter${i}Bandwidth`]),
    q: veqQ(params[`filter${i}Type`], params[`filter${i}Bandwidth`]),
  }));

  const curves = useMemo(() => {
    const N = 110;
    const freqs = [];
    for (let i = 0; i < N; i++) freqs.push(20 * Math.pow(1000, i / (N - 1)));
    const sum = new Array(N).fill(0);
    const perBand = [0, 1, 2].map((bi) => {
      const b = bands[bi];
      if (!b.active) return new Array(N).fill(0);
      const out = freqs.map((f, j) => {
        const m = bqMag(b.type, b.freq, b.q, b.gain, f);
        const db = 20 * Math.log10(Math.max(1e-6, m));
        sum[j] += db;
        return db;
      });
      return out;
    });
    const toPath = (arr) => arr.map((db, i) => `${i === 0 ? 'M' : 'L'} ${veqX(freqs[i]).toFixed(2)} ${veqY(db).toFixed(2)}`).join(' ');
    return { perBand: perBand.map(toPath), sum: toPath(sum) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const applyBand = (i, patch) => {
    for (const [k, v] of Object.entries(patch)) onChange(`filter${i}${k}`, v);
  };

  const localPoint = (e) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * VEQ_W, ((e.clientY - r.top) / r.height) * VEQ_H];
  };
  const pickBand = (px, py) => {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < 3; i++) {
      const b = bands[i];
      const hy = veqY(VEQ_GAIN_TYPES.has(b.type) ? b.gain : 0);
      const d = Math.hypot(veqX(b.freq) - px, (hy - py) * 1.1);
      if (d < bestD) { bestD = d; best = i; }
    }
    return { index: best, dist: bestD };
  };
  const dragBand = (i, px, py) => {
    const b = bands[i];
    if (!b.active) return;
    if (disabled) return;
    const prevF = veqX(b.freq);
    if (Math.abs(px - prevF) >= 0.4) {
      const f = veqRoundFreq(veqF(px));
      if (f !== b.freq) onChange(`filter${i}Freq`, normalize === undefined ? f : f);
    }
    if (VEQ_GAIN_TYPES.has(b.type)) {
      const g = Math.round(veqDb(py) * 2) / 2;
      const gc = Math.min(15, Math.max(-15, g));
      if (gc !== b.gain) onChange(`filter${i}Gain`, gc);
    }
  };

  const onGraphDown = (e) => {
    if (disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const pt = localPoint(e);
    if (!pt) return;
    const [px, py] = pt;
    if (px < VEQ_L || px > VEQ_W - VEQ_R) return;
    const { index, dist } = pickBand(px, py);
    if (index < 0) return;
    setSel(index);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
    dragRef.current = { band: index };
    if (dist <= 30) dragBand(index, px, py);
  };
  const onGraphMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    const pt = localPoint(e);
    if (!pt) return;
    dragBand(d.band, pt[0], pt[1]);
  };
  const onGraphUp = (e) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };

  const selDef = (key) => effectDef.params.find((d) => d.slug === `filter${sel}${key}`);
  const cur = bands[sel];
  const showGain = VEQ_GAIN_TYPES.has(cur.type);
  const showWidth = VEQ_WIDTH_TYPES.has(cur.type);

  return (
    <div className={`fxveq ${disabled ? 'is-disabled' : ''}`}>
      <div className="fxveq-graph">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VEQ_W} ${VEQ_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="EQ response curve — drag a band handle to change its frequency and gain"
          onPointerDown={onGraphDown}
          onPointerMove={onGraphMove}
          onPointerUp={onGraphUp}
          onPointerCancel={onGraphUp}
        >
          <rect x={VEQ_L} y={VEQ_T} width={VEQ_PW} height={VEQ_PH} rx="6" className="fxveq-bg" />
          {[-12, -6, 6, 12].map((db) => (
            <line key={db} x1={VEQ_L} x2={VEQ_W - VEQ_R} y1={veqY(db)} y2={veqY(db)} className="fxveq-grid" strokeDasharray="2 4" />
          ))}
          <line x1={VEQ_L} x2={VEQ_W - VEQ_R} y1={veqY(0)} y2={veqY(0)} className="fxveq-zero" />
          {VEQ_FREQ_GRID.map((f) => (
            <line key={f} x1={veqX(f)} x2={veqX(f)} y1={VEQ_T} y2={VEQ_T + VEQ_PH} className="fxveq-grid" strokeDasharray="2 4" />
          ))}
          {[0, 1, 2].map((i) => (
            bands[i].active && (
              <path key={i} d={curves.perBand[i]} className="fxveq-bandcurve" style={{ stroke: VEQ_BAND_COLORS[i] }} fill="none" />
            )
          ))}
          <path d={curves.sum} className="fxveq-sum" fill="none" />
          {VEQ_FREQ_LABELS.map(([f, l]) => (
            <text key={f} x={veqX(f)} y={VEQ_H - 6} textAnchor="middle" className="fxveq-axis">{l}</text>
          ))}
          <text x={VEQ_L + 4} y={VEQ_T + 11} className="fxveq-axis">{`+${VEQ_DB} dB`}</text>
          <text x={VEQ_L + 4} y={VEQ_T + VEQ_PH - 4} className="fxveq-axis">{`-${VEQ_DB} dB`}</text>
          {[0, 1, 2].map((i) => {
            const b = bands[i];
            const hy = veqY(VEQ_GAIN_TYPES.has(b.type) ? b.gain : 0);
            const hx = veqX(b.freq);
            return (
              <g key={i} className={`fxveq-handle ${b.active ? 'is-on' : 'is-off'} ${sel === i ? 'is-sel' : ''}`} style={{ '--hcol': VEQ_BAND_COLORS[i] }}>
                {sel === i && b.active && <line x1={hx} x2={hx} y1={VEQ_T} y2={VEQ_T + VEQ_PH} className="fxveq-sel-line" />}
                <circle cx={hx} cy={hy} r={sel === i ? 8 : 6.5} className="fxveq-handle-dot" />
                <text x={hx} y={hy + 3.2} textAnchor="middle" className="fxveq-handle-num">{i + 1}</text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="fxveq-bandrow">
        <div className="fxveq-bandtabs" role="tablist" aria-label="EQ band">
          {[0, 1, 2].map((i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={sel === i}
              className={`fxveq-bandtab ${sel === i ? 'active' : ''} ${bands[i].active ? 'is-on' : 'is-off'}`}
              style={{ '--hcol': VEQ_BAND_COLORS[i] }}
              onClick={() => setSel(i)}
              title={`Edit band ${i + 1}`}
            >
              <i aria-hidden="true" />{`Band ${i + 1}`}
            </button>
          ))}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={cur.active}
          aria-label={`Band ${sel + 1} on or off`}
          className={`fxveq-power ${cur.active ? 'on' : ''}`}
          disabled={disabled}
          onClick={() => onChange(`filter${sel}Active`, cur.active ? 'false' : 'true')}
          title={cur.active ? 'Turn this band off' : 'Turn this band on'}
        >{cur.active ? 'On' : 'Off'}</button>
      </div>

      <div className="fxveq-controls">
        <div className="fxveq-type">
          <FxSelect
            def={selDef('Type')} value={cur.type} label={`Band ${sel + 1} type`}
            onChange={(v) => applyBand(sel, { Type: v })} disabled={disabled || !cur.active}
          />
        </div>
        <FxKnob
          def={selDef('Freq')} value={cur.freq} onChange={(v) => onChange(`filter${sel}Freq`, v)} normalize={normalize}
          disabled={disabled || !cur.active} label="Frequency" size={46}
        />
        {showGain && (
          <FxKnob
            def={selDef('Gain')} value={cur.gain} onChange={(v) => onChange(`filter${sel}Gain`, v)} normalize={normalize}
            disabled={disabled || !cur.active} label="Gain" size={46}
          />
        )}
        {showWidth && (
          <FxKnob
            def={selDef('Bandwidth')} value={cur.bw} onChange={(v) => onChange(`filter${sel}Bandwidth`, v)} normalize={normalize}
            disabled={disabled || !cur.active} label="Width" size={46} hideValue
          />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Multi-Band Compressor (4 bands + crossovers)                        */
/* ------------------------------------------------------------------ */

const MBC_BAND_KNOBS = [
  ['threshold', 'Thr'], ['ratio', 'Ratio'], ['attack', 'Atk'], ['release', 'Rel'], ['makeupGain', 'Gain'],
];

export function MultiBandCompControl({ effectDef, params, onChange, normalize, disabled }) {
  const defOf = (slug) => effectDef.params.find((d) => d.slug === slug);
  const xo = [Number(params.crossover0), Number(params.crossover1), Number(params.crossover2)];
  const ranges = [
    `< ${shortFreq(xo[0])} Hz`,
    `${shortFreq(xo[0])}–${shortFreq(xo[1])}`,
    `${shortFreq(xo[1])}–${shortFreq(xo[2])}`,
    `> ${shortFreq(xo[2])} Hz`,
  ];
  return (
    <div className={`fxmbc ${disabled ? 'is-disabled' : ''}`}>
      <div className="fxmbc-bands">
        {[0, 1, 2, 3].map((b) => {
          const solo = Boolean(params[`band${b}_solo`]);
          return (
            <div key={b} className={`fxmbc-band ${solo ? 'is-solo' : ''}`}>
              <div className="fxmbc-band-head">
                <span className="fxmbc-band-name">Band {b + 1}<small>{ranges[b]}</small></span>
                <button
                  type="button"
                  className={`fxmbc-solo ${solo ? 'on' : ''}`}
                  aria-pressed={solo}
                  aria-label={`Solo band ${b + 1}`}
                  title={solo ? `Stop soloing band ${b + 1}` : `Solo band ${b + 1}`}
                  disabled={disabled}
                  onClick={() => onChange(`band${b}_solo`, !solo)}
                >S</button>
              </div>
              <div className="fxmbc-band-knobs">
                {MBC_BAND_KNOBS.map(([key, label]) => {
                  const slug = `band${b}_${key}`;
                  const def = defOf(slug);
                  if (!def) return null;
                  return (
                    <FxKnob
                      key={slug} def={def} value={params[slug]} onChange={(v) => onChange(slug, v)}
                      normalize={normalize} disabled={disabled} label={label} size={38} compact hideValue
                    />
                  );
                })}
              </div>
              <span className="fxmbc-band-hint">T · R · A · Rel · Gain</span>
            </div>
          );
        })}
      </div>
      <div className="fxmbc-util">
        {[['main_inputGain', 'Input', 42], ['main_outputGain', 'Output', 42], ['crossover0', 'X-over 1', 42], ['crossover1', 'X-over 2', 42], ['crossover2', 'X-over 3', 42]].map(([slug, label, size]) => {
          const def = defOf(slug);
          if (!def) return null;
          return (
            <FxKnob
              key={slug} def={def} value={params[slug]} onChange={(v) => onChange(slug, v)}
              normalize={normalize} disabled={disabled} label={label} size={size}
            />
          );
        })}
      </div>
    </div>
  );
}
