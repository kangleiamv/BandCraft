import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle, Send, X, Trash2, Loader2 } from 'lucide-react';
import Avatar from './Avatar.jsx';
import CoverArt from './CoverArt.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { timeAgo } from '../utils.js';

export default function CommentsDrawer({ track, open, onClose, onCountChange }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [comments, setComments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open || !track?.id) return undefined;
    let cancelled = false;
    setLoading(true);
    api(`/tracks/${track.id}/comments`)
      .then((d) => { if (!cancelled) setComments(d.comments || []); })
      .catch((e) => { if (!cancelled) toast(e.message, 'error'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, track?.id, toast]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const submit = async (e) => {
    e.preventDefault();
    if (!body.trim() || sending || !track) return;
    setSending(true);
    try {
      const d = await api(`/tracks/${track.id}/comments`, { method: 'POST', body: { body: body.trim() } });
      setComments((c) => [d.comment, ...c]);
      setBody('');
      onCountChange?.(d.commentsCount);
      window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setSending(false);
    }
  };

  const remove = async (id) => {
    try {
      await api(`/comments/${id}`, { method: 'DELETE' });
      setComments((c) => c.filter((x) => x.id !== id));
      onCountChange?.(Math.max(0, (track?.commentsCount || 0) - 1));
    } catch (err) { toast(err.message, 'error'); }
  };

  if (!open || !track) return null;
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <aside className="comments-drawer" role="dialog" aria-modal="true" aria-label={`Comments on ${track.title}`}>
        <div className="drawer-head">
          <div className="drawer-title"><MessageCircle size={19} /><span>Comments</span><span className="drawer-count">{track.commentsCount ?? comments.length}</span></div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close comments"><X size={20} /></button>
        </div>
        <div className="drawer-track">
          <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={10} showTitle={false} className="drawer-track-cover" />
          <div>
            <Link to={`/track/${track.id}`} onClick={onClose} className="drawer-track-title">{track.title}</Link>
            <span className="drawer-track-artist">{track.artist?.displayName}</span>
          </div>
        </div>
        <div className="drawer-list">
          {loading && <div className="drawer-empty"><Loader2 size={20} className="spin" /> Loading comments…</div>}
          {!loading && comments.length === 0 && (
            <div className="drawer-empty">
              <MessageCircle size={28} />
              <strong>No comments yet</strong>
              <span>Be the first to share what you think about this track.</span>
            </div>
          )}
          {!loading && comments.map((c) => (
            <div className="comment-item" key={c.id}>
              <Link to={`/${c.user.username}`} onClick={onClose}><Avatar user={c.user} size={34} /></Link>
              <div className="comment-main">
                <div className="comment-top">
                  <Link to={`/${c.user.username}`} onClick={onClose} className="comment-name">{c.user.displayName}</Link>
                  <span className="comment-time">{timeAgo(c.createdAt)}</span>
                  {user && (user.id === c.userId || user.id === track.userId) && (
                    <button type="button" className="comment-del" onClick={() => remove(c.id)} aria-label="Delete comment"><Trash2 size={13} /></button>
                  )}
                </div>
                <p className="comment-body">{c.body}</p>
              </div>
            </div>
          ))}
        </div>
        <div className="drawer-foot">
          {user ? (
            <form className="comment-form" onSubmit={submit}>
              <Avatar user={user} size={32} />
              <input
                ref={inputRef}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={500}
                placeholder="Add a comment…"
                aria-label="Add a comment"
              />
              <button type="submit" className="comment-send" disabled={!body.trim() || sending} aria-label="Post comment">
                {sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
              </button>
            </form>
          ) : (
            <div className="comment-login"><Link to="/login">Log in</Link> to join the conversation.</div>
          )}
        </div>
      </aside>
    </div>
  );
}

export function useCommentsCount() {
  const [counts, setCounts] = useState({});
  const setCount = useCallback((id, value) => setCounts((c) => ({ ...c, [id]: value })), []);
  return { counts, setCount };
}
