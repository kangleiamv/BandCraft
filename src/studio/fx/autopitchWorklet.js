/**
 * AutoPitch AudioWorklet processor source.
 *
 * Real-time monophonic pitch detection (YIN on a decimated 16 kHz stream),
 * scale-snapping to the selected key/scale, and a dual-tap equal-power pitch
 * shifter for the lead voice plus up to four in-key harmony layers and a raw
 * voice blend. Crush/bit reduction is also done here. Spectral/space FX
 * (filters, drive, ring mod, chorus, tremolo, wah) live in autopitch.js.
 */
export const AUTOPITCH_WORKLET_SRC = String.raw`
class BLAutoPitchProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.p = Object.assign({}, o.params || {});
    this.sr = sampleRate || 44100;
    this.alive = true;
    this.init();
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'params') {
        this.p = Object.assign({}, this.p, d.params || {});
      } else if (d.type === 'dispose') {
        this.alive = false;
      }
    };
  }

  init() {
    const sr = this.sr;
    this.N = 1 << Math.ceil(Math.log2(Math.max(16384, sr * 0.6)));
    this.M = this.N - 1;
    this.bufL = new Float32Array(this.N);
    this.bufR = new Float32Array(this.N);
    this.w = 0;

    const algo = this.p.algorithm || 'original';
    const winSec = algo === 'lowLatency' ? 0.014 : (algo === 'formant' ? 0.05 : 0.038);
    this.W = Math.max(64, Math.round(winSec * sr));
    this.base = this.W + 4;

    // Shifter phases + smoothed target shifts (main + harmony layers).
    this.ph = 0;
    this.ratio = 1;
    this.targetRatio = 1;
    this.gMain = 0;
    this.gRaw = 0;
    this.layers = [];
    this.syncLayers();

    // Pitch detector state (YIN on decimated signal).
    this.D = Math.max(1, Math.round(sr / 16000));
    this.srD = sr / this.D;
    this.DN = 1024;
    this.DM = this.DN - 1;
    this.dec = new Float32Array(this.DN);
    this.di = 0;
    this.decAcc = 0;
    this.decSum = 0;
    this.hopCount = 0;
    this.hop = 160;
    this.YW = 320;
    this.maxLag = Math.min(240, Math.floor(this.DN - this.YW - 8));
    this.minLag = Math.max(8, Math.floor(this.srD / 1100));
    this.frame = new Float32Array(this.YW + this.maxLag + 4);
    this.yin = new Float32Array(this.maxLag + 2);
    this.voiced = false;
    this.unvoicedHops = 0;
    this.detMidi = 60;
    this.lastConf = 0;
    this.allowedPcs = null;

    // Bit-crush state.
    this.holdL = 0;
    this.holdR = 0;
    this.holdAcc = 0;
    this.holdPhase = 0;
  }

  syncPcs() {
    const ap = this.p.allowedPcs;
    this.allowedSet = new Uint8Array(12);
    if (Array.isArray(ap) && ap.length) {
      for (let i = 0; i < ap.length; i++) {
        const v = Math.round(Number(ap[i]));
        if (v >= 0 && v <= 11) this.allowedSet[v] = 1;
      }
    } else {
      for (let i = 0; i < 12; i++) this.allowedSet[i] = 1;
    }
    this.allowedPcs = true;
  }

  nearest(midi) {
    const center = Math.round(midi);
    let best = center;
    let bestD = 1e9;
    for (let c = center - 12; c <= center + 12; c++) {
      const pc = ((c % 12) + 12) % 12;
      if (!this.allowedSet[pc]) continue;
      const d = Math.abs(c - midi);
      if (d < bestD - 1e-9) { bestD = d; best = c; }
    }
    return best;
  }

  syncLayers() {
    const layers = Array.isArray(this.p.layers) ? this.p.layers : [];
    const n = Math.min(4, layers.length);
    while (this.layers.length > n) this.layers.pop();
    while (this.layers.length < n) {
      this.layers.push({ ph: (this.layers.length * 0.29) % 1, ratio: 1, targetRatio: 1, gain: 0 });
    }
    for (let i = 0; i < n; i++) {
      const l = layers[i] || {};
      this.layers[i].semi = Number(l.semi) || 0;
      this.layers[i].tGain = Math.max(0, Number(l.gain) || 0);
    }
  }

  detectPitch() {
    // Copy latest (YW + maxLag) decimated samples in chronological order.
    const need = this.YW + this.maxLag;
    const frame = this.frame, DM = this.DM;
    let idx = (this.di - need + this.DN) & DM;
    for (let k = 0; k < need; k++) {
      frame[k] = this.dec[idx];
      idx = (idx + 1) & DM;
    }
    let energy = 0;
    for (let j = 0; j < this.YW; j++) energy += frame[j] * frame[j];
    const rms = Math.sqrt(energy / this.YW);
    if (rms < 0.006) { this.voiced = false; return; }

    const yin = this.yin;
    const maxLag = this.maxLag;
    yin[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      let d = 0;
      for (let j = 0; j < this.YW; j++) {
        const diff = frame[j] - frame[j + tau];
        d += diff * diff;
      }
      runningSum += d;
      yin[tau] = runningSum > 1e-12 ? (d * tau) / runningSum : 1;
    }
    let bestTau = -1;
    let bestVal = 1e9;
    const minLag = this.minLag;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (yin[tau] < bestVal) { bestVal = yin[tau]; bestTau = tau; }
      if (yin[tau] < 0.16 && tau + 1 <= maxLag && yin[tau] <= yin[tau - 1]) {
        // First dip below threshold is the fundamental period.
        bestTau = tau; bestVal = yin[tau];
        break;
      }
    }
    if (bestTau < 1 || bestVal > 0.42) { this.voiced = false; return; }
    let lag = bestTau;
    if (lag > minLag && lag < maxLag) {
      const a = yin[lag - 1], b = yin[lag], c = yin[lag + 1];
      const den = a - 2 * b + c;
      if (Math.abs(den) > 1e-9) lag += 0.5 * (a - c) / den;
    }
    const freq = this.srD / lag;
    if (!isFinite(freq) || freq < 62 || freq > 1080) { this.voiced = false; return; }
    const midi = 69 + 12 * Math.log2(freq / 440);
    if (midi < 34 || midi > 98) { this.voiced = false; return; }
    this.lastConf = Math.max(0, Math.min(1, 1 - bestVal));
    if (!this.voiced) this.detMidi = midi;
    else this.detMidi += (midi - this.detMidi) * 0.55;
    this.voiced = true;
    this.unvoicedHops = 0;

    if (!this.allowedSet) this.syncPcs();
    const det = this.detMidi;
    let mainTarget = this.nearest(det);
    let shift = Math.max(-12, Math.min(12, mainTarget - det));
    this.targetRatio = Math.pow(2, shift / 12);

    // In-key harmony intervals relative to the corrected lead note.
    const corrections = this.p.layers ? Math.min(4, this.p.layers.length) : 0;
    if (this.p.layers && Math.min(4, this.p.layers.length) !== this.layers.length) this.syncLayers();
    const nL = this.layers.length;
    if (this.p.layers) {
      const baseNote = det + shift;
      for (let i = 0; i < nL && i < corrections; i++) {
        const semi = Number(this.p.layers[i].semi) || 0;
        const snapped = this.nearest(baseNote + semi);
        const s = Math.max(-24, Math.min(24, snapped - det));
        this.layers[i].targetRatio = Math.pow(2, s / 12);
      }
    }
  }

  /* Read from a circular buffer with linear interpolation. */
  rd(buf, idx) {
    const N = this.N, M = this.M;
    let i0 = Math.floor(idx);
    const f = idx - i0;
    i0 = ((i0 % N) + N) % N;
    const i1 = (i0 + 1) & M;
    return buf[i0] * (1 - f) + buf[i1] * f;
  }

  process(inputs, outputs) {
    if (!this.alive) return false;
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;
    const p = this.p;
    if (!p.enabled) {
      for (let i = 0; i < n; i++) { outL[i] = 0; outR[i] = 0; }
      return true;
    }
    const im = inputs[0] || [];
    const inL = im[0];
    const inR = im[1] || im[0];
    const sr = this.sr;
    const W = this.W, base = this.base, M = this.M;
    const bufL = this.bufL, bufR = this.bufR;

    if (!this.allowedSet) this.syncPcs();
    // Sync layer array if params changed.
    const pLayers = Array.isArray(p.layers) ? p.layers : [];
    if (Math.min(4, pLayers.length) !== this.layers.length) this.syncLayers();
    for (let i = 0; i < this.layers.length; i++) {
      const l = pLayers[i];
      if (l) {
        this.layers[i].semi = Number(l.semi) || 0;
        this.layers[i].tGain = Math.max(0, Number(l.gain) || 0);
      }
    }

    const mainT = Math.max(0, Number(p.mainGain) || 0);
    const rawT = Math.max(0, Number(p.rawGain) || 0);
    const hMix = Math.max(0, Math.min(1, Number(p.harmonyMix) || 0));
    const bits = Math.max(0, Number(p.fx && p.fx.crush) || 0);
    const doCrush = bits > 0.5 && bits < 15.5;
    const levels = doCrush ? Math.pow(2, Math.max(1.5, bits) - 1) : 0;
    const holdLen = bits > 0.5 && bits < 7.5 ? 2 : 1;

    let w = this.w;
    let ph = this.ph;
    let ratio = this.ratio;
    let gMain = this.gMain, gRaw = this.gRaw;
    let TR = this.targetRatio;
    const layers = this.layers;
    const nL = layers.length;
    const detHop = this.supersaw || null;
    let hAcc = this.holdAcc, hPhase = this.holdPhase, hL = this.holdL, hR = this.holdR;

    const smooth = 0.0012; // one-pole toward targets per sample (~19 ms tau @44.1k)
    const targetMain = mainT;
    const targetRaw = rawT;
    const rawDelay = base + W * 0.5;

    for (let i = 0; i < n; i++) {
      const xL = inL ? inL[i] : 0;
      const xR = inR ? inR[i] : 0;
      bufL[w & M] = xL;
      bufR[w & M] = xR;

      // --- Pitch detector feed (mono, decimated) ---
      this.decSum += (xL + xR) * 0.5;
      this.decAcc++;
      if (this.decAcc >= this.D) {
        this.decAcc = 0;
        this.dec[this.di] = this.decSum / this.D;
        this.decSum = 0;
        this.di = (this.di + 1) & this.DM;
        this.hopCount++;
        if (this.hopCount >= this.hop) {
          this.hopCount = 0;
          this.detectPitch();
          TR = this.targetRatio;
          if (!this.voiced) {
            this.unvoicedHops++;
            if (this.unvoicedHops >= 2) {
              TR = 1;
              for (let li = 0; li < layers.length; li++) layers[li].targetRatio = 1;
            }
          }
        }
      }

      // Smooth gains + shift ratios.
      gMain += (targetMain - gMain) * smooth;
      gRaw += (targetRaw - gRaw) * smooth;
      ratio += (TR - ratio) * smooth;
      const rInc = (1 - ratio) / W;
      const wm = (ph + 0.5 >= 1) ? ph - 0.5 : ph + 0.5;
      const w1 = Math.sin(Math.PI * ph);
      const w2 = Math.sin(Math.PI * wm);
      const d1 = base + W * ph;
      const d2 = base + W * wm;
      const wetLag = w1 * this.rd(bufL, w - d1) + w2 * this.rd(bufL, w - d2);
      const wetR = w1 * this.rd(bufR, w - d1) + w2 * this.rd(bufR, w - d2);
      ph += rInc;
      if (ph >= 1) ph -= Math.floor(ph);
      else if (ph < 0) ph -= Math.floor(ph);

      let yL = wetLag * gMain;
      let yR = wetR * gMain;

      // Harmony layers (up to 4).
      for (let li = 0; li < nL; li++) {
        const ly = layers[li];
        const tg = Math.min(1.5, ly.tGain * hMix);
        ly.gain += (tg - ly.gain) * smooth;
        ly.ratio += (ly.targetRatio - ly.ratio) * smooth;
        let lp = ly.ph;
        const lm = (lp + 0.5 >= 1) ? lp - 0.5 : lp + 0.5;
        const lw1 = Math.sin(Math.PI * lp);
        const lw2 = Math.sin(Math.PI * lm);
        const ld1 = base + W * lp;
        const ld2 = base + W * lm;
        // Slight alternating pan/width for a natural stacked harmony.
        const pan = li === 0 ? -0.18 : (li === 1 ? 0.22 : (li === 2 ? -0.3 : 0.34));
        const gl = ly.gain;
        const lL = (lw1 * this.rd(bufL, w - ld1) + lw2 * this.rd(bufL, w - ld2)) * gl;
        const lR = (lw1 * this.rd(bufR, w - ld1) + lw2 * this.rd(bufR, w - ld2)) * gl;
        const pL = Math.cos((pan + 1) * Math.PI * 0.25) * 1.4142;
        const pR = Math.sin((pan + 1) * Math.PI * 0.25) * 1.4142;
        yL += lL * pL; yR += lR * pR;
        lp += (1 - ly.ratio) / W;
        if (lp >= 1) lp -= Math.floor(lp);
        else if (lp < 0) lp -= Math.floor(lp);
        ly.ph = lp;
      }

      // Raw vocal blend (aligned with the shifter latency).
      if (gRaw > 0.0002) {
        yL += this.rd(bufL, w - rawDelay) * gRaw;
        yR += this.rd(bufR, w - rawDelay) * gRaw;
      }

      // Bit crush / sample hold.
      if (doCrush) {
        hAcc++;
        if (hAcc >= holdLen) {
          hAcc = 0;
          hL = Math.round(yL * levels) / levels;
          hR = Math.round(yR * levels) / levels;
        }
        yL = hL; yR = hR;
      }

      // Safety soft clip so harmony stacks never hard-clip the wet bus.
      if (yL > 0.98) yL = 0.98 + (yL - 0.98) * 0.2;
      else if (yL < -0.98) yL = -0.98 + (yL + 0.98) * 0.2;
      if (yR > 0.98) yR = 0.98 + (yR - 0.98) * 0.2;
      else if (yR < -0.98) yR = -0.98 + (yR + 0.98) * 0.2;

      outL[i] = yL;
      outR[i] = yR;
      w = (w + 1) & M;
    }

    this.w = w; this.ph = ph; this.ratio = ratio;
    this.gMain = gMain; this.gRaw = gRaw;
    this.holdAcc = hAcc; this.holdPhase = hPhase; this.holdL = hL; this.holdR = hR;
    return true;
  }
}

registerProcessor('bl-autopitch', BLAutoPitchProcessor);
`;
