import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, Plus, Sparkles, Trash2, X } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { getAudioContext, resumeAudio } from './audio.js';
import {
  KITS, ROWS, ROOTS, buildPattern, clearPattern, getKit, patternHitCount, renderPattern, toggleStep,
} from './beatmaker.js';

const BARS = [1, 2, 4];

export default function BeatMakerModal({ open, onClose, bpm, onAdd }) {
  const [kitId, setKitId] = useState('boombap');
  const [pattern, setPattern] = useState(() => buildPattern('boombap', 1, 'C'));
  const [previewing, setPreviewing] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const previewRef = useRef(null);
  const aliveRef = useRef(true);

  const stopPreview = useCallback(() => {
    const cur = previewRef.current;
    previewRef.current = null;
    if (cur) {
      try { cur.onended = null; cur.stop(); } catch { /* already stopped */ }
      try { cur.disconnect(); } catch { /* already disconnected */ }
    }
    setPreviewing(false);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      const cur = previewRef.current;
      previewRef.current = null;
      if (cur) { try { cur.onended = null; cur.stop(); } catch { /* noop */ } }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      stopPreview();
      setRendering(false);
      setAdding(false);
      setError('');
    }
  }, [open, stopPreview]);

  if (!open) return null;

  const kit = getKit(kitId);
  const totalSteps = pattern.bars * 16;
  const hits = patternHitCount(pattern);
  const busy = rendering || adding;

  const changeKit = (nextId) => {
    if (busy) return;
    stopPreview();
    setKitId(nextId);
    setPattern(buildPattern(nextId, pattern.bars, pattern.key));
    setError('');
  };

  const changeBars = (nextBars) => {
    if (busy || nextBars === pattern.bars) return;
    stopPreview();
    setPattern((p) => {
      const oldTotal = p.bars * 16;
      const nextTotal = nextBars * 16;
      const rows = {};
      for (const row of ROWS) {
        const prev = p.rows[row.id] || [];
        const arr = new Array(nextTotal).fill(false);
        for (let i = 0; i < nextTotal; i++) {
          if (i < oldTotal) arr[i] = Boolean(prev[i]);
          else arr[i] = Boolean(prev[i % 16]);
        }
        rows[row.id] = arr;
      }
      return { ...p, bars: nextBars, rows };
    });
  };

  const changeKey = (key) => {
    if (busy) return;
    stopPreview();
    setPattern((p) => ({ ...p, key }));
  };

  const onToggleStep = (rowId, step) => {
    if (busy) return;
    stopPreview();
    setPattern((p) => toggleStep(p, rowId, step));
  };

  const onClearRow = (rowId) => {
    if (busy) return;
    stopPreview();
    setPattern((p) => ({ ...p, rows: { ...p.rows, [rowId]: new Array(p.bars * 16).fill(false) } }));
  };

  const onClearAll = () => {
    if (busy) return;
    stopPreview();
    setPattern((p) => clearPattern(p));
  };

  const togglePreview = async () => {
    if (adding) return;
    if (previewing) { stopPreview(); return; }
    setRendering(true);
    setError('');
    try {
      await resumeAudio();
      const buffer = await renderPattern(pattern, bpm);
      if (!aliveRef.current) return;
      const ctx = getAudioContext();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      previewRef.current = src;
      src.onended = () => {
        if (previewRef.current === src) {
          previewRef.current = null;
          setPreviewing(false);
        }
      };
      src.start();
      setPreviewing(true);
    } catch (err) {
      setError(err.message || 'Could not preview this pattern.');
    } finally {
      if (aliveRef.current) setRendering(false);
    }
  };

  const handleAdd = async () => {
    if (busy) return;
    stopPreview();
    setAdding(true);
    setError('');
    try {
      const buffer = await renderPattern(pattern, bpm);
      await onAdd({ pattern: { ...pattern, rows: Object.fromEntries(Object.entries(pattern.rows).map(([k, v]) => [k, [...v]])) }, buffer });
      if (aliveRef.current) onClose?.();
    } catch (err) {
      setError(err.message || 'Could not add this beat to your project.');
    } finally {
      if (aliveRef.current) setAdding(false);
    }
  };

  const footer = (
    <div className="bm-foot">
      <div className="bm-foot-info">
        <strong>{hits}</strong> active hit{hits === 1 ? '' : 's'} · {pattern.bars} bar{pattern.bars === 1 ? '' : 's'} at {bpm} BPM
      </div>
      <div className="bm-foot-actions">
        <button type="button" className="btn btn-outline-dark" onClick={togglePreview} disabled={adding || hits === 0}>
          {rendering ? <Loader2 size={16} className="spin" /> : previewing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          {rendering ? 'Rendering…' : previewing ? 'Stop preview' : 'Preview'}
        </button>
        <button type="button" className="btn btn-red" onClick={handleAdd} disabled={busy || hits === 0}>
          {adding ? <Loader2 size={16} className="spin" /> : <Plus size={17} />}
          {adding ? 'Rendering audio…' : 'Add to project'}
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={() => { if (!adding) { stopPreview(); onClose?.(); } }}
      title="Beat Maker"
      subtitle="Program a groove on the grid. Every hit is synthesized and rendered to real audio."
      size="xl"
      dark
      className="beatmaker-modal"
      footer={footer}
    >
      <div className="bm-controls">
        <div className="bm-kit-row" role="group" aria-label="Groove presets">
          <span className="bm-label">Groove</span>
          <div className="bm-kits">
            {KITS.map((k) => (
              <button
                key={k.id}
                type="button"
                className={`bm-kit ${kitId === k.id ? 'active' : ''}`}
                style={{ '--kc': k.accent }}
                onClick={() => changeKit(k.id)}
                disabled={busy}
                title={k.blurb}
              >
                <span className="bm-kit-dot" />
                <span>{k.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="bm-choice-row">
          <div className="bm-choice">
            <span className="bm-label">Bars</span>
            <div className="bm-seg">
              {BARS.map((b) => (
                <button key={b} type="button" className={pattern.bars === b ? 'active' : ''} onClick={() => changeBars(b)} disabled={busy}>{b}</button>
              ))}
            </div>
          </div>
          <div className="bm-choice">
            <span className="bm-label">Key</span>
            <select className="bm-select" value={pattern.key} onChange={(e) => changeKey(e.target.value)} disabled={busy} aria-label="Musical key">
              {ROOTS.map((r) => <option key={r.id} value={r.id}>{r.id} minor</option>)}
            </select>
          </div>
          <div className="bm-choice bm-tempo">
            <span className="bm-label">Tempo</span>
            <span className="bm-tempo-val">{bpm} <small>BPM</small></span>
          </div>
          <button type="button" className="bm-clear-btn" onClick={onClearAll} disabled={busy || hits === 0}>
            <Trash2 size={14} /> Clear grid
          </button>
        </div>
        <p className="bm-kit-blurb"><Sparkles size={14} /> <strong>{kit.name}:</strong> {kit.blurb} Tap steps to toggle notes. Each bar is 16 sixteenth-note steps.</p>
      </div>

      <div className="bm-grid-scroll" aria-label="Step sequencer grid">
        <div className="bm-grid" style={{ '--total-steps': totalSteps }}>
          <div className="bm-row bm-step-header">
            <div className="bm-row-label bm-corner">Steps</div>
            <div className="bm-steps">
              {Array.from({ length: totalSteps }, (_, i) => (
                <div
                  key={i}
                  className={`bm-step-num ${i % 4 === 0 ? 'beat' : ''} ${i % 16 === 0 ? 'bar' : ''}`}
                  aria-hidden="true"
                >
                  {i % 4 === 0 ? (i % 16 === 0 ? `${Math.floor(i / 16) + 1}.1` : `${(i % 16) / 4 + 1}`) : '·'}
                </div>
              ))}
            </div>
          </div>
          {ROWS.map((row) => {
            const steps = pattern.rows[row.id] || [];
            const rowOn = steps.filter(Boolean).length;
            return (
              <div className="bm-row" key={row.id}>
                <div className="bm-row-label" style={{ '--rc': row.color }}>
                  <span className="bm-row-dot" />
                  <div className="bm-row-title">
                    <strong>{row.name}</strong>
                    <small>{row.group} · {rowOn}</small>
                  </div>
                  <button type="button" className="bm-row-clear" onClick={() => onClearRow(row.id)} disabled={busy || rowOn === 0} aria-label={`Clear ${row.name}`} title={`Clear ${row.name}`}>
                    <X size={13} />
                  </button>
                </div>
                <div className="bm-steps" role="group" aria-label={`${row.name} steps`}>
                  {steps.map((on, i) => (
                    <button
                      key={i}
                      type="button"
                      className={`bm-step ${on ? 'on' : ''} ${i % 4 === 0 ? 'beat' : ''} ${i % 16 === 0 ? 'bar' : ''}`}
                      style={{ '--rc': row.color }}
                      onClick={() => onToggleStep(row.id, i)}
                      disabled={busy}
                      aria-label={`${row.name} step ${i + 1}`}
                      aria-pressed={on}
                    >
                      <span />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {error && <div className="form-error bm-error" role="alert">{error}</div>}
    </Modal>
  );
}
