/**
 * Audio engine helpers shared by Studio, Beat Maker and mixdown.
/**
 * All rendering happens in the browser with Web Audio. Uploads are stored by the server.
 */
import { createEffectChain } from './effects.js';
import { createAutoPitchChain } from './autopitch.js';
import { getInstrument } from './instrumentsCatalog.js';
import { scheduleInstrumentNote } from './instruments.js';
import { getTunedClipBuffer } from './vocalTune.js';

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

export function peekBuffer(url) {
  return resolvedBuffers.get(url) || null;
}

export function cacheBuffer(url, buffer) {
  if (!url || !buffer) return;
  resolvedBuffers.set(url, buffer);
  pendingBuffers.set(url, Promise.resolve(buffer));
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

/**
 * Offline-render the audible project (audio clips, MIDI instrument clips with
 * track effects and AutoPitch) to a stereo WAV Blob.
 */
export async function renderMix(tracks, clips, { bpm = 92, resolveBuffer = loadAudioBuffer } = {}) {
  const anySolo = tracks.some((t) => t.solo);
  const audibleTracks = new Map();
  for (const t of tracks) if (isTrackAudible(t, anySolo)) audibleTracks.set(t.id, t);

  const audioClips = clips.filter((c) => audibleTracks.has(c.trackId) && c.kind !== 'midi' && c.audioUrl);
  const midiClips = clips.filter((c) => {
    if (!audibleTracks.has(c.trackId)) return false;
    const t = audibleTracks.get(c.trackId);
    return t?.type === 'instrument' && c.kind === 'midi' && Array.isArray(c.notes) && c.notes.length > 0
      && Number(c.duration) > 0.01;
  });
  if (!audioClips.length && !midiClips.length) {
    throw new Error(anySolo || tracks.some((t) => t.muted)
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
    // Make sure the buffer is actually decoded (resolvedBuffers cache or resolveBuffer).
    const buffer = buffers.get(clip.audioUrl) || await resolveBuffer(clip.audioUrl);
    if (!buffer) continue;
    const offset = clamp(clip.offset || 0, 0, Math.max(0, buffer.duration - 0.02));
    const dur = Math.min(Number(clip.duration) || 0, Math.max(0.01, buffer.duration - offset));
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
  if (duration > 420) {
    throw new Error('That mix is longer than 7 minutes. Move clips closer together before mixing or publishing.');
  }
  if (duration <= 0.01) throw new Error('No audible audio or MIDI notes to mix.');

  const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineCtor) throw new Error('Offline rendering is not supported in this browser.');
  const sampleRate = 44100;
  const tail = midiClips.length ? 0.55 : 0;
  const frames = Math.max(1, Math.ceil((duration + tail) * sampleRate));
  const ctx = new OfflineCtor(2, frames, sampleRate);

  const master = ctx.createGain();
  master.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 18;
  comp.ratio.value = 3;
  comp.attack.value = 0.005;
  comp.release.value = 0.18;
  master.connect(comp);
  comp.connect(ctx.destination);

  const fxChains = [];
  const apChains = [];
  const trackGains = new Map();
  const bpmN = clamp(bpm, 40, 240);

  // Per-track bus: track gain → [AutoPitch] → effect chain → master.
  for (const track of audibleTracks.values()) {
    if (!entries.some((e) => e.track?.id === track.id) && !midiClips.some((c) => c.trackId === track.id)) continue;
    let chain = null;
    if (Array.isArray(track.effects) && track.effects.some((e) => !e.bypass)) {
      try {
        chain = await createEffectChain(ctx, track.effects, { bpm: bpmN });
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
    const gain = ctx.createGain();
    gain.gain.value = clamp(track.volume ?? 0.85, 0, 2);
    let node = gain;
    if (ap) { node.connect(ap.input); node = ap.output; apChains.push(ap); }
    if (chain) {
      node.connect(chain.input);
      chain.output.connect(master);
      fxChains.push(chain);
    } else {
      node.connect(master);
    }
    trackGains.set(track.id, gain);
  }

  // Audio clips.
  for (const e of entries) {
    const dest = trackGains.get(e.track?.id);
    if (!dest) continue;
    try {
      // Vocal Tune Studio: offline mixdown hears the exact same PSOLA-rendered
      // buffer as live playback (windowStart shifts the source read position).
      const tuned = getTunedClipBuffer(ctx, e.clip, e.buffer);
      const src = ctx.createBufferSource();
      src.buffer = tuned.buffer;
      src.connect(dest);
      src.start(e.start, Math.max(0, e.offset - tuned.windowStart), e.dur);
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
    const notes = clip.notes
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
    throw new Error('No audible audio or MIDI notes to mix.');
  }

  let rendered;
  try {
    rendered = await ctx.startRendering();
  } finally {
    for (const c of fxChains) { try { c.dispose(); } catch { /* noop */ } }
    for (const a of apChains) { try { a.dispose(); } catch { /* noop */ } }
    for (const h of midiHandles) { try { h.cancel?.(); } catch { /* noop */ } }
  }
  return {
    buffer: rendered,
    blob: bufferToWavBlob(rendered),
    duration: rendered.duration,
    midiNotes: noteCount.n,
  };
}

export function formatBytes(n = 0) {
  const v = Number(n) || 0;
  if (v > 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  if (v > 1024) return `${Math.round(v / 1024)} KB`;
  return `${v} B`;
}
