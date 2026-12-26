/**
 * Honeydew kernels, part 3: the three FDN reverbs and MultiFX.
 */
export const HD_KERNELS3_SRC = String.raw`
/* --- Reverb delay helpers (linear interpolated ring, matches reverbs.rs) --- */
function hdDNew(maxSeconds, sr) {
  return { samples: new Float32Array(Math.ceil(maxSeconds * sr) + 4), cursor: 0 };
}
function hdDRead(d, frames) {
  const s = d.samples, n = s.length;
  frames = hdClamp(frames, 1, n - 2);
  let back = d.cursor - frames;
  const position = back < 0 ? back + n : back;
  const whole = Math.trunc(position);
  let i = whole >= n ? whole - n : whole;
  if (i < 0) i += n;
  const next = i + 1 === n ? 0 : i + 1;
  return s[i] + (s[next] - s[i]) * (position - whole);
}
function hdDPush(d, sample) {
  d.samples[d.cursor] = hdFlush(sample);
  d.cursor = d.cursor + 1 === d.samples.length ? 0 : d.cursor + 1;
}
function hdDClear(d) { d.samples.fill(0); d.cursor = 0; }
function hdOnePoleCoef(freq, sr) {
  return freq <= 0 ? 0 : 1 - Math.exp(-HD_TAU * Math.min(freq, 0.45 * sr) / sr);
}

/* ---------------------------------------------------------------- *
 * Reverbs. mode 0 = Reverb Legacy, 1 = Reverb, 2 = Reverb 2.        *
 * Layouts:                                                          *
 *  legacy p = [decay, highDamp, mix, preDelay, roomSize, diffusion, *
 *              width, lowCut, highCut, inputLevel, early, dryLevel, *
 *              bassMult, modSpeed, modAmount]  (all 0..1)           *
 *  modern p = [decay, highDamp, mix, pan, early, preDelay, roomSize,*
 *              diffusion, width, lowCut, highCut, modSpeed,         *
 *              modAmount, wetLevel, dryLevel]  (all 0..1)           *
 *  rev2   p = [highCutN, lowCutN, size, decayN, diffusion, dampN,   *
 *              dryN, erN, wetN, sideInput, delaySec, tempoSync,     *
 *              mod, bassN, separation, speed, crossN, pan]          *
 * ---------------------------------------------------------------- */
const HD_REV_LATE = [0.0297, 0.0371, 0.0411, 0.0437];
const HD_REV_AP = [0.0047, 0.0079, 0.0059, 0.0113];
function hdReverbMake(p, sr) {
  const late = [];
  for (let i = 0; i < 4; i++) late.push(hdDNew(0.2, sr));
  return {
    predelay: [hdDNew(1.1, sr), hdDNew(1.1, sr)],
    diffuse: [hdDNew(0.02, sr), hdDNew(0.02, sr), hdDNew(0.02, sr), hdDNew(0.02, sr)],
    early: [hdDNew(0.1, sr), hdDNew(0.1, sr)],
    late,
    lowState: [0, 0], highState: [0, 0],
    damp: new Float32Array(4), bass: new Float32Array(4), phase: 0,
    gains: new Float32Array(4), bassGains: new Float32Array(4)
  };
}
function hdReverbRun(st, p, sr, bpm, L, R, OL, OR, n, mode) {
  let lowHz, highHz, dampHz, room, decaySec, diffusion, rate, depth, pan, crossoverHz;
  let bassMult, dryLevel, earlyLevel, wetLevel, width, inputGain, predelaySec;
  if (mode === 2) {
    lowHz = p[1] <= 0 ? 0 : 19 + 2981 * p[1];
    highHz = p[0] >= 1 ? 20000 : 510 + 21580 * p[0];
    dampHz = p[5] >= 1 ? 20000 : 510 + 21580 * p[5];
    room = p[2];
    decaySec = 0.1 + 19.9 * p[3];
    diffusion = p[4];
    rate = p[15];
    depth = p[12];
    pan = p[17];
    crossoverHz = 25 + 1975 * p[16];
    bassMult = 0.2 + 2.8 * p[13];
    dryLevel = 1.25 * p[6];
    earlyLevel = 1.25 * p[7];
    wetLevel = 1.25 * p[8];
    width = 1; inputGain = 1;
    if (p[11] > 0.5) predelaySec = p[10] * 60 / Math.max(bpm, 1);
    else predelaySec = p[10];
  } else if (mode === 0) {
    lowHz = p[7] * 3000;
    highHz = 500 + p[8] * 19500;
    dampHz = 500 + (1 - p[1]) * 19500;
    room = p[4];
    decaySec = 0.15 + 9.85 * p[0] * p[0];
    diffusion = p[5];
    rate = p[13];
    depth = p[14];
    pan = 0.5;
    crossoverHz = 25;
    bassMult = 1 + 2 * p[12];
    dryLevel = 1 - p[2] + p[11];
    earlyLevel = p[2] * p[10];
    wetLevel = p[2];
    width = p[6];
    inputGain = p[9];
    predelaySec = p[3] * 0.25;
  } else {
    lowHz = p[9] * 3000;
    highHz = 500 + p[10] * 19500;
    dampHz = 500 + (1 - p[1]) * 19500;
    room = p[6];
    decaySec = 0.15 + 9.85 * p[0] * p[0];
    diffusion = p[7];
    rate = p[11];
    depth = p[12];
    pan = p[3];
    crossoverHz = 500;
    bassMult = 1;
    dryLevel = (1 - p[2]) * p[14];
    earlyLevel = p[2] * p[4] * p[13];
    wetLevel = p[2] * p[13];
    width = p[8];
    inputGain = 1;
    predelaySec = p[5] * 0.25;
  }
  const lowCoef = hdOnePoleCoef(lowHz, sr);
  const highCoef = hdOnePoleCoef(highHz, sr);
  const dampCoef = hdOnePoleCoef(dampHz, sr);
  const crossCoef = hdOnePoleCoef(crossoverHz, sr);
  const roomScale = 0.4 + 1.4 * room;
  const diffGain = 0.15 + 0.55 * diffusion;
  const modRate = 0.05 + 2 * rate;
  const modDepth = 12 * depth;
  for (let k = 0; k < 4; k++) {
    const g = Math.pow(10, -3 * (HD_REV_LATE[k] * roomScale) / decaySec);
    st.gains[k] = g;
    st.bassGains[k] = Math.pow(g, 1 / bassMult);
  }
  const predelayFrames = Math.min(predelaySec * sr, st.predelay[0].samples.length - 2);
  const apFrames = [HD_REV_AP[0] * sr, HD_REV_AP[1] * sr, HD_REV_AP[2] * sr, HD_REV_AP[3] * sr];
  const earlyFrames = [0.0083 * sr, 0.0221 * sr, 0.0117 * sr, 0.0193 * sr];
  const lateFrames = [
    HD_REV_LATE[0] * roomScale * sr, HD_REV_LATE[1] * roomScale * sr,
    HD_REV_LATE[2] * roomScale * sr, HD_REV_LATE[3] * roomScale * sr
  ];
  const p0 = st.predelay[0], p1 = st.predelay[1];
  const e0 = st.early[0], e1 = st.early[1];
  const d0 = st.diffuse[0], d1 = st.diffuse[1], d2 = st.diffuse[2], d3 = st.diffuse[3];
  const l0 = st.late[0], l1 = st.late[1], l2 = st.late[2], l3 = st.late[3];
  const feedback = [0, 0, 0, 0];
  const tail = [0, 0, 0, 0];
  const leftWeight = Math.min(2 - 2 * pan, 1);
  const rightWeight = Math.min(2 * pan, 1);
  const sep = mode === 2 ? p[14] : 0;
  for (let i = 0; i < n; i++) {
    const inL = L[i], inR = R[i];
    let xL = inL, xR = (mode === 2 && p[9] > 0.5) ? -inR : inR;
    let dL, dR;
    if (predelayFrames < 1) { dL = xL; dR = xR; }
    else { dL = hdDRead(p0, predelayFrames); dR = hdDRead(p1, predelayFrames); }
    hdDPush(p0, xL); hdDPush(p1, xR);
    st.lowState[0] = hdFlush(st.lowState[0] + lowCoef * (dL - st.lowState[0]));
    let hL = dL - st.lowState[0];
    st.highState[0] = hdFlush(st.highState[0] + highCoef * (hL - st.highState[0]));
    st.lowState[1] = hdFlush(st.lowState[1] + lowCoef * (dR - st.lowState[1]));
    let hR = dR - st.lowState[1];
    st.highState[1] = hdFlush(st.highState[1] + highCoef * (hR - st.highState[1]));
    let feedL = st.highState[0], feedR = st.highState[1];
    if (mode === 0) { feedL *= inputGain; feedR *= inputGain; }
    // diffuse: two all-passes per channel
    let dal = hdDRead(d0, apFrames[0]);
    let aout = dal - diffGain * feedL;
    hdDPush(d0, feedL + diffGain * aout);
    feedL = aout;
    dal = hdDRead(d1, apFrames[1]);
    aout = dal - diffGain * feedL;
    hdDPush(d1, feedL + diffGain * aout);
    feedL = aout;
    dal = hdDRead(d2, apFrames[2]);
    aout = dal - diffGain * feedR;
    hdDPush(d2, feedR + diffGain * aout);
    feedR = aout;
    dal = hdDRead(d3, apFrames[3]);
    aout = dal - diffGain * feedR;
    hdDPush(d3, feedR + diffGain * aout);
    feedR = aout;
    const earlyL = 0.7 * hdDRead(e0, earlyFrames[0]) + 0.3 * hdDRead(e1, earlyFrames[1]);
    const earlyR = 0.7 * hdDRead(e1, earlyFrames[2]) + 0.3 * hdDRead(e0, earlyFrames[3]);
    hdDPush(e0, feedL); hdDPush(e1, feedR);
    const ph = st.phase;
    const lnArr = [l0, l1, l2, l3];
    for (let k = 0; k < 4; k++) {
      const movement = modDepth * Math.sin(HD_TAU * (ph + k * 0.25));
      const tk = hdDRead(lnArr[k], lateFrames[k] + movement);
      tail[k] = tk;
      st.damp[k] = hdFlush(st.damp[k] + dampCoef * (tk - st.damp[k]));
      st.bass[k] = hdFlush(st.bass[k] + crossCoef * (st.damp[k] - st.bass[k]));
      feedback[k] = st.gains[k] * (st.damp[k] - st.bass[k]) + st.bassGains[k] * st.bass[k];
    }
    const sum = (feedback[0] + feedback[1] + feedback[2] + feedback[3]) * 0.5;
    for (let k = 0; k < 4; k++) {
      const injection = (k & 1) === 0 ? feedL : feedR;
      hdDPush(lnArr[k], 0.25 * injection + feedback[k] - sum);
    }
    st.phase = hdFract(ph + modRate / sr);
    let wetL = earlyLevel * earlyL + wetLevel * (tail[0] - tail[1] + tail[2] - tail[3]);
    let wetR = earlyLevel * earlyR + wetLevel * (tail[0] + tail[1] - tail[2] - tail[3]);
    if (mode === 2) {
      if (sep <= 0.5) {
        const mid = 0.5 * (wetL + wetR);
        const side = (1 - sep) * (wetL - wetR);
        wetL = mid + side; wetR = mid - side;
      } else {
        const side = 0.5 - sep;
        wetL -= side * wetR;
        wetR = wetL * side - wetR;
      }
    } else {
      const mid = 0.5 * (wetL + wetR);
      const side = width * 0.5 * (wetL - wetR);
      wetL = mid + side; wetR = mid - side;
    }
    OL[i] = dryLevel * inL + wetL * leftWeight;
    OR[i] = dryLevel * inR + wetR * rightWeight;
  }
}
HD_LIB.hdReverbLegacy = {
  make: hdReverbMake,
  run(st, p, sr, bpm, L, R, OL, OR, n) { hdReverbRun(st, p, sr, bpm, L, R, OL, OR, n, 0); }
};
HD_LIB.hdReverb = {
  make: hdReverbMake,
  run(st, p, sr, bpm, L, R, OL, OR, n) { hdReverbRun(st, p, sr, bpm, L, R, OL, OR, n, 1); }
};
HD_LIB.hdReverb2 = {
  make: hdReverbMake,
  run(st, p, sr, bpm, L, R, OL, OR, n) { hdReverbRun(st, p, sr, bpm, L, R, OL, OR, n, 2); }
};

/* ---------------------------------------------------------------- *
 * hdMultiFx  p = [kind(0..7), x, y, rateBeats, lfoAmount, lfoShape]  *
 * Kinds: 0 Delay, 1 Reverb, 2 LP Filter, 3 HP Filter, 4 Flanger,     *
 *        5 Phaser, 6 Panner, 7 Vox.                                  *
 * ---------------------------------------------------------------- */
const HD_MFX_RATES = [0.125, 0.25, 0.375, 0.5, 0.75, 1, 2, 4, 8, 16];
const HD_MFX_VA = [250, 700, 2500, 3500, 4200, 8500, 10000, 12000];
const HD_MFX_VB = [700, 1250, 2500, 3500, 4200, 8500, 10000, 12000];
const HD_MFX_VC = [250, 2500, 2700, 3500, 4200, 8500, 10000, 12000];
function hdMfxLfoWave(shape, phase, increment) {
  if (shape === 1) return 1 - 2 * hdFract(phase + increment);
  if (shape === 2) return phase <= 0.5 ? 1 : -1;
  return Math.sin(HD_TAU * phase);
}
function hdRingNew(maxFrames) {
  return { samples: new Float32Array(Math.max(4, maxFrames) + 4), cursor: 0 };
}
function hdRingRead(ring, frames) {
  const s = ring.samples, n = s.length;
  frames = hdClamp(frames, 1, n - 2);
  let pos = (ring.cursor - frames) % n;
  if (pos < 0) pos += n;
  const whole = Math.trunc(pos);
  let i = whole % n; if (i < 0) i += n;
  const next = i + 1 === n ? 0 : i + 1;
  return s[i] + (s[next] - s[i]) * (pos - whole);
}
function hdRingPush(ring, sample) {
  ring.samples[ring.cursor] = hdFlush(sample);
  ring.cursor = (ring.cursor + 1) % ring.samples.length;
}
function hdRingClear(ring) { ring.samples.fill(0); ring.cursor = 0; }

function hdMfxDelayNew(sr) {
  const capacity = Math.max(4, Math.trunc(sr * 1.5));
  return {
    ringL: new Float32Array(capacity), ringR: new Float32Array(capacity),
    cursor: 0, delaySamples: 1, x: 0.5, y: 0.5, wet: 0,
    firstL: 0, firstR: 0, secondL: 0, secondR: 0,
    lfoAmount: 0, lfoShape: 0, lfoPhase: 0, lfoIncrement: 0
  };
}
function hdMfxDelayResetAudio(d) {
  d.ringL.fill(0); d.ringR.fill(0);
  d.cursor = 0; d.firstL = 0; d.firstR = 0; d.secondL = 0; d.secondR = 0;
}
function hdMfxDelayReset(d) { hdMfxDelayResetAudio(d); d.wet = 0; }
function hdMfxDelayConfigure(d, x, y, rateBeats, lfoAmount, lfoShape, bpm, sr) {
  d.x = hdClamp(x, 0, 1); d.y = hdClamp(y, 0, 1);
  d.lfoAmount = hdClamp(lfoAmount, -1, 1);
  d.lfoShape = Math.min(lfoShape, 2);
  if (rateBeats > 0 && bpm > 0) {
    const rate = 2 * rateBeats;
    let normalized = rate * 60 / bpm / 3;
    while (normalized > 1) normalized *= 0.5;
    const cap = d.ringL.length;
    let ds = Math.trunc((cap - 1) * normalized);
    ds = hdClamp(ds, 1, cap - 1);
    if (ds !== d.delaySamples) { d.delaySamples = ds; hdMfxDelayResetAudio(d); }
    d.lfoIncrement = bpm / (60 * sr * rate);
  }
}
function hdMfxDelayRun(d, l, r, target, out) {
  d.wet = hdFlush(d.wet + 0.005 * (hdClamp(target, 0, 1) - d.wet));
  const lfo = d.lfoAmount * hdMfxLfoWave(d.lfoShape, d.lfoPhase, d.lfoIncrement);
  d.lfoPhase = hdFract(d.lfoPhase + d.lfoIncrement);
  const cap = d.ringL.length;
  const readIndex = (d.cursor + cap - d.delaySamples) % cap;
  const dL = d.ringL[readIndex], dR = d.ringR[readIndex];
  const gain = d.x * d.x;
  let c1, c2;
  if (d.y <= 0.5) { c1 = 0.01 + 1.98 * d.y; c2 = 0; }
  else { c1 = 1; c2 = 0.9 * d.y - 0.45; }
  let prev = d.firstL;
  d.firstL = hdFlush(prev + c1 * (gain * dL - prev));
  let sec = hdFlush(d.secondL + c2 * (prev - d.secondL));
  d.secondL = sec;
  const wetL = prev - sec;
  d.ringL[d.cursor] = hdFlush(l * d.wet + wetL);
  prev = d.firstR;
  d.firstR = hdFlush(prev + c1 * (gain * dR - prev));
  sec = hdFlush(d.secondR + c2 * (prev - d.secondR));
  d.secondR = sec;
  const wetR = prev - sec;
  d.ringR[d.cursor] = hdFlush(r * d.wet + wetR);
  d.cursor = (d.cursor + 1) % cap;
  out[0] = l + (1 + lfo) * wetL;
  out[1] = r + (1 - lfo) * wetR;
}

function hdMfxReverbNew(sr) {
  const diffuse = [];
  for (let i = 0; i < 4; i++) {
    const frames = Math.max(1, Math.round([0.0131, 0.0173, 0.0197, 0.0251][i] * sr));
    const ring = hdRingNew(frames + 2);
    diffuse.push({ ring, frames, gain: i % 2 === 0 ? 0.7 : -0.7 });
  }
  const buildLate = (arr) => arr.map((sec) => {
    const frames = Math.max(1, Math.round(sec * sr));
    return { ring: hdRingNew(frames + 4), frames, damping: 0 };
  });
  const rv = {
    sr, wet: 0, decaySeconds: 1, lateLevel: 0, lateTarget: 0, dampingAlpha: 1,
    hpState: 0, hpPrev: 0, hpDecay: Math.exp(-HD_TAU * 317 / sr),
    diffuse,
    left: buildLate([0.0441, 0.0633, 0.0781, 0.1039]),
    right: buildLate([0.0473, 0.0659, 0.0829, 0.1091])
  };
  hdMfxReverbRefresh(rv, 0.5, 0.5);
  rv.lateLevel = rv.lateTarget;
  return rv;
}
function hdMfxReverbRefresh(rv, x, y) {
  x = hdClamp(x, 0, 1); y = hdClamp(y, 0, 1);
  const decayControl = Math.floor(1 + 199 * (0.75 * x * x * x) + 0.5);
  rv.decaySeconds = 0.1 * decayControl;
  const lateDb = Math.floor(-361 + 421 * (0.5 + 0.15 * x * x * x) + 0.5);
  rv.lateTarget = 0.3 * Math.pow(10, lateDb * 0.005);
  const filterControl = Math.floor(5 + 216 * y * y + 0.5);
  rv.dampingAlpha = filterControl >= 221 ? 1 : 1 - Math.exp(-HD_TAU * 100 * filterControl / rv.sr);
}
function hdMfxReverbReset(rv) {
  rv.wet = 0; rv.hpState = 0; rv.hpPrev = 0;
  for (let i = 0; i < 4; i++) {
    hdRingClear(rv.diffuse[i].ring);
    hdRingClear(rv.left[i].ring); rv.left[i].damping = 0;
    hdRingClear(rv.right[i].ring); rv.right[i].damping = 0;
  }
}
function hdMfxAdvanceBranch(lines, taps, opposite, input, alpha, sr, decaySeconds) {
  const t0 = taps[0], t1 = taps[1], t2 = taps[2], t3 = taps[3];
  const transformed = [
    (t0 + t1 + t2 + t3) * 0.5,
    (t0 - t1 + t2 - t3) * 0.5,
    (t0 + t1 - t2 - t3) * 0.5,
    (t0 - t1 - t2 + t3) * 0.5
  ];
  for (let k = 0; k < 4; k++) {
    const line = lines[k];
    const seconds = line.frames / sr;
    const feedback = Math.pow(10, -3 * seconds / decaySeconds);
    line.damping = hdFlush(line.damping + alpha * (transformed[k] + 0.08 * opposite[k] - line.damping));
    hdRingPush(line.ring, input * 0.25 + feedback * line.damping);
  }
  return (t0 + t1 - t2 + t3) * 0.5;
}
function hdMfxReverbRun(rv, l, r, target, out) {
  rv.wet = hdFlush(rv.wet + ((target > 0.5 ? 1 : 0) - rv.wet) * 0.005);
  rv.lateLevel += 0.001 * (rv.lateTarget - rv.lateLevel);
  const input = 0.5 * (l + r) * rv.wet;
  rv.hpState = hdFlush(rv.hpDecay * (rv.hpState + input - rv.hpPrev));
  rv.hpPrev = input;
  let diffused = rv.hpState;
  for (let k = 0; k < 4; k++) {
    const stage = rv.diffuse[k];
    const delayed = hdRingRead(stage.ring, stage.frames);
    const o = delayed - stage.gain * diffused;
    hdRingPush(stage.ring, diffused + stage.gain * o);
    diffused = o;
  }
  const lt = [0, 0, 0, 0], rt = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    lt[k] = hdRingRead(rv.left[k].ring, rv.left[k].frames);
    rt[k] = hdRingRead(rv.right[k].ring, rv.right[k].frames);
  }
  const lateLeft = hdMfxAdvanceBranch(rv.left, lt, rt, diffused, rv.dampingAlpha, rv.sr, rv.decaySeconds);
  const lateRight = hdMfxAdvanceBranch(rv.right, rt, lt, diffused, rv.dampingAlpha, rv.sr, rv.decaySeconds);
  out[0] = l + rv.lateLevel * lateLeft;
  out[1] = r + rv.lateLevel * lateRight;
}

function hdMfxFilterNew() {
  return {
    stages: new Float32Array(32), // 2 channels * 4 stages: [x1,x2,y1,y2] packed per stage
    prec: new Float32Array(6),    // per channel: 3 previous outputs
    b0: 0, b1: 0, a1: 0, a2: 0, wet: 0
  };
}
function hdMfxFilterSet(f, frequency, resonance, sr, highPass) {
  const angle = Math.min(HD_TAU * frequency / sr, 3);
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  const b0 = (1 + (highPass ? cosine : -cosine)) / (2 + sine / resonance);
  f.b0 = b0; f.b1 = highPass ? -2 * b0 : 2 * b0;
  f.a1 = -2 * resonance * cosine / (sine + resonance);
  f.a2 = (resonance - sine) / (sine + resonance);
}
function hdMfxFilterStage(f, idx, input) {
  const base = idx * 4;
  const output = hdFlush(
    f.b0 * input + f.b1 * f.stages[base] + f.b0 * f.stages[base + 1] -
    f.a1 * f.stages[base + 2] - f.a2 * f.stages[base + 3]
  );
  f.stages[base + 1] = f.stages[base]; f.stages[base] = input;
  f.stages[base + 3] = f.stages[base + 2]; f.stages[base + 2] = output;
  return output;
}
function hdMfxFilterRun(f, l, r, target, out) {
  f.wet += (target - f.wet) * 0.005;
  const p0 = f.prec[0], p1 = f.prec[1], p2 = f.prec[2];
  const s0 = hdMfxFilterStage(f, 0, l);
  const s1 = hdMfxFilterStage(f, 1, p0);
  const s2 = hdMfxFilterStage(f, 2, p1);
  const s3 = hdMfxFilterStage(f, 3, p2);
  f.prec[0] = s0; f.prec[1] = s1; f.prec[2] = s2;
  out[0] = l + f.wet * (s3 - l);
  const q0 = f.prec[3], q1 = f.prec[4], q2 = f.prec[5];
  const t0 = hdMfxFilterStage(f, 4, r);
  const t1 = hdMfxFilterStage(f, 5, q0);
  const t2 = hdMfxFilterStage(f, 6, q1);
  const t3 = hdMfxFilterStage(f, 7, q2);
  f.prec[3] = t0; f.prec[4] = t1; f.prec[5] = t2;
  out[1] = r + f.wet * (t3 - r);
}

function hdMfxFlangerNew(sr) {
  const span = Math.max(4, Math.trunc(sr * 0.005));
  return { samples: new Float32Array(span + 3), cursor: 0, span, speed: 0, targetSpeed: 0, feedback: 0, wet: 0 };
}
function hdMfxFlangerReset(fl) {
  fl.samples.fill(0); fl.cursor = 0; fl.speed = 0; fl.wet = 0;
}
function hdMfxFlangerRun(fl, l, r, target, out) {
  fl.wet += (target - fl.wet) * 0.005;
  fl.speed = hdClamp(fl.speed + 0.001 * (fl.targetSpeed - fl.speed), 1 / fl.span, 0.9);
  const len = fl.samples.length;
  let pos = (fl.cursor - 1 / fl.speed) % len; if (pos < 0) pos += len;
  const whole = Math.trunc(pos);
  const i = whole % len;
  const next = (i + 1) % len;
  const y = fl.samples[i] + (fl.samples[next] - fl.samples[i]) * (pos - whole);
  fl.samples[fl.cursor] = hdFlush(-0.5 * fl.wet * (l + r) + fl.feedback * y);
  fl.cursor = (fl.cursor + 1) % len;
  out[0] = l + y; out[1] = r + y;
}

function hdMfxPannerNew(sr) {
  const cap = Math.max(4, Math.trunc(sr * 0.002));
  return {
    ringL: new Float32Array(cap), ringR: new Float32Array(cap), cursor: 0, wet: 0,
    pan: -1, distance: -1, targetPan: 0.5, targetDistance: 0
  };
}
function hdMfxPannerReset(p) {
  p.ringL.fill(0); p.ringR.fill(0);
  p.cursor = 0; p.wet = 0; p.pan = -1; p.distance = -1; p.targetPan = 0.5; p.targetDistance = 0;
}
function hdMfxPannerRun(p, l, r, target, out) {
  p.wet += (target - p.wet) * 0.005;
  p.pan += (p.targetPan - p.pan) * 0.005;
  p.distance += (p.targetDistance - p.distance) * 0.005;
  const farL = Math.max(2 * p.pan - 1, 0);
  const farR = Math.max(1 - 2 * p.pan, 0);
  const len = p.ringL.length;
  p.ringL[p.cursor] = l; p.ringR[p.cursor] = r;
  let pos = (p.cursor - (1 + farL * (len - 4))) % len; if (pos < 0) pos += len;
  let whole = Math.trunc(pos), i = whole % len, next = (i + 1) % len;
  const dl = p.ringL[i] + (p.ringL[next] - p.ringL[i]) * (pos - whole);
  const gainL = 1 - p.distance * farL;
  out[0] = l * (1 - p.wet) + dl * gainL * p.wet;
  pos = (p.cursor - (1 + farR * (len - 4))) % len; if (pos < 0) pos += len;
  whole = Math.trunc(pos); i = whole % len; next = (i + 1) % len;
  const dr = p.ringR[i] + (p.ringR[next] - p.ringR[i]) * (pos - whole);
  const gainR = 1 - p.distance * farR;
  out[1] = r * (1 - p.wet) + dr * gainR * p.wet;
  p.cursor = (p.cursor + 1) % len;
}

function hdMfxPhaserNew() {
  return {
    stagesL: new Float32Array(6), stagesR: new Float32Array(6),
    feedbackL: 0, feedbackR: 0, wet: 0, outputGain: 0, coefficient: 0, feedbackGain: 0
  };
}
function hdMfxPhaserReset(p) {
  p.stagesL.fill(0); p.stagesR.fill(0);
  p.feedbackL = 0; p.feedbackR = 0; p.wet = 0; p.outputGain = 0; p.coefficient = 0; p.feedbackGain = 0;
}
function hdMfxPhaserRun(p, l, r, target, out) {
  p.wet += (target - p.wet) * 0.005;
  p.outputGain += (1 - p.outputGain) * 0.005;
  let sample = l * p.wet + p.feedbackL * p.feedbackGain;
  for (let k = 0; k < 6; k++) {
    const nx = p.stagesL[k] - p.coefficient * sample;
    p.stagesL[k] = hdFlush(sample + p.coefficient * nx);
    sample = nx;
  }
  p.feedbackL = hdFlush(sample);
  out[0] = l + sample * p.outputGain;
  sample = r * p.wet + p.feedbackR * p.feedbackGain;
  for (let k = 0; k < 6; k++) {
    const nx = p.stagesR[k] - p.coefficient * sample;
    p.stagesR[k] = hdFlush(sample + p.coefficient * nx);
    sample = nx;
  }
  p.feedbackR = hdFlush(sample);
  out[1] = r + sample * p.outputGain;
}

function hdMfxVowelNew() {
  const formants = [];
  for (let i = 0; i < 16; i++) formants.push({ in1: 0, in2: 0, out1: 0, out2: 0, b0: 0, a1: 0, a2: 0 });
  return { formants, wet: 0, outputGain: 0, segmentGain: 1 };
}
function hdMfxVowelReset(v) {
  for (let i = 0; i < 16; i++) {
    const bp = v.formants[i];
    bp.in1 = 0; bp.in2 = 0; bp.out1 = 0; bp.out2 = 0; bp.b0 = 0; bp.a1 = 0; bp.a2 = 0;
  }
  v.wet = 0; v.outputGain = 0; v.segmentGain = 1;
}
function hdMfxVowelSet(v, x, y, lfo, sr) {
  const position = hdClamp(x + lfo, 0, 1) * 3;
  const segment = position >= 3 ? 0 : Math.trunc(position);
  const fraction = position - Math.trunc(position);
  const scale = Math.pow(2, 1.7 * y - 0.85);
  v.segmentGain = 1 - segment * 0.125;
  for (let band = 0; band < 8; band++) {
    let freq;
    if (segment === 0) freq = HD_MFX_VA[band] * (1 - fraction) + HD_MFX_VB[band] * fraction;
    else if (segment === 1) freq = HD_MFX_VB[band] * (1 - fraction) + HD_MFX_VC[band] * fraction;
    else freq = HD_MFX_VC[band] * (1 - fraction) + HD_MFX_VA[band] * fraction;
    freq *= scale;
    const angle = Math.min(HD_TAU * freq / sr, 3.1);
    const sine = Math.sin(angle), cosine = Math.cos(angle);
    const alpha = sine / 24;
    const den = 1 + alpha;
    const b0 = 0.5 * sine / den;
    const a1 = 2 * cosine / den;
    const a2 = (1 - alpha) / den;
    for (let ch = 0; ch < 2; ch++) {
      const bp = v.formants[ch * 8 + band];
      bp.b0 = b0; bp.a1 = a1; bp.a2 = a2;
    }
  }
}
function hdMfxVowelRun(v, l, r, target, out) {
  v.wet += (target - v.wet) * 0.005;
  v.outputGain += (1 - v.outputGain) * 0.005;
  const mix = v.wet * v.outputGain;
  for (let ch = 0; ch < 2; ch++) {
    const x = ch === 0 ? l : r;
    let sum = 0;
    for (let band = 0; band < 8; band++) {
      const bp = v.formants[ch * 8 + band];
      const o = hdFlush(bp.b0 * (x - bp.in2) + bp.a1 * bp.out1 - bp.a2 * bp.out2);
      bp.in2 = bp.in1; bp.in1 = x;
      bp.out2 = bp.out1; bp.out1 = o;
      sum += o;
    }
    out[ch] = x * (1 - mix) + sum * v.segmentGain * mix;
  }
}

function hdMfxSlotNew() { return { running: false, idle: 0, quiet: 0 }; }
function hdMfxResetAll(st) {
  hdMfxDelayReset(st.delay);
  hdMfxReverbReset(st.reverb);
  hdMfxFlangerReset(st.flanger);
  hdMfxPhaserReset(st.phaser);
  hdMfxVowelReset(st.vowel);
  hdMfxPannerReset(st.panner);
  st.lowPass = hdMfxFilterNew();
  st.highPass = hdMfxFilterNew();
  for (let k = 0; k < 8; k++) st.slots[k] = hdMfxSlotNew();
}
function hdMfxVisit(st, kindIdx, selected, l, r, skip, tail, out) {
  const slot = st.slots[kindIdx];
  let proc;
  if (kindIdx === 0) proc = st.delay;
  else if (kindIdx === 1) proc = st.reverb;
  else if (kindIdx === 2) proc = st.lowPass;
  else if (kindIdx === 3) proc = st.highPass;
  else if (kindIdx === 4) proc = st.flanger;
  else if (kindIdx === 5) proc = st.phaser;
  else if (kindIdx === 6) proc = st.panner;
  else proc = st.vowel;
  if (!selected && !slot.running) { out[0] = l; out[1] = r; return; }
  slot.running = true;
  const target = selected ? 1 : 0;
  const active = Math.abs(l) > 1e-4 || Math.abs(r) > 1e-4;
  slot.idle = active ? 0 : slot.idle + 1;
  if (slot.idle > skip) {
    proc.wet = target;
    out[0] = l; out[1] = r;
  } else {
    if (kindIdx === 0) hdMfxDelayRun(proc, l, r, target, out);
    else if (kindIdx === 1) hdMfxReverbRun(proc, l, r, target, out);
    else if (kindIdx === 2 || kindIdx === 3) hdMfxFilterRun(proc, l, r, target, out);
    else if (kindIdx === 4) hdMfxFlangerRun(proc, l, r, target, out);
    else if (kindIdx === 5) hdMfxPhaserRun(proc, l, r, target, out);
    else if (kindIdx === 6) hdMfxPannerRun(proc, l, r, target, out);
    else hdMfxVowelRun(proc, l, r, target, out);
  }
  const loud = Math.abs(out[0] - l) > 1e-4 || Math.abs(out[1] - r) > 1e-4;
  slot.quiet = loud ? 0 : slot.quiet + 1;
  if (!selected && proc.wet < 1e-4 && slot.quiet >= tail) {
    if (kindIdx === 0) hdMfxDelayReset(proc);
    else if (kindIdx === 1) hdMfxReverbReset(proc);
    else if (kindIdx === 2 || kindIdx === 3) {
      // Filter reset: zero stages/prec/wet; coefficients are set again every block.
      proc.stages.fill(0); proc.prec.fill(0); proc.wet = 0;
    } else if (kindIdx === 4) hdMfxFlangerReset(proc);
    else if (kindIdx === 5) hdMfxPhaserReset(proc);
    else if (kindIdx === 6) hdMfxPannerReset(proc);
    else hdMfxVowelReset(proc);
    st.slots[kindIdx] = hdMfxSlotNew();
  }
}
HD_LIB.hdMultiFx = {
  make(p, sr) {
    const st = {
      lfoPhase: 0, mfxOut: new Float32Array(2),
      delay: hdMfxDelayNew(sr), reverb: hdMfxReverbNew(sr),
      flanger: hdMfxFlangerNew(sr), phaser: hdMfxPhaserNew(),
      lowPass: hdMfxFilterNew(), highPass: hdMfxFilterNew(),
      panner: hdMfxPannerNew(sr), vowel: hdMfxVowelNew(),
      slots: []
    };
    for (let k = 0; k < 8; k++) st.slots.push(hdMfxSlotNew());
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (bpm < 1) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    const selected = hdClamp(p[0] | 0, 0, 7);
    const xRaw = hdClamp(p[1], 0, 1), y = hdClamp(p[2], 0, 1);
    const rateBeats = HD_MFX_RATES[hdClamp(p[3] | 0, 0, 9)];
    const rawAmount = hdClamp(p[4], -1, 1);
    const amount = rawAmount * Math.abs(rawAmount);
    const shape = hdClamp(p[5] | 0, 0, 2);
    const phase = st.lfoPhase;
    const step = bpm >= 1 ? n * bpm / (sr * 60 * rateBeats) : 0;
    st.lfoPhase = hdFract(phase + step);
    const lfo = amount * hdMfxLfoWave(shape, phase, step);
    const x = hdClamp(xRaw + lfo, 0, 1);
    hdMfxDelayConfigure(st.delay, xRaw, y, rateBeats, amount, shape, bpm, sr);
    hdMfxReverbRefresh(st.reverb, xRaw, y);
    const resonance = 1 + 2 * y * y;
    hdMfxFilterSet(st.lowPass, Math.pow(2, 6 + 8.28 * x), resonance, sr, false);
    hdMfxFilterSet(st.highPass, Math.pow(2, 5 + 7.424 * x), resonance, sr, true);
    const fl = st.flanger;
    const d = Math.min(1, Math.pow((1 - x) - 0.5 * lfo, 4));
    fl.targetSpeed = 1 / (2 + (fl.span - 2) * d);
    fl.feedback = -0.96 * y;
    if (fl.speed === 0) fl.speed = fl.targetSpeed;
    const ph = st.phaser;
    const normalized = hdClamp(((x * x + x * x * lfo) * 19950 + 50) / sr, 0.001, 0.499);
    ph.coefficient = (1 - normalized) / (1 + normalized);
    ph.feedbackGain = 0.98 * Math.cbrt(0.6 * y);
    const pn = st.panner;
    pn.targetPan = hdClamp(x + lfo, 0, 1);
    pn.targetDistance = Math.sqrt(y);
    if (pn.pan < 0) pn.pan = pn.targetPan;
    if (pn.distance < 0) pn.distance = pn.targetDistance;
    hdMfxVowelSet(st.vowel, x, y, lfo, sr);
    const quarter = Math.trunc(0.25 * sr), second = Math.trunc(sr);
    const order = [4, 5, 2, 3, 0, 1, 6, 7];
    const skips = [quarter, quarter, second, second, 1e15, 1e15, second, quarter];
    const tails = [0, 0, 0, 0, Math.trunc(1.5 * sr), quarter, 0, 0];
    const tmp = st.mfxOut;
    for (let i = 0; i < n; i++) {
      let l = L[i], r = R[i];
      for (let k = 0; k < 8; k++) {
        const kind = order[k];
        hdMfxVisit(st, kind, kind === selected, l, r, skips[k], tails[k], tmp);
        l = tmp[0]; r = tmp[1];
      }
      OL[i] = l; OR[i] = r;
    }
  }
};
`;
