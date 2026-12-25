/**
 * Pitch / tuning helpers: YIN-style monophonic pitch detection for the
 * chromatic tuner, note naming & cents, and a compact log-spaced spectrum for
 * the offline EQ analyser.
 */
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function freqToMidi(freq) {
  const f = Number(freq);
  if (!(f > 0)) return null;
  return 69 + 12 * Math.log2(f / 440);
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (Number(midi) - 69) / 12);
}

export function noteLabelFromMidi(midi) {
  const n = Math.round(Number(midi) || 0);
  return `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}

/** Note name + cents deviation for a frequency (A4 = 440 Hz). */
export function tuneInfoFromFreq(freq) {
  const m = freqToMidi(freq);
  if (m == null) return null;
  const nearest = Math.round(m);
  return {
    freq,
    midi: nearest,
    exactMidi: m,
    cents: Math.round((m - nearest) * 100),
    note: NOTE_NAMES[((nearest % 12) + 12) % 12],
    label: noteLabelFromMidi(nearest),
    octave: Math.floor(nearest / 12) - 1,
    inTune: Math.abs(m - nearest) * 100 <= 5,
  };
}

/**
 * YIN pitch detector. `mono` is a Float32Array. Returns { freq, confidence, … }
 * or null when no stable pitch is found.
 */
export function detectPitch(mono, sampleRate, { minFreq = 55, maxFreq = 1600, threshold = 0.16 } = {}) {
  if (!mono || mono.length < 256) return null;
  const sr = Math.max(4000, Number(sampleRate) || 44100);
  const maxTau = Math.min(Math.floor(sr / minFreq), Math.floor(mono.length / 2));
  const minTau = Math.max(2, Math.floor(sr / maxFreq));
  if (maxTau <= minTau + 2) return null;
  const window = Math.min(mono.length - maxTau, Math.max(1024, Math.floor(sr * 0.04)));
  if (window < 64) return null;
  const len = window + maxTau;
  const diff = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    const end = window;
    for (let i = 0; i < end; i += 2) {
      const d = mono[i] - mono[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }
  // Cumulative mean normalized difference.
  const cmnd = new Float32Array(maxTau + 1);
  let running = 0;
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += diff[tau];
    cmnd[tau] = running > 0 ? diff[tau] * tau / running : 1;
  }
  let tauEst = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= maxTau && cmnd[tau + 1] < cmnd[tau]) tau += 1;
      tauEst = tau;
      break;
    }
  }
  if (tauEst < 0) {
    // No dip under the threshold: pick the global minimum if it is still reasonable.
    let bestTau = minTau; let best = 1;
    for (let tau = minTau; tau <= maxTau; tau++) if (cmnd[tau] < best) { best = cmnd[tau]; bestTau = tau; }
    if (best > 0.5) return null;
    tauEst = bestTau;
  }
  // Parabolic interpolation.
  let betterTau = tauEst;
  if (tauEst > 1 && tauEst < maxTau) {
    const s0 = cmnd[tauEst - 1]; const s1 = cmnd[tauEst]; const s2 = cmnd[tauEst + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) betterTau = tauEst + (s2 - s0) / denom;
  }
  const freq = sr / betterTau;
  if (!(freq >= minFreq * 0.9 && freq <= maxFreq * 1.1)) return null;
  return { freq: Math.round(freq * 100) / 100, confidence: Math.max(0, Math.min(1, 1 - cmnd[tauEst])), tau: betterTau };
}

function goertzelDb(mono, sr, start, len, freq) {
  const w = (2 * Math.PI * freq) / sr;
  const coeff = 2 * Math.cos(w);
  let s0 = 0; let s1 = 0; let s2 = 0;
  for (let i = 0; i < len; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1));
    s0 = mono[start + i] * win + coeff * s1 - s2;
    s2 = s1; s1 = s0;
  }
  const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  return power;
}

/**
 * Log-spaced magnitude spectrum (dBFS-ish, normalised to -96..0) using a
 * windowed Goertzel bank across the audio range.
 */
export function spectrumBands(channels, sampleRate, { bands = 64, fMin = 30, fMax = 18000, frame = 2048, atTime = null } = {}) {
  const src = Array.isArray(channels) && channels.length ? channels : [channels];
  const sr = Math.max(4000, Number(sampleRate) || 44100);
  const len0 = src[0]?.length || 0;
  if (!len0) return { freqs: [], db: [], peakDb: -96, peakFreq: 0 };
  const n = Math.min(frame, len0);
  const start = atTime == null ? Math.max(0, Math.floor((len0 - n) / 2)) : Math.max(0, Math.min(len0 - n, Math.floor(atTime * sr)));
  const mono = new Float32Array(n);
  const chCount = src.length;
  for (const d of src) for (let i = 0; i < n; i++) mono[i] = (mono[i] || 0) + (d[start + i] || 0) / chCount;
  const freqs = []; const db = [];
  let peakDb = -96; let peakFreq = 0;
  const norm = 2 / (n * 0.5);
  for (let b = 0; b < bands; b++) {
    const f = fMin * Math.pow(fMax / fMin, b / Math.max(1, bands - 1));
    const power = goertzelDb(mono, sr, 0, n, f);
    const amp = Math.sqrt(power) * norm;
    const d = Math.max(-96, Math.min(0, 20 * Math.log10(amp + 1e-9)));
    freqs.push(Math.round(f));
    db.push(Math.round(d * 100) / 100);
    if (d > peakDb) { peakDb = d; peakFreq = Math.round(f); }
  }
  return { freqs, db, peakDb, peakFreq };
}

/** Downsample a signal into waveform points for a scope display. */
export function scopePoints(mono, points = 128) {
  const n = Math.max(8, Math.floor(points));
  const out = new Float32Array(n);
  if (!mono || !mono.length) return out;
  const block = Math.floor(mono.length / n);
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (let j = 0; j < block; j++) {
      const v = mono[i * block + j] || 0;
      if (Math.abs(v) > Math.abs(peak)) peak = v;
    }
    out[i] = peak;
  }
  return out;
}
