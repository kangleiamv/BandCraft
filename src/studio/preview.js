/**
 * Shared live preview bus for Virtual Instruments, MIDI editor playback and
 * one-shot auditioning. Notes are synthesized with instruments.js into a
 * track gain → track effects chain → master → speakers, reusing the same DSP
 * as timeline playback and mixdown.
 */
import { getAudioContext, resumeAudio } from './audio.js';
import { createEffectChain } from './effects.js';
import { scheduleInstrumentNote } from './instruments.js';

let ctxRef = null;
let masterRef = null;
let busGainRef = null;
let currentChain = null;
let currentSig = '';
let chainGen = 0;
let preparedTrackId = null;

const sigOf = (track, bpm) => {
  let fx;
  try { fx = JSON.stringify(track?.effects || []); } catch { fx = '[]'; }
  return `${fx}|${bpm}`;
};

function ensureBus() {
  const ctx = getAudioContext();
  if (ctxRef !== ctx || !masterRef || !busGainRef) {
    ctxRef = ctx;
    masterRef = ctx.createGain();
    masterRef.gain.value = 0.85;
    masterRef.connect(ctx.destination);
    busGainRef = ctx.createGain();
    busGainRef.gain.value = 0.85;
    busGainRef.connect(masterRef);
    currentChain = null;
    currentSig = '';
    preparedTrackId = null;
    chainGen += 1;
  }
  return ctx;
}

/** Get the shared preview AudioContext + bus input (synchronous). */
export function getPreviewBus() {
  const ctx = ensureBus();
  return { ctx, input: busGainRef, master: masterRef };
}

/**
 * Point the preview bus at a track: updates volume and rebuilds the effect
 * chain when the track's effects or tempo change. Safe to call repeatedly.
 */
export async function preparePreview(track, { bpm = 92 } = {}) {
  const ctx = ensureBus();
  try { await resumeAudio(); } catch { /* needs gesture */ }
  if (!track) return { ctx, input: busGainRef };
  busGainRef.gain.value = Math.min(1.5, Math.max(0, Number(track.volume ?? 0.85)));
  preparedTrackId = track.id || null;
  const sig = sigOf(track, bpm);
  if (sig === currentSig && currentChain) return { ctx, input: busGainRef };
  if (sig === currentSig && !currentChain && currentSig) {
    // A build for this signature is already in flight.
    return { ctx, input: busGainRef };
  }
  currentSig = sig;
  const myGen = ++chainGen;
  let chain = null;
  try {
    chain = await createEffectChain(ctx, track.effects || [], { bpm });
  } catch (err) {
    console.warn('[preview] could not build effect chain', err);
  }
  if (myGen !== chainGen) {
    try { chain?.dispose(); } catch { /* noop */ }
    return { ctx, input: busGainRef };
  }
  const old = currentChain;
  try { busGainRef.disconnect(); } catch { /* noop */ }
  if (chain) {
    try {
      busGainRef.connect(chain.input);
      chain.output.connect(masterRef);
      currentChain = chain;
    } catch (err) {
      console.warn('[preview] chain connection failed, using dry bus', err);
      try { chain.dispose?.(); } catch { /* noop */ }
      chain = null;
      try { busGainRef.connect(masterRef); } catch { /* noop */ }
      currentChain = null;
    }
  } else {
    try { busGainRef.connect(masterRef); } catch { /* noop */ }
    currentChain = null;
  }
  if (!chain) currentSig = '';
  if (old && old !== currentChain) {
    try { old.output.disconnect(); } catch { /* noop */ }
    try { old.dispose(); } catch { /* noop */ }
  }
  return { ctx, input: busGainRef };
}

/** Quick synchronous trigger on the preview bus (call preparePreview on track change first). */
export function previewNote(track, instrument, midi, velocity = 0.85, opts = {}) {
  const ctx = ensureBus();
  if (track) {
    const vol = Math.min(1.5, Math.max(0, Number(track.volume ?? 0.85)));
    if (Math.abs(busGainRef.gain.value - vol) > 0.001) {
      try { busGainRef.gain.setTargetAtTime(vol, ctx.currentTime, 0.02); } catch { busGainRef.gain.value = vol; }
    }
  }
  const t = Number.isFinite(Number(opts.when)) ? Number(opts.when) : ctx.currentTime + 0.004;
  return scheduleInstrumentNote(
    ctx, busGainRef, instrument, midi, velocity, t,
    opts.duration ?? null, opts.controls || null,
    { glideFromMidi: opts.glideFromMidi },
  );
}

/** Current preview bus volume / gain (for UI meters or tests). */
export function setPreviewVolume(v) {
  ensureBus();
  busGainRef.gain.value = Math.min(1.5, Math.max(0, Number(v) || 0));
}

export function previewPreparedTrackId() {
  return preparedTrackId;
}

export function isPreviewWorkletLoaded() {
  return Boolean(ctxRef && currentChain);
}
