/**
 * Offline checks for the Flayr Tune tuning engine (port of TuneEngine.h).
 *
 * Feeds synthetic voices into the exact DSP source that runs inside the
 * `bl-flayr-tune` AudioWorklet and measures the output pitch, formants,
 * latency, live mode, Graph editor, key learning and robustness.
 * Run with: node tests/flayr.test.mjs (or pnpm test:dsp)
 */
import { FLAYR_TUNE_ENGINE_SRC, FLAYR_TUNE_WORKLET_SRC } from '../src/studio/fx/flayrTuneWorklet.js';
import {
  FLAYR_KEYS, FLAYR_SCALE_NAMES, FLAYR_PRESETS, FLAYR_PARAMS, FLAYR_GRAPH_CAPACITY,
  decodeFlayrInput, encodeFlayrInput, flayrDSPParams, flayrEstimateKey, flayrKnobNorm,
  flayrKnobValueFromNorm, formatFlayrValue, formatFlayrValue as fmt, getFlayrPreset,
  normalizeFlayrGraphEdits, normalizeFlayrTune, applyFlayrPreset, mergeFlayrGraphEdits,
} from '../src/studio/flayrTuneCatalog.js';

const engineApi = new Function(`${FLAYR_TUNE_ENGINE_SRC}; return {
  Engine: FlayrTuneEngine, PitchDetector: FlayrPitchDetector, PitchTrack: FlayrPitchTrack,
  GraphClock: FlayrGraphClock, Fft: FlayrFft, estimateKey: flayrEstimateKey, nextPow2: flayrNextPow2,
};`)();
const { Engine, PitchDetector, PitchTrack, GraphClock, Fft, estimateKey, nextPow2 } = engineApi;

let passed = 0;
const failures = [];
function check(ok, what) {
  if (ok) { passed++; return; }
  failures.push(what);
  console.error(`  [FAIL] ${what}`);
}
let lastT = Date.now();
function section(name) {
  if (process.env.FLAYR_TEST_VERBOSE) {
    const now = Date.now();
    console.log(`  ${String(now - lastT).padStart(5)} ms  ${name}`);
    lastT = now;
  }
}

const TAU = Math.PI * 2;
const SR = 48000;
const A3 = 220.0;
const cents = (c) => Math.pow(2, c / 1200);

/* ------------------------------ generators ------------------------------ */

/** Harmonic-rich "voice" with a pitch curve in Hz over time. */
function voice(sr, seconds, f0) {
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    phase += TAU * f0(i / sr) / sr;
    let v = 0;
    for (let k = 1; k <= 12; k++) v += Math.sin(k * phase) / k * (k === 3 ? 1.4 : 1.0);
    x[i] = 0.25 * v;
  }
  return x;
}

/** Vowel-like voice: harmonics shaped by fixed formants (700 / 1200 / 2600 Hz). */
function vowel(sr, seconds, f0) {
  const g = (f, c, bw) => Math.exp(-0.5 * Math.pow((f - c) / bw, 2));
  const env = (f) => g(f, 700, 130) + 0.6 * g(f, 1200, 150) + 0.3 * g(f, 2600, 250) + 0.02;
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const hz = f0(i / sr);
    phase += TAU * hz / sr;
    let v = 0;
    for (let k = 1; k * hz < 6000; k++) v += env(k * hz) * Math.sin(k * phase);
    x[i] = 0.2 * v;
  }
  return x;
}

/** Spectral centroid of 150..4000 Hz averaged over frames. */
function centroid(y, sr, fromSec) {
  const n = 4096;
  const fft = new Fft();
  fft.init(n);
  const re = new Float32Array(n), im = new Float32Array(n);
  let num = 0, den = 0;
  for (let s = Math.floor(fromSec * sr); s + n < y.length; s += n / 2) {
    for (let i = 0; i < n; i++) {
      re[i] = y[s + i] * (0.5 - 0.5 * Math.cos(TAU * i / n));
      im[i] = 0;
    }
    fft.run(re, im, false);
    for (let b = 1; b < n / 2; b++) {
      const hz = b * sr / n;
      if (hz < 150 || hz > 4000) continue;
      const mag = Math.hypot(re[b], im[b]);
      num += hz * mag;
      den += mag;
    }
  }
  return den > 0 ? num / den : 0;
}

/** Run a mono buffer through the engine in place (returns a new output array). */
function run(e, x, block = 256) {
  const y = new Float32Array(x);
  for (let pos = 0; pos < y.length; pos += block) {
    const n = Math.min(block, y.length - pos);
    e.process([y.subarray(pos, pos + n)], 1, n);
  }
  return y;
}

/** Per-window pitch of the signal in cents relative to refHz. */
function centsTrack(y, sr, refHz, fromSec) {
  const d = new PitchDetector();
  const wi = 1024;
  d.prepare(wi);
  const out = [];
  const minTau = Math.floor(sr / 1500), maxTau = Math.floor(sr / 55);
  for (let s = Math.floor(fromSec * sr); s + 2 * wi < y.length; s += 512) {
    const p = d.detect(y.subarray(s), wi, minTau, maxTau, 0.15);
    if (p > 0) out.push(1200 * Math.log2((sr / p) / refHz));
  }
  return out;
}

/** Pitch track restricted to [fromSec, toSec). */
function centsRange(y, sr, refHz, fromSec, toSec) {
  const end = Math.min(y.length, Math.floor(toSec * sr));
  return centsTrack(y.subarray(0, end), sr, refHz, fromSec);
}

/** Run with the host transport playing from t = 0 so Graph mode can capture/apply. */
function runPlaying(e, x, capture, apply, block = 256) {
  const y = new Float32Array(x);
  for (let pos = 0; pos < y.length; pos += block) {
    e.setTransport(true, pos, capture, apply);
    const n = Math.min(block, y.length - pos);
    e.process([y.subarray(pos, pos + n)], 1, n);
  }
  return y;
}

function median(arr) {
  if (!arr.length) return 1e9;
  const v = Array.from(arr).sort((a, b) => a - b);
  return v[v.length >> 1];
}

function stddev(arr) {
  if (arr.length < 2) return 0;
  let m = 0;
  for (const x of arr) m += x;
  m /= arr.length;
  let s = 0;
  for (const x of arr) s += (x - m) * (x - m);
  return Math.sqrt(s / arr.length);
}

function fresh(e, p, sr = SR) {
  e.prepare(sr, 1);
  e.setParams(p || {});
  return e;
}

function freshReset(e, p, sr = SR) {
  e.prepare(sr, 1);
  e.setParams(p || {});
  e.reset();
  return e;
}

/** Collect finite/peak stats over [from, to). */
function stats(y, from, to) {
  let finite = true, peak = 0;
  const end = Math.min(to, y.length);
  for (let i = from; i < end; i++) {
    const v = y[i];
    if (!Number.isFinite(v)) finite = false;
    else if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  return { finite, peak };
}

/** Best lag SNR of y against x (for delay/transparency checks). */
function bestSnr(y, x, fromL, toL, fromI, toI) {
  let best = -1e9;
  for (let L = fromL; L <= toL; L++) {
    let err = 0, sig = 0;
    for (let i = fromI; i < toI; i++) {
      const d = y[i] - x[i - L];
      err += d * d;
      sig += x[i - L] * x[i - L];
    }
    best = Math.max(best, 10 * Math.log10(sig / Math.max(err, 1e-20)));
  }
  return best;
}

const t0 = Date.now();

/* --------------------------------- tests -------------------------------- */

{
  section('Latency');
  const e = fresh(new Engine(), {});
  const lat = e.getLatencySamples(false);
  check(lat < 0.07 * SR, 'latency under 70 ms');
  check(e.getLatencySamples(true) < 0.0025 * SR, 'live floor latency under 2.5 ms');
}

{
  section('In-tune input passes through unchanged');
  const e = fresh(new Engine(), { retuneMs: 0 });
  const x = voice(SR, 2.0, () => A3);
  const y = run(e, x);
  const L0 = e.getLatencySamples(false);
  const snr = bestSnr(y, x, L0 - 300, L0 + 300, SR, x.length);
  check(snr > 25, 'near-transparent when already in tune');
}

{
  section('Hard tune: 35 cents sharp -> A3');
  const e = fresh(new Engine(), { retuneMs: 0 });
  const y = run(e, voice(SR, 2.0, () => A3 * cents(35)));
  const m = median(centsTrack(y, SR, A3, 0.5));
  check(Math.abs(m) < 4, 'corrected to within 4 cents');
}

{
  section('Scale snap: C major, input 190 Hz -> G3 (196 Hz)');
  const e = fresh(new Engine(), { retuneMs: 0, key: 0, scale: 1 });
  const y = run(e, voice(SR, 2.0, () => 190.0));
  const m = median(centsTrack(y, SR, 196.0, 0.5));
  check(Math.abs(m) < 5, 'snapped to G');
}

{
  section('Removed note: C major minus G, input 190 Hz -> F3 (174.6 Hz)');
  const e = fresh(new Engine(), { retuneMs: 0, key: 0, scale: 1, removedMask: 1 << 7 });
  const y = run(e, voice(SR, 2.0, () => 190.0));
  const m = median(centsTrack(y, SR, 174.614, 0.5));
  check(Math.abs(m) < 5, 'skips the removed G');
}

{
  section('MIDI target: only E held, input A3 -> E3');
  const e = fresh(new Engine(), { retuneMs: 0, midiTarget: true });
  e.setMidiMask(1 << 4);
  const y = run(e, voice(SR, 2.0, () => A3));
  const m = median(centsTrack(y, SR, 164.814, 0.5));
  check(Math.abs(m) < 5, 'follows the MIDI note');
}

{
  section('Transpose +12 with formant preservation');
  const e = fresh(new Engine(), { retuneMs: 0, transpose: 12 });
  const y = run(e, voice(SR, 2.0, () => A3));
  const m = median(centsTrack(y, SR, 440.0, 0.5));
  check(Math.abs(m) < 5, 'octave up');
}

{
  section('Transpose -7 (fifth down)');
  const e = fresh(new Engine(), { retuneMs: 0, transpose: -7 });
  const y = run(e, voice(SR, 2.0, () => A3));
  const m = median(centsTrack(y, SR, 146.832, 0.5));
  check(Math.abs(m) < 5, 'fifth down');
}

const vibrato = (t) => A3 * cents(40.0 * Math.sin(TAU * 5.5 * t));
const vibIn = stddev(centsTrack(run(fresh(new Engine(), { scale: 0, retuneMs: 400, mix: 0 }), voice(SR, 3.0, vibrato)), SR, A3, 0.5));

{
  section('Retune speed vs vibrato (input vibrato +/-40 cents)');
  const sFast = stddev(centsTrack(run(fresh(new Engine(), { retuneMs: 0 }), voice(SR, 3.0, vibrato)), SR, A3, 0.5));
  const sSlow = stddev(centsTrack(run(fresh(new Engine(), { retuneMs: 300 }), voice(SR, 3.0, vibrato)), SR, A3, 0.5));
  check(sFast < 0.3 * vibIn, 'fast retune flattens vibrato');
  check(sSlow > 0.7 * vibIn, 'slow retune keeps vibrato');
}

{
  section('Natural Vibrato +6 dB / -12 dB at slow retune');
  const sUp = stddev(centsTrack(run(fresh(new Engine(), { retuneMs: 300, naturalVibratoDb: 6 }), voice(SR, 3.0, vibrato)), SR, A3, 0.5));
  const sDn = stddev(centsTrack(run(fresh(new Engine(), { retuneMs: 300, naturalVibratoDb: -12 }), voice(SR, 3.0, vibrato)), SR, A3, 0.5));
  check(sUp > 1.5 * vibIn, 'deepens vibrato');
  check(sDn < 0.5 * vibIn, 'reduces vibrato');
}

{
  section('Expression 100%: 40 cents off is left alone, 3 cents off is pulled in');
  const far = median(centsTrack(run(fresh(new Engine(), { retuneMs: 0, expression: 1.0 }), voice(SR, 2.0, () => A3 * cents(40))), SR, A3, 0.5));
  const near = median(centsTrack(run(fresh(new Engine(), { retuneMs: 0, expression: 1.0 }), voice(SR, 2.0, () => A3 * cents(3))), SR, A3, 0.5));
  check(far > 30, 'expressive deviation preserved');
  check(Math.abs(near) < 1.5, 'near-target note corrected');
}

{
  section('Humanize: sustained note settles slower than a short one');
  const curve = (t) => (t < 1.0 ? A3 : 246.942) * cents(30);
  const t0c = centsTrack(run(fresh(new Engine(), { retuneMs: 20, humanize: 0 }), voice(SR, 3.0, curve)), SR, 246.942, 2.0);
  const t1c = centsTrack(run(fresh(new Engine(), { retuneMs: 20, humanize: 1 }), voice(SR, 3.0, curve)), SR, 246.942, 2.0);
  check(Math.abs(median(t0c)) < 4 && Math.abs(median(t1c)) < 12, 'sustained notes still corrected');
}

{
  section('Stability: silence, noise, sweep');
  const e = fresh(new Engine(), {});
  const x = new Float32Array(SR * 2);
  let seed = 1;
  for (let i = SR / 2; i < SR; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    x[i] = ((seed >>> 9) / 8388608.0 - 1.0) * 0.5;
  }
  const sweep = voice(SR, 1.0, (t) => 80.0 * Math.pow(10.0, t));
  x.set(sweep, SR);
  const y = run(e, x, 37);
  const { finite, peak } = stats(y, 0, y.length);
  let silent = 0;
  for (let i = 0; i < SR / 4; i++) silent = Math.max(silent, Math.abs(y[i]));
  check(finite, 'no NaN/Inf');
  check(peak < 2.0, 'no blow-ups');
  check(silent < 1e-6, 'silence stays silent');
}

{
  section('Sample rates 44.1k / 96k hard tune');
  for (const rate of [44100, 96000]) {
    const e = fresh(new Engine(), { retuneMs: 0 }, rate);
    const y = run(e, voice(rate, 2.0, () => A3 * cents(-30)));
    const m = median(centsTrack(y, rate, A3, 0.5));
    check(Math.abs(m) < 5, `corrects at ${rate}`);
  }
}

{
  section('LIVE: in-tune voice, measured delay');
  for (const f0 of [110, 220, 440]) {
    const e = fresh(new Engine(), { retuneMs: 0, liveMode: true });
    const x = voice(SR, 2.0, () => f0);
    const y = run(e, x);
    const snr = bestSnr(y, x, 0, 1200, SR, SR + 9600);
    const delayMs = 1000 * e.getLiveDelaySamples() / SR;
    check(delayMs < 1.5 + 1000 / f0, `live delay <= floor + one period at ${f0} Hz`);
    check(snr > 25, 'live is clean when already in tune');
  }
}

{
  section('LIVE: hard tune, scale snap, transpose, vibrato');
  const liveRun = (p, f0, ref, from = 0.5) => centsTrack(
    run(fresh(new Engine(), { ...p, liveMode: true }), voice(SR, 2.5, f0)), SR, ref, from,
  );
  const m1 = median(liveRun({ retuneMs: 0 }, () => A3 * cents(35), A3));
  const m2 = median(liveRun({ retuneMs: 0, scale: 1 }, () => 190.0, 196.0));
  const m3 = median(liveRun({ retuneMs: 0, transpose: 12 }, () => A3, 440.0));
  const m4 = median(liveRun({ retuneMs: 0, transpose: -12 }, () => A3, 110.0));
  const sv = stddev(liveRun({ retuneMs: 0 }, vibrato, A3));
  check(Math.abs(m1) < 4, 'live hard tune');
  check(Math.abs(m2) < 5, 'live scale snap');
  check(Math.abs(m3) < 5, 'live octave up');
  check(Math.abs(m4) < 5, 'live octave down');
  check(sv < 0.3 * vibIn, 'live flattens vibrato at retune 0');
}

{
  section('LIVE <-> STUDIO switching mid-stream stays stable');
  const e = fresh(new Engine(), { retuneMs: 10 });
  const x = voice(SR, 4.0, vibrato);
  const p = { retuneMs: 10 };
  for (let pos = 0; pos < x.length; pos += 512) {
    p.liveMode = (Math.floor(pos / 24000) % 2) === 1;
    e.setParams(p);
    const n = Math.min(512, x.length - pos);
    e.process([x.subarray(pos, pos + n)], 1, n);
  }
  let finite = true, peak = 0;
  for (const v of x) { if (!Number.isFinite(v)) finite = false; peak = Math.max(peak, Math.abs(v)); }
  check(finite && peak < 2.0, 'no blow-ups while switching');
}

{
  section('Learn Key');
  const learn = (melody) => {
    const e = fresh(new Engine(), { retuneMs: 0 });
    e.beginKeyLearn();
    const f = (t) => 440.0 * Math.pow(2.0, (melody[Math.floor(t / 0.25) % melody.length] - 69) / 12.0);
    run(e, voice(SR, 0.25 * melody.length * 2, f));
    return estimateKey(e.getKeyHistogram());
  };
  const k1 = learn([57, 60, 64, 62, 60, 59, 57, 64, 65, 64, 62, 60, 59, 57, 57, 52]);
  check(k1.ok && k1.key === 9 && k1.minor, 'detects A minor');
  const k2 = learn([64, 68, 71, 69, 68, 66, 64, 71, 73, 71, 68, 66, 63, 64, 64, 59]);
  check(k2.ok && k2.key === 4 && !k2.minor, 'detects E major');
}

{
  section('Formants: +5 semitones on a vowel (centroid relative to input)');
  const x = vowel(SR, 2.5, () => 150.0);
  const c0 = centroid(x, SR, 0.5);
  const shifted = (live, formant, throat, transpose) => run(
    fresh(new Engine(), { retuneMs: 0, liveMode: live, formantPreserve: formant, throat, transpose }), x,
  );
  const liveOn = shifted(true, true, 1.0, 5);
  const rStudio = centroid(shifted(false, true, 1.0, 5), SR, 0.5) / c0;
  const rLiveOff = centroid(shifted(true, false, 1.0, 5), SR, 0.5) / c0;
  const rLiveOn = centroid(liveOn, SR, 0.5) / c0;
  const rThroat = centroid(shifted(true, true, 1.25, 0), SR, 0.5) / c0;
  const pitch = median(centsTrack(liveOn, SR, 146.832 * Math.pow(2, 5 / 12), 0.5));
  check(rLiveOff > 1.15, 'without formant, live moves formants up with pitch');
  check(Math.abs(rLiveOn - 1.0) < 0.08, 'live formant keeps formants in place');
  check(rThroat < 0.92, 'live throat lowers formants');
  check(Math.abs(pitch) < 5, 'live formant still lands the pitch');
  check(rStudio > 0 && Number.isFinite(rStudio), 'studio formant mode produces a finite centroid');
}

{
  section('Formants: high voice (300 Hz) +5 semitones');
  const x = vowel(SR, 2.5, () => 293.665);
  const c0 = centroid(x, SR, 0.5);
  const p = { retuneMs: 0, liveMode: true, transpose: 5 };
  const rOn = centroid(run(fresh(new Engine(), { ...p, formantPreserve: true }), x), SR, 0.5) / c0;
  const rOff = centroid(run(fresh(new Engine(), { ...p, formantPreserve: false }), x), SR, 0.5) / c0;
  check(Math.abs(rOn - 1.0) < 0.08 && rOff > 1.15, 'high voice formants held');
}

{
  section('Formants: live with formant on is clean when already in tune');
  const x = vowel(SR, 2.0, () => 220.0);
  const y = run(fresh(new Engine(), { retuneMs: 0, liveMode: true, formantPreserve: true }), x);
  const snr = bestSnr(y, x, 0, 1200, SR, SR + 9600);
  check(snr > 20, 'near-transparent through the LPC path');
}

{
  section("Graph: timeline when the host's transport can't be trusted");
  const runClock = (host, blocks, n = 512) => {
    const c = new GraphClock();
    let last = c.last;
    let done = 0;
    for (let b = 0; b < blocks; b++, done += n) last = c.next(host(b, done), n);
    return last;
  };
  const H = (hasPosition, playing, hasTime, sample) => ({ hasPosition, playing, hasTime, sample });

  const honest = runClock((b, done) => H(true, true, true, 480000 + done), 10);
  check(honest.rolling && !honest.estimated && honest.sample === 480000 + 9 * 512, 'honest host used as reported');
  const stopped = runClock(() => H(true, false, true, 48000), 10);
  check(!stopped.rolling, "stopped transport doesn't roll");
  const frozen = runClock(() => H(true, true, true, 0), 10);
  check(frozen.rolling && frozen.estimated && frozen.sample === 9 * 512, 'frozen position: counts samples');
  const clockOnly = runClock((b, done) => H(true, false, true, done), 10);
  check(clockOnly.rolling && clockOnly.estimated && clockOnly.sample === 9 * 512, "running clock while 'stopped': rolls");
  const none = runClock(() => H(false, false, false, 0), 10);
  check(none.rolling && none.estimated && none.sample === 9 * 512, 'no playhead: counts samples');
  const noTime = runClock((b) => H(true, b >= 5, false, 0), 10);
  check(noTime.rolling && noTime.sample === 4 * 512, 'no position: counts from playback start');
  const restart = runClock((b) => H(true, b !== 5, true, 0), 10);
  check(restart.rolling && restart.sample === 3 * 512, "restart after stop goes back to the host's position");
  const c = new GraphClock();
  c.next(H(true, true, true, 0), 512);
  const a = c.next(H(true, true, true, 0), 512);
  const z = c.next(H(true, true, true, 0), 0);
  check(z.sample === a.sample && c.next(H(true, true, true, 0), 512).sample === a.sample + 512, 'zero-sample blocks ignored');
}

{
  section('Graph: capture lines up with the host timeline');
  const track = new PitchTrack();
  const e = fresh(new Engine(), { retuneMs: 0 });
  e.setTrack(track);
  runPlaying(e, voice(SR, 2.0, (t) => (t < 1.0 ? A3 : 261.626)), true, false);
  const before = track.inputAt(track.indexFor(0.6));
  const after = track.inputAt(track.indexFor(1.4));
  let change = -1;
  for (let i = track.indexFor(0.8); i < track.indexFor(1.2); i++) {
    if (Number.isFinite(track.inputAt(i)) && track.inputAt(i) > 58.5) { change = i; break; }
  }
  const changeMs = change < 0 ? 1e9 : (track.secondsAt(change) - 1.0) * 1000;
  check(Math.abs(before - 57.0) < 0.05 && Math.abs(after - 60.0) < 0.05, 'captured pitch is right');
  check(Math.abs(changeMs) < 30.0, 'captured timing within 30 ms');
}

for (const live of [false, true]) {
  section(`Graph: drawn D4 over 0.8-1.6 s on an A3 voice (${live ? 'live' : 'studio'})`);
  const track = new PitchTrack();
  for (let i = track.indexFor(0.8); i < track.indexFor(1.6); i++) track.setTarget(i, 62.0, 1);
  const e = fresh(new Engine(), { retuneMs: 0, liveMode: live });
  e.setTrack(track);
  const y = runPlaying(e, voice(SR, 2.2, () => A3), false, true);
  const lat = e.getLatencySamples(live) / SR;
  const inEdit = median(centsRange(y, SR, 293.665, 1.0 + lat, 1.35 + lat));
  const outside = median(centsRange(y, SR, A3, 1.75 + lat, 2.15));
  check(Math.abs(inEdit) < 5, 'follows the drawn pitch');
  check(Math.abs(outside) < 5, 'auto mode resumes after the edit');
}

{
  section("Graph: Note edit keeps the singer's vibrato");
  const track = new PitchTrack();
  for (let i = track.indexFor(0.3); i < track.indexFor(3.0); i++) track.setTarget(i, 60.0, 2);
  const e = fresh(new Engine(), { retuneMs: 0 });
  e.setTrack(track);
  const y = runPlaying(e, voice(SR, 3.0, vibrato), false, true);
  const c = centsRange(y, SR, 261.626, 0.8, 2.9);
  check(Math.abs(median(c)) < 8, 'moved to the drawn note');
  check(stddev(c) > 0.6 * vibIn, 'vibrato kept');
}

{
  section('Unsupported sample rates: silence, no hang, no allocation');
  check(nextPow2(0) === 1 && nextPow2(1000) === 1024, 'nextPow2 basics');
  check(nextPow2(2147483647) === (1 << 30), 'nextPow2 saturates instead of overflowing');
  for (const rate of [0, -1, -48000, NaN, Infinity, 6000, 7559, 1e9, 6.4e10]) {
    const e = new Engine();
    e.prepare(rate, 1);
    const y = run(e, voice(SR, 0.25, () => A3));
    const { finite, peak } = stats(y, 0, y.length);
    check(!e.isPrepared() && e.getLatencySamples(false) === 0 && finite && peak === 0, `rate ${rate} -> unprepared, silent`);
  }
  const e = new Engine();
  e.prepare(48000, 1);
  e.prepare(0, 1);
  let y = run(e, voice(SR, 0.25, () => A3));
  let st = stats(y, 0, y.length);
  check(st.finite && st.peak === 0, 'bad re-prepare -> silent');
  e.prepare(48000, 1);
  y = run(e, voice(SR, 1.0, () => A3));
  st = stats(y, Math.floor(y.length / 2), y.length);
  check(e.isPrepared() && st.finite && st.peak > 0.1, 'recovers after a valid prepare');
}

{
  section('process() with no channels or samples / before prepare()');
  const e = new Engine();
  e.prepare(48000, 2);
  let ok = true;
  try {
    e.process(null, 2, 64);
    e.process([null], 0, 64);
    e.process([null], 1, 0);
  } catch { ok = false; }
  check(ok, '0 channels, null channel array, 0 samples: no crash');
  const u = new Engine();
  const y = run(u, voice(SR, 0.1, () => A3));
  const { finite, peak } = stats(y, 0, y.length);
  check(finite && peak === 0, 'silent, no out-of-bounds write');
}

{
  section('Lowest supported rate (8 kHz), Studio and Live');
  for (const live of [false, true]) {
    const e = freshReset(new Engine(), { liveMode: live }, 8000);
    const y = run(e, voice(8000, 2.0, (t) => 70.0 + 300.0 * t));
    const { finite, peak } = stats(y, 0, y.length);
    check(e.isPrepared() && finite && peak > 0.05 && peak < 2.0, `${live ? 'live' : 'studio'} at 8 kHz runs clean`);
  }
}

{
  section('Non-finite parameters fall back to defaults');
  const tryParams = (p, label) => {
    const e = freshReset(new Engine(), p);
    const y = run(e, voice(SR, 2.0, () => A3 * cents(30)));
    const { finite, peak } = stats(y, Math.floor(y.length / 2), y.length);
    check(finite && peak > 0.05 && peak < 2.0, label);
  };
  tryParams({ mix: NaN }, 'mix = NaN');
  tryParams({ retuneMs: NaN }, 'retune = NaN (studio)');
  tryParams({ retuneMs: NaN, liveMode: true }, 'retune = NaN (live)');
  tryParams({ throat: NaN, liveMode: true }, 'throat = NaN (live)');
  tryParams({ vibDepthCents: 50, vibRateHz: NaN }, 'vibrato rate = NaN');
  tryParams({ outputGain: Infinity }, 'output gain = Inf');
  tryParams({ key: 1 << 30, scale: -5, inputType: 99 }, 'out-of-range key / scale / input type');
  for (const live of [false, true]) {
    for (const big of [1e30, -1e30]) {
      tryParams({
        liveMode: live, naturalVibratoDb: big, transpose: big, concertA: big, throat: big,
        retuneMs: big, humanize: big, expression: big, tracking: big, vibRateHz: big,
        vibDepthCents: big, vibDelayMs: big,
      }, `every parameter at ${big > 0 ? '+' : '-'}1e30${live ? ' (live)' : ''}`);
    }
  }
  tryParams({ naturalVibratoDb: 1e30, liveMode: true }, 'natural vibrato +1e30 dB (live)');
}

{
  section('NaN / Inf input samples never reach the output');
  for (const live of [false, true]) {
    for (const bad of [NaN, Infinity]) {
      const e = freshReset(new Engine(), { liveMode: live });
      const x = voice(SR, 3.0, () => A3);
      x[SR + 7] = bad;
      const y = run(e, x, 512);
      const all = stats(y, 0, y.length);
      const late = stats(y, 2 * SR, y.length);
      check(all.finite && late.peak > 0.1, `${live ? 'live' : 'studio'} ${Number.isNaN(bad) ? 'NaN' : 'Inf'} input: finite output, audio recovers`);
    }
  }
}

{
  section('Output is hard-limited');
  const e = fresh(new Engine(), { outputGain: 1000 });
  const y = run(e, voice(SR, 1.0, () => A3));
  const { finite, peak } = stats(y, 0, y.length);
  check(finite && peak <= 4.0 + 1e-6, 'peak <= 4.0');
}

/* ---------------------------- catalog / codec --------------------------- */

{
  section('Catalog, presets, graph edits and capture codec');
  check(FLAYR_KEYS.length === 12 && FLAYR_KEYS[9] === 'A', '12 keys in semitone order');
  check(FLAYR_SCALE_NAMES.length === 13 && FLAYR_SCALE_NAMES[1].toLowerCase().includes('major'), '13 scales with Major at index 1');
  check(Object.keys(FLAYR_PARAMS).length === 13, '13 knob parameters');
  check(FLAYR_PRESETS.length === 8 && FLAYR_PRESETS.every((p) => getFlayrPreset(p.id) === p), '8 presets resolve by id');
  check(FLAYR_GRAPH_CAPACITY === 360000, 'graph capacity 30 min at 5 ms');

  const def = normalizeFlayrTune(null);
  check(def.enabled === false && def.live === false && def.key === 0 && def.scale === 0 && def.retune === 20 && def.removed.length === 12, 'default config normalized');
  const clamped = normalizeFlayrTune({
    enabled: 'yes', key: 99, scale: -3, retune: 99999, humanize: 'x', transpose: 99, concertA: 10,
    removed: [true, false, true, false, false, false, false, true], live: true, midiTarget: 1,
    graphEdits: [[5, 62, 1], [-1, 60, 1], [2, 200, 9], ['x', 60, 2]], graphInput: 'not-base64!!',
  });
  check(clamped.enabled && clamped.key === 11 && clamped.scale === 0 && clamped.retune === 400 && clamped.humanize === 0 && clamped.transpose === 12 && clamped.concertA === 430 && clamped.live && clamped.midiTarget, 'out-of-range config clamped');
  check(clamped.removed[0] && clamped.removed[2] && clamped.removed[7] && !clamped.removed[1], 'removed pitch classes stored');
  check(clamped.graphEdits.length === 1 && clamped.graphEdits[0][0] === 5 && clamped.graphEdits[0][1] === 62 && clamped.graphEdits[0][2] === 1, 'invalid graph edits stripped');
  check(clamped.graphInput === '', 'invalid graphInput stripped');

  const norm = normalizeFlayrTune({
    enabled: true, key: 2, scale: 2, retune: 55.5, humanize: 25, expression: 10, natvib: -6,
    formantShift: -2.5, transpose: -7, concertA: 442.5, tracking: 75, vibRate: 6.25, vibDepth: 20,
    vibDelay: 250, mix: 80, output: -3, inputType: 2, formant: false, midiTarget: true, live: true,
    graph: true, armed: true, graphEdits: [[0, 60, 1]],
  });
  check(norm.enabled && norm.key === 2 && norm.scale === 2 && norm.retune === 55.5 && norm.humanize === 25 && norm.expression === 10 && norm.natvib === -6 && norm.formantShift === -2.5 && norm.transpose === -7 && norm.concertA === 442.5 && norm.tracking === 75 && norm.vibRate === 6.25 && norm.vibDepth === 20 && norm.vibDelay === 250 && norm.mix === 80 && norm.output === -3 && norm.inputType === 2 && norm.formant === false, 'valid config coerced and kept');
  check(norm.midiTarget && norm.live && norm.graph && norm.armed && norm.graphEdits.length === 1, 'mode flags and edits kept');

  const presetCfg = applyFlayrPreset(def, 'hard-tune');
  check(presetCfg.retune === 0 && presetCfg.preset === 'hard-tune' && presetCfg.enabled === false, 'preset applies its parameters');
  const dsp = flayrDSPParams(norm);
  check(dsp.key === 2 && dsp.scale === 2 && dsp.retuneMs === 55.5 && dsp.humanize === 0.25 && dsp.expression === 0.1 && dsp.naturalVibratoDb === -6 && dsp.transpose === -7 && dsp.concertA === 442.5 && dsp.tracking === 0.75 && dsp.vibRateHz === 6.25 && dsp.vibDepthCents === 20 && dsp.vibDelayMs === 250 && dsp.mix === 0.8 && dsp.liveMode === true && dsp.midiTarget === true, 'DSP params mirror config');
  check(Math.abs(dsp.throat - Math.pow(2, 2.5 / 12)) < 1e-9 && Math.abs(dsp.outputGain - Math.pow(10, -3 / 20)) < 1e-9 && dsp.formantPreserve === false, 'formant shift and output gain converted');

  for (const k of Object.keys(FLAYR_PARAMS)) {
    const p = FLAYR_PARAMS[k];
    const mid = (p.min + p.max) / 2;
    const normN = flayrKnobNorm(k, mid);
    check(normN > 0 && normN < 1 && Number.isFinite(flayrKnobValueFromNorm(k, normN)), `${k} knob norm round-trip`);
    check(typeof fmt(k, mid) === 'string' && fmt(k, mid).length > 0, `${k} value formats`);
  }

  const base = normalizeFlayrGraphEdits([[0, 60, 1], [10, 64, 2]]);
  const merged = mergeFlayrGraphEdits(base, [[10, NaN, 0], [20, 67, 1]]);
  check(merged.length === 2 && merged[0][0] === 0 && merged[1][0] === 20 && merged[1][1] === 67, 'merge graph edits applies erase and insert');

  const samples = new Float32Array(24);
  for (let i = 0; i < 24; i++) samples[i] = i === 7 || i === 21 ? NaN : 57 + i / 50;
  const encoded = encodeFlayrInput(samples);
  const decoded = decodeFlayrInput(encoded);
  check(typeof encoded === 'string' && encoded.length === 64, 'graph input encodes to base64');
  check(decoded.extent === 24 && decoded.samples.length === 24 && Math.abs(decoded.samples[3] - samples[3]) < 1e-6 && Number.isNaN(decoded.samples[7]) && Number.isNaN(decoded.samples[21]), 'graph input round-trips quantized notes and NaN');
  check(decodeFlayrInput('').samples.length === 0 && decodeFlayrInput('@@@').samples.length === 0, 'invalid graph input decodes to empty');
  const trailing = new Float32Array([60, 62, NaN, NaN]);
  check(decodeFlayrInput(encodeFlayrInput(trailing)).extent === 2, 'trailing silence trims graph input');

  const hist = new Array(12).fill(0); hist[9] = 8; hist[0] = 6; hist[4] = 5; hist[2] = 4; hist[7] = 4;
  const est = flayrEstimateKey(hist);
  check(est.ok && est.key === 9 && est.minor, 'Krumhansl estimator finds A minor');
  check(flayrEstimateKey(new Array(12).fill(0)).ok === false, 'flat histogram has no key');

  check(FLAYR_TUNE_WORKLET_SRC.includes("type === 'graphEdits'") && FLAYR_TUNE_WORKLET_SRC.includes('class FlayrTuneProcessor'), 'worklet processor source includes graph message and processor class');
}

const ms = Date.now() - t0;
if (failures.length) {
  console.error(`\n❌ Flayr Tune DSP tests failed: ${failures.length} failure(s), ${passed} passed (${ms} ms)`);
  process.exitCode = 1;
} else {
  console.log(`✅ Flayr Tune DSP tests passed: ${passed} checks (${ms} ms)`);
}
