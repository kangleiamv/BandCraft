/**
 * Runtime registry of SoundFont assets. Kept dependency-free so model.js,
 * instrumentsCatalog.js and soundfont.js can all consult it without cycles.
 */
const assets = new Map();          // assetId -> normalized soundfont asset
const instruments = new Map();     // instrumentId ('sf2:<assetId>:<presetIndex>') -> instrument
const listeners = new Set();

export const SOUNDFONT_FAMILY = { id: 'soundfonts', name: 'SoundFonts', desc: 'loaded SF2 sound libraries' };

export const BUILTIN_SOUNDFONT_ID = 'builtin-essentials';
export const BUILTIN_SOUNDFONT_META = {
  id: BUILTIN_SOUNDFONT_ID,
  name: 'BandCraft Studio Essentials.sf2',
  url: '',
  builtin: true,
  presets: ['Studio Grand', 'Electric Piano', 'Warm Strings', 'Choir Ahh', 'Synth Bass', 'Glass Bells']
    .map((name, index) => ({ index, name, bank: 0, program: index, zoneCount: 1 })),
};

export function soundfontInstrumentId(assetId, presetIndex) {
  return `sf2:${assetId}:${presetIndex}`;
}

export function parseSoundfontInstrumentId(id) {
  if (typeof id !== 'string' || !id.startsWith('sf2:')) return null;
  const parts = id.split(':');
  if (parts.length < 3) return null;
  const presetIndex = Number(parts.pop());
  const assetId = parts.slice(1).join(':');
  if (!assetId || !Number.isInteger(presetIndex) || presetIndex < 0) return null;
  return { assetId, presetIndex };
}

export function isSoundfontInstrumentId(id) {
  return Boolean(parseSoundfontInstrumentId(id));
}

function normalizePresetList(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 128).map((p, i) => ({
    index: i,
    name: String(p?.name || `Preset ${i + 1}`).trim().slice(0, 60) || `Preset ${i + 1}`,
    bank: Math.round(Number(p?.bank) || 0),
    program: Math.round(Number(p?.program) || 0),
    zoneCount: Number(p?.zoneCount) || undefined,
  }));
}

/** Register a soundfont asset (metadata only for persisted docs, full data for parsed SF2). */
export function registerSoundfont(asset) {
  if (!asset || typeof asset.id !== 'string' || !asset.id) return null;
  const prev = assets.get(asset.id);
  const full = asset.presets?.some((p) => Array.isArray(p?.zones));
  const merged = prev && !full && prev.presets?.some((p) => Array.isArray(p?.zones))
    ? { ...prev, ...asset, presets: prev.presets }
    : { ...(prev || {}), ...asset };
  merged.id = asset.id;
  merged.name = String(merged.name || 'SoundFont.sf2').slice(0, 80);
  merged.url = typeof merged.url === 'string' ? merged.url : '';
  if (!full) {
    const list = normalizePresetList(asset.presets ?? prev?.presets);
    merged.presets = merged.presets?.some((p) => Array.isArray(p?.zones)) ? merged.presets : list;
  }
  assets.set(merged.id, merged);
  // (Re)build playable instrument entries for every preset.
  for (const old of [...instruments.keys()]) {
    if (old.startsWith(`sf2:${merged.id}:`)) instruments.delete(old);
  }
  const baseName = merged.name.replace(/\.sf2$/i, '');
  merged.presets?.forEach((p, idx) => {
    const presetIndex = Number.isInteger(p.index) ? p.index : idx;
    const id = soundfontInstrumentId(merged.id, presetIndex);
    instruments.set(id, {
      id,
      name: `${String(p.name || `Preset ${presetIndex + 1}`).slice(0, 44)} · ${baseName}`.slice(0, 64),
      family: 'soundfonts',
      familyName: 'SoundFonts',
      desc: `SoundFont preset “${p.name || presetIndex + 1}” from ${baseName} (${p.zoneCount || 'sample'} zone${p.zoneCount === 1 ? '' : 's'}).`,
      tags: ['soundfont', 'sf2', baseName, String(p.name || '')],
      engine: 'sf2',
      patch: { soundfont: true, assetId: merged.id, presetIndex },
      sf2: { assetId: merged.id, presetIndex },
      controls: { attack: 20, release: 30, tone: 50, glide: 0 },
      baseOctave: 60,
      userAsset: true,
    });
  });
  for (const fn of listeners) { try { fn(merged); } catch { /* noop */ } }
  return merged;
}

export function unregisterSoundfont(assetId) {
  const had = assets.delete(assetId);
  for (const key of [...instruments.keys()]) if (key.startsWith(`sf2:${assetId}:`)) instruments.delete(key);
  if (had) for (const fn of listeners) { try { fn(null); } catch { /* noop */ } }
}

export function getSoundfontAsset(assetId) {
  return assets.get(assetId) || null;
}

export function getSoundfontInstrument(id) {
  return instruments.get(id) || null;
}

export function listSoundfontInstruments() {
  return [...instruments.values()];
}

export function listSoundfonts() {
  return [...assets.values()];
}

export function onSoundfontsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Register metadata-only soundfonts persisted in a project doc. */
export function registerDocSoundfonts(doc) {
  for (const sf of Array.isArray(doc?.soundfonts) ? doc.soundfonts : []) {
    if (!sf || typeof sf.id !== 'string' || !sf.id) continue;
    registerSoundfont({
      id: sf.id, name: sf.name, url: sf.url, presets: sf.presets, builtin: Boolean(sf.builtin),
    });
  }
}

export function clearSoundfontRuntime() {
  assets.clear();
  instruments.clear();
}
