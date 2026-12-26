/**
 * Studio transport: schedules audible clips through Web Audio for sample-accurate
 * timeline playback, tracks the playhead and supports pause / stop / seek.
 * The live graph mirrors the offline mixdown: per-track gain → AutoPitch →
 * effect rack (serial + parallel) → pan → group mute → output bus / master,
 * aux sends to bus returns, master effects, mixer/effect automation, tempo map
 * and an optional click (metronome) with count-in and loop playback.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clamp, clipFadeGain, clipGainBreakpoints, clipStretchRate, getAudioContext, loadAudioBuffer, peekBuffer, resumeAudio,
  getProcessedClipBuffer, effectsAtTime,
} from './audio.js';
import { createEffectChain } from './effects.js';
import { createAutoPitchChain } from './autopitch.js';
import { createFlayrTuneChain, flayrStudioLatencySamples, flayrLiveMinDelaySamples } from './flayrTune.js';
import { normalizeFlayrTune } from './flayrTuneCatalog.js';
import { getInstrument } from './instrumentsCatalog.js';
import { preloadDocSoundfonts } from './soundfont.js';
import { scheduleInstrumentNote } from './instruments.js';
import { applyNoteEffects } from './noteEffects.js';
import { docContentEnd } from './model.js';
import { automationValueAt, docHasModulation, applyLfoToEffects, hasActiveLfo } from './automation.js';
import {
  bpmAtTime, metronomeEvents, countInSchedule, barBeatAtTime, barQuarters, timeAtQuarter, quarterAtTime,
} from './tempo.js';

const clampN = (v, a, b, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
};

/** Tracks that will sound for a project doc (handles mute, solo and muted groups). */
export function audibleTracksFor(doc) {
  const tracks = doc?.tracks || [];
  const mutedGroups = new Set((doc?.groups || []).filter((g) => g.muted).map((g) => g.id));
  const consider = tracks.filter((t) => !(t.groupId && mutedGroups.has(t.groupId)));
  const anySolo = consider.some((t) => t.solo);
  const map = new Map();
  for (const t of consider) {
    if (t.muted) continue;
    if (anySolo && !t.solo) continue;
    map.set(t.id, t);
  }
  return map;
}

const playIdleClick = (ctx, dest, when, accent, level) => {
  try {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = accent ? 1568 : 1046;
    const peak = Math.max(0.0001, level * (accent ? 0.55 : 0.32));
    const t0 = Math.max(ctx.currentTime, when);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
    osc.connect(g); g.connect(dest);
    osc.start(t0); osc.stop(t0 + 0.06);
    osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch { /* noop */ } };
    return osc;
  } catch { return null; }
};

/** Pitch-class mask of MIDI notes sounding at timeline position pos (Flayr MIDI target). */
function flayrMidiMaskAt(doc, pos) {
  if (!doc) return 0;
  let mask = 0;
  for (const clip of doc.clips || []) {
    if (clip.kind !== 'midi' || !Array.isArray(clip.notes)) continue;
    const clipStart = Number(clip.start) || 0;
    const clipDur = Number(clip.duration) || 0;
    if (pos < clipStart || pos > clipStart + clipDur + 0.001) continue;
    for (const note of clip.notes) {
      const ns = clipStart + (Number(note.start) || 0);
      const ne = ns + Math.max(0, Number(note.duration) || 0);
      if (pos + 1e-4 >= ns && pos <= ne) {
        const midi = Math.round(Number(note.midi));
        if (Number.isFinite(midi) && midi >= 0 && midi <= 127) mask |= 1 << (midi % 12);
      }
    }
  }
  return mask;
}

const metronomeSignature = (settings) => `${settings?.metronome ? 1 : 0}:${Number(settings?.metronomeLevel ?? 0.7)}`;

export function useTransport({ docRef, onError, onFlayrMeter }) {
  const onFlayrMeterRef = useRef(onFlayrMeter);
  onFlayrMeterRef.current = onFlayrMeter;
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayheadState] = useState(0);

  const playingRef = useRef(false);
  const playheadRef = useRef(0);
  const sourcesRef = useRef([]);
  const chainsRef = useRef(null);
  const apChainsRef = useRef(null);
  const flayrChainsRef = useRef(null);
  const flayrMaxLatencyRef = useRef(0);
  const clickDelayRef = useRef(null);
  const masterRef = useRef(null);
  const liveRef = useRef(null);
  const schedRef = useRef(null);
  const rafRef = useRef(0);
  const opRef = useRef(0);
  const reschedTimerRef = useRef(0);
  const playRef = useRef(null);
  const clickNodesRef = useRef([]);
  const clickDestRef = useRef(null);
  const clickSigRef = useRef('');

  const setPlayhead = useCallback((t) => {
    const v = Math.max(0, Number(t) || 0);
    playheadRef.current = v;
    setPlayheadState(v);
  }, []);

  const stopClickNodes = useCallback(() => {
    for (const osc of clickNodesRef.current) {
      try { osc.onended = null; } catch { /* noop */ }
      try { osc.stop?.(); } catch { /* already stopped */ }
      try { osc.disconnect?.(); } catch { /* already disconnected */ }
    }
    clickNodesRef.current = [];
    try { clickDestRef.current?.disconnect(); } catch { /* already disconnected */ }
    clickDestRef.current = null;
  }, []);

  const clearSources = useCallback(() => {
    for (const src of sourcesRef.current) {
      try { src.onended = null; src.stop?.(); src.cancel?.(); } catch { /* already stopped */ }
      try { src.disconnect?.(); } catch { /* already disconnected */ }
    }
    sourcesRef.current = [];
    stopClickNodes();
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
    if (flayrChainsRef.current) {
      for (const fl of flayrChainsRef.current.values()) {
        try { fl.dispose(); } catch { /* noop */ }
      }
      flayrChainsRef.current = null;
    }
    flayrMaxLatencyRef.current = 0;
    if (clickDelayRef.current) {
      try { clickDelayRef.current.disconnect(); } catch { /* noop */ }
      clickDelayRef.current = null;
    }
    const live = liveRef.current;
    if (live) {
      for (const c of live.extraChains || []) { try { c.dispose(); } catch { /* noop */ } }
      liveRef.current = null;
    }
    if (masterRef.current) {
      try { masterRef.current.disconnect(); } catch { /* noop */ }
      masterRef.current = null;
    }
  }, [stopClickNodes]);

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

  /** Apply automated mixer + effect parameters + LFO modulation live at timeline position pos. */
  const applyLiveAutomation = useCallback((pos) => {
    const live = liveRef.current;
    if (!live) return;
    const doc = docRef.current;
    if (!doc) return;
    const bpmNow = bpmAtTime(doc, pos);
    const nowCtx = live.ctx.currentTime;
    for (const [trackId, t] of live.tracks) {
      const track = doc.tracks.find((x) => x.id === trackId);
      if (!track) continue;
      for (const lane of track.automation || []) {
        if (!lane.points?.length) continue;
        const v = automationValueAt(lane, pos);
        try {
          if (lane.target === 'volume') {
            t.gain.gain.setTargetAtTime(clampN(v, 0, 2, clampN(track.volume, 0, 2, 0.85)), nowCtx, 0.012);
          } else if (lane.target === 'pan' && t.pan?.pan) {
            t.pan.pan.setTargetAtTime(clampN(v, -1, 1, 0), nowCtx, 0.012);
          }
        } catch { /* noop */ }
      }
      const fxActive = t.chain && (
        hasActiveLfo(track.effects)
        || (track.automation || []).some((l) => l.target === 'effect' && l.points?.length)
      );
      if (fxActive) {
        try { t.chain.update(applyLfoToEffects(effectsAtTime(track, pos), pos, doc, bpmNow), bpmNow); } catch { /* noop */ }
      }
    }
    if (live.masterEntry?.chain && hasActiveLfo(doc.masterEffects)) {
      try { live.masterEntry.chain.update(applyLfoToEffects(doc.masterEffects, pos, doc, bpmNow), bpmNow); } catch { /* noop */ }
    }
    for (const [busId, b] of live.buses || []) {
      if (!b.chain) continue;
      const bus = (doc.buses || []).find((x) => x.id === busId);
      if (!bus || !hasActiveLfo(bus.effects)) continue;
      try { b.chain.update(applyLfoToEffects(bus.effects || [], pos, doc, bpmNow), bpmNow); } catch { /* noop */ }
    }
  }, [docRef]);

  const tick = useCallback(() => {
    const sched = schedRef.current;
    if (!sched || !playingRef.current) return;
    let now = 0;
    try { now = getAudioContext().currentTime; } catch { return; }
    if (now < sched.startCtxTime) {
      rafRef.current = requestAnimationFrame(tick);
      return;
    }
    const pos = sched.fromPos + Math.max(0, now - sched.startCtxTime);
    if (pos >= sched.end - 0.004) {
      const settings = docRef.current?.settings;
      if (settings?.loop) {
        // Loop playback: jump back to the timeline start seamlessly enough for editing.
        const rest = sched.loopEnd ?? 0;
        playRef.current?.(rest, { loop: true });
        return;
      }
      finishAt(sched.end);
      return;
    }
    if (docHasModulation(docRef.current)) {
      const last = sched.lastAutoPos ?? -1;
      if (pos - last >= 0.028 || pos < last) {
        sched.lastAutoPos = pos;
        applyLiveAutomation(pos);
      }
    }
    // Keep Flayr Tune's host clock locked to the transport (graph capture + edits).
    const fchains = flayrChainsRef.current;
    if (fchains && fchains.size) {
      const nowCtx = Number.isFinite(now) ? now : 0;
      if (!sched.lastFlayrSyncAt || nowCtx - sched.lastFlayrSyncAt >= 0.04 || pos < (sched.lastFlayrPos ?? -1)) {
        sched.lastFlayrSyncAt = nowCtx;
        sched.lastFlayrPos = pos;
        const mask = flayrMidiMaskAt(docRef.current, pos);
        for (const fl of fchains.values()) {
          try { fl.setTransport({ playing: true, positionSeconds: pos, midiMask: mask }); } catch { /* noop */ }
        }
      }
    }
    playheadRef.current = pos;
    setPlayheadState(pos);
    rafRef.current = requestAnimationFrame(tick);
  }, [applyLiveAutomation, docRef, finishAt]);

  /** Start playback at fromPos (defaults to the current playhead). */
  const play = useCallback(async (fromPos, opts = {}) => {
    const doc = docRef.current;
    if (!doc) return;
    const settings = doc.settings || {};
    let end = docContentEnd(doc);
    // A metronome must be usable even before there is audio on the timeline:
    // give click-only playback four bars at the project meter/tempo.
    if (end <= 0.02 && settings.metronome) {
      try { end = Math.max(0.5, timeAtQuarter(doc, barQuarters(doc) * 4)); } catch { end = 4 * 4 * (60 / (doc.bpm || 92)); }
    }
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
    try { await preloadDocSoundfonts(doc); } catch { /* noop */ }
    if (opRef.current !== myOp) return;

    const ctx = getAudioContext();
    const audible = audibleTracksFor(doc);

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

    const master = ctx.createGain();
    master.gain.value = 0.9;
    const masterComp = ctx.createDynamicsCompressor();
    masterComp.threshold.value = -10;
    masterComp.knee.value = 18;
    masterComp.ratio.value = 3;
    masterComp.attack.value = 0.005;
    masterComp.release.value = 0.18;
    masterComp.connect(ctx.destination);
    masterRef.current = master;
    const extraChains = [];

    // Master effects insert (live-editable via refreshEffects).
    let masterChain = null;
    if ((doc.masterEffects || []).some((e) => !e.bypass)) {
      try {
        masterChain = await createEffectChain(ctx, applyLfoToEffects(doc.masterEffects, startAt, doc, doc.bpm || 92), { bpm: doc.bpm || 92 });
        master.connect(masterChain.input);
        masterChain.output.connect(masterComp);
        extraChains.push(masterChain);
      } catch (err) {
        console.warn('[fx] could not build master effects live', err);
        master.connect(masterComp);
      }
    } else {
      master.connect(masterComp);
    }
    if (opRef.current !== myOp) { for (const c of extraChains) { try { c.dispose(); } catch { /* noop */ } } return; }
    const masterEntry = { input: master, chain: masterChain };

    // Bus channels (submixes + aux returns): gain → pan → bus effects → master.
    const busInputs = new Map();
    const buses = doc.buses || [];
    const anyBusSolo = buses.some((b) => b?.solo && !b.muted);
    for (const bus of buses) {
      if (!bus || bus.muted || (anyBusSolo && !bus.solo)) continue;
      try {
        const input = ctx.createGain();
        input.gain.value = clampN(bus.volume, 0, 2, 0.85);
        let pan = null;
        if (typeof ctx.createStereoPanner === 'function') {
          pan = ctx.createStereoPanner();
          pan.pan.value = clampN(bus.pan, -1, 1, 0);
        }
        let chain = null;
        if ((bus.effects || []).some((e) => !e.bypass)) {
          try {
            chain = await createEffectChain(ctx, applyLfoToEffects(bus.effects, startAt, doc, doc.bpm || 92), { bpm: doc.bpm || 92 });
            extraChains.push(chain);
          } catch (err) { console.warn(`[fx] could not build live bus effects for "${bus.name}"`, err); }
        }
        input.connect(pan || input);
        const pre = pan || input;
        if (chain) { pre.connect(chain.input); chain.output.connect(master); }
        else pre.connect(master);
        busInputs.set(bus.id, { input, pan, chain, bus });
      } catch { /* skip bus */ }
    }
    if (opRef.current !== myOp) { for (const c of extraChains) { try { c.dispose(); } catch { /* noop */ } } return; }

    // One effects chain per audible track (also empty passthrough chains so fx can be added live).
    const chains = new Map();
    try {
      const built = await Promise.all([...audible.values()].map(async (track) => {
        try {
          return [track.id, await createEffectChain(ctx, applyLfoToEffects(track.effects || [], startAt, doc, doc.bpm || 92), { bpm: doc.bpm || 92 })];
        } catch (err) {
          console.warn(`[fx] could not build effects for "${track.name}"`, err);
          return null;
        }
      }));
      for (const item of built) if (item) chains.set(item[0], item[1]);
    } catch { /* dry playback fallback */ }
    if (opRef.current !== myOp) {
      for (const item of [...chains.values(), ...extraChains]) { try { item.dispose(); } catch { /* noop */ } }
      return;
    }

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
    const flayrChains = new Map();
    await Promise.all([...audible.values()].map(async (track) => {
      if (track.type === 'instrument') return;
      try {
        const latestTrack = latestDoc.tracks.find((x) => x.id === track.id) || track;
        const cfg = normalizeFlayrTune(latestTrack.flayrTune);
        if (!cfg.enabled) return;
        const fl = await createFlayrTuneChain(ctx, cfg, {
          onMeter: (msg) => { try { onFlayrMeterRef.current?.(track.id, msg); } catch { /* noop */ } },
        });
        flayrChains.set(track.id, fl);
      } catch (err) {
        console.warn(`[flayr] could not build chain for "${track.name}"`, err);
      }
    }));
    if (opRef.current !== myOp) {
      for (const item of [...chains.values(), ...apChains.values(), ...flayrChains.values(), ...extraChains]) { try { item.dispose(); } catch { /* noop */ } }
      return;
    }
    const flayrLatencyFor = (track, cfg, chain) => {
      if (!chain || !chain.usesWorklet) return 0;
      return cfg.live ? flayrLiveMinDelaySamples(ctx.sampleRate) : flayrStudioLatencySamples(ctx.sampleRate);
    };
    let maxFlayrLatency = 0;
    const flayrLatencies = new Map();
    for (const [trackId, fl] of flayrChains) {
      const track = latestDoc.tracks.find((x) => x.id === trackId) || audible.get(trackId);
      const cfg = normalizeFlayrTune(track?.flayrTune);
      const l = flayrLatencyFor(track, cfg, fl);
      flayrLatencies.set(trackId, l);
      if (l > maxFlayrLatency) maxFlayrLatency = l;
    }

    const startCtxTime = ctx.currentTime + 0.07;
    const sources = [];
    const scheduled = [];
    let scheduledClicks = 0;
    const liveTracks = new Map();

    // Per-track bus: gain → [AutoPitch] → [effects] → pan → output bus / master.
    for (const track of audible.values()) {
      try {
        const gain = ctx.createGain();
        gain.gain.value = clampN(track.volume, 0, 2, 0.85);
        let pan = null;
        if (typeof ctx.createStereoPanner === 'function') {
          pan = ctx.createStereoPanner();
          pan.pan.value = clampN(track.pan, -1, 1, 0);
        }
        const ap = apChains.get(track.id) || null;
        const fl = flayrChains.get(track.id) || null;
        const chain = chains.get(track.id) || null;
        let node = gain;
        if (ap) { node.connect(ap.input); node = ap.output; }
        if (fl) { node.connect(fl.input); node = fl.output; }
        const compSamples = maxFlayrLatency > 0 ? maxFlayrLatency - (flayrLatencies.get(track.id) || 0) : 0;
        if (compSamples > 0 && typeof ctx.createDelay === 'function') {
          try {
            const dly = ctx.createDelay(Math.max(0.1, maxFlayrLatency / ctx.sampleRate + 0.05));
            dly.delayTime.value = compSamples / ctx.sampleRate;
            node.connect(dly); node = dly;
          } catch { /* noop */ }
        }
        if (chain) { node.connect(chain.input); node = chain.output; }
        if (pan) { node.connect(pan); node = pan; }
        const destBus = track.output && track.output !== 'master' ? busInputs.get(track.output) : null;
        if (destBus) node.connect(destBus.input);
        else if (!track.output || track.output === 'master') node.connect(master);

        // Aux sends (post-fader) → bus input.
        for (const send of track.sends || []) {
          if (!(send.level > 0.001)) continue;
          const target = busInputs.get(send.busId);
          if (!target) continue;
          const sg = ctx.createGain();
          sg.gain.value = clampN(send.level, 0, 1.5, 0);
          node.connect(sg); sg.connect(target.input);
        }
        liveTracks.set(track.id, { gain, pan, chain, item: { input: gain } });
      } catch { /* skip track */ }
    }

    // Sidechain key routing: effect `sidechainSource` names a source track or bus id.
    const keyResolver = (entry) => {
      const srcId = entry?.sidechainSource;
      if (!srcId) return null;
      return liveTracks.get(srcId)?.item?.input || busInputs.get(srcId)?.input || null;
    };
    const allChains = [...chains.values(), ...extraChains];
    for (const chain of allChains) {
      try { chain.refreshSidechains?.(keyResolver); } catch { /* noop */ }
    }

    // Metronome / count-in click source. Click voices are tracked so Stop/Pause
    // cancels every future click instead of letting them ring out on the timeline.
    let clickDest = null;
    const metroLevel = clampN(settings.metronomeLevel, 0, 1, 0.7);
    let countInDur = 0;
    let countIn = { events: [] };
    if (settings.countIn && !opts?.loop) {
      try { countIn = countInSchedule(latestDoc, settings.countInBars); countInDur = countIn.duration; }
      catch { countIn = { events: [] }; countInDur = 0; }
    }
    if (settings.metronome || countIn.events.length > 0) {
      try {
        clickDest = ctx.createGain();
        clickDest.gain.value = 1;
        if (maxFlayrLatency > 0 && typeof ctx.createDelay === 'function') {
          const dly = ctx.createDelay(Math.max(0.1, maxFlayrLatency / ctx.sampleRate + 0.05));
          dly.delayTime.value = maxFlayrLatency / ctx.sampleRate;
          clickDest.connect(dly); dly.connect(ctx.destination);
          clickDelayRef.current = dly;
        } else {
          clickDest.connect(ctx.destination);
        }
        clickDestRef.current = clickDest;
      } catch { clickDest = null; clickDestRef.current = null; }
    }
    if (countIn.events.length > 0 && clickDest) {
      for (const c of countIn.events) {
        const osc = playIdleClick(ctx, clickDest, startCtxTime + c.time, c.accent, metroLevel);
        if (osc) { clickNodesRef.current.push(osc); scheduledClicks += 1; }
      }
    }
    const playbackStartCtx = startCtxTime + countInDur;
    if (settings.metronome && clickDest) {
      try {
        const events = metronomeEvents(latestDoc, startAt, end);
        for (const ev of events) {
          if (ev.time >= end - 0.001) continue;
          const when = playbackStartCtx + (ev.time - startAt);
          if (when < ctx.currentTime) continue;
          const osc = playIdleClick(ctx, clickDest, when, ev.accent, metroLevel);
          if (osc) { clickNodesRef.current.push(osc); scheduledClicks += 1; }
        }
      } catch (err) { console.warn('[metronome] could not schedule clicks', err); }
    }
    clickSigRef.current = metronomeSignature(settings);

    for (const clip of candidates) {
      const dest = liveTracks.get(clip.trackId)?.item?.input;
      const buffer = peekBuffer(clip.audioUrl);
      if (!dest || !buffer) continue;
      const clipBpm = bpmAtTime(latestDoc, clip.start) || latestDoc.bpm || 92;
      const proc = getProcessedClipBuffer(ctx, clip, buffer, { targetBpm: clipBpm });
      const rate = clipStretchRate(clip, clipBpm) || 1;
      const scale = proc.timeScale || 1; // base seconds → processed-buffer seconds (1/rate)
      const skipTimeline = Math.max(0, startAt - clip.start);
      if (skipTimeline >= clip.duration - 0.004) continue;
      if (clip.offset + skipTimeline * rate >= buffer.duration - 0.005) continue;
      // Processed timeline: clip.offset maps to clip.offset/rate, then every timeline
      // second advances one processed second. Play the clip's full timeline length.
      const startProc = Math.max(0, clip.offset * scale + skipTimeline - proc.windowStart);
      const remain = Math.min(clip.duration - skipTimeline, proc.buffer.duration - startProc);
      if (remain <= 0.01) continue;
      const when = playbackStartCtx + Math.max(0, clip.start + skipTimeline - startAt);
      try {
        const src = ctx.createBufferSource();
        src.buffer = proc.buffer;
        const g = Number(clip.gain);
        const clipGain = Number.isFinite(g) && g >= 0 ? Math.min(4, g) : 1;
        const hasFade = (Number(clip.fadeIn) || 0) > 0.0005 || (Number(clip.fadeOut) || 0) > 0.0005;
        if (Math.abs(clipGain - 1) > 0.001 || hasFade) {
          const gn = ctx.createGain();
          try {
            // Clip gain × fade-in/out, anchored at the play entry point so a
            // playback that starts mid-clip begins at the right fade level.
            const pts = clipGainBreakpoints(clip, skipTimeline, skipTimeline + remain);
            gn.gain.setValueAtTime(clipGain * clipFadeGain(clip, pts[0]), when);
            for (let pi = 1; pi < pts.length; pi++) {
              const u = pts[pi];
              gn.gain.linearRampToValueAtTime(clipGain * clipFadeGain(clip, u), when + (u - pts[0]));
            }
          } catch { gn.gain.value = clipGain; }
          src.connect(gn); gn.connect(dest);
        } else {
          src.connect(dest);
        }
        src.start(when, startProc, remain);
        sources.push(src);
        scheduled.push(src);
      } catch { /* skip unplayable clip */ }
    }

    // MIDI clips — schedule real instrument synth voices into their track bus.
    for (const clip of midiCandidates) {
      const track = audible.get(clip.trackId);
      const dest = liveTracks.get(clip.trackId)?.item?.input;
      if (!track || !dest) continue;
      const ins = getInstrument(track.instrument?.id);
      if (!ins) continue;
      const controls = track.instrument?.controls || ins.controls;
      const clipStart = Math.max(0, Number(clip.start) || 0);
      const clipDur = Math.max(0.02, Number(clip.duration) || 0);
      const clipBpm = bpmAtTime(latestDoc, clipStart) || latestDoc.bpm || 92;
      // Honeydew note effects rewrite the clip's note list before scheduling.
      const transformed = applyNoteEffects(track.effects, clip.notes, { bpm: clipBpm, clipDur });
      const notes = transformed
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
          const when = playbackStartCtx + Math.max(0, from - startAt);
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

    if (!scheduled.length && !scheduledClicks && !opts?.allowSilent) {
      for (const item of [...chains.values(), ...apChains.values(), ...flayrChains.values(), ...extraChains]) { try { item.dispose(); } catch { /* noop */ } }
      flayrMaxLatencyRef.current = 0;
      try { master.disconnect(); masterComp.disconnect(); clickDest?.disconnect(); clickDelayRef.current?.disconnect(); } catch { /* noop */ }
      clickDelayRef.current = null;
      stopClickNodes();
      masterRef.current = null;
      onError?.('Nothing audible to play — check which tracks are muted or soloed.');
      return;
    }

    chainsRef.current = chains;
    apChainsRef.current = apChains;
    flayrChainsRef.current = flayrChains;
    flayrMaxLatencyRef.current = maxFlayrLatency;
    // Flayr Tune starts stopped until the count-in ends and the transport rolls;
    // graph mode needs the real song position from the first block of audio.
    {
      const mask = flayrMidiMaskAt(latestDoc, startAt);
      for (const fl of flayrChains.values()) {
        try { fl.setTransport({ playing: false, positionSeconds: startAt, midiMask: mask }); } catch { /* noop */ }
      }
    }
    liveRef.current = {
      ctx, master, masterEntry, tracks: liveTracks, buses: busInputs,
      extraChains: [...extraChains, ...chains.values()],
    };
    sourcesRef.current = sources;
    const tempoDoc = { ...latestDoc, timeSignature: doc.timeSignature, tempoMap: doc.tempoMap || [] };
    schedRef.current = {
      startCtxTime: playbackStartCtx, fromPos: startAt, end, tempoDoc,
      loopEnd: settings.loop && !opts?.loop ? Math.max(0, Number(opts?.loopStart) || 0) : 0,
      lastAutoPos: -1,
    };
    playingRef.current = true;
    setPlaying(true);
    playheadRef.current = startAt;
    setPlayheadState(startAt);
    cancelRaf();
    if (docHasModulation(latestDoc)) applyLiveAutomation(startAt);
    rafRef.current = requestAnimationFrame(tick);
  }, [applyLiveAutomation, cancelRaf, docRef, halt, onError, stopClickNodes, tick]);
  playRef.current = play;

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
   * Live metronome toggle / click-level updates while transport is running.
   * Cancels pending clicks and reschedules the remaining clicks from the
   * current playback position without restarting the audio graph.
   */
  const refreshMetronome = useCallback((docNow) => {
    if (!playingRef.current || !docNow) return;
    const sched = schedRef.current;
    if (!sched) return;
    const settings = docNow.settings || {};
    const sig = metronomeSignature(settings);
    if (clickSigRef.current === sig) return;
    clickSigRef.current = sig;
    stopClickNodes();
    if (!settings.metronome) return;
    let ctx;
    try { ctx = getAudioContext(); } catch { return; }
    const now = ctx.currentTime;
    const inCountIn = now < sched.startCtxTime;
    const pos = inCountIn
      ? sched.fromPos
      : Math.max(sched.fromPos, Math.min(sched.end, sched.fromPos + (now - sched.startCtxTime)));
    if (pos >= sched.end - 0.02) return;
    let dest = null;
    try {
      dest = ctx.createGain();
      dest.gain.value = 1;
      const comp = flayrMaxLatencyRef.current;
      if (comp > 0 && typeof ctx.createDelay === 'function') {
        const dly = ctx.createDelay(Math.max(0.1, comp / ctx.sampleRate + 0.05));
        dly.delayTime.value = comp / ctx.sampleRate;
        dest.connect(dly); dly.connect(ctx.destination);
        clickDelayRef.current = dly;
      } else {
        dest.connect(ctx.destination);
      }
      clickDestRef.current = dest;
    } catch { dest = null; }
    if (!dest) return;
    const level = clampN(settings.metronomeLevel, 0, 1, 0.7);
    const base = inCountIn ? sched.startCtxTime : now + 0.035;
    try {
      const events = metronomeEvents(docNow, pos, sched.end);
      for (const ev of events) {
        if (ev.time >= sched.end - 0.001) continue;
        const when = base + (ev.time - pos);
        if (when < now) continue;
        const osc = playIdleClick(ctx, dest, when, ev.accent, level);
        if (osc) clickNodesRef.current.push(osc);
      }
    } catch (err) { console.warn('[metronome] could not refresh clicks', err); }
  }, [stopClickNodes]);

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

  /**
   * Push the latest per-track effect chains, buses and master chain into the
   * live audio graph while playing. Parameter changes apply in place; structural
   * changes rebuild the affected chain immediately.
   */
  const refreshEffects = useCallback((docNow) => {
    if (!docNow) return;
    const chains = chainsRef.current;
    const live = liveRef.current;
    const bpm = docNow.bpm || 92;
    if (chains) {
      for (const [trackId, chain] of chains) {
        const track = docNow.tracks.find((t) => t.id === trackId);
        try { chain.update(track ? (track.effects || []) : [], bpm); } catch (err) { console.warn('[fx] live effect update failed', err); }
      }
    }
    if (live) {
      if (live.masterEntry?.chain) {
        try { live.masterEntry.chain.update(docNow.masterEffects || [], bpm); } catch { /* noop */ }
      }
      for (const [busId, b] of live.buses || []) {
        const bus = (docNow.buses || []).find((x) => x.id === busId);
        if (b.chain && bus) {
          try { b.chain.update(bus.effects || [], bpm); } catch { /* noop */ }
        }
      }
      // Refresh live mixer values too (pan / volume) so drags are heard immediately.
      for (const [trackId, t] of live.tracks) {
        const track = docNow.tracks.find((x) => x.id === trackId);
        if (!track) continue;
        const hasVolLane = (track.automation || []).some((l) => l.target === 'volume' && l.points?.length);
        const hasPanLane = (track.automation || []).some((l) => l.target === 'pan' && l.points?.length);
        try {
          if (!hasVolLane) t.gain.gain.setTargetAtTime(clampN(track.volume, 0, 2, 0.85), live.ctx.currentTime, 0.01);
          if (!hasPanLane && t.pan?.pan) t.pan.pan.setTargetAtTime(clampN(track.pan, -1, 1, 0), live.ctx.currentTime, 0.01);
        } catch { /* noop */ }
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
    const flayrChains = flayrChainsRef.current;
    if (flayrChains) {
      const sched = schedRef.current;
      const pos = getPosition();
      const mask = flayrMidiMaskAt(docNow, pos);
      for (const [trackId, fl] of flayrChains) {
        const track = docNow.tracks.find((t) => t.id === trackId);
        if (!track?.flayrTune) continue;
        try {
          fl.update(track.flayrTune);
          fl.setMidiMask(mask);
        } catch (err) { console.warn('[flayr] live update failed', err); }
      }
    }
  }, [getPosition]);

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
      // Resume without replaying the count-in when the mix changes mid-playback.
      play(pos, { loop: true });
    }, 130);
  }, [play]);

  /** Live Flayr Tune chain for a track (only exists while playing). */
  const getFlayrChain = useCallback((trackId) => flayrChainsRef.current?.get(trackId) || null, []);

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
    play, pause, stop, toggle, seek, setPlayhead, scheduleReschedule, refreshEffects, refreshMetronome, getPosition,
    getFlayrChain,
  };
}

export { barBeatAtTime, quarterAtTime, timeAtQuarter };
