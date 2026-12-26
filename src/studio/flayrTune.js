/**
 * Flayr Tune AudioWorklet chain (live AudioContext + OfflineAudioContext).
 *
 * The AudioWorklet runs the ported TuneEngine (see fx/flayrTuneWorklet.js):
 *   input → bl-flayr-tune (pitch detect / correct / PSOLA / live LPC / bypass delay) → output
 *
 * The worklet owns captured pitch + applies graph edits at the song timeline and
 * streams meter/display/capture updates to the editor UI. UI graph edits are sent
 * explicitly with graphSet/graphEdit messages; audio params update live.
 */
import { FLAYR_TUNE_WORKLET_SRC } from './fx/flayrTuneWorklet.js';
import {
  flayrDSPParams, normalizeFlayrTune, normalizeFlayrGraphEdits, flayrEstimateKey,
} from './flayrTuneCatalog.js';

let flUrl = '';
function workletUrl() {
  if (!flUrl && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      flUrl = URL.createObjectURL(new Blob([FLAYR_TUNE_WORKLET_SRC], { type: 'application/javascript' }));
    } catch { flUrl = ''; }
  }
  return flUrl;
}

const readySet = new WeakSet();
const pendingMap = new WeakMap();

export async function ensureFlayrTuneWorklet(ctx) {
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
      console.warn('[flayr] AudioWorklet failed to load — passing audio through', err);
      return false;
    });
    pendingMap.set(ctx, p);
  }
  return p;
}

function nextPow2(v) {
  let p = 1;
  while (p < v) p <<= 1;
  return p;
}

/** Studio-mode latency in samples (lookBehind + 1.5 pitch periods + 4). */
export function flayrStudioLatencySamples(sampleRate) {
  const sr = Number(sampleRate) || 0;
  if (!(sr >= 8000 && sr <= 768000)) return 0;
  const pMax = sr / 60;
  const wi = nextPow2(Math.ceil(pMax) + 2);
  const lookBehind = Math.ceil(1.5 * wi) + 2;
  return lookBehind + Math.ceil(1.5 * pMax) + 4;
}

export function flayrLiveMinDelaySamples(sampleRate) {
  const sr = Number(sampleRate) || 0;
  return Math.max(16, Math.round(0.0012 * sr)) + 8;
}

function sameEdits(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (!x || !y || x[0] !== y[0] || x[1] !== y[1] || x[2] !== y[2]) return false;
  }
  return true;
}

/**
 * Build a Flayr Tune chain. Works with AudioContext and OfflineAudioContext.
 * @param {BaseAudioContext} ctx
 * @param {object} config normalized or raw track.flayrTune
 * @param {{ offline?: boolean, onMeter?: Function, midiMask?: number, onWorklet?: Function }} opts
 */
export async function createFlayrTuneChain(ctx, config, opts = {}) {
  let cfg = normalizeFlayrTune(config);
  let disposed = false;
  const input = ctx.createGain(); input.gain.value = 1;
  const output = ctx.createGain(); output.gain.value = 1;
  let worklet = null;
  let meterCb = typeof opts.onMeter === 'function' ? opts.onMeter : null;
  let lastKeyHist = new Float32Array(12);
  let keyWaiters = [];
  let transport = { playing: false, positionSeconds: 0, midiMask: Number(opts.midiMask) || 0 };

  const post = (msg) => {
    if (!worklet || disposed) return;
    try { worklet.port.postMessage(msg); } catch { /* noop */ }
  };

  const sendTransport = () => {
    post({
      type: 'transport',
      playing: !!transport.playing,
      positionSeconds: Number(transport.positionSeconds) || 0,
      capture: Boolean(cfg.graph && cfg.armed),
      apply: Boolean(cfg.graph),
      hasPosition: true,
      midiMask: transport.midiMask || 0,
    });
  };

  const ok = await ensureFlayrTuneWorklet(ctx);
  if (ok && !disposed) {
    try {
      worklet = new globalThis.AudioWorkletNode(ctx, 'bl-flayr-tune', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'clamped-max', channelInterpretation: 'speakers',
        processorOptions: {
          params: flayrDSPParams(cfg),
          graphEdits: cfg.graphEdits,
          graph: Boolean(cfg.graph),
          armed: Boolean(cfg.graph && cfg.armed),
          midiMask: transport.midiMask,
          offline: Boolean(opts.offline),
          bypass: !cfg.enabled,
        },
      });
      worklet.port.onmessage = (ev) => {
        if (disposed) return;
        const d = ev.data || {};
        if (d.type === 'meter') {
          if (Array.isArray(d.keyHist)) lastKeyHist = Float32Array.from(d.keyHist);
          if (meterCb) {
            try { meterCb(d); } catch { /* noop */ }
          }
        } else if (d.type === 'keyHist') {
          if (Array.isArray(d.hist)) lastKeyHist = Float32Array.from(d.hist);
          const est = flayrEstimateKey(Array.from(lastKeyHist));
          const waiters = keyWaiters;
          keyWaiters = [];
          for (const w of waiters) w(est);
        }
      };
      input.connect(worklet);
      worklet.connect(output);
      sendTransport();
      if (typeof opts.onWorklet === 'function') { try { opts.onWorklet(worklet); } catch { /* noop */ } }
    } catch (err) {
      console.warn('[flayr] could not create worklet node — passing audio through', err);
      worklet = null;
    }
  }
  if (!worklet) {
    input.connect(output);
  }

  const setGraphEdits = (edits) => {
    if (disposed) return;
    const norm = normalizeFlayrGraphEdits(edits);
    post({ type: 'graphSet', edits: norm });
    cfg = { ...cfg, graphEdits: norm };
  };

  return {
    input, output,
    get usesWorklet() { return Boolean(worklet); },
    get sampleRate() { return Number(ctx.sampleRate) || 0; },
    get config() { return cfg; },
    get studioLatencySamples() { return flayrStudioLatencySamples(ctx.sampleRate); },
    get liveMinDelaySamples() { return flayrLiveMinDelaySamples(ctx.sampleRate); },
    setMeterCallback(cb) { meterCb = typeof cb === 'function' ? cb : null; },
    update(nextConfig) {
      if (disposed) return;
      const next = normalizeFlayrTune(nextConfig);
      const prevEnabled = cfg.enabled;
      const prevGraph = cfg.graph;
      const prevArmed = cfg.armed;
      const prevEdits = cfg.graphEdits;
      const nextEdits = next.graphEdits;
      cfg = next;
      post({ type: 'params', params: flayrDSPParams(cfg) });
      if (prevEnabled !== cfg.enabled) post({ type: 'bypass', bypass: !cfg.enabled });
      if (prevGraph !== cfg.graph || prevArmed !== cfg.armed) sendTransport();
      if (!sameEdits(prevEdits, nextEdits)) setGraphEdits(nextEdits);
    },
    setTransport(info = {}) {
      if (disposed) return;
      transport = {
        playing: info.playing !== undefined ? !!info.playing : transport.playing,
        positionSeconds: info.positionSeconds !== undefined ? (Number(info.positionSeconds) || 0) : transport.positionSeconds,
        midiMask: info.midiMask !== undefined ? (Number(info.midiMask) | 0) : transport.midiMask,
      };
      sendTransport();
    },
    setMidiMask(mask) {
      if (disposed) return;
      transport.midiMask = Number(mask) | 0;
      post({ type: 'midiMask', mask: transport.midiMask });
    },
    setGraphEdits,
    setGraphEdit(index, note, mode) {
      if (disposed) return;
      const m = Number(mode) | 0;
      post({ type: 'graphEdit', index: Number(index) | 0, note: m === 1 || m === 2 ? Number(note) : NaN, mode: m === 1 || m === 2 ? m : 0 });
    },
    /** Apply a batch of graph edit changes at once (drag strokes, undo, clear). */
    applyGraphEdits(edits) {
      if (disposed || !Array.isArray(edits) || !edits.length) return;
      post({ type: 'graphEdits', edits });
    },
    updateGraphEdits(fn) {
      if (disposed) return;
      const cur = new Map((cfg.graphEdits || []).map((e) => [e[0], e]));
      fn(cur);
      const out = Array.from(cur.values()).sort((a, b) => a[0] - b[0]);
      setGraphEdits(out);
    },
    clearGraphEdits() {
      if (disposed) return;
      post({ type: 'graphClear' });
      cfg = { ...cfg, graphEdits: [] };
    },
    beginKeyLearn() {
      if (disposed) return false;
      post({ type: 'keyBegin' });
      return Boolean(worklet);
    },
    endKeyLearn() {
      if (disposed || !worklet) return Promise.resolve(flayrEstimateKey(Array.from(lastKeyHist)));
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (done) return; done = true; resolve(v); };
        keyWaiters.push(finish);
        post({ type: 'keyEnd' });
        setTimeout(() => finish(flayrEstimateKey(Array.from(lastKeyHist))), 500);
      });
    },
    requestKeyEstimate() {
      if (disposed || !worklet) return Promise.resolve({ ...flayrEstimateKey(Array.from(lastKeyHist)), hist: Array.from(lastKeyHist) });
      return new Promise((resolve) => {
        let done = false;
        const finish = (est) => {
          if (done) return;
          done = true;
          resolve({ ...est, hist: Array.from(lastKeyHist) });
        };
        keyWaiters.push(finish);
        post({ type: 'keyHistReq' });
        setTimeout(() => finish(flayrEstimateKey(Array.from(lastKeyHist))), 500);
      });
    },
    getKeyHistogram() { return Array.from(lastKeyHist); },
    reset() { post({ type: 'reset' }); },
    dispose() {
      if (disposed) return;
      // Tell the processor to stop before flagging `disposed` (post() ignores a
      // disposed chain), then detach its port so late meter/key messages from an
      // old chain can never overwrite the editor or the new chain's state.
      try { worklet?.port.postMessage({ type: 'dispose' }); } catch { /* noop */ }
      disposed = true;
      meterCb = null;
      const waiters = keyWaiters;
      keyWaiters = [];
      for (const w of waiters) w({ ok: false, key: 0, minor: false });
      try { input.disconnect(); } catch { /* noop */ }
      try { output.disconnect(); } catch { /* noop */ }
      if (worklet) {
        try { worklet.port.onmessage = null; } catch { /* noop */ }
        try { worklet.disconnect(); } catch { /* noop */ }
      }
      worklet = null;
    },
  };
}

export default createFlayrTuneChain;
