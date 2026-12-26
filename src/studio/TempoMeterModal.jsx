import React, { useEffect, useState } from 'react';
import { Clock3, Gauge, Plus, Trash2 } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import {
  COMMON_TIME_SIGNATURES, MAX_BPM, MAX_TEMPO_POINTS, MIN_BPM, TIME_SIGNATURE_DENS,
  barBeatAtTime, formatTimeSignature, normalizeTimeSignature, tempoSegments,
} from './tempo.js';
import { useI18n } from './I18nContext.jsx';

/**
 * Tempo & Meter editor: base BPM, time signature and a real tempo map.
 * Every tempo change (instant or gradual ramp) is persisted in doc.tempoMap and
 * applied by the scheduler, metronome and mixdown.
 */
export default function TempoMeterModal({ open, onClose, doc, playhead = 0, onSetTimeSignature, onSetTempoPoint, onUpdateTempoPoint, onRemoveTempoPoint }) {
  const { tr } = useI18n();
  const [bpmDraft, setBpmDraft] = useState(String(doc?.bpm || 92));
  const [pointBpm, setPointBpm] = useState('120');
  const [pointTime, setPointTime] = useState('0');
  const [pointGradual, setPointGradual] = useState(false);
  const [customNum, setCustomNum] = useState(4);
  const [customDen, setCustomDen] = useState(4);

  useEffect(() => { if (open) { setBpmDraft(String(doc?.bpm || 92)); setPointTime(String(Math.round((playhead + 1) * 100) / 100)); setPointBpm(String(doc?.bpm || 120)); } }, [open, doc?.bpm, playhead]);

  if (!open || !doc) return null;
  const sig = normalizeTimeSignature(doc.timeSignature);
  const tempoMap = doc.tempoMap || [];
  const segments = tempoSegments(doc);
  const bb = barBeatAtTime(doc, playhead);

  const commitBase = () => {
    const v = Math.round(Number(bpmDraft));
    if (Number.isFinite(v) && v >= MIN_BPM && v <= MAX_BPM) onSetTempoPoint?.(0, v, { gradual: false });
    else setBpmDraft(String(doc.bpm));
  };
  const addPoint = () => {
    const t = Math.max(0.05, Number(pointTime) || 0);
    const v = Math.round(Number(pointBpm));
    if (!Number.isFinite(v) || v < MIN_BPM || v > MAX_BPM) return;
    onSetTempoPoint?.(t, v, { gradual: pointGradual });
  };
  const presets = COMMON_TIME_SIGNATURES.map((s) => normalizeTimeSignature(s));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('tempo')}
      subtitle="Set the meter and program instant or gradual tempo changes on the timeline."
      size="lg"
      footer={<div className="st-modal-foot"><span className="st-hint">Bar {bb.bar} · Beat {bb.beat} at {formatTimeSignature(sig)} · {Math.round(bb.bpm)} BPM</span><button type="button" className="btn btn-dark" onClick={onClose}>{tr('close')}</button></div>}
    >
      <div className="tm-grid">
        <section className="tm-card">
          <h3><Gauge size={15} /> Base tempo</h3>
          <div className="tm-bpm-row">
            <button type="button" className="st-step-btn" onClick={() => { const v = Math.max(MIN_BPM, (Number(bpmDraft) || doc.bpm) - 1); setBpmDraft(String(v)); onSetTempoPoint?.(0, v, { gradual: false }); }} aria-label="Decrease BPM">−</button>
            <input
              className="tm-bpm-input"
              value={bpmDraft}
              inputMode="numeric"
              onChange={(e) => setBpmDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
              onBlur={commitBase}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              aria-label="Base BPM"
            />
            <button type="button" className="st-step-btn" onClick={() => { const v = Math.min(MAX_BPM, (Number(bpmDraft) || doc.bpm) + 1); setBpmDraft(String(v)); onSetTempoPoint?.(0, v, { gradual: false }); }} aria-label="Increase BPM">+</button>
            <span className="tm-unit">BPM</span>
          </div>
          <p className="st-hint">Loops and clips with “Follow tempo” stretch automatically whenever the tempo changes.</p>
        </section>

        <section className="tm-card">
          <h3><Clock3 size={15} /> Time signature</h3>
          <div className="tm-sigs" role="group" aria-label="Time signature presets">
            {presets.map((s) => {
              const label = formatTimeSignature(s);
              const on = s.num === sig.num && s.den === sig.den;
              return (
                <button
                  key={label}
                  type="button"
                  className={`tm-sig ${on ? 'is-on' : ''}`}
                  aria-pressed={on}
                  onClick={() => onSetTimeSignature?.(s.num, s.den)}
                >{label}</button>
              );
            })}
          </div>
          <div className="tm-custom">
            <span className="st-hint">Custom</span>
            <input type="number" min="1" max="16" value={customNum} onChange={(e) => setCustomNum(Math.max(1, Math.min(16, Number(e.target.value) || 4)))} aria-label="Beats per bar" />
            <span>/</span>
            <select value={customDen} onChange={(e) => setCustomDen(Number(e.target.value))} aria-label="Beat unit">
              {TIME_SIGNATURE_DENS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <button type="button" className="btn btn-sm btn-outline-dark" onClick={() => onSetTimeSignature?.(customNum, customDen)}>{tr('apply')}</button>
          </div>
        </section>

        <section className="tm-card tm-wide">
          <h3>Tempo map <span className="tm-count">{tempoMap.length}/{MAX_TEMPO_POINTS}</span></h3>
          <div className="tm-add-row">
            <label>Time (s)<input type="number" step="0.01" min="0.05" value={pointTime} onChange={(e) => setPointTime(e.target.value)} aria-label="Tempo change time in seconds" /></label>
            <label>BPM<input type="number" min={MIN_BPM} max={MAX_BPM} value={pointBpm} onChange={(e) => setPointBpm(e.target.value)} aria-label="Tempo change BPM" /></label>
            <label className="tm-check"><input type="checkbox" checked={pointGradual} onChange={(e) => setPointGradual(e.target.checked)} /> Gradual ramp</label>
            <button type="button" className="btn btn-red btn-sm" onClick={addPoint}><Plus size={14} /> Add at {Math.round(Number(pointTime) || 0)}s</button>
            <button type="button" className="btn btn-outline-dark btn-sm" onClick={() => { setPointTime(String(Math.round((playhead + 1) * 100) / 100)); setPointBpm(String(doc.bpm)); }}>Use playhead</button>
          </div>
          {tempoMap.length === 0 ? (
            <p className="st-hint">No tempo changes yet — the project plays at {doc.bpm} BPM from start to finish.</p>
          ) : (
            <div className="tm-list">
              {tempoMap.map((p) => {
                const active = playhead >= p.time && !(tempoMap.find((x) => x.time > p.time && x.time <= playhead));
                return (
                  <div key={p.id} className={`tm-row ${active ? 'is-active' : ''}`} data-tempo-id={p.id}>
                    <span className="tm-row-mark" aria-hidden="true">{p.gradual ? '↗' : '●'}</span>
                    <label>Time<input type="number" step="0.01" min="0.05" value={p.time} onChange={(e) => onUpdateTempoPoint?.(p.id, { time: Number(e.target.value) })} aria-label="Change time" /></label>
                    <label>BPM<input type="number" min={MIN_BPM} max={MAX_BPM} value={p.bpm} onChange={(e) => onUpdateTempoPoint?.(p.id, { bpm: Number(e.target.value) })} aria-label="Change BPM" /></label>
                    <label className="tm-check"><input type="checkbox" checked={Boolean(p.gradual)} onChange={(e) => onUpdateTempoPoint?.(p.id, { gradual: e.target.checked })} /> Gradual</label>
                    <button type="button" className="icon-btn danger-hover" onClick={() => onRemoveTempoPoint?.(p.id)} aria-label="Remove tempo change" title="Remove tempo change"><Trash2 size={15} /></button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="tm-segments">
            {segments.map((s, i) => (
              <span key={i} className="tm-seg" title={s.gradual ? 'Gradual ramp' : 'Constant tempo'}>
                {s.bpmStart !== s.bpmEnd ? `${Math.round(s.bpmStart)}→${Math.round(s.bpmEnd)} BPM` : `${Math.round(s.bpmStart)} BPM`} · from {s.start.toFixed(1)}s{s.end === Infinity ? ' onward' : ` to ${s.end.toFixed(1)}s`}
              </span>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  );
}
