/**
 * Shared DSP primitives for the Honeydew AudioWorklet kernels. Concatenated
 * with the kernel parts into a single module-scope script (see
 * ../honeydewWorklet.js), so everything declared here is visible to every
 * kernel. Keep this file free of template-literal interpolation and backticks.
 */
export const HD_PRIMITIVES_SRC = String.raw`
const HD_TAU = Math.PI * 2;
const HD_HALF_PI = Math.PI * 0.5;
const HD_LN10 = Math.LN10;
const HD_SILENCE = 1e-30;
const HD_ZERO_BLOCK = new Float32Array(128);
const HD_LIB = {};

function hdClamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function hdFlush(x) { return Math.abs(x) < HD_SILENCE ? 0 : x; }
function hdDb(db) { return Math.pow(10, db * 0.05); }
function hdFrac(x) { return x - Math.trunc(x); }
function hdMod(x, m) { return ((x % m) + m) % m; }
function hdFract(x) { return x - Math.floor(x); }
function hdRoundAway(x) { return x < 0 ? -Math.round(-x) : Math.round(x); }
function hdPow2(n) { let p = 2; while (p < n) p *= 2; return p; }

function hdReadFrac(buffer, writeIndex, delay) {
  const len = buffer.length;
  let position = (writeIndex - delay) % len;
  if (position < 0) position += len;
  let first = Math.trunc(position);
  if (first >= len) first = 0;
  const second = first + 1 >= len ? 0 : first + 1;
  return buffer[first] + (position - first) * (buffer[second] - buffer[first]);
}

function hdWriteRead(buffer, writeIndex, input, delay) {
  const len = buffer.length;
  buffer[writeIndex] = input;
  const whole = Math.trunc(delay);
  const newer = ((writeIndex + len - (whole % len)) % len + len) % len;
  const older = (newer + len - 1) % len;
  return buffer[newer] + (delay - whole) * (buffer[older] - buffer[newer]);
}

function hdSimpleLfo(shape, phase) {
  const ph = phase - Math.floor(phase);
  if (shape === 1) return 2 * ph - 1;
  if (shape === 2) return ph <= 0.5 ? -1 : 1;
  return Math.sin(ph * HD_TAU);
}

/* RBJ-style biquad matching honeydew-rs biquad.rs */
function HDBiquad() {
  this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
  this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
}
HDBiquad.prototype.setParametric = function (response, frequency, bandwidth, gainDb, sr) {
  if (gainDb === 0) {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    return;
  }
  const a = Math.pow(10, gainDb * 0.05);
  const omega = hdClamp(frequency * HD_TAU / sr, 0, 3);
  const sin = Math.sin(omega), cos = Math.cos(omega);
  const arg = sin > 0 ? (0.3465736 * bandwidth * omega / sin) : 0;
  const alpha = Math.sinh(arg);
  const aPlus = a + 1, aMinus = a - 1;
  let b0, b1, b2, a0, a1, a2;
  if (response === 4) {
    b0 = 1 + alpha * a; b1 = -2 * cos; b2 = 1 - alpha * a;
    a0 = 1 + alpha / a; a1 = -2 * cos; a2 = 1 - alpha / a;
  } else {
    const shelf = 2 * Math.sqrt(a) * alpha;
    if (response === 3) {
      b0 = a * (aPlus - aMinus * cos + shelf);
      b1 = 2 * a * (aMinus - aPlus * cos);
      b2 = a * (aPlus - aMinus * cos - shelf);
      a0 = aPlus + aMinus * cos + shelf;
      a1 = -2 * (aMinus + aPlus * cos);
      a2 = aPlus + aMinus * cos - shelf;
    } else {
      b0 = a * (aPlus + aMinus * cos + shelf);
      b1 = -2 * a * (aMinus + aPlus * cos);
      b2 = a * (aPlus + aMinus * cos - shelf);
      a0 = aPlus - aMinus * cos + shelf;
      a1 = 2 * (aMinus - aPlus * cos);
      a2 = aPlus - aMinus * cos - shelf;
    }
  }
  this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
  this.a1 = a1 / a0; this.a2 = a2 / a0;
};
HDBiquad.prototype.setFilter = function (response, frequency, resonance, sr) {
  const omega = Math.min(frequency * HD_TAU / sr, 3);
  const sin = Math.sin(omega), cos = Math.cos(omega);
  let b0, b1, b2, a1, a2;
  if (response === 2 || response === 0) {
    const high = response === 2;
    b0 = (1 + (high ? cos : -cos)) / (sin / resonance + 2);
    b1 = high ? -2 * b0 : 2 * b0;
    b2 = b0;
    a1 = -2 * resonance * cos / (sin + resonance);
    a2 = (resonance - sin) / (sin + resonance);
  } else {
    const alpha = sin / (2 * resonance);
    const den = 1 + alpha;
    b0 = 0.5 * sin / den; b1 = 0; b2 = -b0;
    a1 = -2 * cos / den; a2 = (1 - alpha) / den;
  }
  this.b0 = Math.abs(b0) < 1e-9 ? 0 : b0;
  this.b1 = Math.abs(b1) < 1e-9 ? 0 : b1;
  this.b2 = Math.abs(b2) < 1e-9 ? 0 : b2;
  this.a1 = Math.abs(a1) < 1e-9 ? 0 : a1;
  this.a2 = Math.abs(a2) < 1e-9 ? 0 : a2;
};
HDBiquad.prototype.reset = function () { this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0; };
HDBiquad.prototype.run = function (input) {
  const output = hdFlush(this.b0 * input + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2);
  this.x2 = this.x1; this.x1 = input;
  this.y2 = this.y1; this.y1 = output;
  return output;
};

function hdNewBiquads(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(new HDBiquad());
  return out;
}

/* One-pole smoother used by many kernels */
function hdSmooth(state, target, coeff) { return state + coeff * (target - state); }

/* Parameter lookup helpers: kernel params are plain arrays in Honeydew's own order */
function hdV(p, i, d) {
  const v = p[i];
  return (typeof v === 'number' && isFinite(v)) ? v : d;
}
`;
