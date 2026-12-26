import React, { useCallback, useEffect, useState } from 'react';
import { Headphones, Info, Languages, Mic2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { getAudioContext } from './audio.js';
import { LANGUAGES, languageLabel } from './i18n.js';
import { EXPORT_DEPTHS, EXPORT_FORMATS, EXPORT_SAMPLE_RATES, FLAC_DEPTHS } from './model.js';
import { useI18n } from './I18nContext.jsx';

const RATE_LABEL = (r) => `${(r / 1000).toFixed(r % 1000 ? 1 : 0)} kHz`;
const DEPTH_LABEL = (d) => (d === '32f' ? '32-bit float' : d === '64f' ? '64-bit float' : `${d}-bit PCM`);

function Toggle({ checked, onChange, label, hint }) {
  return (
    <label className="set-toggle">
      <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <span className="set-toggle-text"><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
    </label>
  );
}

/**
 * Audio & project settings: metronome / count-in / loop / punch in-out, input
 * monitoring, audio devices, default export format, and UI language. Every
 * option persists in doc.settings and is honoured by transport and exports.
 */
export default function SettingsModal({ open, onClose, doc, onUpdateSettings }) {
  const { tr } = useI18n();
  const s = doc?.settings || {};
  const [inputs, setInputs] = useState([]);
  const [outputs, setOutputs] = useState([]);
  const [deviceNote, setDeviceNote] = useState('');
  const [sinkNote, setSinkNote] = useState('');

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setDeviceNote('This browser cannot list audio devices. Metronome, loop and export settings still apply.');
      return;
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const ins = all.filter((d) => d.kind === 'audioinput');
      const outs = all.filter((d) => d.kind === 'audiooutput');
      setInputs(ins); setOutputs(outs);
      const unnamed = [...ins, ...outs].some((d) => !d.label);
      setDeviceNote(unnamed
        ? 'Device names are hidden until microphone permission is granted. Start a recording once to unlock labels.'
        : `${ins.length} input${ins.length === 1 ? '' : 's'} · ${outs.length} output${outs.length === 1 ? '' : 's'} found.`);
    } catch (err) {
      setDeviceNote(err?.message || 'Could not list audio devices.');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    refreshDevices();
    const md = navigator.mediaDevices;
    if (md?.addEventListener) { md.addEventListener('devicechange', refreshDevices); return () => md.removeEventListener('devicechange', refreshDevices); }
    return undefined;
  }, [open, refreshDevices]);

  const patch = (p) => onUpdateSettings?.(p);

  const pickOutput = async (id) => {
    patch({ outputDevice: id });
    setSinkNote('');
    if (!id) return;
    try {
      const ctx = getAudioContext();
      if (ctx && typeof ctx.setSinkId === 'function') {
        await ctx.setSinkId(id);
        setSinkNote('Playback output switched to the selected device.');
      } else {
        setSinkNote('Saved the preferred output, but this browser (Android WebView) cannot switch audio outputs from a web app — use your system audio settings.');
      }
    } catch (err) {
      setSinkNote(`Saved the preference, but output switching failed: ${err?.message || 'not allowed'}.`);
    }
  };

  if (!open || !doc) return null;
  const num = (key, min, max) => ({
    value: s[key] ?? 0,
    onChange: (e) => { const v = Math.min(max, Math.max(min, Number(e.target.value))); if (Number.isFinite(v)) patch({ [key]: Math.round(v * 100) / 100 }); },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('settings')}
      subtitle="Transport behaviour, recording, exports and language — saved with your project."
      size="lg"
      footer={<div className="st-modal-foot"><span className="st-hint">Changes save automatically with the project.</span><button type="button" className="btn btn-dark" onClick={onClose}>{tr('close')}</button></div>}
    >
      <div className="set-grid">
        <section className="set-card">
          <h3><SlidersHorizontal size={15} /> Transport &amp; metronome</h3>
          <Toggle checked={s.metronome} onChange={(v) => patch({ metronome: v })} label={tr('metronome')} hint="Audible click on every beat during playback, accented on beat 1." />
          {s.metronome && (
            <label className="set-field">Click level
              <input type="range" min="0.1" max="1" step="0.05" {...num('metronomeLevel', 0.1, 1)} />
              <span>{Math.round((s.metronomeLevel ?? 0.7) * 100)}%</span>
            </label>
          )}
          <Toggle checked={s.countIn} onChange={(v) => patch({ countIn: v })} label="Count-in before playback" hint="One bar of clicks before the song starts." />
          {s.countIn && (
            <label className="set-field">Count-in bars
              <select value={s.countInBars ?? 1} onChange={(e) => patch({ countInBars: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} bar{n === 1 ? '' : 's'}</option>)}
              </select>
            </label>
          )}
          <Toggle checked={s.loop} onChange={(v) => patch({ loop: v })} label="Loop playback" hint="Repeat the section between the locators / whole song." />
        </section>

        <section className="set-card">
          <h3><Headphones size={15} /> Recording &amp; monitoring</h3>
          <Toggle checked={s.monitoring} onChange={(v) => patch({ monitoring: v })} label="Input monitoring" hint="Hear the microphone input while recording — use headphones to avoid feedback." />
          <Toggle checked={s.punchIn} onChange={(v) => patch({ punchIn: v })} label="Punch in" />
          {s.punchIn && (
            <label className="set-field">Punch-in time (s)
              <input type="number" min="0" step="0.1" className="set-num" {...num('punchInTime', 0, 36000)} />
            </label>
          )}
          <Toggle checked={s.punchOut} onChange={(v) => patch({ punchOut: v })} label="Punch out" hint="Recording finishes automatically at the punch-out time." />
          {s.punchOut && (
            <label className="set-field">Punch-out time (s)
              <input type="number" min="0" step="0.1" className="set-num" {...num('punchOutTime', 0, 36000)} />
            </label>
          )}
        </section>

        <section className="set-card">
          <h3><Mic2 size={15} /> Audio devices</h3>
          <label className="set-field stack">Input device
            <select value={s.inputDevice || ''} onChange={(e) => patch({ inputDevice: e.target.value })}>
              <option value="">System default microphone</option>
              {inputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
              {s.inputDevice && !inputs.some((d) => d.deviceId === s.inputDevice) && <option value={s.inputDevice}>Saved input (not connected)</option>}
            </select>
          </label>
          <label className="set-field stack">Output device
            <select value={s.outputDevice || ''} onChange={(e) => pickOutput(e.target.value)}>
              <option value="">System default output</option>
              {outputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Speakers ${i + 1}`}</option>)}
              {s.outputDevice && !outputs.some((d) => d.deviceId === s.outputDevice) && <option value={s.outputDevice}>Saved output (not connected)</option>}
            </select>
          </label>
          <button type="button" className="btn btn-sm btn-outline-dark" onClick={refreshDevices}><RefreshCw size={13} /> Refresh devices</button>
          {deviceNote && <p className="set-note">{deviceNote}</p>}
          {sinkNote && <p className="set-note">{sinkNote}</p>}
        </section>

        <section className="set-card">
          <h3><Languages size={15} /> Export defaults &amp; language</h3>
          <label className="set-field">Format
            <select value={s.exportFormat || 'wav'} onChange={(e) => {
              const v = e.target.value;
              if (v === 'flac' && !FLAC_DEPTHS.includes(String(s.float ? '' : s.bitDepth))) patch({ exportFormat: v, bitDepth: 24, float: null });
              else patch({ exportFormat: v });
            }}>
              {EXPORT_FORMATS.map((f) => <option key={f} value={f}>{f === 'aiff' ? 'AIFF (16-bit)' : f === 'flac' ? 'FLAC (lossless)' : 'WAV'}</option>)}
            </select>
          </label>
          <label className="set-field">Bit depth
            <select value={s.float === '64f' ? '64f' : s.float === '32f' ? '32f' : String(s.bitDepth || 24)} onChange={(e) => {
              const v = e.target.value;
              if (v === '64f') patch({ float: '64f', bitDepth: 64 });
              else if (v === '32f') patch({ float: '32f', bitDepth: 32 });
              else patch({ float: null, bitDepth: Number(v) });
            }} disabled={s.exportFormat === 'aiff'}>
              {EXPORT_DEPTHS.map((d) => <option key={d} value={d} disabled={s.exportFormat === 'flac' && !FLAC_DEPTHS.includes(d)}>{DEPTH_LABEL(d)}</option>)}
            </select>
          </label>
          <label className="set-field">Sample rate
            <select value={s.sampleRate || 44100} onChange={(e) => patch({ sampleRate: Number(e.target.value) })}>
              {EXPORT_SAMPLE_RATES.map((r) => <option key={r} value={r}>{RATE_LABEL(r)}</option>)}
            </select>
          </label>
          <label className="set-field">Language
            <select value={s.language || 'en'} onChange={(e) => patch({ language: e.target.value })}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{languageLabel(l.code)} · {l.label}</option>)}
            </select>
          </label>
          <p className="set-note"><Info size={13} /> High sample rates and float depths are rendered by the built-in offline engine. Studio speakers, instruments and effects run at the project rate; hardware-limited features (physical USB multi-channel, 192 kHz monitoring, VST3 plug-ins, NAM/TONE3000 model inference) are not available in this browser build.</p>
        </section>
      </div>
    </Modal>
  );
}
