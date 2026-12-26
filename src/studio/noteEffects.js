/**
 * Honeydew note effects — Note Echo, Transpose, Randomizer, Scale and Arpeggiator.
 *
 * Note effects transform the MIDI note list of a track before the instrument
 * scheduler renders it, both for live playback and offline mixdown. The audio
 * chain builders for these slugs are unity pass-throughs.
 */
export const NOTE_EFFECT_SLUGS = ['hdNoteEcho', 'hdTranspose', 'hdRandomizer', 'hdScale', 'hdArpeggiator'];
export const isNoteEffect = (slug) => NOTE_EFFECT_SLUGS.includes(slug);

const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SCALES = {
  'major': [0, 2, 4, 5, 7, 9, 11], 'major-bebop': [0, 2, 4, 5, 7, 9, 10, 11],
  'major-bulgarian': [0, 2, 4, 7, 8, 9, 11], 'major-pentatonic': [0, 2, 4, 7, 9],
  'major-persian': [0, 1, 4, 5, 6, 8, 11], 'major-polymode': [0, 2, 4, 5, 7, 9, 10, 11],
  'lydian': [0, 2, 4, 6, 7, 9, 11], 'mixolydian': [0, 2, 4, 5, 7, 9, 10],
  'phrygian-dominant': [0, 1, 4, 5, 7, 8, 10], 'minor-harmonic': [0, 2, 3, 5, 7, 8, 11],
  'minor-hungarian': [0, 2, 3, 6, 7, 8, 11], 'minor-melodic': [0, 2, 3, 5, 7, 9, 11],
  'minor-natural': [0, 2, 3, 5, 7, 8, 10], 'minor-neapolitan': [0, 1, 3, 5, 7, 8, 10],
  'minor-pentatonic': [0, 3, 5, 7, 10], 'minor-polymode': [0, 2, 3, 5, 7, 8, 10, 11],
  'minor-romanian': [0, 2, 3, 6, 7, 9, 10], 'dorian': [0, 2, 3, 5, 7, 9, 10],
  'phrygian': [0, 1, 3, 5, 7, 8, 10], 'locrian': [0, 1, 3, 5, 6, 8, 10],
  'chromatic': [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'arabic': [0, 2, 4, 5, 6, 8, 10],
  'blues': [0, 3, 5, 6, 7, 10], 'diminished': [0, 2, 3, 5, 6, 8, 9, 11],
  'dominant-bebop': [0, 2, 4, 5, 7, 9, 10, 11], 'egyptian': [0, 2, 5, 7, 10],
  'enigmatic': [0, 1, 4, 6, 8, 10, 11], 'hirajoshi': [0, 2, 3, 7, 8], 'iwato': [0, 1, 5, 6, 10],
  'japanese-insen': [0, 1, 5, 7, 10], 'locrian-super': [0, 2, 3, 5, 6, 8, 10],
  'neapolitan': [0, 1, 3, 5, 7, 8, 10], 'whole-tone': [0, 2, 4, 6, 8, 10],
};
const ARP_PATTERNS = [
  'as-played', 'chord', 'up', 'down', 'up-down', 'down-up', 'outward', 'inward', 'anchor', 'bass-up',
  'bass-up-down', 'treble-down', 'treble-down-up', 'jump-up', 'jump-down', 'jump-up-down', 'supersaw',
  'cascade-up', 'cascade-down', 'cascade-up-down', 'random', 'rand-no-repeat', 'random-once', 'random-walk',
];
const RHYTHMS = [
  'x.', 'x.x', 'x..x', 'x.xx', 'x.x.x', 'x..x.x', 'x..xx.', 'x.x.xx', 'x..x.x.', 'x..x.xx',
  'x..xx.x', 'x.x.x.x', 'x.xx.xx', 'x...x.xx', 'x...xx.x', 'x..x..x.', 'x..x.xx.', 'x..x.xxx',
  'x..xx.x.', 'x.x.x.xx', 'x.x.xx.x',
];
const ARP_RATES = { '1/16': 0.25, '1/12': 1 / 3, '1/8': 0.5, '1/6': 2 / 3, '1/4': 1, '1/3': 4 / 3, '1/2': 2, '1': 4 };
const ARP_MULTS = {
  x1: 1, 'x1/8': 0.125, 'x1/6': 1 / 6, 'x1/4': 0.25, 'x1/3': 1 / 3, 'x1/2': 0.5, 'x2/3': 2 / 3,
  'x3/2': 1.5, x2: 2, x3: 3, x4: 4, x5: 5, x6: 6, x7: 7, x8: 8,
};

function hashSeed(...parts) {
  let h = 2166136261 >>> 0;
  for (const part of parts) {
    const str = String(part);
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  }
  return h || 1;
}
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const secToBeat = (sec, bpm) => (sec * bpm) / 60;
const beatToSec = (beat, bpm) => (beat * 60) / bpm;
const noteVel = (n) => clamp(Number(n.velocity) || 96, 1, 127);

function transposeEffect(notes, p) {
  const shift = Math.round(Number(p.octave) || 0) * 12 + Math.round(Number(p.semitone) || 0);
  return notes.map((n) => ({ ...n, midi: n.midi + shift })).filter((n) => n.midi >= 0 && n.midi <= 127);
}

function randomizerEffect(notes, p, bpm) {
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const range = Math.max(0, Math.round(num(p.pitch, 0)));
  const velAmt = clamp(num(p.velocity, 0) / 100, 0, 1);
  const panAmt = clamp(num(p.pan, 0) / 100, 0, 1);
  const gate = clamp(num(p.gate, 100) / 100, 0, 1);
  const timeAmt = clamp(num(p.time, 0) / 100, 0, 1);
  const shift = clamp(num(p.shift, 0) / 100, -1, 1);
  const out = [];
  notes.forEach((n, i) => {
    const rnd = mulberry(hashSeed('rnd', n.midi, n.start, i));
    const pitch = clamp(Math.round(n.midi + Math.round((rnd() * 2 - 1) * range)), 0, 127);
    const vel = clamp(Math.round(noteVel(n) * (1 + (rnd() * 2 - 1) * velAmt)), 1, 127);
    const plays = rnd() < gate;
    const basePan = Number.isFinite(Number(n.pan)) ? Number(n.pan) : 0.5;
    const pan = clamp(basePan + (rnd() * 2 - 1) * panAmt, 0, 1);
    let start = Math.max(0, Number(n.start) || 0);
    const duration = Math.max(0.02, Number(n.duration) || 0.25);
    // Time is drawn after the other parameters, and not at all at Time 0.
    if (timeAmt > 0) {
      const b = 2 * shift - 1;
      const lo = -1 + Math.max(0, b);
      const hi = 1 + Math.min(0, b);
      const farSec = beatToSec(timeAmt * 0.25, bpm);
      const offset = Math.max(-start, farSec * (lo + rnd() * (hi - lo)));
      start += offset;
    }
    if (plays) out.push({ ...n, midi: pitch, velocity: vel, start, duration, pan });
  });
  return out;
}

function echoEffect(notes, p, bpm, clipDur) {
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const reps = Math.max(0, Math.min(32, Math.round(num(p.repetitions, 8))));
  if (!reps) return notes.map((n) => ({ ...n }));
  const syncItems = { '1/8': 0.125, '1/4': 0.25, '3/8': 0.375, '1/2': 0.5, '3/4': 0.75, '1': 1, '2': 2, '3': 3, '4': 4, '8': 8 };
  const beats = p.sync !== false
    ? (syncItems[p.delaySync] ?? 0.125)
    : clamp(num(p.delay, 0.5), 1 / 32, 8);
  const delaySec = beatToSec(beats, bpm);
  const pitchOffset = Math.round(num(p.pitchOffset, 0));
  const pitchDrift = Math.round(num(p.pitch, 0));
  const velOffset = num(p.velOffset, 0) / 100;
  const velDrift = 1 + num(p.velocity, 0) / 100;
  const timeMult = clamp(1 + num(p.timeDrift, 0) / 100, 0.7, 1.3);
  // Raw Length Drift: 0.5 is unchanged, 0 is -50 %, 1 is +100 %.
  const ldRaw = clamp((num(p.lengthDrift, 0) + 50) / 150, 0, 1);
  const lenMult = ldRaw <= 0.5 ? ldRaw + 0.5 : 2 * ldRaw;
  const delayRand = clamp(num(p.delayRand, 0) / 100, 0, 1);
  const panOffset = num(p.panOffset, 0);
  const panDrift = num(p.panDrift, 0) / 100;
  const ping = Boolean(p.pingPong);
  // Input-key collision table: a repeat of the same key that falls while an input note
  // is held, or within a frame of its note-on, is suppressed (as in Honeydew).
  const byKey = new Map();
  for (const n of notes) {
    const k = Math.round(Number(n.midi) || 0);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push({ start: Math.max(0, Number(n.start) || 0), end: Math.max(0, Number(n.start) || 0) + Math.max(0.02, Number(n.duration) || 0.25) });
  }
  const collides = (key, start) => {
    const list = byKey.get(key);
    if (!list) return false;
    const eps = 1 / 48000;
    for (const sp of list) {
      if (Math.abs(sp.start - start) <= eps * 1.5 || (sp.start < start && sp.end > start)) return true;
    }
    return false;
  };
  const out = [];
  notes.forEach((n, idx) => {
    const srcStart = Math.max(0, num(n.start, 0));
    const srcDur = Math.max(0.02, num(n.duration, 0.25));
    out.push({ ...n, start: srcStart, duration: srcDur });
    const rnd = mulberry(hashSeed('echo', n.midi, srcStart, idx));
    const basePan = Number.isFinite(Number(n.pan)) ? Number(n.pan) : 0.5;
    let key = clamp(Math.round(Number(n.midi) || 0) + pitchOffset, 0, 127);
    let velocity = clamp(noteVel(n) / 127 + velOffset, 0, 1);
    let pan = clamp(2 * basePan - 1 + panOffset, -1, 1);
    let gapSec = delaySec;
    let prevLen = srcDur;
    let t = srcStart + delaySec;
    for (let k = 1; k <= reps; k++) {
      if (clipDur && t >= clipDur - 1e-6) break;
      key = clamp(key + pitchDrift, 0, 127);
      velocity = clamp(velocity * velDrift, 0, 1);
      if (k > 1) pan = clamp(pan + panDrift, -1, 1);
      const prev = k === 1 ? (srcStart + srcDur > t ? gapSec : srcDur) : prevLen;
      const tickSec = 0.46875 / bpm;
      let length = Math.floor(lenMult * prev * 48000 + 0.5) / 48000;
      const last = k === reps || velocity <= 1 / 127 || length < tickSec;
      let nextGap = 0;
      if (!last) {
        let g = Math.pow(timeMult, k + 1) * delaySec;
        if (delayRand > 0) g *= Math.max(0, 1 + (rnd() * 2 - 1) * delayRand);
        nextGap = g;
        const nextTick = 1 / 48000;
        length = Math.min(length, Math.max(nextTick, g - nextTick));
      }
      if (!collides(key, t) && velocity > 0) {
        const emitted = ping && k % 2 === 0 ? -pan : pan;
        const start = Math.max(0, t);
        const end = Math.min(clipDur || Infinity, start + length);
        if (end > start + 1e-5) {
          out.push({
            ...n, midi: key, velocity: clamp(Math.round(velocity * 127), 1, 127),
            start, duration: Math.max(0.01, end - start), pan: clamp((emitted + 1) / 2, 0, 1),
          });
        }
      }
      prevLen = length;
      if (last) break;
      t += nextGap;
    }
  });
  return out.sort((a, b) => (a.start - b.start) || (a.midi - b.midi));
}

function scaleAllowed(p) {
  if (p.scale === 'custom') return KEYS.map((k) => Boolean(p[`note${k.replace('#', 'Sharp')}`]));
  const intervals = SCALES[p.scale] || SCALES.major;
  const key = Math.max(0, KEYS.indexOf(p.key || 'C'));
  const mask = Array(12).fill(false);
  for (const i of intervals) mask[(i + key) % 12] = true;
  return mask;
}
function scaleEffect(notes, p) {
  const mask = scaleAllowed(p);
  if (!mask.some(Boolean)) return [];
  const allowed = (pitch) => Boolean(mask[((pitch % 12) + 12) % 12]);
  const snap = p.snap !== false;
  const out = [];
  for (const n of notes) {
    const midi = Math.round(Number(n.midi));
    if (allowed(midi)) { out.push({ ...n }); continue; }
    if (!snap) continue;
    let found = false;
    for (let d = 1; d <= 127 && !found; d++) {
      for (const pitch of [midi - d, midi + d]) {
        if (pitch >= 0 && pitch <= 127 && allowed(pitch)) { out.push({ ...n, midi: pitch }); found = true; break; }
      }
    }
  }
  return out;
}

function cascadeSeq(asc, up, includeFirst) {
  const len = asc.length;
  const seq = [];
  if (!len) return seq;
  let idx = up ? 0 : len - 1;
  const deltas = up ? [1, 1, -1] : [-1, -1, 1];
  if (includeFirst) seq.push(asc[idx]);
  let phase = 0;
  for (let guard = 0; guard < len * 4; guard++) {
    idx += deltas[phase];
    if (idx < 0 || idx >= len) break;
    seq.push(asc[idx]);
    phase = (phase + 1) % 3;
  }
  return seq;
}

function arpPitchList(notes, mode, range, shift, startNote, rhythm, rotate, rand) {
  const base = notes.map((n) => n.midi).sort((a, b) => a - b);
  if (!base.length) return [];
  const expanded = [];
  for (let oct = 0; oct < Math.max(1, range); oct++) for (const p of base) expanded.push(clamp(p + oct * 12 + shift, 0, 127));
  let seq = [];
  const asc = expanded.slice(), desc = expanded.slice().reverse();
  const len = expanded.length;
  const randomMode = mode === 'random' || mode === 'rand-no-repeat' || mode === 'random-once' || mode === 'random-walk';
  switch (mode) {
    case 'as-played': seq = asc.slice(); break;
    case 'chord': seq = [null]; break;
    case 'up': seq = asc.slice(); break;
    case 'down': seq = desc.slice(); break;
    case 'up-down': seq = len <= 1 ? asc.slice() : asc.concat(asc.slice(1, -1).reverse()); break;
    case 'down-up': seq = len <= 1 ? desc.slice() : desc.concat(desc.slice(1, -1).reverse()); break;
    case 'outward': {
      let left = Math.floor((len - 1) / 2), right = Math.floor(len / 2);
      while (left >= 0 || right < len) {
        if (left >= 0) seq.push(asc[left--]);
        if (right < len) seq.push(asc[right++]);
      }
      break;
    }
    case 'inward': {
      let lo = 0, hi = len - 1;
      while (lo <= hi) {
        if (lo === hi) { seq.push(asc[lo]); break; }
        seq.push(asc[lo++]);
        if (lo <= hi) seq.push(asc[hi--]);
      }
      break;
    }
    case 'anchor': {
      const k = ((startNote % len) + len) % len;
      const root = expanded[k];
      for (let oct = 0; oct < Math.max(1, range); oct++) seq.push(clamp(root + oct * 12, 0, 127));
      break;
    }
    case 'bass-up': seq = [asc[0], ...asc, ...asc.slice(1)]; break;
    case 'bass-up-down': seq = [asc[0], ...asc, ...desc.slice(1, -1), ...asc.slice(1)]; break;
    case 'treble-down': seq = desc.concat(desc.slice(0, -1)); break;
    case 'treble-down-up': seq = desc.concat(asc.slice(1, -1)); break;
    case 'jump-up': {
      for (let i = 0; i < len; i += 2) seq.push(asc[i]);
      for (let i = 1; i < len; i += 2) seq.push(asc[i]);
      break;
    }
    case 'jump-down': {
      for (let i = len - 1; i >= 0; i -= 2) seq.push(asc[i]);
      for (let i = len - 2; i >= 0; i -= 2) seq.push(asc[i]);
      break;
    }
    case 'jump-up-down': {
      for (let i = 0; i < len; i += 2) seq.push(asc[i]);
      for (let i = 1; i < len; i += 2) seq.push(asc[i]);
      for (let i = len - 1; i >= 0; i -= 2) seq.push(asc[i]);
      for (let i = len - 2; i >= 0; i -= 2) seq.push(asc[i]);
      break;
    }
    case 'supersaw': seq = [...asc, ...asc, ...desc]; break;
    case 'cascade-up': seq = cascadeSeq(asc, true, true); break;
    case 'cascade-down': seq = cascadeSeq(asc, false, true); break;
    case 'cascade-up-down': seq = cascadeSeq(asc, true, true).concat(cascadeSeq(asc, false, false)); break;
    case 'random': case 'rand-no-repeat': case 'random-once': case 'random-walk': {
      const pool = asc.slice();
      const count = mode === 'random-once' ? len : Math.max(len * 2, 8);
      let last = -1;
      for (let i = 0; i < count; i++) {
        if (mode === 'rand-no-repeat' && pool.length > 1) {
          let idx = Math.floor(rand() * pool.length);
          if (pool[idx] === last) idx = (idx + 1) % pool.length;
          last = pool[idx]; seq.push(last);
        } else if (mode === 'random-walk' && seq.length) {
          const cur = asc.indexOf(last); const delta = rand() < 0.5 ? -1 : 1;
          last = asc[clamp(cur + delta, 0, len - 1)]; seq.push(last);
        } else {
          last = pool[Math.floor(rand() * pool.length)]; seq.push(last);
        }
      }
      break;
    }
    default: seq = asc;
  }
  if (!seq.length) seq = [asc[0]];
  // Start note offsets the cycle start (after the mode's ordering, as in Honeydew).
  if (!randomMode && mode !== 'anchor' && seq.length > 1) {
    const k = ((startNote % seq.length) + seq.length) % seq.length;
    if (k) seq = seq.slice(k).concat(seq.slice(0, k));
  }
  const pat = rhythm && rhythm !== 'off' ? RHYTHMS[clamp(parseInt(rhythm.slice(1), 10) - 1, 0, 20)] : null;
  const nSteps = pat ? pat.length : seq.length;
  const rot = Math.round(Number(rotate) || 0);
  if (rot && nSteps > 1) {
    const s = seq.slice();
    for (let i = 0; i < nSteps; i++) {
      const src = ((i + rot) % nSteps + nSteps) % nSteps;
      seq[i] = s[src % s.length];
    }
  }
  const out = [];
  for (let i = 0; i < nSteps; i++) {
    if (pat && pat[i % pat.length] !== 'x') continue;
    const pitch = seq[i % seq.length];
    out.push(pitch == null ? notes.map((n) => n.midi) : [pitch]);
  }
  return out;
}

function arpeggiatorEffect(notes, p, bpm, clipDur, barBeats) {
  const sync = p.sync !== false;
  const stepBeats = sync ? (ARP_RATES[p.rate] ?? 0.5) : null;
  const stepSec = sync ? beatToSec(stepBeats, bpm) : clamp(Number(p.rateMs) || 250, 50, 1000) / 1000;
  const engines = [];
  for (let e = 1; e <= 2; e++) {
    if (!p[`enable${e}`]) continue;
    const multKey = p[`rateMult${e}`] || 'x1';
    const rateMult = ARP_MULTS[multKey] ?? 1;
    engines.push({
      e, arp: p[`arp${e}`] || 'up', gate: clamp((Number(p[`gate${e}`]) || 50) / 100, 0.102, 1),
      range: parseInt(p[`range${e}`] || '1oct', 10) || 1,
      shift: parseInt(p[`octaveShift${e}`] || '0', 10) * 12 || 0,
      start: parseInt(p[`startNote${e}`] || '0', 10) || 0,
      rhythm: p[`rhythm${e}`] || 'off', rotate: Number(p[`rotate${e}`]) || 0,
      repeats: p[`repeats${e}`] === 'inf' || !p[`repeats${e}`] ? Infinity : parseInt(p[`repeats${e}`], 10) || 1,
      retrig: p[`retrig${e}`] || 'off',
      vel: clamp(Number(p[`vel${e}`]) / 100 || 0, -1, 1),
      rateMult,
      stepSec: stepSec / rateMult,
    });
  }
  if (!engines.length) return notes.map((n) => ({ ...n }));
  const out = [];
  const sorted = notes.slice().sort((a, b) => (a.start - b.start) || (a.midi - b.midi));
  if (!sorted.length) return out;
  // Group notes into held chords: notes with the same start form one chord, plus overlapping notes are pooled.
  const groups = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (last && Math.abs((n.start - last.start)) < 0.025) last.notes.push(n);
    else groups.push({ start: n.start, end: (n.start + n.duration), notes: [n] });
  }
  // Merge overlapping groups into held performances.
  const merged = [];
  for (const g of groups) {
    const last = merged[merged.length - 1];
    if (last && g.start < last.end - 0.02) { last.end = Math.max(last.end, g.end); last.notes.push(...g.notes); }
    else merged.push({ ...g, notes: g.notes.slice() });
  }
  const swing = clamp(Number(p.swing) / 100 || 0, 0, 1);
  const swingBeats = p.swingRate === '1/16' ? 0.25 : 0.5;
  merged.forEach((g, gi) => {
    const rnd = mulberry(hashSeed('arp', gi, g.start));
    for (const eng of engines) {
      const list = arpPitchList(g.notes.filter((n) => (n.start + n.duration) > g.start + 0.001), eng.arp, eng.range, eng.shift, eng.start, eng.rhythm, eng.rotate, rnd);
      if (!list.length) continue;
      // Steps run while the chord is held (matching Honeydew's held-key arpeggiator);
      // finite Repeats cap the number of full pattern cycles.
      const heldDur = Math.max(0.02, g.end - g.start);
      const maxSteps = Math.max(1, Math.ceil(heldDur / eng.stepSec - 1e-9));
      let step = 0, produced = 0;
      for (let r = 0; r < eng.repeats && step < maxSteps && produced < 2048; r++) {
        const cycle = Math.max(1, list.length);
        for (let i = 0; i < cycle && step < maxSteps && produced < 2048; i++) {
          const base = g.start + step * eng.stepSec;
          const sw = (step % 2 === 1) ? swing * swingBeats * 60 / bpm * 0.5 : 0;
          const at = base + sw;
          const pitches = list[step % list.length];
          const gateLen = eng.stepSec * eng.gate;
          for (const pitch of pitches) {
            const src = g.notes.find((n) => n.midi === pitch)
              || g.notes.find((n) => ((n.midi % 12) + 12) % 12 === ((pitch % 12) + 12) % 12)
              || g.notes[0];
            let start = at;
            let dur = Math.max(0.02, Math.min(gateLen, Math.max(0.02, g.end - start + gateLen)));
            if (clipDur) { if (start >= clipDur - 0.001) continue; dur = Math.min(dur, Math.max(0.02, clipDur - start)); }
            const vel = clamp(Math.round(noteVel(src) * (1 + eng.vel)), 1, 127);
            out.push({ ...src, midi: clamp(pitch, 0, 127), start, duration: dur, velocity: vel, pan: src.pan });
          }
          produced++;
          step++;
        }
      }
    }
  });
  return out.filter((n) => n.start < (clipDur ? clipDur - 0.001 : Infinity)).slice(0, 4000);
}

/** Apply all active note effects of a track to a list of clip notes. */
export function applyNoteEffects(effects, notes, opts = {}) {
  if (!Array.isArray(notes) || !notes.length || !Array.isArray(effects) || !effects.length) return notes;
  const bpm = clamp(Number(opts.bpm) || 92, 30, 300);
  const clipDur = Number(opts.clipDur) > 0 ? Number(opts.clipDur) : 0;
  const barBeats = 4;
  let list = notes.map((n) => ({
    ...n, midi: Number(n.midi), start: Number(n.start) || 0,
    duration: Math.max(0.02, Number(n.duration) || 0.25), velocity: Number(n.velocity) || 96,
  }));
  for (const fx of effects) {
    if (!fx || fx.bypass || !isNoteEffect(fx.slug)) continue;
    const p = fx.params || {};
    if (fx.slug === 'hdTranspose') list = transposeEffect(list, p);
    else if (fx.slug === 'hdRandomizer') list = randomizerEffect(list, p, bpm);
    else if (fx.slug === 'hdScale') list = scaleEffect(list, p);
    else if (fx.slug === 'hdNoteEcho') list = echoEffect(list, p, bpm, clipDur);
    else if (fx.slug === 'hdArpeggiator') list = arpeggiatorEffect(list, p, bpm, clipDur, barBeats);
  }
  return list;
}

export default applyNoteEffects;
