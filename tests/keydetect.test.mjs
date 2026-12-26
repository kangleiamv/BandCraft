// Standalone checks for src/studio/keyDetect.js (run: node tests/keydetect.test.mjs).
// The fixtures mirror Honeydew's `analysis::key` unit test: four-harmonic tones
// at 1/h, 44.1 kHz, I–IV–V–I in C and i–iv–V–i in A minor, scales, a bare fifth
// and silence. Run from the project root.
import assert from 'node:assert/strict';
import { detectKey, keyName, KEY_NAMES } from '../src/studio/keyDetect.js';

const RATE = 44100;
const TAU = Math.PI * 2;

/** Concatenated chords (MIDI note arrays), each `secs` long, as Float32 mono samples. */
function play(chords, secs) {
  const n = Math.round(secs * RATE);
  const out = new Float32Array(chords.length * n);
  let off = 0;
  for (const notes of chords) {
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      const fade = Math.min(t * 50, (secs - t) * 50, 1);
      let sum = 0;
      for (const k of notes) {
        const f = 440 * Math.pow(2, (k - 69) / 12);
        for (let h = 1; h <= 4; h++) sum += Math.sin(TAU * f * h * t) / h;
      }
      out[off + i] = 0.1 * fade * sum;
    }
    off += n;
  }
  return out;
}

const key = (buf, opts) => {
  const e = detectKey(buf, RATE, opts);
  return e ? [e.name, e.sure] : null;
};

const C = [[48, 60, 64, 67], [53, 65, 69, 72], [55, 67, 71, 74], [48, 60, 64, 67]];
const AM = [[45, 57, 60, 64], [50, 62, 65, 69], [52, 64, 68, 71], [45, 57, 60, 64]];
const scale = (up) => {
  const notes = [...up, ...[...up].reverse().slice(1)];
  return notes.map((n) => [n]);
};

let checks = 0;
function eq(actual, expected, msg) {
  assert.deepEqual(actual, expected, msg);
  checks++;
}

let t0 = Date.now();
eq(key(play(C, 1.0)), ['C major', true], 'I IV V I in C → C major, sure');
eq(key(play(AM, 1.0)), ['A minor', true], 'i iv V i in A minor → A minor, sure');
const both = play([...C, ...AM], 1.0);
eq(key(both, { from: 0, to: 4 * RATE }), ['C major', true], 'framed range 1 → C major');
eq(key(both, { from: 4 * RATE }), ['A minor', true], 'framed range 2 → A minor');
eq(key(play(scale([60, 62, 64, 65, 67, 69, 71, 72]), 0.5)), ['C major', true], 'C major scale → C major, sure');
eq(key(play(scale([57, 59, 60, 62, 64, 65, 67, 69]), 0.5)), ['A minor', true], 'A natural minor scale → A minor, sure');
const fifth = detectKey(play([[45, 57, 64]], 2.0), RATE);
eq(Boolean(fifth && fifth.name === 'A major' || fifth?.name === 'A minor'), true, 'bare fifth reads as A major or A minor');
eq(fifth?.sure, false, 'bare fifth is not sure');
eq(fifth?.name, keyName(fifth?.tonic, fifth?.minor), 'name matches tonic/minor');
eq(detectKey(play([[]], 1.0), RATE), null, 'silence has no key');
eq(detectKey([], RATE), null, 'empty channels → null');
eq(detectKey(new Float32Array(1000), RATE), null, 'too-short all-zero buffer → null');

// Stereo averaging equals mono of the mean; a silent right channel halves level but keeps the key.
const mono = play(C, 1.0);
const right = new Float32Array(mono.length);
const st = detectKey([mono, right], RATE);
eq([st?.name, st?.sure], ['C major', true], 'stereo with silent right → C major, sure');
// Frame slicing of a longer buffer.
const sliced = new Float32Array(mono.length + 2 * RATE);
sliced.set(mono, RATE);
eq(detectKey(sliced.subarray(0, RATE), RATE), null, 'leading silence only → null');
eq(key(sliced, { from: RATE, to: RATE + mono.length }), ['C major', true], 'offset slice → C major, sure');
eq(KEY_NAMES.length, 12, '12 pitch-class names');
// Confidence sanity.
const c = detectKey(mono, RATE);
assert.ok(c.confidence > 0.7 && c.confidence <= 1, 'confidence in (0.7, 1]');
assert.ok(c.other.name !== c.name && c.secondConfidence <= c.confidence);
checks += 2;

console.log(`✅ key detection tests passed: ${checks} checks (${Date.now() - t0} ms)`);
