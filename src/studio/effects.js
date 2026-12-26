/**
 * BandCraft Studio audio-effects engine.
 *
 * Every effect in the catalog is real Web Audio DSP. Per-track chains are built from
 * native biquads / delays / waveshapers / compressors / convolvers plus a custom
 * AudioWorklet kernel for sample-level algorithms (pitch shifting, bit crushing,
 * reversing, envelope filters, expander, pumper/gater, ducker, transient shaper).
 * The same builders power live transport playback and offline mixdown/publishing.
 */
import { NOTE_BEATS } from './effectsCatalog.js';
import { normalizeEffects, paramValueToNorm } from './effectsModel.js';
import { automationValueAt } from './automation.js';
import { WORKLET_SRC } from './fx/worklet.js';
import { HD_WORKLET_SRC, HD_WORKLET_KINDS } from './fx/honeydewWorklet.js';
import { makeIR } from './fx/ir.js';
import { HD_BUILDERS } from './honeydewEffects.js';

const clampN = (v, a, b, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
};
const dbToLin = (db) => Math.pow(10, clampN(db, -90, 60, 0) / 20);
const fmt = (v, n = 2) => Number(v).toFixed(n);
const midiRate = (semi) => Math.pow(2, (Number(semi) || 0) / 12);

/* ------------------------------------------------------------------ */
/* AudioWorklet module loading + helpers                               */
/* ------------------------------------------------------------------ */

let fxWorkletUrl = '';
function workletUrl() {
  if (!fxWorkletUrl && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      fxWorkletUrl = URL.createObjectURL(new Blob([WORKLET_SRC, '\n', HD_WORKLET_SRC], { type: 'application/javascript' }));
    } catch { fxWorkletUrl = ''; }
  }
  return fxWorkletUrl;
}

const workletReady = new WeakSet();
const workletPending = new WeakMap();

/** Register the effects processor on ctx once (live AudioContext / OfflineAudioContext). */
export async function ensureFxWorklet(ctx) {
  if (!ctx || !ctx.audioWorklet || typeof globalThis.AudioWorkletNode === 'undefined') return false;
  if (workletReady.has(ctx)) return true;
  let pending = workletPending.get(ctx);
  if (!pending) {
    const url = workletUrl();
    if (!url) return false;
    pending = ctx.audioWorklet.addModule(url).then(() => {
      workletReady.add(ctx);
      return true;
    }).catch((err) => {
      console.warn('[fx] AudioWorklet module failed to load — using native fallbacks', err);
      return false;
    });
    workletPending.set(ctx, pending);
  }
  return pending;
}

function makeWorklet(ctx, kind, params, inputs = 1, bpm = 120) {
  const hd = HD_WORKLET_KINDS.includes(kind);
  if (workletReady.has(ctx) && typeof globalThis.AudioWorkletNode !== 'undefined') {
    try {
      const node = new globalThis.AudioWorkletNode(ctx, hd ? 'hd-fx' : 'bl-fx', {
        numberOfInputs: inputs, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'clamped-max', channelInterpretation: 'speakers',
        processorOptions: hd
          ? { kind, params: Array.from(params || []), bpm: Number.isFinite(Number(bpm)) && Number(bpm) > 0 ? Number(bpm) : 120 }
          : { kind, params },
      });
      const w = {
        node, isWorklet: true, params: hd ? Array.from(params || []) : { ...params },
        set(patch) {
          if (hd) {
            const next = Array.from(patch || []);
            this.params = next;
            try { node.port.postMessage({ type: 'params', params: next }); } catch { /* noop */ }
            return;
          }
          Object.assign(this.params, patch);
          try { node.port.postMessage({ type: 'params', params: patch }); } catch { /* noop */ }
        },
        dispose() {
          try { node.port.postMessage({ type: 'dispose' }); } catch { /* noop */ }
          try { node.disconnect(); } catch { /* noop */ }
        },
      };
      return w;
    } catch (err) {
      console.warn('[fx] AudioWorkletNode unavailable for', kind, err);
    }
  }
  const g = ctx.createGain();
  return {
    node: g, isWorklet: false, params: hd ? Array.from(params || []) : { ...params },
    set(patch) {
      if (hd) this.params = Array.from(patch || []);
      else Object.assign(this.params, patch);
    },
    dispose() { try { g.disconnect(); } catch { /* noop */ } },
  };
}

/* ------------------------------------------------------------------ */
/* Small node factories / builders return shape                        */
/* ------------------------------------------------------------------ */

function makeGain(ctx, v = 1) {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}
function makeBq(ctx, type, freq = 1000, q = 0.707, gainDb = 0) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = clampN(freq, 10, ctx.sampleRate * 0.48, 1000);
  f.Q.value = clampN(q, 0.0001, 40, 0.707);
  f.gain.value = clampN(gainDb, -60, 60, 0);
  return f;
}
function setBq(ctx, f, { type, freq, q, gain } = {}) {
  if (type !== undefined) { try { f.type = type; } catch { /* noop */ } }
  if (freq !== undefined) apSet(ctx, f.frequency, clampN(freq, 10, ctx.sampleRate * 0.48, 1000));
  if (q !== undefined) apSet(ctx, f.Q, clampN(q, 0.0001, 40, 0.707));
  if (gain !== undefined) apSet(ctx, f.gain, clampN(gain, -60, 60, 0));
}
function makeDelay(ctx, time = 0.2, max = 5) {
  const d = ctx.createDelay(max);
  d.delayTime.value = clampN(time, 0, max, 0);
  return d;
}
function addOsc(ctx, bag, type = 'sine', freq = 1) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = clampN(freq, 0.001, 24000, 1);
  try { o.start(0); } catch { /* noop */ }
  if (bag) bag.oscs.push(o);
  return o;
}
function apSet(ctx, param, v, tc = 0.012) {
  if (!param) return;
  const t = ctx.currentTime || 0;
  try {
    param.cancelScheduledValues(t);
    param.setTargetAtTime(Number.isFinite(Number(v)) ? Number(v) : 0, t, tc);
  } catch {
    try { param.value = v; } catch { /* noop */ }
  }
}
function apSetNow(ctx, param, v) {
  try { param.cancelScheduledValues(ctx.currentTime || 0); param.value = v; } catch { /* noop */ }
}

function mkFx(input, output, updaters = {}, bag = { oscs: [], worklets: [] }) {
  return {
    input, output, updaters,
    dispose() {
      for (const o of bag.oscs || []) {
        try { o.stop(); } catch { /* noop */ }
        try { o.disconnect(); } catch { /* noop */ }
      }
      for (const w of bag.worklets || []) {
        try { w.dispose?.(); } catch { /* noop */ }
      }
    },
  };
}

function makeHelpers(ctx, bpm) {
  const tempo = clampN(bpm, 40, 240, 92);
  const beat = (slug, fallback = 1) => ((NOTE_BEATS[slug] ?? fallback) * 60) / tempo;
  return {
    ctx, bpm: tempo, sr: ctx.sampleRate, beat, noteSec: beat,
    ir(key, seconds, opts) { return makeIR(ctx, key, seconds, opts); },
    worklet(kind, params, inputs = 1) { return makeWorklet(ctx, kind, params, inputs, tempo); },
    set(param, v, tc) { apSet(ctx, param, v, tc); },
    setNow(param, v) { apSetNow(ctx, param, v); },
  };
}

const addUpd = (u, slug, fn) => {
  if (!u[slug]) u[slug] = [];
  u[slug].push(fn);
};

/** Stereo mid/side width insert: returns { input, output, setWidth(v) }. */
function makeWidthMatrix(ctx) {
  const input = makeGain(ctx, 1);
  const split = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const mFromL = makeGain(ctx, 0.5), mFromR = makeGain(ctx, 0.5);
  const sFromL = makeGain(ctx, 0.5), sFromR = makeGain(ctx, -0.5);
  const mid = makeGain(ctx, 1), side = makeGain(ctx, 1);
  const midL = makeGain(ctx, 1), midR = makeGain(ctx, 1);
  const sideL = makeGain(ctx, 1), sideR = makeGain(ctx, -1);
  input.connect(split);
  split.connect(mFromL, 0); split.connect(sFromL, 0);
  split.connect(mFromR, 1); split.connect(sFromR, 1);
  mFromL.connect(mid); mFromR.connect(mid);
  sFromL.connect(side); sFromR.connect(side);
  mid.connect(midL); mid.connect(midR);
  side.connect(sideL); side.connect(sideR);
  midL.connect(merger, 0, 0); sideL.connect(merger, 0, 0);
  midR.connect(merger, 0, 1); sideR.connect(merger, 0, 1);
  return {
    input, output: merger, sideL, sideR,
    setWidth(v) { apSet(ctx, sideL.gain, v); apSet(ctx, sideR.gain, -v); },
  };
}

/* ------------------------------------------------------------------ */
/* Reverb family                                                       */
/* ------------------------------------------------------------------ */

function fxVocalVerb2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix * 0.45);
  const wet = makeGain(ctx, p.dryWetMix * 1.3);
  const conv = ctx.createConvolver();
  conv.normalize = true;
  const st = { ...p };
  const buildIR = () => H.ir(`vocalVerb2|${fmt(st.size, 2)}|${fmt(st.earlyReflectGain, 2)}`, 0.55 + st.size * 3.2, {
    kind: 'hall', brightness: 6400, early: st.earlyReflectGain, preDelay: 0.014, decay: 2.2,
  });
  conv.buffer = buildIR();
  const w = H.worklet('ducker', { threshold: dbToLin(p.duckingThreshold), amount: p.duckingActive ? clampN(p.duckingAmount * 2.4, 0, 1, 0) : 0 }, 2);
  const bag = { oscs: [], worklets: [w] };
  input.connect(dry); dry.connect(output);
  input.connect(conv);
  if (w.isWorklet) {
    input.connect(w.node, 0, 0);   // sidechain = dry vocal
    conv.connect(w.node, 0, 1);    // wet signal to duck
    w.node.connect(wet);
  } else {
    conv.connect(wet);
  }
  wet.connect(output);
  const u = {};
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v * 0.45); H.set(wet.gain, v * 1.3); });
  addUpd(u, '*', (next) => {
    const prev = st.size; const prevEarly = st.earlyReflectGain;
    Object.assign(st, next);
    if (st.size !== prev || st.earlyReflectGain !== prevEarly) {
      try { conv.buffer = H.ir(`vocalVerb2|${fmt(st.size, 2)}|${fmt(st.earlyReflectGain, 2)}`, 0.55 + st.size * 3.2, { kind: 'hall', brightness: 6400, early: st.earlyReflectGain, preDelay: 0.014, decay: 2.2 }); } catch { /* noop */ }
    }
    w.set({ threshold: dbToLin(st.duckingThreshold), amount: st.duckingActive ? clampN(st.duckingAmount * 2.4, 0, 1, 0) : 0 });
  });
  return mkFx(input, output, u, bag);
}

function fxShimmer(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - (p.mix / 100) * 0.55);
  const wet = makeGain(ctx, (p.mix / 100) * 1.35);
  const wetBus = makeGain(ctx, 1);
  const irLong = H.ir('shimmer|long', 3.2, { kind: 'plate', brightness: 7600, early: 0.12, decay: 1.7 });
  const irShort = H.ir('shimmer|short', 0.35, { kind: 'room', brightness: 5200, early: 0.9, decay: 1.5, preDelay: 0.018 });
  const convA = ctx.createConvolver(); convA.normalize = true; convA.buffer = irLong;
  const gA = makeGain(ctx, 0.85);
  input.connect(convA); convA.connect(gA); gA.connect(wetBus);
  const wPitch = H.worklet('pitch', { voices: [{ semi: 12, gain: 1 }], dry: 0, window: 0.075 });
  const convB = ctx.createConvolver(); convB.normalize = true; convB.buffer = irLong;
  const gB = makeGain(ctx, 0.4);
  input.connect(wPitch.node); wPitch.node.connect(convB); convB.connect(gB); gB.connect(wetBus);
  const wPitch2 = H.worklet('pitch', { voices: [{ semi: 19, gain: 1 }], dry: 0, window: 0.085 });
  const dlyC = makeDelay(ctx, 0.28, 1);
  const convC = ctx.createConvolver(); convC.normalize = true; convC.buffer = H.ir('shimmer|high', 1.6, { kind: 'plate', brightness: 8600, early: 0.05, decay: 1.8 });
  const gC = makeGain(ctx, 0.22);
  input.connect(wPitch2.node); wPitch2.node.connect(dlyC); dlyC.connect(convC); convC.connect(gC); gC.connect(wetBus);
  const convD = ctx.createConvolver(); convD.normalize = true; convD.buffer = irShort;
  const gD = makeGain(ctx, (p.diffusion / 100) * 0.75);
  input.connect(convD); convD.connect(gD); gD.connect(wetBus);
  // Wet feedback tail: wetBus -> fbDelay -> fbGain -> wetBus (cycle contains a DelayNode)
  const fbDelay = makeDelay(ctx, 0.47, 1);
  const fbGain = makeGain(ctx, (p.tail / 100) * 0.6);
  wetBus.connect(fbDelay); fbDelay.connect(fbGain); fbGain.connect(wetBus);
  // Chorus-like modulation on the wet bus
  const bag = { oscs: [], worklets: [wPitch, wPitch2] };
  const modDelay = makeDelay(ctx, 0.018, 0.12);
  const osc = addOsc(ctx, bag, 'sine', 0.32);
  const modGain = makeGain(ctx, (p.modulation / 100) * 0.006);
  osc.connect(modGain); modGain.connect(modDelay.delayTime);
  wetBus.connect(modDelay); modDelay.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const u = {};
  addUpd(u, 'mix', (v) => { H.set(dry.gain, 1 - (v / 100) * 0.55); H.set(wet.gain, (v / 100) * 1.35); });
  addUpd(u, 'modulation', (v) => H.set(modGain.gain, (v / 100) * 0.006));
  addUpd(u, 'tail', (v) => H.set(fbGain.gain, (v / 100) * 0.6));
  addUpd(u, 'diffusion', (v) => H.set(gD.gain, (v / 100) * 0.75));
  return mkFx(input, output, u, bag);
}

const HYBRID_IR = {
  basic: ['hall', 1.5, 5200, 2.3], roomShort: ['room', 0.8, 6000, 2.2],
  chamberShort: ['chamber', 1.1, 5600, 2.2], smallAmbienceShort: ['ambience', 0.7, 5000, 2.2],
  mediumAmbienceShort: ['ambience', 1.25, 5400, 2.0], largeHallShort: ['hall', 2.4, 5800, 2.0],
  smallHallShort: ['hall', 1.4, 6000, 2.2], churchShort: ['church', 2.8, 4800, 1.9],
  longPlateShort: ['plate', 2.0, 7000, 1.8],
};

function fxReverbHybrid(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix);
  const wet = makeGain(ctx, p.dryWetMix * 1.4);
  const conv = ctx.createConvolver(); conv.normalize = true;
  const st = { ...p };
  const buildIR = () => {
    const [kind, base, bright, decay] = HYBRID_IR[st.irType] || HYBRID_IR.basic;
    const secs = base * (0.55 + (st.roomSize / 10) * 1.5);
    const key = `hybrid|${st.irType}|${fmt(st.roomSize, 2)}|${Math.round(st.dampening)}`;
    return H.ir(key, secs, { kind, brightness: Math.min(bright * 1.2, st.dampening), early: 0.35, decay });
  };
  const width = makeWidthMatrix(ctx);
  const w0 = 0.15 + (p.spread / 10) * 1.25;
  width.setWidth(w0);
  conv.buffer = buildIR();
  input.connect(conv); conv.connect(width.input); width.output.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const u = {};
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v); H.set(wet.gain, v * 1.4); });
  addUpd(u, 'spread', (v) => width.setWidth(0.15 + (v / 10) * 1.25));
  addUpd(u, '*', (next) => {
    const prev = st.irType, prevSize = st.roomSize, prevDamp = st.dampening;
    Object.assign(st, next);
    if (st.irType !== prev || st.roomSize !== prevSize || st.dampening !== prevDamp) {
      try { conv.buffer = buildIR(); } catch { /* noop */ }
    }
  });
  return mkFx(input, output, u);
}

function fxSpringReverb2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - (clampN(p.intensity, 0, 100, 0) / 100) * 0.35);
  const wet = makeGain(ctx, (p.intensity / 100) * 1.9);
  const conv = ctx.createConvolver(); conv.normalize = true;
  const st = { ...p };
  const buildIR = () => H.ir(`springReverb2|${st.mode}`, st.mode === 'long' ? 2.9 : 1.7, {
    kind: 'spring', brightness: st.mode === 'long' ? 4200 : 5600, early: 0.25, decay: st.mode === 'long' ? 1.5 : 1.9, preDelay: 0.004,
  });
  conv.buffer = buildIR();
  input.connect(dry); dry.connect(output);
  input.connect(conv); conv.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => { H.set(wet.gain, (v / 100) * 1.9); H.set(dry.gain, 1 - (v / 100) * 0.35); });
  addUpd(u, 'mode', (v) => { st.mode = v; try { conv.buffer = buildIR(); } catch { /* noop */ } });
  return mkFx(input, output, u);
}

function fxSimpleStudioReverb(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - (p.mix / 10) * 0.4);
  const wet = makeGain(ctx, (p.mix / 10) * 1.6);
  const conv = ctx.createConvolver(); conv.normalize = true;
  const st = { ...p };
  const buildIR = () => {
    const secs = 0.35 + (st.size / 10) * 2.1;
    const bright = 1500 + (st.color / 10) * 9500;
    return H.ir(`studio|${fmt(st.color, 2)}|${fmt(st.size, 2)}`, secs, {
      kind: st.size < 3.5 ? 'room' : 'hall', brightness: bright, early: 0.45, decay: 2.2,
    });
  };
  conv.buffer = buildIR();
  input.connect(dry); dry.connect(output);
  input.connect(conv); conv.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'mix', (v) => { H.set(dry.gain, 1 - (v / 10) * 0.4); H.set(wet.gain, (v / 10) * 1.6); });
  addUpd(u, '*', (next) => {
    const prevColor = st.color, prevSize = st.size;
    Object.assign(st, next);
    if (st.color !== prevColor || st.size !== prevSize) { try { conv.buffer = buildIR(); } catch { /* noop */ } }
  });
  return mkFx(input, output, u);
}

const UNIVERB_IR = {
  atriumADED: ['hall', 2.1, 4600, 2.0, 0.03], classroom: ['room', 0.65, 5200, 2.4, 0.008],
  collegeStairwell: ['stairwell', 1.6, 4200, 1.9, 0.02], drumBooth2: ['booth', 0.32, 6000, 2.6, 0.003],
  hallADED: ['hall', 1.8, 4400, 2.0, 0.035], hotelHall: ['hall', 1.15, 3600, 2.2, 0.015],
  studentUnionStairwellTop: ['stairwell', 2.0, 4800, 1.9, 0.025], womensInstitute: ['chamber', 1.45, 5600, 2.1, 0.02],
};

function fxUniverb(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix * 0.85);
  const wet = makeGain(ctx, p.dryWetMix * 1.35);
  const conv = ctx.createConvolver(); conv.normalize = true;
  const st = { ...p };
  const buildIR = () => {
    const [kind, secs, bright, decay, pre] = UNIVERB_IR[st.irType] || UNIVERB_IR.womensInstitute;
    return H.ir(`univerb|${st.irType}`, secs, { kind, brightness: bright, early: 0.55, decay, preDelay: pre });
  };
  conv.buffer = buildIR();
  input.connect(dry); dry.connect(output);
  input.connect(conv); conv.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v * 0.85); H.set(wet.gain, v * 1.35); });
  addUpd(u, 'irType', (v) => { st.irType = v; try { conv.buffer = buildIR(); } catch { /* noop */ } });
  return mkFx(input, output, u);
}

const LEGACY_REVERB_IR = {
  room: ['room', 0.75, 5500, 2.3, 0.01], chamber: ['chamber', 1.15, 5200, 2.2, 0.018],
  smallAmbience: ['ambience', 0.7, 5000, 2.2, 0.01], mediumAmbience: ['ambience', 1.3, 5200, 2.1, 0.016],
  largeHall: ['hall', 2.6, 5400, 2.0, 0.03], smallHall: ['hall', 1.35, 5800, 2.2, 0.02],
  church: ['church', 3.0, 4600, 1.9, 0.035], longPlate: ['plate', 2.0, 7000, 1.8, 0.005],
  vintageSpring: ['spring', 1.8, 5200, 1.8, 0.004],
};

function fxLegacyReverb(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix * 0.85);
  const wet = makeGain(ctx, p.dryWetMix * 1.35);
  const conv = ctx.createConvolver(); conv.normalize = true;
  const st = { ...p };
  const buildIR = () => {
    const [kind, secs, bright, decay, pre] = LEGACY_REVERB_IR[st.irType] || LEGACY_REVERB_IR.chamber;
    return H.ir(`legacyReverb|${st.irType}`, secs, { kind, brightness: bright, early: 0.45, decay, preDelay: pre });
  };
  conv.buffer = buildIR();
  input.connect(dry); dry.connect(output);
  input.connect(conv); conv.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v * 0.85); H.set(wet.gain, v * 1.35); });
  addUpd(u, 'irType', (v) => { st.irType = v; try { conv.buffer = buildIR(); } catch { /* noop */ } });
  return mkFx(input, output, u);
}

function fxOneKnobRoom(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - (p.intensity / 100) * 0.3);
  const wet = makeGain(ctx, (p.intensity / 100) * 1.8);
  const conv = ctx.createConvolver(); conv.normalize = true;
  conv.buffer = H.ir('oneKnobRoom|room', 1.15, { kind: 'room', brightness: 5200, early: 0.65, decay: 2.0, preDelay: 0.008 });
  input.connect(dry); dry.connect(output);
  input.connect(conv); conv.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => { H.set(dry.gain, 1 - (v / 100) * 0.3); H.set(wet.gain, (v / 100) * 1.8); });
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* EQ + filter family                                                  */
/* ------------------------------------------------------------------ */

function fxVisualEq(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const filters = [];
  for (let i = 0; i < 3; i++) {
    const f = makeBq(ctx, p[`filter${i}Type`], p[`filter${i}Freq`], 1, p[`filter${i}Gain`]);
    filters.push(f);
    if (i === 0) { input.connect(f); } else { filters[i - 1].connect(f); }
  }
  filters[2].connect(output);
  const st = { ...p };
  const apply = (i) => {
    const f = filters[i];
    const active = Boolean(st[`filter${i}Active`]);
    const type = st[`filter${i}Type`];
    const bw = clampN(st[`filter${i}Bandwidth`], 0, 1, 0.17);
    const q = type === 'peaking' ? 0.3 + bw * 7 : type === 'lowshelf' || type === 'highshelf' ? 0.707 : 0.5 + bw * 9;
    if (!active) {
      try { f.type = 'allpass'; } catch { /* noop */ }
      H.set(f.frequency, 20); H.set(f.Q, 0.0001); H.set(f.gain, 0);
      return;
    }
    try { f.type = type; } catch { /* noop */ }
    H.set(f.frequency, clampN(st[`filter${i}Freq`], 20, 20000, 1000));
    H.set(f.Q, q);
    H.set(f.gain, st[`filter${i}Gain`]);
  };
  const u = {};
  for (let i = 0; i < 3; i++) {
    for (const key of ['Active', 'Type', 'Freq', 'Gain', 'Bandwidth']) {
      const slug = `filter${i}${key}`;
      addUpd(u, slug, (v) => { st[slug] = v; apply(i); });
    }
  }
  for (let i = 0; i < 3; i++) apply(i);
  return mkFx(input, output, u);
}

function fxThreeBandEq(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const low = makeBq(ctx, 'lowshelf', 200, 0.707, p.lowGain);
  const mid = makeBq(ctx, 'peaking', p.midFreq, 0.8, p.midGain);
  const high = makeBq(ctx, 'highshelf', 4200, 0.707, p.highGain);
  input.connect(low); low.connect(mid); mid.connect(high); high.connect(output);
  const u = {};
  addUpd(u, 'lowGain', (v) => H.set(low.gain, v));
  addUpd(u, 'midGain', (v) => H.set(mid.gain, v));
  addUpd(u, 'highGain', (v) => H.set(high.gain, v));
  addUpd(u, 'midFreq', (v) => H.set(mid.frequency, clampN(v, 100, 8000, 1000)));
  return mkFx(input, output, u);
}

function fxThreeBandEq2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const hpf = makeBq(ctx, 'highpass', p.hpfFreq, 0.707, 0);
  const peak = makeBq(ctx, 'peaking', p.peakFreq, p.peakQ, p.peakGain);
  const lpf = makeBq(ctx, 'lowpass', p.lpfFreq, 0.707, 0);
  input.connect(hpf); hpf.connect(peak); peak.connect(lpf); lpf.connect(output);
  const u = {};
  addUpd(u, 'hpfFreq', (v) => H.set(hpf.frequency, v));
  addUpd(u, 'lpfFreq', (v) => H.set(lpf.frequency, v));
  addUpd(u, 'peakFreq', (v) => H.set(peak.frequency, v));
  addUpd(u, 'peakGain', (v) => H.set(peak.gain, v));
  addUpd(u, 'peakQ', (v) => H.set(peak.Q, v));
  return mkFx(input, output, u);
}

const GE7_BANDS = [
  ['gainAt100Hz', 100], ['gainAt200Hz', 200], ['gainAt400Hz', 400], ['gainAt800Hz', 800],
  ['gainAt1600Hz', 1600], ['gainAt3200Hz', 3200], ['gainAt6400Hz', 6400],
];

function fxBossGE7(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const level = makeGain(ctx, dbToLin(p.level));
  let prev = input;
  const filters = [];
  for (const [slug, freq] of GE7_BANDS) {
    const f = makeBq(ctx, 'peaking', freq, 1.4, p[slug]);
    prev.connect(f); prev = f; filters.push(f);
  }
  prev.connect(level); level.connect(output);
  const u = {};
  GE7_BANDS.forEach(([slug], i) => addUpd(u, slug, (v) => H.set(filters[i].gain, v)));
  addUpd(u, 'level', (v) => H.set(level.gain, dbToLin(v)));
  return mkFx(input, output, u);
}

const FILTER_TYPES = new Set(['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass']);

function fxFilter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const f = makeBq(ctx, p.filterType, p.frequency, Math.max(0.001, p.q), p.gain);
  input.connect(f); f.connect(output);
  const u = {};
  addUpd(u, 'filterType', (v) => { if (FILTER_TYPES.has(v)) { try { f.type = v; } catch { /* noop */ } } });
  addUpd(u, 'frequency', (v) => H.set(f.frequency, clampN(v, 30, 12000, 1000)));
  addUpd(u, 'q', (v) => H.set(f.Q, Math.max(0.001, v)));
  addUpd(u, 'gain', (v) => H.set(f.gain, v));
  return mkFx(input, output, u);
}

function fxOneKnobBrighter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const low = makeBq(ctx, 'lowshelf', 180, 0.707, -(clampN(p.intensity, 0, 100, 0) / 100) * 3);
  const high = makeBq(ctx, 'highshelf', 3200, 0.707, (clampN(p.intensity, 0, 100, 0) / 100) * 13);
  input.connect(low); low.connect(high); high.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    H.set(high.gain, i * 13);
    H.set(low.gain, -i * 3);
  });
  return mkFx(input, output, u);
}

function fxOneKnobBassy(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const initI = clampN(p.intensity, 0, 100, 0) / 100;
  const low = makeBq(ctx, 'lowshelf', 120, 0.707, initI * 14);
  const body = makeBq(ctx, 'peaking', 70, 1.1, initI * 5);
  input.connect(low); low.connect(body); body.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    H.set(low.gain, i * 14);
    H.set(body.gain, i * 5);
  });
  return mkFx(input, output, u);
}

const LEGACY_EQ_MODES = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'];

function fxFiveBandParamEQ(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const out = makeGain(ctx, dbToLin(p.outLevel));
  const st = { ...p };
  const bands = [];
  let prev = input;
  for (let i = 1; i <= 5; i++) {
    const f = makeBq(ctx, st[`p${i}Mode`] || 'peaking', st[`p${i}Freq`], st[`p${i}Q`], st[`p${i}Gain`]);
    prev.connect(f); prev = f; bands.push(f);
  }
  prev.connect(out); out.connect(output);
  const apply = (i) => {
    const f = bands[i - 1];
    try { f.type = LEGACY_EQ_MODES.includes(st[`p${i}Mode`]) ? st[`p${i}Mode`] : 'peaking'; } catch { /* noop */ }
    H.set(f.frequency, clampN(st[`p${i}Freq`], 20, 20000, 400));
    H.set(f.Q, Math.max(0.05, st[`p${i}Q`] || 0.7));
    H.set(f.gain, st[`p${i}Gain`]);
  };
  const u = {};
  addUpd(u, 'outLevel', (v) => H.set(out.gain, dbToLin(v)));
  for (let i = 1; i <= 5; i++) {
    for (const key of ['Gain', 'Freq', 'Q', 'Mode']) {
      const slug = `p${i}${key}`;
      addUpd(u, slug, (v) => { st[slug] = v; apply(i); });
    }
  }
  return mkFx(input, output, u);
}

function fxParamEQ(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const out = makeGain(ctx, dbToLin(p.outputLevel));
  const st = { ...p };
  const bands = [1, 2].map((i) => makeBq(ctx, LEGACY_EQ_MODES[Math.round(st[`p${i}Mode`]) || 0] || 'peaking', st[`p${i}Freq`], st[`p${i}Q`], st[`p${i}Gain`]));
  input.connect(bands[0]); bands[0].connect(bands[1]); bands[1].connect(out); out.connect(output);
  const apply = (i) => {
    const f = bands[i - 1];
    const mode = LEGACY_EQ_MODES[Math.round(st[`p${i}Mode`])] || 'peaking';
    try { f.type = mode; } catch { /* noop */ }
    H.set(f.frequency, clampN(st[`p${i}Freq`], 20, 20000, 400));
    H.set(f.Q, Math.max(0.05, st[`p${i}Q`] || 0.7));
    H.set(f.gain, st[`p${i}Gain`]);
  };
  const u = {};
  addUpd(u, 'outputLevel', (v) => H.set(out.gain, dbToLin(v)));
  for (let i = 1; i <= 2; i++) {
    for (const key of ['Gain', 'Freq', 'Q', 'Mode']) {
      const slug = `p${i}${key}`;
      addUpd(u, slug, (v) => { st[slug] = v; apply(i); });
    }
  }
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* Delay family                                                        */
/* ------------------------------------------------------------------ */

function makeStereoDelayGraph(ctx, input, merger, st, H, timeFn, opts = {}) {
  const splitter = ctx.createChannelSplitter(2);
  input.connect(splitter);
  const lines = [0, 1].map((c) => {
    const d = makeDelay(ctx, 0.3, 4);
    const hpf = makeBq(ctx, 'highpass', opts.hpf ?? 50, 0.707, 0);
    const lpf = makeBq(ctx, 'lowpass', opts.lpf ?? 16000, 0.707, 0);
    const fb = makeGain(ctx, 0.2);
    splitter.connect(d, c, 0);
    d.connect(hpf); hpf.connect(lpf); lpf.connect(fb); fb.connect(d);
    lpf.connect(merger, 0, c);
    return { d, hpf, lpf, fb };
  });
  return { splitter, lines, timeFn };
}

function fxDdelayPlus2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, p.dry), wet = makeGain(ctx, p.wet);
  const level = makeGain(ctx, dbToLin(p.level));
  const sum = makeGain(ctx, 1), merger = ctx.createChannelMerger(2);
  const st = { ...p };
  const g = makeStereoDelayGraph(ctx, input, merger, st, H, null, { hpf: p.hpf, lpf: p.lpf });
  const lines = g.lines;
  const timeFor = () => clampN(st.delayUnitSelection === 'delayTimeMsec' ? st.delayTimeMsec : H.beat(st.delayTimeBeats, 1), 0.004, 3.8, 0.3);
  const applyTimes = () => {
    const t = timeFor();
    const sp = clampN(st.spread, 0, 1, 0.5);
    H.set(lines[0].d.delayTime, Math.max(0.004, t * (1 - sp * 0.12)));
    H.set(lines[1].d.delayTime, Math.max(0.004, t * (1 + sp * 0.12)));
  };
  applyTimes();
  for (const ln of lines) ln.fb.gain.value = clampN(p.feedback, 0, 0.5, 0.1);
  input.connect(dry); dry.connect(sum);
  merger.connect(wet); wet.connect(sum);
  sum.connect(level); level.connect(output);
  const u = {};
  const reTime = (key) => addUpd(u, key, (v) => { st[key] = v; applyTimes(); });
  reTime('delayUnitSelection'); reTime('delayTimeMsec'); reTime('delayTimeBeats'); reTime('spread');
  addUpd(u, 'feedback', (v) => { for (const ln of lines) H.set(ln.fb.gain, clampN(v, 0, 0.5, 0.1)); });
  addUpd(u, 'hpf', (v) => { for (const ln of lines) H.set(ln.hpf.frequency, v); });
  addUpd(u, 'lpf', (v) => { for (const ln of lines) H.set(ln.lpf.frequency, v); });
  addUpd(u, 'dry', (v) => H.set(dry.gain, v));
  addUpd(u, 'wet', (v) => H.set(wet.gain, v));
  addUpd(u, 'level', (v) => H.set(level.gain, dbToLin(v)));
  return mkFx(input, output, u);
}

function fxBeatSyncDelay2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix), wet = makeGain(ctx, p.dryWetMix);
  const merging = ctx.createChannelMerger(2);
  const st = { ...p };
  const g = makeStereoDelayGraph(ctx, input, merging, st, H, null, { hpf: 30, lpf: p.cutoff });
  const lines = g.lines;
  const applyTime = () => {
    const t = clampN(st.delayUnitSelection === 'delayTime' ? st.delayTime : H.beat(st.syncDelay, 1), 0.005, 3.9, 0.4);
    for (const ln of lines) H.set(ln.d.delayTime, t);
  };
  applyTime();
  for (const ln of lines) ln.fb.gain.value = clampN(p.feedback, 0, 0.85, 0.2);
  input.connect(dry); dry.connect(output);
  merging.connect(wet); wet.connect(output);
  const u = {};
  const reTime = (key) => addUpd(u, key, (v) => { st[key] = v; applyTime(); });
  reTime('delayUnitSelection'); reTime('delayTime'); reTime('syncDelay');
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v); H.set(wet.gain, v); });
  addUpd(u, 'feedback', (v) => { for (const ln of lines) H.set(ln.fb.gain, v); });
  addUpd(u, 'cutoff', (v) => { for (const ln of lines) H.set(ln.lpf.frequency, v); });
  return mkFx(input, output, u);
}

function fxPingpongDelay(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - p.dryWetMix), wet = makeGain(ctx, p.dryWetMix * 1.1);
  const st = { ...p };
  // Mono feed for the first tap
  const split = ctx.createChannelSplitter(2);
  const inL = makeGain(ctx, 0.5), inR = makeGain(ctx, 0.5), mono = makeGain(ctx, 1);
  input.connect(split); split.connect(inL, 0); split.connect(inR, 1); inL.connect(mono); inR.connect(mono);
  const delayL = makeDelay(ctx, 0.4, 5);
  const delayR = makeDelay(ctx, 0.8, 5);
  const cutoff = makeBq(ctx, 'lowpass', p.cutoff, 0.707, 0);
  const fb = makeGain(ctx, clampN(p.feedback, 0, 0.85, 0.3));
  mono.connect(delayL);
  delayL.connect(delayR);
  delayR.connect(cutoff); cutoff.connect(fb); fb.connect(delayL); // feedback cycle includes delays
  const panL = ctx.createStereoPanner();
  const panR = ctx.createStereoPanner();
  panL.pan.value = -clampN(p.spread, 0, 1, 1);
  panR.pan.value = clampN(p.spread, 0, 1, 1);
  const wetL = makeGain(ctx, 0.8), wetR = makeGain(ctx, 0.8);
  delayL.connect(panL);
  // right tap comes from the second delay line only (classic ping-pong), left from delayL
  delayR.connect(panR);
  panL.connect(wetL); panR.connect(wetR);
  wetL.connect(wet); wetR.connect(wet);
  wet.connect(output);
  input.connect(dry); dry.connect(output);
  const timeL = () => clampN(st.delayUnitSelection === 'delayTimeSec' ? st.delayTimeSec : H.beat(st.delayTimeBeats, 1), 0.01, 2.5, 0.6);
  const timeR = () => timeL() + clampN(st.delayOffsetUnitSelection === 'delayOffsetSec' ? st.delayOffsetSec : H.beat(st.delayOffsetBeats, 1), 0.01, 2.5, 0.6);
  const applyTimes = () => { H.set(delayL.delayTime, timeL()); H.set(delayR.delayTime, timeR()); };
  applyTimes();
  const u = {};
  const reTime = (key) => addUpd(u, key, (v) => { st[key] = v; applyTimes(); });
  reTime('delayUnitSelection'); reTime('delayTimeSec'); reTime('delayTimeBeats');
  reTime('delayOffsetUnitSelection'); reTime('delayOffsetSec'); reTime('delayOffsetBeats');
  addUpd(u, 'dryWetMix', (v) => { H.set(dry.gain, 1 - v); H.set(wet.gain, v * 1.1); });
  addUpd(u, 'feedback', (v) => H.set(fb.gain, clampN(v, 0, 0.85, 0.3)));
  addUpd(u, 'cutoff', (v) => H.set(cutoff.frequency, v));
  addUpd(u, 'spread', (v) => { H.set(panL.pan, -v); H.set(panR.pan, v); });
  return mkFx(input, output, u);
}

function fxDdelay(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, p.dry / 100), wet = makeGain(ctx, p.wet / 100);
  const level = makeGain(ctx, dbToLin(p.level));
  const sum = makeGain(ctx, 1), merger = ctx.createChannelMerger(2);
  const st = { ...p };
  const g = makeStereoDelayGraph(ctx, input, merger, st, H, null, { hpf: p.hpf, lpf: p.lpf });
  const lines = g.lines;
  const t = clampN(p.time, 0.01, 2.6, 1);
  for (const ln of lines) { ln.d.delayTime.value = t; ln.fb.gain.value = clampN(p.regen / 100, 0, 0.88, 0.25); }
  input.connect(dry); dry.connect(sum); merger.connect(wet); wet.connect(sum); sum.connect(level); level.connect(output);
  const u = {};
  addUpd(u, 'time', (v) => { for (const ln of lines) H.set(ln.d.delayTime, clampN(v, 0.01, 2.6, 1)); });
  addUpd(u, 'regen', (v) => { for (const ln of lines) H.set(ln.fb.gain, clampN(v / 100, 0, 0.88, 0.25)); });
  addUpd(u, 'hpf', (v) => { for (const ln of lines) H.set(ln.hpf.frequency, v); });
  addUpd(u, 'lpf', (v) => { for (const ln of lines) H.set(ln.lpf.frequency, v); });
  addUpd(u, 'dry', (v) => H.set(dry.gain, v / 100));
  addUpd(u, 'wet', (v) => H.set(wet.gain, v / 100));
  addUpd(u, 'level', (v) => H.set(level.gain, dbToLin(v)));
  return mkFx(input, output, u);
}

function fxOneKnobEcho(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1 - (p.intensity / 100) * 0.15), wet = makeGain(ctx, (p.intensity / 100) * 1.15);
  const merger = ctx.createChannelMerger(2);
  const st = { ...p };
  const g = makeStereoDelayGraph(ctx, input, merger, st, H, null, { hpf: 120, lpf: 4400 });
  const lines = g.lines;
  lines[0].d.delayTime.value = 0.24;
  lines[1].d.delayTime.value = 0.36;
  const fb0 = (p.intensity / 100) * 0.62;
  for (const ln of lines) ln.fb.gain.value = fb0;
  input.connect(dry); dry.connect(output); merger.connect(wet); wet.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    H.set(dry.gain, 1 - i * 0.15); H.set(wet.gain, i * 1.15);
    for (const ln of lines) H.set(ln.fb.gain, i * 0.62);
  });
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* Modulation family                                                   */
/* ------------------------------------------------------------------ */

function fxChorus(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 0.75), wet = makeGain(ctx, 0.75);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const dL = makeDelay(ctx, 0.02, 0.08), dR = makeDelay(ctx, 0.027, 0.08);
  const bag = { oscs: [], worklets: [] };
  const osc = addOsc(ctx, bag, 'sine', p.rate);
  const gL = makeGain(ctx, p.depth * 0.004), gR = makeGain(ctx, -p.depth * 0.004);
  osc.connect(gL); osc.connect(gR); gL.connect(dL.delayTime); gR.connect(dR.delayTime);
  input.connect(split); split.connect(dL, 0); split.connect(dR, 1);
  dL.connect(merge, 0, 0); dR.connect(merge, 0, 1);
  merge.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const u = {};
  addUpd(u, 'rate', (v) => H.set(osc.frequency, clampN(v, 0.01, 20, 1)));
  addUpd(u, 'depth', (v) => { H.set(gL.gain, v * 0.004); H.set(gR.gain, -v * 0.004); });
  return mkFx(input, output, u, bag);
}

function fxBossCE5(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1), wet = makeGain(ctx, (p.wet / 10) * 0.95);
  const low = makeBq(ctx, 'lowshelf', 240, 0.707, (p.low - 5) * 1.4);
  const high = makeBq(ctx, 'highshelf', 3800, 0.707, (p.high - 5) * 1.4);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const bases = [[0.012, 0.024], [0.016, 0.031]];
  const osc = addOsc(ctx, { oscs: [] }, 'sine', p.speed);
  const bag = { oscs: [osc], worklets: [] };
  const gains = [];
  for (let c = 0; c < 2; c++) {
    const a = makeDelay(ctx, bases[c][0], 0.08), b = makeDelay(ctx, bases[c][1], 0.08);
    const mixCh = makeGain(ctx, 1);
    const ga = makeGain(ctx, 1), gb = makeGain(ctx, 1);
    split.connect(a, c, 0); split.connect(b, c, 0);
    a.connect(mixCh); b.connect(mixCh);
    ga.gain.value = 0; gb.gain.value = 0;
    osc.connect(ga); ga.connect(a.delayTime);
    osc.connect(gb); gb.connect(b.delayTime);
    gains.push({ ga, gb });
    mixCh.connect(merge, 0, c);
  }
  input.connect(split);
  merge.connect(low); low.connect(high); high.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const applyDepth = (depth) => {
    const d = clampN(depth, 0, 10, 4) / 10 * 0.004;
    gains[0].ga.gain.value = d; gains[0].gb.gain.value = -d;
    gains[1].ga.gain.value = -d; gains[1].gb.gain.value = d;
  };
  applyDepth(p.depth);
  const u = {};
  addUpd(u, 'speed', (v) => H.set(osc.frequency, clampN(v, 0.05, 12, 1)));
  addUpd(u, 'depth', (v) => applyDepth(v));
  addUpd(u, 'wet', (v) => H.set(wet.gain, (v / 10) * 0.95));
  addUpd(u, 'low', (v) => H.set(low.gain, (v - 5) * 1.4));
  addUpd(u, 'high', (v) => H.set(high.gain, (v - 5) * 1.4));
  return mkFx(input, output, u, bag);
}

const DIMENSION_PRESETS = {
  '01': { rate: 0.32, depth: 0.0024, baseL: 0.010, baseR: 0.016, wet: 0.85 },
  '02': { rate: 0.48, depth: 0.0032, baseL: 0.013, baseR: 0.019, wet: 0.92 },
  '03': { rate: 0.65, depth: 0.0040, baseL: 0.009, baseR: 0.022, wet: 0.98 },
  '04': { rate: 0.86, depth: 0.0048, baseL: 0.016, baseR: 0.027, wet: 1.0 },
};

function fxDimensionD(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1), wet = makeGain(ctx, 0.85);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const dL = makeDelay(ctx, 0.01, 0.08), dR = makeDelay(ctx, 0.016, 0.08);
  const dL2 = makeDelay(ctx, 0.022, 0.09), dR2 = makeDelay(ctx, 0.029, 0.09);
  const osc = addOsc(ctx, { oscs: [] }, 'sine', 0.32);
  const bag = { oscs: [osc], worklets: [] };
  const gL = makeGain(ctx, 0.0024), gR = makeGain(ctx, -0.0024), gL2 = makeGain(ctx, -0.0024), gR2 = makeGain(ctx, 0.0024);
  osc.connect(gL); gL.connect(dL.delayTime); osc.connect(gR); gR.connect(dR.delayTime);
  osc.connect(gL2); gL2.connect(dL2.delayTime); osc.connect(gR2); gR2.connect(dR2.delayTime);
  const chL = makeGain(ctx, 1), chR = makeGain(ctx, 1);
  input.connect(split);
  split.connect(dL, 0); split.connect(dL2, 0); dL.connect(chL); dL2.connect(chL);
  split.connect(dR, 0); split.connect(dR2, 0); dR.connect(chR); dR2.connect(chR);
  chL.connect(merge, 0, 0); chR.connect(merge, 0, 1);
  merge.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const apply = (key) => {
    const cfg = DIMENSION_PRESETS[key] || DIMENSION_PRESETS['01'];
    H.set(osc.frequency, cfg.rate, 0.03);
    H.set(dL.delayTime, cfg.baseL); H.set(dR.delayTime, cfg.baseR);
    H.set(dL2.delayTime, cfg.baseL + 0.013); H.set(dR2.delayTime, cfg.baseR + 0.013);
    H.set(gL.gain, cfg.depth); H.set(gR.gain, -cfg.depth); H.set(gL2.gain, -cfg.depth); H.set(gR2.gain, cfg.depth);
    H.set(wet.gain, cfg.wet);
  };
  apply(p.preset);
  const u = {};
  addUpd(u, 'preset', (v) => apply(v));
  return mkFx(input, output, u, bag);
}

function phaseSineWave(ctx, phaseRad) {
  const real = new Float32Array(2), imag = new Float32Array(2);
  real[1] = Math.sin(phaseRad); imag[1] = Math.cos(phaseRad);
  try { return ctx.createPeriodicWave(real, imag, { disableNormalization: true }); } catch { return ctx.createPeriodicWave(real, imag); }
}

function buildPhaser(ctx, p, H, cfg) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, cfg.dryLvl), wet = makeGain(ctx, cfg.wetLvl);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const bag = { oscs: [], worklets: [] };
  const rate = cfg.rateKey ? p[cfg.rateKey] : cfg.rate;
  const oscL = addOsc(ctx, bag, 'sine', rate);
  const oscR = ctx.createOscillator(); oscR.frequency.value = clampN(rate, 0.01, 30, 1); oscR.setPeriodicWave(phaseSineWave(ctx, Math.PI / 2)); oscR.start(0); bag.oscs.push(oscR);
  const swL = makeGain(ctx, cfg.sweep), swR = makeGain(ctx, cfg.sweep);
  oscL.connect(swL); oscR.connect(swR);
  const stages = [[], []];
  const fbGains = [];
  input.connect(split);
  for (let c = 0; c < 2; c++) {
    const sw = c === 0 ? swL : swR;
    let prev = null;
    for (let k = 0; k < cfg.mults.length; k++) {
      const f = makeBq(ctx, 'allpass', cfg.base * cfg.mults[k], cfg.q, 0);
      sw.connect(f.frequency);
      if (prev) prev.connect(f); else split.connect(f, c, 0);
      prev = f; stages[c].push(f);
    }
    prev.connect(merge, 0, c);
    if (cfg.fb > 0.001) {
      const dl = makeDelay(ctx, 0.0003, 0.01);
      const fbg = makeGain(ctx, cfg.fb);
      prev.connect(dl); dl.connect(fbg); fbg.connect(stages[c][0]);
      fbGains.push(fbg);
    }
  }
  merge.connect(wet); wet.connect(output);
  input.connect(dry); dry.connect(output);
  const setRate = (r) => { const f = clampN(r, 0.01, 30, 1); H.set(oscL.frequency, f); H.set(oscR.frequency, f); };
  const setQ = (q, fb) => {
    for (const ch of stages) for (const f of ch) H.set(f.Q, q);
    if (fb !== undefined) for (const fbg of fbGains) H.set(fbg.gain, fb);
  };
  return { input, output, bag, stages, oscL, oscR, setRate, setQ };
}

function fxEhSmallStone(ctx, p, H) {
  const isHigh = p.resonance === 'high';
  const g = buildPhaser(ctx, p, H, {
    rateKey: 'speed', base: 480, mults: [0.55, 1, 1.8, 2.9], sweep: 430, q: isHigh ? 2.4 : 0.8, fb: isHigh ? 0.38 : 0.12, dryLvl: 0.7, wetLvl: 0.75,
  });
  const u = {};
  addUpd(u, 'speed', (v) => g.setRate(v));
  addUpd(u, 'resonance', (v) => g.setQ(v === 'high' ? 2.4 : 0.8, v === 'high' ? 0.38 : 0.12));
  return mkFx(g.input, g.output, u, g.bag);
}

function fxPhaser(ctx, p, H) {
  const g = buildPhaser(ctx, p, H, {
    rateKey: 'rate', base: 560, mults: [0.5, 0.9, 1.4, 2.0, 2.8, 3.8], sweep: 520, q: 1.2, fb: 0.24, dryLvl: 0.7, wetLvl: 0.75,
  });
  const u = {};
  addUpd(u, 'rate', (v) => g.setRate(v));
  return mkFx(g.input, g.output, u, g.bag);
}

function fxMxrPhase90(ctx, p, H) {
  const g = buildPhaser(ctx, p, H, {
    rateKey: 'speed', base: 460, mults: [0.6, 1, 1.7, 2.6], sweep: 470, q: 0.9, fb: 0.1, dryLvl: 0.7, wetLvl: 0.75,
  });
  const u = {};
  addUpd(u, 'speed', (v) => g.setRate(v));
  return mkFx(g.input, g.output, u, g.bag);
}

function fxTremolo(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const gl = makeGain(ctx, 1 - p.depth / 2), gr = makeGain(ctx, 1 - p.depth / 2);
  const bag = { oscs: [], worklets: [] };
  const oscL = addOsc(ctx, bag, 'sine', p.rate);
  const oscR = addOsc(ctx, bag, 'sine', p.rate);
  oscR.setPeriodicWave(phaseSineWave(ctx, (p.spread * Math.PI) / 180));
  const lgL = makeGain(ctx, p.depth / 2), lgR = makeGain(ctx, p.depth / 2);
  oscL.connect(lgL); lgL.connect(gl.gain); oscR.connect(lgR); lgR.connect(gr.gain);
  input.connect(split); split.connect(gl, 0); split.connect(gr, 1);
  gl.connect(merge, 0, 0); gr.connect(merge, 0, 1); merge.connect(output);
  const u = {};
  const setRate = (v) => { H.set(oscL.frequency, clampN(v, 0.05, 20, 4)); H.set(oscR.frequency, clampN(v, 0.05, 20, 4)); };
  addUpd(u, 'rate', setRate);
  addUpd(u, 'spread', (v) => { try { oscR.setPeriodicWave(phaseSineWave(ctx, (clampN(v, 0, 360, 0) * Math.PI) / 180)); } catch { /* noop */ } });
  addUpd(u, 'depth', (v) => {
    const d = clampN(v, 0, 1, 0.5);
    H.set(gl.gain, 1 - d / 2); H.set(gr.gain, 1 - d / 2);
    H.set(lgL.gain, d / 2); H.set(lgR.gain, d / 2);
  });
  return mkFx(input, output, u, bag);
}

function fxBossVB2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const dL = makeDelay(ctx, 0.006, 0.06), dR = makeDelay(ctx, 0.006, 0.06);
  const bag = { oscs: [], worklets: [] };
  const oscL = addOsc(ctx, bag, 'sine', p.speed);
  const oscR = addOsc(ctx, bag, 'sine', p.speed);
  oscR.setPeriodicWave(phaseSineWave(ctx, Math.PI / 2));
  const a = (p.amount / 100) * 0.004;
  const gL = makeGain(ctx, a), gR = makeGain(ctx, a);
  oscL.connect(gL); gL.connect(dL.delayTime); oscR.connect(gR); gR.connect(dR.delayTime);
  input.connect(split); split.connect(dL, 0); split.connect(dR, 1);
  dL.connect(merge, 0, 0); dR.connect(merge, 0, 1); merge.connect(output);
  const u = {};
  addUpd(u, 'speed', (v) => { const f = clampN(v, 0.05, 25, 3); H.set(oscL.frequency, f); H.set(oscR.frequency, f); });
  addUpd(u, 'amount', (v) => { const g = clampN(v, 0, 100, 0) / 100 * 0.004; H.set(gL.gain, g); H.set(gR.gain, g); });
  return mkFx(input, output, u, bag);
}

function fxVocalDoubler(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 0.85);
  const dA = makeDelay(ctx, 0.022, 0.06), dB = makeDelay(ctx, 0.031, 0.07);
  const bag = { oscs: [], worklets: [] };
  const oscA = addOsc(ctx, bag, 'sine', 0.63), oscB = addOsc(ctx, bag, 'sine', 0.91);
  const lfoA = makeGain(ctx, p.depth * 0.005), lfoB = makeGain(ctx, p.depth * 0.005);
  oscA.connect(lfoA); lfoA.connect(dA.delayTime); oscB.connect(lfoB); lfoB.connect(dB.delayTime);
  const panA = ctx.createStereoPanner(), panB = ctx.createStereoPanner();
  panA.pan.value = -clampN(p.spread, 0, 1, 1); panB.pan.value = clampN(p.spread, 0, 1, 1);
  const wA = makeGain(ctx, 0.5), wB = makeGain(ctx, 0.5);
  input.connect(dry); dry.connect(output);
  input.connect(dA); dA.connect(wA); wA.connect(panA); panA.connect(output);
  input.connect(dB); dB.connect(wB); wB.connect(panB); panB.connect(output);
  const u = {};
  addUpd(u, 'depth', (v) => { H.set(lfoA.gain, v * 0.005); H.set(lfoB.gain, v * 0.005); });
  addUpd(u, 'spread', (v) => { H.set(panA.pan, -v); H.set(panB.pan, v); });
  return mkFx(input, output, u, bag);
}

function fxAutoPan(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const bag = { oscs: [], worklets: [] };
  const st = { ...p };
  const rateFor = () => {
    const r = st.rateUnitSelection === 'rateHz' ? st.rateHz : 1 / H.beat(st.rateBeats, 1);
    return clampN(r, 0.03, 30, 1);
  };
  const osc = addOsc(ctx, bag, 'sine', rateFor());
  const depth = makeGain(ctx, p.spread);
  const panner = ctx.createStereoPanner();
  osc.connect(depth); depth.connect(panner.pan);
  input.connect(panner); panner.connect(output);
  const u = {};
  const reRate = (key) => addUpd(u, key, (v) => { st[key] = v; H.set(osc.frequency, rateFor()); });
  reRate('rateUnitSelection'); reRate('rateHz'); reRate('rateBeats');
  addUpd(u, 'spread', (v) => H.set(depth.gain, clampN(v, 0, 1, 0.7)));
  return mkFx(input, output, u, bag);
}

const AF_MODES = { lpf: 0, bpf: 1, hpf: 2, brf: 3 };

function fxAutoFilter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const makeParams = () => ({
    mode: AF_MODES[st.filterType] ?? 0,
    baseFreq: clampN(st.frequency, 20, 10000, 2000),
    q: clampN(st.resonance, 0.1, 20, 1),
    sens: clampN(st.sensitivity, 0, 5, 1),
    lfoDepth: clampN(st.lfoDepth, 0, 1, 0.5),
    lfoRateHz: clampN(st.lfoRateUnitSelection === 'lfoRate' ? st.lfoRate : 1 / H.beat(st.syncLfoRate, 0.5), 0.03, 24, 2),
    drive: clampN(st.drive, 0.1, 10, 0.8),
    release: 0.12,
  });
  const w = H.worklet('autofilter', makeParams());
  input.connect(w.node); w.node.connect(output);
  const apply = (next) => { const prev = { ...st }; Object.assign(st, next); const np = makeParams(); const patch = {}; for (const k of Object.keys(np)) if (k === 'mode' || k === 'baseFreq' || k === 'q' || k === 'sens' || k === 'lfoDepth' || k === 'lfoRateHz' || k === 'drive') patch[k] = np[k]; w.set(patch); void prev; };
  const u = {};
  addUpd(u, '*', (next) => apply(next));
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

const AW_MODES = { lpf: 0, bpf: 1, hpf: 2 };

function fxAutoWah(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const makeParams = () => ({
    mode: AW_MODES[st.mode] ?? 0,
    polarity: st.polarity === 'positive' ? 1 : 0,
    depth: clampN(st.depth, 0, 100, 35) / 100,
    baseFreq: clampN(80 * Math.pow(3500 / 80, clampN(st.filter, 0, 100, 50) / 100), 50, 6000, 500),
    release: clampN(st.release, 0.06, 1.5, 0.4),
    sens: clampN(st.sensitivity, 0, 100, 35) / 100,
    lfoRateHz: clampN(st.speed, 0.2, 25, 8),
    outLevel: dbToLin(clampN(st.outLevel, -40, 12, 0)),
    drive: 1 + (clampN(st.sensitivity, 0, 100, 35) / 100) * 3,
  });
  const w = H.worklet('autowah', makeParams());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); const np = makeParams(); w.set(np); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

/* ------------------------------------------------------------------ */
/* Dynamics family                                                     */
/* ------------------------------------------------------------------ */

function fxMultibandComp2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, dbToLin(p.main_inputGain));
  const post = makeGain(ctx, dbToLin(p.main_outputGain));
  const st = { ...p };
  input.connect(pre); post.connect(output);
  const x0 = makeBq(ctx, 'lowpass', p.crossover0, 0.707, 0), x0h = makeBq(ctx, 'highpass', p.crossover0, 0.707, 0);
  const x1 = makeBq(ctx, 'lowpass', p.crossover1, 0.707, 0), x1h = makeBq(ctx, 'highpass', p.crossover1, 0.707, 0);
  const x2 = makeBq(ctx, 'lowpass', p.crossover2, 0.707, 0), x2h = makeBq(ctx, 'highpass', p.crossover2, 0.707, 0);
  pre.connect(x0); pre.connect(x0h); x0h.connect(x1); x0h.connect(x1h); x1h.connect(x2); x1h.connect(x2h);
  const feeds = [x0, x1, x2, x2h];
  const bands = feeds.map((feed, i) => {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = clampN(p[`band${i}_threshold`], -90, 0, 0);
    comp.ratio.value = clampN(p[`band${i}_ratio`], 1, 20, 2);
    comp.attack.value = clampN(p[`band${i}_attack`] / 1000, 0.0005, 1, 0.05);
    comp.release.value = clampN(p[`band${i}_release`] / 1000, 0.01, 1, 0.05);
    comp.knee.value = 6;
    const makeup = makeGain(ctx, dbToLin(p[`band${i}_makeupGain`]));
    const solo = makeGain(ctx, 1);
    feed.connect(comp); comp.connect(makeup); makeup.connect(solo); solo.connect(post);
    return { comp, makeup, solo };
  });
  const applySolos = () => {
    const any = [0, 1, 2, 3].some((i) => Boolean(st[`band${i}_solo`]));
    bands.forEach((b, i) => H.set(b.solo.gain, !any || Boolean(st[`band${i}_solo`]) ? 1 : 0, 0.008));
  };
  applySolos();
  const u = {};
  addUpd(u, 'main_inputGain', (v) => H.set(pre.gain, dbToLin(v)));
  addUpd(u, 'main_outputGain', (v) => H.set(post.gain, dbToLin(v)));
  const xSet = (slug, ...fs) => addUpd(u, slug, (v) => { for (const f of fs) H.set(f.frequency, clampN(v, 20, 20000, 1000)); });
  xSet('crossover0', x0, x0h); xSet('crossover1', x1, x1h); xSet('crossover2', x2, x2h);
  for (let i = 0; i < 4; i++) {
    const b = bands[i];
    addUpd(u, `band${i}_threshold`, (v) => H.set(b.comp.threshold, clampN(v, -90, 0, 0)));
    addUpd(u, `band${i}_ratio`, (v) => H.set(b.comp.ratio, clampN(v, 1, 20, 2)));
    addUpd(u, `band${i}_attack`, (v) => H.set(b.comp.attack, clampN(v / 1000, 0.0005, 1, 0.05)));
    addUpd(u, `band${i}_release`, (v) => H.set(b.comp.release, clampN(v / 1000, 0.01, 1, 0.05)));
    addUpd(u, `band${i}_makeupGain`, (v) => H.set(b.makeup.gain, dbToLin(v)));
    addUpd(u, `band${i}_solo`, (v) => { st[`band${i}_solo`] = Boolean(v); applySolos(); });
  }
  return mkFx(input, output, u);
}

function fxMultibandCompr(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, dbToLin(p.masterGain));
  const post = makeGain(ctx, dbToLin(p.masterLevel));
  input.connect(pre); post.connect(output);
  const x0 = makeBq(ctx, 'lowpass', p.xOver0, 0.707, 0), x0h = makeBq(ctx, 'highpass', p.xOver0, 0.707, 0);
  const x1 = makeBq(ctx, 'lowpass', p.xOver1, 0.707, 0), x1h = makeBq(ctx, 'highpass', p.xOver1, 0.707, 0);
  const x2 = makeBq(ctx, 'lowpass', p.xOver2, 0.707, 0), x2h = makeBq(ctx, 'highpass', p.xOver2, 0.707, 0);
  pre.connect(x0); pre.connect(x0h); x0h.connect(x1); x0h.connect(x1h); x1h.connect(x2); x1h.connect(x2h);
  const feeds = [x0, x1, x2, x2h];
  const bands = feeds.map((feed, idx) => {
    const i = idx + 1;
    const drive = makeGain(ctx, dbToLin(p[`band${i}Drive`]));
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -24;
    comp.knee.value = 6;
    comp.ratio.value = clampN(p[`band${i}Ratio`], 1, 20, 3);
    comp.attack.value = clampN(p[`band${i}Attack`], 0.0005, 1, 0.02);
    comp.release.value = clampN(p[`band${i}Release`], 0.01, 1, 1.4);
    const level = makeGain(ctx, dbToLin(p[`band${i}Level`]));
    feed.connect(drive); drive.connect(comp); comp.connect(level); level.connect(post);
    return { drive, comp, level };
  });
  const u = {};
  addUpd(u, 'masterGain', (v) => H.set(pre.gain, dbToLin(v)));
  addUpd(u, 'masterLevel', (v) => H.set(post.gain, dbToLin(v)));
  const xSet = (slug, ...fs) => addUpd(u, slug, (v) => { for (const f of fs) H.set(f.frequency, clampN(v, 20, 20000, 1000)); });
  xSet('xOver0', x0, x0h); xSet('xOver1', x1, x1h); xSet('xOver2', x2, x2h);
  for (let idx = 0; idx < 4; idx++) {
    const b = bands[idx]; const i = idx + 1;
    addUpd(u, `band${i}Drive`, (v) => H.set(b.drive.gain, dbToLin(v)));
    addUpd(u, `band${i}Attack`, (v) => H.set(b.comp.attack, clampN(v, 0.0005, 1, 0.02)));
    addUpd(u, `band${i}Release`, (v) => H.set(b.comp.release, clampN(v, 0.01, 1, 1.4)));
    addUpd(u, `band${i}Ratio`, (v) => H.set(b.comp.ratio, clampN(v, 1, 20, 3)));
    addUpd(u, `band${i}Level`, (v) => H.set(b.level.gain, dbToLin(v)));
  }
  return mkFx(input, output, u);
}

function makeSimpleComp(ctx, extra = {}) {
  const c = ctx.createDynamicsCompressor();
  c.knee.value = extra.knee ?? 6;
  return c;
}

function fxCompressor(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const comp = ctx.createDynamicsCompressor();
  const makeup = makeGain(ctx, 1);
  input.connect(comp); comp.connect(makeup); makeup.connect(output);
  const st = { ...p };
  const apply = () => {
    st.threshold = clampN(st.threshold, -100, 0, -18);
    st.ratio = clampN(st.ratio, 1, 20, 4);
    st.attack = clampN(st.attack, 0.0005, 1, 0.01);
    st.release = clampN(st.release, 0.005, 1, 0.2);
    st.knee = clampN(st.knee, 0, 40, 6);
    H.set(comp.threshold, st.threshold); H.set(comp.ratio, st.ratio);
    H.set(comp.attack, st.attack); H.set(comp.release, st.release); H.set(comp.knee, st.knee);
    const mkDb = Math.max(0, -st.threshold) * (1 - 1 / st.ratio) * 0.3;
    H.set(makeup.gain, dbToLin(mkDb));
  };
  apply();
  const u = {};
  for (const key of ['attack', 'release', 'threshold', 'ratio', 'knee']) {
    addUpd(u, key, (v) => { st[key] = v; apply(); });
  }
  return mkFx(input, output, u);
}

function fxBackCompr(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const comp = ctx.createDynamicsCompressor();
  const makeup = makeGain(ctx, 1);
  input.connect(comp); comp.connect(makeup); makeup.connect(output);
  const st = { ...p };
  const apply = () => {
    st.threshold = clampN(st.threshold, -10, 40, 15);
    st.ratio = clampN(st.ratio, 1, 20, 6);
    st.attack = clampN(st.attack, 0.0005, 0.5, 0.05);
    st.release = clampN(st.release, 0.01, 4, 0.4);
    H.set(comp.threshold, clampN(st.threshold - 25, -60, 0, -10));
    H.set(comp.ratio, st.ratio);
    H.set(comp.attack, st.attack);
    H.set(comp.release, st.release);
    H.set(comp.knee, 8);
    H.set(makeup.gain, dbToLin(st.makeupGain));
  };
  apply();
  const u = {};
  for (const key of ['attack', 'release', 'threshold', 'ratio', 'makeupGain']) {
    addUpd(u, key, (v) => { st[key] = v; apply(); });
  }
  return mkFx(input, output, u);
}

function fxLa2aCompr(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const comp = ctx.createDynamicsCompressor();
  const makeup = makeGain(ctx, 1);
  input.connect(comp); comp.connect(makeup); makeup.connect(output);
  const st = { ...p };
  const apply = () => {
    const limit = st.mode === 'limit';
    H.set(comp.threshold, clampN(-st.threshold, -70, 0, -25));
    H.set(comp.ratio, limit ? 20 : 3.5);
    H.set(comp.knee, limit ? 0 : 6);
    H.set(comp.attack, limit ? 0.002 : 0.01);
    H.set(comp.release, limit ? 0.06 : 0.2);
    H.set(makeup.gain, dbToLin(st.makeupGain));
  };
  apply();
  const u = {};
  for (const key of ['makeupGain', 'threshold', 'mode']) {
    addUpd(u, key, (v) => { st[key] = v; apply(); });
  }
  return mkFx(input, output, u);
}

const RATIO_1176 = { '4': 4, '8': 8, '12': 12, '20': 20, all: 20 };

function fxCompr1176(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const inGain = makeGain(ctx, dbToLin(p.gain));
  const comp = ctx.createDynamicsCompressor();
  const makeup = makeGain(ctx, dbToLin(p.makeup));
  const st = { ...p };
  input.connect(inGain); inGain.connect(comp); comp.connect(makeup); makeup.connect(output);
  const apply = () => {
    const a = clampN(st.attack, 0, 10, 1.2);
    const r = clampN(st.release, 0, 10, 5);
    H.set(comp.threshold, -24);
    H.set(comp.ratio, RATIO_1176[st.ratio] || 12);
    H.set(comp.knee, 3);
    H.set(comp.attack, Math.max(0.0005, 0.0003 + (a / 10) * 0.06));
    H.set(comp.release, 0.05 + (r / 10) * 0.95);
    H.set(inGain.gain, dbToLin(st.gain));
    H.set(makeup.gain, dbToLin(st.makeup));
  };
  apply();
  const u = {};
  for (const key of ['gain', 'makeup', 'attack', 'release', 'ratio']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

function fxRossCompr(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const comp = ctx.createDynamicsCompressor();
  const outGain = makeGain(ctx, 1);
  input.connect(comp); comp.connect(outGain); outGain.connect(output);
  const st = { ...p };
  const apply = () => {
    const s = clampN(st.sustain, 0, 24, 24);
    H.set(comp.threshold, clampN(-18 - s * 0.5, -70, 0, -30));
    H.set(comp.ratio, 1 + (s / 24) * 11);
    H.set(comp.knee, 8);
    H.set(comp.attack, 0.006);
    H.set(comp.release, 0.12);
    H.set(outGain.gain, dbToLin(clampN(st.level, -24, 0, -12) * 0.9 + 12));
  };
  apply();
  const u = {};
  for (const key of ['sustain', 'level']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

const CURVE_LEN = 2049;
const curveCache = new Map();

/** WaveShaper transfer curves (input -1..1 → output -1..1). Cached per shape/args. */
function makeCurve(shape = 'identity', k = 1, bias = 0) {
  const key = `${shape}|${k}|${bias}`;
  const hit = curveCache.get(key);
  if (hit) return hit;
  const arr = new Float32Array(CURVE_LEN);
  const raw = new Float64Array(CURVE_LEN);
  let max = 0;
  for (let i = 0; i < CURVE_LEN; i++) {
    const x = (i / (CURVE_LEN - 1)) * 2 - 1;
    let y;
    if (shape === 'identity') y = x;
    else if (shape === 'soft') { const kk = Math.max(0.001, k); y = Math.tanh(kk * x) / Math.tanh(kk); }
    else if (shape === 'hard') y = Math.max(-1, Math.min(1, Math.max(0.001, k) * x));
    else if (shape === 'asym') {
      const kk = Math.max(0.001, k); const b = bias || 0.15;
      y = Math.tanh(kk * (x + b)) - Math.tanh(kk * b);
    } else if (shape === 'fuzz') {
      const kk = Math.max(0.001, k); const b = bias || 0.22;
      const t = Math.tanh(kk * (x + b)) - Math.tanh(kk * b);
      y = Math.sign(t) * Math.pow(Math.min(1, Math.abs(t)), 0.72);
    } else if (shape === 'tape') {
      const kk = 1.1 + k * 2.2; const b = (bias - 0.5) * 0.7;
      y = Math.tanh(kk * (x + b)) - Math.tanh(kk * b);
    } else if (shape === 'ceiling') {
      const ax = Math.abs(x);
      y = ax < 0.86 ? x : Math.sign(x) * (0.86 + 0.14 * Math.tanh((ax - 0.86) * 12));
    } else if (shape === 'exc') {
      const s = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      // harmonics generator: only content above the threshold bias is excited
      y = s * Math.max(0, Math.tanh(k * ax) - Math.tanh(k * Math.min(0.98, bias || 0)));
    } else y = x;
    raw[i] = y;
    if (Math.abs(y) > max) max = Math.abs(y);
  }
  const norm = shape === 'identity' || shape === 'ceiling' ? 1 : (max > 0.0001 ? 1 / max : 1);
  for (let i = 0; i < CURVE_LEN; i++) arr[i] = Math.max(-1, Math.min(1, raw[i] * norm));
  if (curveCache.size > 160) curveCache.clear();
  curveCache.set(key, arr);
  return arr;
}

function fxCleanLimiter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const inGain = makeGain(ctx, dbToLin(p.input));
  const preHigh = makeBq(ctx, 'highshelf', 4500, 0.707, 0), preLow = makeBq(ctx, 'lowshelf', 180, 0.707, 0);
  const comp = ctx.createDynamicsCompressor();
  const postLow = makeBq(ctx, 'lowshelf', 180, 0.707, 0), postHigh = makeBq(ctx, 'highshelf', 4500, 0.707, 0);
  const postGain = makeGain(ctx, 1);
  const shaper = ctx.createWaveShaper();
  const curveTrue = makeCurve('ceiling'), curveId = makeCurve('identity');
  const st = { ...p };
  input.connect(inGain); inGain.connect(preHigh); preHigh.connect(preLow); preLow.connect(comp);
  comp.connect(postLow); postLow.connect(postHigh); postHigh.connect(postGain); postGain.connect(shaper); shaper.connect(output);
  const apply = () => {
    const inp = clampN(st.input, -24, 24, 0);
    H.set(inGain.gain, dbToLin(inp));
    H.set(comp.threshold, clampN(st.threshold, -90, 0, 0));
    H.set(comp.ratio, 20); H.set(comp.knee, 0);
    H.set(comp.attack, st.attack === 'fast' ? 0.0005 : 0.02);
    H.set(comp.release, st.release === 'fast' ? 0.05 : 0.35);
    const hi = st.type === 'hifreqEmph' ? 6 : 0;
    const lo = st.type === 'lowfreqEmph' ? 6 : 0;
    H.set(preHigh.gain, hi); H.set(preLow.gain, lo);
    H.set(postHigh.gain, -hi); H.set(postLow.gain, -lo);
    H.set(postGain.gain, dbToLin(-inp * 0.5));
    const want = st.truePeak ? curveTrue : curveId;
    if (shaper.curve !== want) shaper.curve = want;
  };
  apply();
  const u = {};
  for (const key of ['input', 'threshold', 'attack', 'release', 'type', 'truePeak']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

function fxMasteringLimiter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const enhLow = makeBq(ctx, 'lowshelf', 90, 0.707, 0), enhHigh = makeBq(ctx, 'highshelf', 6500, 0.707, 0);
  const inGain = makeGain(ctx, dbToLin(p.gain));
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -3; comp.ratio.value = 20; comp.knee.value = 5; comp.attack.value = 0.001; comp.release.value = 0.5;
  const outGain = makeGain(ctx, dbToLin(p.masterLevel));
  const st = { ...p };
  input.connect(enhLow); enhLow.connect(enhHigh); enhHigh.connect(inGain); inGain.connect(comp); comp.connect(outGain); outGain.connect(output);
  const apply = () => {
    const enh = clampN(st.enhance, -8, 8, 0);
    H.set(enhLow.gain, enh * 0.5); H.set(enhHigh.gain, enh);
    H.set(inGain.gain, dbToLin(st.gain));
    H.set(comp.attack, clampN(st.attack, 0.0005, 1, 0.001));
    H.set(comp.release, clampN(st.release, 0.02, 1, 0.5));
    H.set(comp.knee, clampN(-st.softKnee, 0, 15, 5));
    H.set(outGain.gain, dbToLin(st.masterLevel));
    H.set(enhLow.gain, enh * 0.5);
    H.set(enhHigh.gain, enh);
  };
  apply();
  const u = {};
  for (const key of ['gain', 'attack', 'release', 'softKnee', 'enhance', 'masterLevel']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

function fxDeEsser(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const low = makeBq(ctx, 'lowpass', p.frequency, 0.707, 0);
  const high = makeBq(ctx, 'highpass', p.frequency, 0.707, 0);
  const comp = ctx.createDynamicsCompressor();
  comp.ratio.value = 12; comp.knee.value = 3; comp.attack.value = 0.001; comp.release.value = 0.06;
  comp.threshold.value = clampN(p.threshold, -80, 0, -19);
  input.connect(low); low.connect(output);
  input.connect(high); high.connect(comp); comp.connect(output);
  const u = {};
  addUpd(u, 'frequency', (v) => { H.set(low.frequency, clampN(v, 500, 16000, 9000)); H.set(high.frequency, clampN(v, 500, 16000, 9000)); });
  addUpd(u, 'threshold', (v) => H.set(comp.threshold, clampN(v, -80, 0, -19)));
  return mkFx(input, output, u);
}

function fxExpGate(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const w = H.worklet('expgate', { threshold: dbToLin(p.threshold), attack: clampN(p.attack, 0.0005, 1, 0.005), release: clampN(p.release, 0.01, 2, 0.2) });
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, 'threshold', (v) => w.set({ threshold: dbToLin(v) }));
  addUpd(u, 'attack', (v) => w.set({ attack: v }));
  addUpd(u, 'release', (v) => w.set({ release: v }));
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxShaper(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const apply = (v) => ({
    attack: clampN(v.transientGain / 50, -1, 1, 0),
    sustain: clampN(v.sustainGain / 50, -1, 1, 0),
    makeup: dbToLin(clampN(v.makeupGain, -24, 24, 0)),
  });
  const w = H.worklet('transient', apply(p));
  input.connect(w.node); w.node.connect(output);
  const st = { ...p };
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(apply(st)); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxPumperV3(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const w = H.worklet('rhythm', { kind: 'pumper', amount: clampN(p.amount, 0, 1, 0.5), periodSec: H.beat(p.period, 1), phaseDeg: clampN(p.phase, -180, 180, 0) });
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, 'amount', (v) => { st.amount = v; w.set({ amount: clampN(v, 0, 1, 0.5) }); });
  addUpd(u, 'phase', (v) => { st.phase = v; w.set({ phaseDeg: clampN(v, -180, 180, 0) }); });
  addUpd(u, 'period', (v) => { st.period = v; w.set({ periodSec: H.beat(v, 1) }); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxGater2(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const w = H.worklet('rhythm', { kind: 'gater', amount: clampN(p.depth, 0, 1, 1), periodSec: H.beat(p.period, 0.5), phaseDeg: 0 });
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, 'depth', (v) => w.set({ amount: clampN(v, 0, 1, 1) }));
  addUpd(u, 'period', (v) => w.set({ periodSec: H.beat(v, 0.5) }));
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxCompander(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const hp = makeBq(ctx, 'highpass', 20, 0.707, 0), lp = makeBq(ctx, 'lowpass', 20000, 0.707, 0), shelf = makeBq(ctx, 'highshelf', 4200, 0.707, 0);
  const comp = ctx.createDynamicsCompressor();
  comp.knee.value = 6; comp.attack.value = 0.008; comp.release.value = 0.16;
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x'; shaper.curve = makeCurve('identity');
  const curveBroken = makeCurve('soft', 4.5);
  const gate = H.worklet('expgate', { threshold: dbToLin(p.expThreshold), attack: 0.002, release: 0.06 });
  const makeup = makeGain(ctx, dbToLin(p.makeupGain));
  const st = { ...p };
  input.connect(hp); hp.connect(lp); lp.connect(shelf); shelf.connect(comp); comp.connect(shaper); shaper.connect(gate.node); gate.node.connect(makeup); makeup.connect(output);
  const apply = () => {
    const mode = st.mode;
    H.set(comp.threshold, clampN(st.comprThreshold, -70, 0, -18));
    H.set(comp.ratio, mode === 'brokenSpeaker' ? 12 : mode === 'subtleClean' ? 2.2 : mode === 'compressedGater' ? 9 : 5);
    H.set(hp.frequency, mode === 'brokenSpeaker' ? 320 : 20);
    H.set(lp.frequency, mode === 'brokenSpeaker' ? 3200 : 20000);
    H.set(shelf.gain, mode === 'subtleClean' ? 3 : 0);
    const wantCurve = mode === 'brokenSpeaker' ? curveBroken : makeCurve('identity');
    if (shaper.curve !== wantCurve) shaper.curve = wantCurve;
    H.set(makeup.gain, dbToLin(st.makeupGain));
    gate.set({ threshold: dbToLin(st.expThreshold), attack: 0.002, release: mode === 'compressedGater' ? 0.03 : 0.07 });
  };
  apply();
  const u = {};
  for (const key of ['comprThreshold', 'expThreshold', 'makeupGain', 'mode']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u, { oscs: [], worklets: [gate] });
}

/* ------------------------------------------------------------------ */
/* Pitch / bit-crush worklet family                                    */
/* ------------------------------------------------------------------ */

const PITCH_WINDOW = { general: 0.06, vocal: 0.055, percussion: 0.032 };

function fxPitchShifter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const make = () => {
    const mix = clampN(st.mix, 0, 1, 1);
    return {
      voices: [{ semi: clampN(st.shift, -24, 24, 0), gain: mix }],
      dry: 1 - mix,
      window: PITCH_WINDOW[st.inputType] || 0.06,
      tone: 0,
    };
  };
  const w = H.worklet('pitch', make());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(make()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

const MULTI_SEMIS = [['octaveUp', 12], ['fifthUp', 7], ['fourthUp', 5], ['fourthDown', -5], ['fifthDown', -7], ['octaveDown', -12]];

function fxMultiShifter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const make = () => {
    const voices = [];
    for (const [key, semi] of MULTI_SEMIS) {
      const g = clampN(st[key], 0, 1, 0);
      if (g > 0.0005) voices.push({ semi, gain: g });
    }
    return {
      voices,
      dry: clampN(st.dry, 0, 1, 0.7),
      window: PITCH_WINDOW[st.inputType] || 0.06,
      tone: 0,
    };
  };
  const w = H.worklet('pitch', make());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(make()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxOctaver(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const make = () => {
    const oct1 = clampN(st.oct1, 0, 10, 0) / 10;
    const oct2 = clampN(st.oct2, 0, 10, 0) / 10;
    const dry = clampN(st.dry, 0, 10, 0) / 10;
    const tone = clampN(250 * Math.pow(2, clampN(st.tone, 0, 10, 5) * 0.6), 150, 9000, 1600);
    const voices = [];
    if (oct1 > 0.0005) voices.push({ semi: -12, gain: oct1 });
    if (oct2 > 0.0005) voices.push({ semi: -24, gain: oct2 });
    return { voices, dry, window: 0.075, tone };
  };
  const w = H.worklet('pitch', make());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(make()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxLofi(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const make = () => ({
    bits: clampN(st.bitDepth, 1, 16, 16),
    ds: clampN(st.downsample, 1, 200, 1),
    dryWet: clampN(st.dryWetMix, 0, 1, 0.5),
    inGain: 1, outGain: 1, clipMix: 0, drive: 2.2, emul: false, dither: 0,
  });
  const w = H.worklet('bitcrusher', make());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(make()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxBitBandit(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const make = () => {
    const fid = clampN(st.fidelity, -20, 20, 0);
    return {
      bits: clampN(st.crush, 2, 16, 12),
      ds: Math.pow(2, (20 - fid) / 14),
      dryWet: clampN(st.effectMix, 0, 1, 0.5),
      inGain: dbToLin(clampN(st.inputGain, -20, 20, 0)),
      outGain: dbToLin(clampN(st.outputGain, -20, 20, 0)),
      clipMix: clampN(st.clipperMix, 0, 1, 0),
      drive: 2.4 + (1 - fid / 20) * 1.6,
      emul: st.emulation !== false,
      dither: 0.35,
    };
  };
  const w = H.worklet('bitcrusher', make());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(make()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxOneKnobPunchy(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const mk = (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    return { attack: i, sustain: -i * 0.22, makeup: 1 + i * 0.25 };
  };
  const w = H.worklet('transient', mk(p.intensity));
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, 'intensity', (v) => w.set(mk(v)));
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

function fxOneKnobLeveller(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const comp = ctx.createDynamicsCompressor();
  const makeup = makeGain(ctx, 1);
  input.connect(comp); comp.connect(makeup); makeup.connect(output);
  const apply = (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    const thr = i < 0.001 ? 0 : -2 - i * 42;
    const ratio = i < 0.001 ? 1 : 2 + i * 18;
    H.set(comp.threshold, thr, 0.03);
    H.set(comp.ratio, ratio, 0.03);
    H.set(comp.knee, 4 + i * 4, 0.03);
    H.set(comp.attack, i > 0.001 ? 0.004 : 0.01, 0.03);
    H.set(comp.release, 0.14, 0.03);
    H.set(makeup.gain, i < 0.001 ? 1 : dbToLin(-thr * (1 - 1 / ratio) * 0.42), 0.03);
  };
  apply(p.intensity);
  const u = {};
  addUpd(u, 'intensity', apply);
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* Amplifiers + cabinets                                               */
/* ------------------------------------------------------------------ */

function cabIR(H, key, secs, brightness, preDelay = 0.0006) {
  return H.ir(`cab|${key}`, secs, { kind: 'cab', brightness, early: 0, preDelay, decay: 2.4 });
}

/** Speaker colour chain: low-end roll-off, top-end roll-off at cab brightness, cone body + bite. */
function makeCabColor(ctx, brightness) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const hp = makeBq(ctx, 'highpass', 82, 0.707, 0);
  const lp = makeBq(ctx, 'lowpass', clampN(brightness, 700, 12000, 3800), 0.85, 0);
  const body = makeBq(ctx, 'peaking', 155, 1.0, 3.2);
  const bite = makeBq(ctx, 'peaking', 2500, 1.15, 2.4);
  input.connect(hp); hp.connect(lp); lp.connect(body); body.connect(bite); bite.connect(output);
  return { input, output, lp };
}
const cabBright = (v, fallback = 3800) => clampN(v, 700, 12000, fallback);

const GUITAR_AMP_CABS = {
  orangeClassicShort: [3300, 0.19], mesaCabShort: [3100, 0.2], bassman30Short: [3900, 0.17], tweedCabShort: [3600, 0.15],
};

function fxGuitarAmp(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, 1), trim = makeGain(ctx, 0.34);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const low = makeBq(ctx, 'lowshelf', 115, 0.707, (p.bass - 5) * 3);
  const mid = makeBq(ctx, 'peaking', 720, 0.85, (p.mid - 5) * 2.8);
  const high = makeBq(ctx, 'highshelf', 3100, 0.707, (p.treble - 5) * 3.1);
  const pres = makeBq(ctx, 'peaking', 4600, 1.2, (p.presence - 5) * 2.6);
  const conv = ctx.createConvolver(); conv.normalize = false; // cabinet IR is pre-normalised (direct spike 0.9)
  const color = makeCabColor(ctx, 3300);
  const master = makeGain(ctx, 0.425);
  input.connect(pre); pre.connect(shaper); shaper.connect(trim); trim.connect(low); low.connect(mid); mid.connect(high); high.connect(pres); pres.connect(conv); conv.connect(color.input); color.output.connect(master); master.connect(output);
  const st = { ...p };
  const applyDrive = () => {
    const d = clampN(st.drive, 0, 10, 5);
    H.set(pre.gain, dbToLin(1.5 + d * 1.5));
    const curve = makeCurve('soft', 1.1 + d * 0.5);
    if (shaper.curve !== curve) shaper.curve = curve;
  };
  const applyCab = () => {
    const [bright, secs] = GUITAR_AMP_CABS[st.irType] || GUITAR_AMP_CABS.orangeClassicShort;
    try { conv.buffer = cabIR(H, `guitarAmp|${st.irType}`, secs, bright); } catch { /* noop */ }
    H.set(color.lp.frequency, cabBright(bright, 3300));
  };
  applyDrive(); applyCab();
  const u = {};
  addUpd(u, 'drive', (v) => { st.drive = v; applyDrive(); });
  addUpd(u, 'bass', (v) => H.set(low.gain, (v - 5) * 3));
  addUpd(u, 'mid', (v) => H.set(mid.gain, (v - 5) * 2.8));
  addUpd(u, 'treble', (v) => H.set(high.gain, (v - 5) * 3.1));
  addUpd(u, 'presence', (v) => H.set(pres.gain, (v - 5) * 2.6));
  addUpd(u, 'master', (v) => H.set(master.gain, (clampN(v, 0, 10, 5) / 10) * 0.85));
  addUpd(u, 'irType', (v) => { st.irType = v; applyCab(); });
  return mkFx(input, output, u);
}

const GENERIC_AMP_MODELS = {
  fenderBassman: [2.4, 1.5, 3800], mesaDualRectCH1: [3.2, 1.9, 3200], mesaDualRectCH2: [5.2, 2.6, 3100],
  mesaDualRectCH3: [8.0, 3.4, 3100], fenderTwin: [1.6, 1.1, 4500], fireballClean: [1.5, 1.0, 4200],
  fireballDist: [7.5, 3.2, 3300], hiwatt100: [2.0, 1.3, 4200], jcm800: [4.6, 2.3, 3500],
  jcm900A: [5.2, 2.5, 3600], jcm900B: [6.4, 2.9, 3500], jtm45: [2.6, 1.6, 3900],
  orangeGraphic120: [4.2, 2.2, 3300], peavy5150: [8.2, 3.5, 3150], rolandJC120: [1.2, 0.9, 5200],
  soldanox88rA: [3.6, 2.0, 3400], soldanox88rB: [5.6, 2.6, 3350], soldanox88rC: [7.4, 3.2, 3300],
  mesaCaliber50Lead: [5.0, 2.4, 3300], mesaCaliber50Clean: [1.7, 1.1, 4300], voxAC30: [2.3, 1.5, 4400],
  bognerXtcCH1Mode1: [1.8, 1.2, 4100], bognerXtcCH1Mode2: [2.8, 1.7, 4000], bognerXtcCH2ModePlexi: [4.6, 2.3, 3600],
  bognerXtcCH2ModeNormal: [5.0, 2.4, 3550], bognerXtcCH2ModeStructure: [5.6, 2.6, 3500], bognerXtcCH3ModePlexi: [6.8, 3.0, 3300],
  bognerXtcCH3ModeNormal: [7.4, 3.2, 3250], bognerXtcCH3ModeStructure: [8.2, 3.5, 3200],
};
const GENERIC_AMP_KEYS = Object.keys(GENERIC_AMP_MODELS);

function fxGenericAmp(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, 1), trim = makeGain(ctx, 0.42);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const low = makeBq(ctx, 'lowshelf', 110, 0.707, 0);
  const mid = makeBq(ctx, 'peaking', 720, 0.9, 0);
  const high = makeBq(ctx, 'highshelf', 3200, 0.707, 0);
  const pres = makeBq(ctx, 'peaking', 4900, 1.2, 0);
  const conv = ctx.createConvolver(); conv.normalize = false; // cabinet IR is pre-normalised
  const color = makeCabColor(ctx, 4200);
  const vol = makeGain(ctx, 0.675);
  input.connect(pre); pre.connect(shaper); shaper.connect(trim); trim.connect(low); low.connect(mid); mid.connect(high); high.connect(pres); pres.connect(conv); conv.connect(color.input); color.output.connect(vol); vol.connect(output);
  const st = { ...p };
  const modelIdx = () => Math.max(0, GENERIC_AMP_KEYS.indexOf(st.staticModel));
  const applyModel = () => {
    const key = st.staticModel;
    const [basePre, baseK, bright] = GENERIC_AMP_MODELS[key] || GENERIC_AMP_MODELS.fenderTwin;
    const d = clampN(st.drive, 0, 10, 4) / 10;
    // Model voicing nudges how hard the input stage is driven; keep total pre gain bounded so high-gain models stay musical.
    H.set(pre.gain, Math.min(3.2, (0.8 + d * 2.2) * (0.75 + basePre * 0.07)));
    const curve = makeCurve('soft', baseK * (0.72 + d * 0.56));
    if (shaper.curve !== curve) shaper.curve = curve;
    const idx = modelIdx();
    H.set(mid.frequency, 520 + (idx % 6) * 95);
    H.set(low.frequency, 90 + (idx % 4) * 14);
    try { conv.buffer = cabIR(H, `genericAmp|${key}`, 0.16 + (idx % 3) * 0.02, bright); } catch { /* noop */ }
    H.set(color.lp.frequency, cabBright(bright, 4200));
  };
  const applyEq = () => {
    H.set(low.gain, (clampN(st.bass, 0, 10, 5) - 5) * 3);
    H.set(mid.gain, (clampN(st.mid, 0, 10, 5) - 5) * 2.7);
    H.set(high.gain, (clampN(st.treble, 0, 10, 5) - 5) * 3);
    H.set(pres.gain, (clampN(st.presence, 0, 10, 5) - 5) * 2.5);
    H.set(vol.gain, (clampN(st.volume, 0, 10, 5) / 10) * 1.35);
  };
  applyModel(); applyEq();
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); applyModel(); applyEq(); });
  return mkFx(input, output, u);
}

const CABINET_IR = {
  twinCab: [4300, 0.18], '2x12Celestion': [3800, 0.19], '1x12TweedDeluxe': [3500, 0.16], '1x12JensenAlnico': [4600, 0.17],
  '2x12Roland': [5100, 0.18], orangeClassicShort: [3300, 0.2], bassman30Short: [3900, 0.17],
  ampegAxisShort: [3000, 0.21], mesaCabShort: [3150, 0.2], tweedCabShort: [3550, 0.15],
};

function fxCabinet(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const conv = ctx.createConvolver(); conv.normalize = false; // cabinet IR is pre-normalised
  const color = makeCabColor(ctx, 3800);
  const trim = makeGain(ctx, 0.95);
  input.connect(conv); conv.connect(color.input); color.output.connect(trim); trim.connect(output);
  const apply = (irType) => {
    const [bright, secs] = CABINET_IR[irType] || CABINET_IR['2x12Celestion'];
    try { conv.buffer = cabIR(H, `cabinet|${irType}`, secs, bright); } catch { /* noop */ }
    H.set(color.lp.frequency, cabBright(bright));
  };
  apply(p.irType);
  const u = {};
  addUpd(u, 'irType', apply);
  return mkFx(input, output, u);
}

const GUITAR_CAB_MODELS = {
  '2x12Jenson': 4300, '4x12MesaBoogie': 3200, '4x12CelestionVintage30': 3000, '1x10Celestion': 4500,
  '1x12Celestion': 3700, '4x12EnglXXL': 3100, '2x12Celestion': 3800, '2x12Roland': 5000,
  '4x12EVH': 3350, '4x10JensonVintage': 4350, '8x10Ampeg': 2900, '1x12JensonAlnico': 4600,
  '2x12Soldano': 3400, '1x12TweedDeluxe': 3550,
};
const GUITAR_CAB_MICS = { akg414: [6100, 1.05], electrovoiceRE20: [4200, 0.95], shureSM57: [4700, 1.1], neumannU87: [6400, 1.05], royer121: [3700, 0.85] };
const GUITAR_CAB_POS = { onAxis: [1, 1, 0.0006], offAxis: [0.7, 1.3, 0.0016], far: [0.45, 2.0, 0.004] };

function fxGuitarCab(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const conv = ctx.createConvolver(); conv.normalize = false; // cabinet IR is pre-normalised
  const color = makeCabColor(ctx, 3800);
  const trim = makeGain(ctx, 0.95);
  input.connect(conv); conv.connect(color.input); color.output.connect(trim); trim.connect(output);
  const st = { ...p };
  const apply = () => {
    const bright = (GUITAR_CAB_MODELS[st.cabModel] || 3800) * (GUITAR_CAB_MICS[st.micModel] || [1])[0];
    const [posMul, lenMul, pre] = GUITAR_CAB_POS[st.micPosition] || GUITAR_CAB_POS.onAxis;
    const key = `guitarCab|${st.cabModel}|${st.micModel}|${st.micPosition}`;
    try { conv.buffer = cabIR(H, key, 0.15 * lenMul, bright * posMul, pre); } catch { /* noop */ }
    H.set(color.lp.frequency, cabBright(bright * posMul));
  };
  apply();
  const u = {};
  for (const key of ['cabModel', 'micModel', 'micPosition']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* Distortion / saturation pedals                                      */
/* ------------------------------------------------------------------ */

const knob10 = (v, d = 5) => clampN(v, 0, 10, d) / 10;

/**
 * Build a classic pedal graph: input → preGain → waveshaper → trim → tone filters → out.
 * `cfg` is rebuilt from state whenever the pedal has no extra branches.
 */
function buildPedal(ctx, st, H, cfgFn) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, 1);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const trim = makeGain(ctx, 0.55);
  const hp = makeBq(ctx, 'highpass', 70, 0.707, 0);
  const low = makeBq(ctx, 'lowshelf', 110, 0.707, 0);
  const peak = makeBq(ctx, 'peaking', 750, 1.0, 0);
  const peak2 = makeBq(ctx, 'peaking', 720, 1.2, 0);
  const high = makeBq(ctx, 'highshelf', 3600, 0.707, 0);
  const lp = makeBq(ctx, 'lowpass', 4000, 0.707, 0);
  const out = makeGain(ctx, 0.7);
  input.connect(pre); pre.connect(shaper); shaper.connect(trim);
  trim.connect(hp); hp.connect(low); low.connect(peak); peak.connect(peak2); peak2.connect(high); high.connect(lp); lp.connect(out); out.connect(output);
  let curCurveKey = '';
  const apply = () => {
    const cfg = cfgFn(st);
    H.set(pre.gain, cfg.pre);
    H.set(trim.gain, cfg.trim ?? 0.55);
    if (cfg.curveKey !== curCurveKey) {
      curCurveKey = cfg.curveKey;
      shaper.curve = makeCurve(cfg.shape, cfg.k, cfg.bias);
    }
    H.set(hp.frequency, cfg.hpf ?? 70);
    H.set(low.gain, cfg.lowGain ?? 0);
    H.set(peak.frequency, cfg.peakFreq ?? 750);
    H.set(peak.Q, cfg.peakQ ?? 1.0);
    H.set(peak.gain, cfg.peakGain ?? 0);
    H.set(peak2.frequency, cfg.peak2Freq ?? 720);
    H.set(peak2.Q, cfg.peak2Q ?? 1.2);
    H.set(peak2.gain, cfg.peak2Gain ?? 0);
    H.set(high.gain, cfg.highGain ?? 0);
    H.set(lp.frequency, cfg.lpf ?? 4000);
    H.set(out.gain, cfg.out);
  };
  return { input, output, apply };
}

function fxOverdrive(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => ({
    pre: 1 + knob10(s.amount, 3.5) * 26, k: 1.3 + knob10(s.amount) * 4.2, shape: 'soft', curveKey: `soft|${fmt(1.3 + knob10(s.amount) * 4.2)}`,
    lpf: clampN(s.tone, 250, 16000, 1800), out: knob10(s.outputGain, 4.5) * 0.95,
  }));
  g.apply();
  const u = {};
  for (const key of ['amount', 'outputGain', 'tone']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxFuzzFace(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => ({
    pre: 1.5 + knob10(s.drive, 7) * 32, k: 2 + knob10(s.drive, 7) * 5, shape: 'fuzz', curveKey: `fuzz|${fmt(2 + knob10(s.drive, 7) * 5)}`,
    lpf: 5200, hpf: 80, peak2Gain: 2.5, out: knob10(s.level, 6.5) * 0.95,
  }));
  g.apply();
  const u = {};
  for (const key of ['drive', 'level']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxBossBD2(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => ({
    pre: 1.2 + knob10(s.drive, 5.2) * 24, k: 1.4 + knob10(s.drive, 5.2) * 3.4, shape: 'soft', curveKey: `soft|${fmt(1.4 + knob10(s.drive, 5.2) * 3.4)}`,
    peak2Freq: 850, peak2Q: 1.1, peak2Gain: (clampN(s.mid, 0, 10, 4.5) - 5) * 2.6,
    lpf: 5200, out: knob10(s.level, 6) * 0.95,
  }));
  g.apply();
  const u = {};
  for (const key of ['level', 'drive', 'mid']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxMxrDistortion(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => ({
    pre: 1.2 + knob10(s.drive, 4.5) * 28, k: 1.8 + knob10(s.drive, 4.5) * 5, shape: 'soft', curveKey: `soft|${fmt(1.8 + knob10(s.drive, 4.5) * 5)}`,
    peak2Gain: 3, peak2Freq: 1100, lpf: 3800, out: knob10(s.level, 5.5) * 0.95,
  }));
  g.apply();
  const u = {};
  for (const key of ['drive', 'level']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxTubeScreamer(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => {
    const od = s.mode !== 'fuzz';
    const d = knob10(s.drive, 4.7), tone = knob10(s.tone, 6.5);
    const k = od ? 1.5 + d * 3.6 : 2.2 + d * 5;
    return {
      pre: od ? 1.2 + d * 20 : 2 + d * 34, k, shape: od ? 'soft' : 'fuzz', curveKey: `${od ? 'soft' : 'fuzz'}|${fmt(k)}`,
      peak2Freq: 720, peak2Q: 1.2, peak2Gain: od ? 4.5 : 1.5, lpf: od ? 700 + tone * 5200 : 1200 + tone * 4200,
      peakGain: -2, out: knob10(s.level, 6) * 0.95,
    };
  });
  g.apply();
  const u = {};
  for (const key of ['mode', 'drive', 'level', 'tone']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxBossMT2(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => {
    const d = knob10(s.drive, 4.5);
    return {
      pre: 1.8 + d * 36, k: 1.6 + d * 5.4, shape: 'soft', curveKey: `soft|${fmt(1.6 + d * 5.4)}`,
      lowGain: (clampN(s.bass, 0, 10, 3.8) - 5) * 2.4,
      peakGain: -3, peakFreq: 650, peakQ: 0.9,
      highGain: (clampN(s.treble, 0, 10, 5.5) - 5) * 2.4,
      lpf: 7000, out: knob10(s.level, 7) * 0.95,
    };
  });
  g.apply();
  const u = {};
  for (const key of ['level', 'bass', 'treble', 'drive']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxProCoRat(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => {
    const d = knob10(s.drive, 6);
    return {
      pre: 1.4 + d * 38, k: 1.8 + d * 5.6, shape: 'soft', curveKey: `soft|${fmt(1.8 + d * 5.6)}`,
      lpf: 900 + knob10(s.mid, 4.5) * 3200, peakGain: 2, peakFreq: 900, out: knob10(s.level, 6) * 0.95,
    };
  });
  g.apply();
  const u = {};
  for (const key of ['drive', 'level', 'mid']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxBigMuffPi(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => {
    const d = knob10(s.drive, 4.5);
    return {
      pre: 1.6 + d * 36, k: 2.2 + d * 5, shape: 'fuzz', curveKey: `fuzz|${fmt(2.2 + d * 5)}`,
      peakFreq: 780, peakQ: 0.85, peakGain: (clampN(s.mid, 0, 10, 3.7) - 5) * 2.5 - 2,
      lpf: 3600, out: knob10(s.level, 6.5) * 0.95,
    };
  });
  g.apply();
  const u = {};
  for (const key of ['level', 'mid', 'drive']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxTubeScreamer2(ctx, p, H) {
  const st = { ...p };
  const g = buildPedal(ctx, st, H, (s) => {
    const d = knob10(s.drive, 7);
    return {
      pre: 1.4 + d * 32, k: 1.6 + d * 4.6, shape: 'soft', curveKey: `soft|${fmt(1.6 + d * 4.6)}`,
      peak2Freq: 800, peak2Q: 1.1, peak2Gain: (clampN(s.mid, 0, 10, 6) - 5) * 2.8,
      lpf: 5600, out: knob10(s.level, 7) * 0.95,
    };
  });
  g.apply();
  const u = {};
  for (const key of ['drive', 'mid', 'level']) addUpd(u, key, (v) => { st[key] = v; g.apply(); });
  return mkFx(g.input, g.output, u);
}

function fxOneKnobDirty(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1), wet = makeGain(ctx, 0);
  const pre = makeGain(ctx, 1);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const trim = makeGain(ctx, 0.6);
  const lp = makeBq(ctx, 'lowpass', 7600, 0.707, 0);
  const hp = makeBq(ctx, 'highpass', 60, 0.707, 0);
  input.connect(dry); dry.connect(output);
  input.connect(pre); pre.connect(shaper); shaper.connect(trim); trim.connect(hp); hp.connect(lp); lp.connect(wet); wet.connect(output);
  const apply = (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    H.set(wet.gain, i * 1.05);
    H.set(pre.gain, 1 + i * 9);
    const k = 1.15 + i * 3.2;
    shaper.curve = makeCurve('soft', k);
    H.set(lp.frequency, 8200 - i * 2400);
    void trim;
  };
  apply(p.intensity);
  const u = {};
  addUpd(u, 'intensity', apply);
  return mkFx(input, output, u);
}

function fxOneKnobToasty(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1), wet = makeGain(ctx, 0);
  const pre = makeGain(ctx, 1);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const trim = makeGain(ctx, 0.6);
  const low = makeBq(ctx, 'lowshelf', 125, 0.707, 0);
  const peak = makeBq(ctx, 'peaking', 420, 0.9, 0);
  const lp = makeBq(ctx, 'lowpass', 5600, 0.707, 0);
  const hp = makeBq(ctx, 'highpass', 55, 0.707, 0);
  input.connect(dry); dry.connect(output);
  input.connect(pre); pre.connect(shaper); shaper.connect(trim); trim.connect(hp); hp.connect(low); low.connect(peak); peak.connect(lp); lp.connect(wet); wet.connect(output);
  const apply = (v) => {
    const i = clampN(v, 0, 100, 0) / 100;
    H.set(wet.gain, i * 1.15);
    H.set(pre.gain, 1 + i * 6.5);
    shaper.curve = makeCurve('asym', 1.4 + i * 3.2, 0.16 + i * 0.12);
    H.set(low.gain, i * 5.5);
    H.set(peak.gain, i * 3);
    H.set(lp.frequency, 6200 - i * 1600);
    void trim;
  };
  apply(p.intensity);
  const u = {};
  addUpd(u, 'intensity', apply);
  return mkFx(input, output, u);
}

function fxExciter(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 1);
  const hp1 = makeBq(ctx, 'highpass', 3500, 0.707, 0), hp2 = makeBq(ctx, 'highpass', 3500, 0.707, 0);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const trim = makeGain(ctx, 0.5);
  const hp3 = makeBq(ctx, 'highpass', 3500, 0.707, 0);
  const wet = makeGain(ctx, 0);
  input.connect(dry); dry.connect(output);
  input.connect(hp1); hp1.connect(hp2); hp2.connect(shaper); shaper.connect(trim); trim.connect(hp3); hp3.connect(wet); wet.connect(output);
  const st = { ...p };
  const apply = () => {
    const tune = clampN(st.tune, 1000, 7000, 3500);
    H.set(hp1.frequency, tune); H.set(hp2.frequency, tune); H.set(hp3.frequency, tune);
    const harm = clampN(st.harmonics, 0, 100, 50) / 100;
    const thr = clampN(dbToLin(clampN(st.threshold, -30, 0, -5)), 0.001, 0.98);
    shaper.curve = makeCurve('exc', 1.2 + harm * 9, thr);
    H.set(wet.gain, dbToLin(clampN(st.mix, -30, 0, 0)) * 0.85);
  };
  apply();
  const u = {};
  for (const key of ['tune', 'harmonics', 'threshold', 'mix']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u);
}

function fxTapeSimulator(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const pre = makeGain(ctx, 1);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const wowDelay = makeDelay(ctx, 0.004, 0.05);
  const bag = { oscs: [], worklets: [] };
  const wowLfo = addOsc(ctx, bag, 'sine', p.speed);
  const flutLfo = addOsc(ctx, bag, 'triangle', p.speed * 4.3);
  const wowAmt = makeGain(ctx, 0), flutAmt = makeGain(ctx, 0);
  wowLfo.connect(wowAmt); wowAmt.connect(wowDelay.delayTime);
  flutLfo.connect(flutAmt); flutAmt.connect(wowDelay.delayTime);
  const lp = makeBq(ctx, 'lowpass', 6000, 0.707, 0);
  const outGain = makeGain(ctx, 1);
  const trim = makeGain(ctx, 0.8);
  input.connect(pre); pre.connect(shaper); shaper.connect(wowDelay); wowDelay.connect(lp); lp.connect(trim); trim.connect(outGain); outGain.connect(output);
  const st = { ...p };
  const apply = () => {
    const drive = clampN(st.drive, 0, 18, 0);
    const bias = clampN(st.bias, 0, 100, 50) / 100;
    const wow = clampN(st.wow, 0, 100, 0) / 100;
    H.set(pre.gain, dbToLin(drive * 0.9));
    shaper.curve = makeCurve('tape', drive / 18, bias);
    H.set(wowLfo.frequency, clampN(st.speed, 3.8, 30, 10));
    H.set(flutLfo.frequency, clampN(st.speed, 3.8, 30, 10) * 4.3);
    H.set(wowAmt.gain, wow * 0.0028);
    H.set(flutAmt.gain, wow * 0.00035);
    H.set(lp.frequency, 6800 - wow * 900);
    H.set(outGain.gain, dbToLin(clampN(st.level, -15, 15, 0)));
  };
  apply();
  const u = {};
  for (const key of ['drive', 'bias', 'speed', 'wow', 'level']) addUpd(u, key, (v) => { st[key] = v; apply(); });
  return mkFx(input, output, u, bag);
}

/* ------------------------------------------------------------------ */
/* Utility: gain, stereo spreader, anti-squeal, reverser, enhancer     */
/* ------------------------------------------------------------------ */

function fxGain(ctx, p, H) {
  const g = makeGain(ctx, dbToLin(p.gain));
  const u = {};
  addUpd(u, 'gain', (v) => H.set(g.gain, dbToLin(v)));
  return mkFx(g, g, u);
}

function fxStereoSpreader(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const split = ctx.createChannelSplitter(2);
  const mL = makeGain(ctx, 0.5), mR = makeGain(ctx, 0.5), mid = makeGain(ctx, 1);
  const sL = makeGain(ctx, 0.5), sR = makeGain(ctx, -0.5), side = makeGain(ctx, 1);
  const sLow = makeBq(ctx, 'lowpass', p.upperFrequency, 0.707, 0);
  const sHigh = makeBq(ctx, 'highpass', p.upperFrequency, 0.707, 0);
  const gLow = makeGain(ctx, p.lowerIntensity), gHigh = makeGain(ctx, p.upperIntensity);
  const sideOut = makeGain(ctx, 1);
  const plus = makeGain(ctx, 1), minus = makeGain(ctx, -1);
  const merger = ctx.createChannelMerger(2);
  input.connect(split);
  split.connect(mL, 0); split.connect(mR, 1); mL.connect(mid); mR.connect(mid);
  split.connect(sL, 0); split.connect(sR, 1); sL.connect(side); sR.connect(side);
  side.connect(sLow); sLow.connect(gLow); gLow.connect(sideOut);
  side.connect(sHigh); sHigh.connect(gHigh); gHigh.connect(sideOut);
  mid.connect(merger, 0, 0); mid.connect(merger, 0, 1);
  sideOut.connect(plus); plus.connect(merger, 0, 0);
  sideOut.connect(minus); minus.connect(merger, 0, 1);
  merger.connect(output);
  const setFreq = (v) => {
    const f = clampN(v, 20, Math.min(20000, ctx.sampleRate * 0.45), 1500);
    H.set(sLow.frequency, f); H.set(sHigh.frequency, f);
  };
  const u = {};
  addUpd(u, 'lowerIntensity', (v) => H.set(gLow.gain, clampN(v, 0, 1, 1)));
  addUpd(u, 'upperIntensity', (v) => H.set(gHigh.gain, clampN(v, 0, 1, 1)));
  addUpd(u, 'upperFrequency', setFreq);
  return mkFx(input, output, u);
}

function fxAntiSqueal(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const f1 = makeBq(ctx, 'peaking', 3150, 14, 0);
  const f2 = makeBq(ctx, 'peaking', 6300, 16, 0);
  input.connect(f1); f1.connect(f2); f2.connect(output);
  const apply = (v) => {
    const a = clampN(v, 0, 1, 0.5);
    H.set(f1.gain, -30 * a); H.set(f2.gain, -30 * a);
  };
  apply(p.amount);
  const u = {};
  addUpd(u, 'amount', apply);
  return mkFx(input, output, u);
}

function fxReverser(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const st = { ...p };
  const params = () => {
    const t = st.intervalUnitSelection === 'intervalTimeSec'
      ? Number(st.intervalTimeSec)
      : H.beat(st.intervalTimeBeats, 0.25);
    return { intervalSec: clampN(t, 0.05, 2.5, 0.45), mix: clampN(st.dryWetMix, 0, 0.95, 0.6) };
  };
  const w = H.worklet('reverser', params());
  input.connect(w.node); w.node.connect(output);
  const u = {};
  addUpd(u, '*', (next) => { Object.assign(st, next); w.set(params()); });
  return mkFx(input, output, u, { oscs: [], worklets: [w] });
}

const ENHANCER_MODES = {
  warm: { hp: 1900, k: 2.1, low: 3.2, high: -1.8, peakFreq: 700, peakGain: 1.2 },
  standard: { hp: 3000, k: 3.0, low: 0, high: 0.6, peakFreq: 1100, peakGain: 0.8 },
  modern: { hp: 4200, k: 4.4, low: -2.4, high: 4.2, peakFreq: 1500, peakGain: 0 },
  general: { hp: 2500, k: 2.7, low: 1.2, high: 1.2, peakFreq: 950, peakGain: 1.6 },
};

function fxEnhancer(ctx, p, H) {
  const input = makeGain(ctx), output = makeGain(ctx);
  const dry = makeGain(ctx, 0.75), wet = makeGain(ctx, 0.6);
  const hp1 = makeBq(ctx, 'highpass', 3000, 0.707, 0), hp2 = makeBq(ctx, 'highpass', 3000, 0.707, 0);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const trim = makeGain(ctx, 0.55);
  const hp3 = makeBq(ctx, 'highpass', 3000, 0.707, 0);
  const low = makeBq(ctx, 'lowshelf', 220, 0.707, 0);
  const peak = makeBq(ctx, 'peaking', 1100, 1.0, 0);
  const high = makeBq(ctx, 'highshelf', 7000, 0.707, 0);
  input.connect(dry); dry.connect(output);
  input.connect(hp1); hp1.connect(hp2); hp2.connect(shaper); shaper.connect(trim); trim.connect(hp3); hp3.connect(low); low.connect(peak); peak.connect(high); high.connect(wet); wet.connect(output);
  const st = { ...p };
  const applyMode = () => {
    const m = ENHANCER_MODES[st.mode] || ENHANCER_MODES.standard;
    H.set(hp1.frequency, m.hp); H.set(hp2.frequency, m.hp); H.set(hp3.frequency, Math.max(600, m.hp * 0.6));
    shaper.curve = makeCurve('soft', m.k);
    H.set(low.gain, m.low);
    H.set(peak.frequency, m.peakFreq); H.set(peak.gain, m.peakGain);
    H.set(high.gain, m.high);
  };
  const applyMix = () => {
    const mix = clampN(st.dryWetMix, 0, 1, 0.5);
    H.set(dry.gain, 1 - mix * 0.55);
    H.set(wet.gain, mix * 1.15);
  };
  applyMode(); applyMix();
  const u = {};
  addUpd(u, 'mode', (v) => { st.mode = v; applyMode(); });
  addUpd(u, 'dryWetMix', (v) => { st.dryWetMix = v; applyMix(); });
  return mkFx(input, output, u);
}


/* ------------------------------------------------------------------ */
/* Extended engine effects                                             */
/* ------------------------------------------------------------------ */

function fxDenoiser(ctx, p, H) {
  const st = { ...p };
  const w = H.worklet('denoiser', {
    amount: clampN(st.amount, 0, 1, 0.7), threshold: dbToLin(clampN(st.threshold, -70, -20, -42)),
    release: clampN(st.release, 0.02, 0.6, 0.12), mix: clampN(st.mix, 0, 1, 1),
  });
  const push = () => w.set({
    amount: clampN(st.amount, 0, 1, 0.7), threshold: dbToLin(clampN(st.threshold, -70, -20, -42)),
    release: clampN(st.release, 0.02, 0.6, 0.12), mix: clampN(st.mix, 0, 1, 1),
  });
  const u = {};
  addUpd(u, '*', (np) => { Object.assign(st, np); push(); });
  return mkFx(w.node, w.node, u, { worklets: [w], oscs: [] });
}

function fxDynamicEq(ctx, p, H) {
  const st = { ...p };
  const map = () => ({
    frequency: clampN(st.frequency, 80, 12000, 3200), q: clampN(st.q, 0.3, 8, 1.4),
    gain: clampN(st.gain, -15, 15, 6), threshold: clampN(st.threshold, -60, 0, -28), mix: clampN(st.mix, 0, 1, 1),
  });
  const w = H.worklet('dyneq', map());
  const u = {};
  addUpd(u, '*', (np) => { Object.assign(st, np); w.set(map()); });
  return mkFx(w.node, w.node, u, { worklets: [w], oscs: [] });
}

function fxSidechainCompressor(ctx, p, H) {
  const st = { ...p };
  const map = () => ({
    threshold: clampN(st.threshold, -60, 0, -24), ratio: clampN(st.ratio, 1, 20, 4),
    attack: clampN(st.attack, 0.001, 0.2, 0.01), release: clampN(st.release, 0.02, 1, 0.15),
    makeup: clampN(st.makeup, -12, 24, 3), mix: clampN(st.mix, 0, 1, 1),
  });
  // Input 0 = sidechain key, input 1 = audio being ducked.
  const w = H.worklet('sidechain', map(), 2);
  const u = {};
  addUpd(u, '*', (np) => { Object.assign(st, np); w.set(map()); });
  const fx = mkFx(w.node, w.node, u, { worklets: [w], oscs: [] });
  fx.audioInput = 1;
  fx.keyInput = 0;
  fx.isSidechain = true;
  return fx;
}

function fxConvolutionReverb(ctx, p, H) {
  const input = makeGain(ctx, 1), output = makeGain(ctx, 1);
  const dry = makeGain(ctx, 0.7), wet = makeGain(ctx, 0.3);
  const pre = makeDelay(ctx, 0.02, 0.5);
  const conv = ctx.createConvolver();
  conv.normalize = true;
  input.connect(dry); dry.connect(output);
  input.connect(pre); pre.connect(conv); conv.connect(wet); wet.connect(output);
  const st = { ...p };
  let irKey = '';
  const rebuildIR = () => {
    const kind = ['hall', 'room', 'plate', 'chamber', 'church'].includes(st.kind) ? st.kind : 'hall';
    const decay = clampN(st.decay, 0.2, 10, 2.2);
    const bright = clampN(st.brightness, 800, 16000, 7000);
    const key = `conv|${kind}|${fmt(decay, 2)}|${Math.round(bright)}`;
    if (key === irKey && conv.buffer) return;
    irKey = key;
    conv.buffer = H.ir(key, decay, { kind, brightness: bright, decay: Math.max(0.8, Math.min(4, decay * 1.2)) });
  };
  const applyMix = () => {
    const mix = clampN(st.mix, 0, 1, 0.35);
    H.set(dry.gain, Math.cos(mix * Math.PI * 0.5));
    H.set(wet.gain, Math.sin(mix * Math.PI * 0.5) * 1.25);
    H.set(pre.delayTime, clampN(st.preDelay, 0, 0.2, 0.02));
  };
  rebuildIR(); applyMix();
  const u = {};
  addUpd(u, 'mix', () => applyMix());
  addUpd(u, 'preDelay', () => applyMix());
  addUpd(u, 'decay', () => { rebuildIR(); applyMix(); });
  addUpd(u, 'brightness', () => { rebuildIR(); applyMix(); });
  addUpd(u, 'kind', () => { rebuildIR(); applyMix(); });
  return mkFx(input, output, u);
}

/* ------------------------------------------------------------------ */
/* Registry + chain builder                                            */
/* ------------------------------------------------------------------ */

export const FX_BUILDERS = {
  vocalVerb2: fxVocalVerb2, shimmer: fxShimmer, visualEq: fxVisualEq, multibandComp2: fxMultibandComp2,
  cleanLimiter: fxCleanLimiter, threeBandEq: fxThreeBandEq, beatSyncDelay2: fxBeatSyncDelay2, bossGE7: fxBossGE7,
  gater2: fxGater2, chorus: fxChorus, simpleStudioReverb: fxSimpleStudioReverb, la2aCompr: fxLa2aCompr,
  enhancer: fxEnhancer, shaper: fxShaper,
  oneKnobBrighter: fxOneKnobBrighter, oneKnobEcho: fxOneKnobEcho, oneKnobPunchy: fxOneKnobPunchy, oneKnobRoom: fxOneKnobRoom,
  oneKnobBassy: fxOneKnobBassy, oneKnobLeveller: fxOneKnobLeveller, oneKnobDirty: fxOneKnobDirty, oneKnobToasty: fxOneKnobToasty,
  antiSqueal: fxAntiSqueal, deEsser: fxDeEsser, expGate: fxExpGate,
  guitarAmp: fxGuitarAmp, cabinet: fxCabinet, genericAmp: fxGenericAmp, guitarCab: fxGuitarCab,
  multiShifter: fxMultiShifter, pitchShifter: fxPitchShifter, octaver: fxOctaver,
  compander: fxCompander, compressor: fxCompressor, backCompr: fxBackCompr, rossCompr: fxRossCompr,
  compr1176: fxCompr1176, masteringLimiter: fxMasteringLimiter,
  pumper_v3: fxPumperV3,
  threeBandEq2: fxThreeBandEq2, filter: fxFilter,
  ddelayPlus2: fxDdelayPlus2, pingpongDelay: fxPingpongDelay,
  autoFilter: fxAutoFilter, autoPan: fxAutoPan, autoWah: fxAutoWah, bossCE5: fxBossCE5, dimensionD: fxDimensionD,
  ehSmallStone: fxEhSmallStone, phaser: fxPhaser, mxrPhase90: fxMxrPhase90, tremolo: fxTremolo, bossVB2: fxBossVB2,
  vocalDoubler: fxVocalDoubler,
  bitBandit: fxBitBandit, lofi: fxLofi, overdrive: fxOverdrive, fuzzFace: fxFuzzFace, bossBD2: fxBossBD2,
  mxrDistortion: fxMxrDistortion, tubeScreamer: fxTubeScreamer, bossMT2: fxBossMT2, proCoRat: fxProCoRat,
  bigMuffPi: fxBigMuffPi, tubeScreamer2: fxTubeScreamer2,
  exciter: fxExciter, tapeSimulator: fxTapeSimulator,
  reverbHybrid: fxReverbHybrid, springReverb2: fxSpringReverb2, univerb: fxUniverb,
  gain2: fxGain, reverser: fxReverser, stereoSpreader: fxStereoSpreader, ddelay: fxDdelay,
  denoiser: fxDenoiser, dynamicEq: fxDynamicEq, convolutionReverb: fxConvolutionReverb, sidechainCompressor: fxSidechainCompressor,
  // Hidden legacy slugs referenced by factory presets map onto the same DSP engines.
  fiveBandParamEQ: fxFiveBandParamEQ, paramEQ: fxParamEQ, multibandCompr: fxMultibandCompr, reverb: fxLegacyReverb, gain: fxGain,
  // Honeydew pack: 39 `hd-fx` worklet kernels + 7 pass-through inserts (note effects run offline).
  ...HD_BUILDERS,
};

/** Worklet kernel names registered in the processor module. */
export const FX_WORKLET_KINDS = [
  'pitch', 'bitcrusher', 'reverser', 'autowah', 'autofilter', 'expgate', 'rhythm', 'ducker', 'transient', 'denoiser', 'dyneq', 'sidechain',
  ...HD_WORKLET_KINDS,
];

const chainKey = (effects, bpm) =>
  `${fmt(clampN(bpm, 40, 240, 92), 3)}#` + (effects || []).filter((e) => !e.bypass)
    .map((e) => `${e.id}:${e.slug}:${e.routing || 'serial'}:${fmt(e.mix ?? 1, 2)}:${e.sidechainSource || ''}`).join('|');

/**
 * Build a live effects chain for one track.
 * Input and output are unity GainNodes. Active effects are wired in series;
 * effects marked `routing: 'parallel'` branch off the chain input and sum into
 * the output at their own `mix` level (parallel effect rack). Sidechain
 * compressors take a key signal through `sidechainSource(entry)`.
 * Structural changes (add/remove/reorder/bypass/routing/bpm) rebuild the graph;
 * parameter changes are pushed to the running nodes so knobs can be dragged live.
 */
export async function createEffectChain(ctx, effects, { bpm = 92, sidechainSource = null } = {}) {
  await ensureFxWorklet(ctx);
  const chainInput = makeGain(ctx, 1);
  const chainOutput = makeGain(ctx, 1);
  let current = normalizeEffects(effects);
  let tempo = clampN(bpm, 40, 240, 92);
  let resolver = typeof sidechainSource === 'function' ? sidechainSource : null;
  let key = chainKey(current, tempo);
  let active = [];
  let extraNodes = [];

  const teardown = () => {
    try { chainInput.disconnect(); } catch { /* noop */ }
    for (const a of active) {
      try { a.fx.output.disconnect(); } catch { /* noop */ }
      try { a.fx.input.disconnect(); } catch { /* noop */ }
      try { a.fx.dispose?.(); } catch { /* noop */ }
    }
    for (const n of extraNodes) { try { n.disconnect(); } catch { /* noop */ } }
    active = [];
    extraNodes = [];
  };

  const connectSidechains = () => {
    if (!resolver) return;
    for (const a of active) {
      if (!a.fx.isSidechain) continue;
      let src = null;
      try { src = resolver(a.entry); } catch { src = null; }
      if (!src || a.keyNode === src) continue;
      try { src.connect(a.fx.input, 0, a.fx.keyInput ?? 0); a.keyNode = src; } catch { /* noop */ }
    }
  };

  const build = () => {
    const H = makeHelpers(ctx, tempo);
    const entries = new Map(current.map((e) => [e.id, e]));
    let prev = chainInput;
    for (const entry of current) {
      if (entry.bypass) continue;
      const builder = FX_BUILDERS[entry.slug];
      if (!builder) continue;
      let fx;
      try {
        fx = builder(ctx, { ...entry.params }, H);
      } catch (err) {
        console.warn(`[fx] failed to build ${entry.slug}`, err);
        continue;
      }
      const mix = clampN(entry.mix, 0, 1, 1);
      const parallel = entry.routing === 'parallel';
      const audioIn = fx.audioInput || 0;
      let laneLevel = null;
      try {
        if (parallel) {
          // Parallel lane: chain input → effect → level (mix) → chain output.
          chainInput.connect(fx.input, 0, audioIn);
          const level = makeGain(ctx, mix);
          fx.output.connect(level);
          level.connect(chainOutput);
          extraNodes.push(level);
          laneLevel = level;
        } else if (mix < 0.999) {
          // Serial effect with dry/wet crossfade.
          const merge = makeGain(ctx, 1);
          const dry = makeGain(ctx, Math.cos(mix * Math.PI * 0.5));
          const wet = makeGain(ctx, Math.sin(mix * Math.PI * 0.5));
          prev.connect(dry); dry.connect(merge);
          prev.connect(fx.input, 0, audioIn);
          fx.output.connect(wet); wet.connect(merge);
          extraNodes.push(merge, dry, wet);
          prev = merge;
        } else {
          prev.connect(fx.input, 0, audioIn);
          prev = fx.output;
        }
      } catch (err) {
        console.warn(`[fx] connect failed for ${entry.slug}`, err);
      }
      active.push({ id: entry.id, slug: entry.slug, fx, params: { ...entry.params }, entry, laneLevel });
      void entries;
    }
    try { prev.connect(chainOutput); } catch { /* noop */ }
    connectSidechains();
    key = chainKey(current, tempo);
  };

  build();

  const update = (nextEffects, nextBpm = tempo) => {
    const next = normalizeEffects(nextEffects);
    const nextTempo = clampN(nextBpm, 40, 240, 92);
    const nextKey = chainKey(next, nextTempo);
    if (nextKey !== key) {
      teardown();
      current = next;
      tempo = nextTempo;
      build();
      return true;
    }
    current = next;
    tempo = nextTempo;
    const byId = new Map(next.map((e) => [e.id, e]));
    for (const a of active) {
      const entry = byId.get(a.id);
      if (!entry) continue;
      // Parallel effects use `mix` as their lane level in real time.
      if (entry.routing === 'parallel' && a.laneLevel?.gain) {
        try { a.laneLevel.gain.setTargetAtTime(clampN(entry.mix, 0, 1, 1), ctx.currentTime, 0.012); } catch { /* noop */ }
      }
      const u = a.fx.updaters || {};
      const wild = u['*'];
      let touched = false;
      for (const [slug, value] of Object.entries(entry.params)) {
        const prevVal = a.params[slug];
        if (prevVal === value) continue;
        touched = true;
        a.params[slug] = value;
        const fns = u[slug];
        if (fns) {
          for (const fn of fns) {
            try { fn(value); } catch (err) { console.warn(`[fx] ${a.slug}.${slug} update failed`, err); }
          }
        }
      }
      if (touched && wild) {
        for (const fn of wild) {
          try { fn(entry.params, a.params); } catch (err) { console.warn(`[fx] ${a.slug} update failed`, err); }
        }
      }
    }
    return false;
  };

  const refreshSidechains = (nextResolver) => {
    if (typeof nextResolver === 'function') resolver = nextResolver;
    connectSidechains();
  };

  return {
    input: chainInput,
    output: chainOutput,
    update,
    refreshSidechains,
    dispose() {
      teardown();
      try { chainInput.disconnect(); } catch { /* noop */ }
      try { chainOutput.disconnect(); } catch { /* noop */ }
    },
    get effectCount() { return active.length; },
    get signature() { return key; },
  };
}

export default createEffectChain;
