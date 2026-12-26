/**
 * Studio Effects panel — BandLab-style effects browser + per-track pedal chain.
 *
 * Left: preset library (12 factory groups, search, add / replace).
 * Right: the selected track's chain (up to 20 pedals), each rendered with real
 * controls bound to persisted effect params. "Add Effect" opens the grouped
 * picker with every BandLab effect.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines, ChevronLeft, ChevronRight, CirclePlus, GripVertical, Info, Library,
  Plus, Power, Search, SlidersHorizontal, Sparkles, Trash2, X,
} from 'lucide-react';
import {
  EFFECT_GROUPS, EFFECTS, MAX_EFFECTS_PER_TRACK, PRESET_GROUPS, PRESETS,
} from './effectsCatalog.js';
import { LFO_BEATS, LFO_SHAPES, getEffect, isParamVisible } from './effectsModel.js';
import {
  FxBigKnob, FxKnob, Ge7Control, MultiBandCompControl, ParamControl, VisualEqControl, stripPrefix,
} from './fxControls.jsx';

/* ------------------------------------------------------------------ */
/* Theme helpers                                                       */
/* ------------------------------------------------------------------ */

const GROUP_COLOR = {
  recommended: '#c8281a', oneKnob: '#c98a00', polish: '#0b7fb8', ampsCabs: '#9a4a0b', pitchShift: '#6636d8',
  compressors: '#0b7a70', limiter: '#1d4ed8', rhythmic: '#be1f6b', eq: '#a16207', delay: '#0b78a8',
  modulation: '#5b3fd6', distortion: '#b91c1c', saturation: '#c2410c', reverb: '#0e6f86', utility: '#3f4756', legacy: '#52525b',
  honeydew: '#7c3aed',
};

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shade(hex, amt) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const f = (c) => Math.max(0, Math.min(255, Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt)));
  return `rgb(${f(rgb[0])}, ${f(rgb[1])}, ${f(rgb[2])})`;
}
function isLightInk(ink) {
  const rgb = hexToRgb(ink);
  if (rgb) return (rgb[0] + rgb[1] + rgb[2]) / 3 < 128;
  return /^#(0|1|2|3)/.test(ink || '');
}

const PALETTE_CACHE = new Map();
function paletteFor(effectDef) {
  if (PALETTE_CACHE.has(effectDef.slug)) return PALETTE_CACHE.get(effectDef.slug);
  let pal;
  const t = effectDef.theme;
  if (t && t.bg) {
    const light = isLightInk(t.ink);
    const bg = t.bg;
    const accent = t.accent && t.accent !== bg ? t.accent : shade(bg, -0.16);
    pal = {
      bg,
      accent,
      ink: t.ink || (light ? '#282c32' : '#ffffff'),
      desc: t.desc || (light ? 'rgba(30,34,40,0.62)' : 'rgba(255,255,255,0.68)'),
      knob: t.knob && t.knob !== 'transparent' ? t.knob : '#15181e',
      ring: t.ring && t.ring !== 'transparent' ? t.ring : (light ? '#282c32' : '#ffffff'),
      ringBg: t.ringBg && t.ringBg !== 'transparent' ? t.ringBg : (light ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.24)'),
      tick: t.tick || '#ffffff',
      divider: light ? 'rgba(0,0,0,0.13)' : 'rgba(255,255,255,0.16)',
      chipBg: light ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.14)',
      footBg: light ? 'rgba(0,0,0,0.07)' : 'rgba(0,0,0,0.18)',
      well: light ? 'rgba(255,255,255,0.3)' : 'rgba(6,8,12,0.24)',
      wellBorder: light ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.22)',
      wellShadow: light
        ? 'inset 0 1px 0 rgba(255,255,255,0.5), inset 0 -2px 4px rgba(0,0,0,0.08)'
        : 'inset 0 2px 10px rgba(0,0,0,0.3), inset 0 0 0 1px rgba(255,255,255,0.05)',
      light,
    };
  } else {
    const grp = (effectDef.groups || []).find((g) => g !== 'recommended' && GROUP_COLOR[g]) || (effectDef.groups || [])[0];
    const bg = GROUP_COLOR[grp] || '#3f4756';
    pal = {
      bg,
      accent: shade(bg, -0.3),
      ink: '#ffffff',
      desc: 'rgba(255,255,255,0.72)',
      knob: '#101318',
      ring: '#ffffff',
      ringBg: 'rgba(0,0,0,0.3)',
      tick: 'rgba(255,255,255,0.82)',
      divider: 'rgba(255,255,255,0.16)',
      chipBg: 'rgba(255,255,255,0.14)',
      footBg: 'rgba(0,0,0,0.2)',
      well: 'rgba(6,8,12,0.24)',
      wellBorder: 'rgba(0,0,0,0.22)',
      wellShadow: 'inset 0 2px 10px rgba(0,0,0,0.3), inset 0 0 0 1px rgba(255,255,255,0.05)',
      light: false,
    };
  }
  const vars = {
    '--fx-bg': pal.bg, '--fx-accent': pal.accent, '--fx-ink': pal.ink, '--fx-desc': pal.desc,
    '--fx-knob': pal.knob, '--fx-ring': pal.ring, '--fx-ring-bg': pal.ringBg, '--fx-tick': pal.tick,
    '--fx-divider': pal.divider, '--fx-chip': pal.chipBg, '--fx-foot': pal.footBg,
    '--fx-well': pal.well, '--fx-well-border': pal.wellBorder, '--fx-well-shadow': pal.wellShadow,
  };
  PALETTE_CACHE.set(effectDef.slug, vars);
  return vars;
}

const isMobileViewport = () => typeof window !== 'undefined' && window.innerWidth <= 820;

const presetName = (slug) => PRESETS[slug]?.name || slug;
const chainLabel = (preset) => preset.chain.map((c) => EFFECTS[c.slug]?.name || c.slug).join(' → ');
const shortName = (slug) => {
  const n = EFFECTS[slug]?.name || slug;
  return n.length > 18 ? `${n.slice(0, 17)}…` : n;
};

/* ------------------------------------------------------------------ */
/* Pedal controls                                                      */
/* ------------------------------------------------------------------ */

function PedalControls({ effectDef, entry, onChange, normalize }) {
  const { slug, params } = entry;
  if (slug === 'bossGE7') {
    return <Ge7Control effectDef={effectDef} params={params} onChange={onChange} normalize={normalize} />;
  }
  if (slug === 'visualEq') {
    return <VisualEqControl effectDef={effectDef} params={params} onChange={onChange} normalize={normalize} />;
  }
  if (slug === 'multibandComp2') {
    return <MultiBandCompControl effectDef={effectDef} params={params} onChange={onChange} normalize={normalize} />;
  }
  const visible = effectDef.params.filter((p) => isParamVisible(slug, p.slug, params));
  if (visible.length === 1 && (visible[0].control === 'oneKnob' || effectDef.params.length === 1 && visible[0].kind === 'float')) {
    const p = visible[0];
    return (
      <div className="fxpedal-one">
        <FxBigKnob def={p} value={params[p.slug]} onChange={(v) => onChange(p.slug, v)} normalize={normalize} />
      </div>
    );
  }
  const floats = visible.filter((p) => p.kind === 'float');
  const others = visible.filter((p) => p.kind !== 'float');
  return (
    <div className="fxpedal-stack">
      {floats.length > 0 && (
        <div className={`fxpedal-knobs ${floats.length === 1 ? 'is-one' : ''}`}>
          {floats.map((p) => (
            <FxKnob
              key={p.slug}
              def={p}
              value={params[p.slug]}
              onChange={(v) => onChange(p.slug, v)}
              normalize={normalize}
              size={floats.length === 1 ? 54 : 46}
              label={stripPrefix(p.name)}
            />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="fxpedal-options">
          {others.map((p) => (
            <ParamControl
              key={p.slug}
              def={p}
              value={params[p.slug]}
              onChange={(v) => onChange(p.slug, v)}
              normalize={normalize}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pedal card                                                          */
/* ------------------------------------------------------------------ */

const SPECIAL_CLASS = {
  bossGE7: 'is-eq',
  visualEq: 'is-eq',
  multibandComp2: 'is-wide',
};

const PedalCard = React.memo(function PedalCard({
  entry, index, total, dragging, dropTarget, onSetParam, onRemove, onToggleBypass, onMove, onDragStart, onDragMove, onDragEnd,
  onUpdate, tracks,
}) {
  const effectDef = getEffect(entry.slug);
  const [infoOpen, setInfoOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const name = effectDef?.name || entry.slug;
  const bypass = Boolean(entry.bypass);
  const vars = useMemo(() => (effectDef ? paletteFor(effectDef) : {}), [effectDef]);
  const onChange = useCallback((paramSlug, value) => onSetParam(entry.id, paramSlug, value), [onSetParam, entry.id]);
  const onPatch = useCallback((patch) => onUpdate?.(entry.id, patch), [onUpdate, entry.id]);

  useEffect(() => { setInfoOpen(false); setAdvOpen(false); }, [entry.slug]);

  if (!effectDef) return null;
  const visibleDefs = effectDef.params.filter((p) => isParamVisible(entry.slug, p.slug, entry.params));
  const floatDefs = visibleDefs.filter((p) => p.kind === 'float');
  const lfo = entry.lfo || null;
  const routing = entry.routing === 'parallel' ? 'parallel' : 'serial';
  const mix = Number.isFinite(Number(entry.mix)) ? Number(entry.mix) : 1;
  const sidechain = entry.sidechainSource || '';
  const patchLfo = (patch) => {
    if (!lfo) return;
    onPatch({ lfo: { ...lfo, on: true, ...patch } });
  };
  const toggleLfo = (on) => {
    if (!on) { onPatch({ lfo: null }); return; }
    if (!floatDefs.length) return;
    onPatch({ lfo: { on: true, param: floatDefs[0].slug, rate: 1, beats: 1, sync: false, depth: 0.5, shape: 'sine' } });
  };
  const cls = [
    'fxpedal', SPECIAL_CLASS[entry.slug] || '', bypass ? 'is-bypassed' : '', dragging ? 'is-dragging' : '',
    dropTarget ? 'is-drop' : '', infoOpen ? 'is-info-open' : '', advOpen ? 'is-adv-open' : '',
    routing === 'parallel' ? 'is-parallel' : '', lfo ? 'has-lfo' : '',
  ].filter(Boolean).join(' ');

  return (
    <article className={cls} style={vars} data-fx-id={entry.id} data-fx-slug={entry.slug} data-fx-index={index}>
      <header className="fxpedal-head">
        <button
          type="button"
          className="fxpedal-grip"
          aria-label={`Drag ${name} to reorder`}
          title="Drag to reorder"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
            onDragStart(index, entry.id, e);
          }}
          onPointerMove={(e) => onDragMove(e)}
          onPointerUp={(e) => onDragEnd(e)}
          onPointerCancel={(e) => onDragEnd(e)}
        >
          <GripVertical size={15} />
        </button>
        <span className="fxpedal-num" aria-hidden="true">{index + 1}</span>
        <div className="fxpedal-name">
          <strong title={effectDef.desc || name}>{name}</strong>
          <small>{effectDef.subtitle || 'Effect'}</small>
        </div>
        <button
          type="button"
          className={`fxpedal-icon fxpedal-adv-btn ${advOpen ? 'is-on' : ''} ${routing === 'parallel' || lfo ? 'has-badge' : ''}`}
          aria-label={advOpen ? `Hide routing & LFO for ${name}` : `Routing & LFO for ${name}`}
          aria-expanded={advOpen}
          title="Routing, blend, sidechain & LFO modulation"
          onClick={() => setAdvOpen((v) => !v)}
        >
          <SlidersHorizontal size={14} />
        </button>
        <button
          type="button"
          className={`fxpedal-icon fxpedal-info-btn ${infoOpen ? 'is-on' : ''}`}
          aria-label={infoOpen ? `Hide details for ${name}` : `About ${name}`}
          aria-expanded={infoOpen}
          title="Effect details"
          onClick={() => setInfoOpen((v) => !v)}
        >
          <Info size={15} />
        </button>
        <button
          type="button"
          className="fxpedal-icon fxpedal-remove"
          aria-label={`Remove ${name} from chain`}
          title="Remove effect"
          onClick={() => onRemove(entry.id)}
        >
          <X size={15} />
        </button>
      </header>

      <div className="fxpedal-body">
        <PedalControls effectDef={effectDef} entry={entry} onChange={onChange} normalize={undefined} />
        {advOpen && (
          <div className="fxadv" role="group" aria-label={`Routing and modulation for ${name}`}>
            <div className="fxadv-row">
              <label className="fxadv-field">
                <span>Routing</span>
                <select value={routing} onChange={(e) => onPatch({ routing: e.target.value })} aria-label={`${name} routing`}>
                  <option value="serial">Serial</option>
                  <option value="parallel">Parallel (send &amp; return)</option>
                </select>
              </label>
              <label className="fxadv-field fxadv-mix">
                <span>Blend <em>{Math.round(mix * 100)}%</em></span>
                <input
                  type="range" min="0" max="1" step="0.01" value={mix}
                  onChange={(e) => onPatch({ mix: Number(e.target.value) })}
                  aria-label={`${name} dry/wet blend`}
                />
              </label>
            </div>
            <div className="fxadv-row">
              <label className="fxadv-field fxadv-sidechain">
                <span>Sidechain key</span>
                <select value={sidechain} onChange={(e) => onPatch({ sidechainSource: e.target.value || null })} aria-label={`${name} sidechain source`}>
                  <option value="">None (process own input)</option>
                  {(tracks || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  {sidechain && !(tracks || []).some((t) => t.id === sidechain) && <option value={sidechain}>Saved source</option>}
                </select>
              </label>
              <span className="fxadv-hint">Parallel blends the wet signal with the dry input. Sidechain key drives compressors, gates and duckers from another track.</span>
            </div>
            <div className="fxadv-lfo">
              <div className="fxadv-lfo-head">
                <label className="fxadv-check">
                  <input type="checkbox" checked={Boolean(lfo)} onChange={(e) => toggleLfo(e.target.checked)} disabled={!floatDefs.length && !lfo} />
                  <strong>LFO modulation</strong>
                </label>
                <span className="fxadv-hint">{floatDefs.length ? 'Automatically sweep a continuous parameter.' : 'This effect has no continuous parameters to modulate.'}</span>
              </div>
              {lfo && (
                <div className="fxadv-lfo-grid">
                  <label className="fxadv-field">
                    <span>Parameter</span>
                    <select value={lfo.param || ''} onChange={(e) => (e.target.value ? patchLfo({ param: e.target.value }) : onPatch({ lfo: null }))} aria-label={`${name} LFO target parameter`}>
                      {floatDefs.map((p) => <option key={p.slug} value={p.slug}>{stripPrefix(p.name)}</option>)}
                      {!floatDefs.some((p) => p.slug === lfo.param) && <option value={lfo.param}>{lfo.param}</option>}
                    </select>
                  </label>
                  <label className="fxadv-field">
                    <span>Shape</span>
                    <select value={lfo.shape || 'sine'} onChange={(e) => patchLfo({ shape: e.target.value })} aria-label={`${name} LFO shape`}>
                      {LFO_SHAPES.map((sh) => <option key={sh} value={sh}>{sh[0].toUpperCase() + sh.slice(1)}</option>)}
                    </select>
                  </label>
                  <label className="fxadv-field fxadv-num">
                    <span>Rate (Hz)</span>
                    <input
                      type="number" min="0.05" max="20" step="0.05" value={lfo.rate ?? 1}
                      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) patchLfo({ rate: Math.min(20, Math.max(0.05, v)) }); }}
                      aria-label={`${name} LFO rate in hertz`}
                    />
                  </label>
                  <label className="fxadv-field fxadv-depth">
                    <span>Depth <em>{Math.round((lfo.depth ?? 0) * 100)}%</em></span>
                    <input
                      type="range" min="0" max="1" step="0.01" value={lfo.depth ?? 0}
                      onChange={(e) => patchLfo({ depth: Number(e.target.value) })}
                      aria-label={`${name} LFO depth`}
                    />
                  </label>
                  <label className="fxadv-field">
                    <span>Beats</span>
                    <select value={lfo.beats ?? 1} onChange={(e) => patchLfo({ beats: Number(e.target.value) })} disabled={!lfo.sync} aria-label={`${name} LFO beats`}>
                      {LFO_BEATS.map((b) => <option key={b} value={b}>{b} beat{b === 1 ? '' : 's'}</option>)}
                    </select>
                  </label>
                  <label className="fxadv-check fxadv-sync">
                    <input type="checkbox" checked={Boolean(lfo.sync)} onChange={(e) => patchLfo({ sync: e.target.checked })} />
                    <span>Sync to tempo</span>
                  </label>
                </div>
              )}
            </div>
          </div>
        )}
        {infoOpen && (
          <div className="fxpedal-info" role="note" aria-label={`About ${name}`}>
            <div className="fxpedal-info-head">
              <strong>{name}</strong>
              <button type="button" className="fxpedal-info-close" onClick={() => setInfoOpen(false)} aria-label="Close details"><X size={13} /></button>
            </div>
            {effectDef.desc && <p className="fxpedal-info-desc">{effectDef.desc}</p>}
            <ul className="fxpedal-info-list">
              {visibleDefs.map((p) => (
                <li key={p.slug}>
                  <span className="fxpedal-info-k">{stripPrefix(p.name)}</span>
                  {p.desc ? <span>{p.desc}</span> : null}
                </li>
              ))}
            </ul>
            <button type="button" className="fxpedal-info-done" onClick={() => setInfoOpen(false)}>Done</button>
          </div>
        )}
      </div>

      <footer className="fxpedal-foot">
        <div className="fxpedal-move" role="group" aria-label={`Reorder ${name}`}>
          <button
            type="button"
            className="fxpedal-icon"
            disabled={index === 0}
            aria-label={`Move ${name} earlier in chain`}
            title="Move earlier"
            onClick={() => onMove(index, index - 1)}
          ><ChevronLeft size={15} /></button>
          <button
            type="button"
            className="fxpedal-icon"
            disabled={index >= total - 1}
            aria-label={`Move ${name} later in chain`}
            title="Move later"
            onClick={() => onMove(index, index + 1)}
          ><ChevronRight size={15} /></button>
        </div>
        <button
          type="button"
          className={`fxpedal-power ${bypass ? 'is-off' : 'is-on'}`}
          aria-pressed={bypass}
          aria-label={bypass ? `Enable ${name}` : `Bypass ${name}`}
          title={bypass ? 'Effect is bypassed — click to turn it back on' : 'Effect is on — click to bypass'}
          onClick={() => onToggleBypass(entry.id)}
        >
          <Power size={13} />
          <span>{bypass ? 'Bypassed' : 'On'}</span>
        </button>
      </footer>
    </article>
  );
});

/* ------------------------------------------------------------------ */
/* Preset library                                                      */
/* ------------------------------------------------------------------ */

function PresetLibrary({
  presets, query, onQuery, group, onPickGroup, resultLabel, hasFx, hasTrack, onApply,
}) {
  const listRef = useRef(null);
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [group, query]);

  return (
    <aside className="fxe-lib" aria-label="Preset library">
      <div className="fxe-lib-top">
        <label className="fxe-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={`Search ${Object.keys(PRESETS).length} presets…`}
            aria-label="Search presets"
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="fxe-search-clear" onClick={() => onQuery('')} aria-label="Clear preset search"><X size={13} /></button>
          )}
        </label>
        <div className="fxe-pgroups" role="tablist" aria-label="Preset groups">
          {PRESET_GROUPS.map((g) => (
            <button
              key={g.slug}
              type="button"
              role="tab"
              aria-selected={!query && group === g.slug}
              className={`fxe-pgroup ${!query && group === g.slug ? 'active' : ''}`}
              title={`${g.desc || g.name} (${g.effects.length})`}
              onClick={() => onPickGroup(g.slug)}
            >
              {g.name}<span>{g.effects.length}</span>
            </button>
          ))}
        </div>
        <div className="fxe-lib-meta">
          <span className="fxe-lib-name">{resultLabel.title}</span>
          <span className="fxe-lib-sub" title={resultLabel.desc}>{resultLabel.desc}</span>
        </div>
      </div>

      <div className="fxe-presets" ref={listRef}>
        {presets.length === 0 ? (
          <div className="fxe-presets-empty">
            <Search size={18} />
            <p>No presets match “{query}”.</p>
            <button type="button" className="fxe-linkbtn" onClick={() => onQuery('')}>Clear search</button>
          </div>
        ) : presets.map((p) => {
          const len = p.chain.length;
          const chain = chainLabel(p);
          return (
            <div className="fxpreset" key={p.slug} data-preset={p.slug}>
              <div className="fxpreset-head">
                <strong title={p.desc || p.name}>{p.name}</strong>
                <span className="fxpreset-len" title={`${len} effect${len === 1 ? '' : 's'} in this chain`}>{len} fx</span>
              </div>
              {p.desc && <p className="fxpreset-desc">{p.desc}</p>}
              <div className="fxpreset-chain" title={chain}>{chain}</div>
              <div className="fxpreset-actions">
                <button
                  type="button"
                  className="fxpreset-btn"
                  disabled={!hasTrack}
                  title={hasTrack ? (hasFx ? `Append “${p.name}” (${len} fx) to this track` : `Apply “${p.name}” (${len} effect${len === 1 ? '' : 's'})`) : 'Select a track first'}
                  onClick={() => onApply(p.slug, false)}
                >{hasFx ? <><Plus size={13} /> Add to chain</> : <><Sparkles size={13} /> Apply preset</>}</button>
                {hasFx && (
                  <button
                    type="button"
                    className="fxpreset-btn ghost"
                    disabled={!hasTrack}
                    title={`Replace this track's chain with “${p.name}”`}
                    onClick={() => onApply(p.slug, true)}
                  >Replace</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Add-effect picker                                                   */
/* ------------------------------------------------------------------ */

const PICKER_GROUPS = EFFECT_GROUPS.map((g) => {
  const visible = g.effects.filter((s) => EFFECTS[s] && !EFFECTS[s].hidden);
  return { ...g, visible };
}).filter((g) => g.visible.length > 0);

function pickerMetaFor(effectDef) {
  return [effectDef.subtitle, effectDef.desc].filter(Boolean).join(' ');
}

function EffectPicker({ atLimit, onPick, onClose, onLimit }) {
  const [group, setGroup] = useState(PICKER_GROUPS[0]?.slug || 'recommended');
  const [query, setQuery] = useState('');
  const inputRef = useRef(null);
  const search = query.trim().toLowerCase();
  const active = PICKER_GROUPS.find((g) => g.slug === group) || PICKER_GROUPS[0];

  useEffect(() => {
    const t = window.setTimeout(() => { try { inputRef.current?.focus({ preventScroll: true }); } catch { /* noop */ } }, 30);
    return () => window.clearTimeout(t);
  }, []);

  const list = useMemo(() => {
    if (search) {
      const out = [];
      for (const g of PICKER_GROUPS) {
        for (const slug of g.visible) {
          if (out.some((x) => x.slug === slug)) continue;
          const e = EFFECTS[slug];
          const hay = `${e.name} ${e.subtitle || ''} ${e.desc || ''} ${slug}`.toLowerCase();
          if (hay.includes(search)) out.push(e);
        }
      }
      return out;
    }
    return active ? active.visible.map((s) => EFFECTS[s]) : [];
  }, [search, active]);

  const pickGroup = (slug) => { setGroup(slug); setQuery(''); };

  return (
    <div className="fxp-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fxp" role="dialog" aria-modal="true" aria-label="Add effect">
        <header className="fxp-head">
          <div className="fxp-head-text">
            <span className="fxe-kicker"><CirclePlus size={13} /> Add effect</span>
            <strong>{search ? `Search results for “${query.trim()}”` : active?.name}</strong>
            <small>{search ? `${list.length} effect${list.length === 1 ? '' : 's'} found` : active?.desc || 'Pick an effect to add to the end of this track’s chain.'}</small>
          </div>
          <button type="button" className="fxe-iconbtn" onClick={onClose} aria-label="Close add effect picker" title="Close"><X size={17} /></button>
        </header>
        <div className="fxp-searchrow">
          <label className="fxe-search wide">
            <Search size={15} aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search all ${Object.values(EFFECTS).filter((e) => !e.hidden).length} effects…`}
              aria-label="Search effects"
              autoComplete="off"
              spellCheck={false}
            />
            {query && (
              <button type="button" className="fxe-search-clear" onClick={() => setQuery('')} aria-label="Clear effect search"><X size={13} /></button>
            )}
          </label>
        </div>
        {atLimit && (
          <div className="fxp-limit" role="status">
            <Info size={14} /> This track already has {MAX_EFFECTS_PER_TRACK} effects — remove one to add another.
          </div>
        )}
        <div className="fxp-main">
          <nav className="fxp-nav" aria-label="Effect groups">
            {PICKER_GROUPS.map((g) => (
              <button
                key={g.slug}
                type="button"
                className={`fxp-navbtn ${!search && group === g.slug ? 'active' : ''}`}
                aria-current={!search && group === g.slug ? 'true' : undefined}
                title={g.desc || g.name}
                onClick={() => pickGroup(g.slug)}
              >
                <i style={{ background: GROUP_COLOR[g.slug] || '#3f4756' }} aria-hidden="true" />
                <span>{g.name}</span>
                <em>{g.visible.length}</em>
              </button>
            ))}
          </nav>
          <div className="fxp-grid" role="list">
            {list.length === 0 ? (
              <div className="fxp-empty">
                <Search size={20} />
                <p>No effects match “{query.trim()}”.</p>
                <button type="button" className="fxe-linkbtn" onClick={() => setQuery('')}>Clear search</button>
              </div>
            ) : list.map((e) => {
              const blocked = atLimit;
              return (
                <button
                  key={e.slug}
                  type="button"
                  role="listitem"
                  className={`fxp-item ${blocked ? 'is-blocked' : ''}`}
                  data-effect={e.slug}
                  title={blocked ? `Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)` : `Add ${e.name}`}
                  onClick={() => {
                    if (blocked) { onLimit(); return; }
                    onPick(e.slug);
                  }}
                >
                  <i className="fxp-item-bar" style={{ background: paletteFor(e)['--fx-bg'] }} aria-hidden="true" />
                  <span className="fxp-item-text">
                    <strong>{e.name}{e.isNew && <em className="fxp-new">New</em>}</strong>
                    <small>{e.subtitle || e.desc || 'Effect'}</small>
                  </span>
                  <span className="fxp-item-add" aria-hidden="true"><Plus size={15} /></span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export default function EffectsPanel({
  open, onClose, track, tracks, onPickTrack, scope = '', scopeOptions = null, onPickScope,
  onAddEffect, onApplyPreset, onRemoveEffect, onToggleBypass, onSetParam, onMoveEffect, onClearEffects, onLimit, onUpdateEffect,
}) {
  const [showLib, setShowLib] = useState(true);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(PRESET_GROUPS[0]?.slug || 'vocals');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [clearArm, setClearArm] = useState(false);
  const [drag, setDrag] = useState(null); // { from, id }
  const [overIndex, setOverIndex] = useState(-1);
  const dragRef = useRef(null);
  const listRef = useRef(null);
  const prevCountRef = useRef(0);
  const pickerOpenRef = useRef(false);
  pickerOpenRef.current = pickerOpen;

  const effects = track?.effects || [];
  const count = effects.length;
  const atLimit = count >= MAX_EFFECTS_PER_TRACK;
  const hasTrack = Boolean(track);
  const hasFx = count > 0;

  /* Reset transient state when switching tracks / closing. */
  useEffect(() => {
    setPickerOpen(false);
    setClearArm(false);
    setDrag(null);
    dragRef.current = null;
    setOverIndex(-1);
    prevCountRef.current = track?.effects?.length || 0;
  }, [track?.id]);

  useEffect(() => {
    if (!open) { setPickerOpen(false); setClearArm(false); setDrag(null); }
  }, [open]);

  useEffect(() => {
    if (!clearArm) return undefined;
    const t = window.setTimeout(() => setClearArm(false), 3500);
    return () => window.clearTimeout(t);
  }, [clearArm]);

  /* Scroll the chain to the newest pedal as effects are added. */
  const lastId = effects[count - 1]?.id;
  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = count;
    if (count <= prev || !lastId) return;
    const wrap = listRef.current;
    if (!wrap) return;
    const el = wrap.querySelector(`[data-fx-id="${lastId}"]`);
    if (!el) return;
    if (wrap.scrollWidth > wrap.clientWidth + 2) {
      wrap.scrollTo({ left: Math.max(0, el.offsetLeft - wrap.clientWidth + el.offsetWidth + 16), behavior: 'smooth' });
    } else if (wrap.scrollHeight > wrap.clientHeight + 2) {
      wrap.scrollTo({ top: Math.max(0, el.offsetTop - wrap.clientHeight + el.offsetHeight + 16), behavior: 'smooth' });
    }
  }, [count, lastId]);

  /* Escape closes the picker first, then the panel (capture so the Studio
     keyboard handler does not also clear the clip selection). */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (pickerOpenRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPickerOpen(false);
        return;
      }
      const inPanelInput = e.target?.closest?.('.fxe') && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT');
      if (inPanelInput) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.target.value) {
          if (e.target.closest('.fxe-search')) { setQuery(''); e.target.value = ''; }
        } else {
          e.target.blur();
          onClose?.();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  /* Preset results */
  const search = query.trim().toLowerCase();
  const activeGroup = PRESET_GROUPS.find((g) => g.slug === group) || PRESET_GROUPS[0];
  const presetList = useMemo(() => {
    if (search) {
      return Object.values(PRESETS).filter((p) => {
        if (p.name.toLowerCase().includes(search) || (p.desc || '').toLowerCase().includes(search)) return true;
        return p.chain.some((c) => (EFFECTS[c.slug]?.name || '').toLowerCase().includes(search));
      });
    }
    return (activeGroup?.effects || []).map((slug) => PRESETS[slug]).filter(Boolean);
  }, [search, activeGroup]);
  const resultLabel = useMemo(() => {
    if (search) return { title: `Results · ${presetList.length}`, desc: `Presets matching “${query.trim()}” across all groups` };
    return { title: `${activeGroup?.name || 'Presets'} · ${presetList.length}`, desc: activeGroup?.desc || '' };
  }, [search, presetList.length, activeGroup, query]);

  const pickGroup = useCallback((slug) => { setGroup(slug); setQuery(''); }, []);

  const applyPreset = useCallback((slug, replace) => {
    if (!track) return;
    const ok = onApplyPreset(slug, { replace });
    if (ok && isMobileViewport()) setShowLib(false);
  }, [track, onApplyPreset]);

  const addEffect = useCallback((slug) => {
    if (!track) return;
    const ok = onAddEffect(slug);
    if (ok) {
      setPickerOpen(false);
      if (isMobileViewport()) setShowLib(false);
    }
  }, [track, onAddEffect]);

  const openPicker = useCallback(() => {
    if (!track) return;
    if (atLimit) onLimit?.();
    if (isMobileViewport()) setShowLib(false);
    setPickerOpen(true);
  }, [track, atLimit, onLimit]);

  const clearEffects = useCallback(() => {
    if (!hasFx) return;
    if (!clearArm) { setClearArm(true); return; }
    setClearArm(false);
    onClearEffects();
  }, [hasFx, clearArm, onClearEffects]);

  /* Pointer drag reorder (works in the horizontal desktop chain and the
     vertical mobile stack). */
  const onDragStart = useCallback((index, id, e) => {
    dragRef.current = { from: index, id, pointerId: e.pointerId };
    setDrag({ from: index, id });
    setOverIndex(index);
  }, []);
  const onDragMove = useCallback((e) => {
    const d = dragRef.current;
    const wrap = listRef.current;
    if (!d || !wrap) return;
    const cards = Array.from(wrap.querySelectorAll('[data-fx-id]'));
    let best = d.from;
    let bestDist = Infinity;
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dist = Math.hypot(e.clientX - cx, (e.clientY - cy) * 1.35);
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
    // Auto-scroll near the edges of a scrollable chain.
    const wr = wrap.getBoundingClientRect();
    if (wrap.scrollWidth > wrap.clientWidth + 2) {
      if (e.clientX < wr.left + 44) wrap.scrollLeft -= 14;
      else if (e.clientX > wr.right - 44) wrap.scrollLeft += 14;
    } else if (wrap.scrollHeight > wrap.clientHeight + 2) {
      if (e.clientY < wr.top + 44) wrap.scrollTop -= 12;
      else if (e.clientY > wr.bottom - 44) wrap.scrollTop += 12;
    }
    setOverIndex((prev) => (prev === best ? prev : best));
  }, []);
  const onDragEnd = useCallback((e) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    setOverIndex(-1);
    if (!d) return;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* noop */ }
    // Read the last highlighted index from a ref-free closure via DOM state is
    // unreliable; recompute the closest card on pointer-up instead.
    const wrap = listRef.current;
    let target = d.from;
    if (wrap) {
      const cards = Array.from(wrap.querySelectorAll('[data-fx-id]'));
      let bestDist = Infinity;
      for (let i = 0; i < cards.length; i++) {
        const r = cards[i].getBoundingClientRect();
        const dist = Math.hypot(e.clientX - (r.left + r.width / 2), (e.clientY - (r.top + r.height / 2)) * 1.35);
        if (dist < bestDist) { bestDist = dist; target = i; }
      }
    }
    if (target !== d.from) onMoveEffect(d.from, target);
  }, [onMoveEffect]);

  if (!open) return null;

  const trackFxTotal = tracks.reduce((n, t) => n + (t.effects?.length || 0), 0);

  return (
    <section className={`fxe ${showLib ? 'show-lib' : ''}`} role="region" aria-label="Track effects">
      <header className="fxe-top">
        <div className="fxe-top-left">
          <span className="fxe-logo" aria-hidden="true"><SlidersHorizontal size={15} /></span>
          <strong className="fxe-title">Effects</strong>
          <label className="fxe-tracksel" title="Switch the track whose effects you are editing">
            <span className="fxe-track-dot" style={{ background: track?.color || '#5b6472' }} aria-hidden="true" />
            {Array.isArray(scopeOptions) && scopeOptions.length > 0 ? (
              <select
                aria-label="Chain with effects"
                value={scope || track?.id || ''}
                onChange={(e) => { if (e.target.value) (onPickScope || onPickTrack)?.(e.target.value); }}
              >
                {!track && <option value="">Select a chain…</option>}
                {['Tracks', 'Buses', 'Master'].map((grp) => {
                  const items = scopeOptions.filter((o) => o.group === grp);
                  if (!items.length) return null;
                  return (
                    <optgroup key={grp} label={grp}>
                      {items.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </optgroup>
                  );
                })}
              </select>
            ) : tracks.length === 0 ? (
              <select aria-label="Track with effects" value="" disabled>
                <option value="">No tracks yet</option>
              </select>
            ) : (
              <select
                aria-label="Track with effects"
                value={track?.id || ''}
                onChange={(e) => { if (e.target.value) onPickTrack(e.target.value); }}
              >
                {!track && <option value="">Select a track…</option>}
                {tracks.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} · {(t.effects || []).length} fx</option>
                ))}
              </select>
            )}
          </label>
          {hasTrack && <span className="fxe-track-hint" title={scope === 'master' ? 'Master effects process the final stereo mix.' : String(scope).startsWith('bus:') ? 'Bus effects process every track routed or sent to this bus.' : 'Effects only process audio on this track. Each track keeps its own chain.'}>{scope === 'master' ? 'master bus chain' : String(scope).startsWith('bus:') ? 'bus chain' : 'per-track chain'}</span>}
        </div>
        <div className="fxe-top-right">
          {hasTrack && (
            <span className={`fxe-count ${atLimit ? 'is-full' : ''}`} title={`${count} of ${MAX_EFFECTS_PER_TRACK} effects used on this track`}>
              <AudioLines size={12} aria-hidden="true" /> {count}/{MAX_EFFECTS_PER_TRACK}
            </span>
          )}
          <button
            type="button"
            className={`fxe-tbtn fxe-libtoggle ${showLib ? 'is-on' : ''}`}
            aria-pressed={showLib}
            title={showLib ? 'Hide preset library' : 'Show preset library'}
            onClick={() => setShowLib((v) => !v)}
          >
            <Library size={14} /><span>Presets</span>
          </button>
          <button type="button" className="fxe-iconbtn" onClick={onClose} aria-label="Close effects panel" title="Close effects (Esc)">
            <X size={17} />
          </button>
        </div>
      </header>

      <div className="fxe-body">
        <PresetLibrary
          presets={presetList}
          query={query}
          onQuery={setQuery}
          group={group}
          onPickGroup={pickGroup}
          resultLabel={resultLabel}
          hasFx={hasFx}
          hasTrack={hasTrack}
          onApply={applyPreset}
        />

        <div className="fxe-chain">
          {hasTrack ? (
            <>
              <div className="fxe-chain-bar">
                <div className="fxe-chain-bar-left">
                  <span className="fxe-kicker"><SlidersHorizontal size={12} /> Signal chain</span>
                  <span className="fxe-chain-track" title={`Track: ${track.name}`}>
                    <i style={{ background: track.color }} aria-hidden="true" />{track.name}
                  </span>
                  <span className="fxe-chain-flow" aria-hidden="true">{scope === 'master' ? 'Mix bus → master effects → output' : String(scope).startsWith('bus:') ? 'Bus input → effects → return to master' : 'Input → effects → fader → master'}</span>
                </div>
                <div className="fxe-chain-bar-right">
                  {atLimit && <span className="fxe-limit-tag" role="status">Limit reached</span>}
                  {hasFx && (
                    <button
                      type="button"
                      className={`fxe-tbtn fxe-clear ${clearArm ? 'is-arm' : ''}`}
                      onClick={clearEffects}
                      title={clearArm ? 'Click again to remove every effect from this track' : 'Remove all effects from this track'}
                    >
                      <Trash2 size={13} /><span>{clearArm ? 'Confirm clear' : 'Clear'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={`fxe-add ${atLimit ? 'is-full' : ''}`}
                    onClick={openPicker}
                    aria-label="Add effect"
                    title={atLimit ? `Maximum amount of effects reached (${MAX_EFFECTS_PER_TRACK} per track)` : 'Add an effect to this track'}
                  >
                    <Plus size={15} /><span>Add Effect</span>
                  </button>
                </div>
              </div>

              {count === 0 ? (
                <div className="fxe-empty">
                  <div className="fxe-empty-card">
                    <span className="fxe-empty-icon"><SlidersHorizontal size={24} /></span>
                    <h3>No effects on {scope === 'master' ? 'the master bus' : String(scope).startsWith('bus:') ? `bus “${track.name.replace(/^Bus · /, '')}”` : 'this track'} yet</h3>
                    <p>Shape your sound with amps, EQs, compressors, delays, reverbs and more — or apply a ready-made chain from the preset library.</p>
                    <button type="button" className="fxe-add big" onClick={openPicker}>
                      <Plus size={16} /><span>Add Effect</span>
                    </button>
                    <span className="fxe-empty-tip">
                      {trackFxTotal > 0 ? 'Other tracks already have effects — switch tracks above.' : `Up to ${MAX_EFFECTS_PER_TRACK} effects per track. Changes play back live and save with your project.`}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="fxe-chain-list" ref={listRef} data-count={count}>
                  {effects.map((entry, i) => (
                    <PedalCard
                      key={entry.id}
                      entry={entry}
                      index={i}
                      total={count}
                      dragging={drag?.id === entry.id}
                      dropTarget={Boolean(drag) && overIndex === i && drag?.id !== entry.id}
                      onSetParam={onSetParam}
                      onRemove={onRemoveEffect}
                      onToggleBypass={onToggleBypass}
                      onMove={onMoveEffect}
                      onUpdate={onUpdateEffect}
                      tracks={tracks}
                      onDragStart={onDragStart}
                      onDragMove={onDragMove}
                      onDragEnd={onDragEnd}
                    />
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="fxe-empty">
              <div className="fxe-empty-card pick">
                <span className="fxe-empty-icon"><AudioLines size={24} /></span>
                <h3>{tracks.length === 0 ? 'Add a track first' : 'Pick a track to shape its sound'}</h3>
                <p>{tracks.length === 0 ? 'Effects live on tracks. Add a track or drop in some audio on the timeline, then come back here.' : 'Every track has its own pedal chain. Choose one to start building its sound:'}</p>
                {tracks.length > 0 && (
                  <div className="fxe-trackpick" role="list">
                    {tracks.map((t) => (
                      <button key={t.id} type="button" role="listitem" className="fxe-trackbtn" onClick={() => onPickTrack(t.id)}>
                        <i style={{ background: t.color }} aria-hidden="true" />
                        <strong>{t.name}</strong>
                        <small>{(t.effects || []).length}/{MAX_EFFECTS_PER_TRACK} fx</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {pickerOpen && (
        <EffectPicker
          atLimit={atLimit}
          onPick={addEffect}
          onClose={() => setPickerOpen(false)}
          onLimit={onLimit}
        />
      )}
    </section>
  );
}
