import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Headphones, Loader2, Mic2, MicOff, RefreshCw, SlidersHorizontal, Square, Trash2 } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { formatDuration } from '../utils.js';
import { decodeBlob, getAudioContext } from './audio.js';
import { createAutoPitchChain } from './autopitch.js';
import { countInSchedule } from './tempo.js';

const MAX_REC_SECONDS = 180;
const METER_BARS = 30;

function clockLabel(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

/**
 * Real microphone recording with MediaRecorder. The captured blob is decoded to an
 * AudioBuffer and handed back to Studio, which uploads it as a clip asset.
 */
export default function RecordModal({
  open, onClose, onRecorded, startAt = 0, targetLabel = '', autoPitch = null,
  settings = {}, onUpdateSettings, bpm = 92, beatsPerBar = 4,
}) {
  const [phase, setPhase] = useState('idle'); // idle | starting | waiting | recording | processing
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState(() => new Array(METER_BARS).fill(0));
  const [devices, setDevices] = useState([]);
  const [waitRemain, setWaitRemain] = useState(0);
  const [waitLabel, setWaitLabel] = useState('');
  const [showOpts, setShowOpts] = useState(false);

  const phaseRef = useRef('idle');
  const openRef = useRef(open);
  const aliveRef = useRef(true);
  const discardRef = useRef(false);
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(0);
  const meterRef = useRef(0);
  const startedAtRef = useRef(0);
  const analyserRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const apChainRef = useRef(null);
  const clickNodesRef = useRef([]);
  const clickDestRef = useRef(null);
  const startAtRef = useRef(startAt);
  const onRecordedRef = useRef(onRecorded);
  const onCloseRef = useRef(onClose);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const waitTimerRef = useRef(0);
  const waitTickRef = useRef(0);
  const maxSecRef = useRef(MAX_REC_SECONDS);

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { startAtRef.current = startAt; }, [startAt]);
  useEffect(() => { onRecordedRef.current = onRecorded; onCloseRef.current = onClose; });

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) { setDevices([]); return; }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      if (aliveRef.current) setDevices(all.filter((d) => d.kind === 'audioinput'));
    } catch { if (aliveRef.current) setDevices([]); }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    refreshDevices();
    const md = navigator.mediaDevices;
    if (md?.addEventListener) { md.addEventListener('devicechange', refreshDevices); return () => md.removeEventListener('devicechange', refreshDevices); }
    return undefined;
  }, [open, refreshDevices]);

  const setPhaseSafe = useCallback((p) => {
    phaseRef.current = p;
    if (aliveRef.current) setPhase(p);
  }, []);

  const stopMedia = useCallback(() => {
    clearInterval(timerRef.current); timerRef.current = 0;
    clearInterval(meterRef.current); meterRef.current = 0;
    clearTimeout(waitTimerRef.current); waitTimerRef.current = 0;
    clearInterval(waitTickRef.current); waitTickRef.current = 0;
    if (aliveRef.current) { setWaitRemain(0); setWaitLabel(''); }
    maxSecRef.current = MAX_REC_SECONDS;
    const rec = recorderRef.current;
    if (rec) {
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.onerror = null;
      try { if (rec.state !== 'inactive') rec.stop(); } catch { /* noop */ }
      recorderRef.current = null;
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) { try { t.stop(); } catch { /* noop */ } }
      streamRef.current = null;
    }
    if (apChainRef.current) {
      try { apChainRef.current.dispose(); } catch { /* noop */ }
      apChainRef.current = null;
    }
    for (const osc of clickNodesRef.current) {
      try { osc.onended = null; } catch { /* noop */ }
      try { osc.stop?.(); } catch { /* noop */ }
      try { osc.disconnect?.(); } catch { /* noop */ }
    }
    clickNodesRef.current = [];
    try { clickDestRef.current?.disconnect(); } catch { /* noop */ }
    clickDestRef.current = null;
    try { sourceNodeRef.current?.disconnect(); } catch { /* noop */ }
    try { analyserRef.current?.disconnect(); } catch { /* noop */ }
    sourceNodeRef.current = null;
    analyserRef.current = null;
  }, []);

  const resetTake = useCallback(() => {
    setElapsed(0);
    setLevels(new Array(METER_BARS).fill(0));
  }, []);

  // When the modal closes (or unmounts) stop everything and ignore pending callbacks.
  useEffect(() => {
    if (open) {
      setError('');
      resetTake();
      setPhaseSafe('idle');
      return;
    }
    discardRef.current = true;
    stopMedia();
    chunksRef.current = [];
    resetTake();
    setPhaseSafe('idle');
  }, [open, resetTake, setPhaseSafe, stopMedia]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      discardRef.current = true;
      stopMedia();
    };
  }, [stopMedia]);

  const startRecording = async () => {
    if (phaseRef.current === 'starting' || phaseRef.current === 'recording' || phaseRef.current === 'processing') return;
    setError('');
    resetTake();
    discardRef.current = false;
    startAtRef.current = startAt;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setError('Microphone recording needs a secure connection (https or localhost) and a browser with mic support.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError('This browser does not support audio recording. Try importing an audio file instead.');
      return;
    }

    const cfg = { ...(settingsRef.current || {}) };
    const baseStart = startAtRef.current;
    let effStart = baseStart;
    if (cfg.punchIn && Number.isFinite(Number(cfg.punchInTime)) && Number(cfg.punchInTime) > effStart) effStart = Number(cfg.punchInTime);
    if (cfg.punchOut && Number.isFinite(Number(cfg.punchOutTime)) && Number(cfg.punchOutTime) <= effStart) {
      setError('Punch-out is at or before the punch-in / playhead — move the punch-out time later in Settings.');
      return;
    }
    let maxSec = MAX_REC_SECONDS;
    if (cfg.punchOut && Number.isFinite(Number(cfg.punchOutTime))) maxSec = Math.max(0.2, Math.min(MAX_REC_SECONDS, Number(cfg.punchOutTime) - effStart));
    maxSecRef.current = maxSec;

    setPhaseSafe('starting');
    let stream;
    const deviceId = cfg.inputDevice || '';
    const audioConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (deviceId) audioConstraints.deviceId = { exact: deviceId };
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
      } catch (firstErr) {
        if (!deviceId || !['OverconstrainedError', 'NotFoundError', 'DevicesNotFoundError'].includes(firstErr?.name)) throw firstErr;
        const fallback = { ...audioConstraints };
        delete fallback.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({ audio: fallback, video: false });
        if (aliveRef.current) setError('The selected input device was not available — using the system default microphone.');
      }
    } catch (err) {
      if (!aliveRef.current) return;
      setPhaseSafe('idle');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        setError('Microphone access was blocked. Allow microphone permission for this site in your browser settings, then try again.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        setError('No microphone was found on this device. Connect a mic, or import an audio file or use Beat Maker instead.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setError('Your microphone is busy in another app. Close it and try again.');
      } else {
        setError(err?.message ? `Could not start the microphone: ${err.message}` : 'Could not start the microphone.');
      }
      return;
    }
    if (!aliveRef.current || !openRef.current || phaseRef.current !== 'starting') {
      for (const t of stream.getTracks()) { try { t.stop(); } catch { /* noop */ } }
      return;
    }
    streamRef.current = stream;

    let rec = null;
    const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
    let mime = '';
    for (const m of preferred) {
      try { if (MediaRecorder.isTypeSupported(m)) { mime = m; break; } } catch { /* keep looking */ }
    }
    try { rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
    catch { try { rec = new MediaRecorder(stream); } catch { rec = null; } }
    if (!rec) {
      stopMedia();
      setPhaseSafe('idle');
      setError('This browser could not start recording audio. Try importing a file instead.');
      return;
    }
    recorderRef.current = rec;
    chunksRef.current = [];

    rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunksRef.current.push(e.data); };
    rec.onerror = () => {
      discardRef.current = true;
      stopMedia();
      chunksRef.current = [];
      if (aliveRef.current) {
        setPhaseSafe('idle');
        resetTake();
        setError('Recording ran into a problem. Check your microphone and try again.');
      }
    };
    rec.onstop = async () => {
      clearInterval(timerRef.current); timerRef.current = 0;
      clearInterval(meterRef.current); meterRef.current = 0;
      const chunks = chunksRef.current.slice();
      const mimeType = (rec.mimeType || mime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
      for (const t of stream.getTracks()) { try { t.stop(); } catch { /* noop */ } }
      streamRef.current = null;
      if (recorderRef.current === rec) recorderRef.current = null;
      try { sourceNodeRef.current?.disconnect(); } catch { /* noop */ }
      try { analyserRef.current?.disconnect(); } catch { /* noop */ }
      sourceNodeRef.current = null;
      analyserRef.current = null;

      if (discardRef.current || !aliveRef.current) return;
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < 240) {
        setPhaseSafe('idle');
        resetTake();
        setError('That take was too short to use. Hold the record button a little longer and try again.');
        return;
      }
      setPhaseSafe('processing');
      try {
        const buffer = await decodeBlob(blob);
        if (discardRef.current || !aliveRef.current) return;
        if (!buffer || buffer.duration < 0.08) throw new Error('The recording was empty.');
        onRecordedRef.current?.({ blob, buffer, mime: mimeType, startAt: startAtRef.current });
        setPhaseSafe('idle');
        resetTake();
        onCloseRef.current?.();
      } catch (err) {
        if (discardRef.current || !aliveRef.current) return;
        setPhaseSafe('idle');
        resetTake();
        setError(err?.message ? `The recording could not be decoded: ${err.message}` : 'The recording could not be decoded in this browser.');
      }
    };

    // Live input meter via AnalyserNode (optional — recording still works if this fails).
    try {
      const actx = getAudioContext();
      if (actx.state === 'suspended') actx.resume().catch(() => {});
      const source = actx.createMediaStreamSource(stream);
      const analyser = actx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      source.connect(analyser);
      sourceNodeRef.current = source;
      analyserRef.current = analyser;

      // Direct input monitoring (when AutoPitch isn't already providing a monitor path).
      if (cfg.monitoring && !(autoPitch && autoPitch.enabled)) {
        try { source.connect(actx.destination); } catch { /* monitoring optional */ }
      }

      // AutoPitch monitor path: mic → AutoPitch DSP → speakers (headphones recommended).
      // The recorded MediaRecorder stream stays raw; the effect is applied on the track / mix.
      if (autoPitch && autoPitch.enabled) {
        createAutoPitchChain(actx, autoPitch).then((chain) => {
          if (!aliveRef.current || !openRef.current || recorderRef.current !== rec) {
            try { chain.dispose(); } catch { /* noop */ }
            return;
          }
          try {
            source.connect(chain.input);
            chain.output.connect(actx.destination);
            apChainRef.current = chain;
          } catch {
            try { chain.dispose(); } catch { /* noop */ }
          }
        }).catch(() => { /* monitoring optional */ });
      }

      const data = new Uint8Array(analyser.fftSize);
      meterRef.current = setInterval(() => {
        const an = analyserRef.current;
        if (!an || !aliveRef.current) return;
        try {
          an.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
          const rms = Math.sqrt(sum / data.length);
          const lvl = Math.max(0, Math.min(1, rms * 3.6));
          setLevels((prev) => { const next = prev.slice(1); next.push(lvl); return next; });
        } catch { /* noop */ }
      }, 85);
    } catch { /* meter is a nice-to-have */ }

    const countInBars = cfg.countIn ? Math.max(1, Math.round(Number(cfg.countInBars) || 1)) : 0;
    const countInPlan = countInBars
      ? countInSchedule({ bpm, timeSignature: doc?.timeSignature }, countInBars)
      : { events: [], duration: 0 };
    const countInMs = countInPlan.duration * 1000;
    const clickLeadMs = countInPlan.events.length ? 70 : 0;
    const punchWaitMs = Math.max(0, (effStart - baseStart) * 1000);
    const delayMs = clickLeadMs + countInMs + punchWaitMs;
    startAtRef.current = effStart;

    // Audible count-in clicks (accented on beat 1), aligned to the waiting period.
    if (countInPlan.events.length) {
      try {
        const actx = getAudioContext();
        try { actx.resume?.(); } catch { /* gesture resumes context */ }
        const dest = actx.createGain();
        dest.gain.value = 1;
        dest.connect(actx.destination);
        clickDestRef.current = dest;
        const t0 = actx.currentTime + clickLeadMs / 1000;
        const level = Math.max(0.05, Math.min(1, Number(cfg.metronomeLevel ?? 0.7)));
        for (const ev of countInPlan.events) {
          const osc = actx.createOscillator();
          const g = actx.createGain();
          osc.frequency.value = ev.accent ? 1568 : 1046;
          const peak = Math.max(0.0001, level * (ev.accent ? 0.55 : 0.32));
          const when = Math.max(actx.currentTime, t0 + ev.time);
          g.gain.setValueAtTime(0.0001, when);
          g.gain.exponentialRampToValueAtTime(peak, when + 0.002);
          g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
          osc.connect(g); g.connect(dest);
          osc.start(when); osc.stop(when + 0.06);
          osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch { /* noop */ } };
          clickNodesRef.current.push(osc);
        }
      } catch { /* count-in audio is best-effort; recording timing still runs */ }
    }

    const beginRecorder = () => {
      if (!aliveRef.current || !openRef.current || recorderRef.current !== rec || discardRef.current) return;
      startedAtRef.current = Date.now();
      try {
        rec.start(120);
      } catch {
        try { rec.start(); } catch {
          discardRef.current = true;
          stopMedia();
          setPhaseSafe('idle');
          setError('Could not start the recorder on this device.');
          return;
        }
      }
      setPhaseSafe('recording');
      timerRef.current = setInterval(() => {
        const sec = (Date.now() - startedAtRef.current) / 1000;
        if (aliveRef.current) setElapsed(sec);
        if (sec >= maxSecRef.current) {
          const r = recorderRef.current;
          if (r && r.state !== 'inactive' && phaseRef.current === 'recording') {
            phaseRef.current = 'processing';
            setPhaseSafe('processing');
            try { r.stop(); } catch { /* noop */ }
          }
        }
      }, 100);
    };

    if (delayMs > 0.02) {
      const label = countInMs > 0 && punchWaitMs <= 0
        ? `Count-in · ${countInBars} bar${countInBars === 1 ? '' : 's'}`
        : punchWaitMs > 0
          ? `Punch-in at ${clockLabel(effStart).slice(0, 5)}`
          : 'Count-in';
      setWaitLabel(label);
      const waitStart = Date.now();
      const waitEnd = waitStart + delayMs;
      setWaitRemain(delayMs / 1000);
      setPhaseSafe('waiting');
      waitTickRef.current = setInterval(() => {
        if (!aliveRef.current) return;
        const remain = Math.max(0, (waitEnd - Date.now()) / 1000);
        setWaitRemain(remain);
        if (remain <= 0) { clearInterval(waitTickRef.current); waitTickRef.current = 0; }
      }, 100);
      waitTimerRef.current = window.setTimeout(() => {
        waitTimerRef.current = 0;
        clearInterval(waitTickRef.current); waitTickRef.current = 0;
        if (aliveRef.current) { setWaitRemain(0); setWaitLabel(''); }
        beginRecorder();
      }, delayMs);
      return;
    }
    beginRecorder();
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (!rec || phaseRef.current !== 'recording') return;
    setPhaseSafe('processing');
    clearInterval(timerRef.current); timerRef.current = 0;
    try { rec.stop(); } catch {
      setPhaseSafe('recording');
    }
  };

  const discard = () => {
    discardRef.current = true;
    stopMedia();
    chunksRef.current = [];
    setPhaseSafe('idle');
    resetTake();
    onCloseRef.current?.();
  };

  const processing = phase === 'processing';
  const recording = phase === 'recording';
  const starting = phase === 'starting';
  const waiting = phase === 'waiting';
  const busyRec = recording || processing || starting || waiting;
  const s = settings || {};
  const punchOutActive = s.punchOut && Number.isFinite(Number(s.punchOutTime));
  const punchInActive = s.punchIn && Number.isFinite(Number(s.punchInTime));
  const fmtOptTime = (v) => {
    const t = Math.max(0, Number(v) || 0);
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  };

  const footer = (
    <div className="rec-foot">
      <div className="rec-foot-note">
        {waiting ? (
          <span className="rec-live is-wait"><span className="rec-dot" /> {waitLabel} · starting in {waitRemain.toFixed(1)}s</span>
        ) : recording ? (
          <span className="rec-live"><span className="rec-dot" /> Recording — placed at {clockLabel(startAt).slice(0, 5)}{punchOutActive ? ` · stops at ${fmtOptTime(s.punchOutTime)}` : ''}{autoPitch?.enabled ? ' · AutoPitch monitor on (use headphones)' : s.monitoring ? ' · monitoring on (use headphones)' : ''}</span>
        ) : processing ? (
          <span><Loader2 size={14} className="spin" /> Processing the take…</span>
        ) : (
          <span><Mic2 size={14} /> Lands at {clockLabel(punchInActive ? Math.max(startAt, Number(s.punchInTime) || 0) : startAt).slice(0, 5)}{targetLabel ? ` on ${targetLabel}` : ' on a new track'}{s.countIn ? ' · count-in on' : ''}{s.monitoring ? ' · monitoring on' : ''}</span>
        )}
      </div>
      <div className="rec-foot-actions">
        {waiting ? (
          <button type="button" className="btn btn-outline-dark" onClick={discard}><Trash2 size={15} /> Cancel count-in</button>
        ) : !recording && !processing && (
          <button type="button" className="btn btn-outline-dark" onClick={discard}>
            <Trash2 size={15} /> Cancel
          </button>
        )}
        {recording ? (
          <>
            <button type="button" className="btn btn-outline-dark" onClick={discard}><Trash2 size={15} /> Discard</button>
            <button type="button" className="btn btn-red" onClick={stopRecording}><Square size={15} fill="currentColor" /> Stop &amp; add take</button>
          </>
        ) : processing ? (
          <button type="button" className="btn btn-outline-dark" disabled><Loader2 size={15} className="spin" /> Processing…</button>
        ) : waiting ? (
          <button type="button" className="btn btn-red" disabled><Loader2 size={15} className="spin" /> {waitLabel} {waitRemain.toFixed(1)}s</button>
        ) : (
          <button type="button" className="btn btn-red" onClick={startRecording} disabled={starting}>
            {starting ? <Loader2 size={16} className="spin" /> : <Mic2 size={17} />}
            {starting ? 'Waiting for mic…' : error ? 'Try recording again' : 'Start recording'}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={() => { if (!processing) discard(); }}
      title="Record a take"
      subtitle="Capture vocals, guitar, a voice memo or any idea straight from your microphone."
      size="md"
      dark
      className="record-modal"
      footer={footer}
    >
      <div className={`rec-body ${recording ? 'is-recording' : ''} ${waiting ? 'is-waiting' : ''}`}>
        {error && (
          <div className="rec-error" role="alert"><AlertCircle size={17} /><span>{error}</span></div>
        )}

        <div className="rec-stage">
          <div className={`rec-mic-ring ${recording ? 'live' : waiting ? 'wait' : ''}`}>
            {recording ? <Mic2 size={34} /> : error ? <MicOff size={34} /> : <Mic2 size={34} />}
          </div>
          <div className="rec-timer" aria-live="off">{clockLabel(recording ? elapsed : processing ? elapsed : 0)}</div>
          <div className="rec-status">
            {recording ? 'Listening…' : waiting ? `${waitLabel} — recording starts in ${waitRemain.toFixed(1)}s` : processing ? 'Decoding your audio…' : starting ? 'Waiting for permission…' : error ? 'Microphone unavailable' : 'Ready when you are'}
          </div>
        </div>

        <div className="rec-meter" aria-hidden="true">
          {levels.map((lv, i) => {
            const active = recording || waiting;
            const h = active ? 10 + lv * 90 : 8;
            return (
              <span
                key={i}
                style={{ height: `${h}%`, opacity: active ? 0.45 + lv * 0.55 : 0.28 }}
                className={active && lv > 0.12 ? 'on' : ''}
              />
            );
          })}
        </div>
        <div className="rec-meter-scale" aria-hidden="true"><span>quiet</span><span>input level</span><span>loud</span></div>

        <div className="rec-opts">
          <button
            type="button"
            className={`rec-opts-toggle ${showOpts ? 'is-open' : ''}`}
            onClick={() => setShowOpts((v) => !v)}
            aria-expanded={showOpts}
            disabled={busyRec}
          >
            <SlidersHorizontal size={13} /> Input, monitoring &amp; punch {s.monitoring ? '· monitor on' : ''}{s.countIn ? ' · count-in' : ''}{punchInActive || punchOutActive ? ` · punch ${punchInActive ? fmtOptTime(s.punchInTime) : '0:00'}–${punchOutActive ? fmtOptTime(s.punchOutTime) : 'end'}` : ''}
          </button>
          {showOpts && (
            <div className="rec-opts-grid">
              <label className="rec-opt-field">
                <span>Input device</span>
                <span className="rec-opt-device">
                  <select value={s.inputDevice || ''} onChange={(e) => onUpdateSettings?.({ inputDevice: e.target.value })} disabled={busyRec} aria-label="Recording input device">
                    <option value="">System default microphone</option>
                    {devices.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
                    {s.inputDevice && !devices.some((d) => d.deviceId === s.inputDevice) && <option value={s.inputDevice}>Saved input (not connected)</option>}
                  </select>
                  <button type="button" className="rec-opt-refresh" onClick={refreshDevices} disabled={busyRec} aria-label="Refresh input devices" title="Refresh input devices"><RefreshCw size={12} /></button>
                </span>
                {devices.length === 0 && <small>Device names appear after mic permission is granted.</small>}
              </label>
              <div className="rec-opt-checks">
                <label className="rec-opt-check">
                  <input type="checkbox" checked={Boolean(s.monitoring)} onChange={(e) => onUpdateSettings?.({ monitoring: e.target.checked })} disabled={busyRec} />
                  <span><Headphones size={12} /> Input monitoring</span>
                </label>
                <label className="rec-opt-check">
                  <input type="checkbox" checked={Boolean(s.countIn)} onChange={(e) => onUpdateSettings?.({ countIn: e.target.checked })} disabled={busyRec} />
                  <span>Count-in {s.countInBars && s.countInBars > 1 ? `(${s.countInBars} bars)` : '(1 bar)'}</span>
                </label>
                <label className="rec-opt-check">
                  <input type="checkbox" checked={Boolean(s.punchIn)} onChange={(e) => onUpdateSettings?.({ punchIn: e.target.checked })} disabled={busyRec} />
                  <span>Punch in</span>
                  {s.punchIn && (
                    <input
                      type="number" min="0" step="0.1" className="rec-opt-time" value={s.punchInTime ?? 0}
                      onChange={(e) => { const v = Math.max(0, Number(e.target.value) || 0); onUpdateSettings?.({ punchInTime: Math.round(v * 100) / 100 }); }}
                      disabled={busyRec} aria-label="Punch-in time in seconds"
                    />
                  )}
                </label>
                <label className="rec-opt-check">
                  <input type="checkbox" checked={Boolean(s.punchOut)} onChange={(e) => onUpdateSettings?.({ punchOut: e.target.checked })} disabled={busyRec} />
                  <span>Punch out</span>
                  {s.punchOut && (
                    <input
                      type="number" min="0" step="0.1" className="rec-opt-time" value={s.punchOutTime ?? 0}
                      onChange={(e) => { const v = Math.max(0, Number(e.target.value) || 0); onUpdateSettings?.({ punchOutTime: Math.round(v * 100) / 100 }); }}
                      disabled={busyRec} aria-label="Punch-out time in seconds"
                    />
                  )}
                </label>
              </div>
              <p className="rec-opt-hint">Count-in plays one bar before the take (at {Math.round(bpm)} BPM). Punch-in moves the take start to the punch-in time; punch-out stops recording automatically. Monitoring plays the mic through your speakers — wear headphones to avoid feedback.</p>
            </div>
          )}
        </div>

        <ul className="rec-tips">
          <li>Find a quiet spot and keep the mic a hand-width from your mouth or instrument.</li>
          <li>Recording stops automatically when the modal finishes — then the take is uploaded to your project.</li>
          <li>Headphones help avoid feedback while recording over other tracks.</li>
          {autoPitch?.enabled && (
            <li>AutoPitch live monitoring is on for this take — wear headphones so the pitch-shifted voice doesn’t bleed back into the mic.</li>
          )}
        </ul>
        <span className="rec-max">Limit {formatDuration(MAX_REC_SECONDS)} per take</span>
      </div>
    </Modal>
  );
}
