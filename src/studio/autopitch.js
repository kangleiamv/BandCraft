/**
 * AutoPitch real-time DSP chain.
 *
 * input ─┬─ dry ───────────────────────────────────────────────┐
 *        └─ bl-autopitch worklet → HP → LP → drive → ring mod   │
 *             → chorus → tremolo → wah → wetGain ───────────────┴→ output
 *
 * The worklet performs pitch detection + scale snapping + pitch shifting and
 * emits only the wet vocal (lead + in-key harmony layers + raw blend + crush).
 * Level mixes wet against dry: level 0 or disabled is an exact dry passthrough.
 * Works with live AudioContext and OfflineAudioContext.
 */
import { AUTOPITCH_WORKLET_SRC } from './fx/autopitchWorklet.js';
import { autopitchDSPParams, normalizeAutoPitch } from './autopitchCatalog.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(Number(v)) ? Number(v) : a));

let apUrl = '';
function workletUrl() {
  if (!apUrl && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    try { apUrl = URL.createObjectURL(new Blob([AUTOPITCH_WORKLET_SRC], { type: 'application/javascript' })); } catch { apUrl = ''; }
  }
  return apUrl;
}

const readySet = new WeakSet();
const pendingMap = new WeakMap();

export async function ensureAutoPitchWorklet(ctx) {
  if (!ctx || !ctx.audioWorklet || typeof globalThis.AudioWorkletNode === 'undefined') return false;
  if (readySet.has(ctx)) return true;
  let p = pendingMap.get(ctx);
  if (!p) {
    const url = workletUrl();
    if (!url) return false;
    p = ctx.audioWorklet.addModule(url).then(() => {
      readySet.add(ctx);
      return true;
    }).catch((err) => {
      console.warn('[autopitch] AudioWorklet failed to load — using native fallback', err);
      return false;
    });
    pendingMap.set(ctx, p);
  }
  return p;
}

const curveCache = new Map();
function makeDriveCurve(v) {
  const amt = clamp(Math.round(v * 100) / 100, 0, 4);
  if (curveCache.has(amt)) return curveCache.get(amt);
  const n = 2048;
  const curve = new Float32Array(n);
  if (amt <= 0.0001) {
    for (let i = 0; i < n; i++) curve[i] = (i / (n - 1)) * 2 - 1;
  } else {
    const k = 1 + amt * 3.1;
    const norm = Math.tanh(k) || 1;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * k) / norm;
    }
  }
  curveCache.set(amt, curve);
  return curve;
}

function drivePostGain(v) {
  return 1 / (1 + clamp(v, 0, 4) * 0.5);
}

/**
 * Build an AutoPitch chain for a track.
 * @param {BaseAudioContext} ctx
 * @param {object} config normalized or raw AutoPitch settings
 * @returns {Promise<{input: GainNode, output: GainNode, update: Function, dispose: Function}>}
 */
export async function createAutoPitchChain(ctx, config) {
  let cfg = normalizeAutoPitch(config);
  let params = autopitchDSPParams(cfg);

  const input = ctx.createGain(); input.gain.value = 1;
  const output = ctx.createGain(); output.gain.value = 1;
  const dry = ctx.createGain(); dry.gain.value = cfg.enabled ? 1 - 0.55 * (cfg.level / 100) : 1;
  const wetGain = ctx.createGain(); wetGain.gain.value = cfg.enabled ? cfg.level / 100 : 0;
  input.connect(dry); dry.connect(output);
  wetGain.connect(output);

  let worklet = null;
  let wetSource = null;
  const ok = await ensureAutoPitchWorklet(ctx);
  if (ok) {
    try {
      worklet = new globalThis.AudioWorkletNode(ctx, 'bl-autopitch', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'clamped-max', channelInterpretation: 'speakers',
        processorOptions: { params: { ...params } },
      });
      wetSource = worklet;
    } catch (err) {
      console.warn('[autopitch] could not create worklet node — native fallback', err);
      worklet = null;
    }
  }
  if (!wetSource) {
    const passthrough = ctx.createGain(); passthrough.gain.value = 1;
    wetSource = passthrough;
  }

  // --- Spectral shaping: HP + LP ----------------------------------
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.Q.value = 0.707;
  hp.frequency.value = clamp(params.fx.hp > 1 ? params.fx.hp : 20, 20, 18000);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.707;
  lp.frequency.value = clamp(params.fx.lp > 100 ? params.fx.lp : 20000, 200, 20000);
  wetSource.connect(hp); hp.connect(lp);

  // --- Drive ------------------------------------------------------
  const drive = ctx.createWaveShaper();
  drive.curve = makeDriveCurve(params.fx.drive);
  drive.oversample = '2x';
  const drivePost = ctx.createGain();
  drivePost.gain.value = drivePostGain(params.fx.drive);
  lp.connect(drive); drive.connect(drivePost);

  // --- Ring modulator --------------------------------------------
  const ringGain = ctx.createGain();
  const ringOsc = ctx.createOscillator(); ringOsc.type = 'sine';
  const ringDepth = ctx.createGain();
  const ringAmt = clamp(params.fx.ring, 0, 1.5);
  ringOsc.frequency.value = clamp(params.fx.ringHz || 50, 0.1, 400);
  ringGain.gain.value = 1 - ringAmt * 0.5;
  ringDepth.gain.value = ringAmt * 0.5;
  ringOsc.connect(ringDepth); ringDepth.connect(ringGain.gain);
  drivePost.connect(ringGain);

  // --- Chorus (two modulated delay lines) ------------------------
  const chorusDry = ctx.createGain();
  const chorusWet1 = ctx.createGain();
  const chorusWet2 = ctx.createGain();
  const chSum = ctx.createGain(); chSum.gain.value = 1;
  const delay1 = ctx.createDelay(0.2); delay1.delayTime.value = 0.017;
  const delay2 = ctx.createDelay(0.2); delay2.delayTime.value = 0.026;
  const lfo1 = ctx.createOscillator(); lfo1.type = 'sine'; lfo1.frequency.value = 0.31;
  const lfo2 = ctx.createOscillator(); lfo2.type = 'sine'; lfo2.frequency.value = 0.47;
  const lfo1Gain = ctx.createGain(); const lfo2Gain = ctx.createGain();
  lfo1.connect(lfo1Gain); lfo1Gain.connect(delay1.delayTime);
  lfo2.connect(lfo2Gain); lfo2Gain.connect(delay2.delayTime);
  const pan1 = ctx.createStereoPanner(); const pan2 = ctx.createStereoPanner();
  ringGain.connect(chorusDry); chorusDry.connect(chSum);
  ringGain.connect(delay1); delay1.connect(pan1); pan1.connect(chorusWet1); chorusWet1.connect(chSum);
  ringGain.connect(delay2); delay2.connect(pan2); pan2.connect(chorusWet2); chorusWet2.connect(chSum);

  // --- Tremolo ----------------------------------------------------
  const tremGain = ctx.createGain();
  const tremOsc = ctx.createOscillator(); tremOsc.type = 'sine'; tremOsc.frequency.value = 4.6;
  const tremDepth = ctx.createGain();
  tremOsc.connect(tremDepth); tremDepth.connect(tremGain.gain);
  chSum.connect(tremGain);

  // --- Auto-Wah peaking sweep ------------------------------------
  const wah = ctx.createBiquadFilter(); wah.type = 'peaking'; wah.Q.value = 3;
  const wahOsc = ctx.createOscillator(); wahOsc.type = 'sine'; wahOsc.frequency.value = 1.85;
  const wahDepth = ctx.createGain();
  wahOsc.connect(wahDepth); wahDepth.connect(wah.frequency);
  tremGain.connect(wah); wah.connect(wetGain);

  const lfos = [lfo1, lfo2, tremOsc, ringOsc, wahOsc];
  const start = ctx.currentTime || 0;
  for (const o of lfos) { try { o.start(start); } catch { /* noop */ } }

  const applyFx = (p, immediate) => {
    const apply = (param, value, tc = 0.025) => {
      const v = clamp(value, 0.0001, 24000);
      try {
        if (immediate) { param.cancelScheduledValues(0); param.value = v; }
        else param.setTargetAtTime(v, ctx.currentTime || 0, tc);
      } catch { try { param.value = v; } catch { /* noop */ } }
    };
    const fx = p.fx || {};
    apply(hp.frequency, fx.hp > 1 ? fx.hp : 20);
    apply(lp.frequency, fx.lp > 100 ? fx.lp : 20000);
    if (!immediate) drive.curve = makeDriveCurve(fx.drive || 0);
    apply(drivePost.gain, drivePostGain(fx.drive || 0));

    const ring = clamp(fx.ring || 0, 0, 1.5);
    apply(ringGain.gain, 1 - ring * 0.5);
    apply(ringDepth.gain, ring * 0.5);
    apply(ringOsc.frequency, clamp(fx.ringHz || 50, 0.1, 400));

    const chorus = clamp(fx.chorus || 0, 0, 1.5);
    apply(chorusDry.gain, 1 - chorus * 0.25);
    apply(chorusWet1.gain, chorus * 0.32);
    apply(chorusWet2.gain, chorus * 0.32);
    apply(lfo1Gain.gain, chorus * 0.0045);
    apply(lfo2Gain.gain, chorus * 0.0062);
    apply(pan1.pan, -0.62 * Math.min(1, chorus));
    apply(pan2.pan, 0.62 * Math.min(1, chorus));

    const trem = clamp(fx.trem || 0, 0, 1);
    apply(tremGain.gain, 1 - trem * 0.42);
    apply(tremDepth.gain, trem * 0.42);

    const wh = clamp(fx.wah || 0, 0, 1.5);
    apply(wah.frequency, 1100);
    apply(wahDepth.gain, wh * 950);
    apply(wah.Q, 2.4 + wh * 4.2);
    apply(wah.gain, wh * 10);
  };

  const applyMix = (p, immediate) => {
    const lvl = clamp(p.level, 0, 1);
    const on = Boolean(p.enabled);
    const wet = on ? lvl : 0;
    const dryV = on ? 1 - 0.55 * lvl : 1;
    const set = (param, value) => {
      try {
        if (immediate) { param.cancelScheduledValues(0); param.value = value; }
        else param.setTargetAtTime(value, ctx.currentTime || 0, 0.02);
      } catch { try { param.value = value; } catch { /* noop */ } }
    };
    set(wetGain.gain, wet);
    set(dry.gain, dryV);
  };

  applyFx(params, true);
  applyMix(params, true);

  let disposed = false;
  return {
    input, output,
    get usesWorklet() { return Boolean(worklet); },
    update(nextConfig) {
      if (disposed) return;
      const nextCfg = normalizeAutoPitch(nextConfig);
      // For live updates, keep whatever algorithm the worklet was initialized with
      // (algorithm changes rebuild the chain via a signature change upstream).
      const nextParams = autopitchDSPParams({ ...nextCfg, algorithm: cfg.algorithm });
      const immediate = typeof ctx.startRendering === 'function';
      params = nextParams;
      cfg = nextCfg;
      if (worklet) {
        try { worklet.port.postMessage({ type: 'params', params: nextParams }); } catch { /* noop */ }
      }
      applyFx(nextParams, immediate);
      applyMix(nextParams, immediate);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const o of lfos) { try { o.stop(); } catch { /* noop */ } }
      if (worklet) {
        try { worklet.port.postMessage({ type: 'dispose' }); } catch { /* noop */ }
      }
      for (const n of [input, output, dry, wetGain, worklet, wetSource, hp, lp, drive, drivePost, ringGain, ringDepth, ringOsc, chorusDry, chorusWet1, chorusWet2, chSum, delay1, delay2, lfo1, lfo2, lfo1Gain, lfo2Gain, pan1, pan2, tremGain, tremOsc, tremDepth, wah, wahOsc, wahDepth]) {
        if (!n) continue;
        try { n.disconnect(); } catch { /* noop */ }
      }
    },
  };
}

export default createAutoPitchChain;
