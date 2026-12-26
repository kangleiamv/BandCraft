/**
 * Audio engine helpers shared by Studio, Beat Maker and mixdown.
 * All rendering happens in the browser with Web Audio. Uploads are stored by the server.
 */
import { createEffectChain } from './effects.js';
import { createAutoPitchChain } from './autopitch.js';
import { createFlayrTuneChain, flayrStudioLatencySamples, flayrLiveMinDelaySamples } from './flayrTune.js';
import { paramDef } from './effectsModel.js';
import { getInstrument } from './instrumentsCatalog.js';
import { scheduleInstrumentNote } from './instruments.js';
import { applyNoteEffects } from './noteEffects.js';
import { getTunedClipBuffer } from './vocalTune.js';
import { pitchShiftChannels, timeStretchChannels, resampleChannels } from './audioTools.js';
import {
  scheduleAutomationParam, automationValueAt, applyLfoToEffects, hasActiveLfo, normalizeShape, stairsCount,
} from './automation.js';
import { bpmAtTime } from './tempo.js';

let sharedCtx = null;

export function getAudioContext() {
  if (typeof window === 'undefined') throw new Error('Audio is only available in the browser.');
  if (!sharedCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio is not supported in this browser.');
    sharedCtx = new AC();
  }
  return sharedCtx;
}

export async function resumeAudio() {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    try { await ctx.resume(); } catch { /* user gesture required */ }
  }
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Decoding & buffer cache                                             */
/* ------------------------------------------------------------------ */

const resolvedBuffers = new Map();
const pendingBuffers = new Map();
const detailPeaksCache = new WeakMap();

function announceBuffer(url, buffer) {
  if (typeof window === 'undefined' || !url) return;
  try {
    window.dispatchEvent(new CustomEvent('bandcraft:buffer', { detail: { url, buffer } }));
  } catch { /* custom events unavailable */ }
}

export function peekBuffer(url) {
  return resolvedBuffers.get(url) || null;
}

export function cacheBuffer(url, buffer) {
  if (!url || !buffer) return;
  resolvedBuffers.set(url, buffer);
  pendingBuffers.set(url, Promise.resolve(buffer));
  announceBuffer(url, buffer);
}

/** High-resolution display peaks computed from the real decoded AudioBuffer (cached per buffer). */
export function computeWaveformPeaks(buffer, points = 4096) {
  if (!buffer) return [];
  const n = Math.max(64, Math.floor(points));
  const hit = detailPeaksCache.get(buffer);
  if (hit && hit.points === n) return hit.peaks;
  const peaks = computePeaks(buffer, n);
  detailPeaksCache.set(buffer, { points: n, peaks });
  return peaks;
}

export async function decodeArrayBuffer(arrayBuffer) {
  const ctx = getAudioContext();
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (b) => { if (!settled) { settled = true; resolve(b); } };
    const bad = (e) => {
      if (settled) return;
      settled = true;
      const err = new Error('This audio file could not be decoded. Try WAV, MP3, OGG, M4A or WebM.');
      err.cause = e;
      reject(err);
    };
    try {
      // decodeAudioData detaches the buffer, so hand it a copy we do not need afterwards.
      const copy = arrayBuffer.slice(0);
      const maybe = ctx.decodeAudioData(copy, ok, bad);
      if (maybe && typeof maybe.then === 'function') maybe.then(ok, bad);
    } catch (e) { bad(e); }
  });
}

export async function decodeBlob(blob) {
  const arr = await blob.arrayBuffer();
  return decodeArrayBuffer(arr);
}

export async function loadAudioBuffer(url) {
  if (!url) throw new Error('This clip has no audio file.');
  if (resolvedBuffers.has(url)) return resolvedBuffers.get(url);
  if (pendingBuffers.has(url)) return pendingBuffers.get(url);
  const p = (async () => {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Could not load audio (${res.status}).`);
    const arr = await res.arrayBuffer();
    const buffer = await decodeArrayBuffer(arr);
    resolvedBuffers.set(url, buffer);
    announceBuffer(url, buffer);
    return buffer;
  })();
  pendingBuffers.set(url, p);
  p.catch(() => { pendingBuffers.delete(url); });
  return p;
}

/* ------------------------------------------------------------------ */
/* Peaks + WAV encoding                                                */
/* ------------------------------------------------------------------ */

export function computePeaks(buffer, points = 360) {
  const count = Math.max(16, Math.floor(points));
  const channels = Math.min(2, buffer.numberOfChannels || 1);
  const channelsData = [];
  for (let c = 0; c < channels; c++) channelsData.push(buffer.getChannelData(c));
  const len = buffer.length;
  const block = len / count;
  const raw = new Array(count);
  let maxPeak = 0;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * block);
    const end = Math.min(len, Math.max(start + 1, Math.floor((i + 1) * block)));
    const stride = Math.max(1, Math.floor((end - start) / 160));
    let peak = 0;
    for (let c = 0; c < channels; c++) {
      const d = channelsData[c];
      for (let j = start; j < end; j += stride) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > peak) peak = v;
      }
    }
    raw[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }
  const norm = maxPeak > 0.0001 ? 1 / maxPeak : 0;
  return raw.map((v) => Math.round(Math.min(1, v * norm) * 100) / 100);
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/** Encode an AudioBuffer as 16-bit PCM WAV. */
export function encodeWav(buffer) {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels || 1));
  const sampleRate = buffer.sampleRate;
  const frames = buffer.length;
  const dataBytes = frames * numChannels * 2;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  const chans = [];
  for (let c = 0; c < numChannels; c++) chans.push(buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s = chans[c][i];
      if (!Number.isFinite(s)) s = 0;
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      view.setInt16(offset, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
      offset += 2;
    }
  }
  return view;
}

export function bufferToWavBlob(buffer) {
  return new Blob([encodeWav(buffer)], { type: 'audio/wav' });
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));

/* ------------------------------------------------------------------ */
/* Track audibility + offline mixdown                                  */
/* ------------------------------------------------------------------ */

export function isTrackAudible(track, anySolo) {
  if (!track) return false;
  if (track.muted) return false;
  return anySolo ? Boolean(track.solo) : true;
}

/** Clamp a clip's fade-in / fade-out lengths (seconds) to its window; together they share at most the whole clip. */
export function clipFadeLengths(clip) {
  const dur = Math.max(0, Number(clip?.duration) || 0);
  let fadeIn = Math.max(0, Number(clip?.fadeIn) || 0);
  let fadeOut = Math.max(0, Number(clip?.fadeOut) || 0);
  if (fadeIn + fadeOut > dur) {
    if (dur <= 0) return { fadeIn: 0, fadeOut: 0 };
    const k = dur / (fadeIn + fadeOut);
    fadeIn *= k; fadeOut *= k;
  }
  return { fadeIn, fadeOut };
}

/** Linear clip fade gain (0…1) at clip-local timeline position `u`; edges reach exactly 0. */
export function clipFadeGain(clip, u) {
  const dur = Math.max(0, Number(clip?.duration) || 0);
  const { fadeIn, fadeOut } = clipFadeLengths(clip);
  const x = Math.max(0, Math.min(dur, Number(u) || 0));
  let g = 1;
  if (fadeIn > 1e-6 && x < fadeIn) g = Math.min(g, x / fadeIn);
  if (fadeOut > 1e-6 && x > dur - fadeOut) g = Math.min(g, Math.max(0, (dur - x) / fadeOut));
  return g;
}

/** Clip-local seconds between `fromU` and `toU` where the combined clip gain (clip gain × fades) changes slope. */
export function clipGainBreakpoints(clip, fromU, toU) {
  const dur = Math.max(0, Number(clip?.duration) || 0);
  const { fadeIn, fadeOut } = clipFadeLengths(clip);
  const a = Math.max(0, Math.min(dur, Number(fromU) || 0));
  const b = Math.max(a, Math.min(dur, Number(toU) || 0));
  const pts = [a];
  if (fadeIn > 1e-6 && fadeIn > a + 1e-6 && fadeIn < b - 1e-6) pts.push(fadeIn);
  const outStart = dur - fadeOut;
  if (fadeOut > 1e-6 && outStart > a + 1e-6 && outStart < b - 1e-6) pts.push(outStart);
  if (b > a + 1e-6) pts.push(b);
  pts.sort((x, y) => x - y);
  return pts;
}

/* ------------------------------------------------------------------ */
/* Non-destructive clip processing (pitch shift / time stretch / tempo) */
/* ------------------------------------------------------------------ */

const processedCache = new Map();
const PROCESSED_CACHE_MAX = 28;

export function clampClipRate(rate) {
  const r = Number(rate);
  return Number.isFinite(r) ? Math.min(4, Math.max(0.25, r)) : 1;
}

/** Total stretch rate for a clip at a given target project tempo. */
export function clipStretchRate(clip, targetBpm = 0) {
  let rate = clampClipRate(clip?.timeStretch ?? 1);
  const follow = Boolean(clip?.followTempo) && Number(clip?.origBpm) > 0 && Number(targetBpm) > 0;
  if (follow) rate = clampClipRate(rate * (Number(targetBpm) / Number(clip.origBpm)));
  return rate;
}

/**
 * Return the playable form of an audio clip: Vocal Tune render first, then
 * WSOLA time stretch / pitch shift. Returns { buffer, windowStart, timeScale }.
 * `timeScale` converts base-buffer times to processed-buffer times (1 / stretch rate).
 */
export function getProcessedClipBuffer(ctx, clip, base, { targetBpm = 0, retune = true } = {}) {
  const tuned = retune ? getTunedClipBuffer(ctx, clip, base) : { buffer: base, windowStart: 0 };
  const rate = clipStretchRate(clip, targetBpm);
  const semi = Math.min(24, Math.max(-24, Number(clip?.pitchShift) || 0));
  if (Math.abs(rate - 1) < 0.004 && Math.abs(semi) < 0.01) {
    return { buffer: tuned.buffer, windowStart: tuned.windowStart, timeScale: 1 };
  }
  const sr = tuned.buffer.sampleRate;
  const chCount = Math.min(2, tuned.buffer.numberOfChannels || 1);
  const key = `${clip?.id || ''}|${clip?.audioUrl || ''}|${clip?.vocalTune ? JSON.stringify(clip.vocalTune) : ''}|${sr}|${rate.toFixed(4)}|${semi.toFixed(2)}|${tuned.windowStart}`;
  const hit = processedCache.get(key);
  if (hit) {
    processedCache.delete(key); processedCache.set(key, hit);
    return { buffer: hit, windowStart: tuned.windowStart / rate, timeScale: 1 / rate };
  }
  try {
    let channels = [];
    for (let c = 0; c < chCount; c++) channels.push(tuned.buffer.getChannelData(c));
    if (Math.abs(semi) >= 0.01) channels = pitchShiftChannels(channels, sr, semi);
    if (Math.abs(rate - 1) >= 0.004) channels = timeStretchChannels(channels, sr, rate);
    const frames = Math.max(1, channels[0].length);
    const out = ctx.createBuffer(channels.length, frames, sr);
    for (let c = 0; c < channels.length; c++) out.copyToChannel(channels[c], c);
    processedCache.set(key, out);
    while (processedCache.size > PROCESSED_CACHE_MAX) {
      const first = processedCache.keys().next().value;
      processedCache.delete(first);
    }
    return { buffer: out, windowStart: tuned.windowStart / rate, timeScale: 1 / rate };
  } catch (err) {
    console.warn('[audio] clip processing failed — using dry audio', err);
    return { buffer: tuned.buffer, windowStart: tuned.windowStart, timeScale: 1 };
  }
}

function normToParamValue(slug, paramSlug, norm) {
  const d = paramDef(slug, paramSlug);
  if (!d || d.kind !== 'float') return null;
  const t = Math.min(1, Math.max(0, Number(norm) || 0));
  return d.min + (d.max - d.min) * t;
}

/** Per-track effect list with automated parameters evaluated at time t. */
export function effectsAtTime(track, t) {
  const fx = track?.effects || [];
  if (!fx.length) return fx;
  const lanes = (track.automation || []).filter((l) => l.target === 'effect' && l.points?.length);
  if (!lanes.length) return fx;
  let out = null;
  for (const lane of lanes) {
    const index = fx.findIndex((e) => e.id === lane.effectId);
    if (index < 0) continue;
    const value = normToParamValue(fx[index].slug, lane.param, automationValueAt(lane, t));
    if (value == null) continue;
    if (!out) out = fx.slice();
    if (out[index] === fx[index]) out[index] = { ...fx[index], params: { ...fx[index].params } };
    out[index].params = { ...out[index].params, [lane.param]: value };
  }
  return out || fx;
}

function connectNode(ctx, from, to) {
  try { from.connect(to); return true; } catch { return false; }
}

function makePanner(ctx) {
  if (typeof ctx.createStereoPanner === 'function') {
    try { return ctx.createStereoPanner(); } catch { /* fall through */ }
  }
  return ctx.createGain();
}

function setPanValue(node, value) {
  const v = Math.min(1, Math.max(-1, Number(value) || 0));
  if (node.pan) node.pan.value = v;
}

/**
 * Offline-render the audible project (audio clips, MIDI instrument clips, track
 * AutoPitch, effects, pan, groups, bus routing + aux sends, master effects,
 * automation and the tempo map) to a WAV/AIFF-ready AudioBuffer.
 */
export async function renderMix(tracks, clips, opts = {}) {
  const {
    bpm = 92, resolveBuffer = loadAudioBuffer, timeSignature, tempoMap, masterEffects = [],
    buses = [], settings = null, onlyTrackIds = null, sampleRate = 44100, ignoreMute = false,
    groups = [],
  } = opts;
  void settings;
  const tempoDoc = { bpm, timeSignature, tempoMap: tempoMap || [] };
  const allTracks = (tracks || []).filter((t) => !onlyTrackIds || onlyTrackIds.has(t.id));
  const mutedGroups = new Set((groups || []).filter((g) => g.muted).map((g) => g.id));
  const pool = ignoreMute ? allTracks.slice() : allTracks.filter((t) => !(t.groupId && mutedGroups.has(t.groupId)));
  const anySolo = !ignoreMute && pool.some((t) => t.solo);
  const audibleTracks = new Map();
  for (const t of pool) {
    if (ignoreMute || isTrackAudible(t, anySolo)) audibleTracks.set(t.id, t);
  }

  const audioClips = clips.filter((c) => audibleTracks.has(c.trackId) && c.kind !== 'midi' && c.audioUrl);
  const midiClips = clips.filter((c) => {
    if (!audibleTracks.has(c.trackId)) return false;
    const t = audibleTracks.get(c.trackId);
    return t?.type === 'instrument' && c.kind === 'midi' && Array.isArray(c.notes) && c.notes.length > 0
      && Number(c.duration) > 0.01;
  });
  if (!audioClips.length && !midiClips.length) {
    if (onlyTrackIds) throw new Error('This track has no audible clips to render.');
    throw new Error(anySolo || allTracks.some((t) => t.muted)
      ? 'No audible clips — un-mute a track or turn solo off.'
      : 'Add an audio clip or MIDI notes to your timeline before mixing.');
  }

  const urls = [...new Set(audioClips.map((c) => c.audioUrl).filter(Boolean))];
  const buffers = new Map();
  await Promise.all(urls.map(async (url) => {
    try {
      buffers.set(url, await resolveBuffer(url));
    } catch (err) {
      throw new Error(`Could not load audio for mixing: ${err.message || 'decode failed'}`);
    }
  }));

  const entries = [];
  for (const clip of audioClips) {
    const buffer = buffers.get(clip.audioUrl) || await resolveBuffer(clip.audioUrl);
    if (!buffer) continue;
    const offset = clamp(clip.offset || 0, 0, Math.max(0, buffer.duration - 0.02));
    const startSec = Math.max(0, Number(clip.start) || 0);
    const stretchRate = clipStretchRate(clip, bpmAtTime(tempoDoc, startSec) || bpmN) || 1;
    // Available source (base seconds) converts to timeline seconds by dividing by the stretch rate.
    const dur = Math.min(Number(clip.duration) || 0, Math.max(0.01, (buffer.duration - offset) / stretchRate));
    if (dur <= 0.015) continue;
    entries.push({
      clip, buffer, offset, dur,
      start: Math.max(0, Number(clip.start) || 0),
      track: audibleTracks.get(clip.trackId),
    });
  }
  if (!entries.length && !midiClips.length) throw new Error('No audible audio or MIDI notes to mix.');

  let duration = 0;
  for (const e of entries) duration = Math.max(duration, e.start + e.dur);
  for (const c of midiClips) duration = Math.max(duration, Math.max(0, Number(c.start) || 0) + (Number(c.duration) || 0));
  duration = Math.max(duration, 0.05);
  if (duration > 600) {
    throw new Error('That mix is longer than 10 minutes. Move clips closer together before mixing.');
  }

  const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtor) throw new Error('Offline rendering is not supported in this browser.');
  const requestedRate = [44100, 48000, 96000, 192000].includes(Number(sampleRate)) ? Number(sampleRate) : 44100;
  let renderRate = requestedRate;
  const tail = midiClips.length ? 0.55 : 0;
  const flayrLatencyFor = (track, rate) => {
    if (track?.type === 'instrument' || !track?.flayrTune?.enabled) return 0;
    return track.flayrTune.live ? flayrLiveMinDelaySamples(rate) : flayrStudioLatencySamples(rate);
  };
  const flayrPossible = typeof window !== 'undefined'
    && typeof window.AudioWorkletNode !== 'undefined'
    && typeof Blob !== 'undefined' && typeof URL !== 'undefined';
  let maxFlayrLatency = 0;
  const flayrMaxLatencyAt = (rate) => {
    if (!flayrPossible) return 0;
    let max = 0;
    for (const track of audibleTracks.values()) {
      const l = flayrLatencyFor(track, rate);
      if (l > max) max = l;
    }
    return max;
  };
  const targetFramesFor = (rate) => Math.max(1, Math.ceil((duration + tail) * rate));
  const makeCtx = (rate) => {
    const extra = flayrMaxLatencyAt(rate);
    return new OfflineCtor(2, targetFramesFor(rate) + extra, rate);
  };
  let ctx;
  try { ctx = makeCtx(renderRate); } catch { renderRate = 44100; ctx = makeCtx(renderRate); }
  maxFlayrLatency = flayrMaxLatencyAt(ctx.sampleRate);
  const bpmN = clamp(bpm, 40, 240);
  const rateRatio = requestedRate / renderRate;

  const master = ctx.createGain();
  master.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 18;
  comp.ratio.value = 3;
  comp.attack.value = 0.005;
  comp.release.value = 0.18;
  comp.connect(ctx.destination);

  const fxChains = [];
  const apChains = [];
  const flayrChains = [];
  const busChains = [];
  const busInputs = new Map();

  // Master effects insert (between master gain and the mastering compressor).
  let masterChain = null;
  const activeMasterFx = (masterEffects || []).some((e) => !e.bypass);
  if (activeMasterFx) {
    try {
      masterChain = await createEffectChain(ctx, applyLfoToEffects(masterEffects, 0, tempoDoc, bpmN), { bpm: bpmN });
      master.connect(masterChain.input);
      masterChain.output.connect(comp);
      fxChains.push(masterChain);
    } catch (err) {
      console.warn('[fx] could not build master effects', err);
      masterChain = null;
      master.connect(comp);
    }
  } else {
    master.connect(comp);
  }

  // Bus channels (submixes + aux returns): bus gain → pan → bus effects → master.
  const anyBusSolo = (buses || []).some((b) => b?.solo && !b.muted);
  for (const bus of buses || []) {
    if (!bus || bus.muted || (anyBusSolo && !bus.solo)) continue;
    try {
      const input = ctx.createGain();
      input.gain.value = clamp(bus.volume ?? 0.85, 0, 2);
      const pan = makePanner(ctx);
      setPanValue(pan, bus.pan || 0);
      input.connect(pan);
      let chain = null;
      if ((bus.effects || []).some((e) => !e.bypass)) {
        try {
          chain = await createEffectChain(ctx, applyLfoToEffects(bus.effects, 0, tempoDoc, bpmN), { bpm: bpmN });
          pan.connect(chain.input);
          chain.output.connect(master);
          fxChains.push(chain);
        } catch (err) { console.warn(`[fx] could not build bus effects for "${bus.name}"`, err); chain = null; }
      }
      if (!chain) pan.connect(master);
      busInputs.set(bus.id, { input, chain, pan, bus });
      if (chain) busChains.push(chain);
    } catch { /* skip bus */ }
  }

  const trackGains = new Map();
  const trackNodes = new Map();

  // Per-track bus: gain → [AutoPitch] → effect chain (serial + parallel lanes) → pan → output bus / master.
  for (const track of audibleTracks.values()) {
    if (!entries.some((e) => e.track?.id === track.id) && !midiClips.some((c) => c.trackId === track.id)) continue;
    let chain = null;
    if (Array.isArray(track.effects) && track.effects.some((e) => !e.bypass)) {
      try {
        chain = await createEffectChain(ctx, applyLfoToEffects(track.effects, 0, tempoDoc, bpmN), { bpm: bpmN });
      } catch (err) {
        console.warn(`[fx] could not build offline effects for "${track.name}"`, err);
      }
    }
    let ap = null;
    if (track.type !== 'instrument' && track.autopitch?.enabled) {
      try {
        ap = await createAutoPitchChain(ctx, track.autopitch);
      } catch (err) {
        console.warn(`[autopitch] could not build offline AutoPitch for "${track.name}"`, err);
      }
    }
    let fl = null;
    let flLatency = 0;
    if (track.type !== 'instrument' && track.flayrTune?.enabled) {
      try {
        fl = await createFlayrTuneChain(ctx, track.flayrTune, { offline: true });
        if (fl.usesWorklet) flLatency = flayrLatencyFor(track, ctx.sampleRate);
      } catch (err) {
        console.warn(`[flayr] could not build offline Flayr Tune for "${track.name}"`, err);
        fl = null;
      }
    }
    const gain = ctx.createGain();
    const baseVol = ignoreMute ? (track.volume ?? 0.85) : clamp(track.volume ?? 0.85, 0, 2);
    gain.gain.value = baseVol;
    const pan = makePanner(ctx);
    setPanValue(pan, track.pan || 0);
    let node = gain;
    if (ap) { node.connect(ap.input); node = ap.output; apChains.push(ap); }
    if (fl) { node.connect(fl.input); node = fl.output; flayrChains.push(fl); }
    const compSamples = maxFlayrLatency > 0 ? maxFlayrLatency - flLatency : 0;
    if (compSamples > 0 && ctx.createDelay) {
      try {
        const dly = ctx.createDelay(Math.max(1, maxFlayrLatency / ctx.sampleRate + 0.02));
        dly.delayTime.value = compSamples / ctx.sampleRate;
        node.connect(dly); node = dly;
      } catch { /* noop */ }
    }
    if (chain) { node.connect(chain.input); node = chain.output; fxChains.push(chain); }
    node.connect(pan);

    const dest = track.output && track.output !== 'master' ? busInputs.get(track.output) || null : null;
    if (dest) pan.connect(dest.input);
    else if (!track.output || track.output === 'master') pan.connect(master);

    // Aux sends (post-fader, post-effects) to bus inputs.
    for (const send of track.sends || []) {
      if (!(send.level > 0.001)) continue;
      const target = busInputs.get(send.busId);
      if (!target) continue;
      try {
        const sg = ctx.createGain();
        sg.gain.value = clamp(send.level, 0, 1.5);
        pan.connect(sg);
        sg.connect(target.input);
      } catch { /* skip */ }
    }

    // Mixer automation (volume + pan) scheduled natively on the audio params.
    for (const lane of track.automation || []) {
      if (!lane.points?.length) continue;
      if (lane.target === 'volume') {
        scheduleAutomationParam(gain.gain, lane, baseVol, { from: 0, to: duration + tail });
      } else if (lane.target === 'pan') {
        if (pan.pan) scheduleAutomationParam(pan.pan, lane, track.pan || 0, { from: 0, to: duration + tail });
      }
    }

    trackGains.set(track.id, gain);
    // Post-FX pre-pan tap for sidechain key routing.
    const inputNode = ctx.createGain();
    inputNode.gain.value = 1;
    node.connect(inputNode);
    trackNodes.set(track.id, { gain, chain, pan, inputNode });
  }

  // Sidechain key routing: `sidechainSource` names a source track (post-FX pan tap) or bus.
  const keyTap = new Map();
  for (const [trackId, nodes] of trackNodes) keyTap.set(trackId, nodes.inputNode || nodes.pan);
  for (const [busId, b] of busInputs) keyTap.set(busId, b.input);
  const keyResolver = (entry) => keyTap.get(entry?.sidechainSource) || null;
  for (const c of fxChains) { try { c.refreshSidechains?.(keyResolver); } catch { /* noop */ } }

  // Audio clips (non-destructive tuning + stretch/pitch + clip gain).
  for (const e of entries) {
    const dest = trackGains.get(e.track?.id);
    if (!dest) continue;
    try {
      const clipBpm = bpmAtTime(tempoDoc, e.start) || bpmN;
      const proc = getProcessedClipBuffer(ctx, e.clip, e.buffer, { targetBpm: clipBpm });
      const src = ctx.createBufferSource();
      src.buffer = proc.buffer;
      const g = Number(e.clip.gain);
      const clipGain = Number.isFinite(g) && g >= 0 ? Math.min(4, g) : 1;
      // timeStretch / followTempo are speed factors: WSOLA consumes `rate` source
      // seconds per timeline second, so the processed buffer (1/rate as long) maps
      // timeline offset t → processed offset clip.offset/rate + t. A clip of `dur`
      // timeline seconds therefore starts at offset/rate and plays for `dur` seconds.
      const scale = proc.timeScale || 1;
      const startProc = Math.max(0, e.offset * scale - proc.windowStart);
      const playDur = Math.max(0.005, Math.min(e.dur, proc.buffer.duration - startProc));
      if (proc.buffer.duration - startProc <= 0.004) continue;
      const fades = clipFadeLengths(e.clip);
      const hasFade = fades.fadeIn > 0.0005 || fades.fadeOut > 0.0005;
      if (Math.abs(clipGain - 1) > 0.001 || hasFade) {
        const gn = ctx.createGain();
        try {
          // Clip gain × linear fade-in / fade-out, baked as exact native ramps.
          // Fade positions are relative to the clip window; audio ends at playDur
          // (which can be shorter when the source buffer runs out or is trimmed).
          const pts = clipGainBreakpoints(e.clip, 0, playDur);
          gn.gain.setValueAtTime(clipGain * clipFadeGain(e.clip, pts[0]), e.start);
          for (let pi = 1; pi < pts.length; pi++) {
            const u = pts[pi];
            gn.gain.linearRampToValueAtTime(clipGain * clipFadeGain(e.clip, u), e.start + (u - pts[0]));
          }
        } catch {
          gn.gain.value = clipGain;
        }
        src.connect(gn);
        gn.connect(dest);
      } else {
        src.connect(dest);
      }
      src.start(e.start, startProc, playDur);
    } catch (err) {
      console.warn('[mix] could not schedule audio clip', err);
    }
  }

  // MIDI clips — real instrument synthesis scheduled into each track bus.
  const noteCount = { n: 0 };
  const midiHandles = [];
  for (const clip of midiClips) {
    const track = audibleTracks.get(clip.trackId);
    const dest = trackGains.get(clip.trackId);
    if (!track || !dest) continue;
    const ins = getInstrument(track.instrument?.id);
    if (!ins || !ins.patch) continue;
    const controls = track.instrument?.controls || ins.controls;
    const clipStart = Math.max(0, Number(clip.start) || 0);
    const clipDur = Math.max(0.02, Number(clip.duration) || 0);
    const clipBpm = bpmAtTime(tempoDoc, clipStart) || bpmN;
    // Honeydew note effects (Transpose, Scale, Randomizer, Note Echo, Arpeggiator)
    // rewrite the clip's note list before the instrument scheduler renders it.
    const transformed = applyNoteEffects(track.effects, clip.notes, { bpm: clipBpm, clipDur });
    const notes = transformed
      .filter((n) => n && Number.isFinite(Number(n.midi)) && (Number(n.start) || 0) < clipDur - 0.001)
      .slice()
      .sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
    let prevMidi = null;
    let prevStart = -99;
    for (const note of notes) {
      const rel = Math.max(0, Number(note.start) || 0);
      const startAt = clipStart + rel;
      const dur = Math.min(Math.max(0.02, Number(note.duration) || 0.25), Math.max(0.02, clipDur - rel));
      if (startAt >= duration) continue;
      const glideFrom = prevMidi != null && (rel - prevStart) < 0.35 ? prevMidi : undefined;
      try {
        const h = scheduleInstrumentNote(
          ctx, dest, ins, Number(note.midi), clamp((Number(note.velocity) || 96) / 127, 0.01, 1),
          startAt, dur, controls, { offline: true, glideFromMidi: glideFrom },
        );
        midiHandles.push(h);
        noteCount.n += 1;
      } catch (err) {
        console.warn('[mix] could not schedule instrument note', err);
      }
      prevMidi = Number(note.midi);
      prevStart = rel;
    }
  }
  if (!entries.length && !noteCount.n) {
    for (const c of fxChains) { try { c.dispose(); } catch { /* noop */ } }
    for (const a of apChains) { try { a.dispose(); } catch { /* noop */ } }
    for (const f of flayrChains) { try { f.dispose(); } catch { /* noop */ } }
    throw new Error('No audible audio or MIDI notes to mix.');
  }

  // Effect automation + LFO modulation: applied at breakpoints via OfflineAudioContext.suspend.
  const modScopes = new Map();
  const scopeBucket = (scope, id) => {
    const key = `${scope}:${id || ''}`;
    if (!modScopes.has(key)) modScopes.set(key, { scope, id: id || null, times: new Set() });
    return modScopes.get(key);
  };
  const addModTime = (bucket, t) => {
    if (t > 0.02 && t < duration + tail) bucket.times.add(Math.round(t * 1000) / 1000);
  };
  for (const track of audibleTracks.values()) {
    if (!trackNodes.get(track.id)?.chain) continue;
    for (const lane of track.automation || []) {
      if (lane.target !== 'effect' || !lane.points?.length) continue;
      const bucket = scopeBucket('track', track.id);
      const pts = lane.points;
      for (const p of pts) addModTime(bucket, p.time);
      // Effect parameters are updated at suspend points, so sample shaped and
      // ramping segments on a fine grid to follow the same curve as live playback.
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]; const b = pts[i + 1];
        const span = b.time - a.time;
        if (span < 0.02) continue;
        const s = normalizeShape(a.shape);
        if (s.kind === 'square') {
          if (s.tension < 100) addModTime(bucket, a.time + (s.tension / 100) * span);
          continue;
        }
        if (s.kind === 'stairs') {
          const n = stairsCount(s.tension);
          for (let k = 1; k < n; k++) addModTime(bucket, a.time + (k / n) * span);
          continue;
        }
        const steps = Math.min(900, Math.max(2, Math.ceil(span / 0.06)));
        for (let k = 1; k < steps; k++) addModTime(bucket, a.time + (k / steps) * span);
      }
    }
  }
  const scheduleLfoGrid = (effects, scope, id, chainExists) => {
    if (!chainExists || !hasActiveLfo(effects)) return;
    let period = 0.07;
    for (const e of effects || []) {
      if (!e?.lfo?.on || e.bypass) continue;
      const cycle = e.lfo.sync ? (60 / bpmN) * (e.lfo.beats || 1) : 1 / Math.max(0.01, e.lfo.rate || 1);
      period = Math.min(period, Math.max(0.03, cycle / 12));
    }
    const span = Math.max(0.05, duration + tail);
    const count = Math.floor(span / period);
    const step = count > 2400 ? span / 2400 : period;
    const bucket = scopeBucket(scope, id);
    for (let t = step; t < duration; t += step) addModTime(bucket, t);
  };
  for (const track of audibleTracks.values()) scheduleLfoGrid(track.effects, 'track', track.id, Boolean(trackNodes.get(track.id)?.chain));
  scheduleLfoGrid(masterEffects, 'master', null, Boolean(masterChain));
  for (const bus of buses || []) scheduleLfoGrid(bus.effects, 'bus', bus.id, Boolean(busInputs.get(bus.id)?.chain));

  const fxEvents = [];
  for (const bucket of modScopes.values()) {
    for (const t of bucket.times) fxEvents.push({ time: t, scope: bucket.scope, id: bucket.id });
  }
  fxEvents.sort((a, b) => a.time - b.time);
  if (fxEvents.length && typeof ctx.suspend === 'function') {
    let lastT = 0;
    let eventIndex = 0;
    while (eventIndex < fxEvents.length) {
      const t = Math.ceil(fxEvents[eventIndex].time * 1000) / 1000;
      const batch = [];
      while (eventIndex < fxEvents.length && fxEvents[eventIndex].time <= t + 0.002) batch.push(fxEvents[eventIndex++]);
      if (t <= lastT + 0.015 || t >= duration + tail) continue;
      lastT = t;
      const seenScopes = new Set();
      const scopes = [];
      for (const ev of batch) {
        const key = `${ev.scope}:${ev.id || ''}`;
        if (seenScopes.has(key)) continue;
        seenScopes.add(key);
        scopes.push({ scope: ev.scope, id: ev.id });
      }
      try {
        ctx.suspend(t).then(() => {
          const bpmT = bpmAtTime(tempoDoc, t);
          for (const s of scopes) {
            try {
              if (s.scope === 'track') {
                const track = audibleTracks.get(s.id);
                const chain = trackNodes.get(s.id)?.chain;
                if (!track || !chain) continue;
                chain.update(applyLfoToEffects(effectsAtTime(track, t), t, tempoDoc, bpmN), bpmT);
              } else if (s.scope === 'master') {
                if (masterChain) masterChain.update(applyLfoToEffects(masterEffects, t, tempoDoc, bpmN), bpmT);
              } else if (s.scope === 'bus') {
                const bus = (buses || []).find((b) => b.id === s.id);
                const chain = busInputs.get(s.id)?.chain;
                if (bus && chain) chain.update(applyLfoToEffects(bus.effects || [], t, tempoDoc, bpmN), bpmT);
              }
            } catch { /* noop */ }
          }
          try { ctx.resume(); } catch { /* noop */ }
        }).catch(() => {});
      } catch { /* suspend unsupported */ }
    }
  }

  let rendered;
  try {
    rendered = await ctx.startRendering();
  } finally {
    for (const c of fxChains) { try { c.dispose(); } catch { /* noop */ } }
    for (const a of apChains) { try { a.dispose(); } catch { /* noop */ } }
    for (const f of flayrChains) { try { f.dispose(); } catch { /* noop */ } }
    for (const h of midiHandles) { try { h.cancel?.(); } catch { /* noop */ } }
  }

  // Compensate the Flayr Tune latency: every source was delayed to the shared
  // max latency by a DelayNode, so trim that lead-in from the rendered mix.
  if (maxFlayrLatency > 0 && rendered) {
    const trim = Math.min(maxFlayrLatency, Math.max(0, rendered.length - 1));
    if (trim > 0) {
      const frames = rendered.length - trim;
      try {
        const trimmed = new AudioBuffer({
          length: frames, numberOfChannels: rendered.numberOfChannels, sampleRate: rendered.sampleRate,
        });
        for (let c = 0; c < rendered.numberOfChannels; c++) {
          const srcCh = rendered.getChannelData(c);
          const dstCh = trimmed.getChannelData(c);
          if (srcCh.length > trim) dstCh.set(srcCh.subarray(trim, trim + frames));
        }
        rendered = trimmed;
      } catch {
        for (let c = 0; c < rendered.numberOfChannels; c++) {
          const d = rendered.getChannelData(c);
          d.copyWithin(0, trim);
          d.fill(0, d.length - trim);
        }
      }
    }
  }

  // Requested sample rate above what OfflineAudioContext supports: resample the result.
  if (rateRatio !== 1) {
    try {
      const chans = [];
      for (let c = 0; c < rendered.numberOfChannels; c++) chans.push(rendered.getChannelData(c));
      const res = resampleChannels(chans, rateRatio);
      const out = new AudioBuffer({ length: res[0].length, numberOfChannels: res.length, sampleRate: requestedRate });
      for (let c = 0; c < res.length; c++) out.copyToChannel(res[c], c);
      rendered = out;
    } catch (err) {
      console.warn('[mix] could not resample to requested rate', err);
    }
  }

  return {
    buffer: rendered,
    blob: bufferToWavBlob(rendered),
    duration: rendered.duration,
    midiNotes: noteCount.n,
    sampleRate: rendered.sampleRate,
  };
}

export function formatBytes(n = 0) {
  const v = Number(n) || 0;
  if (v > 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  if (v > 1024) return `${Math.round(v / 1024)} KB`;
  return `${v} B`;
}
