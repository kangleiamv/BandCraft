/**
 * Small canvas/color helpers for the Flayr Tune editor UI.
 * Colors and geometry mirror the original plug-in's paint code.
 */
import { FLAYR_KEYS } from './flayrTuneCatalog.js';

export const FLAYR_UI = {
  bg: '#12151b',
  panel: '#1a1e26',
  line: '#2a303c',
  text: '#d8dde6',
  dim: '#7d8696',
  accent: '#35e0c4',
  accent2: '#ff4f8b',
  removed: '#e0454f',
};

function hexToRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** JUCE Colour::brighter(amount): raises HSB brightness by amount. */
export function brighter(hex, amount) {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = r8 / 255, g = g8 / 255, b = b8 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-7) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  const s = max <= 1e-7 ? 0 : d / max;
  const v = Math.min(1, max + amount);
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  let rr = v, gg = t, bb = p;
  switch (i % 6) {
    case 1: rr = q; gg = v; bb = p; break;
    case 2: rr = p; gg = v; bb = t; break;
    case 3: rr = p; gg = q; bb = v; break;
    case 4: rr = t; gg = p; bb = v; break;
    case 5: rr = v; gg = p; bb = q; break;
    default: break;
  }
  return rgbToHex(rr * 255, gg * 255, bb * 255);
}

/** CSS rgba() from a #rrggbb colour + alpha. */
export function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function noteName(midi) {
  const m = Math.trunc(Number(midi) || 0);
  return FLAYR_KEYS[((m % 12) + 12) % 12] + String(Math.trunc(m / 12) - 1);
}

export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

export function fitCanvas(canvas) {
  if (!canvas) return null;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

export function setUiFont(ctx, size, bold = false) {
  ctx.font = `${bold ? '700' : '400'} ${size}px "BandCraft Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif`;
}

/** Canvas local coordinates for a pointer/mouse event, independent of CSS zoom/scale. */
export function localPoint(ev, el) {
  const rect = el.getBoundingClientRect();
  const w = el.clientWidth || rect.width || 1;
  const h = el.clientHeight || rect.height || 1;
  return {
    x: (ev.clientX - rect.left) * (w / (rect.width || 1)),
    y: (ev.clientY - rect.top) * (h / (rect.height || 1)),
  };
}

/** CJUCE lround / JUCE roundToInt behaviour (halves away from zero). */
export function juceRound(v) {
  const n = Number(v) || 0;
  return n < 0 ? -Math.round(-n) : Math.round(n);
}

/** Greedy word wrap used for the empty / estimated notices in the graph editor. */
export function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export default FLAYR_UI;
