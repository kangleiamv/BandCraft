import React, { useEffect, useRef, useState } from 'react';
import { Download, FileAudio, FileMusic, FileUp, FolderOpen, Layers, Loader2, Music2, Save } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { EXPORT_DEPTHS, EXPORT_FORMATS, EXPORT_SAMPLE_RATES, FLAC_DEPTHS } from './model.js';
import { exportLabel, resolveExportOptions } from './projectFile.js';
import { useI18n } from './I18nContext.jsx';

const RATE_LABEL = (r) => `${(r / 1000).toFixed(r % 1000 ? 1 : 0)} kHz`;
const DEPTH_LABEL = (d) => (d === '32f' ? '32-bit float' : d === '64f' ? '64-bit float' : `${d}-bit PCM`);

function depthOf(settings) {
  if (settings.float === '64f') return '64f';
  if (settings.float === '32f') return '32f';
  if (String(settings.bitDepth) === '64') return '64f';
  if (String(settings.bitDepth) === '32') return '32';
  if (String(settings.bitDepth) === '16') return '16';
  return '24';
}

/**
 * Export & Import hub: mixdown (WAV/AIFF/FLAC · 16/24/32-bit PCM or 32/64-bit
 * float · 44.1/48/96/192 kHz), stems ZIP, .bcproj project bundles and MIDI files.
 */
export default function ExportModal({
  open, onClose, doc, mixing = false, onUpdateSettings, onMixdown, onStemsExport,
  onExportProject, onImportProject, onExportMidi, onImportMidi, onOpenImportAudio, onOpenLoops,
}) {
  const { tr } = useI18n();
  const s = doc?.settings || {};
  const [format, setFormat] = useState('wav');
  const [depth, setDepth] = useState('24');
  const [sampleRate, setSampleRate] = useState(44100);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const projRef = useRef(null);
  const midiRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setFormat(['wav', 'aiff', 'flac'].includes(s.exportFormat) ? s.exportFormat : 'wav');
    setDepth(depthOf(s));
    setSampleRate(EXPORT_SAMPLE_RATES.includes(Number(s.sampleRate)) ? Number(s.sampleRate) : 44100);
    setNotice('');
    setBusy('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || !doc) return null;
  const isAiff = format === 'aiff';
  const isFlac = format === 'flac';
  const flacDepth = FLAC_DEPTHS.includes(depth) ? depth : '24';
  const overrides = isAiff
    ? { format: 'aiff', depth: '16', float: null, bitDepth: 16, sampleRate }
    : isFlac
      ? { format: 'flac', depth: flacDepth, float: null, bitDepth: Number(flacDepth), sampleRate }
      : { format: 'wav', depth, bitDepth: depth === '32f' || depth === '64f' ? Number(depth.slice(0, 2)) : Number(depth), float: depth === '32f' || depth === '64f' ? depth : null, sampleRate };
  const preview = resolveExportOptions(s, overrides);
  const label = exportLabel(preview);

  const runMix = async (stems) => {
    if (busy || mixing) return;
    setNotice('');
    setBusy(stems ? 'stems' : 'mix');
    try {
      const res = stems ? await onStemsExport(overrides) : await onMixdown(overrides);
      if (res) setNotice(stems ? 'Stems ZIP downloaded.' : `Mix downloaded (${label}).`);
    } finally { setBusy(''); }
  };

  const remember = () => {
    onUpdateSettings?.({
      exportFormat: format, sampleRate,
      bitDepth: preview.bitDepth, float: preview.float,
    });
    setNotice(`Saved ${label} as the project export default.`);
  };

  const importProject = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy('import-project'); setNotice('');
    try {
      await new Promise((r) => setTimeout(r, 30));
      const ok = await onImportProject?.(file);
      if (ok) onClose?.();
    } finally { setBusy(''); }
  };

  const importMidi = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy('import-midi'); setNotice('');
    try {
      const res = await onImportMidi?.(file);
      setNotice(res?.length ? `Imported ${res.length} MIDI track${res.length === 1 ? '' : 's'} at the playhead.` : 'MIDI import finished.');
    } finally { setBusy(''); }
  };

  const exportProj = async () => {
    if (busy) return;
    setBusy('project');
    try { await onExportProject?.(); setNotice('Project bundle downloaded.'); } finally { setBusy(''); }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('export')}
      subtitle="Render your mix, stems, project file or MIDI — or bring files back in."
      size="lg"
      footer={<div className="st-modal-foot"><span className="st-hint">{notice || 'Mixdowns include instruments, AutoPitch, effects, buses, automation, LFOs and tempo changes.'}</span><button type="button" className="btn btn-dark" onClick={onClose}>{tr('close')}</button></div>}
    >
      <div className="exp-grid">
        <section className="exp-card exp-wide">
          <h3><Download size={15} /> Mixdown &amp; stems</h3>
          <div className="exp-row">
            <label>Format
              <select value={format} onChange={(e) => {
                const next = e.target.value;
                setFormat(next);
                if (next === 'aiff') setDepth('16');
                else if (next === 'flac') setDepth(FLAC_DEPTHS.includes(depth) ? depth : '24');
              }} aria-label="Export format">
                {EXPORT_FORMATS.map((f) => <option key={f} value={f}>{f === 'aiff' ? 'AIFF' : f === 'flac' ? 'FLAC' : 'WAV'}</option>)}
              </select>
            </label>
            <label>Bit depth
              <select value={isAiff ? '16' : isFlac ? flacDepth : depth} onChange={(e) => setDepth(e.target.value)} disabled={isAiff} aria-label="Bit depth">
                {EXPORT_DEPTHS.map((d) => <option key={d} value={d} disabled={isFlac && !FLAC_DEPTHS.includes(d)}>{DEPTH_LABEL(d)}</option>)}
              </select>
            </label>
            <label>Sample rate
              <select value={sampleRate} onChange={(e) => setSampleRate(Number(e.target.value))} aria-label="Sample rate">
                {EXPORT_SAMPLE_RATES.map((r) => <option key={r} value={r}>{RATE_LABEL(r)}</option>)}
              </select>
            </label>
          </div>
          <div className="exp-actions">
            <button type="button" className="btn btn-red" onClick={() => runMix(false)} disabled={Boolean(busy) || mixing}>
              {busy === 'mix' || mixing ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
              {busy === 'mix' || mixing ? 'Rendering…' : `Export mix · ${label}`}
            </button>
            <button type="button" className="btn btn-outline-dark" onClick={() => runMix(true)} disabled={Boolean(busy) || mixing} title="Master plus one audio stem per audible track, bundled as a ZIP">
              {busy === 'stems' ? <Loader2 size={15} className="spin" /> : <Layers size={15} />}
              {busy === 'stems' ? 'Rendering stems…' : 'Export stems ZIP'}
            </button>
            <button type="button" className="btn btn-outline-dark btn-sm" onClick={remember} disabled={Boolean(busy)} title="Store this format, depth and sample rate in project settings">
              <Save size={14} /> Remember as default
            </button>
          </div>
          {isAiff && <p className="set-note">AIFF exports are 16-bit PCM; choose WAV for 24/32-bit or 32/64-bit float.</p>}
          {isFlac && <p className="set-note">FLAC exports are lossless 16- or 24-bit PCM compressed in-browser with the built-in encoder; choose WAV for 32/64-bit float.</p>}
        </section>

        <section className="exp-card">
          <h3><FolderOpen size={15} /> {tr('projectFile')}</h3>
          <p className="set-note">A <code>.bcproj</code> bundle is a ZIP with the project document plus every uploaded audio file, so it opens anywhere.</p>
          <div className="exp-actions">
            <button type="button" className="btn btn-outline-dark" onClick={exportProj} disabled={Boolean(busy)}>
              {busy === 'project' ? <Loader2 size={15} className="spin" /> : <FileUp size={15} />} Export project (.bcproj)
            </button>
            <button type="button" className="btn btn-outline-dark" onClick={() => projRef.current?.click()} disabled={Boolean(busy)}>
              {busy === 'import-project' ? <Loader2 size={15} className="spin" /> : <FolderOpen size={15} />} {busy === 'import-project' ? 'Importing…' : 'Import project'}
            </button>
          </div>
          <input ref={projRef} type="file" accept=".bcproj,.blproj,.zip,application/zip" className="st-file-input" onChange={importProject} tabIndex={-1} aria-hidden="true" />
        </section>

        <section className="exp-card">
          <h3><FileMusic size={15} /> MIDI</h3>
          <p className="set-note">MIDI clips export as a Standard MIDI File with tempo &amp; meter. Imports create instrument tracks at the playhead.</p>
          <div className="exp-actions">
            <button type="button" className="btn btn-outline-dark" onClick={() => onExportMidi?.()} disabled={Boolean(busy) || !doc.clips.some((c) => c.kind === 'midi' && c.notes?.length)}>
              <FileMusic size={15} /> Export MIDI (.mid)
            </button>
            <button type="button" className="btn btn-outline-dark" onClick={() => midiRef.current?.click()} disabled={Boolean(busy)}>
              {busy === 'import-midi' ? <Loader2 size={15} className="spin" /> : <Music2 size={15} />} {busy === 'import-midi' ? 'Importing…' : 'Import MIDI'}
            </button>
          </div>
          <input ref={midiRef} type="file" accept=".mid,.midi,audio/midi,audio/x-midi" className="st-file-input" onChange={importMidi} tabIndex={-1} aria-hidden="true" />
        </section>

        <section className="exp-card exp-wide">
          <h3><FileAudio size={15} /> Audio &amp; sound library</h3>
          <div className="exp-actions">
            <button type="button" className="btn btn-outline-dark" onClick={() => { onClose?.(); onOpenImportAudio?.(); }}>
              <FileAudio size={15} /> {tr('import')} audio files
            </button>
            <button type="button" className="btn btn-outline-dark" onClick={() => { onClose?.(); onOpenLoops?.(); }}>
              <Music2 size={15} /> {tr('loopsBrowser')}
            </button>
          </div>
          <p className="set-note">Audio import accepts WAV, MP3, M4A, OGG, WebM, AAC and FLAC; loops from the built-in library follow your project tempo.</p>
        </section>
      </div>
    </Modal>
  );
}
