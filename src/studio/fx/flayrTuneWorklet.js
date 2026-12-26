/**
 * Flayr Tune DSP engine + AudioWorklet processor source.
 *
 * JavaScript translation of TuneEngine.h / PluginProcessor.cpp from Flayr Tune
 * by Flayr Labs (https://github.com/FlayrLabs/flayr-tune), licensed AGPL-3.0.
 * The engine source is a string so the exact same DSP can be evaluated in Node
 * tests and loaded inside an AudioWorklet via a Blob URL (live + offline).
 */

export const FLAYR_TUNE_ENGINE_SRC = String.raw`
function flayrNextPow2(v) {
  var p = 1;
  while (p < v && p <= 1073741823) p *= 2;
  return p;
}

function flayrScaleIntervals(scale) {
  switch (scale) {
    case 1: return 0xab5;
    case 2: return 0x5ad;
    case 3: return 0x9ad;
    case 4: return 0xaad;
    case 5: return 0x6ad;
    case 6: return 0x5ab;
    case 7: return 0xad5;
    case 8: return 0x6b5;
    case 9: return 0x56b;
    case 10: return 0x295;
    case 11: return 0x4a9;
    case 12: return 0x4e9;
    default: return 0x0fff;
  }
}

function flayrScalePitchClasses(key, scale) {
  var rel = flayrScaleIntervals(scale);
  var absM = 0;
  for (var i = 0; i < 12; i++) if ((rel >> i) & 1) absM |= 1 << ((i + key) % 12);
  return absM & 0x0fff;
}

function flayrNoteNames(pc) {
  var names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[((pc % 12) + 12) % 12];
}

function flayrEngineDefaultParams() {
  return {
    retuneMs: 20, humanize: 0, expression: 0, naturalVibratoDb: 0,
    key: 0, scale: 0, removedMask: 0, midiTarget: false,
    transpose: 0, concertA: 440, formantPreserve: true, throat: 1,
    tracking: 0.5, inputType: 1, vibRateHz: 5.5, vibDepthCents: 0,
    vibDelayMs: 400, mix: 1, outputGain: 1, liveMode: false
  };
}

function flayrEstimateKey(hist) {
  var major = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var minorP = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  var h = new Array(12);
  var total = 0;
  for (var i = 0; i < 12; i++) { h[i] = Number.isFinite(hist[i]) ? hist[i] : 0; total += h[i]; }
  if (total < 0.5) return { ok: false, key: 0, minor: false };
  var corr = function (profile, root) {
    var mx = 0, my = 0;
    for (var k = 0; k < 12; k++) { mx += h[(k + root) % 12]; my += profile[k]; }
    mx /= 12; my /= 12;
    var sxy = 0, sxx = 0, syy = 0;
    for (var k = 0; k < 12; k++) {
      var dx = h[(k + root) % 12] - mx, dy = profile[k] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    return sxx > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  };
  var best = -2, key = 0, minor = false;
  for (var root = 0; root < 12; root++) {
    for (var m = 0; m < 2; m++) {
      var r = corr(m ? minorP : major, root);
      if (r > best) { best = r; key = root; minor = m === 1; }
    }
  }
  return { ok: true, key: key, minor: minor };
}

class FlayrFft {
  init(size) {
    this.n = size;
    var bits = 0;
    while ((1 << bits) < size) bits++;
    this.rev = new Int32Array(size);
    for (var i = 0; i < size; i++) {
      var r = 0;
      for (var b = 0; b < bits; b++) if ((i >> b) & 1) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
    var half = size >> 1;
    this.twRe = new Float32Array(half);
    this.twIm = new Float32Array(half);
    for (var k = 0; k < half; k++) {
      var ang = -2 * Math.PI * k / size;
      this.twRe[k] = Math.cos(ang);
      this.twIm[k] = Math.sin(ang);
    }
  }
  run(ar, ai, inverse) {
    var n = this.n, rev = this.rev, twRe = this.twRe, twIm = this.twIm;
    for (var i = 0; i < n; i++) {
      var j = rev[i];
      if (i < j) {
        var tr = ar[i]; ar[i] = ar[j]; ar[j] = tr;
        var ti = ai[i]; ai[i] = ai[j]; ai[j] = ti;
      }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var half = len >> 1, step = n / len;
      for (var base = 0; base < n; base += len) {
        for (var k = 0; k < half; k++) {
          var tw = k * step;
          var wr = twRe[tw], wi = inverse ? -twIm[tw] : twIm[tw];
          var u = base + k, v = u + half;
          var ur = ar[u], ui = ai[u];
          var vr = ar[v], vi = ai[v];
          var xr = vr * wr - vi * wi;
          var xi = vr * wi + vi * wr;
          ar[u] = ur + xr; ai[u] = ui + xi;
          ar[v] = ur - xr; ai[v] = ui - xi;
        }
      }
    }
    if (inverse) {
      var s = 1 / n;
      for (var q = 0; q < n; q++) { ar[q] *= s; ai[q] *= s; }
    }
  }
}

class FlayrPitchDetector {
  constructor() { this.wi = 0; this.fft = new FlayrFft(); }
  prepare(wi) {
    this.wi = wi;
    this.fft.init(2 * wi);
    var n = 2 * wi;
    this.aRe = new Float32Array(n);
    this.aIm = new Float32Array(n);
    this.bRe = new Float32Array(n);
    this.bIm = new Float32Array(n);
    this.cmnd = new Float32Array(n);
    this.cmnd.fill(1);
    this.energy = new Float64Array(n + 1);
  }
  static segmentLength(intLen, maxTau) { return intLen + maxTau + 2; }
  detect(x, intLen, minTau, maxTau, threshold) {
    var wi = this.wi, n = 2 * wi;
    intLen = Math.min(wi, Math.max(16, intLen));
    maxTau = Math.min(maxTau, n - intLen - 2);
    minTau = Math.max(2, minTau);
    if (minTau >= maxTau) return 0;
    var len = intLen + maxTau + 2;
    var aRe = this.aRe, aIm = this.aIm, bRe = this.bRe, bIm = this.bIm;
    for (var i = 0; i < n; i++) {
      aRe[i] = i < intLen ? x[i] : 0;
      aIm[i] = 0;
      bRe[i] = i < len ? x[i] : 0;
      bIm[i] = 0;
    }
    this.fft.run(aRe, aIm, false);
    this.fft.run(bRe, bIm, false);
    for (var j = 0; j < n; j++) {
      var ar = aRe[j], ai = aIm[j], br = bRe[j], bi = bIm[j];
      aRe[j] = ar * br + ai * bi;
      aIm[j] = ar * bi - ai * br;
    }
    this.fft.run(aRe, aIm, true);
    var energy = this.energy;
    energy[0] = 0;
    for (var e = 0; e < len; e++) energy[e + 1] = energy[e] + x[e] * x[e];
    var e0 = energy[intLen];
    if (e0 < 1e-10 * intLen) return 0;
    var cmnd = this.cmnd;
    cmnd[0] = 1;
    var running = 0;
    for (var tau = 1; tau <= maxTau + 1; tau++) {
      var et = energy[tau + intLen] - energy[tau];
      var dt = Math.max(0, e0 + et - 2 * aRe[tau]);
      running += dt;
      cmnd[tau] = running > 0 ? dt * tau / running : 1;
    }
    var best = -1;
    for (var t = minTau; t <= maxTau; t++) {
      if (cmnd[t] < threshold) {
        while (t + 1 <= maxTau && cmnd[t + 1] < cmnd[t]) t++;
        best = t;
        break;
      }
    }
    if (best < 0) return 0;
    var s0 = cmnd[best - 1], s1 = cmnd[best], s2 = cmnd[best + 1];
    var denom = s0 - 2 * s1 + s2;
    var shift = Math.abs(denom) > 1e-9 ? 0.5 * (s0 - s2) / denom : 0;
    shift = Math.min(1, Math.max(-1, shift));
    return best + shift;
  }
}

class FlayrLpcFormant {
  constructor() {
    this.K = 48;
    this.sr = 48000; this.smoothingHz = 0; this.order = 20; this.win = 1008;
    this.lagWin = new Float64Array(49);
    this.kTarget = new Float32Array(49); this.kWarpTarget = new Float32Array(49);
    this.kCur = new Float32Array(49); this.kWarpCur = new Float32Array(49);
    this.anaState = [new Float32Array(49), new Float32Array(49)];
    this.synState = [new Float32Array(49), new Float32Array(49)];
    this.gainTarget = 1; this.gainCur = 1; this.smooth = 0.01;
    this._r = new Float64Array(49); this._a = new Float64Array(49); this._prev = new Float64Array(49);
    this._buf = null; this._win = null; this.histLen = 0; this.histMask = 0;
  }
  prepare(sampleRate, historyLength) {
    var K = this.K;
    this.sr = sampleRate;
    this.histLen = flayrNextPow2(historyLength);
    this.histMask = this.histLen - 1;
    this.histK = new Float32Array(this.histLen * (K + 1));
    this.histKW = new Float32Array(this.histLen * (K + 1));
    this.histGain = new Float32Array(this.histLen);
    this.histGain.fill(1);
    this.order = Math.min(K, Math.max(16, Math.round(this.sr / 2400)));
    this.win = Math.round(0.021 * this.sr);
    this._win = new Float32Array(this.win);
    for (var i = 0; i < this.win; i++) this._win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / this.win);
    this._buf = new Float32Array(this.win);
    this.smoothingHz = 0;
    this.setSmoothing(250);
    this.smooth = 1 - Math.exp(-1 / (0.002 * this.sr));
    this.reset();
  }
  reset() {
    this.kTarget.fill(0); this.kWarpTarget.fill(0); this.kCur.fill(0); this.kWarpCur.fill(0);
    for (var c = 0; c < 2; c++) { this.anaState[c].fill(0); this.synState[c].fill(0); }
    this.gainTarget = this.gainCur = 1;
    if (this.histK) this.histK.fill(0);
    if (this.histKW) this.histKW.fill(0);
    if (this.histGain) this.histGain.fill(1);
  }
  setSmoothing(hz) {
    if (Math.abs(hz - this.smoothingHz) < 1) return;
    this.smoothingHz = hz;
    for (var k = 0; k <= this.K; k++) {
      var w = 2 * Math.PI * hz * k / this.sr;
      this.lagWin[k] = Math.exp(-0.5 * w * w);
    }
  }
  update(at, newest, formantScale) {
    var win = this.win, winArr = this._win, buf = this._buf;
    for (var i = 0; i < win; i++) buf[i] = winArr[i] * at(newest - (win - 1 - i));
    var e1 = this._levinson(this.kTarget);
    if (e1 < 0) return;
    if (Math.abs(formantScale - 1) < 1e-3) {
      this.kWarpTarget.set(this.kTarget);
      this.gainTarget = 1;
      return;
    }
    for (var j = 0; j < win; j++) buf[j] = winArr[j] * at(newest - (win - 1 - j) * formantScale);
    var e2 = this._levinson(this.kWarpTarget);
    if (e2 >= 0) {
      this.gainTarget = Math.min(4, Math.max(0.25, Math.sqrt(e2 / Math.max(e1, 1e-12))));
    }
  }
  _levinson(kOut) {
    var r = this._r, a = this._a, prev = this._prev, buf = this._buf, lag = this.lagWin;
    var order = this.order, win = this.win;
    for (var k = 0; k <= order; k++) {
      var sum = 0;
      for (var i = k; i < win; i++) sum += buf[i] * buf[i - k];
      r[k] = sum * lag[k];
    }
    if (r[0] < 1e-9) return -1;
    r[0] *= 1.0001;
    a[0] = 1;
    var err = r[0];
    for (var m = 1; m <= order; m++) {
      var acc = r[m];
      for (var q = 1; q < m; q++) acc += a[q] * r[m - q];
      var km = Math.min(0.995, Math.max(-0.995, -acc / err));
      for (var z = 0; z <= m; z++) prev[z] = a[z];
      for (var y = 1; y < m; y++) a[y] = prev[y] + km * prev[m - y];
      a[m] = km;
      err *= (1 - km * km);
      kOut[m] = km;
    }
    return err;
  }
  tick(n) {
    var K1 = this.K + 1;
    var slot = (n & this.histMask) * K1;
    var order = this.order, smooth = this.smooth;
    for (var m = 1; m <= order; m++) {
      this.kCur[m] += smooth * (this.kTarget[m] - this.kCur[m]);
      this.kWarpCur[m] += smooth * (this.kWarpTarget[m] - this.kWarpCur[m]);
      this.histK[slot + m] = this.kCur[m];
      this.histKW[slot + m] = this.kWarpCur[m];
    }
    this.gainCur += smooth * (this.gainTarget - this.gainCur);
    this.histGain[n & this.histMask] = this.gainCur;
  }
  whiten(c, x) {
    var st = this.anaState[c], order = this.order, kCur = this.kCur;
    var f = x, bNew = x;
    for (var m = 1; m <= order; m++) {
      var bOld = st[m - 1];
      var k = kCur[m];
      var fNext = f + k * bOld;
      var bNext = bOld + k * f;
      st[m - 1] = bNew;
      bNew = bNext;
      f = fNext;
    }
    return f;
  }
  colour(c, e, sourceIndex) {
    var at = (sourceIndex > 0 ? sourceIndex : 0) & this.histMask;
    var base = at * (this.K + 1);
    var k = this.histKW, st = this.synState[c], order = this.order;
    var f = e;
    for (var m = order; m >= 1; m--) {
      f -= k[base + m] * st[m - 1];
      st[m] = st[m - 1] + k[base + m] * f;
    }
    st[0] = f;
    return f * this.histGain[at];
  }
}

class FlayrPitchTrack {
  constructor() {
    this.GRID = 0.005;
    this.CAP = 360000;
    this.NONE = 0; this.EXACT = 1; this.NOTE = 2;
    this.input = null; this.target = null; this.mode = null;
    this.extent = 0;
  }
  _alloc() {
    if (!this.input) {
      this.input = new Float32Array(this.CAP); this.input.fill(NaN);
      this.target = new Float32Array(this.CAP); this.target.fill(NaN);
      this.mode = new Uint8Array(this.CAP);
    }
  }
  indexFor(seconds) { return Math.round(seconds / this.GRID); }
  secondsAt(index) { return index * this.GRID; }
  valid(i) { return i >= 0 && i < this.CAP; }
  inputAt(i) { return this.valid(i) && this.input ? this.input[i] : NaN; }
  targetAt(i) { return this.valid(i) && this.target ? this.target[i] : NaN; }
  modeAt(i) { return this.valid(i) && this.mode ? this.mode[i] : 0; }
  getExtent() { return this.extent; }
  setInput(i, note) {
    if (!this.valid(i)) return;
    this._alloc();
    this.input[i] = note;
    if (i >= this.extent) this.extent = i + 1;
  }
  setTarget(i, note, m) {
    if (!this.valid(i)) return;
    this._alloc();
    this.target[i] = note;
    this.mode[i] = Number.isFinite(note) ? m : 0;
    if (Number.isFinite(note) && i >= this.extent) this.extent = i + 1;
  }
  clearEdits() {
    if (!this.target) return;
    for (var i = 0; i < this.CAP; i++) { this.target[i] = NaN; this.mode[i] = 0; }
  }
  clearAll() {
    if (this.input) {
      this.input.fill(NaN); this.target.fill(NaN); this.mode.fill(0);
    }
    this.extent = 0;
  }
}

class FlayrGraphClock {
  constructor() { this.reset(); }
  reset() {
    this.last = { rolling: false, sample: 0, estimated: false };
    this.counter = 0; this.prevSample = 0; this.prevBlock = 0; this.advancingRuns = 0;
    this.hadTime = false; this.wasPlaying = false;
  }
  next(h, numSamples) {
    if (numSamples <= 0) return this.last;
    var r;
    if (!h.hasPosition) {
      r = { rolling: true, sample: this.counter, estimated: true };
    } else if (!h.hasTime || !Number.isFinite(h.sample)) {
      r = { rolling: !!h.playing, sample: this.wasPlaying ? this.counter : 0, estimated: true };
    } else if (h.playing) {
      var frozen = this.hadTime && this.wasPlaying && Math.abs(h.sample - this.prevSample) < 0.5;
      r = frozen ? { rolling: true, sample: this.counter, estimated: true }
                 : { rolling: true, sample: h.sample, estimated: false };
    } else {
      var advancing = this.hadTime && Math.abs(h.sample - (this.prevSample + this.prevBlock)) < 0.5;
      this.advancingRuns = advancing ? Math.min(this.advancingRuns + 1, 2) : 0;
      var clockOnly = this.advancingRuns >= 2;
      r = { rolling: clockOnly, sample: h.sample, estimated: clockOnly };
    }
    if (!h.hasPosition || !h.hasTime || h.playing) this.advancingRuns = 0;
    this.hadTime = !!(h.hasPosition && h.hasTime && Number.isFinite(h.sample));
    this.wasPlaying = !!(h.hasPosition && h.playing);
    this.prevSample = this.hadTime ? h.sample : 0;
    this.prevBlock = numSamples;
    this.counter = r.sample + numSamples;
    this.last = r;
    return r;
  }
}

class FlayrTuneEngine {
  constructor() {
    this.prepared = false;
    this.params = flayrEngineDefaultParams();
    this.sr = 48000; this.pMax = 800; this.unvoicedPeriod = 240;
    this.chans = 2; this.wi = 1024; this.hop = 128; this.lookBehind = 0; this.latency = 0;
    this.ringSize = 0; this.ringMask = 0;
    this.written = 0; this.hopCounter = 0;
    this.detector = new FlayrPitchDetector();
    this.lpc = new FlayrLpcFormant();
    this.in = [null, null]; this.acc = [null, null]; this.residual = [null, null];
    this.mono = null; this.wsum = null; this.segment = null;
    this.liveFadeLen = 58; this.liveMinDelay = 66; this.liveFadePos = 0;
    this.liveRead = 0; this.liveReadB = 0; this.liveRatio = 1; this.liveRatioSm = 1;
    this.livePeriod = 240; this.liveFading = false; this.modeBlend = 0;
    this.liveFormantBlend = 1;
    this.formantGuard = [{ raw: 0, formant: 0 }, { raw: 0, formant: 0 }];
    this.timeline = [];
    for (var i = 0; i < 64; i++) this.timeline.push({ time: 0, period: 240, ratio: 1, formant: 1, voiced: false });
    this.tlHead = 0; this.tlCount = 0;
    this.synPos = 0; this.anaPos = 0;
    this.wasVoiced = false; this.glitchHeld = false;
    this.corr = 0; this.center = 0; this.lastNote = 0;
    this.vibCenter1 = 0; this.vibCenter2 = 0; this.slopeSm = 0;
    this.liveAnalysisLagSec = 0; this.trackedPeriod = 0;
    this.target = -1; this.heldSec = 0; this.vibPhase = 0;
    this.midiMask = 0; this.activeMask = 0x0fff;
    this.keyHist = new Float32Array(12);
    this.keyLearning = false; this.keyClearRequested = false; this.liveDelayNow = 0;
    this.track = null;
    this.hostPlaying = false; this.graphCapture = false; this.graphApply = false;
    this.hostAtBlock = 0; this.writtenAtBlock = 0;
    this.display = [];
    for (var d = 0; d < 2048; d++) this.display.push({ inNote: 0, outNote: 0, targetNote: -1, voiced: 0 });
    this.dispWrite = 0; this.dispRead = 0;
    this._lookup = { time: 0, period: 240, ratio: 1, formant: 1, voiced: false };
    this._entry = { time: 0, period: 240, ratio: 1, formant: 1, voiced: false };
    this.capSize = 8192; this.capIdx = new Int32Array(this.capSize);
    this.capVal = new Float32Array(this.capSize); this.capHead = 0; this.capCount = 0;
    this._monoReader = (pos) => this.readAt(this.mono, pos);
  }
  static isSupportedRate(sr) {
    return Number.isFinite(sr) && sr >= 8000 && sr <= 768000;
  }
  prepare(sampleRate, numChannels) {
    if (!FlayrTuneEngine.isSupportedRate(sampleRate)) { this.prepared = false; return; }
    this.sr = sampleRate;
    this.chans = Math.min(2, Math.max(1, numChannels | 0));
    this.pMax = this.sr / 60;
    this.wi = flayrNextPow2(Math.ceil(this.pMax) + 2);
    this.detector.prepare(this.wi);
    this.hop = Math.max(64, flayrNextPow2(Math.floor(this.sr / 400)));
    this.lookBehind = Math.ceil(1.5 * this.wi) + 2;
    this.latency = this.lookBehind + Math.ceil(1.5 * this.pMax) + 4;
    this.ringSize = flayrNextPow2(this.latency + 4 * this.wi + 4096);
    this.ringMask = this.ringSize - 1;
    this.unvoicedPeriod = this.sr * 0.005;
    this.liveFadeLen = Math.max(16, Math.round(0.0012 * this.sr));
    this.liveMinDelay = this.liveFadeLen + 8;
    for (var c = 0; c < 2; c++) {
      this.in[c] = new Float32Array(this.ringSize);
      this.acc[c] = new Float32Array(this.ringSize);
      this.residual[c] = new Float32Array(this.ringSize);
    }
    this.lpc.prepare(this.sr, this.liveMinDelay + Math.ceil(this.pMax) * 2 + 4 * this.liveFadeLen + 64);
    this.mono = new Float32Array(this.ringSize);
    this.wsum = new Float32Array(this.ringSize);
    this.segment = new Float32Array(2 * this.wi);
    this.prepared = true;
    this.reset();
  }
  isPrepared() { return this.prepared; }
  reset() {
    for (var c = 0; c < 2; c++) {
      if (this.in[c]) this.in[c].fill(0);
      if (this.acc[c]) this.acc[c].fill(0);
      if (this.residual[c]) this.residual[c].fill(0);
    }
    this.lpc.reset();
    this.formantGuard[0].raw = this.formantGuard[0].formant = 0;
    this.formantGuard[1].raw = this.formantGuard[1].formant = 0;
    this.liveFormantBlend = this.params.formantPreserve ? 1 : 0;
    if (this.mono) this.mono.fill(0);
    if (this.wsum) this.wsum.fill(0);
    this.written = 0; this.hopCounter = 0;
    this.synPos = this.anaPos = 0;
    this.tlCount = this.tlHead = 0;
    this.wasVoiced = false;
    this.corr = this.center = this.lastNote = this.vibCenter1 = this.vibCenter2 = this.slopeSm = 0;
    this.trackedPeriod = 0; this.target = -1; this.heldSec = 0; this.vibPhase = 0;
    this.glitchHeld = false;
    this.liveRead = -this.liveMinDelay; this.liveReadB = 0;
    this.liveFading = false; this.liveFadePos = 0;
    this.liveRatio = this.liveRatioSm = 1;
    this.livePeriod = this.unvoicedPeriod;
    this.modeBlend = this.params.liveMode ? 1 : 0;
  }
  getLatencySamples(live) { return this.prepared ? (live ? this.liveMinDelay : this.latency) : 0; }
  getSampleRate() { return this.sr; }
  beginKeyLearn() { this.keyClearRequested = true; this.keyLearning = true; }
  endKeyLearn() { this.keyLearning = false; }
  isLearningKey() { return this.keyLearning; }
  getLiveDelaySamples() { return this.liveDelayNow; }
  getKeyHistogram() { return Array.from(this.keyHist); }
  setParams(p) {
    var d = flayrEngineDefaultParams();
    p = p || {};
    var params = this.params;
    var fix = function (v, def, lo, hi) {
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
    };
    params.retuneMs = fix(p.retuneMs, d.retuneMs, 0, 1000);
    params.humanize = fix(p.humanize, d.humanize, 0, 1);
    params.expression = fix(p.expression, d.expression, 0, 1);
    params.naturalVibratoDb = fix(p.naturalVibratoDb, d.naturalVibratoDb, -24, 24);
    params.transpose = fix(p.transpose, d.transpose, -24, 24);
    params.concertA = fix(p.concertA, d.concertA, 400, 480);
    params.throat = fix(p.throat, d.throat, 0.25, 4);
    params.tracking = fix(p.tracking, d.tracking, 0, 1);
    params.vibRateHz = fix(p.vibRateHz, d.vibRateHz, 0.1, 20);
    params.vibDepthCents = fix(p.vibDepthCents, d.vibDepthCents, 0, 200);
    params.vibDelayMs = fix(p.vibDelayMs, d.vibDelayMs, 0, 10000);
    params.mix = fix(p.mix, d.mix, 0, 1);
    params.outputGain = fix(p.outputGain, d.outputGain, 0, 1000);
    var k = Number.isFinite(p.key) ? p.key : d.key;
    var s = Number.isFinite(p.scale) ? p.scale : d.scale;
    var it = Number.isFinite(p.inputType) ? p.inputType : d.inputType;
    params.key = Math.min(11, Math.max(0, Math.trunc(k)));
    params.scale = Math.min(12, Math.max(0, Math.trunc(s)));
    params.inputType = Math.min(3, Math.max(0, Math.trunc(it)));
    params.removedMask = Number.isFinite(p.removedMask) ? (p.removedMask & 0xffff) : 0;
    params.midiTarget = p.midiTarget !== undefined ? !!p.midiTarget : d.midiTarget;
    params.formantPreserve = p.formantPreserve !== undefined ? !!p.formantPreserve : d.formantPreserve;
    params.liveMode = p.liveMode !== undefined ? !!p.liveMode : d.liveMode;
  }
  setTrack(t) { this.track = t; }
  setTransport(playing, hostSampleAtBlockStart, capture, apply) {
    this.hostPlaying = !!playing;
    this.hostAtBlock = Number(hostSampleAtBlockStart);
    this.graphCapture = !!capture;
    this.graphApply = !!apply;
  }
  setMidiMask(m) { this.midiMask = m & 0xffff; }
  getActiveMask() { return this.activeMask; }
  popDisplay() {
    if (this.dispRead === this.dispWrite) return null;
    var p = this.display[this.dispRead % this.display.length];
    this.dispRead++;
    return { inNote: p.inNote, outNote: p.outNote, targetNote: p.targetNote, voiced: p.voiced };
  }
  drainCapture() {
    if (this.capCount === 0) return [];
    var out = [];
    for (var i = 0; i < this.capCount; i++) {
      var k = (this.capHead + i) % this.capSize;
      var v = this.capVal[k];
      out.push([this.capIdx[k], Number.isFinite(v) ? v : null]);
    }
    this.capHead = 0; this.capCount = 0;
    return out;
  }
  _recordCapture(idx, val) {
    if (this.capCount < this.capSize) {
      var k = (this.capHead + this.capCount) % this.capSize;
      this.capIdx[k] = idx; this.capVal[k] = val; this.capCount++;
    } else {
      this.capIdx[this.capHead] = idx; this.capVal[this.capHead] = val;
      this.capHead = (this.capHead + 1) % this.capSize;
    }
  }
  _captureInput(idx, val) {
    if (this.track) this.track.setInput(idx, val);
    this._recordCapture(idx, val);
  }
  currentHop() { return this.params.liveMode ? Math.max(32, this.hop >> 1) : this.hop; }
  readAt(src, pos) {
    if (pos < 0) return 0;
    var i0 = Math.floor(pos);
    var fr = pos - i0;
    var a = src[i0 & this.ringMask];
    var b = src[(i0 + 1) & this.ringMask];
    return a + fr * (b - a);
  }
  process(io, numCh, numSamples) {
    if (!io || numCh <= 0 || numSamples <= 0) return;
    numCh = Math.min(numCh, this.chans);
    if (!this.prepared) {
      for (var zc = 0; zc < numCh; zc++) for (var zs = 0; zs < numSamples; zs++) io[zc][zs] = 0;
      return;
    }
    this.writtenAtBlock = this.written;
    var fault = false;
    var params = this.params;
    var mix = Math.min(1, Math.max(0, params.mix));
    var gain = params.outputGain;
    var blendTarget = params.liveMode ? 1 : 0;
    var blendStep = 1 / (0.02 * this.sr);
    var ratioSmooth = 1 - Math.exp(-1 / (0.001 * this.sr));
    var guardCoef = 1 - Math.exp(-1 / (0.003 * this.sr));
    var ringMask = this.ringMask;
    var inArr = this.in, accArr = this.acc, resArr = this.residual, mono = this.mono, wsum = this.wsum;
    var lpc = this.lpc;
    var written = this.written;
    var hopCounter = this.hopCounter;
    var liveRead = this.liveRead, liveReadB = this.liveReadB;
    var liveRatio = this.liveRatio, liveRatioSm = this.liveRatioSm, livePeriod = this.livePeriod;
    var liveFading = this.liveFading, liveFadePos = this.liveFadePos;
    var liveFadeLen = this.liveFadeLen, liveMinDelay = this.liveMinDelay;
    var liveFormantBlend = this.liveFormantBlend, modeBlend = this.modeBlend;
    var synPos = this.synPos, anaPos = this.anaPos;

    for (var s = 0; s < numSamples; s++) {
      var idx = written & ringMask;
      var m = 0;
      lpc.tick(written);
      for (var c = 0; c < numCh; c++) {
        var raw = io[c][s];
        var x = Number.isFinite(raw) ? Math.min(1000, Math.max(-1000, raw)) : 0;
        inArr[c][idx] = x;
        resArr[c][idx] = lpc.whiten(c, x);
        m += x;
      }
      mono[idx] = m / numCh;
      written++;
      this.written = written;
      this.writtenAtBlock = this.writtenAtBlock;

      if (++hopCounter >= this.currentHop()) {
        hopCounter = 0;
        this.analyse();
        liveRatio = this.liveRatio;
        livePeriod = this.livePeriod;
      }

      for (var g = 0; synPos + this.lookBehind <= written - 1; g++) {
        if (g >= 64) { synPos = anaPos = written - this.lookBehind; break; }
        var r0 = this.addGrain(numCh, synPos, anaPos);
        synPos = r0.synPos; anaPos = r0.anaPos;
      }

      var r = written - 1 - this.latency;
      var ri = r >= 0 ? (r & ringMask) : 0;
      var norm = 1 / Math.max(wsum[ri], 0.25);

      liveRatioSm += ratioSmooth * (liveRatio - liveRatioSm);
      this.synPos = synPos; this.anaPos = anaPos;
      this.liveRead = liveRead; this.liveReadB = liveReadB;
      this.liveRatio = liveRatio; this.liveRatioSm = liveRatioSm; this.livePeriod = livePeriod;
      this.liveFading = liveFading; this.liveFadePos = liveFadePos;
      this.updateLiveHeads();
      liveRead = this.liveRead; liveReadB = this.liveReadB;
      liveFading = this.liveFading; liveFadePos = this.liveFadePos;
      var fadeGain = liveFading ? liveFadePos / liveFadeLen : 0;
      var liveDryPos = written - 1 - liveMinDelay;
      liveFormantBlend += params.formantPreserve ? blendStep : -blendStep;
      liveFormantBlend = Math.min(1, Math.max(0, liveFormantBlend));
      if (modeBlend !== blendTarget) {
        modeBlend = blendTarget > modeBlend ? Math.min(blendTarget, modeBlend + blendStep)
                                            : Math.max(blendTarget, modeBlend - blendStep);
      }

      for (var ch = 0; ch < numCh; ch++) {
        var studioWet = 0, studioDry = 0;
        if (r >= 0) {
          studioWet = accArr[ch][ri] * norm;
          studioDry = inArr[ch][ri];
          accArr[ch][ri] = 0;
        }
        var liveWet = this.readAt(inArr[ch], liveRead);
        var liveRes = this.readAt(resArr[ch], liveRead);
        if (liveFading) {
          liveWet += fadeGain * (this.readAt(inArr[ch], liveReadB) - liveWet);
          liveRes += fadeGain * (this.readAt(resArr[ch], liveReadB) - liveRes);
        }
        var liveFormant = lpc.colour(ch, liveRes, Math.trunc(liveRead));
        var grd = this.formantGuard[ch];
        grd.raw += guardCoef * (liveWet * liveWet - grd.raw);
        grd.formant += guardCoef * (liveFormant * liveFormant - grd.formant);
        var limit = 2 * grd.raw + 1e-9;
        if (grd.formant > limit) liveFormant *= Math.sqrt(limit / grd.formant);
        if (!Number.isFinite(liveFormant)) {
          liveFormant = liveWet;
          lpc.reset();
        }
        liveWet += liveFormantBlend * (liveFormant - liveWet);
        var liveDry = liveDryPos >= 0 ? inArr[ch][liveDryPos & ringMask] : 0;
        var wet = studioWet + modeBlend * (liveWet - studioWet);
        var dry = studioDry + modeBlend * (liveDry - studioDry);
        var out = gain * (mix * wet + (1 - mix) * dry);
        if (!Number.isFinite(out)) fault = true;
        io[ch][s] = Number.isFinite(out) ? Math.min(4, Math.max(-4, out)) : 0;
      }
      if (r >= 0) wsum[ri] = 0;

      liveRead += liveRatioSm;
      if (liveFading) {
        liveReadB += liveRatioSm;
        if (++liveFadePos >= liveFadeLen) {
          liveRead = liveReadB;
          liveFading = false;
        }
      }
    }

    this.liveRead = liveRead; this.liveReadB = liveReadB;
    this.liveRatioSm = liveRatioSm; this.liveFading = liveFading; this.liveFadePos = liveFadePos;
    this.liveFormantBlend = liveFormantBlend; this.modeBlend = modeBlend;
    this.hopCounter = hopCounter;
    if (fault || !Number.isFinite(liveRead + liveReadB + liveRatioSm + synPos + anaPos + this.vibPhase + this.corr)) this.reset();
  }
  analyse() {
    var minF = 80, maxF = 900;
    switch (this.params.inputType) {
      case 0: minF = 130; maxF = 1100; break;
      case 2: minF = 60; maxF = 500; break;
      case 3: minF = 60; maxF = 1600; break;
      default: break;
    }
    var minTau = Math.floor(this.sr / maxF);
    var maxTau = Math.min(Math.ceil(this.sr / minF), Math.floor(this.pMax));
    if (this.params.liveMode && this.wasVoiced && this.trackedPeriod > 0) {
      maxTau = Math.min(maxTau, Math.max(minTau + 8, Math.ceil(1.5 * this.trackedPeriod)));
    }
    var intLen = this.params.liveMode ? Math.min(Math.max(maxTau, 256), this.wi) : this.wi;
    maxTau = Math.min(maxTau, 2 * this.wi - intLen - 2);
    var n = intLen + maxTau + 2;
    var start = this.written - n;
    var energySum = 0;
    var seg = this.segment, mono = this.mono, ringMask = this.ringMask;
    for (var i = 0; i < n; i++) {
      var p = start + i;
      var v = p >= 0 ? mono[p & ringMask] : 0;
      seg[i] = v;
      energySum += v * v;
    }
    var rms = Math.sqrt(energySum / n);
    var threshold = 0.05 + 0.30 * Math.min(1, Math.max(0, this.params.tracking));
    var period = 0;
    if (rms > 0.0018) period = this.detector.detect(seg, intLen, minTau, maxTau, threshold);
    var e = this._entry;
    e.time = this.written - 0.625 * n;
    this.liveAnalysisLagSec = 0.5 * n / this.sr;
    this.correct(period, e);
    this.pushTimeline(e);
    if (e.voiced) {
      this.trackedPeriod = this.trackedPeriod > 0 && this.wasVoiced
        ? this.trackedPeriod + 0.3 * (period - this.trackedPeriod) : period;
    } else {
      this.trackedPeriod = 0;
    }
    this.liveRatio = e.voiced ? e.ratio : 1;
    this.livePeriod = e.voiced ? e.period : this.unvoicedPeriod;
    var throatScale = Math.min(1.5, Math.max(0.667, 1 / Math.max(0.1, this.params.throat)));
    if (e.voiced) this.lpc.setSmoothing(Math.min(450, Math.max(150, 1.7 * this.sr / e.period)));
    this.lpc.update(this._monoReader, this.written - 1, throatScale);
  }
  correct(period, e) {
    var hopSec = this.currentHop() / this.sr;
    var p = this.params;
    var mask = flayrScalePitchClasses(p.key, p.scale) & ~p.removedMask & 0x0fff;
    if (p.midiTarget && this.midiMask !== 0) mask = this.midiMask;
    this.activeMask = mask;
    var graphIdx = -1;
    if (this.track && this.hostPlaying) {
      var hostSample = this.hostAtBlock + (e.time - this.writtenAtBlock);
      var gi = Math.round(hostSample / this.sr / 0.005);
      if (gi >= 0 && gi < this.track.CAP) graphIdx = gi;
    }
    if (period <= 0) {
      if (graphIdx >= 0 && this.graphCapture) this._captureInput(graphIdx, NaN);
      e.voiced = false;
      e.period = this.unvoicedPeriod;
      this.wasVoiced = false;
      this.pushDisplay(0, 0, -1, 0);
      return;
    }
    var ref = Math.max(1, p.concertA);
    var note = 69 + 12 * Math.log2((this.sr / period) / ref);
    if (this.wasVoiced && Math.abs(note - this.lastNote) > 7 && !this.glitchHeld) {
      note = this.lastNote;
      this.glitchHeld = true;
    } else {
      this.glitchHeld = false;
    }
    var measured = note;
    if (graphIdx >= 0 && this.graphCapture) this._captureInput(graphIdx, measured);
    if (p.liveMode && this.wasVoiced && !this.glitchHeld && Math.abs(measured - this.lastNote) < 0.4) {
      var slope = (measured - this.lastNote) / hopSec;
      this.slopeSm += 0.5 * (slope - this.slopeSm);
      note += Math.min(0.35, Math.max(-0.35, this.slopeSm * this.liveAnalysisLagSec));
    } else {
      this.slopeSm = 0;
    }
    if (!this.wasVoiced) {
      this.center = this.vibCenter1 = this.vibCenter2 = note;
      this.corr = 0; this.heldSec = 0; this.target = -1;
    } else {
      var aC = 1 - Math.exp(-2 * Math.PI * 3 * hopSec);
      var dC = note - this.center;
      if (Math.abs(dC) > 1.5) this.center = note - (dC > 0 ? 1.5 : -1.5);
      this.center += aC * (note - this.center);
      var aV = 1 - Math.exp(-2 * Math.PI * 2 * hopSec);
      var dV = note - this.vibCenter2;
      if (Math.abs(dV) > 1.5) this.vibCenter1 = this.vibCenter2 = note - (dV > 0 ? 1.5 : -1.5);
      this.vibCenter1 += aV * (note - this.vibCenter1);
      this.vibCenter2 += aV * (this.vibCenter1 - this.vibCenter2);
    }
    if (this.keyClearRequested) {
      this.keyClearRequested = false;
      this.keyHist.fill(0);
    }
    if (this.keyLearning) {
      var nearest = Math.round(this.center);
      var wKey = Math.max(0, 1 - 2 * Math.abs(this.center - nearest));
      var pc = ((nearest % 12) + 12) % 12;
      this.keyHist[pc] += wKey * hopSec;
    }
    var vibGain = Math.pow(10, p.naturalVibratoDb / 20);
    var inMod = this.vibCenter2 + vibGain * (note - this.vibCenter2);
    var graphTarget = NaN, graphMode = 0;
    if (graphIdx >= 0 && this.graphApply) {
      graphTarget = this.track.targetAt(graphIdx);
      graphMode = this.track.modeAt(graphIdx);
    }
    var desired = 0;
    var graphActive = Number.isFinite(graphTarget);
    if (graphActive) {
      var drawn = graphMode === 2 ? graphTarget + (note - this.vibCenter2) : graphTarget;
      var t = Math.round(graphTarget);
      if (t !== this.target) this.heldSec = 0;
      this.target = t;
      desired = drawn - inMod;
    } else if (mask !== 0) {
      var jumped = this.target >= 0 && Math.abs(note - this.target) > 1.4;
      if (jumped) this.center = note;
      var sel = this.center;
      var base = Math.round(sel);
      var cand = -1, candDist = 1e9;
      for (var k = base - 6; k <= base + 6; k++) {
        var kpc = ((k % 12) + 12) % 12;
        if (((mask >> kpc) & 1) && Math.abs(k - sel) < candDist) {
          candDist = Math.abs(k - sel);
          cand = k;
        }
      }
      var targetValid = this.target >= 0 && ((mask >> (this.target % 12)) & 1);
      if (!targetValid || Math.abs(this.target - sel) > candDist + 0.2) {
        if (cand !== this.target) this.heldSec = 0;
        this.target = cand;
      }
      var dev = this.target - inMod;
      var w = 1;
      if (p.expression > 0.001) {
        var outer = 0.05 + (1 - p.expression) * 1.0;
        var inner = outer * 0.4;
        var ad = Math.abs(dev);
        w = ad <= inner ? 1 : ad >= outer ? 0 : 1 - (ad - inner) / (outer - inner);
      }
      desired = w * dev;
    } else {
      this.target = -1;
    }
    var tauMs = p.retuneMs / 3;
    if (p.humanize > 0) {
      var ht = Math.min(1, Math.max(0, (this.heldSec - 0.12) / 0.38));
      var sustain = ht * ht * (3 - 2 * ht);
      tauMs = tauMs * (1 + 6 * p.humanize * sustain) + p.humanize * sustain * 40;
    }
    if (graphActive) tauMs = 3;
    var alpha = tauMs < 0.1 ? 1 : 1 - Math.exp(-hopSec / (tauMs / 1000));
    this.corr += alpha * (desired - this.corr);
    var out = inMod + this.corr;
    if (p.vibDepthCents > 0) {
      var env = Math.min(1, Math.max(0, (this.heldSec - p.vibDelayMs / 1000) / 0.3));
      out += p.vibDepthCents / 100 * env * Math.sin(this.vibPhase);
      this.vibPhase += 2 * Math.PI * p.vibRateHz * hopSec;
      if (this.vibPhase > 2 * Math.PI) this.vibPhase -= 2 * Math.PI;
    } else {
      this.vibPhase = 0;
    }
    out += p.transpose;
    var ratio = Math.min(2, Math.max(0.5, Math.pow(2, (out - note) / 12)));
    var f = p.formantPreserve ? 1 / Math.max(0.1, p.throat) : ratio;
    f = Math.max(0.667, Math.min(f, 1.5, 1.6 * ratio));
    e.voiced = true; e.period = period; e.ratio = ratio; e.formant = f;
    this.wasVoiced = true;
    this.lastNote = measured;
    this.heldSec += hopSec;
    this.pushDisplay(measured, out - (note - measured), this.target, 1);
  }
  pushTimeline(e) {
    var t = this.timeline[this.tlHead];
    t.time = e.time; t.period = e.period; t.ratio = e.ratio; t.formant = e.formant; t.voiced = e.voiced;
    this.tlHead = (this.tlHead + 1) % 64;
    this.tlCount = Math.min(this.tlCount + 1, 64);
  }
  tlAt(age) {
    var n = 64;
    return this.timeline[(this.tlHead - 1 - age + 2 * n) % n];
  }
  lookup(t) {
    var lk = this._lookup;
    if (this.tlCount === 0) {
      lk.time = 0; lk.period = this.unvoicedPeriod; lk.ratio = 1; lk.formant = 1; lk.voiced = false;
      return lk;
    }
    for (var age = 0; age < this.tlCount; age++) {
      var e0 = this.tlAt(age);
      if (e0.time > t) continue;
      var src = e0;
      if (age > 0) {
        var e1 = this.tlAt(age - 1);
        if (e0.voiced !== e1.voiced) {
          src = (t - e0.time) < (e1.time - t) ? e0 : e1;
        } else {
          var fr = (t - e0.time) / Math.max(1e-9, e1.time - e0.time);
          lk.time = t;
          lk.voiced = e0.voiced;
          lk.period = e0.period + fr * (e1.period - e0.period);
          lk.ratio = e0.ratio + fr * (e1.ratio - e0.ratio);
          lk.formant = e0.formant + fr * (e1.formant - e0.formant);
          return lk;
        }
      }
      lk.time = src.time; lk.period = src.period; lk.ratio = src.ratio;
      lk.formant = src.formant; lk.voiced = src.voiced;
      return lk;
    }
    var last = this.tlAt(this.tlCount - 1);
    lk.time = last.time; lk.period = last.period; lk.ratio = last.ratio;
    lk.formant = last.formant; lk.voiced = last.voiced;
    return lk;
  }
  addGrain(numCh, synPos, anaPos) {
    var e = this.lookup(synPos);
    var pa = this.unvoicedPeriod, ratio = 1, f = 1;
    if (!e.voiced) {
      anaPos = synPos;
    } else {
      pa = e.period; ratio = e.ratio; f = e.formant;
      while (anaPos < synPos - 0.5 * pa) anaPos += pa;
      while (anaPos > synPos + 0.5 * pa) anaPos -= pa;
    }
    var ls = pa / f;
    var k0 = Math.ceil(synPos - ls);
    var k1 = Math.floor(synPos + ls);
    var mask = this.ringMask;
    var wsum = this.wsum, accArr = this.acc, inArr = this.in;
    for (var k = Math.max(0, k0); k <= k1; k++) {
      var i = k - synPos;
      var ip = anaPos + i * f;
      if (ip < 0) continue;
      var w = 0.5 * (1 + Math.cos(Math.PI * i / ls));
      var i0 = Math.floor(ip);
      var fr = ip - i0;
      var a0 = i0 & mask;
      var a1 = (i0 + 1) & mask;
      var ko = k & mask;
      for (var c = 0; c < numCh; c++) {
        var src = inArr[c];
        accArr[c][ko] += w * (src[a0] + fr * (src[a1] - src[a0]));
      }
      wsum[ko] += w;
    }
    var step = pa / ratio;
    synPos += Number.isFinite(step) && step >= 1 ? step : 1;
    anaPos += Number.isFinite(pa) && pa >= 1 ? pa : 1;
    return { synPos: synPos, anaPos: anaPos };
  }
  updateLiveHeads() {
    if (this.liveFading) return;
    var newest = this.written - 1;
    var delay = newest - this.liveRead;
    this.liveDelayNow = delay;
    var period = Math.max(16, this.livePeriod);
    if (delay < this.liveMinDelay) {
      var periods = Math.ceil((this.liveMinDelay - delay) / period);
      this.liveReadB = this.liveRead - periods * period;
    } else if (delay > this.liveMinDelay + period + 2) {
      var periods2 = Math.floor((delay - this.liveMinDelay) / period);
      this.liveReadB = this.liveRead + periods2 * period;
    } else {
      return;
    }
    this.liveFading = true;
    this.liveFadePos = 0;
  }
  pushDisplay(inNote, outNote, targetNote, voiced) {
    if (this.dispWrite - this.dispRead >= this.display.length) return;
    var p = this.display[this.dispWrite % this.display.length];
    p.inNote = inNote; p.outNote = outNote; p.targetNote = targetNote; p.voiced = voiced;
    this.dispWrite++;
  }
}
`;

export const FLAYR_TUNE_WORKLET_SRC = FLAYR_TUNE_ENGINE_SRC + String.raw`
if (typeof registerProcessor === 'function' && typeof AudioWorkletProcessor !== 'undefined') {
  class FlayrTuneProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      var o = (options && options.processorOptions) || {};
      this.engine = new FlayrTuneEngine();
      this.engine.prepare(sampleRate, 2);
      this.graphMode = !!o.graph;
      this.trackArmed = !!o.armed;
      this.midiMask = 0;
      this.offline = !!o.offline;
      this.track = new FlayrPitchTrack();
      this.engine.setTrack(this.track);
      if (o.params) this.engine.setParams(o.params);
      if (Array.isArray(o.graphEdits)) this.applyGraphSet(o.graphEdits);
      if (o.midiMask) { this.midiMask = o.midiMask; this.engine.setMidiMask(o.midiMask); }
      this.clock = new FlayrGraphClock();
      this.hostHas = false; this.hostPlaying = false; this.hostPos = 0; this.hostAnchorFrame = 0;
      this.localFrame = 0;
      this.offlineFrame = 0;
      this.bypass = !!o.bypass;
      var maxLat = this.engine.getLatencySamples(false);
      this.bypassLen = maxLat > 0 ? flayrNextPow2(maxLat + 1) : 0;
      this.bypassRing = this.bypassLen ? [new Float32Array(this.bypassLen), new Float32Array(this.bypassLen)] : null;
      this.bypassPos = 0;
      this.meterEvery = Math.max(1, Math.round(sampleRate / 128 / 40));
      this.blockCount = 0;
      this.pendingDisplays = [];
      this.pendingCaptures = [];
      this.pendingKeyHist = null;
      this.procCh = [new Float32Array(128), new Float32Array(128)];
      this.kill = false;
      this.port.onmessage = (ev) => {
        var d = ev.data || {};
        if (d.type === 'params') {
          this.engine.setParams(d.params || {});
        } else if (d.type === 'transport') {
          this.hostHas = d.hasPosition === undefined ? true : !!d.hasPosition;
          this.hostPlaying = !!d.playing;
          this.hostPos = Number(d.positionSeconds) * sampleRate;
          this.hostAnchorFrame = typeof currentFrame === 'number' ? currentFrame : this.localFrame;
          if (!Number.isFinite(this.hostPos)) { this.hostHas = false; this.hostPos = 0; }
          this.graphMode = !!d.apply;
          this.trackArmed = !!d.capture;
          if (d.midiMask !== undefined) { this.midiMask = d.midiMask | 0; this.engine.setMidiMask(this.midiMask); }
        } else if (d.type === 'graphSet') {
          this.applyGraphSet(d.edits || []);
        } else if (d.type === 'graphEdit') {
          var gm = d.mode | 0;
          this.track.setTarget(d.index | 0, gm === 1 || gm === 2 ? Number(d.note) : NaN, gm === 1 || gm === 2 ? gm : 0);
          if (d.index >= 0 && this.engine.track !== this.track) this.engine.setTrack(this.track);
        } else if (d.type === 'graphEdits') {
          var ed = d.edits || [];
          for (var ei = 0; ei < ed.length; ei++) {
            var en = ed[ei];
            if (!en) continue;
            var em = en[2] | 0;
            this.track.setTarget(en[0] | 0, em === 1 || em === 2 ? Number(en[1]) : NaN, em === 1 || em === 2 ? em : 0);
          }
        } else if (d.type === 'graphClear') {
          this.track.clearEdits();
        } else if (d.type === 'midiMask') {
          this.midiMask = d.mask | 0;
          this.engine.setMidiMask(this.midiMask);
        } else if (d.type === 'keyBegin') {
          this.engine.beginKeyLearn();
          this.port.postMessage({ type: 'keyState', learning: true });
        } else if (d.type === 'keyEnd') {
          this.engine.endKeyLearn();
          var hist = this.engine.getKeyHistogram();
          this.port.postMessage({ type: 'keyHist', hist: hist });
        } else if (d.type === 'keyHistReq') {
          this.port.postMessage({ type: 'keyHist', hist: this.engine.getKeyHistogram() });
        } else if (d.type === 'bypass') {
          this.bypass = !!d.bypass;
        } else if (d.type === 'reset') {
          this.engine.reset();
          this.clock.reset();
        } else if (d.type === 'dispose') {
          this.kill = true;
        }
      };
    }
    applyGraphSet(edits) {
      this.track.clearEdits();
      for (var i = 0; i < edits.length; i++) {
        var e = edits[i];
        if (!e || e.length < 3) continue;
        this.track.setTarget(e[0] | 0, e[1], e[2] | 0);
      }
    }
    process(inputs, outputs) {
      if (this.kill) return false;
      var out = outputs[0];
      if (!out || !out[0]) return true;
      var numSamples = out[0].length;
      if (!this.procCh[0] || this.procCh[0].length !== numSamples) {
        this.procCh = [new Float32Array(numSamples), new Float32Array(numSamples)];
      }
      var inp = inputs[0];
      var numIn = inp && inp.length ? Math.min(2, inp.length) : 1;
      var ch0 = this.procCh[0], ch1 = this.procCh[1];
      if (inp && inp[0]) ch0.set(inp[0]); else ch0.fill(0);
      if (numIn > 1 && inp[1]) ch1.set(inp[1]);
      else if (numIn > 1) ch1.fill(0);

      var left = out[0];
      var right = out.length > 1 ? out[1] : null;

      if (this.bypass) {
        var lat = this.engine.getLatencySamples(this.engine.params.liveMode);
        var length = this.bypassLen;
        var mask = length - 1;
        for (var bc = 0; bc < numIn; bc++) {
          if (bc > 0 && !right) continue;
          var src = bc === 0 ? ch0 : ch1;
          var dst = bc === 0 ? left : right;
          if (lat <= 0 || lat >= length || !this.bypassRing) {
            dst.set(src);
            continue;
          }
          var ring = this.bypassRing[bc];
          var pos = this.bypassPos;
          for (var bi = 0; bi < numSamples; bi++) {
            ring[pos] = src[bi];
            dst[bi] = ring[(pos - lat) & mask];
            pos = (pos + 1) & mask;
          }
        }
        if (numIn === 1 && right) right.set(left);
        this.bypassPos = (this.bypassPos + numSamples) & (length ? length - 1 : 0);
        return true;
      }

      var nowFrame = typeof currentFrame === 'number' ? currentFrame : this.localFrame;
      var host;
      if (this.offline) {
        host = { hasPosition: true, playing: true, hasTime: true, sample: this.offlineFrame };
        this.offlineFrame += numSamples;
      } else if (this.hostHas) {
        var sample = this.hostPos + (this.hostPlaying ? Math.max(0, nowFrame - this.hostAnchorFrame) : 0);
        host = { hasPosition: true, playing: this.hostPlaying, hasTime: true, sample: sample };
      } else {
        host = { hasPosition: false, playing: false, hasTime: false, sample: 0 };
      }
      var at = this.clock.next(host, numSamples);
      this.localFrame += numSamples;
      this.engine.setTransport(at.rolling, at.sample, this.trackArmed, this.graphMode);

      // Keep the dry bypass delay line warm while processing so switching
      // bypass on mid-playback is click-free and phase-aligned immediately.
      if (this.bypassRing && this.bypassLen) {
        var bmask = this.bypassLen - 1;
        var bpos = this.bypassPos;
        var r0 = this.bypassRing[0], r1 = this.bypassRing[1];
        for (var bk = 0; bk < numSamples; bk++) {
          r0[bpos] = ch0[bk];
          if (numIn > 1) r1[bpos] = ch1[bk];
          bpos = (bpos + 1) & bmask;
        }
        this.bypassPos = bpos;
      }

      var io = numIn > 1 ? [ch0, ch1] : [ch0];
      this.engine.process(io, numIn, numSamples);

      if (numIn > 1) {
        left.set(ch0);
        if (right) right.set(ch1);
      } else {
        left.set(ch0);
        if (right) right.set(ch0);
      }

      var p;
      while ((p = this.engine.popDisplay())) {
        if (this.pendingDisplays.length < 96) this.pendingDisplays.push(p);
      }
      var cap = this.engine.drainCapture();
      for (var ci = 0; ci < cap.length; ci++) {
        if (this.pendingCaptures.length < 2048) this.pendingCaptures.push(cap[ci]);
      }
      if (!this.offline) {
        this.blockCount++;
        if (this.blockCount >= this.meterEvery || cap.length) {
          this.blockCount = 0;
          var msg = {
            type: 'meter',
            displays: this.pendingDisplays,
            captures: this.pendingCaptures,
            activeMask: this.engine.getActiveMask(),
            liveDelay: this.engine.getLiveDelaySamples(),
            learning: this.engine.isLearningKey(),
            hostPlaying: at.rolling,
            estimated: at.estimated,
            playhead: at.sample / sampleRate,
            sampleRate: sampleRate
          };
          if (this.engine.isLearningKey()) msg.keyHist = this.engine.getKeyHistogram();
          this.pendingDisplays = [];
          this.pendingCaptures = [];
          this.port.postMessage(msg);
        }
      }
      return true;
    }
  }
  registerProcessor('bl-flayr-tune', FlayrTuneProcessor);
}
`;

export default FLAYR_TUNE_WORKLET_SRC;
