/**
 * SoundFont (SF2) support:
 *  - parseSf2(): real RIFF/sfbk parser (sdta/smpl + pdta phdr/pbag/pmod/pgen/
 *    inst/ibag/imod/igen/shdr) producing playable key/velocity zones.
 *  - Built-in "BandCraft Studio Essentials" SoundFont generated from real
 *    synthesised sample waveforms so SoundFont instruments work out of the box.
 *  - ensureSoundfontLoaded()/registerSoundfontFile() for user .sf2 uploads.
 *  - scheduleSoundfontNote(): sample playback through Web Audio with key/vel
 *    zones, root-key pitch, coarse/fine tuning, loop modes and envelopes.
 */
import {
  getSoundfontAsset, registerSoundfont, parseSoundfontInstrumentId, listSoundfonts,
  soundfontInstrumentId,
} from './soundfontRegistry.js';

/* ------------------------------------------------------------------ */
/* SF2 binary parser                                                   */
/* ------------------------------------------------------------------ */

const readFourCC = (dv, off) => String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
const readName = (dv, off, len) => {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = dv.getUint8(off + i);
    if (c === 0) break;
    if (c >= 32 && c < 127) s += String.fromCharCode(c);
  }
  return s.trim();
};

function readChunks(dv, bytes, start, end) {
  const out = [];
  let off = start;
  while (off + 8 <= end) {
    const id = readFourCC(dv, off);
    const size = dv.getUint32(off + 4, true);
    const body = off + 8;
    const bodyEnd = Math.min(end, body + size);
    out.push({ id, body, end: bodyEnd, size });
    off = body + size + (size % 2);
  }
  return out;
}

function readGen(dv, off) {
  const oper = dv.getUint16(off, true);
  if (oper === 43 || oper === 44) {
    return { oper, lo: dv.getUint8(off + 2), hi: dv.getUint8(off + 3), amount: 0 };
  }
  const amount = oper === 41 || oper === 52 ? dv.getUint16(off + 2, true) : dv.getInt16(off + 2, true);
  return { oper, lo: 0, hi: 0, amount };
}

function applyGen(target, g) {
  switch (g.oper) {
    case 43: target.keyLo = g.lo; target.keyHi = g.hi; break;
    case 44: target.velLo = g.lo; target.velHi = g.hi; break;
    case 17: target.pan = Math.max(-1, Math.min(1, g.amount / 500)); break;
    case 48: target.attenuation = g.amount; break;
    case 50: target.coarseTune = g.amount; break;
    case 51: target.fineTune = g.amount; break;
    case 53: target.loopMode = g.amount & 3; break;
    case 54: target.scaleTuning = g.amount; break;
    case 58: target.overrideRoot = g.amount; break;
    default: break;
  }
}

/**
 * Parse a SoundFont 2 file into presets with playable zones.
 * @returns {{ format: number, name: string, presets: Array<{name,bank,program,zones:Array}> }}
 */
export function parseSf2(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 12) throw new Error('This file is too small to be an SF2 SoundFont.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readFourCC(dv, 0) !== 'RIFF' || readFourCC(dv, 8) !== 'sfbk') {
    throw new Error('This file is not a SoundFont 2 (.sf2) bank.');
  }
  const riffEnd = Math.min(bytes.length, 8 + dv.getUint32(4, true));
  let smpl = null;
  const pdta = new Map();
  let infoName = '';
  for (const top of readChunks(dv, bytes, 12, riffEnd)) {
    if (top.id !== 'LIST') continue;
    const listType = readFourCC(dv, top.body);
    const subs = readChunks(dv, bytes, top.body + 4, top.end);
    if (listType === 'sdta') {
      for (const s of subs) if (s.id === 'smpl') smpl = s;
    } else if (listType === 'pdta') {
      for (const s of subs) pdta.set(s.id, s);
    } else if (listType === 'INFO') {
      for (const s of subs) if (s.id === 'INAM') infoName = readName(dv, s.body, Math.min(256, s.size));
    }
  }
  for (const need of ['phdr', 'pbag', 'pgen', 'inst', 'ibag', 'igen', 'shdr']) {
    if (!pdta.has(need)) throw new Error(`This SoundFont is missing the required “${need}” chunk.`);
  }
  if (!smpl || smpl.size < 2) throw new Error('This SoundFont contains no sample data (smpl).');

  // smpl: signed 16-bit little-endian mono PCM.
  const sampleCount = Math.floor(smpl.size / 2);
  const smpl16 = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) smpl16[i] = dv.getInt16(smpl.body + i * 2, true);

  const recs = (chunk, size) => {
    const out = [];
    const n = Math.floor(chunk.size / size);
    for (let i = 0; i < n; i++) out.push(chunk.body + i * size);
    return out;
  };

  const phdr = recs(pdta.get('phdr'), 38).map((o) => ({
    name: readName(dv, o, 20), preset: dv.getUint16(o + 20, true), bank: dv.getUint16(o + 22, true), bag: dv.getUint16(o + 24, true),
  }));
  const pbag = recs(pdta.get('pbag'), 4).map((o) => ({ gen: dv.getUint16(o, true), mod: dv.getUint16(o + 2, true) }));
  const pgenOff = recs(pdta.get('pgen'), 4);
  const inst = recs(pdta.get('inst'), 22).map((o) => ({ name: readName(dv, o, 20), bag: dv.getUint16(o + 20, true) }));
  const ibag = recs(pdta.get('ibag'), 4).map((o) => ({ gen: dv.getUint16(o, true), mod: dv.getUint16(o + 2, true) }));
  const igenOff = recs(pdta.get('igen'), 4);
  const shdr = recs(pdta.get('shdr'), 46).map((o) => ({
    name: readName(dv, o, 20),
    start: dv.getUint32(o + 20, true), end: dv.getUint32(o + 24, true),
    loopStart: dv.getUint32(o + 28, true), loopEnd: dv.getUint32(o + 32, true),
    sampleRate: dv.getUint32(o + 36, true), originalPitch: dv.getUint8(o + 40),
    correction: dv.getInt8(o + 41), type: dv.getUint16(o + 44, true),
  }));

  const gensFor = (offs, from, to) => {
    const out = [];
    const a = Math.max(0, Math.min(offs.length, from));
    const b = Math.max(a, Math.min(offs.length, to));
    for (let i = a; i < b; i++) out.push(readGen(dv, offs[i]));
    return out;
  };
  const baseZone = () => ({
    keyLo: 0, keyHi: 127, velLo: 0, velHi: 127, pan: 0, attenuation: 0,
    coarseTune: 0, fineTune: 0, loopMode: 0, scaleTuning: 100, overrideRoot: -1,
  });

  const instruments = []; // { name, zones: [ { ...gens, sampleIndex } ] }
  for (let i = 0; i < Math.max(0, inst.length - 1); i++) {
    const bagA = inst[i].bag;
    const bagB = inst[i + 1]?.bag ?? ibag.length;
    const globalG = baseZone();
    const zones = [];
    for (let b = bagA; b < bagB && b < ibag.length; b++) {
      const gA = ibag[b].gen;
      const gB = ibag[b + 1]?.gen ?? igenOff.length;
      const gens = gensFor(igenOff, gA, gB);
      const sampleGen = gens.find((g) => g.oper === 52);
      if (!sampleGen) {
        for (const g of gens) applyGen(globalG, g);
        continue;
      }
      const z = { ...globalG, ...baseZone() };
      // Re-apply global then zone gens so zone values win.
      for (const [k, v] of Object.entries(globalG)) z[k] = v;
      for (const g of gens) applyGen(z, g);
      if (sampleGen.amount <= 0 || sampleGen.amount >= shdr.length - 1) continue;
      zones.push({ ...z, sampleIndex: sampleGen.amount - 1 });
    }
    instruments.push({ name: inst[i].name, zones });
  }

  const presets = [];
  const pCount = Math.max(0, phdr.length - 1);
  for (let i = 0; i < pCount; i++) {
    const bagA = phdr[i].bag;
    const bagB = phdr[i + 1]?.bag ?? pbag.length;
    const globalP = baseZone();
    const zones = [];
    for (let b = bagA; b < bagB && b < pbag.length; b++) {
      const gA = pbag[b].gen;
      const gB = pbag[b + 1]?.gen ?? pgenOff.length;
      const gens = gensFor(pgenOff, gA, gB);
      const instGen = gens.find((g) => g.oper === 41);
      if (!instGen) {
        for (const g of gens) applyGen(globalP, g);
        continue;
      }
      const pZone = { ...baseZone() };
      for (const [k, v] of Object.entries(globalP)) pZone[k] = v;
      for (const g of gens) applyGen(pZone, g);
      const target = instruments[instGen.amount];
      if (!target) continue;
      for (const iz of target.zones) {
        const s = shdr[iz.sampleIndex];
        if (!s || s.type === 2) continue; // skip compressed (Vorbis) samples
        if (s.end <= s.start || s.start >= sampleCount) continue;
        const end = Math.min(sampleCount, s.end);
        const loopStart = Math.max(s.start, Math.min(end, s.loopStart));
        const loopEnd = Math.max(loopStart, Math.min(end, s.loopEnd));
        const hasLoop = iz.loopMode === 1 || iz.loopMode === 3;
        if (hasLoop && loopEnd - loopStart < 8) continue;
        const rawRoot = iz.overrideRoot >= 0 && iz.overrideRoot <= 127 ? iz.overrideRoot : (s.originalPitch <= 127 ? s.originalPitch : 60);
        const keyLo = Math.max(pZone.keyLo, iz.keyLo, 0);
        const keyHi = Math.min(pZone.keyHi, iz.keyHi, 127);
        const velLo = Math.max(pZone.velLo, iz.velLo, 0);
        const velHi = Math.min(pZone.velHi, iz.velHi, 127);
        if (keyHi < keyLo || velHi < velLo) continue;
        zones.push({
          keyLo, keyHi, velLo, velHi,
          pan: Math.max(-1, Math.min(1, (pZone.pan || 0) + (iz.pan || 0))),
          attenuation: Math.max(0, (pZone.attenuation || 0) + (iz.attenuation || 0)),
          coarseTune: (pZone.coarseTune || 0) + (iz.coarseTune || 0),
          fineTune: (pZone.fineTune || 0) + (iz.fineTune || 0),
          loopMode: iz.loopMode || 0,
          rootKey: rawRoot,
          pitchCorrection: s.correction || 0,
          name: s.name || target.name,
          sample: {
            raw: smpl16, start: s.start, end,
            loopStart: hasLoop ? loopStart : 0, loopEnd: hasLoop ? loopEnd : 0,
            sampleRate: s.sampleRate >= 400 && s.sampleRate <= 192000 ? s.sampleRate : 44100,
            rootKey: rawRoot, correction: s.correction || 0, name: s.name || target.name,
          },
        });
      }
    }
    if (zones.length) presets.push({ country: '', name: phdr[i].name || `Preset ${i + 1}`, bank: phdr[i].bank, program: phdr[i].preset, zones });
  }
  if (!presets.length) throw new Error('This SoundFont has no playable presets (all samples may be compressed or missing).');
  return { format: 2, name: infoName || 'SoundFont', presets };
}

/* ------------------------------------------------------------------ */
/* Built-in procedural SoundFont bank                                 */
/* ------------------------------------------------------------------ */

const BUILTIN_ID = 'builtin-essentials';
const BUILTIN_SR = 32000;

function pcmFromFn(seconds, fn) {
  const len = Math.floor(seconds * BUILTIN_SR);
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const v = Math.max(-1, Math.min(1, fn(i / BUILTIN_SR)));
    out[i] = Math.round(v * 32767);
  }
  return out;
}

function harmonicTone({ harmonics, detune = 0, decay = 0, vib = 0, vibRate = 5, attack = 0.004, swell = 0 }) {
  const phases = harmonics.map((_, k) => (k + 1) * 0.13);
  return (t) => {
    const v = Math.sin(2 * Math.PI * vibRate * t) * vib * Math.min(1, t / 0.25);
    let s = 0;
    for (let k = 0; k < harmonics.length; k++) {
      const h = harmonics[k];
      const f = h.f * (1 + detune * (k % 2 ? 1 : -0.6) * 0.0015);
      const env = decay ? Math.exp(-t * decay * (1 + k * 0.45)) : 1;
      s += Math.sin(2 * Math.PI * f * (1 + v) * t + phases[k]) * h.a * env;
    }
    const a = Math.min(1, t / Math.max(0.001, attack));
    const sw = swell ? 0.72 + 0.28 * Math.min(1, t / swell) : 1;
    return s * a * sw * 0.5;
  };
}

let builtinInit = false;
export function initBuiltinSoundfont() {
  if (builtinInit && getSoundfontAsset(BUILTIN_ID)) return getSoundfontAsset(BUILTIN_ID);
  builtinInit = true;
  const mk = (name, seconds, harmonics, extra = {}) => {
    const raw = pcmFromFn(seconds, harmonicTone({ harmonics, ...extra }));
    const loop = extra.loop === false ? null : { start: Math.floor(seconds * 0.22 * BUILTIN_SR), end: Math.floor(seconds * 0.94 * BUILTIN_SR) };
    return {
      raw, start: 0, end: raw.length,
      loopStart: loop ? loop.start : 0, loopEnd: loop ? loop.end : 0,
      sampleRate: BUILTIN_SR, rootKey: 60, name, looped: Boolean(loop),
    };
  };
  const piano = mk('Studio Grand', 2.2, [
    { f: 261.63, a: 1 }, { f: 523.25, a: 0.5 }, { f: 784.88, a: 0.26 }, { f: 1046.5, a: 0.16 },
    { f: 1318.5, a: 0.1 }, { f: 1568, a: 0.06 }, { f: 2093, a: 0.04 },
  ], { decay: 1.9, detune: 3, loop: false, attack: 0.003 });
  const strings = mk('Warm Strings', 1.8, [
    { f: 261.63, a: 0.9 }, { f: 523.25, a: 0.45 }, { f: 784.88, a: 0.3 }, { f: 1046.5, a: 0.2 },
    { f: 1308, a: 0.14 }, { f: 1570, a: 0.1 }, { f: 1834, a: 0.07 }, { f: 2093, a: 0.05 },
  ], { detune: 7, vib: 0.004, vibRate: 5.3, attack: 0.16, swell: 0.6 });
  const bass = mk('Synth Bass', 1.1, [
    { f: 65.41, a: 1 }, { f: 130.81, a: 0.55 }, { f: 196.2, a: 0.34 }, { f: 261.6, a: 0.2 },
    { f: 327, a: 0.12 }, { f: 392.4, a: 0.08 },
  ], { detune: 2, attack: 0.004 });
  const bell = mk('Glass Bells', 2.0, [
    { f: 523.25, a: 1 }, { f: 1444, a: 0.55 }, { f: 2826, a: 0.32 }, { f: 4656, a: 0.18 }, { f: 7040, a: 0.08 },
  ], { decay: 2.4, loop: false, attack: 0.002 });
  const choir = mk('Choir Ahh', 2.0, [
    { f: 261.63, a: 0.8 }, { f: 523.25, a: 0.6 }, { f: 784.88, a: 0.42 }, { f: 1046.5, a: 0.36 },
    { f: 1308, a: 0.24 }, { f: 1570, a: 0.16 }, { f: 1834, a: 0.1 }, { f: 2350, a: 0.06 },
  ], { detune: 9, vib: 0.006, vibRate: 4.6, attack: 0.22, swell: 0.5 });
  const ep = mk('Electric Piano', 2.0, [
    { f: 261.63, a: 1 }, { f: 523.25, a: 0.32 }, { f: 785, a: 0.2 }, { f: 1046.5, a: 0.12 },
    { f: 1570, a: 0.08 }, { f: 2093, a: 0.05 },
  ], { decay: 2.1, detune: 4, loop: false, attack: 0.004 });

  const presetDefs = [
    ['Studio Grand', 0, 0, piano, 0.95], ['Electric Piano', 0, 4, ep, 0.95], ['Warm Strings', 0, 48, strings, 0.85],
    ['Choir Ahh', 0, 52, choir, 0.85], ['Synth Bass', 0, 38, bass, 1.0], ['Glass Bells', 0, 14, bell, 0.85],
  ];
  const presets = presetDefs.map(([name, bank, program, sample, gain], index) => ({
    index, name, bank, program,
    zones: [{
      keyLo: 0, keyHi: 127, velLo: 0, velHi: 127, pan: 0, attenuation: 0, coarseTune: 0, fineTune: 0,
      loopMode: sample.looped ? 1 : 0, rootKey: sample.rootKey, pitchCorrection: 0, name: sample.name,
      sample: { raw: sample.raw, start: 0, end: sample.raw.length, loopStart: sample.loopStart, loopEnd: sample.loopEnd, sampleRate: sample.sampleRate, rootKey: sample.rootKey, correction: 0, name: sample.name },
      gain,
    }],
  }));
  registerSoundfont({ id: BUILTIN_ID, name: 'BandCraft Studio Essentials.sf2', url: '', builtin: true, presets });
  return getSoundfontAsset(BUILTIN_ID);
}

/* ------------------------------------------------------------------ */
/* Loading + playback                                                  */
/* ------------------------------------------------------------------ */

const pendingLoads = new Map();

/** Ensure full sample data for a soundfont asset is loaded (built-in or fetched .sf2). */
export async function ensureSoundfontLoaded(assetId) {
  if (!assetId) return null;
  if (assetId === BUILTIN_ID) return initBuiltinSoundfont();
  const asset = getSoundfontAsset(assetId);
  if (!asset) throw new Error('This SoundFont is not registered in the project.');
  const full = asset.presets?.some((p) => Array.isArray(p?.zones));
  if (full) return asset;
  if (!asset.url) throw new Error(`SoundFont “${asset.name}” has no file attached.`);
  if (pendingLoads.has(assetId)) return pendingLoads.get(assetId);
  const job = (async () => {
    const res = await fetch(asset.url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Could not download SoundFont “${asset.name}” (${res.status}).`);
    const parsed = parseSf2(new Uint8Array(await res.arrayBuffer()));
    const merged = registerSoundfont({
      id: assetId, name: asset.name || parsed.name, url: asset.url, builtin: false,
      presets: parsed.presets.map((p, i) => ({ ...p, index: i })),
    });
    return merged;
  })();
  pendingLoads.set(assetId, job);
  try { return await job; } finally { pendingLoads.delete(assetId); }
}

/** Upload bytes to the server and register them as a playable SoundFont asset. */
export async function registerSoundfontFile(name, bytes, url, uploadMeta = null) {
  const parsed = parseSf2(bytes);
  const cleanName = String(name || parsed.name || 'SoundFont.sf2').slice(0, 80);
  const id = uploadMeta?.id || `sf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const presets = parsed.presets.map((p, i) => ({
    index: i, name: p.name, bank: p.bank || 0, program: p.program || 0, zoneCount: p.zones?.length || 0,
    zones: p.zones,
  }));
  const asset = registerSoundfont({ id, name: cleanName, url, builtin: false, presets });
  return asset;
}

/** Preload every SoundFont used by instrument tracks / MIDI clips before playback. */
export async function preloadDocSoundfonts(doc) {
  const ids = new Set();
  for (const t of doc?.tracks || []) {
    const sf = t?.instrument ? parseSoundfontInstrumentId(t.instrument.id) : null;
    if (sf) ids.add(sf.assetId);
  }
  await Promise.all([...ids].map((id) => ensureSoundfontLoaded(id).catch((err) => console.warn('[soundfont] preload failed', err))));
}

const bufferCache = new WeakMap();

function sampleBufferFor(ctx, zone) {
  const s = zone.sample;
  const len = Math.max(1, s.end - s.start);
  let perCtx = bufferCache.get(ctx);
  if (!perCtx) { perCtx = new Map(); bufferCache.set(ctx, perCtx); }
  const key = `${s.raw?.length || 0}:${s.start}:${len}:${s.sampleRate}:${zone.gain ?? 1}`;
  let buf = perCtx.get(key);
  if (!buf) {
    const sr = s.sampleRate >= 1000 && s.sampleRate <= 192000 ? s.sampleRate : 44100;
    buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    const raw = s.raw;
    for (let i = 0; i < len; i++) {
      const v = raw[s.start + i] || 0;
      data[i] = v / 32768;
    }
    perCtx.set(key, buf);
  }
  return buf;
}

/** True when a SoundFont asset has full sample data ready for immediate scheduling. */
export function isSoundfontReady(assetId) {
  const a = getSoundfontAsset(assetId);
  return Boolean(a?.presets?.some((p) => Array.isArray(p?.zones)));
}

/** Schedule one SoundFont note. Mirrors scheduleInstrumentNote()'s handle contract. */
export function scheduleSoundfontNote(ctx, dest, ins, midi, velocity = 0.8, when = 0, duration = null, controls = {}, opts = {}) {
  const sf = parseSoundfontInstrumentId(ins?.id);
  if (!sf) throw new Error('Not a SoundFont instrument.');
  const asset = getSoundfontAsset(sf.assetId);
  if (!asset || !Array.isArray(asset.presets)) throw new Error('SoundFont is not loaded yet.');
  const preset = asset.presets[sf.presetIndex] || asset.presets[0];
  if (!preset?.zones?.length) throw new Error('This SoundFont preset has no playable zones.');
  const m = Math.max(0, Math.min(127, Math.round(Number(midi) || 60)));
  const vel127 = Math.max(1, Math.min(127, Math.round((Number(velocity) || 0.8) <= 1 ? (Number(velocity) || 0.8) * 127 : (Number(velocity) || 96))));
  const zones = preset.zones;
  let zone = zones.find((z) => m >= z.keyLo && m <= z.keyHi && vel127 >= z.velLo && vel127 <= z.velHi);
  if (!zone) {
    // Fall back to the closest key zone (and ignore velocity range if needed).
    let best = null; let bestDist = Infinity;
    for (const z of zones) {
      if (vel127 < z.velLo || vel127 > z.velHi) continue;
      const d = m < z.keyLo ? z.keyLo - m : m > z.keyHi ? m - z.keyHi : 0;
      if (d < bestDist) { bestDist = d; best = z; }
    }
    zone = best || zones[0];
  }
  const buf = sampleBufferFor(ctx, zone);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const root = zone.rootKey ?? zone.sample?.rootKey ?? 60;
  const tuneCents = (zone.coarseTune || 0) * 100 + (zone.fineTune || 0) + (zone.pitchCorrection ?? zone.sample?.correction ?? 0);
  const rate = Math.pow(2, (m - root) / 12 + tuneCents / 1200);
  src.playbackRate.value = Math.max(0.06, Math.min(16, rate));
  const loopOn = (zone.loopMode === 1 || zone.loopMode === 3) && zone.sample?.loopEnd > zone.sample?.loopStart + 4;
  if (loopOn) {
    const sr = zone.sample.sampleRate || buf.sampleRate;
    src.loop = true;
    src.loopStart = Math.max(0, ((zone.sample.loopStart - zone.sample.start) / sr));
    src.loopEnd = Math.min(buf.duration, (zone.sample.loopEnd - zone.sample.start) / sr);
  }
  const gain = ctx.createGain();
  let panNode = null;
  if (typeof ctx.createStereoPanner === 'function' && Math.abs(zone.pan || 0) > 0.01) {
    try { panNode = ctx.createStereoPanner(); panNode.pan.value = Math.max(-1, Math.min(1, zone.pan)); } catch { panNode = null; }
  }
  if (panNode) { src.connect(gain); gain.connect(panNode); panNode.connect(dest); }
  else { src.connect(gain); gain.connect(dest); }

  const attCtl = Math.max(0, Math.min(100, Number(controls?.attack) || 0));
  const relCtl = Math.max(0, Math.min(100, Number(controls?.release) || 0));
  const attack = 0.002 + (attCtl / 100) * 0.18;
  const release = 0.04 + (relCtl / 100) * 0.85;
  const velGain = Math.pow(vel127 / 127, 1.35);
  const attenGain = Math.pow(10, -Math.min(600, Math.max(0, zone.attenuation || 0)) / 200);
  const peak = Math.max(0.0002, velGain * attenGain * (zone.gain ?? 1) * 0.92);
  const sampleDur = buf.duration / Math.max(0.06, src.playbackRate.value);
  const startAt = Math.max(ctx.currentTime || 0, Number(when) || 0);
  const hold = duration === null || duration === undefined
    ? (loopOn ? 2.2 : sampleDur)
    : Math.max(0.03, Number(duration) || 0.2);
  const endAt = startAt + hold;
  try {
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + Math.min(attack, Math.max(0.004, hold)));
    gain.gain.setValueAtTime(peak, Math.max(startAt + 0.004, endAt));
    gain.gain.exponentialRampToValueAtTime(0.0001, endAt + release);
  } catch { try { gain.gain.value = peak; } catch { /* noop */ } }
  const naturalEnd = loopOn ? Infinity : sampleDur;
  const stopAt = Math.min(Infinity, endAt + release + 0.02, naturalEnd + 0.02);
  let stopped = false;
  const nodes = [src, gain, panNode].filter(Boolean);
  const handle = {
    when: startAt, stopAt,
    stop() { if (stopped) return; stopped = true; try { src.stop(); } catch { /* noop */ } },
    cancel() {
      if (stopped) return; stopped = true;
      try { src.onended = null; src.stop(); } catch { /* noop */ }
      for (const n of nodes) { try { n.disconnect(); } catch { /* noop */ } }
    },
    release(at = (ctx.currentTime || startAt) + 0.02) {
      if (stopped) return;
      try {
        gain.gain.cancelScheduledValues(at);
        gain.gain.setTargetAtTime(0.0001, at, Math.max(0.01, release / 4));
        src.stop(at + release + 0.05);
        stopped = true;
      } catch { handle.stop(); }
    },
    dispose() { handle.cancel(); },
  };
  try {
    src.start(startAt);
    if (Number.isFinite(stopAt)) src.stop(stopAt);
  } catch { /* noop */ }
  return handle;
}

export { BUILTIN_ID, listSoundfonts, soundfontInstrumentId };
