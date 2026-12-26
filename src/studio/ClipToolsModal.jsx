import React, { useEffect, useState } from 'react';
import {
  AlertCircle, Gauge, Loader2, Music2, RefreshCw, SlidersHorizontal, Sparkles, Timer, TrendingUp, Wand2, Waves,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { clipFadeLengths } from './audio.js';
import { formatClockPrecise } from './model.js';
import { useI18n } from './I18nContext.jsx';

const DEFAULT_CLIP = {
  gain: 1, timeStretch: 1, pitchShift: 0, followTempo: false, origBpm: 0, fadeIn: 0, fadeOut: 0,
};

/** Non-destructive per-clip audio tools: gain, fades, time stretch, pitch shift, follow tempo, normalize, auto split. */
export default function ClipToolsModal({
  open, onClose, doc, clip, track, onUpdateClipAudio, onNormalizeClip, onAutoSplitClip,
}) {
  const { tr } = useI18n();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [origDraft, setOrigDraft] = useState('92');

  const clipId = clip?.id || '';
  useEffect(() => {
    if (!open) return;
    setBusy('');
    setNotice('');
    setError('');
    const curBpm = Math.round(Number(doc?.bpm) || 92);
    setOrigDraft(String(Math.round(Number(clip?.origBpm) || curBpm)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clipId]);

  if (!open || !doc) return null;

  if (!clip) {
    return (
      <Modal open={open} onClose={onClose} title="Clip Tools" size="md">
        <div className="ct-empty">
          <AlertCircle size={22} />
          <h3>This clip is no longer on the timeline</h3>
          <p>It may have been deleted or undone. Pick another audio clip and open Clip Tools again.</p>
        </div>
      </Modal>
    );
  }

  const isMidi = clip.kind === 'midi';
  const gain = Math.min(4, Math.max(0, Number(clip.gain ?? DEFAULT_CLIP.gain)));
  const stretch = Math.min(4, Math.max(0.25, Number(clip.timeStretch ?? DEFAULT_CLIP.timeStretch) || 1));
  const pitch = Math.min(24, Math.max(-24, Number(clip.pitchShift ?? DEFAULT_CLIP.pitchShift) || 0));
  const follow = Boolean(clip.followTempo);
  const clipDur = Math.max(0.2, Number(clip.duration) || 0);
  const { fadeIn, fadeOut } = clipFadeLengths(clip);
  const maxFadeIn = Math.max(0, clipDur - fadeOut);
  const maxFadeOut = Math.max(0, clipDur - fadeIn);
  const docBpm = Math.round(Number(doc.bpm) || 92);
  const origBpm = Math.round(Math.min(240, Math.max(40, Number(clip.origBpm) || docBpm)));
  const patch = (p) => {
    if (isMidi) return;
    setNotice('');
    setError('');
    onUpdateClipAudio?.(clip.id, p);
  };
  const sourceDur = Math.max(Number(clip.sourceDuration) || 0, (Number(clip.offset) || 0) + (Number(clip.duration) || 0) * stretch);
  const offset = Math.max(0, Number(clip.offset) || 0);

  const runAction = async (kind, fn) => {
    if (busy || isMidi) return;
    setBusy(kind);
    setNotice('');
    setError('');
    try {
      const res = await fn?.(clip.id);
      if (kind === 'normalize') {
        setNotice(res === false ? 'Normalize did not change this clip.' : 'Clip normalized toward −1 dBFS. Undo restores the previous gain.');
      } else if (kind === 'split') {
        setNotice(res && res.length > 1 ? `Auto Split created ${res.length} clips from the detected transients.` : 'No clear transients were found to split.');
      }
    } catch (err) {
      setError(err?.message || 'The action could not be completed.');
    } finally {
      setBusy('');
    }
  };

  const footer = (
    <div className="st-modal-foot">
      <span className="st-hint">{isMidi ? 'MIDI clips are edited in the MIDI Editor.' : `Non-destructive · source ${formatClockPrecise(sourceDur)}${offset > 0 ? ` · offset ${formatClockPrecise(offset)}` : ''}`}</span>
      <button type="button" className="btn btn-dark btn-sm" onClick={onClose}>{tr('close')}</button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Clip Tools"
      subtitle={track ? `${clip.name} · ${track.name}` : clip.name}
      size="lg"
      className="ct-modal"
      footer={footer}
    >
      {isMidi ? (
        <div className="ct-empty">
          <Music2 size={22} />
          <h3>MIDI clips don’t use audio Clip Tools</h3>
          <p>Gain, fades, time stretch, pitch shift, normalize and auto split work on recorded or imported audio. Edit notes, velocity and length for this clip in the MIDI Editor.</p>
        </div>
      ) : (
        <div className="ct-grid">
          <section className="ct-card">
            <h3><SlidersHorizontal size={15} /> Level</h3>
            <div className="ct-control">
              <div className="ct-head"><span>Clip gain</span><em>{gain.toFixed(2)}× <small>({gain > 0 ? `${(20 * Math.log10(gain)).toFixed(1)} dB` : '−∞ dB'})</small></em></div>
              <div className="ct-row">
                <input
                  type="range" min="0" max="4" step="0.01" value={gain}
                  onChange={(e) => patch({ gain: Number(e.target.value) })}
                  aria-label="Clip gain"
                />
                <button type="button" className="ct-mini" onClick={() => patch({ gain: 1 })} disabled={Math.abs(gain - 1) < 0.005}>Reset</button>
              </div>
            </div>
            <div className="ct-actions">
              <button
                type="button" className="btn btn-sm btn-dark"
                onClick={() => runAction('normalize', onNormalizeClip)}
                disabled={Boolean(busy) || !clip.audioUrl}
                title="Raise or lower the clip peak toward −1 dBFS"
              >
                {busy === 'normalize' ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                {busy === 'normalize' ? 'Normalizing…' : tr('normal')}
              </button>
              <span className="st-hint">Targets −1 dBFS peak. Uses clip gain up to 4×, or re-encodes very quiet audio.</span>
            </div>
          </section>

          <section className="ct-card">
            <h3><Waves size={15} /> Fades</h3>
            <div className="ct-control">
              <div className="ct-head"><span>Fade in</span><em>{fadeIn.toFixed(2)} s</em></div>
              <div className="ct-row">
                <input
                  type="range" min="0" max={maxFadeIn} step="0.01" value={Math.min(fadeIn, maxFadeIn)}
                  onChange={(e) => patch({ fadeIn: Number(e.target.value) })}
                  disabled={maxFadeIn <= 0.0005}
                  aria-label="Fade in seconds"
                />
                <button type="button" className="ct-mini" onClick={() => patch({ fadeIn: 0 })} disabled={fadeIn < 0.005}>Reset</button>
              </div>
              <p className="ct-hint">Rises from silence at the clip start to full level over this many timeline seconds.</p>
            </div>
            <div className="ct-control">
              <div className="ct-head"><span>Fade out</span><em>{fadeOut.toFixed(2)} s</em></div>
              <div className="ct-row">
                <input
                  type="range" min="0" max={maxFadeOut} step="0.01" value={Math.min(fadeOut, maxFadeOut)}
                  onChange={(e) => patch({ fadeOut: Number(e.target.value) })}
                  disabled={maxFadeOut <= 0.0005}
                  aria-label="Fade out seconds"
                />
                <button type="button" className="ct-mini" onClick={() => patch({ fadeOut: 0 })} disabled={fadeOut < 0.005}>Reset</button>
              </div>
              <p className="ct-hint">Falls to silence at the clip end. Fade in + fade out can cover at most the whole clip ({formatClockPrecise(clipDur)}).</p>
            </div>
            <p className="ct-hint">Applied live as well as in mixdowns and stems. Tip: select the clip and drag the round handles on its top edge on the timeline.</p>
          </section>

          <section className="ct-card">
            <h3><Timer size={15} /> Time &amp; pitch</h3>
            <div className="ct-control">
              <div className="ct-head"><span>{tr('timeStretch')}</span><em>{stretch.toFixed(2)}× <small>{stretch > 1 ? 'slower' : stretch < 1 ? 'faster' : 'original'}</small></em></div>
              <div className="ct-row">
                <input
                  type="range" min="0.25" max="4" step="0.01" value={stretch}
                  onChange={(e) => patch({ timeStretch: Number(e.target.value) })}
                  aria-label="Time stretch speed factor"
                />
                <button type="button" className="ct-mini" onClick={() => patch({ timeStretch: 1 })} disabled={Math.abs(stretch - 1) < 0.005}>Reset</button>
              </div>
              <p className="ct-hint">Speed factor: 0.5× stretches to double length, 2× halves it. Pitch is preserved; the clip resizes on the timeline to keep the same source region.</p>
            </div>
            <div className="ct-control">
              <div className="ct-head"><span>{tr('pitchShift')}</span><em>{pitch > 0 ? '+' : ''}{pitch.toFixed(1)} st</em></div>
              <div className="ct-row">
                <input
                  type="range" min="-24" max="24" step="0.5" value={pitch}
                  onChange={(e) => patch({ pitchShift: Number(e.target.value) })}
                  aria-label="Pitch shift in semitones"
                />
                <button type="button" className="ct-mini" onClick={() => patch({ pitchShift: 0 })} disabled={Math.abs(pitch) < 0.05}>Reset</button>
              </div>
              <p className="ct-hint">Shifts pitch ±24 semitones (±2 octaves) without changing length.</p>
            </div>
          </section>

          <section className="ct-card">
            <h3><Gauge size={15} /> Tempo</h3>
            <label className="ct-check">
              <input
                type="checkbox" checked={follow}
                onChange={(e) => {
                  const next = e.target.checked;
                  setOrigDraft(String(Math.round(Number(clip.origBpm) || docBpm)));
                  patch(next ? { followTempo: true, origBpm: Math.round(Number(clip.origBpm) || docBpm) } : { followTempo: false });
                }}
                aria-label="Follow project tempo"
              />
              <span><strong>Follow project tempo</strong><small>Stretch this clip in real time when the song tempo (or tempo map) changes.</small></span>
            </label>
            <div className={`ct-bpm ${follow ? '' : 'is-off'}`}>
              <label>
                <span>Original tempo (BPM)</span>
                <input
                  type="number" min="40" max="240" step="1" value={origDraft}
                  onChange={(e) => setOrigDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
                  onBlur={() => {
                    const v = Math.round(Number(origDraft));
                    if (!Number.isFinite(v) || v < 40 || v > 240) { setOrigDraft(String(origBpm)); return; }
                    patch({ followTempo: true, origBpm: v });
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                  disabled={!follow}
                  aria-label="Clip original tempo"
                />
                <em>BPM</em>
              </label>
              <span className="ct-tag"><TrendingUp size={12} /> Song {docBpm} BPM{follow && origBpm !== docBpm ? ` → ${(docBpm / origBpm).toFixed(2)}×` : ''}</span>
            </div>
            <p className="ct-hint">Clips rendered by Beat Maker and Loop Browser store their tempo, so they can follow tempo changes too. Changing Original tempo rescales the clip length so it still fits the same musical bars.</p>
          </section>

          <section className="ct-card">
            <h3><Wand2 size={15} /> Transient tools</h3>
            <div className="ct-actions">
              <button
                type="button" className="btn btn-sm btn-dark"
                onClick={() => runAction('split', onAutoSplitClip)}
                disabled={Boolean(busy) || !clip.audioUrl}
                title="Detect transients and cut this clip into separate clips"
              >
                {busy === 'split' ? <Loader2 size={14} className="spin" /> : <Wand2 size={14} />}
                {busy === 'split' ? 'Analyzing…' : tr('autoSplit')}
              </button>
              <span className="st-hint">Finds onsets inside the clip and cuts it into separate audio clips at each transient. One undo restores the original clip.</span>
            </div>
            <div className="ct-clip-stats">
              <div><span>Timeline length</span><strong>{formatClockPrecise(clip.duration || 0)}</strong></div>
              <div><span>Source length</span><strong>{formatClockPrecise(sourceDur)}</strong></div>
              <div><span>Start</span><strong>{formatClockPrecise(clip.start || 0)}</strong></div>
              <div><span>Gain</span><strong>{gain.toFixed(2)}×</strong></div>
            </div>
            <button
              type="button" className="ct-reset-all"
              onClick={() => { setNotice(''); patch({ gain: 1, timeStretch: 1, pitchShift: 0, followTempo: false, fadeIn: 0, fadeOut: 0 }); }}
              disabled={Boolean(busy) || (Math.abs(gain - 1) < 0.005 && Math.abs(stretch - 1) < 0.005 && Math.abs(pitch) < 0.05 && !follow && fadeIn < 0.005 && fadeOut < 0.005)}
            >
              <RefreshCw size={13} /> Reset clip audio tools
            </button>
          </section>

          {notice && <div className="ct-notice" role="status">{notice}</div>}
          {error && <div className="form-error ct-error" role="alert">{error}</div>}
        </div>
      )}
    </Modal>
  );
}
