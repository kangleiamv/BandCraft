/**
 * Vocal Tune Studio — tuned AudioBuffer provider.
 *
 * Given an audio clip with a persisted `clip.vocalTune` document, renders and
 * caches a tuned window of the decoded source buffer. Playback (transport.js)
 * and WAV mixdown (audio.js) both call getTunedClipBuffer(), so the editor,
 * live playback and exported audio hear the exact same PSOLA result.
 *
 * When tuning is off (or the clip has no notes) the original buffer is
 * returned with windowStart = 0 — an exact passthrough.
 */
import { normalizeVocalTune, vocalTuneActive } from './vocalTuneCatalog.js';
import { renderTunedWindow } from './vocalTuneDSP.js';

/** Extra source audio rendered on each side of the visible clip window. */
export const TUNE_WINDOW_LEAD = 0.65; // > TUNE_OFFSET_MAX so shifted notes near clip edges stay audible
const MAX_CACHE_ENTRIES = 16;
const cache = new Map();

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Compute the source window that must be rendered for a clip. */
export function tunedClipWindow(clip, buffer) {
  const sr = buffer.sampleRate || 44100;
  const total = buffer.length / sr;
  const offset = Math.max(0, Math.min(total, Number(clip?.offset) || 0));
  const dur = Math.max(0, Math.min(total - offset, Number(clip?.duration) || 0));
  const start = Math.max(0, offset - TUNE_WINDOW_LEAD);
  const end = Math.min(total, offset + dur + TUNE_WINDOW_LEAD);
  return { start, end: Math.max(start + 0.01, end), offset, dur };
}

/**
 * Get the tuned buffer + window start for a clip.
 * @returns {{buffer: AudioBuffer, windowStart: number, tuned: boolean}}
 */
export function getTunedClipBuffer(ctx, clip, sourceBuffer) {
  if (!clip || !sourceBuffer) return { buffer: sourceBuffer, windowStart: 0, tuned: false };
  const tune = normalizeVocalTune(clip.vocalTune, sourceBuffer.length / (sourceBuffer.sampleRate || 44100));
  if (!vocalTuneActive(tune)) return { buffer: sourceBuffer, windowStart: 0, tuned: false };
  const win = tunedClipWindow(clip, sourceBuffer);
  const tuneJson = JSON.stringify(tune);
  const key = `${clip.audioUrl || ''}|${sourceBuffer.sampleRate}|${sourceBuffer.length}|${hashString(tuneJson)}|${win.start.toFixed(3)}|${win.end.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit) {
    // Refresh LRU position.
    cache.delete(key);
    cache.set(key, hit);
    return { buffer: hit, windowStart: win.start, tuned: true };
  }
  let rendered;
  try {
    rendered = renderTunedWindow(ctx, sourceBuffer, tune, win.start, win.end);
  } catch (err) {
    console.warn('[vocal-tune] could not render tuned audio — playing the original clip', err);
    return { buffer: sourceBuffer, windowStart: 0, tuned: false };
  }
  cache.set(key, rendered);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  return { buffer: rendered, windowStart: win.start, tuned: true };
}

export function clearTunedCache() {
  cache.clear();
}
