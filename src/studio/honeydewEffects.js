/**
 * Honeydew effect builders + parameter-array encoders.
 *
 * The 46 Honeydew effects come from daijro/honeydew (GPL-3.0-or-later). 39 of
 * them run in the `hd-fx` AudioWorklet (see ./fx/hd/*.js) and are fed the
 * normalized parameter arrays the reference DSP expects; the catalog stores
 * human units, so HD_PARAM_BUILDERS converts human units → kernel arrays.
 * The remaining seven are non-worklet inserts: Tuner and Analyzer are honest
 * unity pass-throughs (their tools live in Studio → Tools), and the five note
 * effects are applied to MIDI before instrument scheduling (./noteEffects.js).
 *
 * This module intentionally does not import from ./effects.js to avoid a
 * circular dependency; it carries its own tiny gain/mkFx helpers.
 */
import { HONEYDEW_EFFECTS } from './effectsCatalogHoneydew.js';
import { HD_WORKLET_KINDS } from './fx/honeydewWorklet.js';

const clampN = (v, a, b, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
};
const idxOf = (list, v, fallback = 0) => {
  const i = list.indexOf(v);
  return i >= 0 ? i : fallback;
};
const frac = (v, min, max) => clampN((Number(v) - min) / (max - min), 0, 1, 0);
const flag = (v) => (v ? 1 : 0);

const NOTE_KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteSlug = (key, prefix) => `${prefix}${key.replace('#', 'Sharp')}`;

const LFO_RATE_CHOICES = ['1/4', '3/8', '1/2', '3/4', '1/1', '2/1', '4/1', '8/1', '1bar', '2bars', '4bars', '8bars', '16bars'];
const LFO_RATE_PERIODS = [0.25, 0.375, 0.5, 0.75, 1, 2, 4, 8, 16, 32, 64, 128, 256];
const SYNC_CHOICES = ['1/8', '1/4', '3/8', '1/2', '3/4', 'beat', '2beats', '4beats', '8beats', '16beats'];
const SYNC_BEATS = [0.125, 0.25, 0.375, 0.5, 0.75, 1, 2, 4, 8, 16];
const MULTIFX_KINDS = ['delay', 'reverb', 'lpf', 'hpf', 'flanger', 'phaser', 'panner', 'vox'];
const MULTIFX_RATES = ['1/8', '1/4', '3/8', '1/2', '3/4', 'beat', '2beats', 'bar', '2bars', '4bars'];
const MULTIFX_SHAPES = ['sine', 'saw', 'square'];
const LFO_SHAPES = ['sine', 'saw', 'square'];
const WAVESHAPER_SHAPES = ['smooth', 'analog', 'moshpit', 'foldback', 'chainsaw', 'rectifuzz', 'cyclone'];
const FILTER_KINDS = ['lp', 'bp', 'hp'];
const FILTER_PASSES = { 24: 1, 48: 2, 96: 4 };
const DISTORTION_KINDS = ['hard', 'tube', 'soft', 'clip'];
const EQ_KINDS = ['lowshelf', 'peak', 'highshelf'];
const EQ_CHANNELS = ['both', 'left', 'right', 'oppL', 'oppR'];
const AUTODUCK_SHAPES = ['accel', 'accel2', 'decel', 'decel2', 'scurve', 'scurve2'];
const TRANCE_TIMES = ['1/4', '3/8', '1/2', '3/4', '1/1'];
const TRANCE_BEATS = [0.25, 0.375, 0.5, 0.75, 1];
const TRANCE_MODES = ['stereo', 'pingpong', 'mirror'];
const INV_LR = ['none', 'left', 'right', 'both'];
const INV_MS = ['none', 'mid', 'side', 'both'];
const SPACER_MODES = ['standard', 'outputMs', 'inputMs'];
const COMB_MODES = ['manual', 'midiNote', 'audioPitch'];
const COMB_POLARITY = ['both+', 'left-', 'right-', 'both-'];
const COMB_OFFSETS = ['-2 Oct', '-1 Oct', '0 Oct', '+1 Oct', '+2 Oct'];
const TAPE_STOP_BEATS = ['off', '1/4', '3/8', '1/2', '3/4', '1', '2', '4', '8', '16'];
const DEESSER_MODES = ['split', 'wide'];
const HALFTIME_LENGTHS = ['1/16-bar', '1/8-bar', '1/4-bar', '1/2-bar', '1-bar', '2-bars', '4-bars', '8-bars'];
const HALFTIME_SPEEDS = ['2/3', '1/2', '1/4'];
const MOD_SOURCES = ['envelope', 'lfo', 'random'];
const MOD_DIVISIONS = ['1/8', '1/4', '1/2', 'beat', '2-beats', '4-beats', '8-beats', '16-beats'];
const MOD_SHAPES = ['sine', 'triangle', 'saw', 'square'];
const PITCHER_CHANNELS = ['left', 'both', 'right'];
const PITCHER2_CHANNELS = ['left', 'right', 'both'];
const DYNEQ_SHAPES = ['bell', 'lowShelf', 'highShelf'];
const MBC_STATES = ['on', 'bps', 'mute'];
const MBC_MODES = ['full', 'safe'];

/* ------------------------------------------------------------------ */
/* Catalog-unit normalization (mirrors effectsModel.normalizeParamValue) */
/* ------------------------------------------------------------------ */

/** Merge catalog defaults into raw params and clamp/validate every value. */
export function normalizeHdParams(slug, raw) {
  const def = HONEYDEW_EFFECTS[slug];
  if (!def) return {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const d of def.params) {
    const has = Object.prototype.hasOwnProperty.call(src, d.slug);
    const val = has ? src[d.slug] : d.def;
    if (d.kind === 'float') {
      let n = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(n)) n = d.def;
      if (n < d.min) n = d.min;
      if (n > d.max) n = d.max;
      out[d.slug] = has ? Math.round(n * 1e6) / 1e6 : n;
    } else if (d.kind === 'enum') {
      out[d.slug] = d.choices.some((c) => c[0] === val) ? val : d.def;
    } else if (d.kind === 'bool') {
      out[d.slug] = typeof val === 'boolean' ? val : d.def;
    } else {
      out[d.slug] = val;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Human units → Honeydew reference parameter arrays                   */
/* ------------------------------------------------------------------ */

const encoders = {
  hdEqualizer(p) {
    const out = new Array(24).fill(0);
    for (let i = 0; i < 4; i++) {
      const n = i + 1;
      out[i * 6] = idxOf(EQ_KINDS, p[`kind${n}`], 1);
      out[i * 6 + 1] = idxOf(EQ_CHANNELS, p[`channel${n}`], 0);
      out[i * 6 + 2] = p[`gain${n}`];
      out[i * 6 + 3] = p[`freq${n}`];
      out[i * 6 + 4] = p[`bw${n}`];
    }
    return out;
  },
  hdMultiFx(p) {
    return [
      idxOf(MULTIFX_KINDS, p.kind, 0),
      p.axisX,
      p.axisY,
      idxOf(MULTIFX_RATES, p.lfoRate, 5),
      p.lfoAmount / 100,
      idxOf(MULTIFX_SHAPES, p.lfoShape, 0),
    ];
  },
  hdLimiterLegacy(p) {
    return [(p.threshold + 24) / 24, p.release / 100, (p.outputGain + 24) / 36];
  },
  hdDistortion(p) {
    return [
      p.drive / 100,
      p.bitCrush / 100,
      (p.gain + 24) / 24,
      (p.stereo + 100) / 200,
      idxOf(DISTORTION_KINDS, p.kind, 0),
      (p.bias + 100) / 200,
    ];
  },
  hdGraphicEq(p) {
    return [p.band80, p.band160, p.band375, p.band750, p.band1500, p.band3000, p.band6000, p.band12000];
  },
  hdTunedEq(p) {
    const q = Math.cbrt(clampN((p.bandwidth - 0.1) / 10, 0, 1));
    return [
      idxOf(NOTE_KEYS, p.tuningKey, 0),
      q,
      p.band65, p.band130, p.band261, p.band523,
      p.band1000, p.band2100, p.band4200, p.band8400,
    ];
  },
  hdLimiter(p) {
    return [
      (p.inGain + 24) / 48,
      (p.outGain + 24) / 48,
      Math.pow(clampN((p.release - 0.1) / 1.9, 0, 1), 0.25),
      (p.threshold + 24) / 24,
    ];
  },
  hdCompressor(p) {
    const auto = flag(p.autoGain);
    return [
      (p.threshold + 40) / 40,
      Math.sqrt(clampN((p.ratio - 1) / 19, 0, 1)),
      Math.sqrt(clampN(p.attack / 50, 0, 1)),
      Math.sqrt(clampN((p.release - 10) / 490, 0, 1)),
      auto ? (p.level + 20) / 40 : p.level / 40,
      Math.sqrt(clampN(p.hold / 50, 0, 1)),
      auto,
      (p.inputGain + 20) / 40,
      flag(p.rms),
    ];
  },
  hdFilter(p) {
    // Kernel takes the already-mapped resonance coefficient (0.8 .. 2.8).
    const resV = clampN(p.resonance / 100, 0, 1);
    return [
      p.frequency,
      0.8 + 2 * resV * resV,
      idxOf(FILTER_KINDS, p.kind, 0),
      FILTER_PASSES[p.slope] || 2,
    ];
  },
  hdLeveller(p) {
    const panV = (p.pan + 100) / 200;
    return [
      Math.pow(10, p.gain / 20),
      Math.min(1, 2 * (1 - panV)),
      Math.min(1, 2 * panV),
    ];
  },
  hdAutoduckLegacy(p) {
    return [p.ducking / 100, p.attack / 100, p.curve / 100];
  },
  hdAutoduck(p) {
    return [
      p.ducking / 100,
      p.attack / 100,
      p.curve / 100,
      p.time / 100,
      (p.shift + 50) / 100,
      p.hold / 100,
      idxOf(AUTODUCK_SHAPES, p.shape, 0),
    ];
  },
  hdTremolo(p) {
    return [
      p.amountMax / 100,
      p.amountMin / 100,
      p.phase / 360,
      p.stereoOffset / 360,
      flag(p.sync),
      SYNC_BEATS[idxOf(SYNC_CHOICES, p.rateSync, 5)],
      p.rateFree,
      2 * (p.shape / 100) - 1,
      0.001 + 0.998 * (p.smooth / 100),
      0.001 + 0.998 * ((p.skew + 100) / 200),
      0.999 - 1.998 * (p.width / 100),
    ];
  },
  hdChorus(p) {
    return [
      Math.sqrt(clampN((p.rate - 0.2) / 4, 0, 1)),
      clampN((p.depth / 100 - 0.04) / 0.36, 0, 1),
      p.stereo / 100,
      Math.sqrt(clampN(p.mix / 100, 0, 1)),
    ];
  },
  hdPhaser(p) {
    return [
      LFO_RATE_PERIODS[idxOf(LFO_RATE_CHOICES, p.lfoRate, 1)],
      p.amount / 100,
      p.feedback / 100,
      Math.sqrt(clampN((p.frequency - 50) / 15950, 0, 1)),
      Math.sqrt(clampN(p.mix / 100, 0, 1)),
      flag(p.sync),
      Math.cbrt(clampN((p.speed - 0.1) / 9.9, 0, 1)),
      idxOf(LFO_SHAPES, p.shape, 0),
      p.stereo / 100,
    ];
  },
  hdStereoizer(p) {
    return [
      Math.sqrt(clampN(p.strength / 100, 0, 1)),
      Math.cbrt(clampN(p.timbre / 100, 0, 1)),
      (p.focus + 100) / 200,
      (p.lrDelay + 100) / 200,
      (p.pan + 100) / 200,
    ];
  },
  hdSpacer(p) {
    return [
      0.5 + 0.5 * Math.cbrt(clampN(p.lrDelay / 300, 0, 1)),
      (p.pan + 100) / 200,
      (p.separation + 100) / 200,
      idxOf(INV_LR, p.lrInversion, 0),
      0.5 + 0.5 * Math.pow(clampN(p.msDelay / 100, 0, 1), 1 / 5),
      idxOf(INV_MS, p.msInversion, 0),
      idxOf(SPACER_MODES, p.stereoMode, 0),
    ];
  },
  hdGate(p) {
    return [
      (p.threshold + 60) / 66,
      Math.sqrt(clampN(p.asymmetry / 66, 0, 1)),
      p.attack / 1000,
      p.attackCurve,
      p.release / 1000,
      p.releaseCurve,
      (p.mix + 100) / 200,
      p.hold / 1000,
    ];
  },
  hdTapeDelay(p) {
    return [
      Math.sqrt(clampN(p.time / 1000, 0, 1)),
      p.feedback / 100,
      (p.async + 100) / 200,
      p.mix / 100,
    ];
  },
  hdFlanger(p) {
    return [
      LFO_RATE_PERIODS[idxOf(LFO_RATE_CHOICES, p.lfoRate, 5)],
      flag(p.sync),
      Math.cbrt(clampN((p.speed - 0.1) / 9.9, 0, 1)),
      idxOf(LFO_SHAPES, p.shape, 0),
      p.amount / 100,
      Math.sqrt(clampN(p.delay / 2.5, 0, 1)),
      p.feedback / 100,
      flag(p.invFeedback),
      p.stereo / 100,
      Math.sqrt(clampN(p.mix / 100, 0, 1)),
      flag(p.invMix),
    ];
  },
  hdWowFlutter(p) {
    return [
      (p.wowRate - 0.1) / 4.9,
      SYNC_BEATS[idxOf(SYNC_CHOICES, p.wowRateSync, 1)],
      p.wowAmount / 100,
      (p.flutterRate - 5) / 15,
      SYNC_BEATS[idxOf(SYNC_CHOICES, p.flutterRateSync, 0)],
      p.flutterAmount / 100,
      flag(p.sync),
      (p.randomRate - 0.1) / 9.9,
      p.randomAmount / 100,
    ];
  },
  hdTranceDelay(p) {
    return [
      TRANCE_BEATS[idxOf(TRANCE_TIMES, p.time, 3)],
      p.feedback / 100,
      Math.sqrt(clampN(p.mix / 100, 0, 1)),
      p.filter / 100,
      idxOf(TRANCE_MODES, p.mode, 0),
      (p.inputPan + 100) / 200,
    ];
  },
  hdReverbLegacy(p) {
    return [
      p.decay, p.highDamp, p.mix, p.preDelay, p.roomSize, p.diffusion, p.width,
      p.lowCut, p.highCut, p.inputLevel, p.early, p.dryLevel, p.bassMult, p.modSpeed, p.modAmount,
    ].map((v) => v / 100);
  },
  hdReverb(p) {
    return [
      p.decay / 100,
      p.highDamp / 100,
      p.mix / 100,
      (p.pan + 100) / 200,
      p.early / 100,
      p.preDelay / 100,
      p.roomSize / 100,
      p.diffusion / 100,
      p.width / 100,
      p.lowCut / 100,
      p.highCut / 100,
      p.modSpeed / 100,
      p.modAmount / 100,
      p.wetLevel / 100,
      p.dryLevel / 100,
    ];
  },
  hdReverb2(p) {
    return [
      clampN((p.highCut - 510) / 21580, 0, 1),
      clampN((p.lowCut - 19) / 2981, 0, 1),
      p.size / 100,
      clampN((p.decay - 0.1) / 19.9, 0, 1),
      p.diffusion / 100,
      clampN((p.damping - 510) / 21580, 0, 1),
      p.dry / 125,
      p.er / 125,
      p.wet / 125,
      flag(p.sideInput),
      p.delay / 1000,
      flag(p.tempo),
      p.mod / 100,
      clampN((p.bass - 0.2) / 2.8, 0, 1),
      (p.separation + 100) / 200,
      p.speed / 100,
      clampN((p.cross - 25) / 1975, 0, 1),
      (p.pan + 100) / 200,
    ];
  },
  hdMultibandCompressor(p) {
    const out = new Array(31).fill(0);
    out[0] = 1;
    out[1] = (p.gain + 24) / 48;
    out[2] = clampN(Math.log2(p.lowFreq / 20) / 9, 0, 1);
    out[3] = clampN(Math.log2(p.highFreq / 20) / 9, 0, 1);
    out[4] = flag(p.solo);
    out[5] = Math.sqrt(clampN(p.dryMix / 100, 0, 1));
    const bands = [
      ['low', p.lowIn, p.lowThresh, p.lowRatio, p.lowAttack, p.lowRelease, p.lowGain, p.lowState],
      ['mid', p.midIn, p.midThresh, p.midRatio, p.midAttack, p.midRelease, p.midGain, p.midState],
      ['high', p.highIn, p.highThresh, p.highRatio, p.highAttack, p.highRelease, p.highGain, p.highState],
    ];
    for (let b = 0; b < 3; b++) {
      const [, inGain, thresh, ratio, attack, release, gain, state] = bands[b];
      const base = 6 + b * 7;
      out[base] = (inGain + 24) / 48;
      out[base + 1] = (thresh + 48) / 48;
      out[base + 2] = clampN((ratio - 1) / 30, 0, 1);
      out[base + 3] = Math.sqrt(clampN(attack / 50, 0, 1));
      out[base + 4] = clampN((release - 10) / 990, 0, 1);
      out[base + 5] = (gain + 24) / 48;
      out[base + 6] = idxOf(MBC_STATES, state, 0) / 2;
    }
    out[27] = (p.lowWidth + 100) / 200;
    out[28] = (p.midWidth + 100) / 200;
    out[29] = (p.highWidth + 100) / 200;
    out[30] = p.mode === 'safe' ? 1 : 0;
    return out;
  },
  hdCombFilter(p) {
    return [
      1,
      idxOf(COMB_MODES, p.mode, 0) / 2,
      Math.pow(clampN((p.pitch - 1) / 2499, 0, 1), 0.25),
      p.feedback / 100,
      p.mix / 100,
      (idxOf(COMB_OFFSETS, p.offset, 2) + 2) / 4,
      p.smoothing / 100,
      flag(p.snap),
      idxOf(COMB_POLARITY, p.polarity, 0) / 3,
      (p.asymmetry + 5) / 10,
      (p.pitchOct + 1) / 7,
      idxOf(NOTE_KEYS, p.pitchNote, 0) / 11,
    ];
  },
  hdWaveshaper(p) {
    return [
      1,
      idxOf(WAVESHAPER_SHAPES, p.shape, 0) / 6,
      flag(p.autoGain),
      p.x,
      p.y,
      p.drive / 100,
      (p.postGain + 18) / 36,
      p.stereoSpread / 100,
      p.mix / 100,
      clampN(Math.log(p.highCut / 20) / Math.log(1000), 0, 1),
      clampN(Math.log(p.lowCut / 20) / Math.log(1000), 0, 1),
      (p.bass + 18) / 36,
      clampN(Math.log(p.midFreq / 500) / Math.log(4), 0, 1),
      (p.midGain + 18) / 36,
      (p.treble + 18) / 36,
      idxOf(LFO_SHAPES, p.lfoShape, 0) / 2,
      flag(p.lfoSync),
      idxOf(MULTIFX_RATES, p.lfoRate, 4) / 9,
      Math.cbrt(clampN((p.lfoRateFree - 0.02) / 9.9, 0, 1)),
      p.lfoToX / 100,
      p.lfoToY / 100,
    ];
  },
  hdTapeStop(p) {
    return [
      1,
      p.stopTime / 5000,
      p.startTime / 5000,
      idxOf(TAPE_STOP_BEATS, p.stopBeats, 3) / 9,
      idxOf(TAPE_STOP_BEATS, p.startBeats, 3) / 9,
      flag(p.togglePlay),
      p.warp,
      flag(p.sync),
    ];
  },
  hdSpreader(p) {
    return [
      1,
      clampN(p.width / 2, 0, 1),
      clampN(Math.log10(p.lowBypass / 10) / 3, 0, 1),
      p.monoBass,
      (p.separation + 100) / 200,
    ];
  },
  hdDeEsser(p) {
    return [
      1,
      clampN(Math.log(p.frequency / 2000) / Math.log(6), 0, 1),
      (p.threshold + 60) / 60,
      p.range / 24,
      idxOf(DEESSER_MODES, p.mode, 0),
      flag(p.listen),
    ];
  },
  hdDenoise(p) {
    return [1, p.reduction / 40, p.sensitivity / 100, flag(p.learn)];
  },
  hdDynamicEq(p) {
    const out = new Array(31).fill(0);
    out[0] = 1;
    for (let b = 0; b < 4; b++) {
      const n = b + 1;
      const base = 1 + b * 7;
      out[base] = flag(p[`band${n}On`]);
      out[base + 1] = idxOf(DYNEQ_SHAPES, p[`band${n}Shape`], 0) / 2;
      out[base + 2] = clampN(Math.log(p[`band${n}Freq`] / 20) / Math.log(1000), 0, 1);
      out[base + 3] = clampN(Math.log(p[`band${n}Q`] / 0.1) / Math.log(100), 0, 1);
      out[base + 4] = (p[`band${n}Gain`] + 18) / 36;
      out[base + 5] = (p[`band${n}Thresh`] + 60) / 60;
      out[base + 6] = (p[`band${n}Range`] + 18) / 36;
    }
    out[29] = clampN(Math.log(p.attack / 0.1) / Math.log(1000), 0, 1);
    out[30] = clampN(Math.log(p.release / 10) / Math.log(100), 0, 1);
    return out;
  },
  hdHalfTime(p) {
    return [
      1,
      0,
      p.mix / 100,
      idxOf(HALFTIME_LENGTHS, p.length, 4) / 7,
      idxOf(HALFTIME_SPEEDS, p.speed, 1) / 2,
      p.smooth / 50,
    ];
  },
  hdModulator(p) {
    return [
      1,
      idxOf(MOD_SOURCES, p.source, 0) / 2,
      (p.amount + 100) / 200,
      (p.gain + 24) / 48,
      clampN(Math.log(p.attack) / Math.log(1000), 0, 1),
      clampN(Math.log(p.release / 10) / Math.log(1000), 0, 1),
      flag(p.sync),
      clampN(Math.log(p.rate / 0.05) / Math.log(400), 0, 1),
      idxOf(MOD_DIVISIONS, p.division, 3) / 7,
      idxOf(MOD_SHAPES, p.shape, 0) / 3,
      p.smooth / 100,
    ];
  },
  hdPitcher(p) {
    return [
      1,
      p.speed / 100,
      (p.pitch + 12) / 24,
      (p.fineTune + 50) / 100,
      flag(p.formantMode),
      (Math.log2(p.formantShift) + 1) / 2,
      idxOf(PITCHER_CHANNELS, p.inputChannel, 0) / 2,
      (12 * Math.log2(p.baseFreq / 440) + 1) / 2,
      p.stability / 100,
      p.mix / 100,
      ...NOTE_KEYS.map((k) => flag(p[noteSlug(k, 'bypass')])),
      flag(p.bypassSnapping),
    ];
  },
  hdPitcher2(p) {
    return [
      1,
      ...NOTE_KEYS.map((k) => flag(p[noteSlug(k, 'note')])),
      p.speed / 100,
      0,
      0,
      flag(p.formantMode),
      (p.formantRatio + 100) / 200,
      idxOf(PITCHER2_CHANNELS, p.refChannel, 1) / 2,
      p.stability / 100,
      p.humanization / 100,
      flag(p.snapping),
      p.mix / 100,
      p.sensitivity / 100,
      p.vibrato / 100,
      flag(p.latency),
      flag(p.processSibilants),
    ];
  },
  hdLemonReverb(p) {
    return [
      1,
      p.lowCut, p.highCut, p.predelay, p.room, p.diffusion, p.decay, p.damping,
      p.bass, p.crossover, p.separation, p.dry, p.early, p.wet, p.modSpeed, p.modDepth,
      flag(p.tempoPredelay),
      flag(p.midSide),
    ];
  },
  hdLemonLimiter(p) {
    return [
      1,
      p.gain, p.saturation, p.ceiling, p.limAttack, p.limAttackCurve, p.limRelease,
      p.limReleaseCurve, p.peakWindow, p.compThresh, p.compRatio, p.compKnee,
      p.compAttack, p.compRelease, p.compCurve, p.rmsWindow, p.gateGain, p.gateThresh,
      p.gateRelease,
      flag(p.ceilingSafety),
    ];
  },
};

/** Pure encoders: slug → (params in catalog units) → normalized kernel array. */
export const HD_PARAM_BUILDERS = {};
for (const slug of HD_WORKLET_KINDS) {
  const encode = encoders[slug];
  if (!encode) throw new Error(`[honeydew] missing parameter encoder for ${slug}`);
  HD_PARAM_BUILDERS[slug] = (raw) => encode(normalizeHdParams(slug, raw));
}
for (const slug of Object.keys(encoders)) {
  if (!HD_WORKLET_KINDS.includes(slug)) throw new Error(`[honeydew] encoder for non-worklet kernel ${slug}`);
}

/* ------------------------------------------------------------------ */
/* Web Audio builders                                                   */
/* ------------------------------------------------------------------ */

const makeGain = (ctx, v = 1) => {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
};
const addUpd = (u, slug, fn) => {
  if (!u[slug]) u[slug] = [];
  u[slug].push(fn);
};
function mkFx(input, output, updaters = {}, bag = { worklets: [] }) {
  return {
    input, output, updaters,
    dispose() {
      for (const w of bag.worklets || []) {
        try { w.dispose?.(); } catch { /* noop */ }
      }
    },
  };
}

/** Live worklet-backed builder: parameters are re-encoded on every change. */
function hdWorkletBuilder(slug) {
  const encode = HD_PARAM_BUILDERS[slug];
  return (ctx, rawParams, H) => {
    const input = makeGain(ctx, 1);
    const output = makeGain(ctx, 1);
    const w = H.worklet(slug, encode(rawParams), 1);
    try { input.connect(w.node); w.node.connect(output); } catch { /* fall back to pass-through */ }
    const u = {};
    addUpd(u, '*', (next) => {
      try { w.set(encode(next)); } catch { /* noop */ }
    });
    return mkFx(input, output, u, { worklets: [w] });
  };
}

/** Unity pass-through insert (Tuner, Analyzer and the offline note effects). */
function hdPassThrough(ctx) {
  const input = makeGain(ctx, 1);
  const output = makeGain(ctx, 1);
  try { input.connect(output); } catch { /* noop */ }
  return mkFx(input, output, {});
}

/** 46 Web Audio builders: 39 worklet kernels + 7 non-worklet inserts. */
export const HD_BUILDERS = {};
for (const slug of HD_WORKLET_KINDS) HD_BUILDERS[slug] = hdWorkletBuilder(slug);
for (const slug of ['hdTuner', 'hdAnalyzer', 'hdNoteEcho', 'hdTranspose', 'hdRandomizer', 'hdScale', 'hdArpeggiator']) {
  HD_BUILDERS[slug] = hdPassThrough;
}
