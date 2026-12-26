import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Loader2, Pause, Play, Plus, Search } from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { getAudioContext, resumeAudio } from './audio.js';
import { LOOP_BANK, LOOP_GENRES, loopsByGenre, renderLoopBuffer } from './loops.js';
import { useI18n } from './I18nContext.jsx';

/**
 * Loop Browser — a real built-in sound library of procedurally synthesized
 * stereo loops. Preview each loop (optionally following the project tempo) and
 * insert it on the timeline as a follow-tempo audio clip.
 */
export default function LoopBrowserModal({ open, onClose, doc, playhead = 0, onInsertLoop }) {
  const { tr } = useI18n();
  const [genre, setGenre] = useState('all');
  const [query, setQuery] = useState('');
  const [playingId, setPlayingId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [followPreview, setFollowPreview] = useState(true);
  const srcRef = useRef(null);
  const openRef = useRef(open);
  openRef.current = open;

  const stopPreview = useCallback(() => {
    const src = srcRef.current;
    srcRef.current = null;
    if (src) {
      try { src.onended = null; src.stop(); } catch { /* noop */ }
      try { src.disconnect(); } catch { /* noop */ }
    }
    setPlayingId(null);
  }, []);

  useEffect(() => { if (!open) stopPreview(); }, [open, stopPreview]);
  useEffect(() => () => stopPreview(), [stopPreview]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return loopsByGenre(genre).filter((l) => !q || `${l.name} ${l.genre} ${l.kind} ${l.desc}`.toLowerCase().includes(q));
  }, [genre, query]);

  if (!open || !doc) return null;
  const projectBpm = doc.bpm || 92;
  const genreName = (id) => LOOP_GENRES.find((g) => g.id === id)?.name || id;

  const togglePreview = async (loop) => {
    if (playingId === loop.id) { stopPreview(); return; }
    stopPreview();
    try {
      await resumeAudio();
      const ctx = getAudioContext();
      const { buffer } = renderLoopBuffer(ctx, loop.id);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      if (followPreview) src.playbackRate.value = Math.max(0.5, Math.min(2, projectBpm / (loop.bpm || projectBpm)));
      src.connect(ctx.destination);
      src.onended = () => { if (srcRef.current === src) { srcRef.current = null; setPlayingId(null); } };
      srcRef.current = src;
      src.start();
      setPlayingId(loop.id);
    } catch (err) {
      setPlayingId(null);
    }
  };

  const addLoop = async (loop) => {
    if (busyId) return;
    stopPreview();
    setBusyId(loop.id);
    try { await onInsertLoop?.(loop.id, { startAt: playhead }); } finally { setBusyId(null); }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('loopsBrowser')}
      subtitle={`${LOOP_BANK.length} built-in stereo loops across ${LOOP_GENRES.length - 1} genres — inserted clips follow your ${projectBpm} BPM project tempo.`}
      size="xl"
      footer={<div className="st-modal-foot"><span className="st-hint">Loops render on demand as real 16-bit WAV audio and land at the playhead on a “Loops” track.</span><button type="button" className="btn btn-dark" onClick={onClose}>{tr('close')}</button></div>}
    >
      <div className="lb-top">
        <label className="lb-search">
          <Search size={15} aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search loops, genres or instruments…" aria-label="Search loops" />
        </label>
        <label className="lb-follow">
          <input type="checkbox" checked={followPreview} onChange={(e) => setFollowPreview(e.target.checked)} />
          Preview at project tempo
        </label>
      </div>
      <div className="lb-genres" role="tablist" aria-label="Loop genres">
        {LOOP_GENRES.map((g) => {
          const count = loopsByGenre(g.id).length;
          return (
            <button key={g.id} type="button" role="tab" aria-selected={genre === g.id} className={`lb-genre ${genre === g.id ? 'is-on' : ''}`} onClick={() => setGenre(g.id)}>
              {g.name}<em>{count}</em>
            </button>
          );
        })}
      </div>
      <div className="lb-list">
        {list.length === 0 && <p className="st-hint">No loops match “{query.trim()}”.</p>}
        {list.map((loop) => {
          const playing = playingId === loop.id;
          const busy = busyId === loop.id;
          return (
            <article key={loop.id} className={`lb-item ${playing ? 'is-playing' : ''}`} data-loop-id={loop.id}>
              <button type="button" className="lb-play" onClick={() => togglePreview(loop)} aria-label={playing ? `Stop preview of ${loop.name}` : `Preview ${loop.name}`} title={playing ? 'Stop preview' : 'Preview loop'}>
                {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
              </button>
              <div className="lb-info">
                <strong>{loop.name}</strong>
                <small>{loop.desc}</small>
                <div className="lb-tags">
                  <span>{genreName(loop.genre)}</span><span>{loop.kind}</span><span>{loop.bars} bar{loop.bars === 1 ? '' : 's'}</span><span><AudioLines size={11} /> {loop.bpm} BPM</span>
                </div>
              </div>
              <button type="button" className="btn btn-red btn-sm lb-add" onClick={() => addLoop(loop)} disabled={Boolean(busyId)}>
                {busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
                {busy ? 'Adding…' : 'Add to timeline'}
              </button>
            </article>
          );
        })}
      </div>
    </Modal>
  );
}
