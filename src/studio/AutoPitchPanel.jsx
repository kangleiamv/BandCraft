/**
 * BandCraft Studio — AutoPitch vocal effect panel.
 *
 * Per audio track: on/off, Level, 24 presets across 4 categories
 * (Essentials, Hip Hop, Hyperpop, Sci-Fi), Key + Scale (14 scales including a
 * 12-note Custom Scale), AutoKey detection from the track's audio, and an
 * Advanced section with pitch-correction Algorithm and Harmony Mix. Every
 * setting persists on the track and drives the real AutoPitch DSP chain in
 * playback, recording monitor and WAV mixdown.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveform, ChevronLeft, ChevronRight, Info, Mic2, Power, RotateCcw, Sparkles, Wand2, X,
} from 'lucide-react';
import {
  AUTOPITCH_ALGORITHMS, AUTOPITCH_CATEGORIES, AUTOPITCH_KEYS, AUTOPITCH_PRESETS,
  AUTOPITCH_PRESET_LIST, AUTOPITCH_SCALES, getAutoPitchPreset, getScale, normalizeAutoPitch,
  scalePitchClasses,
} from './autopitchCatalog.js';
import { NOTE_NAMES } from './instrumentsCatalog.js';

/* ------------------------------------------------------------------ */
/* Level knob                                                          */
/* ------------------------------------------------------------------ */

function ApKnob({ value, onChange, disabled, label, min = 0, max = 100, resetValue = 65 }) {
  const dragRef = useRef(null);
  const clamp = (v) => Math.max(min, Math.min(max, Math.round(v)));
  const norm = (value - min) / (max - min);
  const angle = -135 + Math.max(0, Math.min(1, norm)) * 270;

  const onPointerDown = (e) => {
    if (disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    dragRef.current = { y: e.clientY, value, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    const onMove = (ev) => {
      const d = dragRef.current;
      if (!d) return;
      const dy = d.y - ev.clientY;
      if (Math.abs(dy) > 1) d.moved = true;
      onChange(clamp(d.value + dy * (max - min) / 180));
    };
    const onUp = (ev) => {
      dragRef.current = null;
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      try { el.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  const onKeyDown = (e) => {
    if (disabled) return;
    const step = e.shiftKey ? 1 : 5;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(value + step)); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); onChange(clamp(value - step)); }
    else if (e.key === 'Home') { e.preventDefault(); onChange(min); }
    else if (e.key === 'End') { e.preventDefault(); onChange(max); }
  };

  const rad = (deg) => (deg - 90) * Math.PI / 180;
  const p0 = [50 + Math.cos(rad(-135)) * 39, 50 + Math.sin(rad(-135)) * 39];
  const p1 = [50 + Math.cos(rad(135)) * 39, 50 + Math.sin(rad(135)) * 39];
  const pv = [50 + Math.cos(rad(angle)) * 39, 50 + Math.sin(rad(angle)) * 39];
  const large = angle - (-135) > 180 ? 1 : 0;
  const ind = [50 + Math.cos(rad(angle)) * 13, 50 + Math.sin(rad(angle)) * 13];
  const ind2 = [50 + Math.cos(rad(angle)) * 33, 50 + Math.sin(rad(angle)) * 33];

  return (
    <div className={`ap-knob-wrap ${disabled ? 'is-disabled' : ''}`}>
      <div
        className="ap-knob"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value}%`}
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={() => { if (!disabled) onChange(resetValue); }}
        onWheel={(e) => { if (!disabled) { e.preventDefault(); onChange(clamp(value + (e.deltaY < 0 ? 3 : -3))); } }}
        title={`${label} — drag up/down, scroll or arrow keys · double-click to reset`}
      >
        <svg viewBox="0 0 100 100" width="108" height="108" aria-hidden="true" focusable="false">
          <path d={`M ${p0[0]} ${p0[1]} A 39 39 0 ${large} 1 ${p1[0]} ${p1[1]}`} className="ap-knob-track" fill="none" strokeLinecap="round" strokeWidth="6" />
          <path d={`M ${p0[0]} ${p0[1]} A 39 39 0 ${large} 1 ${pv[0]} ${pv[1]}`} className="ap-knob-arc" fill="none" strokeLinecap="round" strokeWidth="6" />
          <circle cx="50" cy="50" r="29" className="ap-knob-cap" />
          <line x1={ind[0]} y1={ind[1]} x2={ind2[0]} y2={ind2[1]} className="ap-knob-ind" strokeLinecap="round" strokeWidth="4" />
        </svg>
      </div>
      <strong className="ap-knob-val">{value}<em>{label === 'Level' ? '%' : ''}</em></strong>
      <span className="ap-knob-label">{label}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export default function AutoPitchPanel({
  open, onClose, tracks = [], selectedTrackId = null,
  onPickTrack, onSetAutoPitch, onDetectKey, onRecordWithAutoPitch,
}) {
  const [category, setCategory] = useState('essentials');
  const [advanced, setAdvanced] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const audioTracks = useMemo(() => tracks.filter((t) => t.type !== 'instrument'), [tracks]);
  const selectedIsAudio = audioTracks.some((t) => t.id === selectedTrackId);
  const track = selectedIsAudio ? audioTracks.find((t) => t.id === selectedTrackId) : audioTracks[0] || null;
  const config = useMemo(() => normalizeAutoPitch(track?.autopitch), [track?.autopitch]);
  const preset = getAutoPitchPreset(config.presetId);
  const scaleDef = getScale(config.scale);
  const pcs = useMemo(() => scalePitchClasses(config.key, config.scale, config.customNotes), [config.key, config.scale, config.customNotes]);
  const presetsInCategory = useMemo(() => AUTOPITCH_PRESET_LIST.filter((p) => p.category === category), [category]);

  // Open on the category of the active preset so the current sound is visible.
  useEffect(() => {
    if (!open) return;
    const p = AUTOPITCH_PRESETS[config.presetId];
    if (p) setCategory(p.category);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const patch = useCallback((p) => {
    if (!track) return;
    onSetAutoPitch?.(track.id, p);
  }, [onSetAutoPitch, track]);

  const pickPreset = (p) => {
    patch({ presetId: p.id, enabled: true });
  };

  const pickCategory = (id) => {
    setCategory(id);
    const current = AUTOPITCH_PRESETS[config.presetId];
    if (current && current.category !== id) {
      const first = AUTOPITCH_PRESET_LIST.find((p) => p.category === id);
      if (first) patch({ presetId: first.id, enabled: true });
    }
  };

  const toggleCustomNote = (pc) => {
    const has = config.customNotes.includes(pc);
    let next = has ? config.customNotes.filter((n) => n !== pc) : [...config.customNotes, pc];
    if (!next.length) next = [pc];
    next.sort((a, b) => a - b);
    patch({ scale: 'custom', customNotes: next });
  };

  const runDetect = async () => {
    if (!track || detecting) return;
    setDetecting(true);
    try {
      await onDetectKey?.(track.id);
    } finally {
      if (mountedRef.current) setDetecting(false);
    }
  };

  const selectTrack = (id) => { onPickTrack?.(id || null); };

  if (!open) return null;

  const noTracks = audioTracks.length === 0;
  const wrongTrack = !noTracks && !selectedIsAudio && selectedTrackId;

  return (
    <section className="ap-panel" role="region" aria-label="AutoPitch vocal effect">
      <header className="ap-top">
        <div className="ap-top-left">
          <span className="ap-logo" aria-hidden="true"><Wand2 size={15} /></span>
          <strong className="ap-title">AutoPitch</strong>
          <label className="ap-tracksel" title="Audio track with AutoPitch">
            <span className="ap-track-dot" style={{ background: track?.color || '#5b6472' }} aria-hidden="true" />
            <select
              aria-label="AutoPitch track"
              value={track?.id || ''}
              onChange={(e) => selectTrack(e.target.value)}
              disabled={noTracks}
            >
              {noTracks && <option value="">No audio tracks yet</option>}
              {audioTracks.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </label>
          {track && (
            <span className={`ap-status ${config.enabled ? 'is-on' : ''}`}>
              {config.enabled ? 'On' : 'Off'}
            </span>
          )}
        </div>
        <div className="ap-top-right">
          {track && (
            <button
              type="button"
              className={`ap-power ${config.enabled ? 'is-on' : ''}`}
              role="switch"
              aria-checked={config.enabled}
              aria-label={`AutoPitch ${config.enabled ? 'on' : 'off'} for ${track.name}`}
              onClick={() => patch({ enabled: !config.enabled })}
              title={config.enabled ? 'Bypass AutoPitch on this track' : 'Turn AutoPitch on for this track'}
            >
              <Power size={13} /><span>{config.enabled ? 'On' : 'Off'}</span>
            </button>
          )}
          <button type="button" className="ap-iconbtn" onClick={onClose} aria-label="Close AutoPitch" title="Close AutoPitch (Esc)">
            <X size={17} />
          </button>
        </div>
      </header>

      {noTracks ? (
        <div className="ap-empty">
          <span className="ap-empty-icon"><AudioWaveform size={24} /></span>
          <strong>Add an audio track to use AutoPitch</strong>
          <p>Record a vocal take or import an audio clip first — then AutoPitch tunes it to your key, adds harmonies and keeps everything in scale.</p>
        </div>
      ) : (
        <div className="ap-body">
          <aside className="ap-side">
            <div className="ap-side-block">
              <div className="ap-side-head">
                <span><Sparkles size={13} /> Preset</span>
                <em>{preset.name}</em>
              </div>
              <p className="ap-preset-desc">{preset.desc}</p>
            </div>

            <div className="ap-side-block ap-level-block">
              <ApKnob
                value={config.level}
                onChange={(v) => patch({ level: v })}
                disabled={!track}
                label="Level"
                resetValue={65}
              />
              <div className="ap-level-text">
                <strong>Effect Level</strong>
                <p>Blends the tuned vocal with your dry take. Higher values push AutoPitch forward in the mix.</p>
              </div>
            </div>

            <div className="ap-side-block">
              <div className="ap-side-head"><span>Presets</span><em>{AUTOPITCH_PRESET_LIST.length}</em></div>
              <div className="ap-cats" role="tablist" aria-label="AutoPitch preset categories">
                {AUTOPITCH_CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={category === c.id}
                    className={`ap-cat ${category === c.id ? 'is-on' : ''}`}
                    onClick={() => pickCategory(c.id)}
                  >{c.name}</button>
                ))}
              </div>
              <div className="ap-presets" role="listbox" aria-label={`${category} presets`}>
                {presetsInCategory.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="option"
                    aria-selected={config.presetId === p.id}
                    className={`ap-preset ${config.presetId === p.id ? 'is-on' : ''}`}
                    onClick={() => pickPreset(p)}
                    title={p.desc}
                  >
                    <span className="ap-preset-orb" aria-hidden="true" />
                    <span className="ap-preset-text">
                      <strong>{p.name}</strong>
                      <small>{p.layers?.length ? `${p.layers.length} harmony layer${p.layers.length === 1 ? '' : 's'}` : 'Lead vocal'}</small>
                    </span>
                    {config.presetId === p.id && config.enabled && <i className="ap-preset-live" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </div>
          </aside>

          <div className="ap-main">
            {wrongTrack && (
              <div className="ap-note">
                <Info size={14} />
                <span>
                  “{tracks.find((t) => t.id === selectedTrackId)?.name}” is an instrument track. AutoPitch processes audio tracks — showing the first audio track{track ? ` “${track.name}”` : ''} instead.
                </span>
              </div>
            )}
            {!config.enabled && track && (
              <div className="ap-note ap-note-off">
                <Info size={14} />
                <span>AutoPitch is bypassed on “{track.name}”. Turn it on to hear and render the tuned vocal.</span>
                <button type="button" className="ap-note-btn" onClick={() => patch({ enabled: true })}>Turn on</button>
              </div>
            )}

            <section className="ap-card">
              <div className="ap-card-head">
                <span className="ap-card-kicker">Key &amp; Scale</span>
                <span className="ap-card-sub">{config.scale === 'custom' ? `${pcs.length} custom notes` : `${pcs.length} notes in scale`}</span>
              </div>
              <div className="ap-key-row">
                <label className="ap-field">
                  <span>Key</span>
                  <select aria-label="AutoPitch key" value={config.key} onChange={(e) => patch({ key: e.target.value })}>
                    {AUTOPITCH_KEYS.map((k) => <option key={k.id} value={k.id}>{k.id}</option>)}
                  </select>
                </label>
                <label className="ap-field">
                  <span>Scale</span>
                  <select aria-label="AutoPitch scale" value={config.scale} onChange={(e) => patch({ scale: e.target.value })}>
                    {AUTOPITCH_SCALES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  className="ap-autokey"
                  onClick={runDetect}
                  disabled={detecting || !track}
                  title="Analyze this track's audio and pick the most likely key and scale"
                >
                  <Wand2 size={14} className={detecting ? 'spin' : ''} />
                  <span>{detecting ? 'Detecting…' : 'AutoKey'}</span>
                </button>
              </div>

              {config.scale === 'custom' ? (
                <div className="ap-custom">
                  <span className="ap-custom-label">Custom Scale — click the notes allowed for pitch correction</span>
                  <div className="ap-custom-notes" role="group" aria-label="Custom scale notes">
                    {NOTE_NAMES.map((n, pc) => {
                      const on = config.customNotes.includes(pc);
                      return (
                        <button
                          key={pc}
                          type="button"
                          className={`ap-cnote ${on ? 'is-on' : ''}`}
                          aria-pressed={on}
                          onClick={() => toggleCustomNote(pc)}
                        >{n}</button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="ap-scale-strip" aria-hidden="true">
                  {NOTE_NAMES.map((n, pc) => (
                    <span key={pc} className={pcs.includes(pc) ? 'is-in' : ''}>{n}</span>
                  ))}
                </div>
              )}
            </section>

            <section className="ap-card">
              <div className="ap-card-head ap-card-head-row">
                <div>
                  <span className="ap-card-kicker">Scale notes &amp; sound</span>
                  <span className="ap-card-sub">{config.key} {scaleDef.name} · {preset.name}</span>
                </div>
                <button
                  type="button"
                  className={`ap-adv-toggle ${advanced ? 'is-on' : ''}`}
                  aria-expanded={advanced}
                  onClick={() => setAdvanced((v) => !v)}
                >
                  Advanced {advanced ? <ChevronLeft size={13} style={{ transform: 'rotate(-90deg)' }} /> : <ChevronRight size={13} style={{ transform: 'rotate(90deg)' }} />}
                </button>
              </div>
              <div className="ap-notes-row" aria-hidden="true">
                {Array.from({ length: 12 }, (_, pc) => (
                  <span key={pc} className={`ap-note-chip ${pcs.includes(pc) ? 'is-in' : ''}`}>
                    <em>{NOTE_NAMES[pc]}</em>
                    <small>{pcs.includes(pc) ? '●' : '○'}</small>
                  </span>
                ))}
              </div>
              {advanced && (
                <div className="ap-advanced">
                  <label className="ap-field ap-field-wide">
                    <span>Algorithm</span>
                    <select aria-label="AutoPitch algorithm" value={config.algorithm} onChange={(e) => patch({ algorithm: e.target.value })}>
                      {AUTOPITCH_ALGORITHMS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                    <small>{AUTOPITCH_ALGORITHMS.find((a) => a.id === config.algorithm)?.desc}</small>
                  </label>
                  <label className="ap-field ap-field-range">
                    <span>Harmony Mix <em>{config.harmonyMix}%</em></span>
                    <input
                      type="range" min="0" max="100" step="1"
                      value={config.harmonyMix}
                      onChange={(e) => patch({ harmonyMix: Number(e.target.value) })}
                      style={{ '--pct': `${config.harmonyMix}%` }}
                      aria-label="Harmony Mix"
                    />
                    <small>Level of the stacked harmony voices in presets that include them.</small>
                  </label>
                </div>
              )}
            </section>

            <div className="ap-actions">
              <button
                type="button"
                className="ap-record"
                onClick={() => onRecordWithAutoPitch?.()}
                title={`Record a vocal take${track ? ` on ${track.name}` : ''} with AutoPitch monitoring and processing`}
              >
                <Mic2 size={15} /><span>Record with AutoPitch</span>
              </button>
              <button
                type="button"
                className="ap-reset"
                onClick={() => patch({ level: 65, harmonyMix: 70, algorithm: 'original', enabled: config.enabled })}
                title="Reset Level, Harmony Mix and Algorithm to defaults"
              >
                <RotateCcw size={13} /><span>Reset controls</span>
              </button>
              <span className="ap-foot-hint"><Info size={12} /> AutoPitch renders live during playback, monitoring while recording and in Mixdown WAV.</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
