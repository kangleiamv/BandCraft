import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowLeftRight, Check, GitBranch, Layers, Plus, SlidersHorizontal, Trash2, X,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import {
  AUTOMATION_SHAPES, AUTOMATION_VALUE_RANGE, MAX_AUTOMATION_LANES, normalizeShape, stairsCount,
} from './automation.js';
import { getEffect, isParamVisible, paramDef } from './effectsModel.js';
import { formatClockPrecise } from './model.js';
import { useI18n } from './I18nContext.jsx';

const TABS = [
  { id: 'mix', label: 'Mix', icon: SlidersHorizontal },
  { id: 'routing', label: 'Groups & Buses', icon: Layers },
  { id: 'auto', label: 'Automation', icon: Activity },
];

function pct(v) { return `${Math.round((Number(v) || 0) * 100)}%`; }
function panLabel(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) < 0.005) return 'C';
  return `${n < 0 ? 'L' : 'R'}${Math.round(Math.abs(n) * 100)}`;
}
function stripPrefix(name) { return String(name || '').replace(/^[^:]+:\s*/, ''); }

const SHAPE_LABEL = { linear: 'Linear', square: 'Square', smooth: 'Smooth', stairs: 'Stairs' };
function shapeTitle(kind, tension) {
  const t = Math.round(Number(tension) || 0);
  if (kind === 'square') return `Holds, then jumps to the next value at ${t}% of the segment`;
  if (kind === 'smooth') return t === 50 ? 'Smoothstep S-curve' : `${t < 50 ? 'Gentler' : 'Steeper'} S-curve with flat ends (${t}%)`;
  if (kind === 'stairs') return `${stairsCount(t)} equal steps from this point to the next (${t}% tension)`;
  return t === 50 ? 'Straight line to the next point' : t < 50 ? `Eases out — fast start, slow finish (${t}%)` : `Eases in — slow start, fast finish (${t}%)`;
}

/** Editable name that commits on blur/Enter (used for groups and buses). */
function NameInput({ value, onCommit, disabled, ariaLabel }) {
  const [draft, setDraft] = useState(value || '');
  useEffect(() => { setDraft(value || ''); }, [value]);
  const commit = () => {
    const clean = draft.trim().slice(0, 40);
    if (clean && clean !== value) onCommit?.(clean);
    else if (!clean) setDraft(value || '');
  };
  return (
    <input
      className="mx-name-input"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { setDraft(value || ''); e.currentTarget.blur(); } }}
      maxLength={40}
      disabled={disabled}
      aria-label={ariaLabel}
    />
  );
}

function AddInline({ placeholder, buttonLabel, onAdd, ariaLabel }) {
  const [draft, setDraft] = useState('');
  const submit = () => {
    const clean = draft.trim();
    if (!clean) return;
    onAdd?.(clean);
    setDraft('');
  };
  return (
    <div className="mx-add">
      <input
        className="mx-add-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
        placeholder={placeholder}
        maxLength={40}
        aria-label={ariaLabel || placeholder}
      />
      <button type="button" className="btn btn-sm btn-red" onClick={submit} disabled={!draft.trim()}>
        <Plus size={14} /> {buttonLabel || 'Add'}
      </button>
    </div>
  );
}

function effectNameOf(effect) {
  return getEffect(effect?.slug)?.name || effect?.slug || 'Effect';
}
function parametersForEffect(effect) {
  const def = getEffect(effect?.slug);
  if (!def) return [];
  return def.params.filter((p) => p.kind === 'float' && isParamVisible(effect.slug, p.slug, effect.params));
}

export default function MixerModal({
  open, onClose, doc, playhead = 0, selectedTrackId = null, onSelectTrack,
  onSetVolume, onSetPan, onToggleMute, onToggleSolo,
  onSetGroup, onSetOutput, onSetSend,
  onAddGroup, onRenameGroup, onToggleGroupMute, onDeleteGroup,
  onAddBus, onUpdateBus, onDeleteBus, onOpenEffects,
  onAddAutomationLane, onSetAutomationPoint, onSetAutomationPointShape, onRemoveAutomationPoint, onRemoveAutomationLane,
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState('mix');
  const [autoTrackId, setAutoTrackId] = useState('');
  const [laneTarget, setLaneTarget] = useState('volume');
  const [laneFx, setLaneFx] = useState('');
  const [laneParam, setLaneParam] = useState('');
  const [ptTime, setPtTime] = useState('');
  const [ptValue, setPtValue] = useState('0.85');
  // Shape used for the next added point; once a point is loaded for editing,
  // the picker edits that point's outgoing segment shape instead.
  const [newShape, setNewShape] = useState({ kind: 'linear', tension: 50 });
  const [editingPointId, setEditingPointId] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab('mix');
    setLaneTarget('volume');
    setLaneFx('');
    setLaneParam('');
    setPtTime(String(Math.round((Number(playhead) || 0) * 100) / 100));
    setNewShape({ kind: 'linear', tension: 50 });
    setEditingPointId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!doc) return;
    if (selectedTrackId && doc.tracks.some((t) => t.id === selectedTrackId)) setAutoTrackId(selectedTrackId);
    else if (!doc.tracks.some((t) => t.id === autoTrackId)) setAutoTrackId(doc.tracks[0]?.id || '');
  }, [doc, selectedTrackId, autoTrackId]);

  const autoTrack = useMemo(
    () => (doc?.tracks || []).find((t) => t.id === autoTrackId) || null,
    [doc, autoTrackId],
  );

  if (!open || !doc) return null;

  const tracks = doc.tracks || [];
  const groups = doc.groups || [];
  const buses = doc.buses || [];
  const masterEffects = doc.masterEffects || [];
  const masterCount = masterEffects.length;
  const totalFx = tracks.reduce((n, t) => n + (t.effects || []).length, 0)
    + buses.reduce((n, b) => n + (b.effects || []).length, 0) + masterCount;

  /* ------------------------------ Automation ---------------------------- */

  // Collect selectable continuous parameters for each effect on the track.
  const fxOptions = [];
  for (const e of autoTrack?.effects || []) {
    const params = parametersForEffect(e);
    for (const p of params) fxOptions.push({ effectId: e.id, param: p.slug, label: `${effectNameOf(e)} · ${stripPrefix(p.name)}` });
  }
  const selectedFxKey = `${laneFx}::${laneParam}`;
  const fxKeyValid = fxOptions.some((o) => `${o.effectId}::${o.param}` === selectedFxKey);
  const activeFxOption = fxKeyValid ? fxOptions.find((o) => `${o.effectId}::${o.param}` === selectedFxKey) : fxOptions[0] || null;
  const targetRange = AUTOMATION_VALUE_RANGE[laneTarget] || AUTOMATION_VALUE_RANGE.volume;
  const targetDefault = laneTarget === 'volume' ? 0.85 : laneTarget === 'pan' ? 0 : 0.5;

  const lanes = autoTrack?.automation || [];

  const addLane = () => {
    if (!autoTrack) return;
    if (laneTarget === 'effect') {
      if (!activeFxOption) return;
      onAddAutomationLane?.(autoTrack.id, { target: 'effect', effectId: activeFxOption.effectId, param: activeFxOption.param });
    } else {
      onAddAutomationLane?.(autoTrack.id, { target: laneTarget });
    }
  };

  const addPoint = (lane, shape) => {
    if (!autoTrack) return;
    const time = Math.max(0, Number(ptTime) || 0);
    const range = AUTOMATION_VALUE_RANGE[lane.target] || AUTOMATION_VALUE_RANGE.volume;
    const raw = Number(ptValue);
    const value = Number.isFinite(raw) ? raw : range.min;
    onSetAutomationPoint?.(autoTrack.id, lane.id, time, value, shape);
  };

  /** Edit the loaded point's outgoing segment shape, or the default for the next point. */
  const applyShape = (lane, editingPt, patch) => {
    if (!autoTrack) return;
    const base = editingPt ? normalizeShape(editingPt.shape) : newShape;
    const next = normalizeShape({ ...base, ...patch });
    if (editingPt) onSetAutomationPointShape?.(autoTrack.id, lane.id, editingPt.id, next);
    else setNewShape(next);
  };

  const laneLabel = (lane) => {
    if (lane.target === 'volume') return 'Volume';
    if (lane.target === 'pan') return 'Pan';
    const fx = (autoTrack?.effects || []).find((e) => e.id === lane.effectId);
    const p = fx ? paramDef(fx.slug, lane.param) : null;
    return `${fx ? effectNameOf(fx) : 'Effect'} · ${p ? stripPrefix(p.name) : lane.param}`;
  };
  const laneUnitRange = (lane) => AUTOMATION_VALUE_RANGE[lane.target] || AUTOMATION_VALUE_RANGE.volume;
  const fmtVal = (lane, v) => (lane.target === 'pan' ? panLabel(v) : pct(v));

  const footer = (
    <div className="st-modal-foot mx-foot">
      <span className="st-hint">
        {tracks.length} track{tracks.length === 1 ? '' : 's'} · {groups.length} group{groups.length === 1 ? '' : 's'} · {buses.length} bus{buses.length === 1 ? '' : 'es'} · {totalFx} effect{totalFx === 1 ? '' : 's'} · every move is undoable
      </span>
      <button type="button" className="btn btn-dark btn-sm" onClick={onClose}>{tr('close')}</button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('mixer')}
      subtitle="Balance tracks, route to groups and buses, add aux sends, then draw automation curves."
      size="xl"
      className="mixer-modal"
      footer={footer}
    >
      <div className="mx-tabs" role="tablist" aria-label="Mixer sections">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`mx-tab ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {tab === 'mix' && (
        <div className="mx-mix">
          {tracks.length === 0 ? (
            <div className="mx-empty">
              <h3>No tracks to mix yet</h3>
              <p>Add a track from the toolbar or record/import audio, then come back to balance levels and routing.</p>
            </div>
          ) : (
            <div className="mx-strips" role="group" aria-label="Channel strips">
              {tracks.map((t) => {
                const effCount = (t.effects || []).length;
                const trackSends = t.sends || [];
                return (
                  <div
                    key={t.id}
                    className={`mx-strip ${selectedTrackId === t.id ? 'is-selected' : ''}`}
                    style={{ '--tc': t.color || '#f12c18' }}
                    onClick={() => onSelectTrack?.(t.id)}
                  >
                    <div className="mx-strip-head">
                      <span className="mx-strip-dot" />
                      <strong title={t.name}>{t.name}</strong>
                      <small>{t.type === 'instrument' ? 'Inst' : 'Audio'}</small>
                    </div>

                    <div className="mx-pan">
                      <div className="mx-field-head"><span>Pan</span><em>{panLabel(t.pan)}</em></div>
                      <input
                        type="range" min="-1" max="1" step="0.01" value={Number(t.pan) || 0}
                        onChange={(e) => onSetPan?.(t.id, Number(e.target.value))}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`${t.name} pan`}
                      />
                    </div>

                    <div className="mx-fader">
                      <div className="mx-field-head"><span>Volume</span><em>{pct(t.volume)}</em></div>
                      <input
                        type="range" min="0" max="1.2" step="0.01" value={Number(t.volume) || 0}
                        onChange={(e) => onSetVolume?.(t.id, Number(e.target.value))}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`${t.name} volume`}
                      />
                    </div>

                    <div className="mx-ms" role="group" aria-label={`${t.name} mute and solo`}>
                      <button
                        type="button"
                        className={`mx-ms-btn mx-mute ${t.muted ? 'is-on' : ''}`}
                        onClick={(e) => { e.stopPropagation(); onToggleMute?.(t.id); }}
                        aria-pressed={Boolean(t.muted)}
                        aria-label={`Mute ${t.name}`}
                        title="Mute"
                      >M</button>
                      <button
                        type="button"
                        className={`mx-ms-btn mx-solo ${t.solo ? 'is-on' : ''}`}
                        onClick={(e) => { e.stopPropagation(); onToggleSolo?.(t.id); }}
                        aria-pressed={Boolean(t.solo)}
                        aria-label={`Solo ${t.name}`}
                        title="Solo"
                      >S</button>
                    </div>

                    <label className="mx-select-field" onClick={(e) => e.stopPropagation()}>
                      <span>Group</span>
                      <select
                        value={t.groupId || ''}
                        onChange={(e) => onSetGroup?.(t.id, e.target.value || null)}
                        aria-label={`${t.name} group`}
                      >
                        <option value="">No group</option>
                        {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                      </select>
                    </label>

                    <label className="mx-select-field" onClick={(e) => e.stopPropagation()}>
                      <span>Output</span>
                      <select
                        value={t.output && t.output !== 'master' && buses.some((b) => b.id === t.output) ? t.output : 'master'}
                        onChange={(e) => onSetOutput?.(t.id, e.target.value)}
                        aria-label={`${t.name} output`}
                      >
                        <option value="master">Master</option>
                        {buses.map((b) => <option key={b.id} value={b.id}>Bus · {b.name}</option>)}
                      </select>
                    </label>

                    {buses.length > 0 && (
                      <div className="mx-sends" onClick={(e) => e.stopPropagation()}>
                        <span className="mx-sends-title"><ArrowLeftRight size={11} /> Aux sends</span>
                        {buses.map((b) => {
                          const lv = trackSends.find((snd) => snd.busId === b.id)?.level || 0;
                          return (
                            <label key={b.id} className="mx-send">
                              <span title={`Send ${t.name} to ${b.name}`}>{b.name}</span>
                              <em>{Math.round(lv * 100)}%</em>
                              <input
                                type="range" min="0" max="1" step="0.01" value={lv}
                                onChange={(e) => onSetSend?.(t.id, b.id, Number(e.target.value))}
                                aria-label={`${t.name} send to ${b.name}`}
                              />
                            </label>
                          );
                        })}
                      </div>
                    )}

                    <button
                      type="button"
                      className="mx-fx-btn"
                      onClick={(e) => { e.stopPropagation(); onOpenEffects?.(t.id); }}
                      title={`Open effects for ${t.name}`}
                    >
                      <SlidersHorizontal size={13} /> FX <em>{effCount}</em>
                    </button>
                  </div>
                );
              })}

              <div className="mx-strip mx-strip-master" style={{ '--tc': '#f12c18' }}>
                <div className="mx-strip-head">
                  <span className="mx-strip-dot" />
                  <strong>Master</strong>
                  <small>Mix out</small>
                </div>
                <p className="mx-master-note">Final stereo mix. Track and bus levels sum here, then pass through the master effect chain.</p>
                <div className="mx-master-stat"><span>Master effects</span><em>{masterCount}</em></div>
                <div className="mx-master-stat"><span>Total effects</span><em>{totalFx}</em></div>
                <button
                  type="button"
                  className="mx-fx-btn mx-fx-master"
                  onClick={() => onOpenEffects?.('master')}
                  title="Open master effects chain"
                >
                  <SlidersHorizontal size={13} /> Master FX <em>{masterCount}</em>
                </button>
              </div>
            </div>
          )}
          <p className="st-hint mx-hint">
            Volume goes up to 120%. Mute and solo affect real playback and mixdown. Open FX on any strip to edit that chain — master and buses included.
          </p>
        </div>
      )}

      {tab === 'routing' && (
        <div className="mx-routing">
          <section className="mx-card">
            <h3><GitBranch size={15} /> Groups</h3>
            <p className="st-hint">Group related tracks (drums, vocals, band) to mute them together. Assign tracks to a group from the Mix tab.</p>
            <AddInline placeholder="New group name (e.g. Drums)" buttonLabel="Add group" onAdd={(name) => onAddGroup?.(name)} ariaLabel="New group name" />
            {groups.length === 0 ? (
              <div className="mx-empty mx-empty-sm"><p>No groups yet.</p></div>
            ) : (
              <ul className="mx-list">
                {groups.map((g) => {
                  const members = tracks.filter((t) => t.groupId === g.id);
                  return (
                    <li key={g.id} className={`mx-item ${g.muted ? 'is-muted' : ''}`} style={{ '--tc': g.color || '#8b95a1' }}>
                      <span className="mx-item-dot" />
                      <NameInput value={g.name} onCommit={(name) => onRenameGroup?.(g.id, name)} ariaLabel={`Rename group ${g.name}`} />
                      <span className="mx-item-meta">{members.length} track{members.length === 1 ? '' : 's'}</span>
                      <button
                        type="button"
                        className={`mx-pill ${g.muted ? 'is-on' : ''}`}
                        onClick={() => onToggleGroupMute?.(g.id)}
                        aria-pressed={Boolean(g.muted)}
                        title={g.muted ? 'Unmute group' : 'Mute group'}
                      >{g.muted ? 'Muted' : 'Mute'}</button>
                      <button type="button" className="mx-icon-btn" onClick={() => onDeleteGroup?.(g.id)} aria-label={`Delete group ${g.name}`} title="Delete group (tracks stay)"><Trash2 size={14} /></button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="mx-card">
            <h3><Layers size={15} /> Buses</h3>
            <p className="st-hint">Route tracks to a bus for group processing, or send a copy with the post-fader aux sends. Buses sum into the Master.</p>
            <AddInline placeholder="New bus name (e.g. Reverb)" buttonLabel="Add bus" onAdd={(name) => onAddBus?.(name)} ariaLabel="New bus name" />
            {buses.length === 0 ? (
              <div className="mx-empty mx-empty-sm"><p>No buses yet. Add one, then set a track’s Output to the bus in the Mix tab.</p></div>
            ) : (
              <ul className="mx-bus-list">
                {buses.map((b) => {
                  const effCount = (b.effects || []).length;
                  const routed = tracks.filter((t) => t.output === b.id).length;
                  const sends = tracks.filter((t) => (t.sends || []).some((snd) => snd.busId === b.id && snd.level > 0.005)).length;
                  return (
                    <li key={b.id} className="mx-bus" style={{ '--tc': b.color || '#8b95a1' }}>
                      <div className="mx-bus-head">
                        <span className="mx-item-dot" />
                        <NameInput value={b.name} onCommit={(name) => onUpdateBus?.(b.id, { name })} ariaLabel={`Rename bus ${b.name}`} />
                        <span className="mx-item-meta">{routed} routed · {sends} sent</span>
                        <button
                          type="button"
                          className={`mx-pill mx-pill-mute ${b.muted ? 'is-on' : ''}`}
                          onClick={() => onUpdateBus?.(b.id, { muted: !b.muted })}
                          aria-pressed={Boolean(b.muted)}
                        >Mute</button>
                        <button
                          type="button"
                          className={`mx-pill mx-pill-solo ${b.solo ? 'is-on' : ''}`}
                          onClick={() => onUpdateBus?.(b.id, { solo: !b.solo })}
                          aria-pressed={Boolean(b.solo)}
                        >Solo</button>
                        <button
                          type="button"
                          className="mx-fx-btn mx-fx-sm"
                          onClick={() => onOpenEffects?.(`bus:${b.id}`)}
                          title={`Open effects for bus ${b.name}`}
                        ><SlidersHorizontal size={12} /> FX <em>{effCount}</em></button>
                        <button type="button" className="mx-icon-btn" onClick={() => onDeleteBus?.(b.id)} aria-label={`Delete bus ${b.name}`} title="Delete bus (tracks return to Master)"><Trash2 size={14} /></button>
                      </div>
                      <div className="mx-bus-controls">
                        <label className="mx-slider-field">
                          <span>Pan <em>{panLabel(b.pan)}</em></span>
                          <input
                            type="range" min="-1" max="1" step="0.01" value={Number(b.pan) || 0}
                            onChange={(e) => onUpdateBus?.(b.id, { pan: Number(e.target.value) })}
                            aria-label={`${b.name} bus pan`}
                          />
                        </label>
                        <label className="mx-slider-field">
                          <span>Volume <em>{pct(b.volume)}</em></span>
                          <input
                            type="range" min="0" max="1.5" step="0.01" value={Number(b.volume) || 0}
                            onChange={(e) => onUpdateBus?.(b.id, { volume: Number(e.target.value) })}
                            aria-label={`${b.name} bus volume`}
                          />
                        </label>
                        <span className="mx-bus-color" style={{ background: b.color || '#8b95a1' }} aria-hidden="true" />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'auto' && (
        <div className="mx-auto">
          <div className="mx-auto-top">
            <label className="mx-select-field">
              <span>Track</span>
              <select
                value={autoTrackId}
                onChange={(e) => { setAutoTrackId(e.target.value); setLaneFx(''); setLaneParam(''); onSelectTrack?.(e.target.value); }}
                aria-label="Track to automate"
              >
                {tracks.length === 0 && <option value="">No tracks</option>}
                {tracks.map((t) => <option key={t.id} value={t.id}>{t.name} · {(t.automation || []).length} lane{(t.automation || []).length === 1 ? '' : 's'}</option>)}
              </select>
            </label>
            <label className="mx-select-field">
              <span>Target</span>
              <select value={laneTarget} onChange={(e) => setLaneTarget(e.target.value)} aria-label="Automation target">
                <option value="volume">Volume</option>
                <option value="pan">Pan</option>
                <option value="effect">Effect parameter</option>
              </select>
            </label>
            {laneTarget === 'effect' && (
              <label className="mx-select-field mx-select-wide">
                <span>Effect parameter</span>
                <select
                  value={activeFxOption ? `${activeFxOption.effectId}::${activeFxOption.param}` : ''}
                  onChange={(e) => { const [fxId, param] = e.target.value.split('::'); setLaneFx(fxId || ''); setLaneParam(param || ''); }}
                  aria-label="Effect parameter to automate"
                  disabled={fxOptions.length === 0}
                >
                  {fxOptions.length === 0 && <option value="">No continuous effect parameters on this track</option>}
                  {fxOptions.map((o) => <option key={`${o.effectId}::${o.param}`} value={`${o.effectId}::${o.param}`}>{o.label}</option>)}
                </select>
              </label>
            )}
            <button
              type="button"
              className="btn btn-sm btn-red mx-auto-add"
              onClick={addLane}
              disabled={!autoTrack || (laneTarget === 'effect' && !activeFxOption)}
            >
              <Plus size={14} /> Add lane
            </button>
          </div>
          {laneTarget === 'effect' && fxOptions.length === 0 && (
            <p className="st-hint">Add an effect with a continuous control (filter cutoff, mix, drive…) to this track first, then automate its parameter here.</p>
          )}

          {!autoTrack ? (
            <div className="mx-empty"><h3>No track selected</h3><p>Create a track to add automation.</p></div>
          ) : lanes.length === 0 ? (
            <div className="mx-empty mx-empty-sm">
              <h3>No automation lanes on {autoTrack.name}</h3>
              <p>Add a lane above, then place points with a time and value. Playback, LFOs and mixdown follow the curve between points.</p>
            </div>
          ) : (
            <div className="mx-lanes">
              {lanes.map((lane) => {
                const range = laneUnitRange(lane);
                const sortedPts = (lane.points || []).slice().sort((a, b) => a.time - b.time);
                const editingPt = editingPointId ? sortedPts.find((p) => p.id === editingPointId) || null : null;
                const shapeDraft = editingPt ? normalizeShape(editingPt.shape) : newShape;
                return (
                  <section key={lane.id} className="mx-lane" aria-label={`Automation lane ${laneLabel(lane)}`}>
                    <div className="mx-lane-head">
                      <strong>{laneLabel(lane)}</strong>
                      <span className="mx-item-meta">{sortedPts.length} point{sortedPts.length === 1 ? '' : 's'} · range {range.min}–{range.max}</span>
                      <button
                        type="button"
                        className="mx-icon-btn"
                        onClick={() => onRemoveAutomationLane?.(autoTrack.id, lane.id)}
                        aria-label={`Remove ${laneLabel(lane)} lane`}
                        title="Remove lane and its points"
                      ><Trash2 size={14} /></button>
                    </div>
                    <div className="mx-point-add">
                      <label>
                        <span>Time (s)</span>
                        <input
                          type="number" min="0" step="0.05" value={ptTime}
                          onChange={(e) => setPtTime(e.target.value)}
                          aria-label={`Point time for ${laneLabel(lane)}`}
                        />
                      </label>
                      <button
                        type="button"
                        className="mx-pill"
                        onClick={() => setPtTime(String(Math.round((Number(playhead) || 0) * 100) / 100))}
                        title="Use the current playhead position"
                      >@ {formatClockPrecise(playhead)}</button>
                      <label className="mx-point-val">
                        <span>Value <em>{lane.target === 'pan' ? panLabel(ptValue) : pct(ptValue)}</em></span>
                        <input
                          type="range" min={range.min} max={range.max} step="0.01"
                          value={Math.min(range.max, Math.max(range.min, Number(ptValue) || 0))}
                          onChange={(e) => setPtValue(e.target.value)}
                          aria-label={`Point value for ${laneLabel(lane)}`}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn-sm btn-dark"
                        onClick={() => addPoint(lane, editingPt ? undefined : shapeDraft)}
                        title={`Add or move a point at this time for ${laneLabel(lane)} using the value above`}
                      >
                        <Check size={13} /> Set point
                      </button>
                    </div>
                    <div className="mx-shape-row">
                      <span className="mx-shape-label">
                        {editingPt ? `Shape from ${formatClockPrecise(editingPt.time)}` : 'New point shape'}
                      </span>
                      <div className="mx-shape-btns" role="group" aria-label={`Segment shape for ${laneLabel(lane)}`}>
                        {AUTOMATION_SHAPES.map((k) => (
                          <button
                            key={k}
                            type="button"
                            className={`mx-shape-btn ${shapeDraft.kind === k ? 'is-on' : ''}`}
                            aria-pressed={shapeDraft.kind === k}
                            onClick={() => applyShape(lane, editingPt, { kind: k })}
                            title={shapeTitle(k, shapeDraft.tension)}
                          >{SHAPE_LABEL[k]}</button>
                        ))}
                      </div>
                      <label className="mx-shape-tension" title={shapeTitle(shapeDraft.kind, shapeDraft.tension)}>
                        <span>Tension <em>{shapeDraft.tension}%</em></span>
                        <input
                          type="range" min="0" max="100" step="1" value={shapeDraft.tension}
                          onChange={(e) => applyShape(lane, editingPt, { tension: Number(e.target.value) })}
                          aria-label={`Shape tension for ${laneLabel(lane)}`}
                        />
                      </label>
                      {editingPt ? (
                        <button
                          type="button"
                          className="mx-pill mx-shape-new"
                          onClick={() => setEditingPointId('')}
                          title="Done editing this point's shape — the picker now sets the shape for new points"
                        >New point</button>
                      ) : null}
                    </div>
                    <p className="mx-shape-hint">{shapeTitle(shapeDraft.kind, shapeDraft.tension)}</p>
                    {sortedPts.length === 0 ? (
                      <p className="st-hint">No points yet — add at least one to shape this lane.</p>
                    ) : (
                      <ul className="mx-points">
                        {sortedPts.map((p) => {
                          const ps = normalizeShape(p.shape);
                          return (
                          <li key={p.id} className={`mx-point ${editingPt?.id === p.id ? 'is-editing' : ''}`}>
                            <button
                              type="button"
                              className="mx-point-time"
                              onClick={() => { setPtTime(String(p.time)); setPtValue(String(p.value)); setEditingPointId(p.id); }}
                              title="Load this point into the editor (value and outgoing segment shape)"
                            >{formatClockPrecise(p.time)}</button>
                            <span className="mx-point-bar" aria-hidden="true">
                              <i style={{ left: `${((p.value - range.min) / (range.max - range.min)) * 100}%` }} />
                            </span>
                            <span className="mx-point-val-txt">{fmtVal(lane, p.value)}</span>
                            <span className="mx-pt-shape" title={shapeTitle(ps.kind, ps.tension)}>
                              {SHAPE_LABEL[ps.kind]}{ps.tension !== 50 ? ` ${ps.tension}%` : ''}
                            </span>
                            <button
                              type="button"
                              className="mx-icon-btn"
                              onClick={() => onRemoveAutomationPoint?.(autoTrack.id, lane.id, p.id)}
                              aria-label={`Remove point at ${formatClockPrecise(p.time)}`}
                              title="Remove point"
                            ><X size={13} /></button>
                          </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          <p className="st-hint mx-hint">Up to {MAX_AUTOMATION_LANES} lanes per track. Volume 0–1.5, pan −1 (left) to +1 (right), effect parameters 0–1 normalised to each control’s real range. Each point’s shape styles the segment that starts at it: Linear (power curve), Square (hold then jump), Smooth (smoothstep) or Stairs (2–16 steps), all driven by Tension 0–100.</p>
        </div>
      )}
    </Modal>
  );
}
