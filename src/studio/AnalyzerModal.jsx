import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, BarChart3, Layers, Loader2, Mic2, Music2, Square, Waves } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { getAudioContext, loadAudioBuffer, renderMix, resumeAudio } from './audio.js';
import { detectPitch, spectrumBands, tuneInfoFromFreq } from './tuner.js';
import { detectKey } from './keyDetect.js';
import { useI18n } from './I18nContext.jsx';

const BANDS = 48;
const MIN_DB = -78;
const HISTORY = 34;

function dbNorm(db) {
  return Math.max(0, Math.min(1, (db - MIN_DB) / (0 - MIN_DB)));
}

function drawSpectrum(canvas, bands, history, view3d, peakDb) {
  const ctx = canvas.getContext('2d');
  if (!ctx || !bands?.db?.length) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(240, canvas.clientWidth || 600);
  const h = Math.max(180, canvas.clientHeight || 300);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#14161c'); bg.addColorStop(1, '#0b0d11');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);

  const padL = 36; const padR = 10; const padT = 14; const padB = 22;
  const plotW = w - padL - padR; const plotH = h - padT - padB;

  // Grid / dB labels
  ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(255,255,255,0.45)'; ctx.font = '10px ui-monospace, monospace';
  for (let d = 0; d >= MIN_DB; d -= 13) {
    const y = padT + plotH * (1 - dbNorm(d));
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(`${d}`, 4, y + 3);
  }

  const n = bands.db.length;
  if (view3d) {
    // 3D waterfall: historical frames recede up and to the right.
    const frames = history.length;
    const depthX = Math.min(46, plotW * 0.16);
    const depthY = Math.min(84, plotH * 0.34);
    const rowW = plotW - depthX;
    const rowH = plotH - depthY;
    for (let f = 0; f < frames; f++) {
      const frame = history[f];
      const age = (frames - 1 - f) / Math.max(1, HISTORY - 1); // 0 newest, 1 oldest
      const ox = padL + depthX * age;
      const baseY = padT + depthY + rowH - depthY * age;
      const alpha = 1 - age * 0.78;
      const bw = rowW / n;
      for (let i = 0; i < n; i++) {
        const v = dbNorm(frame[i]);
        const bh = Math.max(1, v * rowH * 0.72);
        const hue = 190 - v * 190; // cyan → magenta/red
        ctx.fillStyle = `hsla(${hue}, 90%, ${34 + v * 26}%, ${alpha})`;
        ctx.fillRect(ox + i * bw, baseY - bh, Math.max(1.2, bw - 1), bh);
        ctx.fillStyle = `hsla(${hue}, 80%, 30%, ${alpha * 0.55})`;
        ctx.fillRect(ox + i * bw + 1, baseY - bh - 4 * (1 - age), Math.max(1, bw - 1.4), 3);
      }
    }
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillText(`3D waterfall · ${frames} frames · peak ${Math.round(peakDb)} dBFS`, padL, h - 6);
  } else {
    const smooth = [];
    for (let i = 0; i < n; i++) {
      const prev = i > 0 ? bands.db[i - 1] : bands.db[i];
      smooth.push(dbNorm(prev) * 0.25 + dbNorm(bands.db[i]) * 0.5 + dbNorm(bands.db[Math.min(n - 1, i + 1)]) * 0.25);
    }
    const bw = plotW / n;
    for (let i = 0; i < n; i++) {
      const v = smooth[i];
      const bh = Math.max(2, v * plotH);
      const x = padL + i * bw;
      const grad = ctx.createLinearGradient(0, padT + plotH - bh, 0, padT + plotH);
      grad.addColorStop(0, '#ffd166');
      grad.addColorStop(0.35, '#f12c18');
      grad.addColorStop(1, '#5b1ea8');
      ctx.fillStyle = grad;
      roundRect(ctx, x + 1, padT + plotH - bh, Math.max(2, bw - 2), bh, 2);
      ctx.fill();
      // Reflection
      const ref = ctx.createLinearGradient(0, padT + plotH, 0, padT + plotH + Math.min(28, bh * 0.35));
      ref.addColorStop(0, 'rgba(241,44,24,0.22)'); ref.addColorStop(1, 'rgba(241,44,24,0)');
      ctx.fillStyle = ref;
      ctx.fillRect(x + 1, padT + plotH + 1, Math.max(2, bw - 2), Math.min(28, bh * 0.35));
    }
    // Peak line
    ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1.2; ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = padL + (i + 0.5) * bw;
      const y = padT + plotH - smooth[i] * plotH;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Frequency labels
    ctx.fillStyle = 'rgba(255,255,255,0.45)'; ctx.font = '10px ui-monospace, monospace';
    const marks = [0, Math.floor(n * 0.25), Math.floor(n * 0.5), Math.floor(n * 0.75), n - 1];
    for (const i of marks) {
      const f = bands.freqs?.[i] || 0;
      const label = f >= 1000 ? `${(f / 1000).toFixed(1)}k` : `${Math.round(f)}`;
      ctx.fillText(`${label} Hz`, Math.min(w - padR - 40, padL + i * bw), h - 6);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText(`2D spectrum · ${n} bands · peak ${Math.round(peakDb)} dBFS`, padL, 11);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function sliceMono(buffer, atTime, frames = 4096) {
  const sr = buffer.sampleRate;
  const start = Math.max(0, Math.min(buffer.length - 1, Math.floor(atTime * sr)));
  const len = Math.min(frames, buffer.length - start);
  const mono = new Float32Array(len);
  const chs = Math.min(2, buffer.numberOfChannels);
  for (let c = 0; c < chs; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += data[start + i] / chs;
  }
  return mono;
}

/* ------------------------------------------------------------------ */
/* Chromatic tuner panel                                               */
/* ------------------------------------------------------------------ */

function TunerReadout({ info, active }) {
  const cents = info ? Math.max(-50, Math.min(50, info.cents)) : 0;
  const pct = 50 + cents; // 0..100
  return (
    <div className={`an-tuner ${active ? 'is-live' : ''}`}>
      <div className="an-tuner-note">
        <strong>{info ? info.note : '—'}</strong>
        <small>{info ? `${info.label} · ${info.freq.toFixed(1)} Hz` : active ? 'Listening for a pitch…' : 'Start the tuner to detect pitch'}</small>
      </div>
      <div className="an-tuner-meter" aria-hidden="true">
        <span className="an-tuner-center" />
        <span className={`an-tuner-needle ${info?.inTune ? 'in-tune' : ''}`} style={{ left: `${pct}%` }} />
      </div>
      <div className="an-tuner-scale" aria-hidden="true"><span>−50¢</span><span>0</span><span>+50¢</span></div>
      <div className={`an-tuner-verdict ${info?.inTune ? 'ok' : ''}`}>
        {info ? (info.inTune ? 'In tune' : info.cents < 0 ? `Flat by ${Math.abs(info.cents)} cents` : `Sharp by ${info.cents} cents`) : '—'}
      </div>
    </div>
  );
}

/**
 * Real-time 2D / 3D spectrum analyzer + chromatic tuner.
 * Sources: microphone/line input (live) or an offline-rendered project mix.
 */
export default function AnalyzerModal({ open, onClose, doc, playhead = 0 }) {
  const { tr } = useI18n();
  const [view3d, setView3d] = useState(false);
  const [source, setSource] = useState('mic');
  const [running, setRunning] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [status, setStatus] = useState('Ready');
  const [tuner, setTuner] = useState(null);
  const [peak, setPeak] = useState(MIN_DB);
  const [progress, setProgress] = useState(0);
  const [hasData, setHasData] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyResult, setKeyResult] = useState(null);
  // Channels of the last rendered project mix, reused by Detect key while the doc is unchanged.
  const mixDataRef = useRef(null);

  const canvasRef = useRef(null);
  const rafRef = useRef(0);
  const stopRef = useRef(null);
  const streamRef = useRef(null);
  const bandsRef = useRef(null);
  const historyRef = useRef([]);
  const view3dRef = useRef(view3d);
  view3dRef.current = view3d;
  const aliveRef = useRef(true);

  const teardown = useCallback(() => {
    cancelAnimationFrame(rafRef.current); rafRef.current = 0;
    const stop = stopRef.current; stopRef.current = null;
    if (stop) { try { stop(); } catch { /* noop */ } }
    const stream = streamRef.current; streamRef.current = null;
    if (stream) { for (const t of stream.getTracks()) { try { t.stop(); } catch { /* noop */ } } }
    setRunning(false);
    setTuner(null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; teardown(); };
  }, [teardown]);

  useEffect(() => {
    if (!open) {
      teardown(); setStatus('Ready'); setProgress(0); historyRef.current = []; bandsRef.current = null; setHasData(false);
      setKeyResult(null); setKeyBusy(false); mixDataRef.current = null;
    }
  }, [open, teardown]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const bands = bandsRef.current;
    if (!canvas || !bands) return;
    drawSpectrum(canvas, bands, historyRef.current.slice(-HISTORY), view3dRef.current, bands.peakDb);
  }, []);

  // Repaint when toggling 2D/3D.
  useEffect(() => { if (running) paint(); }, [view3d, running, paint]);

  const pushBands = useCallback((bands) => {
    if (!bandsRef.current) setHasData(true);
    bandsRef.current = bands;
    const hist = historyRef.current;
    hist.push(Float32Array.from(bands.db));
    if (hist.length > HISTORY) hist.shift();
    setPeak(bands.peakDb);
    paint();
  }, [paint]);

  const startMic = useCallback(async () => {
    teardown();
    setStatus('Requesting microphone…');
    if (!navigator.mediaDevices?.getUserMedia) { setStatus('Microphone input is not supported in this browser.'); return; }
    try {
      await resumeAudio();
      const deviceId = doc?.settings?.inputDevice;
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio, video: false }); }
      catch (err) {
        if (deviceId) { delete audio.deviceId; stream = await navigator.mediaDevices.getUserMedia({ audio, video: false }); }
        else throw err;
      }
      if (!aliveRef.current || !open) { for (const t of stream.getTracks()) t.stop(); return; }
      streamRef.current = stream;
      const ctx = getAudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0.72;
      src.connect(analyser);
      const mono = new Float32Array(analyser.fftSize);
      let lastPaint = 0; let lastPitch = 0;
      historyRef.current = [];
      setRunning(true);
      setStatus('Live input');
      const loop = (ts) => {
        if (!aliveRef.current) return;
        rafRef.current = requestAnimationFrame(loop);
        if (ts - lastPaint < 55) return;
        lastPaint = ts;
        analyser.getFloatTimeDomainData(mono);
        const bands = spectrumBands([mono], ctx.sampleRate, { bands: BANDS, frame: 2048 });
        pushBands(bands);
        if (ts - lastPitch > 130) {
          lastPitch = ts;
          const p = detectPitch(mono, ctx.sampleRate, { minFreq: 55, maxFreq: 1800 });
          setTuner(p ? tuneInfoFromFreq(p.freq) : null);
        }
      };
      rafRef.current = requestAnimationFrame(loop);
      stopRef.current = () => { try { src.disconnect(); } catch { /* noop */ } };
    } catch (err) {
      setRunning(false);
      setStatus(err?.name === 'NotAllowedError' ? 'Microphone permission was blocked.' : (err?.message || 'Could not open the microphone.'));
    }
  }, [doc?.settings?.inputDevice, open, pushBands, teardown]);

  const startMix = useCallback(async () => {
    teardown();
    if (!doc || !doc.clips?.length) { setStatus('Add audio to the timeline first — there is nothing to analyze yet.'); return; }
    setRendering(true); setStatus('Rendering the mix for analysis…');
    try {
      await resumeAudio();
      const mix = await renderMix(doc.tracks, doc.clips, {
        bpm: doc.bpm, resolveBuffer: loadAudioBuffer, timeSignature: doc.timeSignature, tempoMap: doc.tempoMap,
        masterEffects: doc.masterEffects, buses: doc.buses, groups: doc.groups, settings: doc.settings, sampleRate: 44100,
      });
      if (!aliveRef.current || !open) return;
      const buffer = mix.buffer;
      const channels = [buffer.getChannelData(0), buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)];
      const sr = buffer.sampleRate;
      const duration = buffer.duration;
      mixDataRef.current = { doc, channels, sr };
      historyRef.current = [];
      setRendering(false); setRunning(true);
      setStatus(`Project mix · ${duration.toFixed(1)}s`);
      let t = Math.min(duration, Math.max(0, playhead));
      let lastPaint = 0; let lastPitch = 0;
      const loop = (ts) => {
        if (!aliveRef.current) return;
        rafRef.current = requestAnimationFrame(loop);
        if (ts - lastPaint < 60) return;
        lastPaint = ts;
        const bands = spectrumBands(channels, sr, { bands: BANDS, frame: 2048, atTime: t });
        pushBands(bands);
        if (ts - lastPitch > 140) {
          lastPitch = ts;
          const mono = sliceMono(buffer, t, 4096);
          const p = detectPitch(mono, sr, { minFreq: 55, maxFreq: 1800 });
          setTuner(p ? tuneInfoFromFreq(p.freq) : null);
        }
        t += 0.055;
        if (t >= duration) t = 0;
        setProgress(Math.round((t / duration) * 100));
      };
      rafRef.current = requestAnimationFrame(loop);
      stopRef.current = () => { /* nothing else to free */ };
    } catch (err) {
      setRendering(false); setRunning(false);
      setStatus(err?.message || 'Could not render the mix for analysis.');
    }
  }, [doc, open, playhead, pushBands, teardown]);

  const detectMixKey = useCallback(async () => {
    if (!doc || !doc.clips?.length) {
      setKeyResult({ error: 'Add audio to the timeline first — there is nothing to analyze yet.' });
      return;
    }
    setKeyBusy(true);
    setKeyResult(null);
    try {
      let data = mixDataRef.current && mixDataRef.current.doc === doc ? mixDataRef.current : null;
      if (!data) {
        await resumeAudio();
        const mix = await renderMix(doc.tracks, doc.clips, {
          bpm: doc.bpm, resolveBuffer: loadAudioBuffer, timeSignature: doc.timeSignature, tempoMap: doc.tempoMap,
          masterEffects: doc.masterEffects, buses: doc.buses, groups: doc.groups, settings: doc.settings, sampleRate: 44100,
        });
        const buffer = mix.buffer;
        data = {
          doc,
          sr: buffer.sampleRate,
          channels: [buffer.getChannelData(0), buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)],
        };
        mixDataRef.current = data;
      }
      // Let the busy state paint before the synchronous FFT analysis runs.
      await new Promise((r) => setTimeout(r, 30));
      const est = detectKey(data.channels, data.sr);
      if (!aliveRef.current || !open) return;
      setKeyResult(est ? { est } : { empty: true });
    } catch (err) {
      if (aliveRef.current) setKeyResult({ error: err?.message || 'Could not analyze the mix for a key.' });
    } finally {
      if (aliveRef.current) setKeyBusy(false);
    }
  }, [doc, open]);

  if (!open) return null;
  const start = () => (source === 'mix' ? startMix() : startMic());

  return (
    <Modal
      open={open}
      onClose={() => { teardown(); onClose?.(); }}
      title={`${tr('analyzer')} & Tuner`}
      subtitle="Live 2D/3D spectrum visualization, a chromatic tuner and musical key detection — analyze your microphone input or the full project mix."
      size="xl"
      footer={<div className="st-modal-foot"><span className="st-hint">Tip: the tuner works best on a single sustained note or voice.</span><button type="button" className="btn btn-dark" onClick={() => { teardown(); onClose?.(); }}>{tr('close')}</button></div>}
    >
      <div className="an-wrap">
        <div className="an-toolbar">
          <div className="an-seg" role="group" aria-label="Analyzer source">
            <button type="button" className={source === 'mic' ? 'is-on' : ''} onClick={() => { teardown(); setSource('mic'); }}><Mic2 size={14} /> Mic / Line</button>
            <button type="button" className={source === 'mix' ? 'is-on' : ''} onClick={() => { teardown(); setSource('mix'); }}><Layers size={14} /> Project mix</button>
          </div>
          <div className="an-seg" role="group" aria-label="Spectrum view">
            <button type="button" className={!view3d ? 'is-on' : ''} onClick={() => setView3d(false)}><BarChart3 size={14} /> 2D</button>
            <button type="button" className={view3d ? 'is-on' : ''} onClick={() => setView3d(true)}><Waves size={14} /> 3D</button>
          </div>
          {running ? (
            <button type="button" className="btn btn-outline-dark btn-sm" onClick={teardown}><Square size={13} fill="currentColor" /> Stop</button>
          ) : (
            <button type="button" className="btn btn-red btn-sm" onClick={start} disabled={rendering}>
              {rendering ? <Loader2 size={14} className="spin" /> : <Activity size={14} />}
              {rendering ? 'Rendering…' : source === 'mix' ? 'Analyze mix' : 'Start analyzer'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline-dark btn-sm an-key-btn"
            onClick={detectMixKey}
            disabled={keyBusy || rendering}
            title="Estimate the project mix's musical key and scale (Krumhansl–Kessler profile)"
          >
            {keyBusy ? <Loader2 size={14} className="spin" /> : <Music2 size={14} />}
            {keyBusy ? 'Detecting key…' : 'Detect key'}
          </button>
          <span className="an-status">{status}{running && source === 'mix' ? ` · ${progress}%` : ''}</span>
        </div>
        <div className="an-canvas-wrap">
          <canvas ref={canvasRef} className="an-canvas" aria-label="Spectrum analyzer display" />
          {!hasData && !running && (
            <div className="an-placeholder"><Activity size={26} /><strong>Spectrum analyzer</strong><span>Choose a source and press {source === 'mix' ? 'Analyze mix' : 'Start analyzer'} to see {view3d ? 'the 3D waterfall' : 'live frequency bars'} and tuner pitch.</span></div>
          )}
        </div>
        <TunerReadout info={tuner} active={running} />
        {keyResult ? (
          <div className={`an-key ${keyResult.est ? (keyResult.est.sure ? 'is-sure' : 'is-unsure') : 'is-empty'}`} role="status" aria-live="polite">
            {keyResult.est ? (
              <>
                <div className="an-key-main">
                  <span className="an-key-ico" aria-hidden="true"><Music2 size={16} /></span>
                  <div className="an-key-title">
                    <span className="an-key-label">Detected key — project mix</span>
                    <strong className="an-key-name">{keyResult.est.name}</strong>
                  </div>
                  <span className={`an-key-badge ${keyResult.est.sure ? 'is-sure' : ''}`}>
                    {keyResult.est.sure ? 'Confident' : 'Best guess'}
                  </span>
                </div>
                <div className="an-key-meta">
                  <span>Fit <em>{Math.round(keyResult.est.confidence * 100)}%</em></span>
                  <span>Runner-up <em>{keyResult.est.other.name}</em> · {Math.round(keyResult.est.secondConfidence * 100)}%</span>
                  <span className="an-key-scale">Third {keyResult.est.minor ? 'minor' : 'major'} · Krumhansl–Kessler profile</span>
                </div>
                <p className="an-key-hint">
                  {keyResult.est.sure
                    ? 'The mix fits this key clearly across its full length.'
                    : 'Close call — the mix may hover between this key and a relative or parallel key, or change key partway through.'}
                </p>
              </>
            ) : keyResult.empty ? (
              <p className="an-key-hint">No clear pitched content was found in the mix (silence or unpitched audio), so there is no key to report.</p>
            ) : (
              <p className="an-key-hint">{keyResult.error}</p>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
