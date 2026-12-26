/**
 * Virtual-instrument patch builders.
 *
 * Every patch is plain JSON describing a real subtractive / FM / additive / noise
 * Web Audio voice. `instruments.js` turns a patch into oscillator, noise, filter,
 * envelope and body nodes both for live playback and offline mixdown.
 */

export const clampPatch = (v, a, b, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
};

const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

/** Harmonic sine-partial amplitudes for additive / piano / organ voices. */
export function harmSeries(n = 8, slope = 1.4, odd = 1, tilt = 0) {
  const arr = [];
  for (let k = 1; k <= n; k++) {
    const oddW = k % 2 === 1 ? 1 : odd;
    const roll = tilt ? Math.exp(-(k - 1) * tilt) : 1;
    arr.push(Math.round(oddW * roll / Math.pow(k, slope) * 10000) / 10000);
  }
  return arr;
}

const ampOf = (o, defaults) => {
  const a = { ...defaults, ...(o.amp || {}) };
  return {
    a: r3(clampPatch(a.a ?? o.a, 0.001, 4, defaults.a)),
    d: r3(clampPatch(a.d ?? o.d, 0.01, 8, defaults.d)),
    s: r3(clampPatch(a.s ?? o.s, 0, 1, defaults.s)),
    r: r3(clampPatch(a.r ?? o.r, 0.01, 6, defaults.r)),
  };
};

const filterOf = (o, defaults) => {
  const f = { ...defaults, ...(o.filter || {}) };
  return {
    type: f.type || 'lowpass',
    cutoff: Math.round(clampPatch(f.cutoff ?? o.cutoff, 40, 19000, defaults.cutoff)),
    q: r3(clampPatch(f.q ?? o.q, 0.05, 22, defaults.q)),
    env: Math.round(clampPatch(f.env ?? o.env, 0, 60, defaults.env)),
    a: r3(clampPatch(f.a ?? 0.002, 0.001, 4, 0.002)),
    d: r3(clampPatch(f.d ?? o.fenvD, 0.01, 8, defaults.d)),
    keytrack: r3(clampPatch(f.keytrack ?? o.keytrack, 0, 1.5, defaults.keytrack)),
  };
};

const vibOf = (o) => {
  const v = o.vib;
  if (!v) return null;
  return {
    rate: r3(clampPatch(v.rate, 0.1, 14, 5.2)),
    depth: r3(clampPatch(v.depth, 0, 80, 8)),
    delay: r3(clampPatch(v.delay ?? 0.12, 0, 3, 0.12)),
    fade: r3(clampPatch(v.fade ?? 0.25, 0.01, 3, 0.25)),
  };
};

/** Core subtractive / FM / additive builder. */
export function synthPatch(o = {}) {
  // Builders like pianoPatch / organPatch / stringPatch hand over a complete
  // custom layer stack. Honor it instead of replacing it with the default
  // oscillator stack, while still appending shared noise / extra layers.
  const customLayers = Array.isArray(o.layers) && o.layers.length > 0;
  const layers = customLayers
    ? o.layers.filter((l) => l && typeof l === 'object').map((l) => ({ ...l }))
    : [];
  if (!customLayers) {
    const uni = Math.max(1, Math.min(9, Math.round(o.unison || 1)));
    const spread = Number(o.spread) || 0;
    const width = o.width ?? 0.45;
    for (let i = 0; i < uni; i++) {
      const pos = uni === 1 ? 0 : (i / (uni - 1) - 0.5) * 2;
      layers.push({
        type: 'osc', wave: o.wave || 'sawtooth', ratio: 1,
        gain: r3((o.waveGain ?? 0.55) / Math.sqrt(uni)),
        detune: r3(pos * spread + (o.detune || 0)),
        pan: uni > 1 ? r3(pos * width) : 0,
      });
    }
    if (o.wave2) {
      layers.push({
        type: 'osc', wave: o.wave2, ratio: o.ratio2 ?? 2, gain: r3(o.wave2Gain ?? 0.2),
        detune: r3(o.detune2 || 0), pan: r3(o.pan2 ?? 0),
      });
    }
    if (o.third) {
      layers.push({ type: 'osc', wave: o.third, ratio: o.ratio3 ?? 3, gain: r3(o.thirdGain ?? 0.12), detune: 0, pan: 0.12 });
    }
    if (o.sub) {
      layers.push({ type: 'osc', wave: 'sine', ratio: o.subRatio ?? 0.5, gain: r3(o.sub), detune: 0, pan: 0 });
    }
    if (o.harmonics) {
      layers.push({
        type: 'osc', wave: 'custom', harmonics: o.harmonics, ratio: o.harmRatio ?? 1,
        gain: r3(o.harmGain ?? 0.5), detune: 0, pan: 0,
      });
    }
    if (o.fm) {
      layers.push({
        type: 'fm', wave: 'sine', ratio: o.fm.ratio ?? 1, modRatio: o.fm.modRatio ?? 2,
        index: r3(clampPatch(o.fm.index, 0, 40, 1.5)), gain: r3(o.fm.gain ?? 0.45),
        decay: r3(clampPatch(o.fm.decay ?? 0.25, 0.005, 8, 0.25)), detune: r3(o.fm.detune || 0), pan: 0,
      });
    }
  }
  if (o.noise) {
    const n = o.noise;
    layers.push({
      type: 'noise', mode: n.transient ? 'transient' : 'sustain', gain: r3(n.gain ?? 0.08),
      color: n.color || 'white', decay: r3(clampPatch(n.decay ?? 0.02, 0.004, 4, 0.02)),
      lp: n.lp ?? null, hp: n.hp ?? null, ratio: n.transient ? 0 : 1, pan: r3(n.pan ?? 0),
    });
  }
  for (const extra of o.extraLayers || []) layers.push({ ...extra });

  const amp = ampOf(o, { a: 0.02, d: 0.3, s: 0.7, r: 0.25 });
  const filter = filterOf(o, { cutoff: 1800, q: 1.1, env: 12, d: 0.3, keytrack: 0.3 });
  const patch = {
    v: 1,
    level: r3(clampPatch(o.level ?? 0.5, 0.02, 2.5, 0.5)),
    amp, filter, layers,
    drive: r3(clampPatch(o.drive ?? 0, 0, 4, 0)),
  };
  if (o.body && o.body.length) patch.body = o.body.map((b) => ({ ...b }));
  if (o.vib) patch.vib = vibOf(o);
  if (o.pitchEnv) {
    patch.pitchEnv = {
      amt: r3(clampPatch(o.pitchEnv.amt, -48, 48, 0)),
      time: r3(clampPatch(o.pitchEnv.time ?? 0.08, 0.004, 3, 0.08)),
    };
  }
  if (o.octave) patch.octave = clampPatch(o.octave, -3, 3, 0);
  return patch;
}

/* ------------------------------------------------------------------ */
/* Keys                                                                */
/* ------------------------------------------------------------------ */

export function pianoPatch(o = {}) {
  const bright = clampPatch(o.bright ?? 0.5, 0, 1, 0.5);
  const decay = clampPatch(o.decay ?? 0.9, 0.15, 4, 0.9);
  const layers = [
    {
      type: 'osc', wave: 'custom', ratio: 1,
      harmonics: harmSeries(12, 1.15 + (1 - bright) * 0.85, 0.85),
      gain: 0.82, detune: r3((o.detune ?? 0) - 2.5), pan: -0.08,
    },
    {
      type: 'osc', wave: 'custom', ratio: 1,
      harmonics: harmSeries(8, 1.9 + (1 - bright) * 0.6, 0.7),
      gain: 0.34, detune: r3((o.detune ?? 0) + 3.5), pan: 0.1,
    },
    { type: 'osc', wave: 'sine', ratio: 2.002, gain: r3(0.05 + bright * 0.14), detune: 4, pan: 0.04 },
    { type: 'osc', wave: 'sine', ratio: 0.5, gain: r3(0.08 + (1 - bright) * 0.16), detune: 0, pan: 0 },
  ];
  if (o.tine) {
    layers.push({
      type: 'fm', wave: 'sine', ratio: 2, modRatio: o.tine.mod ?? 7, index: r3(o.tine.index ?? 1.5),
      gain: r3(o.tine.gain ?? 0.16), decay: r3(o.tine.decay ?? 0.16), detune: 0, pan: 0.18,
    });
  }
  if (o.bell) {
    layers.push({ type: 'fm', wave: 'sine', ratio: o.bell.ratio ?? 3, modRatio: o.bell.mod ?? 3.5, index: r3(o.bell.index ?? 1.2), gain: r3(o.bell.gain ?? 0.14), decay: 0.7, detune: 0, pan: 0.2 });
  }
  layers.push({ type: 'noise', mode: 'transient', gain: r3(0.1 + bright * 0.16), decay: r3(0.012 + (1 - bright) * 0.012), color: 'white', lp: 4200 + bright * 2600, hp: 700, ratio: 0 });
  const bodyAmt = typeof o.body === 'number' ? o.body : 0;
  const body = Array.isArray(o.body) && o.body.length ? o.body : [
    { type: 'peaking', freq: 190, gain: r3(1.5 + (1 - bright) * 2.5), q: 0.8 },
    { type: 'peaking', freq: 900, gain: r3(0.8 + bodyAmt * 3), q: 1.0 },
    { type: 'peaking', freq: 2600 + bright * 1200, gain: r3(0.8 + bright * 2.5), q: 0.9 },
    { type: 'highshelf', freq: 5200, gain: r3(-3 + bright * 6) },
  ];
  return synthPatch({
    level: o.level ?? 0.62,
    amp: { a: o.attack ?? 0.0035, d: decay, s: o.sustain ?? 0.13, r: o.release ?? (0.24 + decay * 0.14) },
    filter: {
      cutoff: 1150 + bright * 3900, q: 0.55, env: 20 + bright * 18, d: 0.2 + decay * 0.16,
      keytrack: 0.62, ...(o.filter || {}),
    },
    body, layers,
    drive: o.drive ?? 0,
    vib: o.vib || null,
    octave: o.octave || 0,
  });
}

export function epPatch(o = {}) {
  const kind = o.kind || 'tine';
  const tineHint = typeof o.tine === 'number' ? clampPatch(o.tine, 0, 1, 0.4) : null;
  const bellDefault = kind === 'bell' ? 0.78 : kind === 'fm' ? 0.58 : 0.35 + (tineHint ?? 0) * 0.25;
  const bell = clampPatch(o.bell ?? bellDefault, 0, 1, 0.35);
  const decay = clampPatch(o.decay ?? (kind === 'fm' || kind === 'bell' ? 1.55 : 1.3), 0.2, 5, 1.3);
  const fmIndex = kind === 'fm' ? 1.2 + bell * 2.2 : kind === 'bell' ? 0.8 + bell * 1.6 : 0.5 + bell * 1.2;
  const reedBark = kind === 'reed' ? Math.max(0.35, o.bark ?? 0.55) : (o.bark ?? 0);
  const layers = [
    { type: 'fm', wave: 'sine', ratio: 1, modRatio: o.mod ?? (kind === 'fm' ? 2 : 1), index: r3(fmIndex), gain: kind === 'fm' ? 0.56 : 0.62, decay: r3(0.5 + decay * 0.7), detune: -2 },
    { type: 'osc', wave: 'sine', ratio: 1, gain: kind === 'fm' ? 0.28 : 0.36, detune: 2, pan: 0.08 },
    { type: 'fm', wave: 'sine', ratio: 2, modRatio: o.tineMod ?? (kind === 'bell' ? 11 : kind === 'fm' ? 15 : 14), index: r3(0.6 + bell * 2.2), gain: r3(0.1 + bell * 0.26), decay: r3(0.1 + bell * 0.16), detune: 5, pan: 0.22 },
    { type: 'osc', wave: 'triangle', ratio: 0.5, gain: r3(o.sub ?? (kind === 'fm' ? 0.08 : 0.14)), detune: 0 },
  ];
  if (kind === 'bell') layers.push({ type: 'osc', wave: 'sine', ratio: 3, gain: 0.1, detune: 7, pan: -0.18 });
  if (kind === 'tine' && tineHint != null) {
    layers.push({ type: 'fm', wave: 'sine', ratio: 3, modRatio: 8, index: r3(0.4 + tineHint * 1.8), gain: r3(0.05 + tineHint * 0.13), decay: 0.12, detune: -4, pan: -0.16 });
  }
  if (kind === 'reed') layers.push({ type: 'osc', wave: 'square', ratio: 0.5, gain: 0.08, detune: 3, pan: -0.12 });
  if (reedBark > 0.01) layers.push({ type: 'fm', wave: 'sine', ratio: 1, modRatio: 3.02, index: r3(reedBark * (kind === 'reed' ? 2.4 : 1)), gain: 0.22, decay: 0.16, detune: 0 });
  const cutoffBase = kind === 'reed' ? 1900 : kind === 'fm' ? 3600 : 2600;
  return synthPatch({
    level: o.level ?? 0.58,
    amp: { a: o.attack ?? 0.004, d: decay, s: o.sustain ?? 0.26, r: o.release ?? 0.35 },
    filter: { cutoff: cutoffBase + bell * 2800, q: 0.5, env: 8, d: 0.4, keytrack: 0.35 },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 160, gain: 1.8, q: 0.8 },
      { type: 'peaking', freq: 2200, gain: r3(-1 + bell * 4), q: 1.0 },
      { type: 'highshelf', freq: 6000, gain: r3(-2 + bell * 4) },
    ],
    layers, drive: o.drive ?? 0, vib: o.vib || null,
  });
}

export function clavPatch(o = {}) {
  const bright = clampPatch(o.bright ?? 0.55, 0, 1, 0.55);
  return synthPatch({
    level: o.level ?? 0.5,
    wave: o.wave || 'sawtooth', waveGain: o.waveGain ?? 0.44,
    wave2: o.wave2 || 'square', ratio2: o.ratio2 ?? 2.004, wave2Gain: o.wave2Gain ?? 0.22, detune2: o.detune2 ?? 4,
    third: o.third || 'square', ratio3: o.ratio3 ?? 3, thirdGain: o.thirdGain ?? 0.1,
    amp: { a: Math.max(0.001, o.attack ?? 0.002), d: o.decay ?? 0.42, s: o.sustain ?? 0.12, r: o.release ?? 0.14 },
    filter: {
      type: o.filterType || 'bandpass', cutoff: o.cutoff ?? (1650 + bright * 1900),
      q: o.q ?? 1.6, env: o.env ?? 22, d: o.fenvD ?? 0.12, keytrack: o.keytrack ?? 0.75,
    },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 310, gain: 2.4, q: 0.9 },
      { type: 'peaking', freq: 2300 + bright * 800, gain: 3.2, q: 1.1 },
    ],
    noise: { transient: true, gain: o.pick ?? 0.18, decay: o.pickDecay ?? 0.008, hp: o.pickHp ?? 1600, lp: 6500 },
    drive: o.drive ?? 0.15,
  });
}

export function organPatch(o = {}) {
  const bars = o.drawbars || [1, 0.72, 0.52, 0.3, 0.22, 0.16, 0.1, 0.06];
  const leslie = clampPatch(o.leslie ?? 1, 0, 2, 1);
  const layers = [
    { type: 'osc', wave: 'custom', harmonics: bars, ratio: 1, gain: 0.62, detune: 0, pan: 0 },
    { type: 'osc', wave: 'sine', ratio: 0.5, gain: r3(o.sub ?? 0.16), detune: 0, pan: 0 },
  ];
  if (leslie > 0.01) {
    const lm = Math.min(1.6, leslie);
    layers.push({ type: 'osc', wave: 'custom', harmonics: bars, ratio: 1, gain: r3(0.22 * (o.chiff ?? 1) * lm), detune: r3(5 * lm), pan: 0.28 });
    layers.push({ type: 'osc', wave: 'sine', ratio: 2, gain: r3(0.09 * lm), detune: r3(-6 * lm), pan: -0.28 });
  }
  return synthPatch({
    level: o.level ?? 0.52,
    amp: { a: o.attack ?? 0.006, d: 0.12, s: 0.94, r: o.release ?? 0.09 },
    filter: { type: 'lowpass', cutoff: o.cutoff ?? 5400, q: o.q ?? 0.7, env: o.env ?? 0, d: 0.2, keytrack: 0.3 },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 800, gain: 1.8, q: 0.8 },
      { type: 'highshelf', freq: 5200, gain: typeof o.bright === 'number' ? r3((o.bright - 0.5) * 9) : (o.bright === false ? -4 : 1.5) },
    ],
    layers,
    noise: { transient: true, gain: o.click ?? 0.14, decay: 0.009, hp: 1800, lp: 7000 },
    drive: o.drive ?? 0.08,
    vib: o.vib === null ? null : (o.vib || { rate: o.rate ?? 6.1, depth: o.depth ?? 7, delay: 0.02, fade: 0.2 }),
  });
}

export function reedPatch(o = {}) {
  const kind = o.kind || 'reed';
  const bright = clampPatch(o.bright ?? 0.5, 0, 1, 0.5);
  const bellows = kind === 'accordion' || kind === 'musette' || kind === 'concertina' || kind === 'bandoneon' || kind === 'reed';
  const waveDefault = kind === 'harmonica' ? 'square' : 'sawtooth';
  const detune = kind === 'musette' ? 14 : kind === 'accordion' ? 8 : kind === 'bandoneon' ? 10 : 6;
  const cutoffDefault = kind === 'harmonica' ? 2200 + bright * 2200 : kind === 'bandoneon' ? 1300 + bright * 1500 : 2000 + bright * 2500;
  const defaultBody = kind === 'harmonica' ? [
    { type: 'peaking', freq: 920, gain: 4.2, q: 1.8 },
    { type: 'peaking', freq: 2150, gain: 3.4, q: 2.2 },
    { type: 'peaking', freq: 3600, gain: 2.2, q: 2.4 },
    { type: 'highshelf', freq: 6500, gain: -3 },
  ] : kind === 'bandoneon' ? [
    { type: 'peaking', freq: 420, gain: 3.0, q: 1.3 },
    { type: 'peaking', freq: 1150, gain: 3.6, q: 1.7 },
    { type: 'peaking', freq: 2450, gain: 2.2, q: 1.9 },
    { type: 'highshelf', freq: 5200, gain: -5 },
  ] : bellows && kind !== 'reed' ? [
    { type: 'peaking', freq: 680, gain: 2.8, q: 1.3 },
    { type: 'peaking', freq: 1750, gain: 2.8, q: 1.6 },
    { type: 'peaking', freq: 3100, gain: 2.0, q: 1.8 },
    { type: 'highshelf', freq: 5600, gain: -2 },
  ] : [
    { type: 'peaking', freq: 520, gain: 2.5, q: 1.4 },
    { type: 'peaking', freq: 1450, gain: 2.2, q: 1.8 },
    { type: 'highshelf', freq: 6000, gain: -3 },
  ];
  const defaultVib = kind === 'harmonica'
    ? { rate: 5.8, depth: o.depth ?? 5, delay: 0.12, fade: 0.25 }
    : { rate: 5.4, depth: o.depth ?? 9, delay: 0.1, fade: 0.3 };
  return synthPatch({
    level: o.level ?? 0.46,
    wave: o.wave || waveDefault, waveGain: o.waveGain ?? (kind === 'harmonica' ? 0.28 : 0.34),
    wave2: o.wave2 || (kind === 'harmonica' ? 'sawtooth' : 'square'), ratio2: o.ratio2 ?? (bellows ? 1.004 : 1.006),
    wave2Gain: o.wave2Gain ?? (kind === 'accordion' || kind === 'musette' || kind === 'concertina' ? 0.28 : 0.24),
    detune2: o.detune2 ?? detune,
    third: o.third ?? 'square', ratio3: o.ratio3 ?? 2, thirdGain: o.thirdGain ?? (kind === 'harmonica' ? 0.06 : 0.1),
    amp: { a: o.attack ?? (kind === 'harmonica' ? 0.015 : 0.035), d: 0.2, s: 0.9, r: o.release ?? 0.12 },
    filter: {
      type: o.filterType || 'lowpass', cutoff: o.cutoff ?? cutoffDefault, q: o.q ?? 1.2,
      env: o.env ?? (kind === 'harmonica' ? 12 : 9), d: 0.22, keytrack: 0.5,
    },
    body: Array.isArray(o.body) && o.body.length ? o.body : defaultBody,
    noise: { gain: o.breath ?? (kind === 'harmonica' ? 0.03 : 0.05), hp: 1600, lp: 5200 },
    vib: o.vib === null ? null : (o.vib || defaultVib),
    drive: o.drive ?? 0.06,
  });
}

/* ------------------------------------------------------------------ */
/* Plucks / guitars / world                                            */
/* ------------------------------------------------------------------ */

export function pluckPatch(o = {}) {
  const bright = clampPatch(o.bright ?? 0.5, 0, 1, 0.5);
  const decay = clampPatch(o.decay ?? 0.6, 0.05, 5, 0.6);
  const layers = [];
  if (o.custom) layers.push({ type: 'osc', wave: 'custom', harmonics: o.custom, ratio: 1, gain: 0.72, detune: o.detune ?? -2, pan: -0.08 });
  layers.push({ type: 'osc', wave: o.wave || 'sawtooth', ratio: 1, gain: r3(o.waveGain ?? 0.44), detune: (o.detune ?? 0) - 2, pan: -0.08 });
  layers.push({ type: 'osc', wave: o.wave2 || 'triangle', ratio: o.ratio2 ?? 2.003, gain: r3(o.wave2Gain ?? 0.18), detune: (o.detune ?? 0) + 3, pan: 0.12 });
  if (o.octaveLayer) layers.push({ type: 'osc', wave: 'triangle', ratio: 0.5, gain: r3(o.octaveLayer), detune: 0 });
  if (o.octaveUp) layers.push({ type: 'osc', wave: 'sawtooth', ratio: 2, gain: r3(o.octaveUp), detune: 4, pan: 0.2 });
  if (o.fm) layers.push({ type: 'fm', wave: 'sine', ratio: 1, modRatio: o.fm.modRatio ?? 2, index: r3(o.fm.index ?? 1), gain: r3(o.fm.gain ?? 0.16), decay: 0.2, detune: 0, pan: 0.15 });
  layers.push({
    type: 'noise', mode: 'transient', gain: r3(o.pick ?? (0.12 + bright * 0.16)), decay: r3(o.pickDecay ?? 0.012),
    color: 'white', hp: o.pickHp ?? 1400, lp: 2800 + bright * 4200, ratio: 0,
  });
  const body = Array.isArray(o.body) && o.body.length ? o.body : [
    { type: 'peaking', freq: 120, gain: r3(1.5 + (o.bodyLow ?? 0)), q: 0.9 },
    { type: 'peaking', freq: 240, gain: 1.6, q: 1.1 },
    { type: 'peaking', freq: 1900 + bright * 1500, gain: r3(0.5 + bright * 3), q: 1.0 },
    { type: 'peaking', freq: 3400 + bright * 1800, gain: r3(-0.5 + bright * 3.4), q: 1.2 },
  ];
  return synthPatch({
    level: o.level ?? 0.58,
    amp: { a: o.attack ?? 0.0025, d: decay, s: o.sustain ?? 0.14, r: o.release ?? (0.15 + decay * 0.22) },
    filter: {
      type: o.filterType || 'lowpass', cutoff: o.cutoff ?? (1500 + bright * 3200), q: o.q ?? 1.0,
      env: o.env ?? (18 + bright * 22), d: o.fenvD ?? (0.1 + decay * 0.2), keytrack: o.keytrack ?? 0.55,
    },
    body, layers, drive: o.drive ?? 0, vib: o.vib || null, pitchEnv: o.pitchEnv || null,
  });
}

export function stringPatch(o = {}) {
  const bright = clampPatch(o.bright ?? 0.45, 0, 1, 0.45);
  const layers = [];
  const uni = Math.max(1, Math.min(6, o.unison ?? 4));
  const width = clampPatch(o.width ?? 0.5, 0, 1.2, 0.5);
  for (let i = 0; i < uni; i++) {
    const pos = uni === 1 ? 0 : (i / (uni - 1) - 0.5) * 2;
    layers.push({
      type: 'osc', wave: o.wave || 'sawtooth', ratio: 1,
      gain: r3((o.waveGain ?? 0.5) / Math.sqrt(uni)),
      detune: r3(pos * (o.spread ?? 14)), pan: r3(pos * width),
    });
  }
  if (o.cello) layers.push({ type: 'osc', wave: 'triangle', ratio: 0.5, gain: 0.2, detune: 0 });
  if (o.sub) layers.push({ type: 'osc', wave: 'triangle', ratio: 0.5, gain: r3(o.sub), detune: 0 });
  if (bright > 0.55) layers.push({ type: 'osc', wave: 'sawtooth', ratio: 2, gain: r3((bright - 0.5) * 0.22), detune: 6, pan: -0.22 });
  return synthPatch({
    level: o.level ?? 0.5,
    amp: { a: o.attack ?? 0.16, d: o.decay ?? 0.35, s: o.sustain ?? 0.9, r: o.release ?? 0.42 },
    filter: { type: o.filterType || 'lowpass', cutoff: o.cutoff ?? (1500 + bright * 2500), q: o.q ?? 0.85, env: o.env ?? 8, d: 0.4, keytrack: 0.45 },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 280, gain: 2.6, q: 0.9 },
      { type: 'peaking', freq: 560, gain: 2.2, q: 1.2 },
      { type: 'peaking', freq: 1250, gain: r3(0.5 + bright * 2.4), q: 1.0 },
      { type: 'peaking', freq: 2800, gain: r3(-1 + bright * 2.6), q: 1.2 },
    ],
    layers,
    noise: o.noise && typeof o.noise === 'object'
      ? o.noise
      : { gain: o.breath ?? 0.025, hp: 1800, lp: 6000 },
    vib: o.vib === null ? null : (o.vib || { rate: 5.2, depth: o.depth ?? 11, delay: 0.18, fade: 0.38 }),
    drive: o.drive ?? 0.04,
  });
}

export function brassPatch(o = {}) {
  const bright = clampPatch(o.bright ?? 0.5, 0, 1, 0.5);
  const layers = [
    { type: 'osc', wave: o.wave || 'sawtooth', ratio: 1, gain: 0.44, detune: -3, pan: -0.1 },
    { type: 'osc', wave: 'sawtooth', ratio: 1, gain: 0.38, detune: 4, pan: 0.12 },
    { type: 'osc', wave: 'square', ratio: 1, gain: r3(o.square ?? 0.14), detune: 0, pan: 0 },
  ];
  if (o.octave) layers.push({ type: 'osc', wave: 'sawtooth', ratio: 0.5, gain: r3(o.octave), detune: 0 });
  if (o.frenchHorn) {
    layers[0].gain = 0.34; layers[1].gain = 0.3; layers[2].gain = 0.05;
  }
  return synthPatch({
    level: o.level ?? 0.48,
    amp: { a: o.attack ?? 0.045, d: 0.22, s: o.sustain ?? 0.86, r: o.release ?? 0.15 },
    filter: {
      type: 'lowpass', cutoff: o.cutoff ?? (900 + bright * 1500), q: o.q ?? 1.1,
      env: o.env ?? (24 + bright * 16), a: o.fenvA ?? 0.035, d: o.fenvD ?? 0.2, keytrack: 0.55,
    },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 480, gain: 2.2, q: 1.0 },
      { type: 'peaking', freq: 1150, gain: r3(2 + bright * 3), q: 1.2 },
      { type: 'peaking', freq: 2400, gain: r3(0.5 + bright * 2.6), q: 1.1 },
      { type: 'highshelf', freq: 6500, gain: r3(-3 + bright * 3) },
    ],
    layers,
    noise: o.noise && typeof o.noise === 'object'
      ? o.noise
      : { gain: o.breath ?? 0.03, hp: 900, lp: 4200 },
    vib: o.vib === null ? null : (o.vib || { rate: 5.1, depth: o.depth ?? 6, delay: 0.22, fade: 0.3 }),
    drive: o.drive ?? 0.12,
  });
}

export function windPatch(o = {}) {
  const layers = [];
  const bright = clampPatch(o.bright ?? 0.5, 0, 1, 0.5);
  const baseWave = o.wave || 'triangle';
  layers.push({ type: 'osc', wave: baseWave, ratio: 1, gain: r3(o.main ?? 0.5), detune: 0, pan: 0 });
  if (o.sine) layers.push({ type: 'osc', wave: 'sine', ratio: 1, gain: r3(o.sine), detune: 3, pan: 0 });
  if (o.harmonic) layers.push({ type: 'osc', wave: o.harmonic, ratio: o.harmRatio ?? 2, gain: r3(o.harmGain ?? 0.18), detune: 0, pan: 0.1 });
  if (o.second) layers.push({ type: 'osc', wave: o.second, ratio: 1, gain: r3(o.secondGain ?? 0.2), detune: 5, pan: 0.15 });
  if (o.octaveLayer) layers.push({ type: 'osc', wave: 'triangle', ratio: 2, gain: r3(o.octaveLayer), detune: 2 });
  if (o.chiff) layers.push({ type: 'noise', mode: 'transient', gain: r3(clampPatch(o.chiff, 0, 0.5, 0.08)), decay: 0.02, color: 'white', hp: 1600, lp: 7200, pan: 0 });
  return synthPatch({
    level: o.level ?? 0.5,
    amp: { a: o.attack ?? 0.05, d: o.decay ?? 0.2, s: o.sustain ?? 0.9, r: o.release ?? 0.18 },
    filter: {
      type: o.filterType || 'lowpass', cutoff: o.cutoff ?? (2000 + bright * 2200), q: o.q ?? 1.4,
      env: o.env ?? 8, a: 0.02, d: 0.25, keytrack: o.keytrack ?? 0.5,
    },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 880, gain: 2.4, q: 1.6 },
      { type: 'peaking', freq: 2100, gain: 2.0, q: 2.0 },
    ],
    layers,
    noise: { gain: o.breath ?? 0.09, hp: o.noiseHp ?? 1400, lp: o.noiseLp ?? 6500 },
    vib: o.vib === null ? null : (o.vib || { rate: 5.1, depth: o.depth ?? 11, delay: 0.16, fade: 0.32 }),
    drive: o.drive ?? 0.04,
  });
}

export function vocalPatch(o = {}) {
  const formants = Array.isArray(o.formants) && o.formants.length
    ? o.formants
    : Array.isArray(o.body) && o.body.length
      ? o.body
      : [
        { type: 'peaking', freq: 720, gain: 5.5, q: 3.2 },
        { type: 'peaking', freq: 1220, gain: 4.0, q: 4.0 },
        { type: 'peaking', freq: 2700, gain: 2.4, q: 4.0 },
        { type: 'highshelf', freq: 5200, gain: -4 },
      ];
  const uni = Math.max(1, Math.min(6, o.unison ?? 4));
  return synthPatch({
    level: o.level ?? 0.44,
    wave: o.wave || 'sawtooth', waveGain: o.waveGain ?? 0.36, unison: uni, spread: o.spread ?? 16,
    width: o.width ?? 0.45,
    wave2: o.wave2 || 'triangle', ratio2: o.ratio2 ?? 1.002, wave2Gain: o.wave2Gain ?? 0.2,
    amp: { a: o.attack ?? 0.2, d: o.decay ?? 0.3, s: o.sustain ?? 0.92, r: o.release ?? 0.4 },
    filter: { type: o.filterType || 'lowpass', cutoff: o.cutoff ?? 2800, q: o.q ?? 0.8, env: o.env ?? 5, d: 0.4, keytrack: 0.4 },
    body: formants,
    noise: o.noise && typeof o.noise === 'object'
      ? o.noise
      : { gain: o.breath ?? 0.06, hp: 1200, lp: 5600 },
    vib: o.vib === null ? null : (o.vib || { rate: 5.0, depth: o.depth ?? 14, delay: 0.25, fade: 0.4 }),
    drive: o.drive ?? 0.03,
    octave: o.octave || 0,
  });
}

/* ------------------------------------------------------------------ */
/* Mallet / bell / world                                               */
/* ------------------------------------------------------------------ */

export function malletPatch(o = {}) {
  const decay = clampPatch(o.decay ?? 0.8, 0.05, 6, 0.8);
  const layers = [
    { type: 'fm', wave: 'sine', ratio: 1, modRatio: o.modRatio ?? 4, index: r3(o.index ?? 1.4), gain: 0.58, decay: r3(0.08 + decay * 0.18), detune: 0 },
    { type: 'osc', wave: 'sine', ratio: 1, gain: 0.38, detune: 2, pan: 0.05 },
  ];
  if (o.partial) layers.push({ type: 'fm', wave: 'sine', ratio: o.ratio ?? o.modRatio ?? 4, modRatio: o.modRatio ?? 4, index: r3(o.partial), gain: 0.2, decay: r3(0.04 + decay * 0.08), detune: 0, pan: 0.2 });
  if (o.harmonic) layers.push({ type: 'osc', wave: 'custom', harmonics: o.harmonic, ratio: 1, gain: 0.2, detune: 0 });
  if (o.bright && o.bright > 0.7) layers.push({ type: 'osc', wave: 'sine', ratio: 3.01, gain: r3((o.bright - 0.6) * 0.28), detune: 4, pan: -0.14 });
  return synthPatch({
    level: o.level ?? 0.56,
    amp: { a: o.attack ?? 0.002, d: decay, s: o.sustain ?? 0.02, r: o.release ?? (0.2 + decay * 0.2) },
    filter: { type: o.filterType || 'lowpass', cutoff: o.cutoff ?? o.cutoffBase ?? 5200, q: o.q ?? 0.7, env: o.env ?? 10, d: 0.12, keytrack: 0.4 },
    body: Array.isArray(o.body) && o.body.length ? o.body : [
      { type: 'peaking', freq: 420, gain: 2.2, q: 1.2 },
      { type: 'peaking', freq: 1850, gain: 1.8, q: 1.4 },
    ],
    layers, noise: o.noise || null, drive: o.drive ?? 0.05, vib: o.vib || null,
  });
}

export function worldPatch(o = {}) {
  if (o.kind === 'handdrum') {
    return synthPatch({
      level: o.level ?? 0.62,
      wave: o.wave || 'sine', waveGain: o.waveGain ?? 0.75,
      wave2: o.wave2 || 'triangle', ratio2: o.ratio2 ?? 2.01, wave2Gain: o.wave2Gain ?? 0.14,
      amp: { a: o.attack ?? 0.002, d: o.decay ?? 0.3, s: o.sustain ?? 0.01, r: o.release ?? 0.08 },
      filter: { type: o.filterType || 'lowpass', cutoff: o.cutoff ?? 2400, q: o.q ?? 0.9, env: o.env ?? 12, d: 0.08, keytrack: 0.5 },
      pitchEnv: { amt: o.pitchAmt ?? 5, time: o.pitchTime ?? 0.045 },
      body: Array.isArray(o.body) && o.body.length ? o.body : [
        { type: 'peaking', freq: 190, gain: 3.2, q: 1.1 },
        { type: 'peaking', freq: 620, gain: 2.0, q: 1.4 },
      ],
      noise: { transient: true, gain: o.slap ?? 0.22, decay: o.slapDecay ?? 0.018, hp: o.slapHp ?? 500, lp: o.slapLp ?? 4800 },
      drive: o.drive ?? 0.1,
    });
  }
  if (o.kind === 'sitar') {
    return pluckPatch({
      ...o,
      bright: o.bright ?? 0.85, decay: o.decay ?? 0.9, sustain: o.sustain ?? 0.2,
      wave: o.wave || 'sawtooth', waveGain: o.waveGain ?? 0.36, wave2: o.wave2 || 'sawtooth',
      ratio2: o.ratio2 ?? 2.004, wave2Gain: o.wave2Gain ?? 0.28,
      cutoff: o.cutoff ?? 4300, env: o.env ?? 22, fenvD: o.fenvD ?? 0.12,
      q: o.q ?? 2.0, pick: o.pick ?? 0.26, pickHp: o.pickHp ?? 2200, pickDecay: o.pickDecay ?? 0.007,
      drive: o.drive ?? 0.7,
      body: Array.isArray(o.body) && o.body.length ? o.body : [
        { type: 'peaking', freq: 240, gain: 4.2, q: 1.6 },
        { type: 'peaking', freq: 1400, gain: 5.5, q: 2.4 },
        { type: 'peaking', freq: 3200, gain: 4.0, q: 2.6 },
      ],
      level: o.level ?? 0.5,
    });
  }
  if (o.kind === 'guiro' || o.kind === 'reed') {
    return pluckPatch(o);
  }
  return pluckPatch(o);
}

/* ------------------------------------------------------------------ */
/* Drum kits                                                           */
/* ------------------------------------------------------------------ */

/**
 * 16 pads (MIDI 36..51) per kit. Pad object = { voice, label, ...params }.
 * Each voice is synthesized from oscillators / noise inside instruments.js.
 */
export function buildDrumKit(flavor = {}) {
  const f = {
    kickF0: 48, kickDecay: 0.38, kickPitch: 0.055, kickDrive: 0.25, kickClick: 0.16,
    snareTone: 190, snareDecay: 0.17, snareNoise: 1500, snareBody: 0.62, snareDrive: 0.2,
    clapFreq: 1250, clapDecay: 0.16,
    hatHp: 7200, hatClosed: 0.045, hatOpen: 0.32, hatBase: 205, hatMetal: 0.22, hatBand: 9800,
    tomLow: 82, tomMid: 118, tomHigh: 168, tomLowDecay: null, tomMidDecay: null, tomHighDecay: null, tomDecay: 0.34, tomDrive: 0.15,
    rimFreq: 1720, rimDecay: 0.022,
    crashDecay: 1.45, crashHp: 3800, rideDecay: 0.95, rideFreq: 5200, rideNoise: 0.2,
    shakerFreq: 7200, shakerDecay: 0.075, congaFreq: 250, congaDecay: 0.26, cowbellFreq: 560, cowbellDecay: 0.26,
    rimLevel: 0.6, snare2: null, hatPedal: 0.09, level: 1,
    ...flavor,
  };
  const pad = (note, voice, label, params = {}) => [note, { voice, label, ...params }];
  const entries = [
    pad(36, 'kick', 'Kick', { f0: f.kickF0, decay: f.kickDecay, pitch: f.kickPitch, drive: f.kickDrive, click: f.kickClick }),
    pad(37, 'rim', 'Rim', { freq: f.rimFreq, decay: f.rimDecay, level: f.rimLevel }),
    pad(38, 'snare', 'Snare', { tone: f.snareTone, decay: f.snareDecay, noise: f.snareNoise, body: f.snareBody, drive: f.snareDrive }),
    pad(39, 'clap', 'Clap', { freq: f.clapFreq, decay: f.clapDecay }),
    pad(40, 'snare', 'Snare 2', { tone: f.snareTone * 1.28, decay: f.snareDecay * (f.snare2?.decay || 1), noise: f.snareNoise * 1.25, body: f.snareBody * 0.7, drive: f.snareDrive + 0.08 }),
    pad(41, 'tom', 'Tom Lo', { f0: f.tomLow, decay: f.tomLowDecay ?? f.tomDecay, drive: f.tomDrive }),
    pad(42, 'hat', 'CH', { hp: f.hatHp, decay: f.hatClosed, base: f.hatBase, metal: f.hatMetal, band: f.hatBand }),
    pad(43, 'tom', 'Tom Mid', { f0: f.tomMid, decay: f.tomMidDecay ?? f.tomDecay * 0.9, drive: f.tomDrive }),
    pad(44, 'hat', 'PH', { hp: f.hatHp * 0.92, decay: f.hatPedal, base: f.hatBase, metal: f.hatMetal * 0.7, band: f.hatBand }),
    pad(45, 'tom', 'Tom Hi', { f0: f.tomHigh, decay: f.tomHighDecay ?? f.tomDecay * 0.82, drive: f.tomDrive }),
    pad(46, 'hat', 'OH', { hp: f.hatHp, decay: f.hatOpen, base: f.hatBase, metal: f.hatMetal, band: f.hatBand }),
    pad(47, 'crash', 'Crash', { decay: f.crashDecay, hp: f.crashHp }),
    pad(48, 'ride', 'Ride', { decay: f.rideDecay, freq: f.rideFreq, noise: f.rideNoise }),
    pad(49, 'shaker', 'Shaker', { freq: f.shakerFreq, decay: f.shakerDecay }),
    pad(50, 'conga', 'Conga', { f0: f.congaFreq, decay: f.congaDecay }),
    pad(51, 'cowbell', 'Cowbell', { freq: f.cowbellFreq, decay: f.cowbellDecay, level: f.cowbellLevel ?? f.level }),
  ];
  const pads = {};
  for (const [note, p] of entries) pads[note] = p;
  return { v: 1, pads, level: f.level };
}

export const DRUM_PAD_NOTES = [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
