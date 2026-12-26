/**
 * Standard MIDI File (SMF) reader/writer — format 1 export, format 0/1 import.
 * Uses the document tempo map so imported MIDI lands on the project's grid.
 */
import { uid } from './model.js';
import { normalizeTimeSignature } from './tempo.js';

const enc = new TextEncoder();

function writeVarLen(out, value) {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) { bytes.unshift((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(...bytes);
}

function readVarLen(bytes, pos) {
  let value = 0; let p = pos;
  for (let i = 0; i < 4; i++) {
    if (p >= bytes.length) return { value, next: p };
    const b = bytes[p++];
    value = (value << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return { value, next: p };
}

function textEvent(type, text) {
  const bytes = Array.from(enc.encode(String(text || '')).slice(0, 120));
  return [0xff, type, bytes.length, ...bytes];
}

/** Build a format-1 MIDI file from tracks [{ name, channel, notes:[{midi,start,duration,velocity}] }]. */
export function encodeMidi({ tracks = [], bpm = 120, timeSignature = { num: 4, den: 4 }, ppq = 480, name = 'BandCraft' } = {}) {
  const division = Math.max(24, Math.min(960, Math.round(ppq)));
  const secPerQuarter = 60 / (Number(bpm) || 120);
  const secToTick = (s) => Math.max(0, Math.round((Number(s) || 0) * division / secPerQuarter));
  const events = []; // { tick, order, data[] }
  const add = (tick, order, data) => events.push({ tick: Math.max(0, Math.round(tick)), order, data });

  // Tempo + time signature + track name meta track.
  const usPerQuarter = Math.round(60000000 / Math.max(20, Number(bpm) || 120));
  const nameBytes = Array.from(enc.encode((name || 'BandCraft').slice(0, 40))).slice(0, 127);
  add(0, 0, [0xff, 0x03, nameBytes.length, ...nameBytes]);
  add(0, 1, [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff]);
  const sig = normalizeTimeSignature(timeSignature);
  add(0, 2, [0xff, 0x58, 0x04, sig.num, Math.round(Math.log2(sig.den)), 24, 8]);
  add(0, 3, [0xff, 0x2f, 0x00]);

  const midiTracks = [events];
  for (const tr of tracks) {
    const ev = [];
    const add2 = (tick, order, data) => ev.push({ tick: Math.max(0, Math.round(tick)), order, data });
    const ch = Math.max(0, Math.min(15, Math.round(Number(tr.channel) || 0)));
    if (tr.name) add2(0, 0, [0xff, 0x03, ...(() => { const b = Array.from(enc.encode(String(tr.name).slice(0, 40))); return [b.length, ...b]; })()]);
    let seq = 10;
    for (const n of tr.notes || []) {
      const midi = Math.max(0, Math.min(127, Math.round(Number(n.midi) || 60)));
      const start = secToTick(n.start);
      const durTicks = Math.max(1, secToTick((Number(n.start) || 0) + (Number(n.duration) || 0.1)) - start);
      const vel = Math.max(1, Math.min(127, Math.round(Number(n.velocity) || 96)));
      add2(start, seq++, [0x90 | ch, midi, vel]);
      add2(start + durTicks, seq++, [0x80 | ch, midi, 0]);
    }
    add2(secToTick((tr.notes || []).reduce((m, n) => Math.max(m, (Number(n.start) || 0) + (Number(n.duration) || 0)), 0)) + 2, 999999, [0xff, 0x2f, 0x00]);
    midiTracks.push(ev);
  }

  const out = [];
  out.push(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (midiTracks.length >> 8) & 0xff, midiTracks.length & 0xff, (division >> 8) & 0xff, division & 0xff);
  for (const ev of midiTracks) {
    ev.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const body = [];
    let prevTick = 0;
    for (const e of ev) {
      writeVarLen(body, e.tick - prevTick);
      prevTick = e.tick;
      body.push(...e.data);
    }
    out.push(0x4d, 0x54, 0x72, 0x6b, (body.length >>> 24) & 0xff, (body.length >>> 16) & 0xff, (body.length >>> 8) & 0xff, body.length & 0xff, ...body);
  }
  return new Uint8Array(out);
}

/**
 * Parse a standard MIDI file. Returns { format, ppq, bpm, timeSignature,
 * tracks: [{ name, channel, notes: [{ id, midi, start, duration, velocity }] }] }.
 * Note times are seconds, converted using tempo meta events (or `fallbackBpm`).
 */
export function parseMidi(input, { fallbackBpm = 120 } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 14 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'MThd') throw new Error('Not a MIDI file.');
  const headerLen = view.getUint32(4, false);
  const format = view.getUint16(8, false);
  const ntrks = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  if (division & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported.');
  const ppq = Math.max(1, division);
  let pos = 8 + headerLen;
  const rawTracks = [];
  const tempos = [{ tick: 0, us: Math.round(60000000 / (Number(fallbackBpm) || 120)) }];
  let sig = { num: 4, den: 4 };
  let name = '';
  for (let ti = 0; ti < ntrks && pos + 8 <= bytes.length; ti++) {
    if (String.fromCharCode(...bytes.subarray(pos, pos + 4)) !== 'MTrk') break;
    const len = view.getUint32(pos + 4, false);
    const end = Math.min(bytes.length, pos + 8 + len);
    let p = pos + 8;
    let tick = 0; let running = 0;
    const notes = [];
    const active = new Map();
    let trackName = '';
    while (p < end) {
      const vl = readVarLen(bytes, p); p = vl.next; tick += vl.value;
      if (p >= end) break;
      let status = bytes[p];
      if (status < 0x80) { status = running; } else { p += 1; running = status; }
      if (status === 0xff) {
        const type = bytes[p++];
        const vl2 = readVarLen(bytes, p); p = vl2.next;
        const data = bytes.subarray(p, Math.min(end, p + vl2.value));
        p += vl2.value;
        if (type === 0x03) trackName = new TextDecoder().decode(data);
        else if (type === 0x51 && data.length >= 3) tempos.push({ tick, us: Math.max(1000, (data[0] << 16) | (data[1] << 8) | data[2]) });
        else if (type === 0x58 && data.length >= 2) sig = { num: Math.max(1, data[0]), den: 1 << Math.min(6, data[1]) };
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const vl2 = readVarLen(bytes, p); p = vl2.next + vl2.value;
        continue;
      }
      const type = status & 0xf0; const ch = status & 0x0f;
      const d1 = bytes[p++] ?? 0;
      if (type === 0x90 || type === 0x80 || type === 0xa0 || type === 0xb0 || type === 0xe0) {
        const d2 = bytes[p++] ?? 0;
        if (type === 0x90 && d2 > 0) {
          const key = `${ch}:${d1}`;
          const list = active.get(key) || [];
          list.push({ tick, velocity: d2 });
          active.set(key, list);
        } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
          const key = `${ch}:${d1}`;
          const list = active.get(key);
          if (list && list.length) {
            const on = list.shift();
            notes.push({ startTick: on.tick, endTick: tick, midi: d1, velocity: on.velocity, channel: ch });
          }
        }
      } else if (type === 0xc0 || type === 0xd0) {
        // one data byte (already consumed d1)
      }
    }
    rawTracks.push({ name: trackName, channel: 0, rawNotes: notes });
    pos = end;
  }
  tempos.sort((a, b) => a.tick - b.tick);
  // A tempo event in the file at tick 0 overrides the fallback (keep the latest one).
  for (let i = tempos.length - 1; i > 0; i--) {
    if (tempos[i].tick === tempos[i - 1].tick) tempos.splice(i - 1, 1);
  }
  // tick → seconds (handles tempo changes)
  const tickToSec = (tick) => {
    let sec = 0; let prevTick = 0; let us = tempos[0].us;
    for (let i = 0; i < tempos.length; i++) {
      const t = tempos[i];
      if (t.tick > prevTick) {
        if (tick <= t.tick) { sec += ((tick - prevTick) * us) / (ppq * 1e6); return sec; }
        sec += ((t.tick - prevTick) * us) / (ppq * 1e6);
        prevTick = t.tick;
      }
      us = t.us;
    }
    return sec + ((tick - prevTick) * us) / (ppq * 1e6);
  };
  const bpm = Math.round(60000000 / tempos[0].us);
  const merged = new Map();
  for (const tr of rawTracks) {
    if (!tr.rawNotes.length) continue;
    const ch = tr.rawNotes[0].channel;
    if (!merged.has(ch)) merged.set(ch, { name: tr.name, channel: ch, notes: [] });
    const target = merged.get(ch);
    if (tr.name && !target.name) target.name = tr.name;
    for (const n of tr.rawNotes) {
      const start = tickToSec(n.startTick);
      const end = tickToSec(Math.max(n.endTick, n.startTick + 1));
      if (end - start < 0.01) continue;
      target.notes.push({
        id: uid('note'), midi: Math.max(0, Math.min(127, n.midi)), start,
        duration: Math.max(0.02, end - start), velocity: Math.max(1, Math.min(127, n.velocity || 96)),
      });
    }
  }
  const tracks = [...merged.values()].map((tr) => {
    tr.notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
    return tr;
  }).filter((tr) => tr.notes.length);
  if (!tracks.length) throw new Error('No MIDI notes were found in that file.');
  return { format, ppq, bpm, timeSignature: sig, tempoEvents: tempos.length, tracks };
}

