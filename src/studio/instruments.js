/**
 * Virtual Instruments engine — real Web Audio synthesis.
 *
 * `scheduleInstrumentNote` renders a catalog instrument patch (subtractive,
 * additive, FM, noise, physical-ish body filters) or a 16-pad drum voice for
 * both live AudioContext playback and OfflineAudioContext mixdown.
 * Returns a handle: { release(when), stop() }.
 */
import { getInstrument, DEFAULT_INSTRUMENT_ID } from './instrumentsCatalog.js';
import { isSoundfontReady, scheduleSoundfontNote } from './soundfont.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(Number(v)) ? Number(v) : a));
const clamp01 = (v) => clamp(v, 0, 1);
const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/* ------------------------------------------------------------------ */
/* Cached noise buffers + waveshaper curves                            */
/* ------------------------------------------------------------------ */

const noiseCache = new WeakMap();

function makeNoiseData(ctx, color) {
  const sr = ctx.sampleRate || 44100;
  const len = Math.max(1, Math.floor(sr * 2));
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let seed = (color === 'pink' ? 0x9e3779b1 : color === 'brown' ? 0x85ebca6b : 0xc2b2ae35) ^ (ch * 0x27d4eb2f);
    // Deterministic per-channel white generator (xorshift32) so renders are reproducible.
    let x = seed >>> 0 || 1;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      const white = (x / 0xffffffff) * 2 - 1;
      if (color === 'pink') {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      } else if (color === 'brown') {
        last = (last + 0.02 * white) / 1.02;
        d[i] = last * 3.5;
      } else {
        d[i] = white;
      }
    }
  }
  return buf;
}

function getNoiseBuffer(ctx, color = 'white') {
  let map = noiseCache.get(ctx);
  if (!map) { map = {}; noiseCache.set(ctx, map); }
  const c = color === 'pink' || color === 'brown' ? color : 'white';
  if (!map[c]) {
    try { map[c] = makeNoiseData(ctx, c); } catch { map[c] = null; }
  }
  return map[c];
}

const curveCache = new Map();
function driveCurve(amount) {
  const a = clamp(Math.round(amount * 20) / 20, 0.05, 6);
  const key = String(a);
  if (curveCache.has(key)) return curveCache.get(key);
  const n = 2048;
  const curve = new Float32Array(n);
  const k = 1 + a * 3.2;
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * k) / norm;
  }
  curveCache.set(key, curve);
  return curve;
}

function makeDrive(ctx, amount) {
  const shaper = ctx.createWaveShaper();
  shaper.curve = driveCurve(amount);
  shaper.oversample = '2x';
  return shaper;
}

function makePanner(ctx, pan) {
  if (!pan) return null;
  try {
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    return p;
  } catch { return null; }
}

function connectSerial(ctx, input, specs, output) {
  let node = input;
  for (const b of specs || []) {
    if (!b || !b.type) continue;
    const f = ctx.createBiquadFilter();
    f.type = b.type;
    if (b.freq != null) f.frequency.value = clamp(b.freq, 20, 18500);
    if (b.q != null) f.Q.value = clamp(b.q, 0.0001, 30);
    if (b.gain != null) f.gain.value = clamp(b.gain, -24, 24);
    node.connect(f);
    node = f;
  }
  node.connect(output);
  return node;
}

/* ------------------------------------------------------------------ */
/* Control mapping                                                     */
/* ------------------------------------------------------------------ */

export function resolveControlTimes(patch, controls) {
  const c = controls || {};
  const amp = patch.amp || { a: 0.01, d: 0.3, s: 0.7, r: 0.25 };
  const attackCtl = clamp(c.attack ?? 35, 0, 100);
  const releaseCtl = clamp(c.release ?? 40, 0, 100);
  const toneCtl = clamp(c.tone ?? 50, 0, 100);
  const glideCtl = clamp(c.glide ?? 0, 0, 100);
  const attack = clamp((amp.a || 0.01) * Math.pow(2, (attackCtl - 35) / 20), 0.001, 6);
  const release = clamp((amp.r || 0.25) * Math.pow(2, (releaseCtl - 40) / 22), 0.02, 10);
  const toneMul = Math.pow(2, ((toneCtl - 50) / 50) * 2);
  const glide = glideCtl > 0 ? (glideCtl / 100) * 0.55 : 0;
  return { attack, release, toneMul, glide, amp };
}

function velocityGain(velocity) {
  let v = Number(velocity);
  if (!Number.isFinite(v)) v = 0.85;
  if (v > 1.5) v /= 127;
  v = clamp01(v);
  if (v <= 0) return 0;
  return 0.16 + 0.84 * Math.pow(v, 1.25);
}

/* ------------------------------------------------------------------ */
/* Core voice: melodic / harmonic instrument                           */
/* ------------------------------------------------------------------ */

function scheduleSynthNote(ctx, dest, instrument, midi, velocity, when, duration, controls, opts = {}) {
  const patch = instrument.patch;
  const ctl = resolveControlTimes(patch, controls);
  const amp = ctl.amp;
  const t0 = Math.max(Number(when) || 0, ctx.currentTime || 0);
  const note = Number(midi) || 0;
  const vel = velocityGain(velocity);
  const root = ctx.createGain(); // note output level (patch.level)
  root.gain.value = clamp(patch.level ?? 0.5, 0.02, 2.5) * 0.62;
  root.connect(dest);
  if (vel <= 0) {
    return { kind: 'instrument', release() {}, stop() { try { root.disconnect(); } catch { /* noop */ } }, cancel() {}, released: true };
  }

  const sources = [];
  const settings = patch.filter || { type: 'lowpass', cutoff: 3200, q: 1, env: 0, a: 0.002, d: 0.2, keytrack: 0.3 };
  const octave = Number(patch.octave) || 0;
  const baseMidi = note + octave * 12;
  const freq = midiToHz(baseMidi);
  const prevMidi = Number.isFinite(Number(opts.glideFromMidi)) ? Number(opts.glideFromMidi) + octave * 12 : null;
  const glide = prevMidi != null && ctl.glide > 0 ? ctl.glide : 0;
  const prevFreq = prevMidi != null ? midiToHz(prevMidi) : freq;
  const pEnv = patch.pitchEnv || null;
  const pitchEnvAmt = pEnv && Math.abs(pEnv.amt || 0) > 0.01 ? clamp(pEnv.amt, -48, 48) : 0;
  const pitchEnvTime = pEnv ? clamp(pEnv.time ?? 0.08, 0.004, 3) : 0.05;

  /** Schedule oscillator frequency including glide / pitch envelope. */
  const scheduleFreq = (param, targetHz) => {
    const lo = clamp(targetHz, 4, 19000);
    if (pitchEnvAmt) {
      const startHz = clamp(targetHz * Math.pow(2, pitchEnvAmt / 12), 4, 19500);
      param.setValueAtTime(startHz, t0);
      param.exponentialRampToValueAtTime(lo, t0 + pitchEnvTime);
      if (glide > 0 && prevFreq !== freq) {
        const prevRatio = prevFreq / freq;
        if (Math.abs(prevRatio - 1) > 0.002) {
          // Small extra glide tail from previous note into the corrected pitch.
          param.setValueAtTime(lo * prevRatio, t0);
          param.cancelScheduledValues(t0 + 0.001);
          param.setValueAtTime(startHz, t0 + 0.001);
          param.exponentialRampToValueAtTime(lo, t0 + pitchEnvTime);
        }
      }
    } else if (glide > 0 && Math.abs(prevFreq - freq) > 0.01) {
      const startHz = clamp(targetHz * (prevFreq / freq), 4, 19500);
      param.setValueAtTime(startHz, t0);
      param.exponentialRampToValueAtTime(lo, t0 + glide);
    } else {
      param.setValueAtTime(lo, t0);
    }
  };

  // --- Mix bus, filter, amp envelope, drive, body -----------------
  const mix = ctx.createGain();
  mix.gain.value = 1;
  const filter = ctx.createBiquadFilter();
  const ftype = ['lowpass', 'highpass', 'bandpass', 'notch', 'allpass', 'peaking', 'lowshelf', 'highshelf'].includes(settings.type) ? settings.type : 'lowpass';
  filter.type = ftype;
  filter.Q.value = clamp(settings.q ?? 1, 0.0001, 30);
  const keytrack = clamp(settings.keytrack ?? 0.3, -0.5, 2);
  const baseCut = clamp((settings.cutoff ?? 3200) * ctl.toneMul * Math.pow(2, (keytrack * (note - 60)) / 12), 30, 18500);
  const envSemis = clamp(settings.env ?? 0, 0, 72);
  const peakCut = clamp(baseCut * Math.pow(2, envSemis / 12), 30, 19200);
  const fA = clamp(settings.a ?? 0.002, 0.001, 4);
  const fD = clamp(settings.d ?? 0.25, 0.01, 8);
  filter.frequency.setValueAtTime(baseCut, t0);
  if (envSemis > 0.2) {
    const susCut = baseCut * Math.pow(peakCut / baseCut, 0.22);
    try {
      filter.frequency.linearRampToValueAtTime(peakCut, t0 + fA);
      filter.frequency.setTargetAtTime(susCut, t0 + fA, Math.max(0.015, fD / 2.8));
    } catch { /* leave static */ }
  }
  mix.connect(filter);

  const ampGain = ctx.createGain();
  const peak = 1;
  const sustain = Math.max(0.0001, clamp(amp.s ?? 0.7, 0.0001, 1) * peak);
  const attack = ctl.attack;
  const decay = clamp(amp.d ?? 0.25, 0.015, 9);
  try {
    ampGain.gain.setValueAtTime(0.0001, t0);
    ampGain.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    ampGain.gain.exponentialRampToValueAtTime(sustain, t0 + attack + decay);
  } catch {
    ampGain.gain.setValueAtTime(peak, t0);
  }
  filter.connect(ampGain);

  let tail = ampGain;
  const dynDrive = (Number(patch.drive) || 0) + (opts.liveDrive || 0);
  if (dynDrive > 0.01) {
    const shaper = makeDrive(ctx, dynDrive);
    tail.connect(shaper);
    tail = shaper;
  }
  const lastBody = connectSerial(ctx, tail, patch.body, root);

  // --- Shared vibrato LFO -----------------------------------------
  const vib = patch.vib;
  const vibNodes = [];
  let lfoGain = null;
  if (vib && vib.depth > 0.1 && vib.rate > 0) {
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = clamp(vib.rate, 0.1, 14);
    lfoGain = ctx.createGain();
    const depth = clamp(vib.depth, 0, 100);
    const dl = Math.max(0, Number(vib.delay) || 0);
    const fd = Math.max(0.01, Number(vib.fade) || 0.2);
    try {
      lfoGain.gain.setValueAtTime(0, t0);
      lfoGain.gain.setValueAtTime(0, t0 + dl);
      lfoGain.gain.linearRampToValueAtTime(depth, t0 + dl + fd);
    } catch { lfoGain.gain.value = depth; }
    lfo.connect(lfoGain);
    lfo.start(t0);
    sources.push(lfo);
    vibNodes.push(lfo);
  }

  const connectVib = (osc) => {
    if (lfoGain) { try { lfoGain.connect(osc.detune); } catch { /* noop */ } }
  };

  // --- Layers ------------------------------------------------------
  const layers = Array.isArray(patch.layers) ? patch.layers : [];
  let gainSum = 0;
  for (const l of layers) {
    const g = Math.abs(Number(l.gain) || 0);
    if (l.type === 'noise' && l.mode === 'transient') continue;
    gainSum += g;
  }
  const layerNorm = 1 / Math.max(1, gainSum * 0.72);
  let usedPrimary = false;

  for (const layer of layers) {
    if (!layer) continue;
    const type = layer.type || 'osc';
    if (type === 'noise') {
      const buf = getNoiseBuffer(ctx, layer.color || 'white');
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = layer.mode !== 'transient';
      let node = src;
      if (layer.hp) {
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = clamp(layer.hp, 20, 18000); hp.Q.value = 0.7;
        node.connect(hp); node = hp;
      }
      if (layer.lp) {
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = clamp(layer.lp * Math.min(1.6, ctl.toneMul), 30, 19000); lp.Q.value = 0.7;
        node.connect(lp); node = lp;
      }
      const ng = ctx.createGain();
      const baseGain = clamp(layer.gain ?? 0.08, 0, 2) * layerNorm;
      if (layer.mode === 'transient') {
        const dec = clamp(layer.decay ?? 0.02, 0.004, 4);
        try {
          ng.gain.setValueAtTime(0.0001, t0);
          ng.gain.exponentialRampToValueAtTime(Math.max(0.0002, baseGain), t0 + 0.0015);
          ng.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
        } catch { ng.gain.value = baseGain; }
        src.start(t0);
        try { src.stop(t0 + dec + 0.02); src._stopAt = t0 + dec + 0.02; } catch { /* noop */ }
        node.connect(ng);
        const pn = makePanner(ctx, layer.pan || 0);
        if (pn) { ng.connect(pn); pn.connect(mix); } else ng.connect(mix);
        sources.push(src);
      } else {
        ng.gain.value = baseGain;
        src.start(t0);
        node.connect(ng);
        const pn = makePanner(ctx, layer.pan || 0);
        if (pn) { ng.connect(pn); pn.connect(mix); } else ng.connect(mix);
        sources.push(src);
        if (!usedPrimary) { src._primary = true; usedPrimary = true; }
      }
      continue;
    }

    // Oscillator / FM layer
    const carrier = ctx.createOscillator();
    const freqMul = Number(layer.ratio) || 1;
    const targetHz = freq * freqMul;
    const wave = layer.wave || 'sine';
    if (wave === 'custom' && Array.isArray(layer.harmonics) && layer.harmonics.length) {
      try {
        const n = Math.min(48, layer.harmonics.length);
        const real = new Float32Array(n + 1);
        const imag = new Float32Array(n + 1);
        for (let i = 0; i < n; i++) imag[i + 1] = clamp(layer.harmonics[i], -4, 4);
        const pw = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
        carrier.setPeriodicWave(pw);
      } catch { carrier.type = 'sawtooth'; }
    } else {
      carrier.type = ['sine', 'square', 'sawtooth', 'triangle'].includes(wave) ? wave : 'sine';
    }
    scheduleFreq(carrier.frequency, targetHz);
    carrier.detune.value = clamp(layer.detune || 0, -4800, 4800);
    connectVib(carrier);

    const lg = ctx.createGain();
    lg.gain.value = clamp(layer.gain ?? 0.4, 0, 3) * layerNorm;
    const pn = makePanner(ctx, layer.pan || 0);
    carrier.connect(lg);
    if (pn) { lg.connect(pn); pn.connect(mix); } else lg.connect(mix);
    carrier.start(t0);
    sources.push(carrier);

    let mod = null;
    if (type === 'fm') {
      try {
        const modRatio = clamp(layer.modRatio ?? 2, 0.01, 32);
        mod = ctx.createOscillator();
        mod.type = 'sine';
        scheduleFreq(mod.frequency, targetHz * modRatio);
        mod.detune.value = clamp(layer.detune || 0, -4800, 4800);
        const mg = ctx.createGain();
        const idx = clamp(layer.index ?? 1.5, 0, 60);
        const dec = clamp(layer.decay ?? 0.25, 0.005, 8);
        const dev = idx * Math.max(10, targetHz * modRatio);
        try {
          mg.gain.setValueAtTime(Math.max(0.001, dev), t0);
          mg.gain.exponentialRampToValueAtTime(Math.max(0.001, dev * 0.06), t0 + dec);
        } catch { mg.gain.value = dev; }
        mod.connect(mg);
        mg.connect(carrier.frequency);
        mod.start(t0);
        sources.push(mod);
      } catch { mod = null; }
    }
    if (!usedPrimary) { carrier._primary = true; usedPrimary = true; }
  }

  // Every instrument needs at least one sounding source.
  if (!sources.some((s) => typeof s.frequency !== 'undefined')) {
    const fallback = ctx.createOscillator();
    fallback.type = 'triangle';
    fallback.frequency.value = freq;
    const fg = ctx.createGain(); fg.gain.value = 0.3;
    fallback.connect(fg); fg.connect(mix);
    fallback.start(t0);
    sources.push(fallback);
  }

  // Release envelope time from the patch/controls (amp release).
  return attachSynthHandle({ ctx, root, sources, ampGain, releaseTime: ctl.release, t0, duration, opts, filter, lastBody, mix });
}

function attachSynthHandle({ ctx, root, sources, ampGain, releaseTime, t0, duration, opts, filter, lastBody, mix }) {
  let released = false;
  let stopped = false;
  const cleanup = () => {
    try { root.disconnect(); } catch { /* noop */ }
    try { filter.disconnect(); } catch { /* noop */ }
    try { mix.disconnect(); } catch { /* noop */ }
    try { lastBody?.disconnect?.(); } catch { /* noop */ }
  };
  const stopSources = (when) => {
    for (const s of sources) {
      if (!s || typeof s.stop !== 'function') continue;
      try { s.stop(when); s._stopAt = when; } catch { /* already stopped */ }
    }
  };
  // Cleanup hook on whichever source ends last.
  let hookSet = false;
  const primary = sources.find((s) => s && s._primary) || sources[0];
  if (primary) {
    try {
      primary.onended = () => { if (!hookSet) { hookSet = true; cleanup(); } };
    } catch { /* noop */ }
  }
  const handle = {
    kind: 'instrument',
    release(when) {
      if (released || stopped) return;
      released = true;
      const now = ctx.currentTime || 0;
      const tRel = Math.max(t0, Number.isFinite(Number(when)) ? Number(when) : now);
      try {
        const g = ampGain.gain;
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(tRel);
        else { g.cancelScheduledValues(tRel); g.setValueAtTime(Math.max(0.0001, g.value), tRel); }
        g.exponentialRampToValueAtTime(0.0001, tRel + releaseTime);
        g.setValueAtTime(0, tRel + releaseTime + 0.002);
      } catch { /* ignore */ }
      stopSources(tRel + releaseTime + 0.035);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      const now = ctx.currentTime || 0;
      try {
        ampGain.gain.cancelScheduledValues(now);
        ampGain.gain.setValueAtTime(0, now);
      } catch { /* noop */ }
      stopSources(now + 0.015);
      if (typeof setTimeout === 'function' && !opts.offline) setTimeout(cleanup, 70);
      else cleanup();
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      stopSources(t0);
      cleanup();
    },
    get released() { return released; },
  };
  if (Number.isFinite(Number(duration)) && Number(duration) > 0) {
    handle.release(t0 + Number(duration));
  }
  return handle;
}

/* ------------------------------------------------------------------ */
/* Drum kit voices (one-shot, 16 pads)                                 */
/* ------------------------------------------------------------------ */

function scheduleDrumNote(ctx, dest, instrument, midi, velocity, when, controls, opts = {}) {
  const patch = instrument.patch || {};
  const pads = patch.pads || {};
  const note = clamp(Math.round(Number(midi) || 36), 36, 51);
  const pad = pads[note] || pads[36];
  const t0 = Math.max(Number(when) || 0, ctx.currentTime || 0);
  const root = ctx.createGain();
  root.connect(dest);
  root.gain.value = clamp(patch.level ?? 1, 0.1, 2) * 0.66;
  if (!pad) {
    try { root.disconnect(); } catch { /* noop */ }
    return { kind: 'drum', release() {}, stop() {}, cancel() {}, released: true };
  }
  const rawVel = Number(velocity);
  if (Number.isFinite(rawVel) && rawVel <= 0) {
    try { root.disconnect(); } catch { /* noop */ }
    return { kind: 'drum', release() {}, stop() {}, cancel() {}, released: true };
  }
  const vel = velocityGain(velocity);
  const c = controls || {};
  const toneMul = Math.pow(2, ((clamp(c.tone ?? 50, 0, 100) - 50) / 50) * 1.5);
  const decayMul = Math.pow(2, ((clamp(c.release ?? 40, 0, 100) - 40) / 95));
  const sources = [];
  const nodes = [];
  const bus = ctx.createGain();
  bus.gain.value = 1;
  const driveAmt = clamp(pad.drive ?? 0, 0, 5);
  if (driveAmt > 0.05) {
    const shaper = makeDrive(ctx, driveAmt);
    bus.connect(shaper); shaper.connect(root); nodes.push(shaper);
  } else {
    bus.connect(root);
  }
  nodes.push(bus, root);

  const addOsc = (type, f0, f1, pitchTime, peak, decay, o = {}) => {
    const at = t0 + (o.delay || 0);
    const osc = ctx.createOscillator();
    osc.type = o.wave || type;
    const a = clamp(f0, 12, 18000);
    try {
      osc.frequency.setValueAtTime(a, at);
      const target = f1 != null ? clamp(f1, 8, 18000) : null;
      if (o.freqEnd != null) {
        if (target != null) osc.frequency.exponentialRampToValueAtTime(target, at + clamp(pitchTime || 0.05, 0.005, 2));
        osc.frequency.exponentialRampToValueAtTime(clamp(o.freqEnd, 8, 18000), at + Math.max(0.02, decay));
      } else if (target != null && Math.abs(target - a) > 0.01) {
        osc.frequency.exponentialRampToValueAtTime(target, at + clamp(pitchTime || 0.05, 0.005, 2));
      }
    } catch { /* keep base frequency */ }
    if (o.detune) osc.detune.value = clamp(o.detune, -4800, 4800);
    const g = ctx.createGain();
    const att = clamp(o.attack ?? 0.002, 0.0005, 0.2);
    const dec = Math.max(att + 0.008, decay);
    try {
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + att);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dec);
    } catch { g.gain.value = peak; }
    osc.connect(g); g.connect(bus);
    try { osc.start(at); } catch { /* noop */ }
    try { osc.stop(at + dec + 0.03); osc._stopAt = at + dec + 0.03; } catch { /* noop */ }
    sources.push(osc); nodes.push(g);
    return { osc, gain: g, stopAt: at + dec + 0.03 };
  };

  const addNoise = (o = {}) => {
    const at = t0 + (o.delay || 0);
    const buf = getNoiseBuffer(ctx, o.color || 'white');
    if (!buf) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    let node = src;
    const filters = o.filters || [];
    for (const f of filters) {
      if (!f) continue;
      const bq = ctx.createBiquadFilter();
      bq.type = f.type || 'highpass';
      bq.frequency.value = clamp(f.freq, 20, 18500);
      bq.Q.value = clamp(f.q ?? 0.8, 0.0001, 30);
      if (f.gain != null) bq.gain.value = clamp(f.gain, -20, 24);
      node.connect(bq); node = bq; nodes.push(bq);
    }
    const g = ctx.createGain();
    const att = clamp(o.attack ?? 0.002, 0.0005, 0.2);
    const dec = Math.max(att + 0.006, o.decay);
    try {
      g.gain.setValueAtTime(0.0001, at);
      if (o.bursts && o.bursts.length) {
        for (const b of o.bursts) {
          const bt = at + b.delay;
          g.gain.setValueAtTime(0.0001, bt);
          g.gain.exponentialRampToValueAtTime(Math.max(0.0002, b.peak), bt + 0.0012);
          g.gain.exponentialRampToValueAtTime(0.035, bt + b.len);
        }
        g.gain.setValueAtTime(0.0001, at + o.bursts[o.bursts.length - 1].delay + o.bursts[o.bursts.length - 1].len + 0.001);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.peak), at + dec - Math.max(0.012, o.tail || 0.03));
        g.gain.exponentialRampToValueAtTime(0.0001, at + dec);
      } else {
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.peak), at + att);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dec);
      }
    } catch { g.gain.value = o.peak; }
    node.connect(g);
    if (o.out) g.connect(o.out); else g.connect(bus);
    const end = at + dec + 0.04;
    try { src.start(at, Math.random() * 1.2); } catch { try { src.start(at); } catch { /* noop */ } }
    try { src.stop(end); src._stopAt = end; } catch { /* noop */ }
    sources.push(src); nodes.push(g);
    return { src, gain: g, stopAt: end };
  };

  const v = vel;
  const decayFactor = decayMul;
  const voice = pad.voice || 'perc';

  if (voice === 'kick') {
    const f0 = clamp(pad.f0 ?? 48, 28, 130);
    const dec = clamp((pad.decay ?? 0.38) * decayFactor, 0.1, 3.5);
    const pt = clamp(pad.pitch ?? 0.055, 0.015, 0.4);
    const click = clamp(pad.click ?? 0.16, 0, 1);
    const k = addOsc('sine', f0 * 3.1, f0 * 0.95, pt, 1.0 * v, dec, { freqEnd: f0 * 0.62, attack: 0.002 });
    addOsc('triangle', f0 * 4.4, f0 * 1.1, pt * 0.55, 0.16 * v, dec * 0.55);
    if (click > 0.001) {
      addNoise({ decay: 0.02, peak: 0.6 * click * v, filters: [{ type: 'highpass', freq: clamp(1500 * toneMul, 600, 8000) }] });
      addOsc('triangle', 1700, 140, 0.022, 0.26 * click * v, 0.03);
    }
    if (k._stopAt == null) { /* noop */ }
  } else if (voice === 'snare') {
    const tone = clamp(pad.tone ?? 190, 90, 420);
    const dec = clamp((pad.decay ?? 0.17) * decayFactor, 0.05, 2.2);
    const body = clamp(pad.body ?? 0.62, 0.1, 1.3);
    const noiseF = clamp((pad.noise ?? 1500) * Math.sqrt(toneMul), 500, 7000);
    const drive = clamp(pad.drive ?? 0.15, 0, 3);
    addOsc('triangle', tone * 1.04, tone * 0.72, 0.045, body * 0.62 * v, 0.115 * Math.sqrt(decayFactor));
    addOsc('sine', tone * 1.62, tone * 1.05, 0.03, body * 0.28 * v, 0.085 * Math.sqrt(decayFactor));
    addNoise({
      decay: dec, peak: 0.9 * v, filters: [
        { type: 'highpass', freq: clamp(380 * Math.sqrt(toneMul), 180, 4000), q: 0.7 },
        { type: 'peaking', freq: noiseF, gain: 5 + drive * 5, q: 0.9 },
        { type: 'lowpass', freq: clamp(9600 * toneMul, 2200, 16000), q: 0.6 },
      ],
    });
  } else if (voice === 'clap') {
    const freq = clamp((pad.freq ?? 1250) * Math.sqrt(toneMul), 500, 6000);
    const dec = clamp((pad.decay ?? 0.16) * decayFactor, 0.07, 1.5);
    addNoise({
      decay: dec, peak: 0.82 * v, tail: 0.035,
      bursts: [
        { delay: 0.0, len: 0.012, peak: 0.5 * v },
        { delay: 0.011, len: 0.011, peak: 0.58 * v },
        { delay: 0.022, len: 0.013, peak: 0.7 * v },
      ],
      filters: [
        { type: 'highpass', freq: clamp(freq * 0.45, 220, 3800), q: 0.7 },
        { type: 'bandpass', freq, q: 1.15 },
        { type: 'highshelf', freq: 5200, gain: 3.5 },
      ],
    });
  } else if (voice === 'tom') {
    const f0 = clamp(pad.f0 ?? 100, 38, 380);
    const dec = clamp((pad.decay ?? 0.34) * decayFactor, 0.1, 2.8);
    addOsc('sine', f0 * 1.85, f0, 0.055, 0.95 * v, dec, { freqEnd: f0 * 0.82 });
    addOsc('triangle', f0 * 2.12, f0 * 1.02, 0.04, 0.24 * v, dec * 0.72);
    addNoise({ decay: 0.024, peak: 0.28 * v, filters: [{ type: 'bandpass', freq: clamp(1700 * toneMul, 400, 6000), q: 0.9 }] });
  } else if (voice === 'hat') {
    const base = clamp(pad.base ?? 205, 120, 620);
    const hp = clamp((pad.hp ?? 7200) * Math.sqrt(toneMul), 2200, 14000);
    const dec = clamp(pad.decay ?? 0.06, 0.012, 1.6);
    const band = clamp((pad.band ?? 9800) * Math.sqrt(toneMul), 3000, 15500);
    const env = ctx.createGain();
    try {
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.95 * v, t0 + 0.0018);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.012, dec));
    } catch { env.gain.value = 0.6; }
    const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = hp; hpf.Q.value = 0.75;
    const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = band; pk.Q.value = 1.1; pk.gain.value = 4.5;
    const metalMix = ctx.createGain(); metalMix.gain.value = 0.46;
    const ratios = [2, 3.01, 4.17, 5.43, 6.79, 8.21, 9.31];
    const mAmt = clamp(pad.metal ?? 0.22, 0, 1);
    ratios.forEach((r, i) => {
      const o = ctx.createOscillator(); o.type = 'square';
      o.frequency.value = base * r * (1 + (i % 2 ? 0.007 : -0.004));
      const og = ctx.createGain(); og.gain.value = (0.1 + mAmt * 0.5) / (1 + i * 0.24);
      o.connect(og); og.connect(metalMix);
      try { o.start(t0); o.stop(t0 + dec + 0.04); } catch { /* noop */ }
      sources.push(o); nodes.push(og);
    });
    const nb = ctx.createBufferSource(); nb.buffer = getNoiseBuffer(ctx, 'white'); nb.loop = true;
    const ng = ctx.createGain(); ng.gain.value = 0.55;
    nb.connect(ng); ng.connect(metalMix);
    try { nb.start(t0); nb.stop(t0 + dec + 0.04); } catch { /* noop */ }
    sources.push(nb);
    metalMix.connect(hpf); hpf.connect(pk); pk.connect(env); env.connect(bus);
    nodes.push(env, hpf, pk, metalMix, ng);
  } else if (voice === 'crash') {
    const dec = clamp((pad.decay ?? 1.45) * decayFactor, 0.35, 4.5);
    const hp = clamp((pad.hp ?? 3800) * Math.sqrt(toneMul), 1800, 11000);
    addNoise({
      decay: dec, peak: 0.56 * v, attack: 0.004,
      filters: [
        { type: 'highpass', freq: hp, q: 0.7 },
        { type: 'peaking', freq: 6200, gain: 4, q: 0.9 },
        { type: 'highshelf', freq: 9000, gain: 3 },
      ],
    });
    addNoise({
      decay: dec * 1.25, peak: 0.2 * v, attack: 0.006, color: 'pink',
      filters: [{ type: 'bandpass', freq: clamp(hp * 0.72, 1400, 8500), q: 0.55 }],
    });
    addNoise({ decay: 0.09, peak: 0.22 * v, filters: [{ type: 'bandpass', freq: clamp(hp * 1.2, 2500, 9000), q: 1.6 }] });
  } else if (voice === 'ride') {
    const dec = clamp((pad.decay ?? 0.95) * decayFactor, 0.25, 3.4);
    const center = clamp((pad.freq ?? 5200) * Math.sqrt(toneMul), 2500, 11000);
    const env = ctx.createGain();
    try {
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.62 * v, t0 + 0.003);
      env.gain.exponentialRampToValueAtTime(0.12 * v, t0 + dec * 0.35);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
    } catch { env.gain.value = 0.4; }
    const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = clamp(center * 0.55, 2200, 7000); hpf.Q.value = 0.7;
    const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = center; pk.Q.value = 1.5; pk.gain.value = 5;
    const mix = ctx.createGain(); mix.gain.value = 0.6;
    [1.42, 2.05, 2.86, 3.71, 4.48, 5.37, 6.18].forEach((r, i) => {
      const o = ctx.createOscillator(); o.type = 'square';
      o.frequency.value = clamp(320 * r * (1 + (i % 2 ? 0.008 : -0.003)), 400, 9000);
      const og = ctx.createGain(); og.gain.value = 0.14 / (1 + i * 0.2);
      o.connect(og); og.connect(mix);
      try { o.start(t0); o.stop(t0 + dec + 0.04); } catch { /* noop */ }
      sources.push(o); nodes.push(og);
    });
    const nb = ctx.createBufferSource(); nb.buffer = getNoiseBuffer(ctx, 'white'); nb.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = center; bp.Q.value = 2.2;
    const ng = ctx.createGain(); ng.gain.value = 0.42 + (pad.noise ?? 0.2);
    nb.connect(bp); bp.connect(ng); ng.connect(mix);
    try { nb.start(t0); nb.stop(t0 + dec + 0.04); } catch { /* noop */ }
    sources.push(nb);
    mix.connect(hpf); hpf.connect(pk); pk.connect(env); env.connect(bus);
    nodes.push(env, hpf, pk, mix, bp, ng);
    addOsc('sine', center * 0.62, center * 0.6, 0.01, 0.24 * v, 0.16);
  } else if (voice === 'shaker') {
    const freq = clamp((pad.freq ?? 7200) * Math.sqrt(toneMul), 2200, 13000);
    const dec = clamp((pad.decay ?? 0.075) * decayFactor, 0.03, 0.6);
    const filters = [
      { type: 'highpass', freq: clamp(freq * 0.48, 1800, 8000), q: 0.7 },
      { type: 'bandpass', freq, q: 1.35 },
    ];
    addNoise({ decay: Math.max(0.04, dec), peak: 0.58 * v, attack: 0.006, filters });
    addNoise({ decay: Math.max(0.04, dec * 1.1), peak: 0.36 * v, attack: 0.004, delay: 0.019 + dec * 0.15, filters });
  } else if (voice === 'conga') {
    const f0 = clamp(pad.f0 ?? 250, 80, 520);
    const dec = clamp((pad.decay ?? 0.26) * decayFactor, 0.07, 2);
    addOsc('sine', f0 * 1.52, f0, 0.032, 0.92 * v, dec, { freqEnd: f0 * 0.86 });
    addOsc('triangle', f0 * 2.02, f0 * 1.0, 0.02, 0.24 * v, dec * 0.55);
    addNoise({ decay: 0.02, peak: 0.3 * v, filters: [{ type: 'bandpass', freq: clamp(1750 * toneMul, 600, 6000), q: 1.3 }] });
  } else if (voice === 'cowbell') {
    const freq = clamp((pad.freq ?? 560) * Math.sqrt(toneMul), 280, 1400);
    const dec = clamp((pad.decay ?? 0.26) * decayFactor, 0.06, 1.8);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = clamp(freq * 3.95, 1200, 5200); bp.Q.value = 1.7;
    const env = ctx.createGain();
    try {
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(0.72 * v, t0 + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dec);
    } catch { env.gain.value = 0.5; }
    [1, 1.48].forEach((r, i) => {
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = freq * r;
      const g = ctx.createGain(); g.gain.value = i ? 0.62 : 0.55;
      o.connect(g); g.connect(bp);
      try { o.start(t0); o.stop(t0 + dec + 0.04); } catch { /* noop */ }
      sources.push(o); nodes.push(g);
    });
    bp.connect(env); env.connect(bus); nodes.push(bp, env);
  } else if (voice === 'rim') {
    const freq = clamp((pad.freq ?? 1720) * Math.sqrt(toneMul), 500, 4800);
    const dec = clamp((pad.decay ?? 0.022) * decayFactor, 0.01, 0.4);
    addOsc('triangle', freq, freq * 0.93, 0.008, 0.62 * v, Math.max(0.032, dec));
    addOsc('square', freq * 1.51, freq * 1.48, 0.006, 0.28 * v, 0.026);
    addNoise({ decay: 0.018, peak: 0.42 * v, filters: [{ type: 'bandpass', freq: clamp(freq * 1.6, 1000, 7000), q: 1.2 }, { type: 'highpass', freq: 900, q: 0.7 }] });
  } else {
    // Generic percussive click
    const freq = clamp(pad.freq ?? 1200, 200, 6000);
    addOsc('sine', freq * 1.2, freq * 0.8, 0.03, 0.7 * v, clamp((pad.decay ?? 0.08) * decayFactor, 0.04, 1.5));
    addNoise({ decay: 0.03, peak: 0.35 * v, filters: [{ type: 'bandpass', freq, q: 1.1 }] });
  }

  const cleanup = () => {
    for (const n of nodes) { try { n.disconnect(); } catch { /* noop */ } }
  };
  const stopAllAt = (when) => {
    for (const s of sources) {
      try { s.stop(when); } catch { /* noop */ }
    }
  };
  const primary = sources[0];
  if (primary) { try { primary.onended = cleanup; } catch { /* noop */ } }
  let stopped = false;
  return {
    kind: 'drum',
    release() { /* one-shot voices ignore duration */ },
    stop() {
      if (stopped) return;
      stopped = true;
      const now = ctx.currentTime || 0;
      try { root.gain.cancelScheduledValues(now); root.gain.setValueAtTime(0, now); } catch { /* noop */ }
      stopAllAt(now + 0.015);
      if (typeof setTimeout === 'function' && !opts.offline) setTimeout(cleanup, 60);
      else cleanup();
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      stopAllAt(t0);
      cleanup();
    },
    released: true,
  };
}

/* ------------------------------------------------------------------ */
/* Public entry                                                        */
/* ------------------------------------------------------------------ */

/**
 * Schedule one instrument note.
 * @param {BaseAudioContext} ctx live AudioContext or OfflineAudioContext
 * @param {AudioNode} dest destination node
 * @param {object|string} instrument catalog instrument (or id)
 * @param {number} midi MIDI note number
 * @param {number} velocity 0..1 (or 0..127)
 * @param {number} when AudioContext time in seconds
 * @param {number|null} duration seconds until auto-release (null = hold until handle.release)
 * @param {object} controls { attack, release, tone, glide } 0..100
 * @param {object} opts { glideFromMidi, offline }
 */
export function scheduleInstrumentNote(ctx, dest, instrument, midi, velocity = 0.85, when = 0, duration = null, controls = null, opts = {}) {
  const ins = typeof instrument === 'string' ? getInstrument(instrument) : (instrument && instrument.patch ? instrument : getInstrument(DEFAULT_INSTRUMENT_ID));
  const ctrl = controls || ins.controls || {};
  if (ins.engine === 'drum') {
    return scheduleDrumNote(ctx, dest, ins, midi, velocity, when, ctrl, opts);
  }
  if (ins.engine === 'sf2') {
    const assetId = ins.sf2?.assetId;
    if (!assetId || !isSoundfontReady(assetId)) {
      throw new Error(`SoundFont for “${ins.name}” is still loading — try again in a moment.`);
    }
    return scheduleSoundfontNote(ctx, dest, ins, midi, velocity, when, duration, ctrl, opts);
  }
  return scheduleSynthNote(ctx, dest, ins, midi, velocity, when, duration, ctrl, opts);
}

/** Peak level helper used by tests / UI meters: max absolute sample of a blob-like AudioBuffer. */
export function instrumentIsDrum(instrument) {
  const ins = typeof instrument === 'string' ? getInstrument(instrument) : instrument;
  return ins?.engine === 'drum';
}

