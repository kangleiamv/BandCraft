/**
 * Honeydew AudioWorklet module (combined into the effects worklet Blob).
 *
 * The kernel sources live in ./hd/*.js as String.raw parts so they can be
 * concatenated with the native effects worklet into one module. The processor
 * below owns one kernel state per node, accepts full parameter-array
 * replacements and tempo updates, and feeds zero blocks when the node has no
 * connected input so delay/reverb tails can ring out.
 */
import { HD_PRIMITIVES_SRC } from './hd/primitives.js';
import { HD_KERNELS1_SRC } from './hd/kernels1.js';
import { HD_KERNELS2_SRC } from './hd/kernels2.js';
import { HD_KERNELS3_SRC } from './hd/kernels3.js';
import { HD_KERNELS4_SRC } from './hd/kernels4.js';
import { HD_KERNELS5_SRC } from './hd/kernels5.js';
import { HD_KERNELS6_SRC } from './hd/kernels6.js';

/** Live DSP kernels implemented by HDFxProcessor (39 effects). */
export const HD_WORKLET_KINDS = [
  'hdEqualizer', 'hdGraphicEq', 'hdTunedEq', 'hdFilter', 'hdLeveller', 'hdCompressor',
  'hdDistortion', 'hdLimiterLegacy', 'hdLimiter', 'hdAutoduckLegacy', 'hdAutoduck',
  'hdTremolo', 'hdChorus', 'hdPhaser', 'hdStereoizer', 'hdSpacer', 'hdGate', 'hdTapeDelay',
  'hdFlanger', 'hdWowFlutter', 'hdTranceDelay', 'hdReverbLegacy', 'hdReverb', 'hdReverb2',
  'hdMultiFx', 'hdMultibandCompressor', 'hdCombFilter', 'hdWaveshaper', 'hdTapeStop',
  'hdSpreader', 'hdDeEsser', 'hdDenoise', 'hdDynamicEq', 'hdHalfTime', 'hdModulator',
  'hdPitcher', 'hdPitcher2', 'hdLemonReverb', 'hdLemonLimiter',
];

const HD_PROCESSOR_SRC = String.raw`
class HDFxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const po = (options && options.processorOptions) || {};
    this.kind = po.kind;
    this.bpm = Number.isFinite(Number(po.bpm)) && Number(po.bpm) > 0 ? Number(po.bpm) : 120;
    this.p = Array.isArray(po.params) ? po.params.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)) : [];
    this.def = HD_LIB[this.kind] || null;
    this.st = null;
    this.dead = false;
    this.tmpL = null;
    this.tmpR = null;
    try {
      if (this.def && typeof this.def.make === 'function') {
        this.st = this.def.make(this.p, sampleRate, this.bpm);
      }
    } catch (err) {
      this.st = null;
      this.def = null;
    }
    this.port.onmessage = (ev) => {
      const msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'dispose') { this.dead = true; this.st = null; return; }
      if (msg.type === 'params' && Array.isArray(msg.params)) {
        this.p = msg.params.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
      } else if (msg.type === 'bpm') {
        const b = Number(msg.bpm);
        if (Number.isFinite(b) && b > 0) this.bpm = b;
      }
    };
  }
  process(inputs, outputs) {
    if (this.dead) return false;
    const out = outputs && outputs[0];
    if (!out || !out.length) return true;
    const out0 = out[0];
    const n = out0.length;
    const monoOut = out.length < 2;
    if (monoOut) {
      if (!this.tmpL || this.tmpL.length !== n) { this.tmpL = new Float32Array(n); this.tmpR = new Float32Array(n); }
    }
    const outL = monoOut ? this.tmpL : out0;
    const outR = monoOut ? this.tmpR : out[1];
    const input = inputs && inputs[0];
    const inL = input && input.length > 0 ? input[0] : null;
    const inR = input && input.length > 1 ? input[1] : inL;
    if (!inL) {
      const zero = n === 128 ? HD_ZERO_BLOCK : new Float32Array(n);
      outL.fill(0); outR.fill(0);
      if (this.st && this.def) {
        try { this.def.run(this.st, this.p, sampleRate, this.bpm, zero, zero, outL, outR, n); }
        catch (err) { outL.fill(0); outR.fill(0); }
      }
      if (monoOut) out0.set(outL);
      return true;
    }
    const R = inR || inL;
    if (!this.st || !this.def) {
      outL.set(inL); outR.set(R);
      if (monoOut) out0.set(outL);
      return true;
    }
    try {
      this.def.run(this.st, this.p, sampleRate, this.bpm, inL, R, outL, outR, n);
    } catch (err) {
      outL.set(inL); outR.set(R);
    }
    if (monoOut) out0.set(outL);
    return true;
  }
}
registerProcessor('hd-fx', HDFxProcessor);
`;

export const HD_WORKLET_SRC = [
  HD_PRIMITIVES_SRC, HD_KERNELS1_SRC, HD_KERNELS2_SRC, HD_KERNELS3_SRC,
  HD_KERNELS4_SRC, HD_KERNELS5_SRC, HD_KERNELS6_SRC,
].join('\n') + HD_PROCESSOR_SRC;
