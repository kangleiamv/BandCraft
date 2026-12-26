/**
 * Honeydew kernels, part 5: De-esser, Denoise, Dynamic EQ, Half Time, Modulator.
 * All kernels follow the Honeydew reference math, adapted to the AudioWorklet
 * block interface (run(st, p, sr, bpm, L, R, OL, OR, n)).
 */
export const HD_KERNELS5_SRC = String.raw`
/* ---------------------------------------------------------------- *
 * hdDeEsser                                                         *
 * p[6] = [enable, freqV, threshV, rangeV, modeV, listenV]           *
 * freq = 2000 * 6^freqV, thr = -60 + 60*threshV, range = 24*rangeV  *
 * ---------------------------------------------------------------- */
HD_LIB.hdDeEsser = {
  make(p, sr) {
    return {
      split: hdMbSplitNew(), splitFreq: -1,
      threshold: 0, range: 0, wide: false, listen: false,
      attack: Math.exp(-1000 / (0.5 * sr)), release: Math.exp(-1000 / (60 * sr)),
      envelope: 0, reduction: 0, sr: sr, out: [0, 0, 0, 0]
    };
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    if (sr !== st.sr) {
      st.sr = sr;
      st.attack = Math.exp(-1000 / (0.5 * sr));
      st.release = Math.exp(-1000 / (60 * sr));
      st.splitFreq = -1;
    }
    const frequency = 2000 * Math.pow(6, p[1]);
    if (frequency !== st.splitFreq) {
      st.splitFreq = frequency;
      hdMbSplitCoefs(st.split, frequency, sr);
    }
    st.threshold = 60 * p[2] - 60;
    st.range = 24 * p[3];
    st.wide = p[4] >= 0.5;
    st.listen = p[5] >= 0.5;
    const out = st.out, split = st.split;
    let envelope = st.envelope, reduction = 0;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      hdMbSplitProcess(split, l, r, out);
      const lowL = out[0], lowR = out[1], highL = out[2], highR = out[3];
      const level = Math.max(Math.abs(highL), Math.abs(highR));
      const coef = level > envelope ? st.attack : st.release;
      envelope = hdFlush(level + coef * (envelope - level));
      const over = 20 * Math.log10(Math.max(envelope, 1e-6)) - st.threshold;
      reduction = hdClamp(over, 0, st.range);
      if (st.listen) {
        OL[i] = highL; OR[i] = highR;
      } else {
        const g = Math.pow(10, -reduction / 20);
        if (st.wide) { OL[i] = g * l; OR[i] = g * r; }
        else { OL[i] = lowL + g * highL; OR[i] = lowR + g * highR; }
      }
    }
    st.envelope = envelope; st.reduction = reduction;
  }
};

/* ---------------------------------------------------------------- *
 * hdDenoise                                                         *
 * p[4] = [enable, reductionV, sensitivityV, learn]                  *
 * STFT 1024 / hop 256, periodic Hann, shared complex FFT (L=re,     *
 * R=im), Martin minimum statistics, Ephraim-Malah decision-directed *
 * gain, learnable noise profile.                                    *
 * ---------------------------------------------------------------- */
const HD_DN_FRAME = 1024;
const HD_DN_HOP = 256;
const HD_DN_BINS = 513;
const HD_DN_WINDOWS = 8;
const HD_DN_SMOOTH = 0.85;
const HD_DN_BIAS = 2.8;
const HD_DN_DD = 0.98;

function hdDnFft(re, im) {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while ((j & bit) !== 0) { j ^= bit; bit >>= 1; }
    j |= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = -HD_TAU / len;
    const wCos = Math.cos(angle), wSin = Math.sin(angle);
    const half = len >> 1;
    for (let start = 0; start < n; start += len) {
      let wr = 1, wi = 0;
      for (let k = 0; k < half; k++) {
        const m = start + k + half;
        const ar = re[start + k], ai = im[start + k];
        const br = re[m], bi = im[m];
        const tr = br * wr - bi * wi;
        const ti = br * wi + bi * wr;
        re[m] = ar - tr; im[m] = ai - ti;
        re[start + k] = ar + tr; im[start + k] = ai + ti;
        const nwr = wr * wCos - wi * wSin;
        wi = wr * wSin + wi * wCos;
        wr = nwr;
      }
    }
  }
}
HD_LIB.hdDenoise = {
  make(p, sr) {
    const window = new Float64Array(HD_DN_FRAME);
    for (let i = 0; i < HD_DN_FRAME; i++) window[i] = 0.5 - 0.5 * Math.cos(HD_TAU * i / HD_DN_FRAME);
    const minima = [];
    for (let w = 0; w < HD_DN_WINDOWS; w++) {
      const m = new Float64Array(HD_DN_BINS);
      m.fill(Infinity);
      minima.push(m);
    }
    const current = new Float64Array(HD_DN_BINS);
    current.fill(Infinity);
    const st = {
      inL: new Float32Array(HD_DN_FRAME), inR: new Float32Array(HD_DN_FRAME), at: 0,
      outL: new Float32Array(HD_DN_FRAME), outR: new Float32Array(HD_DN_FRAME), played: 0,
      window, re: new Float64Array(HD_DN_FRAME), im: new Float64Array(HD_DN_FRAME),
      smooth: new Float64Array(HD_DN_BINS), current, minima,
      prior: new Float64Array(HD_DN_BINS), profile: new Float64Array(HD_DN_BINS),
      frames: 0, inWindow: 0, slot: 0, windowFrames: 1,
      floorGain: 1, theta: 1, learn: false, learned: 0, reductionDb: 0, sr: sr
    };
    hdDnRefresh(st, p, sr);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    hdDnRefreshWithEdge(st, p, sr);
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    for (let i = 0; i < n; i++) {
      st.inL[st.at] = L[i]; st.inR[st.at] = R[i];
      st.at += 1; if (st.at === HD_DN_FRAME) st.at = 0;
      const outL = st.outL[st.played], outR = st.outR[st.played];
      st.played += 1;
      if (st.played === HD_DN_HOP) {
        st.played = 0;
        hdDnStftFrame(st);
      }
      OL[i] = outL; OR[i] = outR;
    }
  }
};
function hdDnRefresh(st, p, sr) {
  const reduction = p[1] || 0, sensitivity = p[2] || 0;
  st.floorGain = Math.pow(10, -40 * reduction / 20);
  st.theta = Math.pow(10, (18 * sensitivity - 6) / 10);
  const learn = (p[3] || 0) >= 0.5;
  if (learn && !st.learn) st.learned = 0;
  st.learn = learn;
  const frames = 2.0 * sr / (HD_DN_HOP * HD_DN_WINDOWS);
  st.windowFrames = Math.max(1, Math.round(frames));
}
function hdDnRefreshWithEdge(st, p, sr) {
  if (sr !== st.sr) st.sr = sr;
  hdDnRefresh(st, p, sr);
}
function hdDnStftFrame(st) {
  const FRAME = HD_DN_FRAME, HOP = HD_DN_HOP, BINS = HD_DN_BINS, WINDOWS = HD_DN_WINDOWS;
  const outL = st.outL, outR = st.outR;
  for (let i = 0; i < FRAME - HOP; i++) { outL[i] = outL[i + HOP]; outR[i] = outR[i + HOP]; }
  for (let i = FRAME - HOP; i < FRAME; i++) { outL[i] = 0; outR[i] = 0; }
  const re = st.re, im = st.im, window = st.window, at = st.at;
  for (let i = 0; i < FRAME; i++) {
    let idx = at + i; if (idx >= FRAME) idx -= FRAME;
    re[i] = st.inL[idx] * window[i];
    im[i] = st.inR[idx] * window[i];
  }
  hdDnFft(re, im);
  st.inWindow += 1;
  const rotate = st.inWindow >= st.windowFrames;
  if (rotate) st.inWindow = 0;
  if (st.learn) st.learned += 1;
  const filling = st.frames < (FRAME / HOP);
  st.frames += 1;
  let before = 0, after = 0;
  const smoothArr = st.smooth, currentArr = st.current, priorArr = st.prior, profileArr = st.profile;
  const minima = st.minima;
  for (let k = 0; k < BINS; k++) {
    const mirror = (FRAME - k) % FRAME;
    const rk = re[k], ik = im[k], rm = re[mirror], imm = im[mirror];
    const power = 0.5 * (rk * rk + ik * ik + rm * rm + imm * imm);
    let smooth, current;
    if (filling) {
      smooth = power; current = power;
    } else {
      smooth = HD_DN_SMOOTH * smoothArr[k] + (1 - HD_DN_SMOOTH) * power;
      current = Math.min(currentArr[k], smooth);
    }
    smoothArr[k] = smooth;
    currentArr[k] = current;
    if (st.learn) profileArr[k] += (power - profileArr[k]) / st.learned;
    let floor;
    if (st.learned > 0) {
      floor = profileArr[k];
    } else {
      let mn = current;
      for (let w = 0; w < WINDOWS; w++) { const v = minima[w][k]; if (v < mn) mn = v; }
      floor = HD_DN_BIAS * mn;
    }
    if (rotate) {
      minima[st.slot][k] = current;
      currentArr[k] = smooth;
    }
    const gamma = power / Math.max(st.theta * floor, 2.2250738585072014e-308);
    const xi = HD_DN_DD * priorArr[k] + (1 - HD_DN_DD) * Math.max(gamma - 1, 0);
    const gain = Math.max(xi / (1 + xi), st.floorGain);
    priorArr[k] = gain * gain * gamma;
    before += power;
    after += gain * gain * power;
    re[k] = rk * gain; im[k] = ik * gain;
    if (mirror !== k) { re[mirror] = rm * gain; im[mirror] = imm * gain; }
  }
  if (rotate) st.slot = (st.slot + 1) % WINDOWS;
  st.reductionDb = before > 0 ? -10 * Math.log10(after / before) : 0;
  for (let i = 0; i < FRAME; i++) im[i] = -im[i];
  hdDnFft(re, im);
  const scale = 1 / (1.5 * FRAME);
  for (let i = 0; i < FRAME; i++) {
    const w = window[i] * scale;
    outL[i] = outL[i] + re[i] * w;
    outR[i] = outR[i] - im[i] * w;
  }
}

/* ---------------------------------------------------------------- *
 * hdDynamicEq                                                       *
 * p[31] = [enable, 4 x (on, shapeV, freqV, qV, gainV, threshV,      *
 *          rangeV), attackV, releaseV]                              *
 * shapeV 0 = Bell, 0.5 = Low shelf, 1 = High shelf.                 *
 * ---------------------------------------------------------------- */
function hdDeqSvfNew() { return { ic1: 0, ic2: 0 }; }
function hdDeqTick(svf, c, x, out) {
  const v3 = x - svf.ic2;
  const bp = c.a1 * svf.ic1 + c.a2 * v3;
  const lp = svf.ic2 + c.a2 * svf.ic1 + c.a3 * v3;
  svf.ic1 = hdFlush(2 * bp - svf.ic1);
  svf.ic2 = hdFlush(2 * lp - svf.ic2);
  out[0] = lp; out[1] = bp; out[2] = x - c.k * bp - lp;
}
function hdDeqMakeBand() {
  return {
    on: false, shape: 0, c: { k: 1, a1: 0, a2: 0, a3: 0 },
    audio: [hdDeqSvfNew(), hdDeqSvfNew()],
    key: [hdDeqSvfNew(), hdDeqSvfNew()],
    envelope: 0, dynamicDb: 0
  };
}
HD_LIB.hdDynamicEq = {
  make(p, sr) {
    const st = {
      bands: [hdDeqMakeBand(), hdDeqMakeBand(), hdDeqMakeBand(), hdDeqMakeBand()],
      attack: 0, release: 0, sr: sr, lastSig: '', tmp: [0, 0, 0]
    };
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    if (sr !== st.sr) st.sr = sr;
    const attackMs = 0.1 * Math.pow(1000, p[29]);
    const releaseMs = 10 * Math.pow(100, p[30]);
    st.attack = Math.exp(-1000 / (attackMs * sr));
    st.release = Math.exp(-1000 / (releaseMs * sr));
    for (let b = 0; b < 4; b++) {
      const base = 1 + b * 7;
      const band = st.bands[b];
      const on = p[base] >= 0.5;
      if (!on) {
        if (band.on || band.c.a1 !== 0) {
          band.on = false; band.c.k = 1; band.c.a1 = 0; band.c.a2 = 0; band.c.a3 = 0;
          band.audio[0].ic1 = 0; band.audio[0].ic2 = 0; band.audio[1].ic1 = 0; band.audio[1].ic2 = 0;
          band.key[0].ic1 = 0; band.key[0].ic2 = 0; band.key[1].ic1 = 0; band.key[1].ic2 = 0;
          band.envelope = 0; band.dynamicDb = 0;
        }
        continue;
      }
      band.on = true;
      const shape = Math.round(2 * p[base + 1]);
      const hz = 20 * Math.pow(1000, p[base + 2]);
      const q = 0.1 * Math.pow(100, p[base + 3]);
      const gainDb = 36 * p[base + 4] - 18;
      const threshDb = 60 * p[base + 5] - 60;
      const rangeDb = 36 * p[base + 6] - 18;
      const k = shape === 0 ? 1 / q : 2;
      const g = Math.tan(Math.PI * Math.min(hz / sr, 0.45));
      const a1 = 1 / (1 + g * (g + k));
      band.shape = shape;
      band.c.k = k; band.c.a1 = a1; band.c.a2 = g * a1; band.c.a3 = g * g * a1;
      band.gainDb = gainDb; band.threshDb = threshDb; band.rangeDb = rangeDb;
    }
    const attack = st.attack, release = st.release;
    const tmp = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const inL = L[i], inR = R[i];
      let outL = inL, outR = inR;
      for (let b = 0; b < 4; b++) {
        const band = st.bands[b];
        if (!band.on) continue;
        const c = band.c;
        hdDeqTick(band.key[0], c, inL, tmp);
        let lp = tmp[0], bp = tmp[1], hp = tmp[2];
        let part = band.shape === 0 ? c.k * bp : (band.shape === 1 ? lp : hp);
        let level = Math.abs(part);
        hdDeqTick(band.key[1], c, inR, tmp);
        lp = tmp[0]; bp = tmp[1]; hp = tmp[2];
        part = band.shape === 0 ? c.k * bp : (band.shape === 1 ? lp : hp);
        level = Math.max(level, Math.abs(part));
        const coef = level > band.envelope ? attack : release;
        band.envelope = hdFlush(level + coef * (band.envelope - level));
        const over = 20 * Math.log10(Math.max(band.envelope, 1e-6)) - band.threshDb;
        const sgn = band.rangeDb > 0 ? 1 : (band.rangeDb < 0 ? -1 : 0);
        band.dynamicDb = sgn * hdClamp(over, 0, Math.abs(band.rangeDb));
        const h = Math.pow(10, (band.gainDb + band.dynamicDb) / 40);
        hdDeqTick(band.audio[0], c, outL, tmp);
        lp = tmp[0]; bp = tmp[1]; hp = tmp[2];
        if (band.shape === 0) outL += (h * h - 1) * c.k * bp;
        else if (band.shape === 1) outL += (h - 1) * (2 * (lp + bp) + (h - 1) * lp);
        else outL += (h - 1) * (2 * (hp + bp) + (h - 1) * hp);
        hdDeqTick(band.audio[1], c, outR, tmp);
        lp = tmp[0]; bp = tmp[1]; hp = tmp[2];
        if (band.shape === 0) outR += (h * h - 1) * c.k * bp;
        else if (band.shape === 1) outR += (h - 1) * (2 * (lp + bp) + (h - 1) * lp);
        else outR += (h - 1) * (2 * (hp + bp) + (h - 1) * hp);
      }
      OL[i] = outL; OR[i] = outR;
    }
  }
};

/* ---------------------------------------------------------------- *
 * hdHalfTime                                                        *
 * p[6] = [enable, oldLength, mix, lengthV, speedV, smoothV]         *
 * LENGTHS beats [0.25..32], SPEEDS [2/3, 1/2, 1/4].                 *
 * Free-runs cycles from the start of the chain at the song tempo.   *
 * ---------------------------------------------------------------- */
const HD_HT_LENGTHS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
const HD_HT_SPEEDS = [2 / 3, 0.5, 0.25];
const HD_HT_MAX_SECONDS = 20;
function hdHtCapacity(sr, bpm) {
  const cycle = 32 * 60 / bpm + 0.05;
  const seconds = Math.min(0.75 * cycle, HD_HT_MAX_SECONDS);
  return hdPow2(Math.ceil(seconds * sr) + 2);
}
function hdHtReadRing(ring, head) {
  const mask = ring.length - 1;
  const whole = Math.floor(head);
  const fraction = head - whole;
  const at = (i) => (i < 0 || i > 1e15 ? 0 : ring[i & mask]);
  const a = at(whole), b = at(whole + 1);
  return a + (b - a) * fraction;
}
function hdHtRestart(st) {
  const span = st.span;
  let into = st.restartInto;
  if (into > span) into = span;
  st.oldStart = st.start;
  st.oldRate = st.rate;
  st.fade = st.fadeLen;
  st.start = st.frame - into;
}
HD_LIB.hdHalfTime = {
  make(p, sr, bpm) {
    const tempo = bpm > 0 ? bpm : 120;
    const size = hdHtCapacity(sr, tempo);
    const st = {
      sr: sr, tempo: tempo, left: new Float32Array(size), right: new Float32Array(size),
      frame: 0, start: 0, oldStart: 0, fade: 0, fadeLen: 0,
      beat: 0, beatStep: tempo / (60 * sr), beats: 4, mix: 1, rate: 0.5, oldRate: 0.5,
      span: (size - 2) / 0.75, restartInto: 0, lastSig: '', initialized: false
    };
    hdHtRefresh(st, p, sr, tempo);
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    const tempo = bpm > 0 ? bpm : 120;
    if (sr !== st.sr) {
      st.sr = sr; st.left = new Float32Array(hdHtCapacity(sr, tempo)); st.right = new Float32Array(st.left.length);
      st.frame = 0; st.start = 0; st.oldStart = 0; st.fade = 0; st.beat = 0; st.initialized = false;
      st.tempo = tempo;
    }
    if (tempo !== st.tempo) {
      st.tempo = tempo;
      const need = hdHtCapacity(sr, tempo);
      if (need > st.left.length) {
        const oldL = st.left, oldR = st.right, oldLen = oldL.length, oldMask = oldLen - 1, newMask = need - 1;
        const newL = new Float32Array(need), newR = new Float32Array(need);
        const from = Math.max(0, st.frame - oldLen);
        for (let f = from; f < st.frame; f++) {
          newL[f & newMask] = oldL[f & oldMask]; newR[f & newMask] = oldR[f & oldMask];
        }
        st.left = newL; st.right = newR;
      }
      st.span = (st.left.length - 2) / 0.75 - st.fadeLen;
    }
    hdHtRefresh(st, p, sr, tempo);
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    if (!st.initialized) {
      st.initialized = true;
      st.beat = 0; st.start = 0; st.oldStart = 0; st.fade = 0; st.frame = 0;
    }
    const len = st.left.length, mask = len - 1;
    const left = st.left, right = st.right;
    const beats = st.beats, mix = st.mix, rate = st.rate;
    let oldRate = st.oldRate;
    let frame = st.frame, start = st.start, oldStart = st.oldStart;
    let fade = st.fade, fadeLen = st.fadeLen, beat = st.beat;
    const beatStep = st.beatStep, span = st.span;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      left[frame & mask] = l; right[frame & mask] = r;
      if (beat >= beats) {
        beat = beat % beats;
        const into = beat / beatStep;
        oldStart = start; oldRate = rate; fade = fadeLen;
        start = frame - Math.min(into, span);
      } else if (frame - start >= span) {
        beat = 0;
        oldStart = start; oldRate = rate; fade = fadeLen;
        start = frame;
      }
      const head = start + rate * (frame - start);
      let wetL = hdHtReadRing(left, head), wetR = hdHtReadRing(right, head);
      if (fade > 0 && fadeLen > 0) {
        const x = HD_HALF_PI * (1 - fade / fadeLen);
        const oldHead = oldStart + oldRate * (frame - oldStart);
        const newGain = Math.sin(x), oldGain = Math.cos(x);
        wetL = newGain * wetL + oldGain * hdHtReadRing(left, oldHead);
        wetR = newGain * wetR + oldGain * hdHtReadRing(right, oldHead);
        fade -= 1;
      }
      beat += beatStep;
      frame += 1;
      OL[i] = l + mix * (wetL - l);
      OR[i] = r + mix * (wetR - r);
    }
    st.frame = frame; st.start = start; st.oldStart = oldStart; st.beat = beat; st.fade = fade;
    st.oldRate = oldRate;
  }
};
function hdHtRefresh(st, p, sr, tempo) {
  const lenIdx = hdClamp(Math.round(7 * (p[3] || 0)), 0, 7);
  const spdIdx = hdClamp(Math.round(2 * (p[4] || 0)), 0, 2);
  const beats = HD_HT_LENGTHS[lenIdx];
  const mix = hdClamp(p[2] === undefined ? 1 : p[2], 0, 1);
  const smooth = hdClamp(p[5] === undefined ? 0.2 : p[5], 0, 1);
  const fadeLen = Math.trunc(0.05 * smooth * sr);
  const rate = HD_HT_SPEEDS[spdIdx];
  if (beats !== st.beats) st.beats = beats;
  st.mix = mix;
  if (fadeLen !== st.fadeLen) {
    st.fadeLen = fadeLen;
    if (st.fade > fadeLen) st.fade = fadeLen;
  }
  if (rate !== st.rate) {
    st.oldStart = st.start;
    st.oldRate = st.rate;
    st.fade = fadeLen;
    st.rate = rate;
  }
  st.beatStep = tempo / (60 * sr);
  st.span = (st.left.length - 2) / 0.75 - st.fadeLen;
}

/* ---------------------------------------------------------------- *
 * hdModulator                                                       *
 * p[11] = [enable, sourceV, amountV, gainV, attackV, releaseV,      *
 *          sync, rateV, divisionV, shapeV, smoothV]                 *
 * Insert adaptation: the reference generator's Envelope/LFO/Random  *
 * signal drives an output gain (±24 dB at full Amount) and a       *
 * low-pass cutoff (16 kHz * 2^(5*mod), clamped 40 Hz..18 kHz).      *
 * ---------------------------------------------------------------- */
const HD_MOD_DIVISIONS = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16];
function hdModWave(shape, phase) {
  if (shape === 0) return Math.sin(HD_TAU * phase);
  if (shape === 1) return 1 - 4 * Math.abs(hdFract(phase + 0.25) - 0.5);
  if (shape === 2) return 2 * hdFract(phase + 0.5) - 1;
  return phase < 0.5 ? 1 : -1;
}
HD_LIB.hdModulator = {
  make(p, sr) {
    const st = {
      sr: sr, phase: 0, envelope: 0, seed: 0x9E3779B9, from: 0, to: 0, signal: 0,
      ic1: 0, ic2: 0, initialized: false
    };
    return st;
  },
  run(st, p, sr, bpm, L, R, OL, OR, n) {
    if (p[0] < 0.5) {
      for (let i = 0; i < n; i++) { OL[i] = L[i]; OR[i] = R[i]; }
      return;
    }
    if (sr !== st.sr || !st.initialized) {
      if (sr !== st.sr) { st.sr = sr; }
      st.initialized = true;
      st.phase = 0; st.envelope = 0; st.seed = 0x9E3779B9; st.ic1 = 0; st.ic2 = 0;
      const first = hdModRandom(st);
      st.from = first; st.to = first;
      const srcInit = Math.round(2 * hdClamp(p[1] || 0, 0, 1));
      st.signal = srcInit === 2 ? first : 0;
    }
    const source = Math.round(2 * hdClamp(p[1] || 0, 0, 1));
    const shape = Math.round(3 * hdClamp(p[9] || 0, 0, 1));
    const amount = 2 * hdClamp(p[2] === undefined ? 0.5 : p[2], 0, 1) - 1;
    const gainLin = Math.pow(10, (48 * hdClamp(p[3] === undefined ? 0.5 : p[3], 0, 1) - 24) / 20);
    const attackMs = Math.pow(1000, hdClamp(p[4] === undefined ? 1 / 3 : p[4], 0, 1));
    const releaseMs = 10 * Math.pow(1000, hdClamp(p[5] === undefined ? 1 / 3 : p[5], 0, 1));
    const attack = Math.exp(-1000 / (attackMs * sr));
    const release = Math.exp(-1000 / (releaseMs * sr));
    const sync = (p[6] || 0) >= 0.5;
    const rateHz = 0.05 * Math.pow(400, hdClamp(p[7], 0, 1));
    const divIdx = hdClamp(Math.round(7 * hdClamp(p[8], 0, 1)), 0, 7);
    const periodBeats = HD_MOD_DIVISIONS[divIdx];
    const smooth = hdClamp(p[10], 0, 1);
    const tempo = bpm > 0 ? bpm : 120;
    const beatStep = tempo / (60 * sr);
    const step = sync ? beatStep / periodBeats : rateHz / sr;
    let phase = st.phase, envelope = st.envelope, signal = st.signal;
    let from = st.from, to = st.to;
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      if (source === 0) {
        const level = Math.max(Math.abs(l), Math.abs(r)) * gainLin;
        const coef = level > envelope ? attack : release;
        envelope = hdFlush(level + coef * (envelope - level));
        signal = Math.min(envelope, 1);
      } else {
        const before = phase;
        phase += step;
        if (phase >= 1) phase -= Math.floor(phase);
        if (source === 1) {
          signal = hdModWave(shape, phase);
        } else {
          if (phase < before) { from = signal; to = hdModNext(st); }
          const glide = smooth > 0 ? Math.min(phase / smooth, 1) : 1;
          signal = from + (to - from) * glide;
        }
      }
      const m = source === 1 ? signal : (signal * 2 - 1);
      const mod = amount * m;
      const gain = Math.pow(10, 1.2 * mod);
      const cutoff = hdClamp(16000 * Math.pow(2, 5 * mod), 40, Math.min(18000, sr * 0.45));
      const fc = 1 - Math.exp(-HD_TAU * cutoff / sr);
      st.ic1 = hdFlush(st.ic1 + fc * (l * gain - st.ic1));
      st.ic2 = hdFlush(st.ic2 + fc * (r * gain - st.ic2));
      OL[i] = st.ic1; OR[i] = st.ic2;
    }
    st.phase = phase; st.envelope = envelope; st.signal = signal; st.from = from; st.to = to;
  }
};
function hdModRandom(st) {
  let x = st.seed >>> 0;
  x ^= (x << 13) >>> 0; x ^= x >>> 17; x ^= (x << 5) >>> 0;
  st.seed = x >>> 0;
  return (st.seed >>> 8) / 16777216;
}
function hdModNext(st) { return hdModRandom(st); }
`;
