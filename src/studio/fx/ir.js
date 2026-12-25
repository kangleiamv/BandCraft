/**
 * Procedural impulse responses for the convolution reverbs / cabinet voicings.
 * Everything is synthesized in JS (no remote IR files) and cached per sample rate,
 * so live playback and offline mixdowns sound identical.
 */

const irCache = new Map();

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Create (or fetch) a stereo AudioBuffer impulse response.
 * opts: { kind: 'room'|'hall'|'chamber'|'plate'|'spring'|'church'|'cab'|'ambience'|'stairwell'|'booth',
 *         brightness: Hz, early: 0..1, preDelay: s, decay: power, seed: extra string }
 */
export function makeIR(ctx, key, seconds, opts = {}) {
  const sr = ctx.sampleRate;
  const ck = `${sr}|${key}`;
  const hit = irCache.get(ck);
  if (hit) return hit;
  const kind = opts.kind || 'hall';
  const secs = Math.max(0.08, Math.min(8, Number(seconds) || 1.5));
  const preDelay = Math.max(0, Math.min(0.12, Number(opts.preDelay) || 0));
  const len = Math.max(64, Math.floor((secs + preDelay) * sr));
  const pre = Math.floor(preDelay * sr);
  const brightness = Math.max(150, Math.min(sr * 0.45, Number(opts.brightness) || 6000));
  const early = opts.early === undefined ? (kind === 'room' ? 0.5 : 0.25) : Math.max(0, Math.min(1, opts.early));
  const decay = Math.max(0.6, Number(opts.decay) || 2.4);
  const buf = ctx.createBuffer(2, len, sr);
  const seed = hashStr(`${ck}|${kind}`);
  const lpCoef = 1 - Math.exp(-2 * Math.PI * brightness / sr);
  const isSpring = kind === 'spring';
  const isPlate = kind === 'plate';
  const isCab = kind === 'cab';

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    const rng = mulberry32(seed + ch * 7919);
    let lp = 0;
    let hp = 0;
    const hpCoef = 1 - Math.exp(-2 * Math.PI * (isPlate ? 260 : 90) / sr);
    if (isCab) {
      // Speaker cabinet impulse: direct spike + a short, quiet resonant tail.
      // Kept at ~unity energy so ConvolverNode(normalize=false) does not change level;
      // the tonal "cabinet" voicing comes from the biquad colour chain in effects.js.
      data[0] = 0.9 + ch * 0.015;
      if (len > 1) data[1] = 0.3 - ch * 0.03;
      const k = 1 - Math.exp(-2 * Math.PI * brightness / sr);
      const tau = Math.max(0.02, secs * 0.34);
      for (let i = 2; i < len; i++) {
        const t = i / sr;
        const n = rng() * 2 - 1;
        lp += k * (n - lp);
        data[i] = lp * 0.045 * Math.exp(-t / tau) * Math.min(1, t / 0.0009);
      }
      continue;
    }
    for (let i = 0; i < len; i++) {
      const tAbs = i / sr;
      if (i < pre) continue;
      const t = tAbs - pre;
      const x = t / secs;
      if (x >= 1) break;
      // envelope: smooth build-up then exponential-like decay
      const build = isPlate ? Math.min(1, t / 0.002 + 0.15) : isSpring ? 1 : Math.min(1, t / (kind === 'hall' || kind === 'church' ? 0.035 : 0.008));
      const env = Math.pow(1 - x, decay) * build * (t < 0.004 ? t / 0.004 : 1);
      let n = rng() * 2 - 1;
      lp += lpCoef * (n - lp);
      n = lp;
      hp += hpCoef * (n - hp);
      n -= hp;
      let v = n * env;
      if (isSpring) {
        // Dispersive spring chirps mixed with a little noise
        v *= 0.25;
        const base = 140 + ch * 11;
        for (let k = 0; k < 5; k++) {
          const f = base + k * 53 + ch * 7;
          const c = 2.5 + k * 1.8;
          v += (0.5 / (k + 1)) * env * Math.sin(2 * Math.PI * (f * t + c * t * t)) * (0.55 + 0.45 * Math.sin(2 * Math.PI * (5 + k * 2.2) * t + k));
        }
      }
      data[i] = v;
    }
    // Sparse early reflections (alternating polarity, decorrelated between channels)
    if (early > 0.001 && !isCab) {
      const taps = [0.007, 0.013, 0.019, 0.029, 0.041, 0.057, 0.073, 0.097];
      const spread = kind === 'room' || kind === 'chamber' || kind === 'booth' ? 1 : 1.6;
      for (let k = 0; k < taps.length; k++) {
        const idx = pre + Math.floor(taps[k] * spread * (1 + ch * 0.07) * sr);
        if (idx >= len) continue;
        const amp = early * 0.5 * Math.pow(0.74, k) * ((k + ch) % 2 ? -1 : 1);
        data[idx] += amp;
        if (idx + 1 < len) data[idx + 1] += amp * 0.35;
      }
    }
    // Gentle fade-out at the very end to avoid end clicks
    const fade = Math.min(len - 1, Math.floor(0.02 * sr));
    for (let i = 0; i < fade; i++) data[len - 1 - i] *= i / fade;
  }
  // Frame the IR so peak is ~0.9 (ConvolverNode normalize=true then evens things out).
  let peak = 0.0001;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) { const a = d[i] < 0 ? -d[i] : d[i]; if (a > peak) peak = a; }
  }
  const norm = 0.9 / peak;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] *= norm;
  }
  irCache.set(ck, buf);
  return buf;
}
