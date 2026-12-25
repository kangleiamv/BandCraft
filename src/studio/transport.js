/**
 * Studio transport: schedules audible clips through Web Audio for sample-accurate
 * timeline playback, tracks the playhead, and supports pause / stop / seek.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAudioContext, isTrackAudible, loadAudioBuffer, peekBuffer, resumeAudio } from './audio.js';
import { createEffectChain } from './effects.js';
import { createAutoPitchChain } from './autopitch.js';
import { getInstrument } from './instrumentsCatalog.js';
import { scheduleInstrumentNote } from './instruments.js';
import { docContentEnd } from './model.js';
import { getTunedClipBuffer } from './vocalTune.js';

export function useTransport({ docRef, onError }) {
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayheadState] = useState(0);

  const playingRef = useRef(false);
  const playheadRef = useRef(0);
  const sourcesRef = useRef([]);
  const chainsRef = useRef(null);
  const apChainsRef = useRef(null);
  const masterRef = useRef(null);
  const schedRef = useRef(null);
  const rafRef = useRef(0);
  const opRef = useRef(0);
  const reschedTimerRef = useRef(0);

  const setPlayhead = useCallback((t) => {
    const v = Math.max(0, Number(t) || 0);
    playheadRef.current = v;
    setPlayheadState(v);
  }, []);

  const clearSources = useCallback(() => {
    for (const src of sourcesRef.current) {
      try { src.onended = null; src.stop(); } catch { /* already stopped */ }
      try { src.disconnect(); } catch { /* already disconnected */ }
    }
    sourcesRef.current = [];
    if (chainsRef.current) {
      for (const chain of chainsRef.current.values()) {
        try { chain.dispose(); } catch { /* noop */ }
      }
      chainsRef.current = null;
    }
    if (apChainsRef.current) {
      for (const ap of apChainsRef.current.values()) {
        try { ap.dispose(); } catch { /* noop */ }
      }
      apChainsRef.current = null;
    }
    if (masterRef.current) {
      try { masterRef.current.disconnect(); } catch { /* noop */ }
      masterRef.current = null;
    }
  }, []);

  const cancelRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const halt = useCallback(() => {
    opRef.current += 1;
    clearTimeout(reschedTimerRef.current);
    cancelRaf();
    playingRef.current = false;
    setPlaying(false);
    clearSources();
    schedRef.current = null;
  }, [cancelRaf, clearSources]);

  const finishAt = useCallback((pos) => {
    cancelRaf();
    playingRef.current = false;
    setPlaying(false);
    clearSources();
    schedRef.current = null;
    playheadRef.current = pos;
    setPlayheadState(pos);
  }, [cancelRaf, clearSources]);

  const tick = useCallback(() => {
    const sched = schedRef.current;
    if (!sched || !playingRef.current) return;
    let now = 0;
    try { now = getAudioContext().currentTime; } catch { return; }
    const pos = sched.fromPos + Math.max(0, now - sched.startCtxTime);
    if (pos >= sched.end - 0.004) { finishAt(sched.end); return; }
    playheadRef.current = pos;
    setPlayheadState(pos);
    rafRef.current = requestAnimationFrame(tick);
  }, [finishAt]);

  /** Start playback at fromPos (defaults to the current playhead). */
  const play = useCallback(async (fromPos, opts = {}) => {
    const doc = docRef.current;
    if (!doc) return;
    let end = docContentEnd(doc);
    if (Number.isFinite(Number(opts?.minEnd))) end = Math.max(end, Number(opts.minEnd));
    if (end <= 0.02) {
      onError?.('Your timeline is empty — record a take, import audio or open Beat Maker first.');
      return;
    }
    let startAt = fromPos === undefined ? playheadRef.current : Number(fromPos) || 0;
    if (startAt >= end - 0.04 || startAt < 0) startAt = 0;

    halt();
    const myOp = ++opRef.current;
    try { await resumeAudio(); } catch { /* resume on gesture */ }
    if (opRef.current !== myOp) return;

    const ctx = getAudioContext();
    const anySolo = doc.tracks.some((t) => t.solo);
    const audible = new Map();
    for (const t of doc.tracks) if (isTrackAudible(t, anySolo)) audible.set(t.id, t);

    const candidates = doc.clips.filter((c) => (
      audible.has(c.trackId) && c.kind !== 'midi' && c.start + c.duration > startAt + 0.002
    ));
    const midiCandidates = doc.clips.filter((c) => {
      if (!audible.has(c.trackId)) return false;
      const t = audible.get(c.trackId);
      return t?.type === 'instrument' && c.kind === 'midi' && Array.isArray(c.notes) && c.notes.length > 0
        && c.start + c.duration > startAt + 0.002;
    });
    const missing = [...new Set(candidates.map((c) => c.audioUrl).filter((u) => !peekBuffer(u)))];
    let failed = 0;
    if (missing.length) {
      const results = await Promise.allSettled(missing.map((u) => loadAudioBuffer(u)));
      if (opRef.current !== myOp) return;
      failed = results.filter((r) => r.status === 'rejected').length;
      if (failed === missing.length) {
        onError?.('None of the audio clips on the timeline could be loaded.');
        return;
      }
      if (failed > 0) onError?.(`${failed} clip${failed === 1 ? '' : 's'} could not be loaded and will be silent.`);
    }

    let master;
    try {
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
    } catch {
      onError?.('Audio playback is not available in this browser.');
      return;
    }
    masterRef.current = master;

    // One effects chain per audible track. Tracks with no effects get an (almost) empty
    // passthrough chain too, so effects can be added or tweaked live during playback.
    const chains = new Map();
    try {
      const built = await Promise.all([...audible.values()].map(async (track) => {
        try {
          return [track.id, await createEffectChain(ctx, track.effects || [], { bpm: doc.bpm || 92 })];
        } catch (err) {
          console.warn(`[fx] could not build effects for "${track.name}"`, err);
          return null;
        }
      }));
      for (const item of built) if (item) chains.set(item[0], item[1]);
    } catch { /* dry playback fallback */ }
    if (opRef.current !== myOp) {
      for (const item of chains.values()) { try { item.dispose(); } catch { /* noop */ } }
      return;
    }
    // Catch any edits made while buffers/chains were loading.
    const latestDoc = docRef.current || doc;
    const apChains = new Map();
    await Promise.all([...audible.values()].map(async (track) => {
      if (track.type === 'instrument' || !track.autopitch?.enabled) return;
      try {
        const latestTrack = latestDoc.tracks.find((x) => x.id === track.id) || track;
        if (!latestTrack.autopitch?.enabled) return;
        apChains.set(track.id, await createAutoPitchChain(ctx, latestTrack.autopitch));
      } catch (err) {
        console.warn(`[autopitch] could not build chain for "${track.name}"`, err);
      }
    }));
    if (opRef.current !== myOp) {
      for (const item of chains.values()) { try { item.dispose(); } catch { /* noop */ } }
      for (const item of apChains.values()) { try { item.dispose(); } catch { /* noop */ } }
      return;
    }
    for (const [trackId, chain] of chains) {
      const t = latestDoc.tracks.find((x) => x.id === trackId);
      try { chain.update(t ? (t.effects || []) : [], latestDoc.bpm || 92); } catch { /* noop */ }
      try { chain.output.connect(master); } catch { /* noop */ }
    }
    for (const [trackId, ap] of apChains) {
      const t = latestDoc.tracks.find((x) => x.id === trackId);
      const chain = chains.get(trackId) || null;
      try { if (t?.autopitch) ap.update(t.autopitch); } catch { /* noop */ }
      try { ap.output.connect(chain ? chain.input : master); } catch { /* noop */ }
    }
    chainsRef.current = chains;
    apChainsRef.current = apChains;

    const startCtxTime = ctx.currentTime + 0.07;
    const sources = [];
    const scheduled = [];

    // Per-track input bus: volume → [AutoPitch] → [effects] → master.
    const trackGains = new Map();
    for (const track of audible.values()) {
      try {
        const gain = ctx.createGain();
        gain.gain.value = Math.min(2, Math.max(0, track.volume ?? 0.85));
        const ap = apChains.get(track.id) || null;
        const chain = chains.get(track.id) || null;
        if (ap) gain.connect(ap.input);
        else if (chain) gain.connect(chain.input);
        else gain.connect(master);
        trackGains.set(track.id, gain);
      } catch { /* skip */ }
    }

    for (const clip of candidates) {
      const dest = trackGains.get(clip.trackId);
      const buffer = peekBuffer(clip.audioUrl);
      if (!dest || !buffer) continue;
      const skip = Math.max(0, startAt - clip.start);
      if (skip >= clip.duration - 0.004) continue;
      const offset = clip.offset + skip;
      if (offset >= buffer.duration - 0.005) continue;
      const dur = Math.min(clip.duration - skip, buffer.duration - offset);
      if (dur <= 0.01) continue;
      const when = startCtxTime + Math.max(0, clip.start - startAt);
      try {
        // Vocal Tune Studio: play the PSOLA-rendered window when the clip has
        // active tuning; otherwise this is the original buffer (windowStart 0).
        const tuned = getTunedClipBuffer(ctx, clip, buffer);
        const src = ctx.createBufferSource();
        src.buffer = tuned.buffer;
        src.connect(dest);
        src.start(when, Math.max(0, offset - tuned.windowStart), dur);
        sources.push(src);
        scheduled.push(src);
      } catch { /* skip unplayable clip */ }
    }

    // MIDI clips — schedule real instrument synth voices into their track bus.
    for (const clip of midiCandidates) {
      const track = audible.get(clip.trackId);
      const dest = trackGains.get(clip.trackId);
      if (!track || !dest) continue;
      const ins = getInstrument(track.instrument?.id);
      if (!ins || !ins.patch) continue;
      const controls = track.instrument?.controls || ins.controls;
      const clipStart = Math.max(0, Number(clip.start) || 0);
      const clipDur = Math.max(0.02, Number(clip.duration) || 0);
      const notes = clip.notes
        .filter((n) => n && Number.isFinite(Number(n.midi)) && (Number(n.start) || 0) < clipDur - 0.001)
        .slice()
        .sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
      let prevMidi = null;
      let prevStart = -99;
      for (const note of notes) {
        const rel = Math.max(0, Number(note.start) || 0);
        const startAbs = clipStart + rel;
        const dur = Math.min(Math.max(0.02, Number(note.duration) || 0.25), Math.max(0.02, clipDur - rel));
        const endAbs = startAbs + dur;
        if (endAbs <= startAt + 0.004) {
          prevMidi = Number(note.midi); prevStart = rel;
          continue;
        }
        const from = Math.max(startAbs, startAt);
        const remain = endAbs - from;
        if (remain > 0.02) {
          const when = startCtxTime + Math.max(0, from - startAt);
          const glideFrom = prevMidi != null && (rel - prevStart) < 0.35 ? prevMidi : undefined;
          try {
            const h = scheduleInstrumentNote(
              ctx, dest, ins, Number(note.midi),
              Math.min(1, Math.max(0.01, (Number(note.velocity) || 96) / 127)),
              when, remain, controls, { glideFromMidi: glideFrom, offline: false },
            );
            sources.push(h);
            scheduled.push(h);
          } catch (err) {
            console.warn('[instruments] could not schedule note', err);
          }
        }
        prevMidi = Number(note.midi); prevStart = rel;
      }
    }

    if (!scheduled.length && !opts?.allowSilent) {
      for (const item of chains.values()) { try { item.dispose(); } catch { /* noop */ } }
      for (const item of apChains.values()) { try { item.dispose(); } catch { /* noop */ } }
      chainsRef.current = null;
      apChainsRef.current = null;
      try { master.disconnect(); } catch { /* noop */ }
      masterRef.current = null;
      onError?.('Nothing audible to play — check which tracks are muted or soloed.');
      return;
    }

    sourcesRef.current = sources;
    schedRef.current = { startCtxTime, fromPos: startAt, end };
    playingRef.current = true;
    setPlaying(true);
    playheadRef.current = startAt;
    setPlayheadState(startAt);
    cancelRaf();
    rafRef.current = requestAnimationFrame(tick);
  }, [docRef, onError, halt, cancelRaf, tick]);

  const pause = useCallback(() => {
    if (!playingRef.current) return;
    const sched = schedRef.current;
    let pos = playheadRef.current;
    if (sched) {
      try {
        const now = getAudioContext().currentTime;
        pos = Math.min(sched.end, sched.fromPos + Math.max(0, now - sched.startCtxTime));
      } catch { /* keep last playhead */ }
    }
    halt();
    playheadRef.current = Math.max(0, pos);
    setPlayheadState(playheadRef.current);
  }, [halt]);

  const stop = useCallback(() => {
    const wasPlaying = playingRef.current;
    const sched = schedRef.current;
    halt();
    const pos = wasPlaying && sched ? sched.fromPos : 0;
    playheadRef.current = pos;
    setPlayheadState(pos);
  }, [halt]);

  const toggle = useCallback(() => {
    if (playingRef.current) pause();
    else play(playheadRef.current);
  }, [pause, play]);

  /** Seek; pauses playback if it is running. */
  const seek = useCallback((t) => {
    const doc = docRef.current;
    const end = doc ? docContentEnd(doc) : 0;
    const max = Math.max(24, end + 8);
    const v = Math.min(max, Math.max(0, Number(t) || 0));
    if (playingRef.current) halt();
    playheadRef.current = v;
    setPlayheadState(v);
  }, [docRef, halt]);

  /**
   * Push the latest per-track effect chains into the live audio graph while playing.
   * Parameter changes are applied in place; adds/removes/reorders/bypass rebuild the chain
   * immediately (called from useStudioDoc whenever effects or tempo change).
   */
  const refreshEffects = useCallback((docNow) => {
    if (!docNow) return;
    const chains = chainsRef.current;
    const bpm = docNow.bpm || 92;
    if (chains) {
      for (const [trackId, chain] of chains) {
        const track = docNow.tracks.find((t) => t.id === trackId);
        try {
          chain.update(track ? (track.effects || []) : [], bpm);
        } catch (err) {
          console.warn('[fx] live effect update failed', err);
        }
      }
    }
    const apChains = apChainsRef.current;
    if (apChains) {
      for (const [trackId, ap] of apChains) {
        const track = docNow.tracks.find((t) => t.id === trackId);
        if (!track?.autopitch) continue;
        try { ap.update(track.autopitch); } catch (err) { console.warn('[autopitch] live update failed', err); }
      }
    }
  }, []);

  /** Current transport position in project seconds (live clock during playback). */
  const getPosition = useCallback(() => {
    const sched = schedRef.current;
    if (playingRef.current && sched) {
      try {
        const now = getAudioContext().currentTime;
        return Math.max(0, Math.min(sched.end, sched.fromPos + Math.max(0, now - sched.startCtxTime)));
      } catch { return playheadRef.current; }
    }
    return playheadRef.current;
  }, []);

  /** Restart at the current position after a mix change (mute / solo / volume). */
  const scheduleReschedule = useCallback(() => {
    clearTimeout(reschedTimerRef.current);
    reschedTimerRef.current = setTimeout(() => {
      if (!playingRef.current) return;
      const sched = schedRef.current;
      if (!sched) return;
      let pos = sched.end;
      try {
        const now = getAudioContext().currentTime;
        pos = sched.fromPos + Math.max(0, now - sched.startCtxTime);
      } catch { /* noop */ }
      if (pos >= sched.end - 0.04) return;
      play(pos);
    }, 130);
  }, [play]);

  // Stop everything when the studio unmounts.
  useEffect(() => () => {
    clearTimeout(reschedTimerRef.current);
    opRef.current += 1;
    cancelRaf();
    playingRef.current = false;
    clearSources();
    schedRef.current = null;
  }, [cancelRaf, clearSources]);

  return {
    playing, playingRef, playhead, playheadRef,
    play, pause, stop, toggle, seek, setPlayhead, scheduleReschedule, refreshEffects, getPosition,
  };
}
