/**
 * Honeydew kernels, part 6: Pitcher, Pitcher 2 (shared pitch tracker +
 * PSOLA grains), Lemon Reverb and Lemon Limiter (Lemon Studio ports).
 */
export const HD_KERNELS6_SRC = String.raw`
/* ---------------------------------------------------------------- *
 * Shared pitch tracker (pitcher.rs Tracker)                         *
 * ---------------------------------------------------------------- */
function hdTrackerNew(sr, lowest) {
  const decimation = Math.max(1, Math.floor(sr / 12000));
  const rate = sr / decimation;
  const scoreLen = Math.ceil(rate / lowest) + 2;
  return {
    ring: new Float32Array(4096), index: 0, count: 0,
    decimation: decimation, decimationCount: 0, rate: rate,
    scores: new Float32Array(scoreLen)
  };
}
function hdTrackerPush(t, sample) {
  t.decimationCount += 1;
  if (t.decimationCount === t.decimation) {
    t.decimationCount = 0;
    t.ring[t.index] = sample;
    t.ring[t.index + 2048] = sample;
    t.index = (t.index + 1) % 2048;
    t.count = Math.min(t.count + 1, 2048);
  }
}
function hdTrackerReset(t) {
  t.ring.fill(0); t.index = 0; t.count = 0; t.decimationCount = 0;
}
/* Returns { kind: 'waiting' | 'unvoiced' | 'edge' | 'pitch', hz }. */
function hdTrackerSearch(t, highest, lowest, threshold) {
  const rate = t.rate;
  const minLag = Math.max(2, Math.floor(rate / highest));
  const maxLag = Math.min(Math.ceil(rate / lowest), t.scores.length - 2);
  const window = maxLag * 2;
  if (t.count < window + maxLag) return { kind: 'waiting', hz: 0 };
  const ring = t.ring;
  const end = t.index + 2048;
  const xStart = end - window - maxLag;
  let energyA = 0;
  const aStart = xStart + maxLag;
  for (let i = 0; i < window; i++) { const v = ring[aStart + i]; energyA += v * v; }
  let energyB = 0;
  const firstStart = xStart + maxLag - minLag;
  for (let i = 0; i < window; i++) { const v = ring[firstStart + i]; energyB += v * v; }
  const scores = t.scores;
  scores.fill(0);
  let bestLag = 0, bestScore = threshold;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const start = maxLag - lag;
    if (lag > minLag) {
      const add = ring[xStart + start], sub = ring[xStart + start + window];
      energyB += add * add - sub * sub;
    }
    if (energyA < 0.001 || energyB < 0.001) continue;
    let dot = 0;
    const base = xStart + start;
    for (let i = 0; i < window; i++) dot += ring[aStart + i] * ring[base + i];
    const score = dot / Math.sqrt(energyA * energyB);
    scores[lag] = score;
    const preferred = score - 0.0005 * lag;
    if (preferred > bestScore) { bestScore = preferred; bestLag = lag; }
  }
  let lag = bestLag;
  if (lag === 0) return { kind: 'unvoiced', hz: 0 };
  while (Math.floor(lag / 2) > minLag) {
    const half = Math.floor(lag / 2);
    let at = half;
    if (scores[half - 1] > scores[at]) at = half - 1;
    if (scores[half + 1] > scores[at]) at = half + 1;
    if (scores[at] < 0.9 * scores[lag]) break;
    lag = at;
  }
  if (lag === minLag || lag === maxLag) return { kind: 'edge', hz: 0 };
  const previous = scores[lag - 1], current = scores[lag], next = scores[lag + 1];
  const denominator = previous - 2 * current + next;
  let offset = 0;
  if (Math.abs(denominator) > 1e-6) offset = 0.5 * (previous - next) / denominator;
  offset = hdClamp(offset, -0.5, 0.5);
  return { kind: 'pitch', hz: rate / (lag + offset) };
}

/* ---------------------------------------------------------------- *
 * Shared PSOLA grains (pitcher.rs Grains)                          *
 * ---------------------------------------------------------------- */
const HD_GRAIN_FULL = 0.25;
function hdGrainsNew(len) {
  return { outL: new Float32Array(len), outR: new Float32Array(len), weights: new Float32Array(len) };
}
function hdGrainsReset(gr) { gr.outL.fill(0); gr.outR.fill(0); gr.weights.fill(0); }
function hdRingBack(writeIndex, len, lag) {
  let idx = (writeIndex - lag) % len;
  if (idx < 0) idx += len;
  return idx;
}
function hdGrainEmit(gr, histL, histR, histRef, histLen, writeIndex, now, latency, period, formant) {
  const room = latency > period ? latency - period - 1 : 0;
  const radius = Math.min(period, room);
  if (radius < 8) return;
  const searchStart = Math.ceil(period * Math.max(formant, 1));
  let lag = searchStart, peak = -Infinity;
  for (let candidate = searchStart; candidate <= searchStart + period; candidate++) {
    const value = histRef[hdRingBack(writeIndex, histLen, candidate)];
    if (value > peak) { peak = value; lag = candidate; }
  }
  const outputLen = gr.weights.length;
  let at = (now + latency - period - radius) % outputLen;
  if (at < 0) at += outputLen;
  const outL = gr.outL, outR = gr.outR, weights = gr.weights;
  for (let offset = -radius; offset <= radius; offset++) {
    const phase = (offset + radius) / (2 * radius);
    const s = Math.sin(Math.PI * phase);
    const weight = s * s;
    const source = lag - offset * formant;
    const whole = Math.floor(source);
    const fraction = source - whole;
    const newer = hdRingBack(writeIndex, histLen, whole);
    const older = hdRingBack(writeIndex, histLen, whole + 1);
    const sampleL = histL[newer] + (histL[older] - histL[newer]) * fraction;
    const sampleR = histR[newer] + (histR[older] - histR[newer]) * fraction;
    outL[at] += sampleL * weight;
    outR[at] += sampleR * weight;
    weights[at] += weight;
    at += 1;
    if (at === outputLen) at = 0;
  }
}
function hdGrainsTake(gr, now, fallbackL, fallbackR) {
  const weight = gr.weights[now];
  const fade = Math.max(0, 1 - weight / HD_GRAIN_FULL);
  const denom = Math.max(weight, HD_GRAIN_FULL);
  const wetL = gr.outL[now] / denom + fade * fallbackL;
  const wetR = gr.outR[now] / denom + fade * fallbackR;
  gr.outL[now] = 0; gr.outR[now] = 0; gr.weights[now] = 0;
  return [wetL, wetR];
}

/* ---------------------------------------------------------------- *
 * hdPitcher                                                         *
 * p[23] = [enable, speedV, pitchV, fineTuneV, formantMode,         *
 *   formantShiftV, inputChannelV, baseFreqV, stabilityV, mixV,      *
 *   bypass C..B (12), bypassSnapping]                               *
 * ---------------------------------------------------------------- */
const HD_PITCHER_NOTES = [true, false, true, true, false, true, false, true, true, false, true, false];
function hdPitcherRead(buffer, writeIndex, delay) {
  const len = buffer.length;
  let position = writeIndex - delay;
  if (position < 0) position += len;
  let index = Math.trunc(position);
  if (index >= len) index = 0;
  const next = index + 1 === len ? 0 : index + 1;
  return buffer[index] + (buffer[next] - buffer[index]) * (position - Math.trunc(position));
}
function hdPitcherShifted(buffer, writeIndex, phase, window) {
  const other = hdFract(phase + 0.5);
  const weight = 1 - Math.abs(2 * phase - 1);
  const otherWeight = 1 - Math.abs(2 * other - 1);
  const base = 0.5 * window;
  return weight * hdPitcherRead(buffer, writeIndex, base + phase * window) +
    otherWeight * hdPitcherRead(buffer, writeIndex, base + other * window);
}
function hdPitcherLatency(sr) { return Math.max(4, Math.floor(sr / 55) & ~3); }
HD_LIB.hdPitcher = {
  make(p, sr) {
    const latency = hdPitcherLatency(sr);
    const histLen = latency * 3 + 4;
    const st = {
      sr: sr, latency: latency, histLen: histLen,
      histL: new Float32Array(histLen), histR: new Float32Array(histLen), histM: new Float32Array(histLen),
      grains: hdGrainsNew(histLen), tracker: hdTrackerNew(sr, 55),
      writeIndex: 0, frames: 0, trackedFrequency: 0, targetRatio: 1, ratio: 1, phase: 0,
      grainCountdown: 0, stableTarget: 0, voiced: false, notes: HD_PITCHER_NOTES.slice()
    };
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const enable = p[0] >= 0.5;
    const speedV = hdClamp(p[1], 0, 1);
    const pitchV = hdClamp(p[2] === undefined ? 0.5 : p[2], 0, 1);
    const fineV = hdClamp(p[3] === undefined ? 0.5 : p[3], 0, 1);
    const formantMode = (p[4] || 0) !== 0;
    const formantShiftV = hdClamp(p[5] === undefined ? 0.5 : p[5], 0, 1);
    const inputChannel = Math.trunc(2 * hdClamp(p[6] || 0, 0, 1));
    const baseFreqV = hdClamp(p[7] === undefined ? 0.5 : p[7], 0, 1);
    const stabilityV = hdClamp(p[8] || 0, 0, 1);
    const mix = hdClamp(p[9] === undefined ? 1 : p[9], 0, 1);
    const bypassSnapping = (p[22] || 0) > 0.5;
    const bypassNotes = [];
    for (let i = 0; i < 12; i++) bypassNotes.push((p[10 + i] || 0) > 0.5);
    const baseFreq = 440 * Math.pow(2, (2 * baseFreqV - 1) / 12);
    const formantRatio = Math.pow(2, 2 * formantShiftV - 1);
    /* Catalog stores whole semitones/cents; round so 1/24-float dust cannot truncate down a step. */
    const semitones = Math.round(24 * pitchV - 12);
    const cents = Math.round(100 * fineV - 50) * 0.01;
    const notes = st.notes;
    const targetFor = (frequency) => {
      if (!isFinite(frequency) || frequency <= 0) return 0;
      const midi = 69 + 12 * Math.log2(frequency / baseFreq);
      const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
      const bypass = bypassSnapping || bypassNotes[pitchClass];
      let targetNote = midi;
      if (!bypass) {
        const center = Math.round(midi);
        let best = 0, bestDist = Infinity;
        for (let offset = -12; offset <= 12; offset++) {
          const note = center + offset;
          const pc = ((note % 12) + 12) % 12;
          if (!notes[pc]) continue;
          const d = Math.abs(midi - note);
          if (d < bestDist) { bestDist = d; best = note; }
        }
        targetNote = bestDist < Infinity ? best : midi;
      }
      return baseFreq * Math.pow(2, (targetNote + semitones + cents - 69) / 12);
    };
    const holdTarget = () => {
      if (st.trackedFrequency <= 0) return 1;
      const target = targetFor(st.trackedFrequency);
      if (stabilityV > 0 && st.stableTarget > 0 &&
        Math.abs(12 * Math.log2(target / st.stableTarget)) < stabilityV * 0.5) {
        return st.stableTarget / st.trackedFrequency;
      }
      st.stableTarget = target;
      return target / st.trackedFrequency;
    };
    const window = st.latency;
    const histLen = st.histLen;
    const histL = st.histL, histR = st.histR, histM = st.histM;
    const grains = st.grains;
    const tracker = st.tracker;
    const speed = Math.pow(1 - speedV, 3) * 3 + 0.001;
    const coefficient = Math.min(1, 8.82 / (sr * speed));
    for (let i = 0; i < n; i++) {
      const left = L[i], right = R[i];
      const mono = inputChannel === 0 ? left : (inputChannel === 1 ? 0.5 * (left + right) : right);
      hdTrackerPush(tracker, mono);
      if (st.frames % 64 === 0) {
        const res = hdTrackerSearch(tracker, 1500, 55, 0.3);
        if (res.kind === 'pitch') { st.trackedFrequency = res.hz; st.voiced = true; }
        else if (res.kind === 'unvoiced' || res.kind === 'edge') { st.voiced = false; }
        st.targetRatio = holdTarget();
      }
      st.ratio += coefficient * (hdClamp(st.targetRatio, 0.5, 2) - st.ratio);
      let phase = st.phase + (1 - st.ratio) / window;
      phase -= Math.floor(phase);
      st.phase = phase;
      const index = st.writeIndex;
      histL[index] = left; histR[index] = right; histM[index] = mono;
      if (formantMode && st.voiced) {
        st.grainCountdown -= 1;
        if (st.grainCountdown <= 0) {
          const period = Math.max(8, Math.trunc(Math.round(sr / st.trackedFrequency)));
          hdGrainEmit(grains, histL, histR, histM, histLen, index, index, st.latency, period, formantRatio);
          st.grainCountdown += hdClamp(sr / (st.trackedFrequency * st.ratio), 8, window);
        }
      } else {
        st.grainCountdown = 0;
      }
      const dryL = hdPitcherRead(histL, index, window);
      const dryR = hdPitcherRead(histR, index, window);
      const shiftedL = hdPitcherShifted(histL, index, phase, window);
      const shiftedR = hdPitcherShifted(histR, index, phase, window);
      const grainWet = hdGrainsTake(grains, index, shiftedL, shiftedR);
      const wetL = formantMode ? grainWet[0] : shiftedL;
      const wetR = formantMode ? grainWet[1] : shiftedR;
      OL[i] = dryL + mix * (wetL - dryL);
      OR[i] = dryR + mix * (wetR - dryR);
      st.writeIndex = (index + 1) % histLen;
      st.frames = (st.frames + 1) % 64;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdPitcher2                                                        *
 * p[27] = [enable, notes C..B (12), speedV, 0, 0, formantMode,      *
 *   formantRatioV, refChannelV, stabilityV, humanizationV,          *
 *   snapping, mixV, sensitivityV, vibratoV, lowLatency,             *
 *   processSibilants]                                               *
 * refChannelV: 0 left, 0.5 right, 1 both (reference (2v)|0).        *
 * ---------------------------------------------------------------- */
function hdPitcher2Window(lowLatency, sr) {
  const nominal = lowLatency >= 0.5 ? 1024 : 2048;
  return Math.trunc(nominal * 0.000022676 * sr);
}
function hdPitcher2Init(st, sr, lowLatency) {
  const window = hdPitcher2Window(lowLatency, sr);
  const latency = Math.trunc(1.2 * window);
  const histLen = Math.max(latency * 4 + 4096, 8192);
  const outputLen = latency * 4 + 4096;
  st.sr = sr; st.window = window; st.latency = latency; st.histLen = histLen;
  st.histL = new Float32Array(histLen); st.histR = new Float32Array(histLen); st.histRef = new Float32Array(histLen);
  st.grains = hdGrainsNew(outputLen);
  st.tracker = hdTrackerNew(sr, 65);
  st.writeIndex = 0; st.frames = 0; st.trackedFrequency = 0; st.targetFrequency = 0;
  st.stableTarget = 0; st.desiredRatio = 1; st.ratio = 1; st.grainCountdown = 0; st.vibratoPhase = 0;
  st.lowLatency = lowLatency;
}
HD_LIB.hdPitcher2 = {
  make(p, sr) {
    const lowLatency = (p[25] || 0) >= 0.5 ? 1 : 0;
    const st = {};
    hdPitcher2Init(st, sr, lowLatency);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const lowLatencyFlag = (p[25] || 0) >= 0.5 ? 1 : 0;
    if (sr !== st.sr || lowLatencyFlag !== st.lowLatency) hdPitcher2Init(st, sr, lowLatencyFlag);
    const enabled = p[0] >= 0.5;
    const speedV = hdClamp(p[13] === undefined ? 0.5 : p[13], 0, 1);
    const formantOn = (p[16] || 0) >= 0.5;
    const formantShift = 2 * hdClamp(p[17] === undefined ? 0.5 : p[17], 0, 1) - 1;
    const refChannel = Math.trunc(2 * hdClamp(p[18] === undefined ? 1 : p[18], 0, 1));
    const stabilityV = hdClamp(p[19] === undefined ? 0.5 : p[19], 0, 1);
    const humanization = hdClamp(p[20] || 0, 0, 1);
    const mix = enabled ? hdClamp(p[22] === undefined ? 1 : p[22], 0, 1) : 0;
    const sensitivityV = hdClamp(p[23] === undefined ? 0.5 : p[23], 0, 1);
    const vibratoV = hdClamp(p[24] || 0, 0, 1);
    const speedFactor = Math.pow(200, speedV) - 0.9;
    const coefficient = Math.min(1, speedFactor / sr);
    const sensitivityFactor = Math.pow(200, sensitivityV);
    const threshold = 0.15 + 0.3 / sensitivityFactor;
    const formantFactor = formantOn ? Math.pow(2, formantShift) : 1;
    const noteOn = [];
    for (let i = 0; i < 12; i++) noteOn.push((p[1 + i] || 0) > 0.5);
    const targetFor = (frequency) => {
      if (!isFinite(frequency) || frequency <= 0) return 0;
      const midi = 69 + 12 * Math.log2(frequency / 440);
      const center = Math.round(midi);
      let best = 0, bestDist = Infinity;
      for (let offset = -12; offset <= 12; offset++) {
        const note = center + offset;
        if (!noteOn[((note % 12) + 12) % 12]) continue;
        const d = Math.abs(midi - note);
        if (d < bestDist) { bestDist = d; best = note; }
      }
      if (bestDist === Infinity) return frequency;
      return 440 * Math.pow(2, (best - 69) / 12);
    };
    const holdTarget = () => {
      const target = targetFor(st.trackedFrequency);
      if (target > 0) {
        const hysteresis = stabilityV * 0.5;
        if (st.stableTarget === 0 || Math.abs(12 * Math.log2(target / st.stableTarget)) > hysteresis) {
          st.stableTarget = target;
        }
        st.targetFrequency = st.stableTarget;
      } else {
        st.targetFrequency = 0;
      }
      if (st.trackedFrequency > 0 && st.targetFrequency > 0) {
        const attraction = 1 - 0.5 * humanization;
        st.desiredRatio = hdClamp(Math.pow(st.targetFrequency / st.trackedFrequency, attraction), 0.5, 2);
      } else {
        st.desiredRatio = 1;
      }
    };
    const histLen = st.histLen;
    const histL = st.histL, histR = st.histR, histRef = st.histRef;
    const grains = st.grains;
    const outputLen = grains.weights.length;
    const tracker = st.tracker;
    const window = st.window, latency = st.latency;
    for (let i = 0; i < n; i++) {
      const left = L[i], right = R[i];
      const reference = refChannel === 0 ? left : (refChannel === 1 ? right : 0.5 * (left + right));
      const index = st.writeIndex;
      histL[index] = left; histR[index] = right; histRef[index] = reference;
      hdTrackerPush(tracker, reference);
      if (st.frames % 256 === 0) {
        const res = hdTrackerSearch(tracker, 1000, 65, threshold);
        if (res.kind === 'pitch') {
          st.trackedFrequency = res.hz;
        } else if (res.kind === 'unvoiced') {
          st.trackedFrequency = 0;
          st.stableTarget = 0;
        }
        holdTarget();
      }
      st.ratio += coefficient * (st.desiredRatio - st.ratio);
      st.vibratoPhase = hdFract(st.vibratoPhase + 5 / sr);
      if (st.trackedFrequency > 0 && enabled) {
        st.grainCountdown -= 1;
        if (st.grainCountdown <= 0) {
          let period = Math.round(sr / st.trackedFrequency);
          period = hdClamp(period, 8, Math.trunc(window / 2));
          const now = st.frames % outputLen;
          hdGrainEmit(grains, histL, histR, histRef, histLen, index, now, latency, period, formantFactor);
          const vibrato = Math.pow(2, vibratoV * 0.3 * Math.sin(HD_TAU * st.vibratoPhase) / 12);
          st.grainCountdown += hdClamp(sr / (st.trackedFrequency * st.ratio * vibrato), 8, sr / 65);
        }
      } else {
        st.grainCountdown = 0;
      }
      const dryIndex = hdRingBack(index, histLen, latency);
      const dryL = histL[dryIndex], dryR = histR[dryIndex];
      const now = st.frames % outputLen;
      const wet = hdGrainsTake(grains, now, dryL, dryR);
      OL[i] = dryL + mix * (wet[0] - dryL);
      OR[i] = dryR + mix * (wet[1] - dryR);
      st.writeIndex = (index + 1) % histLen;
      st.frames += 1;
    }
  }
};

/* ---------------------------------------------------------------- *
 * Lemon Reverb (Lemon Studio plate reverb / FL Reeverb 2 model)     *
 * p[18] = [enable, 15 normalized knobs, tempoPredelay, midSide]     *
 * knobs: lowCut, highCut, predelay, room, diffusion, decay,         *
 *   damping, bass, crossover, separation, dry, early, wet,          *
 *   modSpeed, modDepth                                              *
 * ---------------------------------------------------------------- */
const HD_LR_RANGES = [
  [19, 3000], [5, 221], [0, 384], [1, 100], [0, 100], [1, 200], [5, 221], [20, 300],
  [25, 2000], [-64, 64], [0, 160], [0, 160], [0, 160], [0, 2048], [0, 2048]
];
const HD_LR_DEFAULTS = [75, 40, 0, 50, 100, 15, 40, 100, 500, 0, 128, 128, 128, 684, 0];
const HD_LR_LINES = [142, 107, 379, 277, 672, 4453, 1800, 3720, 908, 4217, 2656, 3163];
const HD_LR_TAPS_L = [[9, 266], [9, 2974], [10, 1913], [11, 2496], [5, 1690], [6, 187], [7, 1566]];
const HD_LR_TAPS_R = [[5, 3627], [5, 353], [6, 1728], [7, 3173], [9, 1811], [10, 335], [11, 621]];
const HD_LR_LN001 = -6.907755278982137;
function hdRoundEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}
function hdLrStored(range, v) {
  return range[0] + hdRoundEven((range[1] - range[0]) * hdClamp(v, 0, 1));
}
function hdLrLowpass(h, irate) {
  if (h === 221) return 1;
  const q = 1 / irate;
  const x = 2 - Math.cos(h * 628.3185307179587 * q);
  const xx = x * x;
  return 1 - (x - Math.sqrt(xx - 1));
}
function hdLrLowCut(hz, irate) {
  if (hz === 19) return 0;
  const t = Math.tan(hz * Math.PI / irate);
  return (t - 1) / (t + 1);
}
function hdLrDiffCoef(n, spread, d, q) {
  if (d === 0) return 0;
  const a = n * (q * 0.5);
  return Math.exp(HD_LR_LN001 * a / (d * spread));
}
function hdLrQuarterGain(lp, t) {
  return Math.exp(0.25 * Math.log(Math.exp(HD_LR_LN001 * lp / t)));
}
function hdLrSlider(x) {
  if (x === 1) return 1;
  return (Math.exp(x * Math.log(11)) - 1) * 0.1;
}
function hdLrMatrix(v, separation, midSide) {
  const sep = separation / 64;
  let m;
  if (sep === 0) m = [v, v, 0, 0];
  else if (v === 0) m = [0, 0, 0, 0];
  else {
    const u = v / Math.cos(Math.PI / 4);
    const l = u * Math.cos(Math.PI / 4);
    const r = u * Math.sin(Math.PI / 4);
    const merge = sep < 0 ? sep : Math.min(1, (Math.exp(sep * Math.log(5)) - 1) * 0.25);
    m = [l * (1 - merge * 0.5), r * (1 - merge * 0.5), l * merge * 0.5, r * merge * 0.5];
  }
  if (midSide) { m[1] = -m[1]; m[3] = -m[3]; }
  return m;
}
function hdLrPredelay(steps, tempoSync, irate, bpm) {
  let p;
  if (tempoSync) p = steps * irate * 0.3125 / bpm;
  else p = steps * irate / 384;
  return Math.max(1, hdRoundEven(p));
}
function hdLrGeometry(room, irate) {
  const scale = Math.trunc((room + 15) * irate / 115);
  const len = (t) => Math.max(1, Math.trunc(scale * t / 20000));
  const off = (t) => Math.max(0, Math.trunc(scale * t / 20000));
  const lengths = HD_LR_LINES.map(len);
  const tapsL = HD_LR_TAPS_L.map((x) => [x[0], off(x[1])]);
  const tapsR = HD_LR_TAPS_R.map((x) => [x[0], off(x[1])]);
  const e = irate * (room + 3) * 3.3022917905026087e-7;
  const ol = Math.max(1, hdRoundEven(1102 * e));
  const or_ = Math.max(1, hdRoundEven(837 * e));
  const lo = Math.min(ol, or_);
  const gl = (lo / ol) * 0.5;
  const gr = (lo / or_) * 0.36;
  return { lengths: lengths, tapsL: tapsL, tapsR: tapsR, early: [ol, or_, gl, gr] };
}
function hdLrCoefs(knobs, geom, irate, bpm, tempoSync, midSide) {
  const q = 1 / irate;
  const rate = irate;
  const len = (i) => geom.lengths[i];
  const d = knobs[4] * 0.01;
  const diffuser = hdLrDiffCoef(len(0) + len(1), 0.07, d, q);
  const t0 = hdLrDiffCoef(len(4) + len(8), 0.35, d, q);
  const t1 = hdLrDiffCoef(len(6) + len(10), 0.51, d, q);
  const lp = len(5) + len(7) + len(9) + len(11);
  const t = knobs[5] * irate * 0.1;
  const decay = hdLrQuarterGain(lp, t);
  const tb = t * (knobs[7] * 0.01);
  let bass = hdLrQuarterGain(lp, tb) / decay;
  const shelfGain = (bass - 1) * 0.5;
  bass = Math.min(bass, 1);
  const tc = Math.tan(knobs[8] * Math.PI * q);
  const shelf = (tc - bass) / (tc + bass);
  const sp = knobs[13] / 2048;
  const step = (sp * sp * sp * 9.9 + 0.1) / rate;
  const target = (knobs[14] / 2048) * 0.0045351475 * rate;
  const slew = 1 - Math.pow(0.01, 1 / (rate * 0.1));
  return {
    highCut: hdLrLowpass(knobs[1], irate),
    lowCut: hdLrLowCut(knobs[0], irate),
    damping: hdLrLowpass(knobs[6], irate),
    diffuser: diffuser, t0: t0, t1: t1, decay: decay, shelf: shelf, shelfGain: shelfGain,
    predelay: hdLrPredelay(knobs[2], tempoSync, irate, bpm),
    step: step, target: target, slew: slew,
    dry: hdLrSlider(knobs[10] / 128),
    early: hdLrMatrix(hdLrSlider(knobs[11] / 256), knobs[9], midSide),
    reverb: hdLrMatrix(hdLrSlider(knobs[12] / 256), knobs[9], midSide),
    midSide: midSide
  };
}
function hdLrLineNew(len) { return { buf: new Float32Array(Math.max(1, len)), pos: 0 }; }
function hdLrLineOut(l) { return l.buf[l.pos]; }
function hdLrLinePush(l, v) {
  l.buf[l.pos] = v;
  l.pos += 1;
  if (l.pos === l.buf.length) l.pos = 0;
}
function hdLrLineDelay(l, x) { const y = l.buf[l.pos]; hdLrLinePush(l, x); return y; }
function hdLrLineAllpass(l, x, f, b) {
  const y = hdLrLineOut(l) - f * x;
  hdLrLinePush(l, b * y + x);
  return y;
}
function hdLrLineTap(l, k) {
  const n = l.buf.length;
  const idx = (l.pos + n - (k % n)) % n;
  return l.buf[idx];
}
function hdLrLineClear(l) { l.buf.fill(0); }
function hdLrHistNew(len) { return { buf: new Float32Array(Math.max(2, len)), w: 0 }; }
function hdLrHistAgo(h, k) {
  const n = h.buf.length;
  return h.buf[(h.w + n - 1 - (k % n)) % n];
}
function hdLrHistBefore(h, k) {
  const n = h.buf.length;
  return h.buf[(h.w + n - (k % n)) % n];
}
function hdLrHistPush(h, v) {
  h.buf[h.w] = v;
  h.w += 1;
  if (h.w === h.buf.length) h.w = 0;
}
function hdLrHistGrow(h, len) {
  if (len > h.buf.length) {
    const old = h.buf, n = old.length;
    const nb = new Float32Array(len);
    for (let i = 0; i < n; i++) nb[len - n + i] = old[(h.w + i) % n];
    h.buf = nb; h.w = 0;
  }
}
function hdLrHistClear(h) { h.buf.fill(0); }
function hdLrLevels(c) {
  return [c.dry, c.early[0], c.early[1], c.early[2], c.early[3], c.reverb[0], c.reverb[1], c.reverb[2], c.reverb[3]];
}
function hdLrCurrentLevels(st, target) {
  if (!st.ramp) return target;
  const a = st.ramp.left / 1024;
  const out = [];
  for (let i = 0; i < 9; i++) out.push(st.ramp.from[i] * a + target[i] * (1 - a));
  return out;
}
function hdLrSizeLines(st) {
  const room = st.knobs[3];
  if (st.room === room) return;
  st.room = room;
  st.geom = hdLrGeometry(room, st.irate);
  st.lines = [];
  for (let i = 0; i < 12; i++) st.lines.push(hdLrLineNew(st.geom.lengths[i]));
  const ol = st.geom.early[0], or_ = st.geom.early[1];
  st.early = hdLrHistNew(Math.max(ol, or_) + 2);
}
function hdLrHalfNew() { return { x: 0, s: 0, d: 0 }; }
function hdLrHalf(h, x, pre, c, md, n, f) {
  const s = (x - h.s) * c.shelf + h.x;
  h.x = x; h.s = s;
  const y = (((s + x) * c.shelfGain + x + pre) - h.d) * c.damping + h.d;
  h.d = y;
  hdLrHistPush(md, y);
  return f * hdLrHistAgo(md, n + 1) + (1 - f) * hdLrHistAgo(md, n);
}
function hdLrMixMat(ol, or_, xl, xr, m) {
  if (m[2] === 0 && m[3] === 0) {
    if (m[0] === 0 && m[1] === 0) return [ol, or_];
    return [xl * m[0] + ol, xr * m[1] + or_];
  }
  return [xl * m[0] + xr * m[2] + ol, xr * m[1] + xl * m[3] + or_];
}
HD_LIB.hdLemonReverb = {
  make(p, sr, bpm) {
    const irate = Math.max(1, Math.round(sr));
    const knobs = [];
    for (let k = 0; k < 15; k++) {
      const v = p && p.length > 1 + k ? p[1 + k] : undefined;
      knobs.push(v === undefined ? HD_LR_DEFAULTS[k] : hdLrStored(HD_LR_RANGES[k], v));
    }
    const tempoSync = p && p.length > 16 ? p[16] >= 0.5 : false;
    const midSide = p && p.length > 17 ? p[17] >= 0.5 : false;
    const tempo = bpm > 0 ? bpm : 120;
    const st = {
      irate: irate, bpm: tempo, knobs: knobs.slice(), tempoSync: tempoSync, midSide: midSide,
      room: null, geom: null, c: null, lines: [],
      early: hdLrHistNew(2), pre: hdLrHistNew(2 * irate + 2),
      modA: hdLrHistNew(Math.ceil(0.0045351475 * irate) + 4),
      modB: hdLrHistNew(Math.ceil(0.0045351475 * irate) + 4),
      halfA: hdLrHalfNew(), halfB: hdLrHalfNew(),
      lp: 0, lcX: 0, lcA: 0, ph: 0, depth: 0, ramp: null, tmp: [0, 0, 0, 0]
    };
    hdLrSizeLines(st);
    st.c = hdLrCoefs(knobs, st.geom, irate, tempo, tempoSync, midSide);
    st.c.predelay = hdLrPredelay(knobs[2], tempoSync, irate, tempo);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const newKnobs = [];
    for (let k = 0; k < 15; k++) {
      const v = p.length > 1 + k ? p[1 + k] : undefined;
      newKnobs.push(v === undefined ? HD_LR_DEFAULTS[k] : hdLrStored(HD_LR_RANGES[k], v));
    }
    const newTempoSync = p.length > 16 ? p[16] >= 0.5 : false;
    const newMidSide = p.length > 17 ? p[17] >= 0.5 : false;
    const tempo = bpm > 0 ? bpm : 120;
    let changed = newTempoSync !== st.tempoSync || newMidSide !== st.midSide;
    if (!changed) {
      for (let k = 0; k < 15; k++) if (newKnobs[k] !== st.knobs[k]) { changed = true; break; }
    }
    if (changed) {
      const oldLevels = hdLrLevels(st.c);
      const oldCurrent = hdLrCurrentLevels(st, oldLevels);
      st.knobs = newKnobs;
      st.tempoSync = newTempoSync; st.midSide = newMidSide;
      st.bpm = tempo;
      hdLrSizeLines(st);
      st.c = hdLrCoefs(st.knobs, st.geom, st.irate, tempo, st.tempoSync, st.midSide);
      const newLevels = hdLrLevels(st.c);
      let diff = false;
      for (let i = 0; i < 9; i++) if (oldCurrent[i] !== newLevels[i]) { diff = true; break; }
      if (diff) st.ramp = { from: oldCurrent, left: 1024 };
    } else if (tempo !== st.bpm) {
      st.bpm = tempo;
      if (st.tempoSync) st.c.predelay = hdLrPredelay(st.knobs[2], true, st.irate, tempo);
    }
    if (st.c.predelay + 1 > st.pre.buf.length) hdLrHistGrow(st.pre, st.c.predelay + 1);
    const c = st.c, lines = st.lines, geom = st.geom;
    const tapsL = geom.tapsL, tapsR = geom.tapsR;
    const olE = geom.early[0], orE = geom.early[1], gl = geom.early[2], gr = geom.early[3];
    for (let i = 0; i < n; i++) {
      const il = L[i], ir = R[i];
      const m = c.midSide ? il - ir : il + ir;
      // 1. Modulation
      const sine = Math.sin(st.ph * HD_TAU);
      st.ph += c.step;
      st.ph -= Math.trunc(st.ph);
      if (Math.abs(c.target - st.depth) < 0.01) st.depth = c.target;
      else st.depth = (c.target - st.depth) * c.slew + st.depth + 1e-30;
      const sweep = st.depth * ((sine + 1) * 0.5);
      const nn = Math.trunc(sweep);
      const ff = sweep - nn;
      // 2. Early reflections
      const erL = hdLrHistBefore(st.early, olE) * gl;
      const erR = hdLrHistBefore(st.early, orE) * gr;
      // 3. Tank
      const preVal = hdLrHistBefore(st.pre, c.predelay) + 1e-20;
      let x = hdLrLineOut(lines[11]) * c.decay;
      let y = hdLrHalf(st.halfA, x, preVal, c, st.modA, nn, ff);
      y = hdLrLineAllpass(lines[4], y, c.t0, c.t0);
      y = hdLrLineDelay(lines[5], y) * c.decay;
      y = hdLrLineAllpass(lines[6], y, c.t1, c.t1);
      hdLrLinePush(lines[7], y);
      x = hdLrLineTap(lines[7], 0) * c.decay;
      y = hdLrHalf(st.halfB, x, preVal, c, st.modB, nn, ff);
      y = hdLrLineAllpass(lines[8], y, c.t0, c.t0);
      y = hdLrLineDelay(lines[9], y) * c.decay;
      y = hdLrLineAllpass(lines[10], y, c.t1, c.t1);
      hdLrLinePush(lines[11], y);
      const k = 1 - c.decay;
      const c06 = k * 0.6 + c.decay;
      const c025 = k * 0.25 + c.decay;
      const c07 = k * 0.7 + c.decay;
      const c02 = k * 0.2 + c.decay;
      const c05 = k * 0.5 + c.decay;
      const tl = (q) => hdLrLineTap(lines[tapsL[q][0]], tapsL[q][1]);
      const tr = (q) => hdLrLineTap(lines[tapsR[q][0]], tapsR[q][1]);
      let wl = (((tl(0) - c025 * tl(1)) - c07 * tl(2)) - c02 * tl(3)) + c06 * tl(4) + tl(5) + c05 * tl(6);
      let wr = ((((c025 * tr(0) + tr(1)) - c07 * tr(2)) - c02 * tr(3)) - c06 * tr(4)) + tr(5) + c05 * tr(6);
      // 4. Feeding the input
      let fx = ((m + 1e-30) - st.lp) * c.highCut + st.lp;
      st.lp = fx;
      const a = (fx - st.lcA) * c.lowCut + st.lcX;
      st.lcX = fx; st.lcA = a;
      fx = c.lowCut !== 0 ? (fx - a) * 0.5 + 1e-30 : fx;
      fx = hdLrLineAllpass(lines[0], fx, c.diffuser, c.diffuser);
      hdLrHistPush(st.early, fx);
      fx = hdLrLineAllpass(lines[1], fx, c.diffuser, c.diffuser);
      fx = hdLrLineAllpass(lines[2], fx, c.diffuser, c.diffuser);
      fx = hdLrLineAllpass(lines[3], fx, c.diffuser, c.diffuser);
      hdLrHistPush(st.pre, fx);
      // Levels (with optional glide)
      let dry = c.dry, earlyM = c.early, reverbM = c.reverb;
      if (st.ramp) {
        st.ramp.left -= 1;
        const ra = st.ramp.left / 1024;
        const to = [c.dry, c.early[0], c.early[1], c.early[2], c.early[3], c.reverb[0], c.reverb[1], c.reverb[2], c.reverb[3]];
        const v = [];
        for (let q = 0; q < 9; q++) v.push(st.ramp.from[q] * ra + to[q] * (1 - ra));
        if (st.ramp.left === 0) st.ramp = null;
        dry = v[0]; earlyM = [v[1], v[2], v[3], v[4]]; reverbM = [v[5], v[6], v[7], v[8]];
      }
      let outL, outR;
      if (dry === 0) { outL = 0; outR = 0; }
      else if (dry === 1) { outL = il; outR = ir; }
      else { outL = il * dry; outR = ir * dry; }
      let mixed = hdLrMixMat(outL, outR, erL, erR, earlyM);
      mixed = hdLrMixMat(mixed[0], mixed[1], wl, wr, reverbM);
      OL[i] = mixed[0]; OR[i] = mixed[1];
    }
  }
};

/* ---------------------------------------------------------------- *
 * Lemon Limiter (Lemon Studio Dynamics / FL Limiter model)          *
 * p[19] = [enable, 18 normalized knobs, ceilingSafety]              *
 * ---------------------------------------------------------------- */
const HD_LM_RANGES = [
  [0, 2000], [0, 1000], [0, 2000], [0, 10000], [1, 8], [0, 10000], [1, 8], [0, 10000],
  [0, 1000], [-1000, 1000], [-1000, 1000], [0, 10000], [0, 10000], [1, 8], [0, 10000],
  [0, 1000], [0, 1000], [0, 10000]
];
const HD_LM_DEFAULTS = [1000, 1000, 1000, 1115, 3, 5000, 3, 2882, 1000, 0, 0, 0, 6666, 1, 650, 1000, 0, 4187];
const HD_LM_SILENT = 1e-6;
const HD_LM_FLAG_EXACT = 1;
const HD_LM_F32 = Math.fround;
function hdLmLevel(v, b) {
  const t = HD_LM_F32(v * 0.001);
  if (t === 1) return 1;
  const x = HD_LM_F32(t * HD_LM_F32(Math.log(b)));
  return HD_LM_F32((Math.exp(x) - 1) * HD_LM_F32(1 / (b - 1)));
}
function hdLmTimeMs(v) {
  const x = HD_LM_F32(v * 0.0001);
  return HD_LM_F32(HD_LM_F32(Math.exp(x * Math.log(501)) - 1) * 2);
}
function hdLmTimeSamples(v, rate) { return hdLmTimeMs(v) * 0.001 * rate; }
function hdLmCoef(t) { return t > 0 ? Math.pow(0.01, 1 / Math.max(1, t)) : 0; }
function hdLmChainNew(start) { return { rise: 0, fall: 0, start: start, s: [] }; }
function hdLmChainSet(chain, stages, rise, fall) {
  if (stages !== chain.s.length) {
    chain.s = new Array(stages);
    chain.s.fill(chain.start);
  }
  chain.rise = hdLmCoef(rise);
  chain.fall = hdLmCoef(fall);
}
function hdLmChainReset(chain, v) { chain.s.fill(v); }
function hdLmChainSample(chain, x) {
  const s = chain.s;
  for (let i = 0; i < s.length; i++) {
    const v = x;
    const c = v >= s[i] ? chain.rise : chain.fall;
    s[i] = v + (s[i] - v) * c;
    x = HD_LM_F32(s[i]);
  }
  return x;
}
function hdLmChainFlush(chain) {
  const s = chain.s;
  for (let i = 0; i < s.length; i++) {
    if (!(Math.abs(s[i]) > 1 / 16777216)) s[i] = 0;
  }
}
function hdLmLimiterValues(p) {
  const values = new Array(18);
  for (let k = 0; k < 18; k++) {
    const v = p.length > 1 + k ? p[1 + k] : undefined;
    values[k] = v === undefined ? HD_LM_DEFAULTS[k] : hdLrStored(HD_LM_RANGES[k], v);
  }
  const safety = p.length <= 19 ? true : p[19] >= 0.5;
  return { values: values, flags: safety ? 0 : HD_LM_FLAG_EXACT };
}
function hdLmWork(st, fresh) {
  const p = st.values, rate = st.rate, flags = st.flags;
  const w = {};
  w.gain = hdLmLevel(p[0], 7);
  w.ceiling = hdLmLevel(p[2], 3);
  w.limit = (flags & HD_LM_FLAG_EXACT) !== 0 ? w.ceiling : w.ceiling * 0.975;
  w.gateGain = hdLmLevel(p[15], 7);
  w.gateBelow = Math.min(hdLmLevel(p[16], 7), w.limit);
  w.gateCoef = HD_LM_F32(Math.exp(Math.log(0.01) / (Math.max(hdLmTimeSamples(p[17], rate), 1) * 2)));
  w.knee = hdLmLevel(p[1], 3);
  w.saturate = w.knee < 1;
  if (w.saturate) {
    const room = Math.min(w.ceiling, 1) - w.knee;
    w.room = room > 0 ? room : 1.5258789e-5;
  } else w.room = 0;
  w.comp = p[8] < 1000;
  const dbUnit = HD_LM_F32(Math.log(10) * 0.05);
  w.threshold = Math.max(hdLmLevel(p[8], 7), Math.exp(dbUnit * -60));
  w.thrDb = HD_LM_F32(Math.log10(w.threshold) * 20);
  w.top = w.threshold * 100;
  const cRatio = HD_LM_F32(Math.exp(HD_LM_F32(HD_LM_F32(Math.abs(p[9]) * 0.001) * Math.log(51)) - 1));
  w.ratio = p[9] > 0 ? HD_LM_F32(1 / (cRatio * 0.38 + 1)) : HD_LM_F32(cRatio * 0.06 + 1);
  w.slope = w.ratio - 1;
  const kv = p[10];
  const kKnee = HD_LM_F32(Math.exp(HD_LM_F32(Math.abs(kv) * 0.001) * Math.log(201)) - 1);
  if (kv > 0) {
    w.kneeKind = 1;
    w.ka = HD_LM_F32(kKnee * 0.005);
    w.kb = HD_LM_F32(1 / Math.log(w.ka + 1));
    w.kc = 0;
  } else if (kv < 0) {
    w.kneeKind = -1;
    w.ka = HD_LM_F32(kKnee * 0.001);
    w.kb = HD_LM_F32(Math.log(w.ka + 1));
    w.kc = 1 / w.ka;
  } else {
    w.kneeKind = 0; w.ka = 0; w.kb = 0; w.kc = 0;
  }
  const look = Math.max(0, hdRoundEven(hdLmTimeSamples(p[3], rate)));
  w.look = look;
  w.peakN = Math.max(1, look, Math.max(0, hdRoundEven(hdLmTimeSamples(p[7], rate))));
  w.rmsM = Math.max(1, Math.max(0, hdRoundEven(hdLmTimeSamples(p[14], rate))));
  w.tail = look + hdRoundEven(rate * 1.5);
  // Smoother chains
  const rel = hdLmTimeSamples(p[5], rate);
  const relStages = rel === 0 ? 0 : Math.trunc(hdClamp(p[6], 0, 64));
  hdLmChainSet(st.release, relStages, 0, rel * 2 / Math.sqrt(Math.max(relStages, 1)));
  const cs = Math.trunc(hdClamp(p[13], 0, 64));
  const sq = Math.sqrt(Math.max(cs, 1));
  hdLmChainSet(st.compressor, cs, hdLmTimeSamples(p[11], rate) / sq, hdLmTimeSamples(p[12], rate) * 2 / sq);
  const attStages = look < 1 ? 0 : Math.trunc(hdClamp(p[4], 0, 64));
  const at = HD_LM_F32(HD_LM_F32(look * 0.8)) / Math.sqrt(Math.max(attStages, 1));
  hdLmChainSet(st.attack, attStages, at, at);
  const old = st.w || {};
  st.w = w;
  if (fresh || old.look !== look) {
    st.delayL = new Float32Array(look);
    st.delayR = new Float32Array(look);
    st.delayAt = 0;
  }
  if (fresh || old.peakN !== w.peakN) {
    st.qPos = []; st.qVal = []; st.qHead = 0; st.qTail = 0;
    st.peakN = w.peakN;
  }
  if (fresh || old.rmsM !== w.rmsM) {
    st.rmsRing = new Float32Array(w.rmsM);
    st.rmsAt = 0; st.rmsSum = 0;
  }
}
function hdLmReset(st) {
  hdLmChainReset(st.attack, 1);
  hdLmChainReset(st.release, 0);
  hdLmChainReset(st.compressor, 0);
  st.gateState = 1;
  if (st.delayL) { st.delayL.fill(0); st.delayR.fill(0); }
  st.delayAt = 0;
}
HD_LIB.hdLemonLimiter = {
  make(p, sr) {
    const lv = hdLmLimiterValues(p || []);
    const st = {
      rate: sr, values: lv.values, flags: lv.flags, w: null,
      release: hdLmChainNew(0), compressor: hdLmChainNew(0), attack: hdLmChainNew(1),
      gateState: 1, pos: 0, counter: 0, asleep: true,
      delayL: new Float32Array(0), delayR: new Float32Array(0), delayAt: 0,
      rmsRing: new Float32Array(0), rmsAt: 0, rmsSum: 0,
      qPos: [], qVal: [], qHead: 0, qTail: 0, peakN: 1, lastValues: lv.values.slice(), lastFlags: lv.flags,
      tmpL: new Float32Array(1), tmpR: new Float32Array(1)
    };
    hdLmWork(st, true);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    if (sr !== st.rate) {
      st.rate = sr;
      hdLmWork(st, true);
    }
    const lv = hdLmLimiterValues(p);
    let changed = lv.flags !== st.flags;
    let timeChanged = false;
    for (let k = 0; k < 18; k++) {
      if (lv.values[k] !== st.values[k]) {
        changed = true;
        if ((k >= 3 && k <= 7) || (k >= 11 && k <= 14) || k === 17) timeChanged = true;
      }
    }
    if (changed) {
      if (timeChanged) st.gateState = 1;
      st.values = lv.values; st.flags = lv.flags;
      hdLmWork(st, false);
    }
    const w = st.w;
    const rate = st.rate;
    for (let i = 0; i < n; i++) {
      let left = L[i], right = R[i];
      const sound = Math.abs(left) > HD_LM_SILENT || Math.abs(right) > HD_LM_SILENT;
      if (sound) {
        st.counter = w.tail;
      } else {
        st.counter -= 1;
        if (st.counter <= -1) {
          if (!st.asleep) { st.asleep = true; hdLmReset(st); }
          OL[i] = left; OR[i] = right;
          continue;
        }
      }
      st.asleep = false;
      // 1. Peak of undelayed input
      const pk = Math.max(Math.abs(left), Math.abs(right));
      const at = st.pos;
      while (st.qTail > st.qHead && st.qVal[st.qTail - 1] <= pk) st.qTail -= 1;
      st.qPos[st.qTail] = at; st.qVal[st.qTail] = pk; st.qTail += 1;
      while (st.qHead < st.qTail && st.qPos[st.qHead] + w.peakN <= at) st.qHead += 1;
      if (st.qHead > 1024) {
        st.qPos = st.qPos.slice(st.qHead, st.qTail);
        st.qVal = st.qVal.slice(st.qHead, st.qTail);
        st.qTail -= st.qHead; st.qHead = 0;
      }
      let peak = st.qHead < st.qTail ? st.qVal[st.qHead] : 0;
      st.pos += 1;
      // 2. Compressor
      let g = w.gain;
      if (w.comp) {
        const m = w.rmsM;
        const x = left * left + right * right;
        st.rmsSum = st.rmsSum - st.rmsRing[st.rmsAt] + x;
        st.rmsRing[st.rmsAt] = x;
        st.rmsAt = (st.rmsAt + 1) % m;
        let rv = Math.sqrt(Math.max((1 / (2 * m)) * st.rmsSum, 0));
        rv = hdLmChainSample(st.compressor, rv);
        if (rv > w.threshold) {
          const over = HD_LM_F32(Math.log10(Math.min(rv, w.top))) * 20 - w.thrDb;
          const db = w.kneeKind === 0 ? over * w.slope : (() => {
            let u = over + 1;
            if (w.kneeKind > 0) u = HD_LM_F32(Math.log(u * w.ka + 1)) * w.kb;
            else u = (HD_LM_F32(Math.exp(u * w.kb)) - 1) * w.kc;
            return (u - 1) * w.ratio - over;
          })();
          g = Math.exp(Math.min(db * HD_LM_F32(Math.log(10) * 0.05), 80)) * w.gain;
        }
      }
      // 3. Delay by look-ahead
      if (w.look > 0) {
        const outL = st.delayL[st.delayAt], outR = st.delayR[st.delayAt];
        st.delayL[st.delayAt] = left; st.delayR[st.delayAt] = right;
        st.delayAt = (st.delayAt + 1) % w.look;
        left = outL; right = outR;
      }
      // 4. Limiter and gate on release-smoothed held peak
      peak = hdLmChainSample(st.release, peak);
      if (peak * g > w.limit) g = w.limit / peak;
      if (peak < w.gateBelow) g = w.gateGain + (st.gateState - w.gateGain) * w.gateCoef;
      st.gateState = g;
      // 5. Attack smoothing
      g = hdLmChainSample(st.attack, g);
      // 6/7. Output and ceiling
      const ceiling = w.ceiling;
      const invRoom = w.room > 0 ? 1 / w.room : 0;
      let outL = left * g, outR = right * g;
      if (w.saturate) {
        let a = Math.abs(outL);
        if (a > w.knee) {
          const y = (1 - Math.exp((w.knee - a) * invRoom)) * w.room + w.knee;
          outL = outL < 0 ? -y : y;
        }
        a = Math.abs(outR);
        if (a > w.knee) {
          const y = (1 - Math.exp((w.knee - a) * invRoom)) * w.room + w.knee;
          outR = outR < 0 ? -y : y;
        }
      } else {
        if (Math.abs(outL) > ceiling) outL = outL < 0 ? -ceiling : ceiling;
        if (Math.abs(outR) > ceiling) outR = outR < 0 ? -ceiling : ceiling;
      }
      hdLmChainFlush(st.release); hdLmChainFlush(st.compressor); hdLmChainFlush(st.attack);
      OL[i] = outL; OR[i] = outR;
    }
  }
};
`;
