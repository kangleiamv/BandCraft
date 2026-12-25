export function formatCount(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(v);
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatTimePrecise(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function timeAgo(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatRelativeModified(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return formatDate(iso);
}

export function initials(name = '?') {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/* Deterministic, artwork-like cover palettes derived from a track / project id. */
const PALETTES = [
  { from: '#ff6a3d', via: '#ff2d55', to: '#4c0519', accent: '#ffd166', ink: '#fff7ed' },
  { from: '#7c5cff', via: '#4f46e5', to: '#170d4f', accent: '#67e8f9', ink: '#f5f3ff' },
  { from: '#00c2ff', via: '#2563eb', to: '#071a3d', accent: '#a3e635', ink: '#eff6ff' },
  { from: '#16d39a', via: '#0d9488', to: '#042f2e', accent: '#fde047', ink: '#ecfdf5' },
  { from: '#ff4fa3', via: '#a855f7', to: '#2e1065', accent: '#fbcfe8', ink: '#fdf2f8' },
  { from: '#ff9f1c', via: '#f43f5e', to: '#431407', accent: '#fef08a', ink: '#fff7ed' },
  { from: '#b6f36b', via: '#22c55e', to: '#052e16', accent: '#f97316', ink: '#f0fdf4' },
  { from: '#22d3ee', via: '#6366f1', to: '#1e1b4b', accent: '#fb7185', ink: '#eef2ff' },
  { from: '#fb7185', via: '#e11d48', to: '#3b0712', accent: '#fdba74', ink: '#fff1f2' },
  { from: '#eab308', via: '#f97316', to: '#451a03', accent: '#ffffff', ink: '#fffbeb' },
  { from: '#38bdf8', via: '#0ea5e9', to: '#082f49', accent: '#f472b6', ink: '#f0f9ff' },
  { from: '#c084fc', via: '#7c3aed', to: '#2e1065', accent: '#5eead4', ink: '#faf5ff' },
];

export function hashString(str = '') {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hexToHsl(hex) {
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(100, s)) / 100; l = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function getCoverPalette(seed = 'track', overrideColor = null) {
  const h = hashString(String(seed));
  const base = PALETTES[h % PALETTES.length];
  if (overrideColor && /^#[0-9a-fA-F]{6}$/.test(overrideColor)) {
    const [hh, ss, ll] = hexToHsl(overrideColor);
    return {
      from: overrideColor,
      via: hslToHex(hh + 22, Math.min(92, ss + 8), Math.max(42, Math.min(58, ll))),
      to: hslToHex(hh + 38, Math.min(70, ss), 14),
      accent: hslToHex(hh + 165, 85, 68),
      ink: '#ffffff',
      variant: h % 5,
    };
  }
  return { ...base, variant: h % 5 };
}

export function coverStyle(seed, overrideColor) {
  const p = getCoverPalette(seed, overrideColor);
  return {
    palette: p,
    style: {
      background: `linear-gradient(135deg, ${p.from} 0%, ${p.via} 48%, ${p.to} 100%)`,
      color: p.ink,
    },
  };
}

export function colorFromString(str = '') {
  const palette = ['#f12c18', '#ff7a1a', '#f5b41a', '#22c55e', '#14b8a6', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#f43f5e'];
  return palette[hashString(str) % palette.length];
}

export function isValidHex(str) {
  return typeof str === 'string' && /^#[0-9a-fA-F]{6}$/.test(str);
}

export function linkifyHashtags(text) {
  return String(text || '').split(/(#[a-zA-Z0-9_]+)/g).map((part, i) => {
    if (/^#[a-zA-Z0-9_]+$/.test(part)) return { type: 'tag', value: part.slice(1), key: i };
    return { type: 'text', value: part, key: i };
  });
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}
