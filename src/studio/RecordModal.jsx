import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Mic2, MicOff, Square, Trash2 } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { formatDuration } from '../utils.js';
import { decodeBlob, getAudioContext } from './audio.js';
import { createAutoPitchChain } from './autopitch.js';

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
export default function RecordModal({ open, onClose, onRecorded, startAt = 0, targetLabel = '', autoPitch = null }) {
  const [phase, setPhase] = useState('idle'); // idle | starting | recording | processing
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState(() => new Array(METER_BARS).fill(0));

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
  const startAtRef = useRef(startAt);
  const onRecordedRef = useRef(onRecorded);
  const onCloseRef = useRef(onClose);

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { startAtRef.current = startAt; }, [startAt]);
  useEffect(() => { onRecordedRef.current = onRecorded; onCloseRef.current = onClose; });

  const setPhaseSafe = useCallback((p) => {
    phaseRef.current = p;
    if (aliveRef.current) setPhase(p);
  }, []);

  const stopMedia = useCallback(() => {
    clearInterval(timerRef.current); timerRef.current = 0;
    clearInterval(meterRef.current); meterRef.current = 0;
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

    setPhaseSafe('starting');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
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
      if (sec >= MAX_REC_SECONDS) {
        const r = recorderRef.current;
        if (r && r.state !== 'inactive' && phaseRef.current === 'recording') {
          phaseRef.current = 'processing';
          setPhaseSafe('processing');
          try { r.stop(); } catch { /* noop */ }
        }
      }
    }, 100);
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

  const footer = (
    <div className="rec-foot">
      <div className="rec-foot-note">
        {recording ? (
          <span className="rec-live"><span className="rec-dot" /> Recording — takes up to 3 minutes, placed at {clockLabel(startAt).slice(0, 5)}{autoPitch?.enabled ? ' · AutoPitch monitor on (use headphones)' : ''}</span>
        ) : processing ? (
          <span><Loader2 size={14} className="spin" /> Processing the take…</span>
        ) : (
          <span><Mic2 size={14} /> Up to 3 minutes · lands at {clockLabel(startAt).slice(0, 5)}{targetLabel ? ` on ${targetLabel}` : ' on a new track'}</span>
        )}
      </div>
      <div className="rec-foot-actions">
        {!recording && !processing && (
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
      <div className={`rec-body ${recording ? 'is-recording' : ''}`}>
        {error && (
          <div className="rec-error" role="alert"><AlertCircle size={17} /><span>{error}</span></div>
        )}

        <div className="rec-stage">
          <div className={`rec-mic-ring ${recording ? 'live' : ''}`}>
            {recording ? <Mic2 size={34} /> : error ? <MicOff size={34} /> : <Mic2 size={34} />}
          </div>
          <div className="rec-timer" aria-live="off">{clockLabel(recording ? elapsed : processing ? elapsed : 0)}</div>
          <div className="rec-status">
            {recording ? 'Listening…' : processing ? 'Decoding your audio…' : starting ? 'Waiting for permission…' : error ? 'Microphone unavailable' : 'Ready when you are'}
          </div>
        </div>

        <div className="rec-meter" aria-hidden="true">
          {levels.map((lv, i) => {
            const h = recording ? 10 + lv * 90 : 8;
            return (
              <span
                key={i}
                style={{ height: `${h}%`, opacity: recording ? 0.45 + lv * 0.55 : 0.28 }}
                className={recording && lv > 0.12 ? 'on' : ''}
              />
            );
          })}
        </div>
        <div className="rec-meter-scale" aria-hidden="true"><span>quiet</span><span>input level</span><span>loud</span></div>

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
