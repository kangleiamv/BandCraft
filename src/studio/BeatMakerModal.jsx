import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, Plus, RotateCcw, Sparkles, Trash2, Upload, X } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { getAudioContext, resumeAudio, decodeBlob } from './audio.js';
import {
  KITS, MAX_SWING, ROWS, ROOTS, SUBDIVISIONS, buildPattern, clampSwing, clearPattern, getKit,
  patternHitCount, patternStepsPerBar, patternTotalSteps, renderPattern, resizePattern, toggleStep,
} from './beatmaker.js';

const BARS = [1, 2, 4];

export default function BeatMakerModal({ open, onClose, bpm, onAdd }) {
  const [kitId, setKitId] = useState('boombap');
  const [pattern, setPattern] = useState(() => buildPattern('boombap', 1, 'C'));
  const [samples, setSamples] = useState({});
  const [sampleNames, setSampleNames] = useState({});
  const [sampleBusy, setSampleBusy] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const previewRef = useRef(null);
  const aliveRef = useRef(true);
  const fileRefs = useRef({});
  const samplesRef = useRef({});
  samplesRef.current = samples;
  const sampleNamesRef = useRef({});
  sampleNamesRef.current = sampleNames;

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
  const grid = SUBDIVISIONS.find((s) => s.id === (pattern.grid || '16')) || SUBDIVISIONS[0];
  const totalSteps = patternTotalSteps(pattern);
  const stepsPerBar = patternStepsPerBar(pattern);
  const hits = patternHitCount(pattern);
  const busy = rendering || adding || Boolean(sampleBusy);
  const swingLocked = grid.stepsPerBeat % 2 !== 0;

  const pushPattern = (updater) => {
    setPattern((p) => {
      const next = typeof updater === 'function' ? updater(p) : updater;
      return next;
    });
  };

  const withSamplesMeta = (next) => {
    const names = sampleNamesRef.current;
    const keys = Object.keys(names).filter((k) => names[k]);
    if (keys.length) next.samples = Object.fromEntries(keys.map((k) => [k, names[k]]));
    else delete next.samples;
    return next;
  };

  const changeKit = (nextId) => {
    if (busy) return;
    stopPreview();
    setKitId(nextId);
    setPattern((p) => withSamplesMeta(buildPattern(nextId, p.bars, p.key, { grid: p.grid || '16', swing: p.swing, samples: sampleNamesRef.current })));
    setError('');
  };

  const changeBars = (nextBars) => {
    if (busy || nextBars === pattern.bars) return;
    stopPreview();
    pushPattern((p) => resizePattern(p, nextBars, p.grid || '16'));
  };

  const changeKey = (key) => {
    if (busy) return;
    stopPreview();
    pushPattern((p) => ({ ...p, key }));
  };

  const changeGrid = (nextGrid) => {
    if (busy || nextGrid === (pattern.grid || '16')) return;
    stopPreview();
    pushPattern((p) => resizePattern(p, p.bars, nextGrid));
  };

  const changeSwing = (value) => {
    if (busy) return;
    stopPreview();
    pushPattern((p) => ({ ...p, swing: clampSwing(value, p.grid || '16') }));
  };

  const onToggleStep = (rowId, step) => {
    if (busy) return;
    stopPreview();
    pushPattern((p) => toggleStep(p, rowId, step));
  };

  const onClearRow = (rowId) => {
    if (busy) return;
    stopPreview();
    pushPattern((p) => ({ ...p, rows: { ...p.rows, [rowId]: new Array(patternTotalSteps(p)).fill(false) } }));
  };

  const onClearAll = () => {
    if (busy) return;
    stopPreview();
    pushPattern((p) => clearPattern(p));
  };

  const pickSample = (rowId) => {
    if (busy) return;
    fileRefs.current[rowId]?.click();
  };

  const onSamplePicked = async (rowId, e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    stopPreview();
    setSampleBusy(rowId);
    setError('');
    try {
      await resumeAudio().catch(() => {});
      const buffer = await decodeBlob(file);
      if (!aliveRef.current) return;
      if (!buffer || !buffer.length) throw new Error('That file had no audio in it.');
      const name = String(file.name || 'sample').slice(0, 60);
      const names = { ...sampleNamesRef.current, [rowId]: name };
      sampleNamesRef.current = names;
      setSamples((prev) => ({ ...prev, [rowId]: buffer }));
      setSampleNames(names);
      setPattern((p) => ({ ...p, samples: { ...names } }));
    } catch (err) {
      setError(err?.message ? `Could not decode “${file.name}”: ${err.message}` : 'Could not decode that sample.');
    } finally {
      if (aliveRef.current) setSampleBusy('');
    }
  };

  const clearSample = (rowId) => {
    if (busy) return;
    stopPreview();
    const names = { ...sampleNamesRef.current };
    delete names[rowId];
    sampleNamesRef.current = names;
    setSamples((prev) => { const next = { ...prev }; delete next[rowId]; return next; });
    setSampleNames(names);
    setPattern((p) => {
      const copy = { ...p };
      if (Object.keys(names).length) copy.samples = { ...names }; else delete copy.samples;
      return copy;
    });
  };

  const togglePreview = async () => {
    if (adding || sampleBusy) return;
    if (previewing) { stopPreview(); return; }
    setRendering(true);
    setError('');
    try {
      await resumeAudio();
      const buffer = await renderPattern(pattern, bpm, { samples: samplesRef.current });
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
      const buffer = await renderPattern(pattern, bpm, { samples: samplesRef.current });
      await onAdd({
        pattern: {
          ...pattern,
          rows: Object.fromEntries(Object.entries(pattern.rows).map(([k, v]) => [k, [...v]])),
          samples: { ...sampleNamesRef.current },
        },
        buffer,
      });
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
        <strong>{hits}</strong> active hit{hits === 1 ? '' : 's'} · {pattern.bars} bar{pattern.bars === 1 ? '' : 's'} · {grid.label}{swingLocked ? '' : ` · ${pattern.swing || 0}% swing`} at {bpm} BPM
      </div>
      <div className="bm-foot-actions">
        <button type="button" className="btn btn-outline-dark" onClick={togglePreview} disabled={adding || hits === 0 || Boolean(sampleBusy)}>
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
      subtitle="Program a groove on the grid. Every hit is synthesized — or your own samples — and rendered to real audio."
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
            <span className="bm-label">Grid</span>
            <div className="bm-seg" role="group" aria-label="Step grid subdivision">
              {SUBDIVISIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={grid.id === s.id ? 'active' : ''}
                  onClick={() => changeGrid(s.id)}
                  disabled={busy}
                  title={s.name}
                >{s.label}</button>
              ))}
            </div>
          </div>
          <div className="bm-choice">
            <span className="bm-label">Key</span>
            <select className="bm-select" value={pattern.key} onChange={(e) => changeKey(e.target.value)} disabled={busy} aria-label="Musical key">
              {ROOTS.map((r) => <option key={r.id} value={r.id}>{r.id} minor</option>)}
            </select>
          </div>
          <label className={`bm-choice bm-swing-choice ${swingLocked ? 'is-disabled' : ''}`} title={swingLocked ? 'Triplet grids divide the beat in three — swing applies to 1/8 and 1/16 grids.' : 'Delay every second step for a shuffled feel'}>
            <span className="bm-label">Swing <em>{swingLocked ? '—' : `${pattern.swing || 0}%`}</em></span>
            <input
              type="range"
              min="0"
              max={MAX_SWING}
              step="5"
              value={swingLocked ? 0 : (pattern.swing || 0)}
              onChange={(e) => changeSwing(Number(e.target.value))}
              disabled={busy || swingLocked}
              aria-label="Swing amount"
            />
          </label>
          <div className="bm-choice bm-tempo">
            <span className="bm-label">Tempo</span>
            <span className="bm-tempo-val">{bpm} <small>BPM</small></span>
          </div>
          <button type="button" className="bm-clear-btn" onClick={onClearAll} disabled={busy || hits === 0}>
            <Trash2 size={14} /> Clear grid
          </button>
        </div>
        <p className="bm-kit-blurb">
          <Sparkles size={14} />
          <span><strong>{kit.name}:</strong> {kit.blurb} Tap steps to toggle notes. Each bar has {stepsPerBar} {grid.label} steps.{' '}
          Use the <Upload size={11} /> button on a row to replace that voice with your own sample — it stays in this browser session until you add the beat.</span>
        </p>
      </div>

      <div className="bm-grid-scroll" aria-label="Step sequencer grid">
        <div className="bm-grid" style={{ '--total-steps': totalSteps }}>
          <div className="bm-row bm-step-header">
            <div className="bm-row-label bm-corner">Steps</div>
            <div className="bm-steps">
              {Array.from({ length: totalSteps }, (_, i) => {
                const inBar = i % stepsPerBar;
                const onBeat = inBar % grid.stepsPerBeat === 0;
                const onBar = inBar === 0;
                return (
                  <div
                    key={i}
                    className={`bm-step-num ${onBeat ? 'beat' : ''} ${onBar ? 'bar' : ''}`}
                    aria-hidden="true"
                  >
                    {onBar ? `${Math.floor(i / stepsPerBar) + 1}.1` : onBeat ? `${Math.floor(inBar / grid.stepsPerBeat) + 1}` : '·'}
                  </div>
                );
              })}
            </div>
          </div>
          {ROWS.map((row) => {
            const steps = pattern.rows[row.id] || [];
            const rowOn = steps.filter(Boolean).length;
            const sampleName = sampleNames[row.id];
            const sampleLoading = sampleBusy === row.id;
            return (
              <div className="bm-row" key={row.id}>
                <div className="bm-row-label" style={{ '--rc': row.color }}>
                  <span className="bm-row-dot" />
                  <div className="bm-row-title">
                    <strong>{row.name}</strong>
                    <small title={sampleName || undefined}>{sampleName ? `Sample · ${sampleName}` : `${row.group} · ${rowOn}`}</small>
                  </div>
                  <button
                    type="button"
                    className={`bm-row-sample ${sampleName ? 'is-loaded' : ''}`}
                    onClick={() => (sampleName ? clearSample(row.id) : pickSample(row.id))}
                    disabled={busy && !sampleLoading}
                    aria-label={sampleName ? `Remove custom sample from ${row.name}` : `Upload a custom sample for ${row.name}`}
                    title={sampleName ? `Custom sample: ${sampleName} — click to remove` : 'Replace this voice with your own sample'}
                  >
                    {sampleLoading ? <Loader2 size={12} className="spin" /> : sampleName ? <RotateCcw size={12} /> : <Upload size={12} />}
                  </button>
                  <input
                    ref={(el) => { fileRefs.current[row.id] = el; }}
                    type="file"
                    accept="audio/*"
                    className="st-file-input"
                    onChange={(e) => onSamplePicked(row.id, e)}
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                  <button type="button" className="bm-row-clear" onClick={() => onClearRow(row.id)} disabled={busy || rowOn === 0} aria-label={`Clear ${row.name}`} title={`Clear ${row.name}`}>
                    <X size={13} />
                  </button>
                </div>
                <div className="bm-steps" role="group" aria-label={`${row.name} steps`}>
                  {Array.from({ length: totalSteps }, (_, i) => {
                    const on = Boolean(steps[i]);
                    const inBar = i % stepsPerBar;
                    return (
                      <button
                        key={i}
                        type="button"
                        className={`bm-step ${on ? 'on' : ''} ${inBar % grid.stepsPerBeat === 0 ? 'beat' : ''} ${inBar === 0 ? 'bar' : ''}`}
                        style={{ '--rc': row.color }}
                        onClick={() => onToggleStep(row.id, i)}
                        disabled={busy}
                        aria-label={`${row.name} step ${i + 1}`}
                        aria-pressed={on}
                      >
                        <span />
                      </button>
                    );
                  })}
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
