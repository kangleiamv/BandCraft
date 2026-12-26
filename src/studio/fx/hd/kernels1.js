/**
 * Honeydew kernels, part 1: equalizers, filter, leveller, dynamics, drive
 * and the time-based modulation classics.
 */
export const HD_KERNELS1_SRC = String.raw`
/* ---------------------------------------------------------------- *
 * hdEqualizer  p = [kind0, chan0, gainDb0, hz0, q0, ... x4]         *
 * ---------------------------------------------------------------- */
HD_LIB.hdEqualizer = {
  make() {
    const bands = [];
    for (let i = 0; i < 4; i++) bands.push({ l: new HDBiquad(), r: new HDBiquad() });
    return { bands };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    for (let i = 0; i < 4; i++) {
      const b = st.bands[i];
      const kind = p[i * 6] | 0;
      const ch = p[i * 6 + 1] | 0;
      const g = p[i * 6 + 2];
      const hz = p[i * 6 + 3];
      const q = p[i * 6 + 4];
      let gl = g, gr = g;
      if (ch === 1) { gl = g; gr = 0; }
      else if (ch === 2) { gl = 0; gr = g; }
      else if (ch === 3) { gl = g; gr = -g; }
      else if (ch === 4) { gl = -g; gr = g; }
      const resp = kind === 0 ? 3 : (kind === 2 ? 5 : 4);
      b.l.setParametric(resp, hz, q, gl, sr * 2);
      b.r.setParametric(resp, hz, q, gr, sr * 2);
    }
    for (let i = 0; i < n; i++) {
      let l = L[i], r = R[i];
      for (let k = 0; k < 4; k++) {
        l = st.bands[k].l.run(l);
        r = st.bands[k].r.run(r);
      }
      OL[i] = l; OR[i] = r;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdGraphicEq  p = [g80, g160, g375, g750, g1500, g3000, g6000, g12k] (dB) */
/* ---------------------------------------------------------------- */
const HD_GRAPHIC_HZ = [80, 160, 375, 750, 1500, 3000, 6000, 12000];
HD_LIB.hdGraphicEq = {
  make() {
    const bands = [];
    for (let i = 0; i < 8; i++) bands.push({ l: new HDBiquad(), r: new HDBiquad() });
    return { bands };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    for (let i = 0; i < 8; i++) {
      const resp = i === 0 ? 3 : (i === 7 ? 5 : 4);
      st.bands[i].l.setParametric(resp, HD_GRAPHIC_HZ[i], 1, p[i] || 0, sr);
      st.bands[i].r.setParametric(resp, HD_GRAPHIC_HZ[i], 1, p[i] || 0, sr);
    }
    for (let i = 0; i < n; i++) {
      let l = L[i], r = R[i];
      for (let k = 0; k < 8; k++) {
        l = st.bands[k].l.run(l);
        r = st.bands[k].r.run(r);
      }
      OL[i] = l; OR[i] = r;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdTunedEq  p = [key(0..11), q, g0..g7]                             *
 * ---------------------------------------------------------------- */
HD_LIB.hdTunedEq = {
  make() {
    const bands = [];
    for (let i = 0; i < 8; i++) bands.push({ l: new HDBiquad(), r: new HDBiquad() });
    return { bands };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const key = p[0] | 0;
    const q = p[1];
    for (let i = 0; i < 8; i++) {
      const resp = i === 0 ? 3 : (i === 7 ? 5 : 4);
      const hz = 110 * Math.pow(2, key / 12 - 0.75 + i);
      const g = p[2 + i] || 0;
      st.bands[i].l.setParametric(resp, hz, q, g, sr);
      st.bands[i].r.setParametric(resp, hz, q, g, sr);
    }
    for (let i = 0; i < n; i++) {
      let l = L[i], r = R[i];
      for (let k = 0; k < 8; k++) {
        l = st.bands[k].l.run(l);
        r = st.bands[k].r.run(r);
      }
      OL[i] = l; OR[i] = r;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdFilter  p = [hz, q, response(0 lp,1 bp,2 hp), passes(1,2,4)]      *
 * ---------------------------------------------------------------- */
HD_LIB.hdFilter = {
  make() {
    const sections = [];
    for (let i = 0; i < 8; i++) sections.push({ l: new HDBiquad(), r: new HDBiquad() });
    return { sections, delayL: new Float32Array(4), delayR: new Float32Array(4) };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const hz = p[0], q = p[1], resp = p[2] | 0, passes = p[3] | 0;
    const active = passes * 2;
    const gain = resp === 0 ? Math.pow(0.8, passes) : 1;
    for (let s = 0; s < active; s++) {
      st.sections[s].l.setFilter(resp, hz, q, sr);
      st.sections[s].r.setFilter(resp, hz, q, sr);
    }
    const dL = st.delayL, dR = st.delayR;
    for (let i = 0; i < n; i++) {
      let l = L[i], r = R[i];
      for (let pIdx = 0; pIdx < passes; pIdx++) {
        const a = pIdx * 2, b = a + 1;
        const nextL = st.sections[a].l.run(l);
        const nextR = st.sections[a].r.run(r);
        l = st.sections[b].l.run(dL[pIdx]);
        r = st.sections[b].r.run(dR[pIdx]);
        dL[pIdx] = nextL; dR[pIdx] = nextR;
      }
      OL[i] = l * gain; OR[i] = r * gain;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdLeveller  p = [amp (linear gain), panV (0..1)]                    *
 * ---------------------------------------------------------------- */
HD_LIB.hdLeveller = {
  make(p) {
    return { gain: p[0], left: p[1], right: p[2] };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const tg = p[0], tl = p[1], tr = p[2];
    for (let i = 0; i < n; i++) {
      st.gain = hdFlush(st.gain + 0.01 * (tg - st.gain));
      st.left = hdFlush(st.left + 0.01 * (tl - st.left));
      st.right = hdFlush(st.right + 0.01 * (tr - st.right));
      OL[i] = L[i] * st.gain * st.left;
      OR[i] = R[i] * st.gain * st.right;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdCompressor p = [thrV, ratioV, attV, relV, levelV, holdV, auto,   *
 *                  inputV, rms]  (all reference-normalized)          *
 * ---------------------------------------------------------------- */
HD_LIB.hdCompressor = {
  make() { return { held: 0, env: 0, holdRemaining: 0 }; },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const attackSeconds = 0.05 * p[2] * p[2];
    const attackStep = attackSeconds < 1 / sr ? 1 : 1 - Math.pow(0.1, 1 / (sr * attackSeconds));
    const holdFrames = Math.trunc(sr * 0.05 * p[5] * p[5]);
    const releaseSeconds = 0.01 + 0.49 * p[3] * p[3];
    const releaseMul = Math.pow(0.1, 1 / (sr * releaseSeconds));
    const threshold = hdDb(-40 + 40 * p[0]);
    const ratio = 1 + 19 * p[1] * p[1];
    let inverseRatio;
    if (ratio >= 20) inverseRatio = 0;
    else if (threshold >= 1) inverseRatio = 1 / ratio;
    else {
      const cu = hdDb((-40 + 40 * p[0]) * (1 - 1 / ratio));
      inverseRatio = (cu - threshold) / Math.max(1e-38, 1 - threshold);
    }
    const detectorGain = hdDb(-20 + 40 * p[7]);
    const autoGain = p[6] >= 0.5 ? 1 / (threshold + inverseRatio * (1 - threshold)) : 1;
    const levelDb = p[6] >= 0.5 ? -20 + 40 * p[4] : 40 * p[4];
    const makeup = hdDb(levelDb) * autoGain;
    const rms = p[8] > 0.5;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      const detector = (rms ? Math.sqrt((l * l + r * r) * 0.5) : Math.max(Math.abs(l), Math.abs(r))) * detectorGain;
      if (detector > st.held) { st.held = detector; st.holdRemaining = holdFrames; }
      else if (st.holdRemaining > 0) st.holdRemaining -= 1;
      else st.held = hdFlush(st.held * releaseMul);
      st.env = hdFlush(st.env + attackStep * (st.held - st.env));
      const reduction = st.env < threshold ? 1 : (threshold + inverseRatio * (st.env - threshold)) / Math.max(1e-38, st.env);
      const gain = reduction * makeup;
      OL[i] = l * gain; OR[i] = r * gain;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdDistortion p = [driveV, bitV, gainV, stereoV, mode(0..3), biasV]  *
 * ---------------------------------------------------------------- */
HD_LIB.hdDistortion = {
  make() { return { holdRemaining: 0, heldL: 0, heldR: 0, biasL: 0, biasR: 0 }; },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const left = Math.min(2 * p[3], 1);
    const right = Math.min(2 - 2 * p[3], 1);
    const drive = p[0];
    const mode = p[4] | 0;
    let dl, dr;
    if (mode === 0) { dl = Math.pow(10, 5 * drive * left) - 1; dr = Math.pow(10, 5 * drive * right) - 1; }
    else if (mode === 1) { dl = Math.pow(10, 4 * drive * left) - 0.99; dr = Math.pow(10, 4 * drive * right) - 0.99; }
    else if (mode === 2) { dl = 20 * drive * drive * left; dr = 20 * drive * drive * right; }
    else { dl = Math.pow(10, 3 * drive * drive * left); dr = Math.pow(10, 3 * drive * drive * right); }
    const bias = Math.pow(2 * p[5] - 1, 5);
    const outputGain = Math.pow(10, 1.2 * p[2] - 1.2);
    const holdInterval = 1 + Math.trunc(256 * Math.pow(p[1], 4));
    const bstep = 220.5 / sr;
    const shape = (signal, d) => {
      if (mode === 0) return (d + 1) * signal / (1 + d * Math.abs(signal));
      if (mode === 1) return Math.tanh(d * signal) / Math.tanh(d);
      if (mode === 2) {
        if (signal >= 0) return 1 + (signal - 1) * Math.pow(10, -d * signal);
        return -1 + (signal + 1) * Math.pow(10, d * signal);
      }
      return hdClamp(d * signal, -1, 1);
    };
    for (let i = 0; i < n; i++) {
      if (st.holdRemaining === 0) {
        st.heldL = shape(L[i] + bias, dl);
        st.heldR = shape(R[i] + bias, dr);
        st.holdRemaining = holdInterval;
      }
      st.holdRemaining -= 1;
      let l = st.heldL * outputGain;
      let r = st.heldR * outputGain;
      if (bias !== 0) {
        st.biasL = hdFlush(st.biasL + (l - st.biasL) * bstep);
        st.biasR = hdFlush(st.biasR + (r - st.biasR) * bstep);
        l -= st.biasL; r -= st.biasR;
      }
      OL[i] = l; OR[i] = r;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdLimiterLegacy p = [thrV, relV, outV]                              *
 * ---------------------------------------------------------------- */
HD_LIB.hdLimiterLegacy = {
  make() { return { phase: 1, base: 1 }; },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const threshold = Math.pow(10, 1.2 * p[0] - 1.2);
    const outputGain = Math.pow(10, (36 * p[2] - 24) * 0.05);
    const releaseFrames = 1 + 100 * Math.pow(0.2 * (1 - p[1]), 2);
    const step = releaseFrames / sr;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const sine = Math.sin(st.phase * 1.5708);
      let reduction = 1 + (sine * sine - 1) * (1 - st.base);
      if (reduction * peak > threshold) {
        reduction = peak > 0 ? threshold / peak : 1;
        st.phase = 0; st.base = reduction;
      }
      st.phase = Math.min(1, st.phase + step);
      const gain = outputGain * reduction / threshold;
      OL[i] = l * gain; OR[i] = r * gain;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdLimiter p = [inV, outV, relV, thrV]                               *
 * ---------------------------------------------------------------- */
HD_LIB.hdLimiter = {
  make(p, sr) {
    const size = Math.trunc(sr * 0.002);
    return { dl: new Float32Array(size), dr: new Float32Array(size), wi: 0, phase: 1, held: 1 };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const inGain = Math.pow(10, (48 * p[0] - 24) * 0.05);
    const outGain = Math.pow(10, (48 * p[1] - 24) * 0.05);
    const relSec = 0.1 + 1.9 * Math.pow(p[2], 4);
    const threshold = Math.pow(10, (24 * p[3] - 24) * 0.05);
    const len = st.dl.length;
    for (let i = 0; i < n; i++) {
      const inL = L[i] * inGain, inR = R[i] * inGain;
      const peak = Math.max(Math.abs(inL), Math.abs(inR));
      let releaseSine = 0;
      if (st.phase > 0) {
        const s = Math.sin(st.phase * HD_HALF_PI);
        st.phase -= 1 / (sr * relSec);
        if (st.phase <= 0) { st.phase = 0; releaseSine = 0; } else releaseSine = s;
      }
      const gain = st.held + (1 - st.held) * (1 - releaseSine);
      if (gain * peak > threshold) {
        st.phase = 1;
        st.held = peak > 0 ? threshold / peak : 1;
      }
      if (len === 0) { OL[i] = inL * gain * outGain; OR[i] = inR * gain * outGain; continue; }
      const dl = st.dl[st.wi], dr = st.dr[st.wi];
      st.dl[st.wi] = inL; st.dr[st.wi] = inR;
      st.wi += 1; if (st.wi === len) st.wi = 0;
      OL[i] = dl * gain * outGain; OR[i] = dr * gain * outGain;
    }
  }
};

/* ---------------------------------------------------------------- *
 * AutoDuck shared core. Legacy p = [ducking, attack, curve];          *
 * modern p = [ducking, attack, curve, time, shift, hold, shapeIdx].   *
 * Phases follow the transport's running beat clock when playing.      *
 * ---------------------------------------------------------------- */
function hdAutoduckRun(st, p, sr, bpm, L, R, OL, OR, n, modern) {
  const step = bpm / (sr * 60);
  for (let i = 0; i < n; i++) {
    let target;
    if (modern) {
      const phase = hdFract(st.phase + 0.5 - p[4]);
      const attack = p[1] * 0.5 + 0.001;
      const time = Math.max(0.001, p[3]);
      const holdEnd = p[5] * time + attack;
      let value;
      if (phase < attack) value = phase / attack;
      else if (phase >= time) value = 0;
      else if (phase < holdEnd) value = 1;
      else value = 1 + (holdEnd - phase) / (time - holdEnd);
      value = hdClamp(value, 0, 1);
      let curveVal = 0;
      if (value !== 0) {
        const shape = p[6] | 0;
        const curve = p[2];
        if (phase < attack || shape === 0) curveVal = Math.pow(value, curve * 0.5 + 0.5);
        else if (shape === 1) curveVal = Math.pow(value, 0.1 + 0.9 * curve);
        else if (shape === 2) curveVal = Math.pow(value, 3 - 2 * curve);
        else if (shape === 3) curveVal = Math.pow(value, 6 - 5 * curve);
        else if (shape === 4 || shape === 5) {
          const strength = shape === 4 ? 2 : 5;
          const exponent = (1 - curve) * strength + 1;
          const distance = Math.min(value, 1 - value);
          const half = 0.5 * Math.pow(2, exponent) * Math.pow(distance, exponent);
          curveVal = value < 0.5 ? half : 1 - half;
        } else curveVal = value;
      }
      target = 1 - curveVal * Math.sqrt(p[0]);
    } else {
      const attack = p[1] * 0.5 + 0.001;
      const phase = st.phase;
      const value = phase < attack ? phase / attack : 1 + (attack - phase) / (1 - attack);
      target = 1 - Math.pow(hdClamp(value, 0, 1), p[2] * 0.5 + 0.5) * p[0] * p[0];
    }
    st.gain = st.gain >= 0 ? st.gain + (target - st.gain) * 0.01 : target;
    st.phase += step;
    if (st.phase >= 1) st.phase -= 1;
    OL[i] = L[i] * st.gain; OR[i] = R[i] * st.gain;
  }
}
function hdAutoduckMake() { return { phase: 0, gain: -1 }; }
HD_LIB.hdAutoduckLegacy = {
  make: hdAutoduckMake,
  run(st, p, sr, bpm, L, R, OL, OR, n) { hdAutoduckRun(st, p, sr, bpm, L, R, OL, OR, n, false); }
};
HD_LIB.hdAutoduck = {
  make: hdAutoduckMake,
  run(st, p, sr, bpm, L, R, OL, OR, n) { hdAutoduckRun(st, p, sr, bpm, L, R, OL, OR, n, true); }
};

/* ---------------------------------------------------------------- *
 * hdTremolo p = [max, min, phaseOffset, stereoOffset, synced,        *
 *   beatPeriodBeats, freeRateHz, shape(-1..1), smooth, skew, width]  *
 * ---------------------------------------------------------------- */
HD_LIB.hdTremolo = {
  make() {
    return { phase: [0, 0], osc: [0, 0], gain: [0, 0], freqTarget: -1, freqCurrent: 0 };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const max = p[0], min = p[1], phaseOffset = p[2], stereoOffset = p[3];
    const synced = p[4] > 0.5;
    const shape = p[7], smooth = p[8], skew = p[9], width = p[10];
    const freq = p[6];
    if (freq !== st.freqTarget) { st.freqTarget = freq; st.freqCurrent = freq; }
    const freqSmoothing = 1 - 44.1 / sr;
    const gainSmoothing = Math.exp(-2094.39508 / sr);
    const increment = synced ? bpm / (p[5] * 60 * sr) : st.freqCurrent / sr;
    const wave = (phase, offset) => {
      const ph = hdFract(phase + offset);
      const rising = ph / skew;
      const falling = (1 - ph) / (1 - skew);
      const triangle = Math.min(rising, falling);
      const unshaped = hdClamp((2 * triangle - 1 - width) / (1 - Math.abs(width)), -1, 1);
      const exponent = Math.pow(2, shape * 4);
      const angle = (unshaped < 0 ? -1 : (unshaped > 0 ? 1 : 0)) * HD_HALF_PI * Math.pow(Math.abs(unshaped), exponent);
      const linear = angle * 2 / Math.PI;
      return linear + (Math.sin(angle) - linear) * smooth;
    };
    const span = (max - min) * 0.495;
    for (let i = 0; i < n; i++) {
      const tl = hdClamp(min + span * (st.osc[0] + 1), min, max);
      const tr = hdClamp(min + span * (st.osc[1] + 1), min, max);
      st.gain[0] = hdFlush(tl + (st.gain[0] - tl) * gainSmoothing);
      st.gain[1] = hdFlush(tr + (st.gain[1] - tr) * gainSmoothing);
      OL[i] = L[i] * st.gain[0]; OR[i] = R[i] * st.gain[1];
      st.osc[0] = wave(st.phase[0], phaseOffset);
      st.osc[1] = wave(st.phase[1], phaseOffset + stereoOffset);
      st.phase[0] = hdFract(st.phase[0] + increment);
      st.phase[1] = hdFract(st.phase[1] + increment);
      st.freqCurrent = st.freqTarget + (st.freqCurrent - st.freqTarget) * freqSmoothing;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdChorus p = [rateV, depthV, stereoV, mixV]                         *
 * ---------------------------------------------------------------- */
HD_LIB.hdChorus = {
  make(p, sr) {
    const len = Math.max(1, Math.trunc(sr * 0.01));
    return { buffer: new Float32Array(len), wi: 0, phase: [0.62, 0.1] };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const buf = st.buffer;
    const len = buf.length;
    const rate = 0.2 + 4 * p[0] * p[0];
    const stepL = rate / sr, stepR = (rate + 0.1) / sr;
    const depth = 0.04 + 0.36 * p[1];
    const stereo = p[2];
    const mix = p[3] * p[3];
    const readForward = (offset) => {
      const off = offset - Math.trunc(offset);
      const whole = Math.trunc(offset);
      const first = ((st.wi + whole) % len + len) % len;
      const second = (first + 1) % len;
      return buf[first] + off * (buf[second] - buf[first]);
    };
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      buf[st.wi] = l + r;
      const motionL = Math.sin(st.phase[0] * HD_TAU) * depth + 0.5;
      const motionR = Math.sin(st.phase[1] * HD_TAU) * depth + 0.5;
      const firstOffset = motionL * motionL * depth * len;
      const tapL = readForward(firstOffset);
      const tapR = readForward(motionR);
      st.phase[0] = hdFract(st.phase[0] + stepL);
      st.phase[1] = hdFract(st.phase[1] + stepR);
      st.wi += 1; if (st.wi === len) st.wi = 0;
      const cross = 1 - stereo;
      OL[i] = l + (tapL + tapR * cross) * mix;
      OR[i] = r + (tapR + tapL * cross) * mix;
    }
  }
};
`;
