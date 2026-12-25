/**
 * AudioWorklet processor source (custom sample-level DSP) for effects that native
 * Web Audio nodes cannot express faithfully: granular pitch shifting / harmonizer,
 * bit crusher, reverser, envelope filters, expander gate, tempo-synced pumper/gater,
 * sidechain ducker and transient shaper. Loaded from a Blob URL so no extra asset
 * request is needed in dev or production.
 */
export const WORKLET_SRC = String.raw`
class BLFxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.kind = o.kind || '';
    this.p = Object.assign({}, o.params || {});
    this.sr = sampleRate;
    this.init();
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'params') {
        const prev = this.p;
        this.p = Object.assign({}, this.p, d.params || {});
        this.onParams(prev);
      }
    };
  }

  init() {
    if (this.kind === 'pitch') this.initPitch();
    else if (this.kind === 'bitcrusher') this.initBit();
    else if (this.kind === 'reverser') this.initRev();
    else if (this.kind === 'autowah' || this.kind === 'autofilter') this.initFilter();
    else if (this.kind === 'expgate') this.initGate();
    else if (this.kind === 'rhythm') this.initRhythm();
    else if (this.kind === 'ducker') this.initDuck();
    else if (this.kind === 'transient') this.initTransient();
    else if (this.kind === 'denoiser') this.initDenoise();
    else if (this.kind === 'dyneq') this.initDynEq();
    else if (this.kind === 'sidechain') this.initSidechain();
  }

  onParams(prev) {
    if (this.kind === 'pitch') this.onPitchParams(prev);
    else if (this.kind === 'reverser') {
      if (Number(prev.intervalSec) !== Number(this.p.intervalSec)) this.allocRev();
    }
  }

  /* ------------------------------ Pitch shifter ------------------------------ */
  initPitch() {
    const sr = this.sr;
    this.PN = 1 << Math.ceil(Math.log2(Math.max(16384, sr * 0.6)));
    this.PM = this.PN - 1;
    this.bufL = new Float32Array(this.PN);
    this.bufR = new Float32Array(this.PN);
    this.w = 0;
    const vs = this.p.voices || [];
    this.vph = [];
    this.vsm = [];
    for (let i = 0; i < vs.length; i++) {
      this.vph.push((i * 0.37) % 1);
      this.vsm.push(Number(vs[i].gain) || 0);
    }
    this.drySm = Number(this.p.dry) || 0;
    this.toneZ = [0, 0];
  }
  onPitchParams(prev) {
    const vs = this.p.voices || [];
    if (vs.length !== this.vph.length) {
      this.vph = [];
      this.vsm = [];
      for (let i = 0; i < vs.length; i++) {
        this.vph.push((i * 0.37) % 1);
        this.vsm.push(Number(vs[i].gain) || 0);
      }
    }
  }
  readPitch(buf, pos) {
    const N = this.PN;
    let i0 = Math.floor(pos);
    const f = pos - i0;
    i0 = ((i0 % N) + N) % N;
    const i1 = (i0 + 1) & this.PM;
    return buf[i0] * (1 - f) + buf[i1] * f;
  }
  processPitch(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p, vs = p.voices || [];
    const sr = this.sr;
    const winSec = Math.max(0.012, Math.min(0.095, Number(p.window) || 0.06));
    const W = Math.max(32, winSec * sr);
    const base = W + 4;
    const dryTarget = Math.max(0, Number(p.dry) || 0);
    const toneOn = Number(p.tone) > 0;
    const tc = toneOn ? Math.exp(-2 * Math.PI * Number(p.tone) / sr) : 0;
    const n = outL.length;
    const N = this.PN, M = this.PM;
    const bufL = this.bufL, bufR = this.bufR;
    const nv = vs.length;
    const rates = this._rates || (this._rates = []);
    if (rates.length !== nv) rates.length = 0;
    for (let v = 0; v < nv; v++) rates[v] = Math.pow(2, (Number(vs[v].semi) || 0) / 12);
    let w = this.w;
    let dry = this.drySm;
    let zL = this.toneZ[0], zR = this.toneZ[1];
    for (let i = 0; i < n; i++) {
      const xL = inL[i], xR = inR[i];
      bufL[w & M] = xL; bufR[w & M] = xR;
      dry += (dryTarget - dry) * 0.003;
      let yL = xL * dry, yR = xR * dry;
      for (let v = 0; v < nv; v++) {
        const vg = Number(vs[v].gain) || 0;
        this.vsm[v] += (vg - this.vsm[v]) * 0.004;
        const g = this.vsm[v];
        let ph = this.vph[v];
        const r = rates[v];
        const inc = (1 - r) / W;
        for (let tap = 0; tap < 2; tap++) {
          let pp = ph + tap * 0.5;
          if (pp >= 1) pp -= 1;
          const wgt = 0.5 - 0.5 * Math.cos(2 * Math.PI * pp);
          const d = base + W * pp;
          yL += g * wgt * this.readPitch(bufL, w - d);
          yR += g * wgt * this.readPitch(bufR, w - d);
        }
        ph += inc;
        if (ph >= 1) ph -= Math.floor(ph);
        else if (ph < 0) ph -= Math.floor(ph);
        this.vph[v] = ph;
      }
      if (toneOn) {
        zL = zL * tc + yL * (1 - tc); zR = zR * tc + yR * (1 - tc);
        yL = zL; yR = zR;
      }
      outL[i] = yL; outR[i] = yR;
      w = (w + 1) & M;
    }
    this.w = w; this.drySm = dry; this.toneZ[0] = zL; this.toneZ[1] = zR;
  }

  /* --------------------------------- Bit crusher --------------------------------- */
  initBit() {
    this.holdL = 0; this.holdR = 0; this.acc = 0; this.rnd = 123456789;
  }
  processBit(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p;
    const bits = Math.max(1, Math.min(16, Number(p.bits) || 16));
    const levels = Math.pow(2, bits - 1);
    const ds = Math.max(1, Math.min(400, Number(p.ds) || 1));
    const mix = Math.max(0, Math.min(1, Number(p.dryWet) ?? 1));
    const inG = Number(p.inGain) || 1;
    const outG = Number(p.outGain) || 1;
    const clipMix = Math.max(0, Math.min(1, Number(p.clipMix) || 0));
    const drive = Number(p.drive) || 2.2;
    const hard = p.emul === false;
    const dither = Number(p.dither) || 0;
    const n = outL.length;
    let acc = this.acc, hL = this.holdL, hR = this.holdR, rnd = this.rnd;
    const dn = Math.tanh(drive + 0.15);
    for (let i = 0; i < n; i++) {
      let l = inL[i] * inG, r = inR[i] * inG;
      if (clipMix > 0.0001) {
        let cl, cr;
        if (hard) {
          cl = Math.max(-1, Math.min(1, l * drive));
          cr = Math.max(-1, Math.min(1, r * drive));
        } else {
          cl = Math.tanh(l * drive + 0.15) / dn;
          cr = Math.tanh(r * drive + 0.15) / dn;
        }
        l = l * (1 - clipMix) + cl * clipMix;
        r = r * (1 - clipMix) + cr * clipMix;
      }
      acc += 1;
      if (acc >= ds) {
        acc -= ds;
        hL = Math.round(l * levels) / levels;
        hR = Math.round(r * levels) / levels;
        if (dither > 0) {
          rnd = (rnd * 1664525 + 1013904223) >>> 0;
          const d = ((rnd >>> 8) / 16777216 - 0.5) * dither / levels;
          hL += d;
          rnd = (rnd * 1664525 + 1013904223) >>> 0;
          hR += ((rnd >>> 8) / 16777216 - 0.5) * dither / levels;
        }
      }
      outL[i] = ((1 - mix) * l + mix * hL) * outG;
      outR[i] = ((1 - mix) * r + mix * hR) * outG;
    }
    this.acc = acc; this.holdL = hL; this.holdR = hR; this.rnd = rnd;
  }

  /* ---------------------------------- Reverser ----------------------------------- */
  initRev() {
    this.allocRev();
  }
  allocRev() {
    const sr = this.sr;
    const sec = Math.max(0.02, Math.min(5, Number(this.p.intervalSec) || 0.45));
    const N = Math.max(64, Math.round(sec * sr));
    this.rN = N;
    this.rCurL = new Float32Array(N); this.rCurR = new Float32Array(N);
    this.rPrevL = new Float32Array(N); this.rPrevR = new Float32Array(N);
    this.ri = 0;
  }
  processRev(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const mix = Math.max(0, Math.min(1, Number(this.p.mix) ?? 0.6));
    const N = this.rN;
    let i = this.ri;
    const cL = this.rCurL, cR = this.rCurR, pL = this.rPrevL, pR = this.rPrevR;
    const n = outL.length;
    for (let k = 0; k < n; k++) {
      const xL = inL[k], xR = inR[k];
      const wL = pL[N - 1 - i], wR = pR[N - 1 - i];
      cL[i] = xL; cR[i] = xR;
      outL[k] = (1 - mix) * xL + mix * wL;
      outR[k] = (1 - mix) * xR + mix * wR;
      i += 1;
      if (i >= N) {
        i = 0;
        this.rPrevL = cL; this.rPrevR = cR;
        this.rCurL = pL; this.rCurR = pR;
        return this.processRevContinue(ins, outs, k + 1);
      }
    }
    this.ri = i;
  }
  processRevContinue(ins, outs, start) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const mix = Math.max(0, Math.min(1, Number(this.p.mix) ?? 0.6));
    const N = this.rN;
    const cL = this.rCurL, cR = this.rCurR, pL = this.rPrevL, pR = this.rPrevR;
    let i = 0;
    for (let k = start; k < outL.length; k++) {
      const xL = inL[k], xR = inR[k];
      const wL = pL[N - 1 - i], wR = pR[N - 1 - i];
      cL[i] = xL; cR[i] = xR;
      outL[k] = (1 - mix) * xL + mix * wL;
      outR[k] = (1 - mix) * xR + mix * wR;
      i += 1;
      if (i >= N) {
        i = 0;
        this.rPrevL = cL; this.rPrevR = cR;
        this.rCurL = pL; this.rCurR = pR;
        return this.processRevContinue(ins, outs, k + 1);
      }
    }
    this.ri = i;
  }

  /* --------------------------- Envelope filters (SVF) --------------------------- */
  initFilter() {
    this.fs = [{ ic1: 0, ic2: 0, env: 0 }, { ic1: 0, ic2: 0, env: 0 }];
    this.lfo = 0;
  }
  processFilter(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p, sr = this.sr;
    const isWah = this.kind === 'autowah';
    const mode = Number(p.mode) || 0;
    const drive = Math.max(0.01, Number(p.drive) || 1);
    const post = 1 / Math.sqrt(drive);
    const sens = Math.max(0, Number(p.sens) || 0);
    const lfoDepth = Math.max(0, Number(p.lfoDepth) || 0);
    const lfoInc = Math.max(0, Number(p.lfoRateHz) || 1) / sr;
    const baseFc = Number(p.baseFreq) || 1000;
    const q = Math.max(0.2, Math.min(24, Number(p.q) || 2));
    const relCoef = 1 - Math.exp(-1 / (Math.max(0.01, Number(p.release) || 0.2) * sr));
    const atkCoef = 1 - Math.exp(-1 / (0.004 * sr));
    const polarity = Number(p.polarity) || 0;
    const washDepth = Math.max(0, Number(p.depth) || 0);
    const outLevel = Number(p.outLevel) || 1;
    const n = outL.length;
    const st = this.fs;
    let lfo = this.lfo;
    for (let i = 0; i < n; i++) {
      const peak = Math.max(Math.abs(inL[i]), Math.abs(inR[i]));
      const xs = [inL[i], inR[i]];
      const ys = [0, 0];
      for (let c = 0; c < 2; c++) {
        const s = st[c];
        const x = xs[c];
        const pk = Math.abs(x);
        s.env += (pk - s.env) * (pk > s.env ? atkCoef : relCoef);
        const l = Math.sin(2 * Math.PI * lfo);
        let fc;
        if (isWah) {
          // autowah: base cutoff from filter position + envelope (polarity) + LFO sweep
          const envAmt = (polarity ? 1 : -1) * Math.min(3.5, Math.sqrt(Math.min(4, s.env)) * sens * 3.4);
          fc = baseFc * Math.pow(2, envAmt + washDepth * 1.3 * l);
        } else {
          // autofilter: cutoff swept by LFO and by playing level (sensitivity)
          fc = baseFc * Math.pow(2, lfoDepth * 2 * l + Math.min(4, s.env * sens * 3));
        }
        fc = Math.max(25, Math.min(sr * 0.45, fc));
        const g = Math.tan(Math.PI * fc / sr);
        const k = 1 / q;
        const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
        const xd = Math.tanh(x * drive) * post;
        const v3 = xd - s.ic2;
        const v1 = a1 * s.ic1 + a2 * v3;
        const v2 = s.ic2 + a2 * s.ic1 + a3 * v3;
        s.ic1 = 2 * v1 - s.ic1;
        s.ic2 = 2 * v2 - s.ic2;
        let y;
        if (mode === 0) y = v2;
        else if (mode === 1) y = v1;
        else if (mode === 2) y = xd - k * v1 - v2;
        else y = xd - k * v1;
        ys[c] = y * (isWah ? outLevel : 1);
      }
      outL[i] = Math.max(-4, Math.min(4, ys[0]));
      outR[i] = Math.max(-4, Math.min(4, ys[1]));
      lfo += lfoInc;
      if (lfo >= 1) lfo -= Math.floor(lfo);
    }
    this.lfo = lfo;
  }

  /* -------------------------------- Expander gate -------------------------------- */
  initGate() {
    this.gs = [{ env: 0, g: 0, open: false }, { env: 0, g: 0, open: false }];
  }
  processGate(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p, sr = this.sr;
    const thr = Math.max(1e-5, Number(p.threshold) || 0.03);
    const atk = Math.max(0.0004, Number(p.attack) || 0.005);
    const rel = Math.max(0.005, Number(p.release) || 0.2);
    const openCoef = 1 - Math.exp(-1 / (atk * sr));
    const closeCoef = 1 - Math.exp(-1 / (rel * sr));
    const envRel = 1 - Math.exp(-1 / (0.03 * sr));
    const n = outL.length;
    for (let i = 0; i < n; i++) {
      const xs = [inL[i], inR[i]];
      for (let c = 0; c < 2; c++) {
        const s = this.gs[c];
        const pk = Math.abs(xs[c]);
        s.env += (pk - s.env) * (pk > s.env ? 0.02 : envRel);
        if (!s.open && s.env > thr * 1.8) s.open = true;
        else if (s.open && s.env < thr * 0.7) s.open = false;
        s.g += ((s.open ? 1 : 0) - s.g) * (s.open ? openCoef : closeCoef);
        outs[c][i] = xs[c] * s.g;
      }
    }
  }

  /* ------------------------- Tempo rhythmic gain (pumper/gater) ------------------------- */
  initRhythm() {
    this.rt = 0; this.rg = 1;
  }
  processRhythm(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p, sr = this.sr;
    const kind = p.kind === 'gater' ? 1 : 0;
    const period = Math.max(0.02, Number(p.periodSec) || 0.5);
    const amount = Math.max(0, Math.min(1, Number(p.amount) || 0));
    const ph0 = (Number(p.phaseDeg) || 0) * Math.PI / 180;
    const n = outL.length;
    let t = this.rt, g = this.rg;
    const span = period * 600;
    for (let i = 0; i < n; i++) {
      let target;
      if (kind === 0) {
        const c = 0.5 + 0.5 * Math.cos(2 * Math.PI * (t / period) + ph0);
        target = 1 - amount * 0.9 * c;
      } else {
        const ph = (t / period) % 1;
        target = ph < 0.5 ? 1 : 1 - amount * 0.96;
      }
      g += (target - g) * 0.004;
      const l = inL[i] * g, r = inR[i] * g;
      outL[i] = l; outR[i] = r;
      t += 1 / sr;
      if (t > span) t -= span;
    }
    this.rt = t; this.rg = g;
  }

  /* --------------------------------- Sidechain ducker --------------------------------- */
  initDuck() {
    this.denv = 0; this.dg = 1;
  }
  processDuck(ins, outs) {
    const side = ins[0], wet = ins[1];
    const outL = outs[0], outR = outs[1];
    const n = outL.length;
    if (!wet || !wet[0]) return;
    const wL = wet[0], wR = wet[1] || wet[0];
    if (!side || !side[0]) {
      for (let i = 0; i < n; i++) { outL[i] = wL[i]; outR[i] = wR[i]; }
      return;
    }
    const sL = side[0], sR = side[1] || side[0];
    const p = this.p, sr = this.sr;
    const thr = Math.max(1e-5, Number(p.threshold) || 0.07);
    const amount = Math.max(0, Math.min(1, Number(p.amount) || 0.2));
    const atk = 1 - Math.exp(-1 / (0.004 * sr));
    const rel = 1 - Math.exp(-1 / (0.12 * sr));
    let env = this.denv, g = this.dg;
    for (let i = 0; i < n; i++) {
      const pk = Math.max(Math.abs(sL[i]), Math.abs(sR[i]));
      env += (pk - env) * (pk > env ? atk : rel);
      const over = Math.max(0, Math.min(1, (env - thr) / (thr + 0.12)));
      const target = 1 - amount * over;
      g += (target - g) * (target < g ? 0.02 : 0.002);
      outL[i] = wL[i] * g;
      outR[i] = wR[i] * g;
    }
    this.denv = env; this.dg = g;
  }

  /* --------------------------------- Transient shaper --------------------------------- */
  initTransient() {
    this.ts = [{ f: 0, s: 0 }, { f: 0, s: 0 }];
  }
  processTransient(ins, outs) {
    const inL = ins[0], inR = ins[1] || ins[0];
    const outL = outs[0], outR = outs[1];
    const p = this.p, sr = this.sr;
    const atk = Number(p.attack) || 0;
    const sus = Number(p.sustain) || 0;
    const makeup = Number(p.makeup) || 1;
    const fa = 1 - Math.exp(-1 / (0.0008 * sr)), fr = 1 - Math.exp(-1 / (0.04 * sr));
    const sa = 1 - Math.exp(-1 / (0.03 * sr)), sr2 = 1 - Math.exp(-1 / (0.25 * sr));
    const n = outL.length;
    for (let i = 0; i < n; i++) {
      const xs = [inL[i], inR[i]];
      for (let c = 0; c < 2; c++) {
        const s = this.ts[c];
        const x = xs[c];
        const pk = Math.abs(x);
        s.f += (pk - s.f) * (pk > s.f ? fa : fr);
        s.s += (pk - s.s) * (pk > s.s ? sa : sr2);
        const tr = Math.max(-1, Math.min(1.5, (s.f - s.s) / (s.s + 0.02)));
        const body = Math.max(0, Math.min(1, s.s * 4));
        let g = 1 + atk * tr * 1.4 + sus * body * 0.9;
        if (g < 0) g = 0;
        if (g > 6) g = 6;
        outs[c][i] = x * g * makeup;
      }
    }
  }


  /* --------------------------------- Denoiser --------------------------------- */
  initDenoise() {
    this.dnEnv = 0; this.dnG = 1;
  }
  processDenoise(ins, outs) {
    const L = ins[0], R = ins[1] || ins[0];
    const oL = outs[0], oR = outs[1];
    const n = oL.length, p = this.p, sr = this.sr;
    const amt = Math.max(0, Math.min(1, Number(p.amount) || 0));
    const thr = Math.max(1e-5, Number(p.threshold) || 0.008);
    const rel = Math.max(0.02, Number(p.release) || 0.12);
    const mix = Math.max(0, Math.min(1, Number(p.mix)));
    const atk = 1 - Math.exp(-1 / (0.002 * sr));
    const rl = 1 - Math.exp(-1 / (rel * sr));
    let env = this.dnEnv, g = this.dnG;
    for (let i = 0; i < n; i++) {
      const l = L[i] || 0, r = R[i] || 0;
      const pk = Math.max(Math.abs(l), Math.abs(r));
      env += (pk - env) * (pk > env ? atk : rl);
      // Soft downward expander: attenuate below the noise threshold.
      const x = Math.max(0, Math.min(1, (env - thr * 0.35) / (thr * 0.65)));
      const open = x * x * (3 - 2 * x);
      const target = 1 - amt * 0.96 * (1 - open);
      g += (target - g) * 0.02;
      const gg = 1 - (1 - g) * mix;
      oL[i] = (l * gg) || 0; oR[i] = (r * gg) || 0;
    }
    this.dnEnv = env; this.dnG = g;
  }

  /* -------------------------------- Dynamic EQ -------------------------------- */
  initDynEq() {
    this.de = [
      { z1: 0, z2: 0, bz1: 0, bz2: 0, env: 0, menv: 0, pz1: 0, pz2: 0 },
      { z1: 0, z2: 0, bz1: 0, bz2: 0, env: 0, menv: 0, pz1: 0, pz2: 0 },
    ];
    this.deGainDb = 0;
  }
  processDynEq(ins, outs) {
    const L = ins[0], R = ins[1] || ins[0];
    const oL = outs[0], oR = outs[1];
    const n = oL.length, p = this.p, sr = this.sr;
    const freq = Math.max(40, Math.min(sr * 0.45, Number(p.frequency) || 3200));
    const q = Math.max(0.2, Math.min(10, Number(p.q) || 1));
    const gainDb = Math.max(-18, Math.min(18, Number(p.gain) || 0));
    const thrDb = Math.max(-70, Math.min(0, Number(p.threshold) || -28));
    const mix = Math.max(0, Math.min(1, Number(p.mix)));
    const w0 = (2 * Math.PI * freq) / sr;
    const cw = Math.cos(w0), sw = Math.sin(w0);
    const alpha = sw / (2 * q);
    // Constant-peak-gain band-pass for level detection.
    const bpA0 = 1 + alpha;
    const bpB0 = alpha / bpA0, bpB2 = -alpha / bpA0, bpA1 = (-2 * cw) / bpA0, bpA2 = (1 - alpha) / bpA0;
    // Band level → dynamic bell gain (block-rate update, smooth).
    const mEnv = Math.max(this.de[0].menv, this.de[1].menv);
    const envDb = 20 * Math.log10(mEnv + 1e-8);
    const over = Math.max(0, Math.min(1, (envDb - thrDb) / 10));
    const targetDb = gainDb * (over * over * (3 - 2 * over));
    this.deGainDb += (targetDb - this.deGainDb) * 0.35;
    const A = Math.pow(10, this.deGainDb / 40);
    const pa0 = 1 + alpha / A;
    const pc0 = (1 + alpha * A) / pa0, pc1 = (-2 * cw) / pa0, pc2 = (1 - alpha * A) / pa0;
    const pd1 = (-2 * cw) / pa0, pd2 = (1 - alpha / A) / pa0;
    const atk = 1 - Math.exp(-1 / (0.004 * sr));
    const rel = 1 - Math.exp(-1 / (0.1 * sr));
    for (let c = 0; c < 2; c++) {
      const s = this.de[c];
      const x = c === 0 ? L : R, o = c === 0 ? oL : oR;
      for (let i = 0; i < n; i++) {
        const xi = x[i] || 0;
        // Band-pass level detector.
        const by = bpB0 * xi + s.bz1;
        s.bz1 = -bpB2 * s.bz2 + s.bz2 - bpA1 * by;
        s.bz2 = -bpA2 * by;
        const mag = Math.abs(by);
        s.env += (mag - s.env) * (mag > s.env ? atk : rel);
        s.menv += (s.env - s.menv) * 0.002;
        // Dynamic peaking filter.
        const py = pc0 * xi + s.pz1;
        s.pz1 = pc1 * xi - pd1 * py + s.pz2;
        s.pz2 = pc2 * xi - pd2 * py;
        o[i] = xi + (py - xi) * mix;
      }
    }
  }

  /* ----------------------------- Sidechain compressor ----------------------------- */
  initSidechain() {
    this.scEnv = 0;
  }
  processSidechain(inputs, outs) {
    const key = inputs[0] || [];
    const audio = inputs[1] || [];
    const oL = outs[0], oR = outs[1];
    const n = oL.length, p = this.p, sr = this.sr;
    const aL = audio[0] || new Float32Array(n), aR = audio[1] || aL;
    const kL = (key.length ? key[0] : aL) || new Float32Array(n), kR = (key.length ? (key[1] || key[0]) : aR) || kL;
    const thr = Math.max(-70, Math.min(0, Number(p.threshold) || -24));
    const ratio = Math.max(1, Number(p.ratio) || 4);
    const atk = 1 - Math.exp(-1 / (Math.max(0.0005, Number(p.attack) || 0.01) * sr));
    const rel = 1 - Math.exp(-1 / (Math.max(0.01, Number(p.release) || 0.15) * sr));
    const makeup = Math.pow(10, Math.max(-24, Math.min(24, Number(p.makeup) || 0)) / 20);
    const mix = Math.max(0, Math.min(1, Number(p.mix)));
    let env = this.scEnv;
    for (let i = 0; i < n; i++) {
      const pk = Math.max(Math.abs(kL[i] || 0), Math.abs(kR[i] || 0));
      env += (pk - env) * (pk > env ? atk : rel);
      const envDb = 20 * Math.log10(env + 1e-8);
      const over = Math.max(0, envDb - thr);
      const gr = Math.pow(10, (-over * (1 - 1 / ratio) + Math.max(-24, Math.min(24, Number(p.makeup) || 0))) / 20);
      void makeup;
      const l = aL[i] || 0, r = aR[i] || 0;
      oL[i] = l * (1 - mix) + l * gr * mix;
      oR[i] = r * (1 - mix) + r * gr * mix;
    }
    this.scEnv = env;
  }

  /* ------------------------------------ Dispatch ------------------------------------ */
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    if (out.length < 2) out[1] = new Float32Array(out[0].length);
    const ins = inputs[0] || [];
    const inL = ins[0] || new Float32Array(out[0].length);
    const inR = ins[1] || inL;
    // Kernels read stereo input pairs and write outs[0]/outs[1] directly.
    const outs = [out[0], out[1]];
    const stereoIns = [inL, inR];
    if (this.kind === 'pitch') this.processPitch(stereoIns, outs);
    else if (this.kind === 'bitcrusher') this.processBit(stereoIns, outs);
    else if (this.kind === 'reverser') this.processRev(stereoIns, outs);
    else if (this.kind === 'autowah' || this.kind === 'autofilter') this.processFilter(stereoIns, outs);
    else if (this.kind === 'expgate') this.processGate(stereoIns, outs);
    else if (this.kind === 'rhythm') this.processRhythm(stereoIns, outs);
    else if (this.kind === 'ducker') {
      const ins2 = [inputs[0] || [], inputs[1] || []];
      this.processDuck(ins2, outs);
    } else if (this.kind === 'transient') this.processTransient(stereoIns, outs);
    else if (this.kind === 'denoiser') this.processDenoise(stereoIns, outs);
    else if (this.kind === 'dyneq') this.processDynEq(stereoIns, outs);
    else if (this.kind === 'sidechain') this.processSidechain([inputs[0] || [], inputs[1] || []], outs);
    else {
      for (let c = 0; c < 2; c++) {
        const src = c === 0 ? inL : inR;
        for (let i = 0; i < src.length; i++) outs[c][i] = src[i];
      }
    }
    return true;
  }
}

registerProcessor('bl-fx', BLFxProcessor);
`;
