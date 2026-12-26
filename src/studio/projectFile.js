/**
 * Project file bundles (.bcproj) and audio export helpers.
 *
 * A project bundle is a standard ZIP (stored entries) containing:
 *   project.json           — { format: 'bandcraft-project', version: 1, title, exportedAt, data, assets }
 *   audio/<n>-<name>.<ext> — the original uploaded audio referenced by the clips
 *
 * Import re-uploads those audio files through the normal /api/audio pipeline and
 * remaps clip URLs so the project becomes self-contained again. The pure bundle
 * functions are Node-testable; the browser helpers wrap uploads/downloads.
 */
import { zipStore, unzipStore } from './zip.js';
import { encodeWavPCM, encodeAiff, resampleChannels } from './audioTools.js';
import { encodeFlac } from './flacEncoder.js';

export const PROJECT_FORMAT = 'bandcraft-project';
export const PROJECT_VERSION = 1;
/** Bundles exported before the BandCraft rename still import cleanly. */
const LEGACY_PROJECT_FORMATS = ['bandlab-project'];

const enc = new TextEncoder();
const dec = new TextDecoder();

function baseName(url = '') {
  const clean = String(url).split('?')[0].split('#')[0];
  const seg = clean.split('/').pop() || 'audio';
  return seg.replace(/[^\w.-]+/g, '-').slice(-80) || 'audio';
}

function audioExtFor(url = '') {
  const m = /\.([a-z0-9]{2,5})$/i.exec(String(url).split('?')[0]);
  return m ? m[1].toLowerCase() : 'wav';
}

/** Collect every audio URL referenced by a project doc's audio clips. */
export function collectAudioUrls(data) {
  const urls = [];
  const seen = new Set();
  for (const c of data?.clips || []) {
    if (c && c.kind !== 'midi' && typeof c.audioUrl === 'string' && c.audioUrl.startsWith('/uploads/audio/') && !seen.has(c.audioUrl)) {
      seen.add(c.audioUrl);
      urls.push(c.audioUrl);
    }
  }
  return urls;
}

/**
 * Build the project bundle ZIP. `audioFiles` is a Map/array of { url, bytes }
 * (or { url, data }) for the assets collected above. Missing assets are listed
 * in the manifest but omitted from the archive; import reports them.
 */
export function buildProjectBundle({ title = 'Untitled project', data }, audioFiles = []) {
  const list = Array.isArray(audioFiles) ? audioFiles : [...audioFiles];
  const assets = [];
  const files = [];
  const usedNames = new Set();
  let index = 0;
  for (const item of list) {
    const url = item?.url;
    if (!url) continue;
    let name = `${index + 1}-${baseName(url)}`;
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += `.${audioExtFor(url)}`;
    while (usedNames.has(name)) { index += 1; name = `${index + 1}-${baseName(url)}`; }
    usedNames.add(name);
    index += 1;
    const bytes = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.data || []);
    assets.push({ url, name: `audio/${name}` });
    files.push({ name: `audio/${name}`, data: bytes });
  }
  const manifest = {
    format: PROJECT_FORMAT, version: PROJECT_VERSION,
    title: String(title || 'Untitled project').slice(0, 80),
    exportedAt: new Date().toISOString(),
    data, assets,
  };
  files.unshift({ name: 'project.json', data: enc.encode(JSON.stringify(manifest)) });
  return { zip: zipStore(files), manifest };
}

/**
 * Parse a project bundle. Returns { title, data, assets: [{ url, name, data }] }.
 * Throws a readable error when the archive is not a BandCraft project bundle.
 */
export function parseProjectBundle(input) {
  let entries;
  try { entries = unzipStore(input); } catch { throw new Error('That file is not a valid ZIP archive.'); }
  const rawManifest = entries.get('project.json');
  if (!rawManifest) throw new Error('This ZIP does not contain a BandCraft project (project.json is missing).');
  let manifest;
  try { manifest = JSON.parse(dec.decode(rawManifest)); } catch { throw new Error('The project manifest inside this archive is unreadable.'); }
  const formatOk = manifest?.format === PROJECT_FORMAT || LEGACY_PROJECT_FORMATS.includes(manifest?.format);
  if (!formatOk || !manifest.data || typeof manifest.data !== 'object') {
    throw new Error('This archive is not a BandCraft project bundle.');
  }
  const assets = [];
  for (const a of Array.isArray(manifest.assets) ? manifest.assets : []) {
    const bytes = entries.get(a.name);
    if (bytes && typeof a.url === 'string') assets.push({ url: a.url, name: a.name, data: bytes });
  }
  return { title: String(manifest.title || 'Imported project').slice(0, 80), data: manifest.data, assets };
}

/** Rewrite clip audio URLs using a map of old URL → new uploaded URL. */
export function remapProjectAudio(data, urlMap) {
  const map = urlMap instanceof Map ? urlMap : new Map(Object.entries(urlMap || {}));
  return {
    ...data,
    clips: (data?.clips || []).map((c) => {
      if (!c || c.kind === 'midi' || !c.audioUrl) return c;
      const next = map.get(c.audioUrl);
      return next ? { ...c, audioUrl: next } : c;
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Browser helpers                                                     */
/* ------------------------------------------------------------------ */

/** Fetch every clip audio file for a doc as { url, bytes }. */
export async function fetchProjectAudio(doc) {
  const urls = collectAudioUrls(doc);
  const out = [];
  for (const url of urls) {
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) continue;
      out.push({ url, bytes: new Uint8Array(await res.arrayBuffer()) });
    } catch { /* skip missing asset */ }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Mixdown format helpers                                              */
/* ------------------------------------------------------------------ */

function channelsFromBuffer(buffer) {
  const out = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) out.push(buffer.getChannelData(c));
  return out;
}

/** Normalized export options stored in project settings. */
export function resolveExportOptions(settings = {}, overrides = {}) {
  const s = { ...(settings || {}), ...(overrides || {}) };
  const rawFormat = overrides.format ?? s.format ?? s.exportFormat;
  const format = rawFormat === 'aiff' || rawFormat === 'flac' ? rawFormat : 'wav';
  let depth = s.depth ?? s.bitDepth ?? '24';
  depth = String(depth);
  let float = null;
  if (depth === '32f' || s.float === '32f') { depth = 32; float = '32f'; }
  else if (depth === '64f' || depth === '64' || s.float === '64f') { depth = 64; float = '64f'; }
  else if (depth === '32') depth = 32;
  else if (depth === '16') depth = 16;
  else depth = 24;
  if (format === 'aiff') { depth = 16; float = null; }
  // FLAC in Honeydew's writer is integer PCM only: 16 or 24 bit.
  if (format === 'flac') { depth = String(depth) === '16' ? 16 : 24; float = null; }
  const rate = [44100, 48000, 96000, 192000].includes(Number(s.sampleRate)) ? Number(s.sampleRate) : 44100;
  return { format, bitDepth: depth, float, sampleRate: rate };
}

export function exportLabel(opts) {
  const d = opts.float === '64f' ? '64-bit float' : opts.float === '32f' ? '32-bit float' : `${opts.bitDepth}-bit`;
  return `${opts.format.toUpperCase()} ${d} · ${(opts.sampleRate / 1000).toFixed(opts.sampleRate % 1000 ? 1 : 0)} kHz`;
}

/** Encode a rendered AudioBuffer in the chosen format/depth. */
export function encodeMixBuffer(buffer, opts = {}) {
  const o = resolveExportOptions(opts);
  const sourceRate = Math.round(Number(buffer.sampleRate) || 0);
  const rate = o.sampleRate || sourceRate || 44100;
  let channels = channelsFromBuffer(buffer);
  // Real sample-rate conversion (e.g. 44.1 kHz mix rendered for a 96 kHz / 192 kHz export).
  if (sourceRate > 0 && sourceRate !== rate) channels = resampleChannels(channels, sourceRate / rate);
  let bytes;
  if (o.format === 'aiff') bytes = encodeAiff(channels, rate);
  else if (o.format === 'flac') bytes = encodeFlac(channels, rate, { bitDepth: o.bitDepth, tags: opts.tags || null });
  else {
    const wavOpts = o.float ? { bitDepth: o.bitDepth, float: o.float } : { bitDepth: o.bitDepth };
    bytes = encodeWavPCM(channels, rate, wavOpts);
  }
  const mime = o.format === 'aiff' ? 'audio/aiff' : o.format === 'flac' ? 'audio/flac' : 'audio/wav';
  return { bytes, blob: new Blob([bytes], { type: mime }), mime, ext: o.format, options: o, label: exportLabel(o) };
}

/** Build a stems ZIP (master mix + one rendered file per audible track). */
export function buildStemsZip(stemFiles) {
  const files = [];
  const used = new Set();
  for (const s of stemFiles) {
    let name = String(s.name || 'stem').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 64) || 'stem';
    const ext = s.ext || 'wav';
    let full = `${name}.${ext}`;
    let n = 2;
    while (used.has(full.toLowerCase())) { full = `${name} (${n++}).${ext}`; }
    used.add(full.toLowerCase());
    files.push({ name: full, data: s.bytes });
  }
  return zipStore(files);
}

export { enc as textEncoder, dec as textDecoder };
