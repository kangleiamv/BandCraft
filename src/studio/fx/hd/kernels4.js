/**
 * Honeydew kernels, part 4: Multiband Compressor, Comb Filter, Waveshaper,
 * Tape Stop and Spreader.
 */
export const HD_KERNELS4_SRC = String.raw`
/* ---------------------------------------------------------------- *
 * Shared Linkwitz-Riley crossover (Multiband Compressor, De-esser)  *
 * ---------------------------------------------------------------- */
function hdMbFilterNew() { return { x1: 0, x2: 0, y1: 0, y2: 0 }; }
function hdMbSplitNew() {
  return {
    low: [hdMbFilterNew(), hdMbFilterNew(), hdMbFilterNew(), hdMbFilterNew()],
    high: [hdMbFilterNew(), hdMbFilterNew(), hdMbFilterNew(), hdMbFilterNew()],
    cl: [0, 0, 0, 0, 0], ch: [0, 0, 0, 0, 0]
  };
}
function hdCrossoverCoefs(frequency, sr) {
  const omega = HD_TAU * Math.min(frequency, sr * 0.49) / sr;
  const sine = Math.sin(omega), cosine = Math.cos(omega);
  const alpha = sine / (2 * 0.707000017);
  const den = 1 / (1 + alpha);
  const fb0 = 2 * cosine * den;
  const fb1 = (alpha - 1) * den;
  const lowB0 = 0.5 * (1 - cosine) * den;
  const highB0 = 0.5 * (1 + cosine) * den;
  return [
    [lowB0, (1 - cosine) * den, lowB0, fb0, fb1],
    [highB0, -(1 + cosine) * den, highB0, fb0, fb1]
  ];
}
function hdMbSplitCoefs(sp, frequency, sr) {
  const c = hdCrossoverCoefs(frequency, sr);
  for (let i = 0; i < 5; i++) { sp.cl[i] = c[0][i]; sp.ch[i] = c[1][i]; }
}
function hdMbBiquadTick(f, c, x) {
  const y = hdFlush(c[0] * x + c[1] * f.x1 + c[2] * f.x2 + c[3] * f.y1 + c[4] * f.y2);
  f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
  return y;
}
function hdMbSplitClear(sp) {
  for (let i = 0; i < 4; i++) {
    const l = sp.low[i], h = sp.high[i];
    l.x1 = 0; l.x2 = 0; l.y1 = 0; l.y2 = 0;
    h.x1 = 0; h.x2 = 0; h.y1 = 0; h.y2 = 0;
  }
}
/* Writes [lowL, lowR, highL, highR] into out. */
function hdMbSplitProcess(sp, l, r, out) {
  let ll = l, lr = r, hl = l, hr = r;
  const cl = sp.cl, ch = sp.ch, low = sp.low, high = sp.high;
  ll = hdMbBiquadTick(low[0], cl, ll); lr = hdMbBiquadTick(low[1], cl, lr);
  hl = hdMbBiquadTick(high[0], ch, hl); hr = hdMbBiquadTick(high[1], ch, hr);
  ll = hdMbBiquadTick(low[2], cl, ll); lr = hdMbBiquadTick(low[3], cl, lr);
  hl = hdMbBiquadTick(high[2], ch, hl); hr = hdMbBiquadTick(high[3], ch, hr);
  out[0] = ll; out[1] = lr; out[2] = hl; out[3] = hr;
}

/* ---------------------------------------------------------------- *
 * hdMultibandCompressor                                             *
 * p[31] matches the Honeydew reference layout:                      *
 * [enable, gain, lowFreqV, highFreqV, solo, dryMixV,                *
 *  band0(7) (in,thresh,ratio,attack,release,gain,state),            *
 *  band1(7), band2(7), widths(3), safeMode].                        *
 * Catalog Solo is a single toggle, mapped here to soloing band 1    *
 * (the mid band); the other two bands are muted while it is on.     *
 * ---------------------------------------------------------------- */
function hdMbDb(v) { return v < -60 ? 0 : Math.pow(10, v * 0.05); }
HD_LIB.hdMultibandCompressor = {
  make(p, sr) {
    const st = {
      spl: [hdMbSplitNew(), hdMbSplitNew(), hdMbSplitNew()],
      splFreq: [-1, -1],
      bands: [],
      masterGain: -1,
      masterTarget: 1,
      s0: new Float64Array(4), s1: new Float64Array(4), s2: new Float64Array(4),
      b0: new Float64Array(6), b1: new Float64Array(6), b2: new Float64Array(6)
    };
    for (let b = 0; b < 3; b++) {
      st.bands.push({
        targetGain: 1, gain: -1, targetInput: 1, input: -1, dryMix: 0, dry: -1,
        targetWidth: 0.5, width: -1, threshold: 1, ratioInv: 1, attack: 1, release: 1,
        peak: -1, envelope: -1, bypass: false, safeWidth: false
      });
    }
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const lowHz = 20 * Math.pow(2, 9 * p[2]);
    const highHz = 20 * Math.pow(2, 9 * p[3]);
    if (lowHz !== st.splFreq[0]) {
      st.splFreq[0] = lowHz; hdMbSplitCoefs(st.spl[0], lowHz, sr);
    }
    if (highHz !== st.splFreq[1]) {
      st.splFreq[1] = highHz; hdMbSplitCoefs(st.spl[1], highHz, sr); hdMbSplitCoefs(st.spl[2], highHz, sr);
    }
    st.masterTarget = hdMbDb(48 * p[1] - 24);
    const soloOn = p[4] >= 0.5;
    for (let b = 0; b < 3; b++) {
      const base = 6 + b * 7;
      const band = st.bands[b];
      const mode = Math.trunc(2 * p[base + 6]);
      band.bypass = mode === 1;
      band.targetGain = (mode === 2 || (soloOn && b !== 1)) ? 0 : hdMbDb(48 * p[base + 5] - 24);
      band.targetInput = hdMbDb(48 * p[base] - 24);
      band.threshold = hdMbDb(48 * p[base + 1] - 48);
      band.ratioInv = 1 / (1 + 30 * p[base + 2]);
      const attackSec = 0.05 * p[base + 3] * p[base + 3];
      band.attack = attackSec < 0.000001 ? 1 : 1 - Math.pow(0.1, 1 / (44100 * attackSec));
      const releaseSec = 0.01 + 0.99 * p[base + 4];
      band.release = 1 - Math.pow(0.1, 1 / (44100 * releaseSec));
      band.dryMix = p[5] * p[5];
      band.targetWidth = p[27 + b];
      band.safeWidth = p[30] >= 0.5;
    }
    const s0 = st.s0, s1 = st.s1, s2 = st.s2, b0 = st.b0, b1 = st.b1, b2 = st.b2;
    const bands = st.bands;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      hdMbSplitProcess(st.spl[0], l, r, s0);
      hdMbSplitProcess(st.spl[1], s0[2], s0[3], s1);
      hdMbSplitProcess(st.spl[2], s0[0], s0[1], s2);
      b0[0] = s2[0] + s2[2]; b0[1] = s2[1] + s2[3];
      b0[2] = s1[0]; b0[3] = s1[1];
      b0[4] = s1[2]; b0[5] = s1[3];
      let sumL = 0, sumR = 0;
      for (let b = 0; b < 3; b++) {
        const band = bands[b];
        const left = b0[b * 2], right = b0[b * 2 + 1];
        if (band.bypass) {
          sumL += left; sumR += right;
          continue;
        }
        if (band.gain < 0) band.gain = band.targetGain;
        if (band.input < 0) band.input = band.targetInput;
        band.gain += (band.targetGain - band.gain) * 0.01;
        band.input += (band.targetInput - band.input) * 0.01;
        const inputLeft = left * band.input;
        const inputRight = right * band.input;
        /* Reference quirk: the level detector applies Input Gain twice. */
        const level = Math.max(Math.abs(left * band.input), Math.abs(right * band.input)) * band.input;
        band.peak = level > band.peak ? level : hdFlush(band.peak * (1 - band.release));
        band.envelope = band.envelope < 0 ? band.peak : hdFlush(band.envelope + (band.peak - band.envelope) * band.attack);
        let compression = 1;
        if (band.envelope >= band.threshold && band.envelope > 0) {
          compression = (band.threshold + band.ratioInv * (band.envelope - band.threshold)) / band.envelope;
        }
        if (band.dry < 0) band.dry = band.dryMix;
        const amount = band.dry + compression;
        let outL = inputLeft * band.gain * amount;
        let outR = inputRight * band.gain * amount;
        if (band.safeWidth) {
          const w = band.targetWidth;
          if (w <= 0.5) {
            const mid = (outL + outR) * 0.5;
            const side = (outL - outR) * w;
            outL = mid + side; outR = mid - side;
          } else {
            outL -= (w - 0.5) * outR;
            outR -= (w - 0.5) * outL;
          }
        } else {
          if (band.width < 0) band.width = band.targetWidth;
          else if (band.width !== band.targetWidth) {
            band.width += (band.targetWidth - band.width) * 0.01;
            if (Math.abs(band.width - band.targetWidth) < 0.001) band.width = band.targetWidth;
          }
          const mid = (outL + outR) * hdClamp(2 - 2 * band.width, 0, 1) * 0.5;
          const side = (outL - outR) * hdClamp(2 * band.width, 0, 1) * 0.5;
          outL = mid + side; outR = mid - side;
        }
        band.dry = hdFlush(band.dry + (band.dryMix - band.dry) * 0.01);
        sumL += outL; sumR += outR;
      }
      if (st.masterGain < 0) st.masterGain = st.masterTarget;
      else st.masterGain += (st.masterTarget - st.masterGain) * 0.01;
      OL[i] = st.masterGain * sumL;
      OR[i] = st.masterGain * sumR;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdCombFilter                                                      *
 * p[12] = [enable, modeV(0..1), pitchV, feedbackV, mixV, offsetV,   *
 *          smoothV, snap, polarityV, asymV, pitchOctV, pitchNoteV]  *
 * mode = trunc(2 p1): 0 Manual, 1 MIDI note, 2 Audio pitch.        *
 * Active MIDI note is not supplied by the host, so MIDI mode uses   *
 * the last/active note of 0 unless the host sets p[12]; p[12] is    *
 * used as an optional active MIDI note when >= 1.                   *
 * ---------------------------------------------------------------- */
function hdVarDelayNew(sr) {
  const len = Math.max(4, Math.trunc(sr)) + 3;
  return { buf: new Float32Array(len), wi: 0, cur: 0, target: 2 };
}
function hdVdSetTarget(vd, samples) {
  vd.target = hdClamp(samples, 2, vd.buf.length - 2);
}
function hdVdReset(vd) {
  vd.buf.fill(0); vd.wi = 0; vd.cur = vd.target;
}
function hdVdProcess(vd, input, feedback) {
  vd.cur += 0.001 * (vd.target - vd.cur);
  const len = vd.buf.length;
  let position = (vd.wi - vd.cur) % len;
  if (position < 0) position += len;
  let first = Math.trunc(position) % len;
  if (first < 0) first += len;
  const second = (first + 1) % len;
  const delayed = vd.buf[first] + (position - Math.trunc(position)) * (vd.buf[second] - vd.buf[first]);
  vd.buf[vd.wi] = hdFlush(input + feedback * delayed);
  vd.wi += 1; if (vd.wi === len) vd.wi = 0;
  return delayed;
}
function hdCombMidiFreq(note) {
  return note < 1 ? 0 : 440 * Math.pow(2, note / 12 - 5.75);
}
function hdCombEstimatePitch(input, sr) {
  let energy = 0;
  for (let i = 0; i < 2048; i++) energy += input[i] * input[i];
  energy /= 2048;
  if (energy < 1e-5) return 0;
  let cumulative = 0, bestLag = 0, best = Infinity, found = false;
  for (let lag = 2; lag < 1024; lag++) {
    let difference = 0;
    for (let i = 0; i < 2048 - lag; i++) {
      const d = input[i] - input[i + lag];
      difference += d * d;
    }
    cumulative += difference;
    const normalized = difference * lag / Math.max(cumulative, 1e-20);
    if (lag >= 24 && normalized < 0.12) {
      if (!found || normalized < best) { best = normalized; bestLag = lag; found = true; }
      else break;
    }
  }
  return found ? sr / bestLag : 0;
}
HD_LIB.hdCombFilter = {
  make(p, sr) {
    const st = {
      lines: [hdVarDelayNew(sr), hdVarDelayNew(sr)],
      mode: 0, manualFrequency: 1, octaveOffset: 0, smoothing: 0.2, asymmetry: 0,
      polarity: 0, feedback: 0.8, mix: 0.75,
      activeNote: -1, lastNote: -1,
      currentFrequency: [0, 0],
      analysis: new Float32Array(2048), analysisIndex: 0,
      trackedFrequency: 0, lowpass: 0, primed: false
    };
    hdCombRefresh(st, p, sr);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    hdCombRefresh(st, p, sr);
    const optNote = p.length > 12 ? Math.trunc(p[12]) : 0;
    if (optNote >= 1) { st.activeNote = optNote; st.lastNote = optNote; }
    const mode = st.mode;
    const cutoff = 1 - Math.exp(-HD_TAU * 1250 / sr);
    for (let i = 0; i < n; i++) {
      const left = L[i], right = R[i];
      if (mode === 2) {
        const mono = 0.5 * (left + right);
        st.lowpass += cutoff * (mono - st.lowpass);
        st.analysis[st.analysisIndex] = mono - st.lowpass;
        st.analysisIndex += 1;
        if (st.analysisIndex === 2048) {
          st.analysisIndex = 0;
          const freq = hdCombEstimatePitch(st.analysis, sr);
          if (freq > 0 && (st.trackedFrequency === 0 ||
            Math.max(freq / st.trackedFrequency, st.trackedFrequency / freq) < 3.0)) {
            st.trackedFrequency = freq;
          }
        }
      }
      let base;
      if (mode === 1) {
        const note = st.activeNote >= 0 ? st.activeNote : st.lastNote;
        base = note >= 0 ? hdCombMidiFreq(note) : 1;
      } else if (mode === 2) {
        base = Math.max(st.trackedFrequency, 1);
      } else {
        base = st.manualFrequency;
      }
      const frequency = hdClamp(base * Math.pow(2, st.octaveOffset), 1, 20000);
      const targets = [frequency * (1 - st.asymmetry), frequency * (1 + st.asymmetry)];
      const outputs = [0, 0];
      for (let c = 0; c < 2; c++) {
        st.currentFrequency[c] += (targets[c] - st.currentFrequency[c]) * st.smoothing;
        const current = hdClamp(st.currentFrequency[c], 1, 20000);
        const delay = 2 + (sr - 2) / current;
        hdVdSetTarget(st.lines[c], delay);
        const polarity = (st.polarity & (1 << c)) !== 0 ? -1 : 1;
        const input = c === 0 ? left : right;
        const wet = hdVdProcess(st.lines[c], input, st.feedback * polarity);
        outputs[c] = input + st.mix * wet;
      }
      OL[i] = outputs[0]; OR[i] = outputs[1];
    }
  }
};
function hdCombRefresh(st, p, sr) {
  st.mode = Math.trunc(2 * p[1]);
  if (p[7] !== 0) {
    const octave = Math.round(7 * p[10]);
    const note = Math.round(11 * p[11]);
    st.manualFrequency = hdCombMidiFreq(octave * 12 + note);
  } else {
    st.manualFrequency = 1 + 2499 * Math.pow(p[2], 4);
  }
  st.octaveOffset = Math.round(4 * p[5] - 2);
  st.smoothing = 0.2 - 0.1999 * p[6] * p[6];
  st.asymmetry = 0.1 * p[9] - 0.05;
  st.polarity = Math.trunc(3 * p[8]);
  st.feedback = p[3];
  st.mix = p[4];
  if (!st.primed) {
    const frequency = hdClamp(st.manualFrequency * Math.pow(2, st.octaveOffset), 1, 20000);
    st.currentFrequency[0] = frequency * (1 - st.asymmetry);
    st.currentFrequency[1] = frequency * (1 + st.asymmetry);
    for (let c = 0; c < 2; c++) {
      const target = 2 + (sr - 2) / hdClamp(st.currentFrequency[c], 1, 20000);
      hdVdSetTarget(st.lines[c], target);
      hdVdReset(st.lines[c]);
    }
    st.primed = true;
  }
}

/* ---------------------------------------------------------------- *
 * hdWaveshaper                                                      *
 * p[21] = Honeydew reference layout: [enable, shapeV, autoGain,     *
 *   x, y, driveV, postGainV, spreadV, mix, highCutV, lowCutV,       *
 *   bassV, midFreqV, midGainV, trebleV, lfoShapeV, lfoSync,         *
 *   lfoRateMenuV, lfoRateFreeV, lfoToXV, lfoToYV].                  *
 * ---------------------------------------------------------------- */
function hdWsPointCurve(points, input) {
  const xFirst = points[0][0], yFirst = points[0][1];
  if (input < xFirst) return yFirst;
  for (let i = 1; i < points.length; i++) {
    if (input < points[i][0]) {
      const p0 = points[i - 1], p1 = points[i];
      const x0 = p0[0], y0 = p0[1], x1 = p1[0], y1 = p1[1], c = p1[2];
      const t = (input - x0) / (x1 - x0);
      const s = c > 0 ? Math.pow(t, 1 - c) : 1 - Math.pow(1 - t, 1 + c);
      return y0 + s * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}
function hdWsShape(index, x, y, input) {
  switch (index) {
    case 0: {
      let a = 2 * x - 1;
      if (Math.abs(a) < 1e-4) a = 1e-4;
      const k = 1 + 9 * y;
      const g = (u) => u / Math.sqrt((u - a) * (u - a) + 1);
      return g(k * input) / Math.abs(g(Math.sign(a) * (1 + 1 / Math.abs(a))));
    }
    case 1: {
      const a = 2 * x - 1, k = 1 + 9 * y;
      return (Math.tanh(a) + Math.tanh(k * input - a)) / (1 + Math.abs(Math.tanh(a)));
    }
    case 2: {
      const d = Math.min(x, 1 - x);
      const e = Math.abs(2 * y - 1);
      const m = Math.max(1 - 2 * y, 0);
      const inner = 0.25 - 0.12 * x, outer = 0.01 + 0.18 * d;
      return hdWsPointCurve([
        [-1.0, -1 + 0.37 * m, 0.0],
        [-0.75, -0.75 + 0.25 * m, 0.0],
        [-inner, -0.1, 0.0],
        [-outer, -(0.02 + 0.88 * e), 0.5],
        [0.0, 0.0, -0.3],
        [outer, 0.02 + 0.88 * e, 0.3],
        [inner, 0.1, -0.3],
        [0.75, 0.75 - 0.25 * m, 0.0],
        [1.0, 1.0 - 0.37 * m, 0.16 * m]
      ], input);
    }
    case 3:
      return Math.sin((1 + 7 * y) * input + 2 - 4 * x);
    case 4: {
      const a = 0.1 + 0.9 * x, p = 0.1 + 0.6 * y;
      const q = hdMod((input + 1) / (2 * p), 1);
      return q < a ? 2 * q / a - 1 : (2 - 2 * q) / (1 - a) - 1;
    }
    case 5: {
      const yf = hdClamp(4 * x - 1, -1, 1);
      const x0 = hdClamp(-0.999 + 1.998 * (x - 0.5), -0.999, 0);
      const c = 1.6 * (y - 0.5);
      return hdWsPointCurve([
        [-1.0, yf, 0.0], [x0, yf, 0.0], [0.0, 0.0, c], [0.999, 1.0, -c], [1.0, 1.0, 0.0]
      ], input);
    }
    default: {
      const a = 0.6 + 0.4 * x;
      const k = y > 0.5 ? 0.03 + 7.94 * (y - 0.5) : -0.03 - 7.94 * (0.5 - y);
      const damp = Math.exp(-Math.exp(1 - a) * Math.log(20) * input * input);
      return input + damp * Math.sin(HD_TAU * k * input);
    }
  }
}
HD_LIB.hdWaveshaper = {
  make(p, sr) {
    const st = {
      preLow: hdNewBiquads(2), preHigh: hdNewBiquads(2),
      postBass: hdNewBiquads(2), postMid: hdNewBiquads(2), postTreble: hdNewBiquads(2),
      dcIn: [0, 0], dcOut: [0, 0], dryPower: 0, wetPower: 0,
      phase: 0, phaseStep: 0, sx: 0, sy: 0, lastP: null
    };
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const highCut = Math.min(20 * Math.pow(1000, p[9]), sr * 0.45);
    const lowCut = Math.min(20 * Math.pow(1000, p[10]), sr * 0.45);
    const midFreq = Math.min(500 * Math.pow(4, p[12]), sr * 0.45);
    let needCoef = !st.lastP;
    if (!needCoef) {
      const key = [9, 10, 11, 12, 13, 14];
      for (let q = 0; q < key.length; q++) if (st.lastP[key[q]] !== p[key[q]]) { needCoef = true; break; }
    }
    if (needCoef) {
      for (let c = 0; c < 2; c++) {
        st.preLow[c].setFilter(0, highCut, 0.7, sr);
        st.preHigh[c].setFilter(2, lowCut, 0.7, sr);
        st.postBass[c].setParametric(3, Math.min(200, sr * 0.45), 1, 36 * p[11] - 18, sr);
        st.postMid[c].setParametric(4, midFreq, 1, 36 * p[13] - 18, sr);
        st.postTreble[c].setParametric(5, Math.min(6000, sr * 0.45), 1, 36 * p[14] - 18, sr);
      }
      st.lastP = Array.prototype.slice.call(p);
    }
    if (st.phase === 0 && st.sx === 0 && st.sy === 0 && st.initialized !== true) {
      st.sx = p[3]; st.sy = p[4]; st.initialized = true;
    }
    const shapeIdx = Math.min(6, Math.round(p[1] * 6));
    const drive = Math.pow(10, 2 * p[5]);
    const spread = Math.pow(p[7], 4);
    const postGain = Math.pow(10, (36 * p[6] - 18) / 20);
    const mix = p[8];
    const dryWeight = Math.cos(HD_HALF_PI * mix);
    const wetWeight = Math.sin(HD_HALF_PI * mix) * postGain;
    const lfoShape = Math.round(p[15] * 2);
    const pole = Math.max(0, 1 - 44.1 / sr);
    let phaseStep = st.phaseStep;
    if (p[16] >= 0.5) {
      const periods = [0.125, 0.25, 0.375, 0.5, 0.75, 1.0, 2.0, 4.0, 8.0, 16.0];
      const idx = Math.min(9, Math.floor(p[17] * 9 + 1e-6));
      const rate = bpm > 0 ? bpm : 92;
      phaseStep = rate / (60 * periods[idx] * sr);
    } else {
      const rateHz = 0.02 + 9.9 * Math.pow(p[18], 3);
      phaseStep = rateHz / sr;
    }
    const autoGainOn = p[2] >= 0.5;
    for (let i = 0; i < n; i++) {
      const left = L[i], right = R[i];
      if (!isFinite(left) || !isFinite(right)) { OL[i] = left; OR[i] = right; continue; }
      let wave;
      if (lfoShape === 1) wave = 2 * st.phase - 1;
      else if (lfoShape === 2) wave = st.phase < 0.5 ? -1 : 1;
      else wave = Math.sin(HD_TAU * st.phase);
      st.phase += phaseStep;
      st.phase -= Math.floor(st.phase);
      const targetX = hdClamp(p[3] + 0.5 * p[19] * wave, 0, 1);
      const targetY = hdClamp(p[4] + 0.5 * p[20] * wave, 0, 1);
      st.sx = hdFlush(pole * st.sx + (1 - pole) * targetX);
      st.sy = hdFlush(pole * st.sy + (1 - pole) * targetY);
      const wet = [0, 0];
      const inputs = [left, right];
      for (let c = 0; c < 2; c++) {
        const filtered = st.preHigh[c].run(st.preLow[c].run(inputs[c]));
        const shifted = drive * filtered + (c === 0 ? -spread : spread);
        const shaped = hdWsShape(shapeIdx, st.sx, st.sy, shifted);
        const dcBlocked = hdFlush(shaped - st.dcIn[c] + 0.995 * st.dcOut[c]);
        st.dcIn[c] = shaped; st.dcOut[c] = dcBlocked;
        const bass = st.postBass[c].run(dcBlocked);
        const mid = st.postMid[c].run(bass);
        wet[c] = st.postTreble[c].run(mid);
      }
      const dryMean = 0.5 * (left * left + right * right);
      const wetMean = 0.5 * (wet[0] * wet[0] + wet[1] * wet[1]);
      st.dryPower = hdFlush(st.dryPower + 0.01 * (dryMean - st.dryPower));
      st.wetPower = hdFlush(st.wetPower + 0.01 * (wetMean - st.wetPower));
      const autoGain = autoGainOn ? Math.min(16, Math.sqrt(st.dryPower / Math.max(st.wetPower, 0.004))) : 1;
      const ww = wetWeight * autoGain;
      OL[i] = left * dryWeight + wet[0] * ww;
      OR[i] = right * dryWeight + wet[1] * ww;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdTapeStop                                                        *
 * p[8] = [enable, stopTimeV, startTimeV, stopBeatsV, startBeatsV,    *
 *         togglePlay, warpV, sync]                                  *
 * ---------------------------------------------------------------- */
function hdTapeStopCapacity(sr, bpm) {
  return hdPow2(Math.max(2, Math.ceil(sr * Math.max(960 / Math.max(bpm, 1), 5))));
}
function hdTapeStopRead(buffer, head) {
  const len = buffer.length;
  const frame = Math.floor(head);
  const frac = head - frame;
  const a = buffer[((frame % len) + len) % len];
  const b = buffer[(((frame + 1) % len) + len) % len];
  return a + (b - a) * frac;
}
function hdTapeStopSpeed(phase, warpV) {
  const warp = 2 * warpV - 1;
  const curve = Math.abs(warp) < 0.005 ? 0.005 : 1 - Math.pow(0.005, -warp);
  return hdClamp((Math.pow(1 - curve, -phase) - 1) * (1 / curve - 1), 0, 1);
}
function hdTapeStopApplyParams(st, p, sr, bpm) {
  st.params = Array.prototype.slice.call(p, 0, 8);
  st.wasPlaying = p[5] > 0.5;
  st.playing = p[5] > 0.5;
}
HD_LIB.hdTapeStop = {
  make(p, sr, bpm) {
    const tempo = bpm > 0 ? bpm : 92;
    const size = hdTapeStopCapacity(sr, tempo);
    const st = {
      params: [1, 0.2, 0.2, 3 / 9, 3 / 9, 1, 0.5, 0],
      tempoBpm: tempo,
      left: new Float32Array(size), right: new Float32Array(size),
      writeHead: 0, readHead: 0, phase: 1, phaseStep: 0,
      remaining: 0, fadeIn: 0, heldL: 0, heldR: 0, sr: sr
    };
    const arr = Array.prototype.slice.call(p, 0, 8);
    st.params = arr;
    st.phase = arr[5] > 0.5 ? 1 : 0;
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const tempo = bpm > 0 ? bpm : 92;
    if (sr !== st.sr) {
      const size = hdTapeStopCapacity(sr, tempo);
      st.left = new Float32Array(size); st.right = new Float32Array(size);
      st.writeHead = 0; st.readHead = 0; st.phase = p[5] > 0.5 ? 1 : 0;
      st.phaseStep = 0; st.remaining = 0; st.fadeIn = 0; st.heldL = 0; st.heldR = 0; st.sr = sr;
      st.params = Array.prototype.slice.call(p, 0, 8);
      st.tempoBpm = tempo;
    } else {
      /* A slower tempo can need a longer ring; grow and keep the recent history. */
      const need = hdTapeStopCapacity(sr, tempo);
      if (need > st.left.length) {
        const oldL = st.left, oldR = st.right;
        const newL = new Float32Array(need), newR = new Float32Array(need);
        const oldLen = oldL.length;
        const start = Math.max(0, st.writeHead - oldLen);
        for (let f = start; f < st.writeHead; f++) {
          newL[f % need] = oldL[f % oldLen]; newR[f % need] = oldR[f % oldLen];
        }
        st.left = newL; st.right = newR;
      }
      st.tempoBpm = tempo;
      const wasPlaying = st.params[5] > 0.5;
      const nowPlaying = p[5] > 0.5;
      st.params = Array.prototype.slice.call(p, 0, 8);
      if (wasPlaying !== nowPlaying) {
        const sync = st.params[7] > 0.5;
        let control;
        if (sync) control = nowPlaying ? st.params[4] : st.params[3];
        else control = nowPlaying ? st.params[2] : st.params[1];
        let seconds;
        if (sync) {
          const beats = [0, 0.25, 0.375, 0.5, 0.75, 1.0, 2.0, 4.0, 8.0, 16.0];
          const idx = hdClamp(Math.round(9 * control), 0, 9);
          seconds = beats[idx] * 60 / tempo;
        } else {
          seconds = 5 * control;
        }
        const target = nowPlaying ? 1 : 0;
        st.remaining = Math.max(1, Math.trunc(Math.max(seconds, 0.005) * sr * Math.abs(target - st.phase)));
        const lag = Math.max(0, Math.trunc(st.writeHead - st.readHead));
        const room = Math.max(1, st.left.length - lag - 1);
        if (st.remaining > room) st.remaining = room;
        st.phaseStep = (target - st.phase) / st.remaining;
        st.fadeIn = 0;
      }
    }
    const len = st.left.length;
    const playing = p[5] > 0.5;
    const crossfadeFrames = Math.max(1, Math.trunc(0.1 * sr));
    const smoothing = Math.max(0, 1 - 44.1 / sr);
    for (let i = 0; i < n; i++) {
      const inputL = L[i], inputR = R[i];
      const write = st.writeHead % len;
      st.left[write] = inputL; st.right[write] = inputR;
      st.writeHead += 1;
      if (st.remaining === 0) {
        st.readHead = st.writeHead;
        if (playing) {
          st.heldL = inputL; st.heldR = inputR;
          OL[i] = inputL; OR[i] = inputR;
        } else {
          st.heldL = hdFlush(st.heldL * smoothing);
          st.heldR = hdFlush(st.heldR * smoothing);
          OL[i] = st.heldL; OR[i] = st.heldR;
        }
        continue;
      }
      let outL = hdTapeStopRead(st.left, st.readHead);
      let outR = hdTapeStopRead(st.right, st.readHead);
      const speed = hdTapeStopSpeed(st.phase, p[6]);
      st.readHead += speed;
      st.phase = hdClamp(st.phase + st.phaseStep, 0, 1);
      st.remaining -= 1;
      if (playing && st.remaining < crossfadeFrames) {
        st.fadeIn = Math.min(1, st.fadeIn + 1 / crossfadeFrames);
        outL += (inputL - outL) * st.fadeIn;
        outR += (inputR - outR) * st.fadeIn;
      }
      st.heldL = outL; st.heldR = outR;
      OL[i] = outL; OR[i] = outR;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdSpreader                                                        *
 * p[5] = [enable, widthV (0..1 -> 0..2), lowBypassV, monoBass,      *
 *         separationV (0..1 -> -1..1)]                              *
 * Faithful translation of spreader.rs with its 4160-slot state.    *
 * ---------------------------------------------------------------- */
function hdSpreaderConfigure(st, sr) {
  const rate = hdClamp(sr, 1, 192000);
  const f = st.f;
  f[3] = Math.exp(-500 / rate);
  f[4] = 1 - f[3];
  const reciprocalTan = 1 / Math.tan(Math.min(47124 / rate, 1.5));
  st.maxDelay = Math.trunc(rate * 0.0063492);
  f[2085] = Math.trunc(rate * 0.0063492);
  f[15] = 3.1416 / rate;
  f[2097] = 1 - reciprocalTan;
  f[11] = 1 / (reciprocalTan + 1);
  f[2086] = 1 / Math.trunc(rate * 0.02322);
  f[4152] = 0.5 * reciprocalTan;
}
function hdSpreaderSetControls(st, p) {
  const f = st.f;
  f[5] = 1;
  f[8] = p[4];
  f[12] = 2 * p[1];
  f[16] = 10 * Math.pow(1000, p[2]);
  f[4157] = p[3];
}
HD_LIB.hdSpreader = {
  make(p, sr) {
    const st = {
      f: new Float64Array(4160), cursor: 0, maxDelay: 0, delayA: 0, delayB: 0, sr: sr
    };
    hdSpreaderConfigure(st, sr);
    hdSpreaderSetControls(st, p);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (sr !== st.sr) {
      st.f.fill(0); st.cursor = 0; st.maxDelay = 0; st.delayA = 0; st.delayB = 0; st.sr = sr;
      hdSpreaderConfigure(st, sr);
    }
    hdSpreaderSetControls(st, p);
    const f = st.f;
    const smooth = f[3], step = f[4];
    for (let i = 0; i < n; i++) {
      const left = L[i], right = R[i];
      const enable = f[5] * step + f[7] * smooth;
      const separation = f[8] * step + f[10] * smooth;
      const width = f[12] * step + f[14] * smooth;
      const lowBypass = f[16] * step + f[18] * smooth;
      f[6] = enable; f[9] = separation; f[13] = width; f[17] = lowBypass;
      const t = Math.tan(Math.min(f[15] * lowBypass, 1.5));
      const denominator = 1 / ((t + 1.4142) * t + 1);
      const a = ((enable * left - (f[22] + f[20] * (t + 1.4142))) * t) * denominator;
      const a1 = a + f[20];
      f[19] = f[20] + 2 * a;
      f[21] = f[22] + 2 * (a1 * t);
      const b = ((a1 * t + f[22]) - (f[30] + f[28] * (t + 1.4142))) * t * denominator;
      const c = ((enable * right - (f[26] + f[24] * (t + 1.4142))) * t) * denominator;
      const c1 = (c + f[24]) * t;
      const d = ((c1 + f[26]) - (f[34] + f[32] * (t + 1.4142))) * t * denominator;
      const b1 = (b + f[28]) * t;
      const d1 = (d + f[32]) * t;
      const leftLow = b1 + f[30];
      const rightLow = d1 + f[34];
      f[23] = f[24] + 2 * c;
      f[25] = f[26] + 2 * c1;
      f[27] = f[28] + 2 * b;
      f[29] = f[30] + 2 * b1;
      f[31] = f[32] + 2 * d;
      f[33] = f[34] + 2 * d1;
      const leftHigh = enable * left - a1 * 2.8284;
      const rightHigh = enable * right - (c + f[24]) * 2.8284;
      const sideA = leftHigh + rightHigh - (leftLow + rightLow);
      const sideB = rightLow + leftHigh;
      const sideC = leftLow + rightHigh;
      const slot = st.cursor & 2047;
      f[36 + slot] = sideA;
      f[2100 + slot] = sideB - sideC;
      const targetDelay = Math.trunc(f[2085] * width);
      let rampStep = f[2088];
      const ramp = f[2090];
      if (rampStep === 0) {
        if (ramp !== 0 || st.delayA === targetDelay) {
          if (ramp === 1 && st.delayB !== targetDelay) rampStep = -f[2086];
        } else {
          rampStep = f[2086];
        }
      } else if (ramp >= 1 || ramp <= 0) {
        rampStep = 0;
      }
      const nextRamp = hdClamp(ramp + rampStep, 0, 1);
      const nextDelayA = (st.delayB === targetDelay || ramp < 1) ? st.delayA : targetDelay;
      const nextDelayB = (st.delayA === targetDelay || ramp > 0) ? st.delayB : targetDelay;
      const delayA = Math.min(Math.max(nextDelayA, 0), st.maxDelay) >>> 0;
      const delayB = Math.min(Math.max(nextDelayB, 0), st.maxDelay) >>> 0;
      const readA = ((st.cursor - delayA) >>> 0) & 2047;
      const readB = ((st.cursor - delayB) >>> 0) & 2047;
      st.cursor = (st.cursor + 1) >>> 0;
      st.delayA = nextDelayA; st.delayB = nextDelayB;
      f[2087] = rampStep; f[2089] = nextRamp;
      const delayedSideB = (f[2100 + readA] + (f[2100 + readB] - f[2100 + readA]) * nextRamp) * width;
      const delayedSideA = f[36 + readA] + (f[36 + readB] - f[36 + readA]) * nextRamp;
      const allpassPole = f[2097], allpassGain = f[11], allpassFeed = f[4152];
      const previousDelayedB = f[4149], previousDelayedA = f[2096];
      const nextDelayedA = delayedSideA * width;
      const a2 = f[4154] * allpassPole + allpassFeed * (previousDelayedB - delayedSideB);
      const b2 = f[4151] * allpassPole - 0.5 * (delayedSideB + previousDelayedB);
      const c2 = f[4156] * allpassPole + allpassFeed * (previousDelayedA - nextDelayedA);
      const d2 = -(b2 * allpassGain);
      const e2 = -(a2 * allpassGain);
      const f2 = -(c2 * allpassGain);
      const g2 = -(f[2099] * allpassPole - 0.5 * (nextDelayedA + previousDelayedA)) * allpassGain;
      const wideB = 2 * d2 + e2 * 0.79621;
      const wideA = ((d2 + g2) + (f2 + e2) * 0.39811) - 0.5 * ((wideB + sideC) - sideB);
      const bassMono = f[4157] * step + f[4159] * smooth;
      const bass = (wideB + leftHigh + rightHigh) - (leftLow + rightLow) + bassMono * (leftLow + rightLow);
      const stereo = separation * (wideA + wideA);
      OL[i] = stereo + (1 - enable) * left + (1 - bassMono) * leftLow + 0.5 * bass;
      OR[i] = (1 - enable) * right + (1 - bassMono) * rightLow - stereo + 0.5 * bass;
      f[4148] = delayedSideB; f[2095] = nextDelayedA; f[4150] = d2; f[4153] = e2;
      f[4155] = f2; f[2098] = g2; f[4158] = bassMono;
      const pairs = [
        [7, 6], [10, 9], [14, 13], [18, 17], [20, 19], [22, 21], [24, 23], [26, 25],
        [28, 27], [30, 29], [32, 31], [34, 33], [2088, 2087], [2090, 2089], [2096, 2095],
        [2099, 2098], [4149, 4148], [4151, 4150], [4154, 4153], [4156, 4155], [4159, 4158]
      ];
      for (let q = 0; q < pairs.length; q++) {
        f[pairs[q][0]] = hdFlush(f[pairs[q][1]]);
      }
    }
  }
};
`;
