/**
 * Honeydew kernels, part 2: phaser, stereo tools, gate, tape delay, flanger,
 * wow & flutter and the trance delay.
 */
export const HD_KERNELS2_SRC = String.raw`
/* ---------------------------------------------------------------- *
 * hdPhaser p = [periodBeats, amountV, feedbackV, centerV, mixV,      *
 *               synced, freeRateV, shapeCode, stereoV]                *
 * ---------------------------------------------------------------- */
HD_LIB.hdPhaser = {
  make() {
    return {
      st0: new Float32Array(6), st1: new Float32Array(6),
      fb: [0, 0], phase: 0, low: 0, high: 0
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const period = Math.max(1e-6, p[0]);
    const depth = 0.25 * Math.pow(p[1], 3);
    const feedback = 0.95 * p[2];
    const center = p[3] * p[3];
    const mix = p[4] * p[4];
    const synced = p[5] !== 0;
    const freeRate = 0.1 + 9.9 * Math.pow(p[6], 3);
    const shape = p[7] | 0;
    const stereoOffset = p[8] * 0.5;
    const low = 50 / sr;
    const high = Math.min(16000 / sr, 0.499);
    const increment = synced ? bpm / (60 * period * sr) : freeRate / sr;
    const coefficient = (phase) => {
      let osc;
      if (shape === 1) osc = 2 * phase - 1;
      else if (shape === 2) osc = phase <= 0.5 ? -1 : 1;
      else osc = Math.sin(phase * HD_TAU);
      const freq = hdClamp(low + (center + depth * osc) * (high - low), low, high);
      return (1 - freq) / (1 + freq);
    };
    const stages0 = st.st0, stages1 = st.st1;
    for (let i = 0; i < n; i++) {
      const cL = coefficient(st.phase);
      const cR = coefficient(hdFract(st.phase + stereoOffset));
      st.phase = hdFract(st.phase + increment);
      let s = L[i] + 1e-30 + feedback * st.fb[0];
      for (let k = 0; k < 6; k++) {
        const out = stages0[k] - cL * s;
        stages0[k] = s + cL * out;
        s = out;
      }
      st.fb[0] = s;
      OL[i] = L[i] + mix * s;
      s = R[i] + 1e-30 + feedback * st.fb[1];
      for (let k = 0; k < 6; k++) {
        const out = stages1[k] - cR * s;
        stages1[k] = s + cR * out;
        s = out;
      }
      st.fb[1] = s;
      OR[i] = R[i] + mix * s;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdStereoizer p = [strength, timbre, focusV, lrV, panV]              *
 * ---------------------------------------------------------------- */
HD_LIB.hdStereoizer = {
  make(p, sr) {
    const sharedLen = Math.max(2, Math.trunc(sr * 0.05));
    const sideLen = Math.max(2, Math.trunc(sr * 0.025));
    return {
      shared: new Float32Array(sharedLen), lh: new Float32Array(sideLen), rh: new Float32Array(sideLen),
      sw: 0, ssw: 0, focusState: 0, panCur: [p[4] === 0.5 ? 0.5 : null, null], panInit: false
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const shared = st.shared, sharedLen = shared.length;
    const lh = st.lh, rh = st.rh, sideLen = lh.length;
    const strength = p[0] * p[0];
    const minimum = Math.trunc(sr * 0.0005);
    const sharedDelay = minimum + Math.pow(p[1], 3) * (sharedLen - minimum - 1);
    const focus = 1 - 2 * p[2];
    const focusHigh = focus < 0;
    const base = focusHigh ? 0.99 : 0.8;
    const focusCoef = focusHigh ? Math.pow(-base * focus, 3) : Math.pow(1 - base * focus, 3);
    const side = Math.pow(2 * p[3] - 1, 3) * (sideLen - 1);
    const leftDelay = Math.max(-side, 0);
    const rightDelay = Math.max(side, 0);
    const panTarget = [hdClamp(2 - 2 * p[4], 0, 1), hdClamp(2 * p[4], 0, 1)];
    if (!st.panInit) { st.panCur = [panTarget[0], panTarget[1]]; st.panInit = true; }
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      let wetL = l, wetR = r;
      if (strength > 0.001) {
        const tap = hdReadFrac(shared, st.sw, sharedDelay);
        st.focusState = hdFlush(st.focusState + focusCoef * (tap - st.focusState));
        const component = focusHigh ? tap - st.focusState : st.focusState;
        wetL += strength * component;
        wetR -= strength * component;
      }
      shared[st.sw] = l + r;
      st.sw = (st.sw + 1) % sharedLen;
      let outL = leftDelay > 0.9 ? hdReadFrac(lh, st.ssw, leftDelay) : wetL;
      let outR = rightDelay > 0.9 ? hdReadFrac(rh, st.ssw, rightDelay) : wetR;
      lh[st.ssw] = wetL; rh[st.ssw] = wetR;
      st.ssw = (st.ssw + 1) % sideLen;
      for (let c = 0; c < 2; c++) {
        st.panCur[c] += 0.01 * (panTarget[c] - st.panCur[c]);
        if (Math.abs(st.panCur[c] - panTarget[c]) < 0.001) st.panCur[c] = panTarget[c];
      }
      OL[i] = outL * st.panCur[0];
      OR[i] = outR * st.panCur[1];
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdSpacer p = [lrNorm, panV, separationV, invLrCode, msNorm,        *
 *               invMsCode, modeCode]                                 *
 * ---------------------------------------------------------------- */
HD_LIB.hdSpacer = {
  make(p, sr) {
    const maxLr = sr * 0.3, maxMs = sr * 0.1;
    const sizeLr = Math.max(2, hdPow2(Math.ceil(maxLr)));
    const sizeMs = Math.max(2, hdPow2(Math.ceil(maxMs)));
    return {
      paths: [new Float32Array(sizeLr), new Float32Array(sizeLr), new Float32Array(sizeMs), new Float32Array(sizeMs)],
      positions: [0, 0], controls: [0.5, 0.5, 0.5, 0.5], maxLr, maxMs
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const targets = [p[0], p[1], p[2], p[4]];
    const invLr = p[3] | 0, invMs = p[5] | 0, mode = p[6] | 0;
    const c = st.controls;
    const paths = st.paths, pos = st.positions;
    const maxLr = st.maxLr, maxMs = st.maxMs;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) c[k] += 0.001 * (targets[k] - c[k]);
      const lrShift = Math.pow(2 * c[0] - 1, 3);
      const readLr = pos[0];
      let left = hdWriteRead(paths[0], readLr, L[i], hdClamp(maxLr * lrShift, 0, maxLr));
      let right = hdWriteRead(paths[1], readLr, R[i], hdClamp(-maxLr * lrShift, 0, maxLr));
      pos[0] = (readLr + 1) % paths[0].length;
      if (invLr & 1) left = -left;
      if (invLr & 2) right = -right;
      const sep = c[2];
      if (sep < 0.5) {
        const half = 0.5 - sep;
        const adj = left - half * right;
        right = right - half * adj;
        left = adj;
      } else {
        const mid = 0.5 * (left + right);
        const side = (left - right) * (1 - sep);
        left = mid + side; right = mid - side;
      }
      const pan = c[1];
      if (pan !== 0.5) {
        left *= Math.min(2 - 2 * pan, 1);
        right *= Math.min(2 * pan, 1);
      }
      if (mode !== 2) {
        const mid = 0.5 * (left + right);
        const side = 0.5 * (left - right);
        left = mid; right = side;
      }
      if (invMs & 1) left = -left;
      if (invMs & 2) right = -right;
      const msShift = Math.pow(2 * c[3] - 1, 5);
      const readMs = pos[1];
      const mid = hdWriteRead(paths[2], readMs, left, hdClamp(maxMs * msShift, 0, maxMs));
      const side = hdWriteRead(paths[3], readMs, right, hdClamp(-maxMs * msShift, 0, maxMs));
      pos[1] = (readMs + 1) % paths[2].length;
      if (mode === 1) { OL[i] = mid; OR[i] = side; }
      else { OL[i] = mid + side; OR[i] = mid - side; }
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdGate p = [thrV, asymV, attackSec, attCurveV, releaseSec,         *
 *             relCurveV, mixV, holdSec]                              *
 * ---------------------------------------------------------------- */
function hdGateCurve(phase, curvature) {
  if (curvature === 0 || phase === 0 || phase === 1) return phase;
  let curved;
  if (curvature > 0) curved = Math.exp(phase * HD_LN10 * 3 - HD_LN10 * 3);
  else curved = Math.max(1 + Math.log(phase) / (HD_LN10 * 3), 0);
  return phase + Math.abs(curvature) * (curved - phase);
}
HD_LIB.hdGate = {
  make() {
    return {
      histL: new Float32Array(256), histR: new Float32Array(256), wi: 0,
      sums: [0, 0], levelDb: [-60, -60], phase: 0, gain: 0, open: false, holdRemaining: 0
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const thrDb = -60 + 66 * p[0];
    const asymDb = 66 * p[1] * p[1];
    const attackStep = p[2] === 0 ? 1 : 1 / (sr * p[2]);
    const attCurve = 2 * p[3] - 1;
    const releaseStep = p[4] === 0 ? 1 : 1 / (sr * p[4]);
    const relCurve = 2 * p[5] - 1;
    const mix = 2 * p[6] - 1;
    const floor = Math.pow(10, -3 * Math.abs(mix));
    const inverted = mix < 0;
    const holdFrames = Math.trunc(sr * p[7]);
    const hL = st.histL, hR = st.histR;
    for (let i = 0; i < n; i++) {
      hL[st.wi] = L[i]; hR[st.wi] = R[i];
      st.sums[0] += L[i] * L[i];
      st.sums[1] += R[i] * R[i];
      st.wi = (st.wi + 1) & 255;
      if (st.wi === 0) {
        for (let c = 0; c < 2; c++) {
          const sum = st.sums[c];
          st.levelDb[c] = sum <= 0 ? -60 : 10 * Math.log10(sum / 256);
          st.sums[c] = 0;
        }
      }
      const level = Math.max(st.levelDb[0], st.levelDb[1]);
      if (level > thrDb) { st.open = true; st.holdRemaining = holdFrames; }
      else if (level < thrDb - asymDb) {
        if (st.holdRemaining > 0) st.holdRemaining -= 1;
        else st.open = false;
      }
      if (st.open) st.phase = Math.min(1, st.phase + attackStep);
      else st.phase = Math.max(0, st.phase - releaseStep);
      const shaped = hdGateCurve(st.phase, st.open ? attCurve : relCurve);
      const env = inverted ? 1 - shaped : shaped;
      const target = floor + (1 - floor) * env;
      st.gain += 0.1 * (target - st.gain);
      OL[i] = hL[st.wi] * st.gain;
      OR[i] = hR[st.wi] * st.gain;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdTapeDelay p = [timeV, feedbackV, asyncV, mixV]                    *
 * ---------------------------------------------------------------- */
HD_LIB.hdTapeDelay = {
  make(p, sr) {
    const capacity = Math.max(4, Math.trunc(sr));
    const len = capacity + 3;
    const base = p[0] * p[0];
    const asyncV = p[2];
    const norm = asyncV < 0.5 ? [base * (asyncV + 0.5), base] : (asyncV > 0.5 ? [base, base * (1.5 - asyncV)] : [base, base]);
    const mk = (n) => ({ buffer: new Float32Array(len), wi: 0, cur: 2 + (capacity - 2) * n, target: 2 + (capacity - 2) * n });
    return { lines: [mk(norm[0]), mk(norm[1])], capacity };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const base = p[0] * p[0];
    const asyncV = p[2];
    const norm = asyncV < 0.5 ? [base * (asyncV + 0.5), base] : (asyncV > 0.5 ? [base, base * (1.5 - asyncV)] : [base, base]);
    const cap = st.capacity;
    const feedback = p[1];
    const wet = p[3] * p[1];
    const l0 = st.lines[0], l1 = st.lines[1];
    l0.target = hdClamp(2 + (cap - 2) * norm[0], 2, l0.buffer.length - 2);
    l1.target = hdClamp(2 + (cap - 2) * norm[1], 2, l1.buffer.length - 2);
    for (let i = 0; i < n; i++) {
      l0.cur += 0.001 * (l0.target - l0.cur);
      const wetL = hdReadFrac(l0.buffer, l0.wi, l0.cur);
      l0.buffer[l0.wi] = hdFlush(L[i] + feedback * wetL);
      l0.wi = (l0.wi + 1) % l0.buffer.length;
      l1.cur += 0.001 * (l1.target - l1.cur);
      const wetR = hdReadFrac(l1.buffer, l1.wi, l1.cur);
      l1.buffer[l1.wi] = hdFlush(R[i] + feedback * wetR);
      l1.wi = (l1.wi + 1) % l1.buffer.length;
      OL[i] = L[i] + wet * wetL;
      OR[i] = R[i] + wet * wetR;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdFlanger p = [periodBeats, synced, freeRateV, shapeCode, amountV, *
 *   delayV, feedbackV, invFeedback, stereoV, mixV, invMix]           *
 * ---------------------------------------------------------------- */
HD_LIB.hdFlanger = {
  make(p, sr) {
    const capacity = Math.max(4, Math.trunc(sr * 0.005));
    const len = capacity + 3;
    const base = 0.5 * p[5] * p[5];
    const target = 2 + (capacity - 2) * base;
    return {
      lines: [
        { buffer: new Float32Array(len), wi: 0, cur: target, target },
        { buffer: new Float32Array(len), wi: 0, cur: target, target }
      ],
      capacity, phase: 0
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const period = Math.max(1e-6, p[0]);
    const synced = p[1] !== 0;
    const freeRate = 0.1 + 9.9 * Math.pow(p[2], 3);
    const shape = p[3] | 0;
    const base = 0.5 * p[5] * p[5];
    const depth = 0.5 * base * p[4];
    const feedback = p[6] * (p[7] !== 0 ? -1 : 1);
    const stereoOffset = p[8] * 0.5;
    const mix = p[9] * p[9] * (p[10] !== 0 ? -1 : 1);
    const capacity = st.capacity;
    const increment = synced ? bpm / (60 * period * sr) : freeRate / sr;
    const l0 = st.lines[0], l1 = st.lines[1];
    for (let i = 0; i < n; i++) {
      const wL = hdSimpleLfo(shape, st.phase);
      const wR = hdSimpleLfo(shape, hdFract(st.phase + stereoOffset));
      st.phase = hdFract(st.phase + increment);
      l0.target = 2 + (capacity - 2) * hdClamp(base + depth * wL, 0, 1);
      l1.target = 2 + (capacity - 2) * hdClamp(base + depth * wR, 0, 1);
      l0.cur += 0.001 * (l0.target - l0.cur);
      const wetL = hdReadFrac(l0.buffer, l0.wi, l0.cur);
      l0.buffer[l0.wi] = hdFlush(L[i] + feedback * wetL);
      l0.wi = (l0.wi + 1) % l0.buffer.length;
      l1.cur += 0.001 * (l1.target - l1.cur);
      const wetR = hdReadFrac(l1.buffer, l1.wi, l1.cur);
      l1.buffer[l1.wi] = hdFlush(R[i] + feedback * wetR);
      l1.wi = (l1.wi + 1) % l1.buffer.length;
      OL[i] = L[i] + mix * wetL;
      OR[i] = R[i] + mix * wetR;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdWowFlutter p = [wowRateV, wowPeriodBeats, wowAmountV,            *
 *   flutterRateV, flutterPeriodBeats, flutterAmountV, synced,        *
 *   randomRateV, randomAmountV]                                      *
 * ---------------------------------------------------------------- */
HD_LIB.hdWowFlutter = {
  make(p, sr) {
    const wowMax = 0.142 * sr, flutterMax = 0.003 * sr;
    const len = hdPow2(Math.max(2, Math.ceil(wowMax + flutterMax)));
    return {
      lines: [new Float32Array(len), new Float32Array(len)], wi: 0,
      wowMax, flutterMax, wowDepth: 0, flutterDepth: 0, wowRate: 0.1 + 4.9 * p[0],
      wowRateTarget: 0.1 + 4.9 * p[0], baseWowRate: 0.1 + 4.9 * p[0],
      flutterRate: 5 + 15 * p[3], randomAmount: 0, phases: [0, 0], outputs: [0, 0],
      countdown: 0, seed: 0x9e3779b9
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const wowMax = st.wowMax, flutterMax = st.flutterMax;
    const baseWow = 0.1 + 4.9 * p[0];
    if (baseWow !== st.baseWowRate) { st.baseWowRate = baseWow; st.wowRateTarget = baseWow; }
    const wowPeriod = Math.max(1e-6, p[1]);
    const wowDepthTarget = Math.expm1(5 * p[2]) * 0.006783655;
    const flutterRate = 5 + 15 * p[3];
    const flutterPeriod = Math.max(1e-6, p[4]);
    const flutterDepthTarget = p[5];
    const synced = p[6] > 0.5;
    const randomRate = 0.1 + 9.9 * p[7];
    const randomAmountTarget = p[8];
    const smoothing = 44.1 / sr;
    const incWow = synced ? bpm / (60 * wowPeriod * sr) : st.wowRate / sr;
    const incFlut = synced ? bpm / (60 * flutterPeriod * sr) : flutterRate / sr;
    const span = Math.max(wowMax + flutterMax, 1e-30);
    const lineL = st.lines[0], lineR = st.lines[1];
    const len = lineL.length;
    for (let i = 0; i < n; i++) {
      st.wowDepth += smoothing * (wowDepthTarget - st.wowDepth);
      st.flutterDepth += smoothing * (flutterDepthTarget - st.flutterDepth);
      st.randomAmount += smoothing * (randomAmountTarget - st.randomAmount);
      st.wowRate += smoothing * (st.wowRateTarget - st.wowRate);
      if (st.countdown === 0) {
        let s = st.seed;
        s = (s ^ (s << 13)) >>> 0;
        s = (s ^ (s >>> 17)) >>> 0;
        s = (s ^ (s << 5)) >>> 0;
        st.seed = s >>> 0;
        const fraction = ((s >>> 8) & 0xffffff) / 16777216;
        const low = baseWow + (0.1 - baseWow) * st.randomAmount;
        const high = baseWow + (5 - baseWow) * st.randomAmount;
        st.wowRateTarget = low + fraction * (high - low);
        st.countdown = Math.max(1, Math.trunc(sr / randomRate));
      }
      st.countdown -= 1;
      const wowDelay = hdClamp(0.5 * wowMax * (1 + st.outputs[0]) * st.wowDepth, 0, wowMax);
      const flutterDelay = hdClamp(0.5 * flutterMax * (1 + st.outputs[1]) * st.flutterDepth, 0, flutterMax);
      const delay = wowDelay + flutterDelay;
      OL[i] = hdWriteRead(lineL, st.wi, L[i], delay);
      OR[i] = hdWriteRead(lineR, st.wi, R[i], delay);
      st.wi = (st.wi + 1) % len;
      st.outputs[0] = Math.sin(st.phases[0] * HD_TAU);
      st.outputs[1] = Math.sin(st.phases[1] * HD_TAU);
      st.phases[0] = hdFract(st.phases[0] + incWow);
      st.phases[1] = hdFract(st.phases[1] + incFlut);
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdTranceDelay p = [periodBeats, feedbackV, mixV, filterV, mode,   *
 *                    inputPanV]                                      *
 * ---------------------------------------------------------------- */
HD_LIB.hdTranceDelay = {
  make(p, sr) {
    const length = Math.max(1, Math.trunc(sr * 2));
    return {
      left: new Float32Array(length), right: new Float32Array(length), aux: new Float32Array(length),
      il: 0, ir: 0, ia: 0, filterState: [0, 0], currentPan: -1, mode: -1
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const mode = p[4] | 0;
    if (mode !== st.mode) {
      st.mode = mode;
      st.left.fill(0); st.right.fill(0); st.aux.fill(0);
      st.il = 0; st.ir = 0; st.ia = 0; st.filterState[0] = 0; st.filterState[1] = 0; st.currentPan = -1;
    }
    const period = Math.max(1e-6, p[0]);
    const delay = hdClamp(Math.trunc(sr * 60 * period / bpm), 1, st.left.length);
    const feedback = p[1] * 0.99;
    const mix = p[2] * p[2];
    const filter = p[3];
    const inputPan = p[5];
    const left = st.left, right = st.right, aux = st.aux;
    const bufLen = left.length;
    const control = filter * 2;
    const coef = control <= 1 ? control : Math.pow(control - 1, 4);
    const filt = (ch, input) => {
      st.filterState[ch] = hdFlush(st.filterState[ch] + (input - st.filterState[ch]) * coef);
      return control <= 1 ? st.filterState[ch] : input - st.filterState[ch];
    };
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      if (mode === 1) {
        if (st.il >= delay) st.il = 0;
        if (st.ir >= delay) st.ir = 0;
        if (st.currentPan < 0) st.currentPan = inputPan;
        else if (st.currentPan !== inputPan) {
          st.currentPan += (inputPan - st.currentPan) * 0.01;
          if (Math.abs(inputPan - st.currentPan) < 0.001) st.currentPan = inputPan;
        }
        const lw = hdClamp(2 - 2 * st.currentPan, 0, 1);
        const rw = hdClamp(2 * st.currentPan, 0, 1);
        const dl = left[st.il] + 1e-30, dr = right[st.ir] + 1e-30;
        const wl = filt(0, dl), wr = filt(1, dr);
        left[st.il] = (r * rw + wr) * feedback;
        right[st.ir] = (l * lw + wl) * feedback;
        st.il = (st.il + 1) % delay; st.ir = (st.ir + 1) % delay;
        OL[i] = l + hdFlush(mix * wl);
        OR[i] = r + hdFlush(mix * wr);
        continue;
      }
      let dryL = l;
      if (mode === 2) {
        if (st.ia >= delay) st.ia = 0;
        aux[st.ia] = l;
        st.ia = (st.ia + 1) % delay;
        dryL = aux[st.ia];
      }
      const length = mode === 2 ? Math.min(delay * 2, bufLen) : delay;
      if (st.il >= length) st.il = 0;
      if (st.ir >= length) st.ir = 0;
      const dl = left[st.il] + 1e-30, dr = right[st.ir] + 1e-30;
      const wl = filt(0, dl), wr = filt(1, dr);
      left[st.il] = (dryL + wl) * feedback;
      right[st.ir] = (r + wr) * feedback;
      st.il = (st.il + 1) % length; st.ir = (st.ir + 1) % length;
      OL[i] = dryL + hdFlush(mix * wl);
      OR[i] = r + hdFlush(mix * wr);
    }
  }
};
`;
