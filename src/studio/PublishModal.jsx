import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check, CheckCircle2, Copy, Disc3, ExternalLink, Flame, Hash, Heart, Loader2, Music2, Radio, Share2, Sparkles,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import CoverArt from '../components/CoverArt.jsx';
import { api } from '../api.js';
import { useToast } from '../context/ToastContext.jsx';
import { colorFromString, copyToClipboard, formatCount } from '../utils.js';

export const GENRES = ['Hip Hop', 'Pop', 'Rock', 'Electronic', 'R&B', 'Lo-Fi', 'Jazz', 'Indie', 'Classical', 'Other'];
export const COVER_COLORS = ['#f12c18', '#ff7a1a', '#f5b41a', '#22c55e', '#14b8a6', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#f43f5e'];

function parseTags(input) {
  const seen = new Set();
  const out = [];
  for (const raw of String(input || '').split(/[\s,]+/)) {
    const tag = raw.replace(/^#+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
    if (tag && !seen.has(tag)) { seen.add(tag); out.push(tag); }
    if (out.length >= 6) break;
  }
  return out;
}

export default function PublishModal({ open, onClose, projectId, projectTitle, existing, onPublish, onPublished }) {
  const { toast } = useToast();
  const [form, setForm] = useState({ title: '', description: '', genre: 'Electronic', tags: '', coverColor: '#f12c18' });
  const [phase, setPhase] = useState('form'); // form | working | done
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const dirtyRef = useRef(false);
  const workingRef = useRef(false);

  const isUpdate = Boolean(existing);

  // Snapshot the props that seed a new publish session. They are read only when
  // the modal opens, so the success screen survives `existing` changing after a
  // successful first publish (it becomes the track we just released).
  const seedRef = useRef({ projectId, projectTitle, existing });
  seedRef.current = { projectId, projectTitle, existing };

  useEffect(() => {
    if (!open) { workingRef.current = false; return undefined; }
    const seed = seedRef.current;
    const ex = seed.existing;
    let cancelled = false;
    dirtyRef.current = false;
    workingRef.current = false;
    setPhase('form');
    setStage('');
    setError('');
    setResult(null);
    const baseTitle = seed.projectTitle && seed.projectTitle !== 'Untitled project' ? seed.projectTitle : '';
    setForm({
      title: ex?.title || baseTitle,
      description: ex?.description || '',
      genre: ex?.genre || 'Electronic',
      tags: Array.isArray(ex?.tags) ? ex.tags.map((t) => `#${t}`).join(' ') : '',
      coverColor: ex?.coverColor || colorFromString(`${seed.projectId}-${ex?.title || baseTitle}`),
    });
    if (ex?.id) {
      api(`/tracks/${ex.id}`).then((d) => {
        if (cancelled || dirtyRef.current || !d?.track) return;
        const tr = d.track;
        setForm((f) => ({
          ...f,
          title: tr.title || f.title,
          description: tr.description || '',
          genre: tr.genre || f.genre,
          tags: (tr.tags || []).map((t) => `#${t}`).join(' '),
          coverColor: tr.coverColor || f.coverColor,
        }));
      }).catch(() => {});
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const setField = (key) => (e) => {
    dirtyRef.current = true;
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const close = () => {
    if (workingRef.current) return;
    onClose?.();
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (workingRef.current) return;
    const title = form.title.trim();
    if (!title) { setError('Give your release a title first.'); return; }
    if (!form.genre) { setError('Choose a genre for your track.'); return; }
    const tags = parseTags(form.tags);
    setError('');
    setPhase('working');
    workingRef.current = true;
    setStage('Preparing your release…');
    try {
      const d = await onPublish(
        { title, description: form.description.trim(), genre: form.genre, tags, coverColor: form.coverColor },
        (msg) => setStage(msg),
      );
      workingRef.current = false;
      setResult(d);
      setPhase('done');
      onPublished?.(d);
    } catch (err) {
      workingRef.current = false;
      setError(err.message || 'Publishing failed. Please try again.');
      setPhase('form');
    }
  };

  const parsedTags = parseTags(form.tags);
  const tagsOverflow = form.tags.trim() && parseTags(form.tags).length >= 6 && form.tags.split(/[\s,]+/).filter(Boolean).length > 6;
  const previewTitle = form.title.trim() || projectTitle || 'New track';
  const previewSeed = existing?.id || projectId || 'new-track';

  const footer = phase === 'form' ? (
    <div className="publish-foot">
      <span className="publish-foot-note">Your mix is rendered locally and uploaded straight to your own library.</span>
      <div className="publish-foot-actions">
        <button type="button" className="btn btn-outline-dark" onClick={close}>Cancel</button>
        <button type="submit" form="publish-form" className="btn btn-red">
          <Sparkles size={16} /> {isUpdate ? 'Update release' : 'Render & publish'}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <Modal
      open={open}
      onClose={close}
      title={phase === 'done' ? (result?.updated ? 'Release updated' : 'You’re live') : (isUpdate ? 'Update your release' : 'Publish your track')}
      subtitle={phase === 'done' ? null : 'Give it a title, a home genre and tags so listeners can find it.'}
      size="lg"
      dark
      className="publish-modal"
      footer={footer}
    >
      {phase === 'done' && result ? (
        <PublishSuccess
          result={result}
          onClose={onClose}
          toast={toast}
        />
      ) : phase === 'working' ? (
        <div className="publish-progress" role="status" aria-live="polite">
          <div className="pp-orb">
            <CoverArt seed={previewSeed} title={previewTitle} color={form.coverColor} rounded={20} className="pp-cover" />
            <span className="pp-spinner"><Loader2 size={26} className="spin" /></span>
          </div>
          <h3>{isUpdate ? 'Updating your release…' : 'Mastering your track…'}</h3>
          <p className="pp-stage">{stage || 'Working…'}</p>
          <div className="pp-steps">
            {['Saving project', 'Rendering mix', 'Uploading master', 'Publishing'].map((label, i) => {
              const activeIndex = /save/i.test(stage) ? 0 : /render|mix/i.test(stage) ? 1 : /upload|master/i.test(stage) ? 2 : /publish/i.test(stage) ? 3 : i === 0 ? 0 : -1;
              return (
                <span key={label} className={`pp-step ${i < activeIndex ? 'done' : ''} ${i === activeIndex ? 'active' : ''}`}>
                  {i < activeIndex ? <Check size={12} /> : i === activeIndex ? <Loader2 size={12} className="spin" /> : <span className="pp-dot" />}
                  {label}
                </span>
              );
            })}
          </div>
        </div>
      ) : (
        <form id="publish-form" className="publish-form" onSubmit={submit} noValidate>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="publish-grid">
            <div className="publish-art-col">
              <div className="publish-art-preview">
                <CoverArt seed={previewSeed} title={previewTitle} color={form.coverColor} rounded={18} />
                <span className="publish-art-tag">{form.genre || 'Genre'}</span>
              </div>
              <div className="publish-colors">
                <span className="bm-label">Cover color</span>
                <div className="publish-swatches">
                  {COVER_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`swatch ${form.coverColor === c ? 'active' : ''}`}
                      style={{ background: c }}
                      onClick={() => { dirtyRef.current = true; setForm((f) => ({ ...f, coverColor: c })); }}
                      aria-label={`Use cover color ${c}`}
                      aria-pressed={form.coverColor === c}
                    >
                      {form.coverColor === c && <Check size={13} />}
                    </button>
                  ))}
                </div>
                <p className="publish-art-hint">The artwork is generated deterministically from your track and color.</p>
              </div>
            </div>

            <div className="publish-fields">
              <div className="field dark">
                <label htmlFor="pub-title">Track title</label>
                <div className="input-wrap">
                  <Music2 size={16} />
                  <input id="pub-title" value={form.title} onChange={setField('title')} placeholder="Name your track" maxLength={80} autoComplete="off" />
                </div>
              </div>
              <div className="field dark">
                <label htmlFor="pub-desc">Description <span className="label-optional">{form.description.length}/1000</span></label>
                <textarea
                  id="pub-desc"
                  value={form.description}
                  onChange={setField('description')}
                  rows={4}
                  maxLength={1000}
                  placeholder="Tell listeners the story behind this track — the mood, the session, what inspired it…"
                />
              </div>
              <div className="field-row">
                <div className="field dark">
                  <label htmlFor="pub-genre">Genre</label>
                  <select id="pub-genre" className="pub-select" value={form.genre} onChange={setField('genre')}>
                    {GENRES.map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
                <div className="field dark">
                  <label htmlFor="pub-tags">Tags <span className="label-optional">up to 6</span></label>
                  <div className="input-wrap">
                    <Hash size={15} />
                    <input id="pub-tags" value={form.tags} onChange={setField('tags')} placeholder="lofi, chill, piano" autoCapitalize="none" autoComplete="off" />
                  </div>
                </div>
              </div>
              <div className="publish-tag-preview">
                {parsedTags.map((t) => <span key={t} className="publish-tag">#{t}</span>)}
                {parsedTags.length === 0 && <span className="publish-tag-empty">Tags help people find your sound in Explore.</span>}
                {tagsOverflow && <span className="publish-tag-warn">Only the first 6 tags are kept.</span>}
              </div>
              <div className="publish-info">
                <div><Radio size={16} /><span>{isUpdate ? 'Your existing release, post and likes are kept. The new mix replaces the old audio.' : 'Your release appears in Hot Now, Explore, your artist profile and as a post in the community feed.'}</span></div>
                <div><Disc3 size={16} /><span>Listeners can like, comment, follow you and remix your project in their own Studio.</span></div>
              </div>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}

function PublishSuccess({ result, onClose, toast }) {
  const track = result.track;
  const copyLink = async () => {
    const ok = await copyToClipboard(`${window.location.origin}/track/${track.id}`);
    toast(ok ? 'Track link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error');
  };
  return (
    <div className="publish-success">
      <div className="ps-art-wrap">
        <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={22} className="ps-art" />
        <span className="ps-check"><CheckCircle2 size={30} /></span>
      </div>
      <span className="ps-kicker"><Sparkles size={14} /> {result.updated ? 'Release updated' : 'Published to BandCraft'}</span>
      <h3>{result.updated ? `“${track.title}” has a fresh mix.` : `“${track.title}” is live!`}</h3>
      <p>
        {result.updated
          ? 'Your updated master is now playing everywhere the track appears.'
          : 'Your track is now on Hot Now, Explore and your artist profile — and we shared a post to the community feed for you.'}
      </p>
      <div className="ps-stats">
        <span><Music2 size={14} /> {track.genre}</span>
        <span><Heart size={14} /> {formatCount(track.likesCount || 0)} likes</span>
        <span><Radio size={14} /> {formatCount(track.plays || 0)} plays</span>
      </div>
      <div className="ps-actions">
        <Link to={`/track/${track.id}`} className="btn btn-red" onClick={onClose}><ExternalLink size={16} /> View track page</Link>
        <Link to="/discover/hot-now" className="btn btn-outline-dark" onClick={onClose}><Flame size={16} /> Open Hot Now</Link>
        <button type="button" className="btn btn-outline-dark" onClick={copyLink}><Copy size={15} /> Copy link</button>
      </div>
      <button type="button" className="ps-keep" onClick={onClose}>Keep working in Studio</button>
    </div>
  );
}
