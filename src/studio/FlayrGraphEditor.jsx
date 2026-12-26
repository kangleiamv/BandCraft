/**
 * Flayr Tune — Graph mode editor.
 *
 * Canvas-based timeline editor matching the original plug-in's GraphEditor:
 * captured pitch trace, semitone grid, note bars, exact-pitch trace, DRAW /
 * LINE / NOTE / ERASE tools, SNAP TO SCALE, UNDO, CLEAR VIEW, FOLLOW, zoom and
 * scroll, with sparse graph edits persisted on the track and applied live to
 * the running worklet.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FLAYR_GRAPH_CAPACITY, FLAYR_GRAPH_MODE_EXACT, FLAYR_GRAPH_MODE_NONE, FLAYR_GRAPH_MODE_NOTE,
  decodeFlayrInput, flayrGraphIndexFor, flayrGraphSecondsAt, flayrScalePitchClasses,
} from './flayrTuneCatalog.js';
import {
  FLAYR_UI, brighter, fitCanvas, localPoint, noteName, rgba, roundRect, setUiFont, wrapCanvasText,
} from './flayrCanvas.js';

const CAP = FLAYR_GRAPH_CAPACITY;
const MODE_NONE = FLAYR_GRAPH_MODE_NONE;
const MODE_EXACT = FLAYR_GRAPH_MODE_EXACT;
const MODE_NOTE = FLAYR_GRAPH_MODE_NOTE;
const MAX_UNDO = 40;

const TOOL_TIPS = {
  track: 'Capture the sung pitch while the song plays',
  draw: 'Freehand: the output follows exactly what you draw',
  line: 'Straight line between two points (slides, held notes)',
  note: "Drag a note onto a semitone; the singer's vibrato is kept",
  erase: 'Remove edits; erased spots go back to automatic correction',
  snap: 'Turn everything visible into notes on the current scale (vibrato kept)',
  clear: 'Remove every edit in view',
};

const lineBright = brighter(FLAYR_UI.line, 0.35);

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

function geomForWidthHeight(W, H) {
  return { x: 40, y: 6, w: Math.max(1, W - 40), h: Math.max(1, H - 12) };
}

function xFor(view, c, seconds) {
  return c.x + ((seconds - view.start) / view.length) * c.w;
}

function yFor(view, c, note) {
  return c.y + c.h - ((note - view.low) / (view.high - view.low)) * c.h;
}

function secondsAt(view, c, x) {
  return view.start + ((x - c.x) / c.w) * view.length;
}

function noteAt(view, c, y) {
  return clamp(0, 127, view.low + ((c.y + c.h - y) / c.h) * (view.high - view.low));
}

function median(values) {
  if (!values.length) return NaN;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function cppRound(v) { return v < 0 ? -Math.round(-v) : Math.round(v); }

export default function FlayrGraphEditor({
  trackId, cfg, cfgRef, rtRef, scaleFallbackRef, patch, subscribeMeter, getChain,
  playing, playhead,
}) {
  const canvasRef = useRef(null);
  const bodyRef = useRef(null);
  const [tool, setToolState] = useState('draw');
  const [follow, setFollowState] = useState(true);
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const followRef = useRef(follow);
  followRef.current = follow;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const cfgLocalRef = useRef(cfg);
  cfgLocalRef.current = cfg;
  const patchRef = useRef(patch);
  patchRef.current = patch;
  const getChainRef = useRef(getChain);
  getChainRef.current = getChain;

  /* Local view of the captured pitch track + sparse edits. */
  const inputsRef = useRef(null);
  const extentRef = useRef(0);
  const editsRef = useRef(null);
  const viewRef = useRef(null);
  const dragRef = useRef(null);
  const undoStackRef = useRef([]);
  const redrawRef = useRef(() => {});

  if (!inputsRef.current) {
    const arr = new Float32Array(CAP);
    arr.fill(NaN);
    const dec = decodeFlayrInput(cfgLocalRef.current?.graphInput || '');
    const n = Math.min(dec.samples.length, CAP);
    for (let i = 0; i < n; i++) arr[i] = dec.samples[i];
    inputsRef.current = arr;
    extentRef.current = Math.min(dec.extent, CAP);
  }
  if (!editsRef.current) {
    const m = new Map();
    let ext = extentRef.current;
    for (const e of cfgLocalRef.current?.graphEdits || []) {
      m.set(e[0], [e[0], e[1], e[2]]);
      if (e[0] + 1 > ext) ext = e[0] + 1;
    }
    editsRef.current = m;
    extentRef.current = Math.min(CAP, ext);
  }
  if (!viewRef.current) {
    viewRef.current = { start: 0, length: 8, low: 48, high: 72, userMoved: false, placed: false };
  }

  const lastEditsCfgRef = useRef(cfg.graphEdits);
  const lastGuideCfgRef = useRef(cfg.graphInput || '');
  const lastGuideDecodedRef = useRef(null);

  /* Keep local sparse edits in sync when the persisted config changes (global
     undo, reload, etc.). Ignore config echoes while a local drag is active. */
  useEffect(() => {
    if (lastEditsCfgRef.current === cfg.graphEdits) return;
    lastEditsCfgRef.current = cfg.graphEdits;
    if (dragRef.current) return;
    const m = new Map();
    let ext = extentRef.current;
    for (const e of cfg.graphEdits || []) {
      m.set(e[0], [e[0], e[1], e[2]]);
      if (e[0] + 1 > ext) ext = e[0] + 1;
    }
    editsRef.current = m;
    extentRef.current = Math.min(CAP, ext);
    redrawRef.current();
  }, [cfg.graphEdits]);

  /* Merge persisted captured pitch (flushed from the live meter cache) into the
     local input trace. NaN entries are gaps; live captures already set them. */
  useEffect(() => {
    const s = cfg.graphInput || '';
    if (s === lastGuideCfgRef.current) return;
    lastGuideCfgRef.current = s;
    const dec = decodeFlayrInput(s);
    const arr = inputsRef.current;
    let changed = false;
    const n = Math.min(dec.samples.length, CAP);
    for (let i = 0; i < n; i++) {
      const v = dec.samples[i];
      if (Number.isFinite(v)) {
        lastGuideDecodedRef.current = null;
        if (arr[i] !== v) { arr[i] = v; changed = true; }
      }
    }
    if (dec.extent > extentRef.current) extentRef.current = Math.min(CAP, dec.extent);
    if (changed) redrawRef.current();
  }, [cfg.graphInput]);

  /* Live captured pitch arrives with meter updates. */
  useEffect(() => {
    if (typeof subscribeMeter !== 'function') return undefined;
    const unsub = subscribeMeter(trackId, (msg) => {
      if (!msg) return;
      const caps = msg.captures;
      if (!Array.isArray(caps) || !caps.length) return;
      const arr = inputsRef.current;
      let maxIdx = -1;
      for (let ci = 0; ci < caps.length; ci++) {
        const pair = caps[ci];
        if (!Array.isArray(pair)) continue;
        const idx = Number(pair[0]) | 0;
        if (idx < 0 || idx >= CAP) continue;
        const raw = pair[1];
        const note = raw === null || raw === undefined ? NaN : Number(raw);
        arr[idx] = Number.isFinite(note) ? note : NaN;
        if (idx > maxIdx) maxIdx = idx;
      }
      if (maxIdx + 1 > extentRef.current) extentRef.current = maxIdx + 1;
    });
    return unsub;
  }, [trackId, subscribeMeter]);

  const getMask = useCallback(() => {
    const rt = rtRef.current;
    if (rt && Number.isFinite(rt.activeMask)) return rt.activeMask;
    return scaleFallbackRef.current
      || (flayrScalePitchClasses(cfgLocalRef.current?.key, cfgLocalRef.current?.scale) & 0x0fff);
  }, [rtRef, scaleFallbackRef]);

  const applyLive = useCallback((deltas) => {
    if (!deltas || !deltas.length) return;
    const ch = getChainRef.current ? getChainRef.current(trackId) : null;
    if (!ch) return;
    if (typeof ch.applyGraphEdits === 'function') {
      try { ch.applyGraphEdits(deltas); } catch { /* noop */ }
    } else if (typeof ch.setGraphEdit === 'function') {
      for (const d of deltas) {
        try { ch.setGraphEdit(d[0], d[1], d[2]); } catch { /* noop */ }
      }
    }
  }, [trackId]);

  const editsArray = useCallback(() => {
    const m = editsRef.current;
    if (!m || !m.size) return [];
    return Array.from(m.values()).sort((a, b) => a[0] - b[0]);
  }, []);

  const persistEdits = useCallback(() => {
    const arr = editsArray();
    try {
      patchRef.current?.({ graphEdits: arr }, { coalesceKey: 'flayr-graph-edit', coalesceMs: 1200 });
    } catch { /* noop */ }
  }, [editsArray]);

  const pushUndo = useCallback((start, end) => {
    const a = Math.max(0, Math.trunc(start));
    const b = Math.min(CAP, Math.trunc(end));
    if (b <= a) return;
    const targets = new Float32Array(b - a);
    targets.fill(NaN);
    const modes = new Uint8Array(b - a);
    const edits = editsRef.current;
    for (let i = a; i < b; i++) {
      const e = edits.get(i);
      if (e) { targets[i - a] = e[1]; modes[i - a] = e[2]; }
    }
    const stack = undoStackRef.current;
    stack.push({ start: a, targets, modes });
    if (stack.length > MAX_UNDO) stack.shift();
  }, []);

  const writeRange = useCallback((a0, b0, noteA0, noteB0, mode) => {
    let a = a0, b = b0, noteA = noteA0, noteB = noteB0;
    if (a > b) {
      const t = a; a = b; b = t;
      const n = noteA; noteA = noteB; noteB = n;
    }
    const first = Math.max(a, 0);
    const last = Math.min(b, CAP - 1);
    if (first > last) return;
    const edits = editsRef.current;
    const deltas = [];
    for (let i = first; i <= last; i++) {
      if (mode === MODE_NONE) {
        if (edits.has(i)) {
          edits.delete(i);
          deltas.push([i, NaN, MODE_NONE]);
        }
      } else {
        const t = b === a ? 0 : (i - a) / (b - a);
        const note = noteA + t * (noteB - noteA);
        edits.set(i, [i, note, mode]);
        if (i + 1 > extentRef.current) extentRef.current = i + 1;
        deltas.push([i, note, mode]);
      }
    }
    applyLive(deltas);
  }, [applyLive]);

  const undo = useCallback(() => {
    const stack = undoStackRef.current;
    const u = stack.pop();
    if (!u) return;
    const edits = editsRef.current;
    const deltas = [];
    const n = u.targets.length;
    for (let k = 0; k < n; k++) {
      const idx = u.start + k;
      const mode = u.modes[k];
      const cur = edits.get(idx);
      if (mode === MODE_EXACT || mode === MODE_NOTE) {
        const target = u.targets[k];
        if (!cur || cur[1] !== target || cur[2] !== mode) {
          edits.set(idx, [idx, target, mode]);
          if (idx + 1 > extentRef.current) extentRef.current = Math.min(CAP, idx + 1);
          deltas.push([idx, target, mode]);
        }
      } else if (cur) {
        edits.delete(idx);
        deltas.push([idx, NaN, MODE_NONE]);
      }
    }
    applyLive(deltas);
    persistEdits();
    redrawRef.current();
  }, [applyLive, persistEdits]);

  const snapVisible = useCallback(() => {
    const view = viewRef.current;
    const a = Math.max(0, flayrGraphIndexFor(view.start));
    const b = Math.min(CAP - 1, flayrGraphIndexFor(view.start + view.length));
    pushUndo(a, b + 1);
    const mask = getMask();
    if (mask === 0) { redrawRef.current(); return; }
    const arr = inputsRef.current;
    const edits = editsRef.current;
    const deltas = [];
    let current = -1;
    const halfWin = 8;
    for (let i = a; i <= b; i++) {
      if (!Number.isFinite(arr[i])) { current = -1; continue; }
      const w = [];
      const lo = Math.max(0, i - halfWin);
      const hi = Math.min(CAP - 1, i + halfWin);
      for (let k = lo; k <= hi; k++) {
        if (Number.isFinite(arr[k])) w.push(arr[k]);
      }
      const centre = median(w);
      if (!Number.isFinite(centre)) { current = -1; continue; }
      let best = -1;
      let bestDist = 1e9;
      const rc = cppRound(centre);
      for (let k = rc - 6; k <= rc + 6; k++) {
        const pc = ((k % 12) + 12) % 12;
        if (!((mask >> pc) & 1)) continue;
        const dist = Math.abs(k - centre);
        if (dist < bestDist) { bestDist = dist; best = k; }
      }
      if (best < 0) continue;
      if (current < 0 || Math.abs(current - centre) > bestDist + 0.25) current = best;
      edits.set(i, [i, current, MODE_NOTE]);
      if (i + 1 > extentRef.current) extentRef.current = i + 1;
      deltas.push([i, current, MODE_NOTE]);
    }
    applyLive(deltas);
    persistEdits();
    redrawRef.current();
  }, [applyLive, getMask, persistEdits, pushUndo]);

  const clearVisible = useCallback(() => {
    const view = viewRef.current;
    const a = Math.max(0, flayrGraphIndexFor(view.start));
    const b = Math.min(CAP - 1, flayrGraphIndexFor(view.start + view.length));
    pushUndo(a, b + 1);
    writeRange(a, b, NaN, NaN, MODE_NONE);
    persistEdits();
    redrawRef.current();
  }, [persistEdits, pushUndo, writeRange]);

  /* Keep latest callbacks for the keyboard listener. */
  const actionsRef = useRef({});
  actionsRef.current = { undo };

  /* Cmd/Ctrl+Z undoes graph edits while Graph mode is open. */
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const t = e.target;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      actionsRef.current.undo?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  /* Main 40 Hz paint loop. */
  useEffect(() => {
    let alive = true;
    const draw = () => {
      if (!alive) return;
      const canvas = canvasRef.current;
      const body = bodyRef.current;
      const fit = fitCanvas(canvas);
      if (!fit || !body) return;
      const { ctx, w: W, h: H } = fit;
      const rt = rtRef.current || {};
      const view = viewRef.current;
      const cfgNow = cfgLocalRef.current || {};
      const edits = editsRef.current;
      const arr = inputsRef.current;
      const c = geomForWidthHeight(W, H);
      const mask = Number.isFinite(rt.activeMask) ? rt.activeMask : (scaleFallbackRef.current || 0);
      const head = Number(playheadRef.current) || 0;
      const rolling = !!playingRef.current;

      /* refresh(): auto-place the pitch view and follow the playhead. */
      const sampleInput = (idx) => (idx >= 0 && idx < CAP ? arr[idx] : NaN);
      if (!view.userMoved && !dragRef.current) {
        const a = Math.max(0, flayrGraphIndexFor(view.start));
        const b = Math.min(CAP - 1, flayrGraphIndexFor(view.start + view.length));
        const seen = [];
        for (let i = a; i <= b; i += 4) {
          const v = sampleInput(i);
          if (Number.isFinite(v)) seen.push(v);
        }
        if (seen.length) {
          const med = median(seen);
          const span = view.high - view.low;
          if (!view.placed || Math.abs(med - (view.low + span * 0.5)) > span * 0.25) {
            view.low = Math.round(med - span * 0.5);
            view.high = view.low + span;
            view.placed = true;
          }
        }
      }
      if (followRef.current && rolling && !dragRef.current) {
        if (head < view.start + view.length * 0.1 || head > view.start + view.length * 0.7) {
          view.start = Math.max(0, head - view.length * 0.3);
        }
        const now = sampleInput(flayrGraphIndexFor(head));
        if (Number.isFinite(now) && (now < view.low + 2 || now > view.high - 2)) {
          const span = view.high - view.low;
          view.low = Math.round(now - span * 0.5);
          view.high = view.low + span;
        }
      }

      /* Panel background. */
      roundRect(ctx, 0, 0, W, H, 8);
      ctx.fillStyle = FLAYR_UI.panel;
      ctx.fill();

      /* Semitone grid (scale notes brighter) + note labels in the left gutter. */
      const nLo = Math.floor(view.low);
      const nHi = Math.ceil(view.high);
      setUiFont(ctx, 11, false);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      for (let n = nLo; n <= nHi; n++) {
        const y = yFor(view, c, n);
        if (y < c.y - 1 || y > c.y + c.h + 1) continue;
        const pc = ((n % 12) + 12) % 12;
        const on = ((mask >> pc) & 1) !== 0;
        ctx.strokeStyle = on ? lineBright : rgba(FLAYR_UI.line, 0.4);
        ctx.lineWidth = 1;
        ctx.beginPath();
        const ly = Math.trunc(y) + 0.5;
        ctx.moveTo(c.x, ly); ctx.lineTo(c.x + c.w, ly);
        ctx.stroke();
        ctx.fillStyle = on ? rgba(FLAYR_UI.text, 0.85) : rgba(FLAYR_UI.dim, 0.45);
        ctx.fillText(noteName(n), c.x - 4, y);
      }

      /* Seconds grid + labels. */
      const step = view.length > 30 ? 5 : view.length > 12 ? 2 : view.length > 4 ? 1 : 0.25;
      setUiFont(ctx, 10, false);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const firstLine = Math.ceil(view.start / step) * step;
      const numLines = Number.isFinite(firstLine)
        ? clamp(0, 64, Math.ceil((view.start + view.length - firstLine) / step)) : 0;
      let lastLabelRight = -Infinity;
      for (let line = 0; line < numLines; line++) {
        const t = firstLine + line * step;
        const x = xFor(view, c, t);
        if (x < c.x - 1 || x > c.x + c.w + 1) continue;
        ctx.strokeStyle = rgba(FLAYR_UI.line, 0.6);
        ctx.lineWidth = 1;
        ctx.beginPath();
        const lx = Math.trunc(x) + 0.5;
        ctx.moveTo(lx, c.y); ctx.lineTo(lx, c.y + c.h);
        ctx.stroke();
        ctx.fillStyle = FLAYR_UI.dim;
        const mm = Math.trunc(t / 60);
        const sec = t - mm * 60;
        const label = `${mm}:${sec.toFixed(2).padStart(5, '0')}`;
        const labelW = ctx.measureText(label).width;
        const labelX = Math.max(c.x + 2, Math.min(x + 3, W - 4 - labelW));
        /* Narrow canvases: skip overlapping time labels instead of stacking them. */
        if (labelX >= lastLabelRight + 5) {
          ctx.fillText(label, labelX, c.y + c.h - 14 + 6);
          lastLabelRight = labelX + labelW;
        }
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(c.x, c.y, c.w, c.h);
      ctx.clip();

      const i0 = Math.max(0, flayrGraphIndexFor(view.start) - 1);
      const i1 = Math.min(CAP - 1, flayrGraphIndexFor(view.start + view.length) + 1);
      const stride = Math.max(1, Math.trunc((i1 - i0) / Math.max(1, Math.trunc(c.w))));

      const trace = (valueAt, colour, width) => {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let drawing = false;
        for (let i = i0; i <= i1; i += stride) {
          const v = valueAt(i);
          if (!Number.isFinite(v)) { drawing = false; continue; }
          const x = xFor(view, c, flayrGraphSecondsAt(i));
          const y = yFor(view, c, v);
          if (drawing) ctx.lineTo(x, y);
          else { ctx.moveTo(x, y); drawing = true; }
        }
        ctx.stroke();
      };

      /* Captured input trace. */
      trace((i) => arr[i], rgba(FLAYR_UI.dim, 0.8), 1.5);

      /* Note edits: held bars on the target semitone. */
      const barH = Math.max(6, (c.h / (view.high - view.low)) * 0.7);
      for (let i = i0; i <= i1;) {
        const ei = edits.get(i);
        if (!ei || ei[2] !== MODE_NOTE) { i++; continue; }
        const note = ei[1];
        let j = i + 1;
        while (j <= i1) {
          const ej = edits.get(j);
          if (!ej || ej[2] !== MODE_NOTE || ej[1] !== note) break;
          j++;
        }
        const x0 = xFor(view, c, flayrGraphSecondsAt(i));
        const x1 = xFor(view, c, flayrGraphSecondsAt(j));
        const y = yFor(view, c, note) - barH * 0.5;
        const wBar = Math.max(2, x1 - x0);
        roundRect(ctx, x0, y, wBar, barH, 4);
        ctx.fillStyle = rgba(FLAYR_UI.accent, 0.22);
        ctx.fill();
        ctx.strokeStyle = rgba(FLAYR_UI.accent, 0.7);
        ctx.lineWidth = 1;
        ctx.stroke();
        i = j;
      }

      /* Exact edits trace. */
      trace((i) => {
        const e = edits.get(i);
        return e && e[2] === MODE_EXACT ? e[1] : NaN;
      }, FLAYR_UI.accent, 2.4);

      /* Line / note drag preview. */
      const drag = dragRef.current;
      const curTool = toolRef.current;
      if (drag && (curTool === 'line' || curTool === 'note')) {
        const yA = curTool === 'note'
          ? yFor(view, c, Math.round(noteAt(view, c, drag.down.y))) : drag.down.y;
        const yB = curTool === 'note' ? yA : drag.last.y;
        ctx.strokeStyle = FLAYR_UI.accent2;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(drag.down.x, yA);
        ctx.lineTo(drag.last.x, yB);
        ctx.stroke();
      }

      /* Playhead. */
      const px = xFor(view, c, head);
      ctx.strokeStyle = rgba(FLAYR_UI.text, rolling ? 0.9 : 0.4);
      ctx.lineWidth = 1;
      ctx.beginPath();
      const plx = Math.trunc(px) + 0.5;
      ctx.moveTo(plx, c.y); ctx.lineTo(plx, c.y + c.h);
      ctx.stroke();

      /* Empty-state hint — centred, wrapped on narrow canvases. */
      if (extentRef.current === 0) {
        const narrow = W < 520;
        setUiFont(ctx, narrow ? 12 : 14, !narrow);
        ctx.fillStyle = FLAYR_UI.dim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const hint = "Press TRACK and play the song to capture the vocal's pitch";
        if (narrow) {
          const lines = wrapCanvasText(ctx, hint, c.w - 20);
          const lh = 17;
          const startY = c.y + c.h / 2 - ((lines.length - 1) * lh) / 2;
          for (let i = 0; i < lines.length; i++) {
            ctx.fillText(lines[i], c.x + c.w / 2, startY + i * lh);
          }
        } else {
          ctx.fillText(hint, c.x + c.w / 2, c.y + c.h / 2);
        }
      }

      /* Estimated-timeline notice: c.reduced(8,6).removeFromTop(18), wraps on mobile. */
      if (rt.estimated) {
        const notice = "Your DAW doesn't report the song position, so 0:00 here is where playback started. Start playback from the same place each time so edits line up.";
        const nx = c.x + 8;
        const ny = c.y + 6;
        const nw = c.w - 16;
        setUiFont(ctx, 12, false);
        const lines = wrapCanvasText(ctx, notice, nw - 12);
        ctx.fillStyle = rgba(FLAYR_UI.panel, 0.85);
        if (lines.length <= 1) {
          const nh = 18;
          ctx.fillRect(nx, ny, nw, nh);
          ctx.fillStyle = FLAYR_UI.accent2;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(notice, nx + nw / 2, ny + nh / 2);
        } else {
          const lh = 15;
          const nh = lines.length * lh + 8;
          ctx.fillRect(nx, ny, nw, nh);
          ctx.fillStyle = FLAYR_UI.accent2;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (let i = 0; i < lines.length; i++) {
            ctx.fillText(lines[i], nx + nw / 2, ny + 4 + lh * i + lh / 2);
          }
        }
      }
      ctx.restore();
    };
    redrawRef.current = draw;
    const id = window.setInterval(draw, 25);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && bodyRef.current) {
      ro = new ResizeObserver(() => draw());
      ro.observe(bodyRef.current);
    }
    draw();
    return () => {
      alive = false;
      window.clearInterval(id);
      if (ro) ro.disconnect();
      if (redrawRef.current === draw) redrawRef.current = () => {};
    };
  }, [rtRef, scaleFallbackRef]);

  /* Wheel zoom / scroll / pitch pan. */
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const view = viewRef.current;
      const W = el.clientWidth, H = el.clientHeight;
      if (!W || !H) return;
      const c = geomForWidthHeight(W, H);
      if (e.ctrlKey || e.metaKey) {
        if (!e.deltaY) return;
        const scale = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        const lp = localPoint(e, el);
        const anchor = secondsAt(view, c, lp.x);
        const newLength = clamp(view.length / scale, 0.5, 120);
        view.start = Math.max(0, anchor - (anchor - view.start) * newLength / view.length);
        view.length = newLength;
        redrawRef.current();
        return;
      }
      const unit = e.deltaMode === 1 ? 0.04 : e.deltaMode === 2 ? 1 : 0.001;
      const jdx = (e.deltaX || 0) * unit;
      const jdy = -(e.deltaY || 0) * unit; // JUCE wheel deltaY is positive when rolling up
      const dx = e.shiftKey ? jdy : jdx; // Shift turns vertical wheel into horizontal scroll
      const dy = e.shiftKey ? 0 : jdy;
      view.start = Math.max(0, view.start - dx * view.length * 0.5);
      const shift = dy * (view.high - view.low) * 0.5;
      view.low = clamp(view.low + shift, 12, 100);
      view.high = view.low + 24;
      if (Math.abs(dy) > 0) view.userMoved = true;
      if (Math.abs(dx) > 0 && followRef.current) {
        followRef.current = false;
        setFollowState(false);
      }
      redrawRef.current();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const setTool = (t) => {
    toolRef.current = t;
    setToolState(t);
  };

  const toggleFollow = () => {
    setFollowState((v) => {
      followRef.current = !v;
      return !v;
    });
  };

  /* Pointer interactions. */
  const dragTo = useCallback((ev) => {
    const drag = dragRef.current;
    const el = bodyRef.current;
    if (!drag || !el) return;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    const c = geomForWidthHeight(W, H);
    const view = viewRef.current;
    const lp = localPoint(ev, el);
    const pos = { x: clamp(lp.x, c.x, c.x + c.w), y: lp.y };
    const a = flayrGraphIndexFor(secondsAt(view, c, drag.last.x));
    const b = flayrGraphIndexFor(secondsAt(view, c, pos.x));
    const curTool = toolRef.current;
    if (curTool === 'draw') {
      writeRange(a, b, noteAt(view, c, drag.last.y), noteAt(view, c, pos.y), MODE_EXACT);
    } else if (curTool === 'erase') {
      writeRange(a, b, NaN, NaN, MODE_NONE);
    }
    drag.last = pos;
  }, [writeRange]);

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = bodyRef.current;
    if (!el) return;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    const c = geomForWidthHeight(W, H);
    const lp = localPoint(e, el);
    if (lp.x < c.x || lp.x > c.x + c.w || lp.y < c.y || lp.y > c.y + c.h) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    try { el.setPointerCapture(e.pointerId); } catch { /* noop */ }
    const view = viewRef.current;
    dragRef.current = { pointerId: e.pointerId, down: { x: lp.x, y: lp.y }, last: { x: lp.x, y: lp.y } };
    pushUndo(flayrGraphIndexFor(view.start) - 2, flayrGraphIndexFor(view.start + view.length) + 3);
    const curTool = toolRef.current;
    if (curTool === 'draw' || curTool === 'erase') dragTo(e);
    redrawRef.current();
  };

  const onPointerMove = (e) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.preventDefault();
    dragTo(e);
    redrawRef.current();
  };

  const finishDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    const el = bodyRef.current;
    if (!el) return;
    const W = el.clientWidth, H = el.clientHeight;
    if (W && H) {
      const c = geomForWidthHeight(W, H);
      const view = viewRef.current;
      const a = flayrGraphIndexFor(secondsAt(view, c, drag.down.x));
      const b = flayrGraphIndexFor(secondsAt(view, c, drag.last.x));
      const curTool = toolRef.current;
      if (curTool === 'line') {
        writeRange(a, b, noteAt(view, c, drag.down.y), noteAt(view, c, drag.last.y), MODE_EXACT);
      } else if (curTool === 'note') {
        const n = Math.round(noteAt(view, c, drag.down.y));
        writeRange(a, b, n, n, MODE_NOTE);
      }
    }
    persistEdits();
    redrawRef.current();
  }, [persistEdits, writeRange]);

  const onPointerUp = (e) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.preventDefault();
    finishDrag();
    try { bodyRef.current?.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };

  const onLostCapture = () => {
    if (dragRef.current) finishDrag();
  };

  const toggleTrack = () => {
    const next = !cfg.armed;
    patch(next
      ? { armed: true, ...(cfg.enabled ? {} : { enabled: true }) }
      : { armed: false });
  };

  return (
    <div className="ft-ge">
      <div className="ft-ge-bar" role="toolbar" aria-label="Graph editor tools">
        <button
          type="button"
          className={`ft-btn ft-ge-track ${cfg.armed ? 'is-on' : ''}`}
          onClick={toggleTrack}
          aria-pressed={cfg.armed}
          title={TOOL_TIPS.track}
        >TRACK</button>
        <span className="ft-ge-gap14" aria-hidden="true" />
        <button type="button" className={`ft-btn ft-ge-tool ${tool === 'draw' ? 'is-on' : ''}`} onClick={() => setTool('draw')} aria-pressed={tool === 'draw'} title={TOOL_TIPS.draw}>DRAW</button>
        <button type="button" className={`ft-btn ft-ge-tool ${tool === 'line' ? 'is-on' : ''}`} onClick={() => setTool('line')} aria-pressed={tool === 'line'} title={TOOL_TIPS.line}>LINE</button>
        <button type="button" className={`ft-btn ft-ge-tool ${tool === 'note' ? 'is-on' : ''}`} onClick={() => setTool('note')} aria-pressed={tool === 'note'} title={TOOL_TIPS.note}>NOTE</button>
        <button type="button" className={`ft-btn ft-ge-tool ${tool === 'erase' ? 'is-on' : ''}`} onClick={() => setTool('erase')} aria-pressed={tool === 'erase'} title={TOOL_TIPS.erase}>ERASE</button>
        <span className="ft-ge-spacer" aria-hidden="true" />
        <button type="button" className="ft-btn ft-ge-snap" onClick={snapVisible} title={TOOL_TIPS.snap}>SNAP TO SCALE</button>
        <button type="button" className="ft-btn ft-ge-undo" onClick={undo} title="Undo the last graph edit">UNDO</button>
        <button type="button" className="ft-btn ft-ge-clear" onClick={clearVisible} title={TOOL_TIPS.clear}>CLEAR VIEW</button>
        <button
          type="button"
          className={`ft-btn ft-ge-follow ${follow ? 'is-on' : ''}`}
          onClick={toggleFollow}
          aria-pressed={follow}
          title="Keep the view on the playhead while the song plays"
        >FOLLOW</button>
      </div>
      <div
        className={`ft-ge-body ${tool === 'erase' ? 'is-erase' : ''}`}
        ref={bodyRef}
        tabIndex={0}
        role="application"
        aria-label="Pitch graph editor"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onLostCapture}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={canvasRef} aria-hidden="true" />
      </div>
    </div>
  );
}
