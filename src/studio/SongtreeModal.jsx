import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle, CornerDownRight, GitBranch, Loader2, MessageSquarePlus, Music2, RefreshCw, Send, Trash2, Users,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import Avatar from '../components/Avatar.jsx';
import { api } from '../api.js';
import { timeAgo } from '../utils.js';
import { useI18n } from './I18nContext.jsx';

const AUDIO_RE = /^\/uploads\/audio\/[a-z0-9-]+\.(wav|mp3|ogg|webm|m4a|aac|flac)$/i;
const MAX_DEPTH = 8;

function buildTree(nodes) {
  const byId = new Map();
  const roots = [];
  for (const n of nodes || []) byId.set(n.id, { ...n, children: [] });
  for (const n of byId.values()) {
    const parent = n.parentId ? byId.get(n.parentId) : null;
    if (parent && parent.id !== n.id) parent.children.push(n);
    else roots.push(n);
  }
  const byTime = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));
  const sortRec = (list) => { list.sort(byTime); for (const n of list) sortRec(n.children); };
  sortRec(roots);
  return roots;
}

function Composer({ user, placeholder, submitLabel, busy, error, onSubmit, onCancel, compact, autoFocus }) {
  const [text, setText] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [showAudio, setShowAudio] = useState(false);
  const [localError, setLocalError] = useState('');
  const taRef = useRef(null);

  useEffect(() => {
    if (autoFocus) { try { taRef.current?.focus(); } catch { /* noop */ } }
  }, [autoFocus]);

  if (!user) return null;

  const submit = (e) => {
    e.preventDefault();
    const body = text.trim();
    const audio = audioUrl.trim();
    if (!body && !audio) { setLocalError('Write a note or attach a branch audio URL first.'); return; }
    if (audio && !AUDIO_RE.test(audio)) { setLocalError('Branch audio must be an uploaded audio URL starting with /uploads/audio/ and ending in .wav, .mp3, .ogg, .webm, .m4a, .aac or .flac.'); return; }
    setLocalError('');
    onSubmit?.({ body, audioUrl: audio || null }, () => { setText(''); setAudioUrl(''); setShowAudio(false); });
  };

  return (
    <form className={`stg-composer ${compact ? 'is-compact' : ''}`} onSubmit={submit}>
      <Avatar user={user} size={compact ? 28 : 34} />
      <div className="stg-composer-main">
        <textarea
          ref={taRef}
          className="stg-input"
          value={text}
          onChange={(e) => { setText(e.target.value); setLocalError(''); }}
          placeholder={placeholder}
          maxLength={500}
          rows={compact ? 2 : 3}
          aria-label={placeholder}
        />
        {showAudio && (
          <input
            className="stg-audio-input"
            value={audioUrl}
            onChange={(e) => { setAudioUrl(e.target.value); setLocalError(''); }}
            placeholder="/uploads/audio/your-branch.wav"
            maxLength={200}
            aria-label="Branch audio URL"
            spellCheck={false}
          />
        )}
        {(localError || error) && <div className="stg-error" role="alert"><AlertCircle size={13} /> {localError || error}</div>}
        <div className="stg-composer-actions">
          <button type="button" className="stg-linkbtn" onClick={() => setShowAudio((v) => !v)} aria-expanded={showAudio}>
            <Music2 size={13} /> {showAudio ? 'Hide audio URL' : 'Attach branch audio'}
          </button>
          <span className="stg-composer-count">{text.length}/500</span>
          {onCancel && <button type="button" className="btn btn-sm btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>}
          <button type="submit" className="btn btn-sm btn-red" disabled={busy || (!text.trim() && !audioUrl.trim())}>
            {busy ? <Loader2 size={14} className="spin" /> : <Send size={14} />} {submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}

/**
 * Songtree — a branching comment thread on a published track. Anyone signed in
 * can start a branch or reply to an existing one; authors and the track owner
 * can delete a branch. Branches can carry an audio URL from an uploaded remix.
 */
export function SongtreeThread({
  trackId, user, trackOwnerId = null, trackAudioUrl = '', loginHref = '/login', compact = false, onCountChange,
}) {
  const [nodes, setNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadTick, setLoadTick] = useState(0);
  const [replyTo, setReplyTo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const aliveRef = useRef(true);
  const countRef = useRef(onCountChange);
  countRef.current = onCountChange;

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    if (!trackId) { setNodes([]); setLoading(false); return undefined; }
    let cancelled = false;
    setLoading(true);
    setError('');
    api(`/tracks/${trackId}/tree`)
      .then((d) => {
        if (cancelled) return;
        const list = d?.nodes || [];
        setNodes(list);
        countRef.current?.(list.length);
      })
      .catch((err) => { if (!cancelled) setError(err?.message || 'Could not load this Songtree.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [trackId, loadTick]);

  useEffect(() => { setReplyTo(null); setFormError(''); }, [trackId]);

  const tree = useMemo(() => buildTree(nodes), [nodes]);

  const submitNode = useCallback(async ({ body, audioUrl }, reset, parentId = null) => {
    if (!trackId || busy) return;
    setBusy(true);
    setFormError('');
    try {
      const d = await api(`/tracks/${trackId}/tree`, { method: 'POST', body: { body, audioUrl, parentId } });
      if (!aliveRef.current) return;
      setNodes((prev) => {
        const next = [...prev, d.node];
        countRef.current?.(next.length);
        return next;
      });
      reset?.();
      setReplyTo(null);
    } catch (err) {
      if (aliveRef.current) setFormError(err?.message || 'Could not post this branch.');
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }, [trackId, busy]);

  const removeNode = async (nodeId) => {
    if (deletingId) return;
    setDeletingId(nodeId);
    setError('');
    try {
      const d = await api(`/tree/${nodeId}`, { method: 'DELETE' });
      if (!aliveRef.current) return;
      const next = d?.nodes || [];
      setNodes(next);
      countRef.current?.(next.length);
      if (replyTo === nodeId) setReplyTo(null);
    } catch (err) {
      if (aliveRef.current) setError(err?.message || 'Could not delete this branch.');
    } finally {
      if (aliveRef.current) setDeletingId('');
    }
  };

  const canDelete = (n) => Boolean(user && (user.id === n.userId || (trackOwnerId && user.id === trackOwnerId)));

  const renderNode = (node, depth = 0) => {
    const author = node.user || {};
    const replyOpen = replyTo === node.id;
    return (
      <li key={node.id} className={`stg-node ${depth > 0 ? 'is-reply' : ''}`}>
        <div className="stg-node-row">
          {author.username ? (
            <Link to={`/${author.username}`} className="stg-avatar-link" aria-label={author.displayName || author.username}>
              <Avatar user={author} size={depth > 0 ? 26 : 32} />
            </Link>
          ) : <Avatar user={author} size={depth > 0 ? 26 : 32} />}
          <div className="stg-node-main">
            <div className="stg-node-top">
              {author.username
                ? <Link to={`/${author.username}`} className="stg-node-name">{author.displayName || author.username}</Link>
                : <span className="stg-node-name">{author.displayName || 'Artist'}</span>}
              {node.userId === trackOwnerId && <span className="stg-badge">Artist</span>}
              <span className="stg-time">{timeAgo(node.createdAt)}</span>
              {canDelete(node) && (
                <button
                  type="button"
                  className="stg-del"
                  onClick={() => removeNode(node.id)}
                  disabled={deletingId === node.id}
                  aria-label="Delete branch"
                  title="Delete branch"
                >
                  {deletingId === node.id ? <Loader2 size={12} className="spin" /> : <Trash2 size={12} />}
                </button>
              )}
            </div>
            {node.body && <p className="stg-node-body">{node.body}</p>}
            {node.audioUrl && (
              <audio className="stg-audio" controls preload="none" src={node.audioUrl}>
                Your browser does not support audio playback.
              </audio>
            )}
            <div className="stg-node-actions">
              {user && depth < MAX_DEPTH && (
                <button
                  type="button"
                  className={`stg-reply-btn ${replyOpen ? 'is-on' : ''}`}
                  onClick={() => { setReplyTo(replyOpen ? null : node.id); setFormError(''); }}
                  aria-expanded={replyOpen}
                >
                  <CornerDownRight size={12} /> Reply
                </button>
              )}
              {node.children.length > 0 && (
                <span className="stg-child-count">{node.children.length} {node.children.length === 1 ? 'reply' : 'replies'}</span>
              )}
            </div>
            {replyOpen && (
              <div className="stg-reply-form">
                <Composer
                  user={user}
                  placeholder={`Reply to ${author.displayName || author.username || 'this branch'}…`}
                  submitLabel="Reply"
                  busy={busy}
                  error={formError}
                  compact
                  autoFocus
                  onCancel={() => { setReplyTo(null); setFormError(''); }}
                  onSubmit={(payload, reset) => submitNode(payload, reset, node.id)}
                />
              </div>
            )}
          </div>
        </div>
        {node.children.length > 0 && (
          <ul className="stg-children">
            {node.children.map((ch) => renderNode(ch, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  if (!trackId) {
    return <div className="stg-empty"><GitBranch size={22} /><strong>No Songtree yet</strong><span>Publish this track to open its Songtree.</span></div>;
  }

  return (
    <div className={`stg-thread ${compact ? 'is-compact' : ''}`}>
      {loading ? (
        <div className="stg-loading" role="status"><Loader2 size={16} className="spin" /> Loading the Songtree…</div>
      ) : error && nodes.length === 0 ? (
        <div className="stg-error-box" role="alert">
          <AlertCircle size={15} /> {error}
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setLoadTick((t) => t + 1)}><RefreshCw size={13} /> Retry</button>
        </div>
      ) : (
        <>
          {user ? (
            <Composer
              user={user}
              placeholder="Start a branch — share an idea, a lyric, a remix note or feedback…"
              submitLabel={compact ? 'Post' : 'Post branch'}
              busy={busy && !replyTo}
              error={replyTo ? '' : formError}
              onSubmit={(payload, reset) => submitNode(payload, reset, null)}
            />
          ) : (
            <div className="stg-login">
              <GitBranch size={16} />
              <span>Log in to add a branch or reply to this Songtree.</span>
              <Link to={loginHref} className="btn btn-sm btn-dark">Log in</Link>
            </div>
          )}
          {error && nodes.length > 0 && <div className="stg-error" role="alert"><AlertCircle size={13} /> {error}</div>}
          {tree.length === 0 ? (
            <div className="stg-empty">
              <GitBranch size={22} />
              <strong>No branches yet</strong>
              <span>{user ? 'Be the first to start a Songtree branch for this track.' : 'Log in to start the first branch.'}</span>
            </div>
          ) : (
            <>
              <div className="stg-summary"><GitBranch size={13} /> {nodes.length} {nodes.length === 1 ? 'branch' : 'branches'} on this track</div>
              <ul className="stg-roots">{tree.map((n) => renderNode(n, 0))}</ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Studio dialog wrapping the Songtree thread for the project's published track. */
export default function SongtreeModal({
  open, onClose, trackId = null, trackTitle = '', user, onOpenPublish,
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState('tree');
  const [feed, setFeed] = useState(null);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState('');
  const [feedTick, setFeedTick] = useState(0);

  useEffect(() => { if (open) { setTab('tree'); setFeed(null); setFeedError(''); } }, [open, trackId]);

  useEffect(() => {
    if (!open || tab !== 'community') return undefined;
    let cancelled = false;
    setFeedLoading(true);
    setFeedError('');
    api('/songtree')
      .then((d) => { if (!cancelled) setFeed(d || { trees: [], recent: [] }); })
      .catch((err) => { if (!cancelled) setFeedError(err?.message || 'Could not load the community Songtree feed.'); })
      .finally(() => { if (!cancelled) setFeedLoading(false); });
    return () => { cancelled = true; };
  }, [open, tab, feedTick]);

  if (!open) return null;

  const footer = (
    <div className="st-modal-foot">
      <span className="st-hint">Every branch is saved on the server and visible on the published track’s page.</span>
      <button type="button" className="btn btn-dark btn-sm" onClick={onClose}>{tr('close')}</button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tr('songtree')}
      subtitle={trackId && trackTitle ? `Collaborative branches on “${trackTitle}”` : 'Branching collaboration on published tracks'}
      size="lg"
      className="stg-modal"
      footer={footer}
    >
      <div className="stg-tabs" role="tablist" aria-label="Songtree views">
        <button type="button" role="tab" aria-selected={tab === 'tree'} className={`stg-tab ${tab === 'tree' ? 'active' : ''}`} onClick={() => setTab('tree')}>
          <GitBranch size={14} /> This track
        </button>
        <button type="button" role="tab" aria-selected={tab === 'community'} className={`stg-tab ${tab === 'community' ? 'active' : ''}`} onClick={() => setTab('community')}>
          <Users size={14} /> Community
        </button>
      </div>

      {tab === 'tree' && (
        trackId ? (
          <SongtreeThread trackId={trackId} user={user} trackOwnerId={user?.id || null} compact />
        ) : (
          <div className="stg-publish-first">
            <span className="stg-pf-icon"><GitBranch size={24} /></span>
            <h3>Publish this project to open its Songtree</h3>
            <p>Songtree branches live on published tracks so other artists can listen, reply and build on your idea. Publish the project first — the Songtree appears here right away.</p>
            <button type="button" className="btn btn-red" onClick={() => { onClose?.(); onOpenPublish?.(); }}>
              <MessageSquarePlus size={15} /> Publish project
            </button>
          </div>
        )
      )}

      {tab === 'community' && (
        <div className="stg-feed">
          {feedLoading && !feed ? (
            <div className="stg-loading" role="status"><Loader2 size={16} className="spin" /> Loading community Songtrees…</div>
          ) : feedError ? (
            <div className="stg-error-box" role="alert">
              <AlertCircle size={15} /> {feedError}
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setFeedTick((t) => t + 1)}><RefreshCw size={13} /> Retry</button>
            </div>
          ) : feed && (feed.trees?.length > 0 || feed.recent?.length > 0) ? (
            <>
              <h4 className="stg-feed-title">Active Songtrees</h4>
              {feed.trees?.length ? (
                <ul className="stg-feed-trees">
                  {feed.trees.map((t) => (
                    <li key={t.trackId} className="stg-feed-tree">
                      <Link to={`/track/${t.trackId}`} className="stg-feed-track" onClick={onClose}>
                        <span className="stg-feed-cover" style={{ background: t.coverColor || '#f12c18' }} aria-hidden="true" />
                        <span className="stg-feed-info">
                          <strong>{t.title}</strong>
                          <small>by {t.owner?.displayName || t.owner?.username} · {t.genre || 'Music'}</small>
                        </span>
                        <span className="stg-feed-count"><GitBranch size={12} /> {t.branchCount}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="stg-feed-empty">No active trees yet.</p>}
              {feed.recent?.length > 0 && (
                <>
                  <h4 className="stg-feed-title">Latest branches</h4>
                  <ul className="stg-feed-recent">
                    {feed.recent.map((n) => (
                      <li key={n.id} className="stg-feed-branch">
                        <Avatar user={n.user} size={28} />
                        <div className="stg-feed-branch-main">
                          <div><strong>{n.user?.displayName || n.user?.username}</strong> <span>on</span> <Link to={`/track/${n.trackId}`} onClick={onClose}>{n.trackTitle}</Link></div>
                          {n.body && <p>{n.body}</p>}
                          {n.audioUrl && <audio className="stg-audio" controls preload="none" src={n.audioUrl} />}
                          <small className="stg-time">{timeAgo(n.createdAt)}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          ) : (
            <div className="stg-empty"><GitBranch size={22} /><strong>No Songtrees yet</strong><span>Publish a track and start the first branch — it will show up here.</span></div>
          )}
        </div>
      )}
    </Modal>
  );
}
