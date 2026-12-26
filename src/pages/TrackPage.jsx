import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, CalendarDays, Check, Clock, Disc3, Edit3, ExternalLink, GitBranch, Headphones,
  Heart, Link2, Loader2, MessageCircle, MoreHorizontal, Music2, Pause, Play, Send, Share2,
  Sparkles, Trash2, UserPlus, Users,
} from 'lucide-react';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import TrackCard from '../components/TrackCard.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { copyToClipboard, formatCount, formatDate, formatDuration, timeAgo } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';
import { SongtreeThread } from '../studio/SongtreeModal.jsx';

export default function TrackPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const player = usePlayer();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [forkBusy, setForkBusy] = useState(false);
  const [comments, setComments] = useState([]);
  const [treeCount, setTreeCount] = useState(null);
  const commentInputRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true); setError(''); setNotFound(false);
    try {
      const d = await api(`/tracks/${id}`);
      setData(d);
      setComments(d.comments || []);
    } catch (err) {
      if (err.status === 404) setNotFound(true); else setError(err.message || 'Could not load this track.');
      setData(null);
    } finally { setLoading(false); }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [id]);

  const track = data?.track;
  const artist = data?.artist;
  const related = data?.related || [];
  usePageTitle(track ? `${track.title} by ${data.artist?.displayName || 'Artist'}` : notFound ? 'Track not found' : null);
  const isOwner = Boolean(user && track && user.id === track.userId);
  const playingThis = Boolean(track && player.current?.id === track.id && player.isPlaying);
  const isCurrent = Boolean(track && player.current?.id === track.id);

  const patchTrack = (patch) => {
    setData((d) => (d ? { ...d, track: { ...d.track, ...patch } } : d));
    if (track) player.updateTrack(track.id, patch);
  };

  const requireLogin = () => {
    if (user) return true;
    navigate(`/login?next=${encodeURIComponent(location.pathname)}`);
    return false;
  };

  const onPlay = () => {
    if (!track) return;
    const queue = [track, ...related.filter((r) => r.id !== track.id)];
    const hasCurrent = isCurrent && player.queue.length > 0;
    player.playTrack(track, hasCurrent ? player.queue : queue, { toggle: true });
  };

  const onLike = async () => {
    if (!requireLogin() || !track || likeBusy) return;
    setLikeBusy(true);
    try {
      const d = await api(`/tracks/${track.id}/like`, { method: track.liked ? 'DELETE' : 'POST' });
      patchTrack({ liked: d.liked, likesCount: d.likesCount });
      if (d.liked) window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setLikeBusy(false); }
  };

  const onFollow = async () => {
    if (!requireLogin() || !artist || followBusy) return;
    setFollowBusy(true);
    try {
      const d = await api(`/users/${artist.username}/follow`, { method: artist.isFollowing ? 'DELETE' : 'POST' });
      setData((prev) => (prev ? { ...prev, artist: { ...prev.artist, isFollowing: d.isFollowing, followersCount: d.followersCount }, track: { ...prev.track, isFollowing: d.isFollowing } } : prev));
      player.queue.forEach((t) => { if (t.userId === artist.id) player.updateTrack(t.id, { isFollowing: d.isFollowing }); });
      if (d.isFollowing) window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setFollowBusy(false); }
  };

  const onShare = async () => {
    const ok = await copyToClipboard(`${window.location.origin}/track/${track.id}`);
    toast(ok ? 'Track link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error');
  };

  const onFork = async () => {
    if (!requireLogin() || !track || forkBusy) return;
    setForkBusy(true);
    try {
      const d = await api(`/tracks/${track.id}/fork`, { method: 'POST' });
      toast('Remix project created in your studio', 'success');
      navigate(`/studio?project=${d.project.id}`);
    } catch (err) { toast(err.message, 'error'); }
    finally { setForkBusy(false); }
  };

  const onDelete = async () => {
    if (!window.confirm(`Delete “${track.title}”? It will be removed from feeds, profiles and search.`)) return;
    try {
      await api(`/tracks/${track.id}`, { method: 'DELETE' });
      toast('Track deleted', 'success');
      navigate(`/${user.username}`, { replace: true });
    } catch (err) { toast(err.message, 'error'); }
  };

  const postComment = async (e) => {
    e.preventDefault();
    if (!requireLogin() || !commentText.trim() || sending) return;
    setSending(true);
    try {
      const d = await api(`/tracks/${track.id}/comments`, { method: 'POST', body: { body: commentText.trim() } });
      setComments((list) => [d.comment, ...list]);
      setCommentText('');
      patchTrack({ commentsCount: d.commentsCount });
      window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setSending(false); }
  };

  const deleteComment = async (commentId) => {
    try {
      await api(`/comments/${commentId}`, { method: 'DELETE' });
      setComments((list) => list.filter((c) => c.id !== commentId));
      setData((d) => (d ? { ...d, track: { ...d.track, commentsCount: Math.max(0, d.track.commentsCount - 1) } } : d));
    } catch (err) { toast(err.message, 'error'); }
  };

  if (loading) {
    return <div className="track-page page-bg"><div className="track-loading"><Loader2 size={26} className="spin" /><span>Loading track…</span></div></div>;
  }
  if (notFound || !track) {
    return (
      <div className="track-page page-bg">
        <div className="track-missing card">
          <div className="track-missing-art"><Disc3 size={32} /></div>
          <h1>{notFound ? 'This track is no longer available' : 'We couldn’t load this track'}</h1>
          <p>{notFound ? 'It may have been taken offline by its creator, or the link is incorrect.' : error}</p>
          <div className="track-missing-actions">
            <Link to="/discover/hot-now" className="btn btn-dark"><Headphones size={16} /> Open Hot Now</Link>
            <Link to="/explore" className="btn btn-outline"><Music2 size={16} /> Explore tracks</Link>
          </div>
        </div>
      </div>
    );
  }

  const livePlays = isCurrent ? Math.max(track.plays, player.current?.plays || 0) : track.plays;

  return (
    <div className="track-page page-bg">
      <div className="track-topbar">
        <button type="button" className="back-link" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/discover/hot-now'))}><ArrowLeft size={16} /> Back</button>
        <div className="track-crumb"><Link to="/discover/hot-now">Hot Now</Link><span>/</span><Link to={`/explore?genre=${encodeURIComponent(track.genre)}`}>{track.genre}</Link><span>/</span><span className="current">{track.title}</span></div>
      </div>

      <div className="track-hero card">
        <div className={`track-visual ${playingThis ? 'playing' : ''}`}>
          <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={20} />
          <button type="button" className="track-big-play" onClick={onPlay} aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}>
            {playingThis ? <Pause size={28} fill="currentColor" /> : <Play size={30} fill="currentColor" style={{ marginLeft: 3 }} />}
          </button>
          {playingThis && (
            <div className="track-now-playing"><span className="eq-bars"><i /><i /><i /><i /></span> Now playing</div>
          )}
        </div>

        <div className="track-info">
          <div className="track-info-top">
            <span className="genre-chip">{track.genre}</span>
            {track.updatedAt && track.updatedAt !== track.publishedAt && <span className="chip chip-gray">Updated {formatDate(track.updatedAt)}</span>}
            {track.forkedFrom && <span className="chip chip-purple"><GitBranch size={12} /> Remix</span>}
          </div>
          <h1 className="track-title">{track.title}</h1>

          <div className="track-artist-row">
            <Link to={`/${artist.username}`}><Avatar user={artist} size={46} /></Link>
            <div className="track-artist-meta">
              <Link to={`/${artist.username}`} className="track-artist-name">{artist.displayName}</Link>
              <span>@{artist.username} · {formatCount(artist.followersCount)} follower{artist.followersCount === 1 ? '' : 's'}</span>
            </div>
            {!isOwner && (
              <button type="button" className={`btn btn-sm ${artist.isFollowing ? 'btn-outline' : 'btn-dark'}`} onClick={onFollow} disabled={followBusy}>
                {followBusy ? <Loader2 size={15} className="spin" /> : artist.isFollowing ? <Check size={15} /> : <UserPlus size={15} />}
                {artist.isFollowing ? 'Following' : 'Follow'}
              </button>
            )}
          </div>

          <div className="track-stats-row">
            <span><Headphones size={15} /> {formatCount(livePlays)} plays</span>
            <span><Heart size={15} /> {formatCount(track.likesCount)} likes</span>
            <span><MessageCircle size={15} /> {formatCount(track.commentsCount || comments.length)} comments</span>
            <span><CalendarDays size={15} /> {formatDate(track.publishedAt)}</span>
            <span><Clock size={15} /> {formatDuration(track.duration)}</span>
          </div>

          {track.description && <p className="track-desc">{track.description}</p>}
          {track.tags?.length > 0 && (
            <div className="track-tags">
              {track.tags.map((tag) => <Link key={tag} to={`/explore?q=${encodeURIComponent(tag)}`}>#{tag}</Link>)}
            </div>
          )}

          <div className="track-actions">
            <button type="button" className="btn btn-red btn-lg track-play-cta" onClick={onPlay}>
              {playingThis ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />} {playingThis ? 'Pause' : isCurrent ? 'Resume' : 'Play track'}
            </button>
            <button type="button" className={`btn btn-outline btn-lg track-like-cta ${track.liked ? 'liked' : ''}`} onClick={onLike} disabled={likeBusy}>
              <Heart size={18} fill={track.liked ? 'currentColor' : 'none'} /> {track.liked ? 'Liked' : 'Like'} <span>{formatCount(track.likesCount)}</span>
            </button>
            <button type="button" className="btn btn-outline btn-lg" onClick={onFork} disabled={forkBusy} title="Copy this project into your Studio to remix it">
              {forkBusy ? <Loader2 size={17} className="spin" /> : <GitBranch size={17} />} Remix
            </button>
            <button type="button" className="btn btn-outline btn-lg" onClick={onShare}><Share2 size={17} /> Share</button>
            {isOwner && track.projectId && (
              <Link to={`/studio?project=${track.projectId}`} className="btn btn-outline btn-lg"><Edit3 size={17} /> Edit in Studio</Link>
            )}
            {isOwner && (
              <button type="button" className="icon-btn bordered danger-hover track-delete" onClick={onDelete} title="Delete track" aria-label="Delete track"><Trash2 size={17} /></button>
            )}
          </div>
        </div>
      </div>

      <div className="track-columns">
        <section className="track-comments card">
          <div className="track-comments-head">
            <h2><MessageCircle size={19} /> Comments <span>{comments.length}</span></h2>
            <span className="track-comments-hint">Be respectful and specific — artists read these.</span>
          </div>
          {user ? (
            <form className="track-comment-form" onSubmit={postComment}>
              <Avatar user={user} size={36} />
              <input
                ref={commentInputRef}
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder={`Say something about “${track.title}”…`}
                maxLength={500}
                aria-label="Write a comment"
              />
              <button type="submit" className="btn btn-red btn-sm" disabled={!commentText.trim() || sending}>
                {sending ? <Loader2 size={15} className="spin" /> : <Send size={15} />} Post
              </button>
            </form>
          ) : (
            <div className="track-comment-login">
              <span>Want to join the conversation?</span>
              <Link to={`/login?next=${encodeURIComponent(location.pathname)}`} className="btn btn-dark btn-sm">Log in to comment</Link>
            </div>
          )}

          <div className="track-comment-list">
            {comments.length === 0 && (
              <div className="track-comment-empty">
                <MessageCircle size={26} />
                <strong>No comments yet</strong>
                <span>{user ? 'Be the first to leave feedback for the artist.' : 'Log in to be the first to leave feedback.'}</span>
              </div>
            )}
            {comments.map((c) => (
              <div className="comment-item" key={c.id}>
                <Link to={`/${c.user.username}`}><Avatar user={c.user} size={36} /></Link>
                <div className="comment-main">
                  <div className="comment-top">
                    <Link to={`/${c.user.username}`} className="comment-name">{c.user.displayName}</Link>
                    <span className="comment-time">{timeAgo(c.createdAt)}</span>
                    {user && (user.id === c.userId || isOwner) && (
                      <button type="button" className="comment-del" onClick={() => deleteComment(c.id)} aria-label="Delete comment"><Trash2 size={13} /></button>
                    )}
                  </div>
                  <p className="comment-body">{c.body}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <aside className="track-side">
          <div className="card track-side-card">
            <h3>About the artist</h3>
            <div className="track-side-artist">
              <Link to={`/${artist.username}`}><Avatar user={artist} size={54} /></Link>
              <div><Link to={`/${artist.username}`} className="track-artist-name">{artist.displayName}</Link><span>@{artist.username}</span></div>
            </div>
            <div className="track-side-stats">
              <div><strong>{formatCount(artist.tracksCount)}</strong><span>Tracks</span></div>
              <div><strong>{formatCount(artist.followersCount)}</strong><span>Followers</span></div>
            </div>
            <Link to={`/${artist.username}`} className="btn btn-outline btn-sm side-cta">View artist profile <ExternalLink size={14} /></Link>
          </div>
          <div className="track-side-promo">
            <div className="tsp-icon"><GitBranch size={20} /></div>
            <h3>Make it yours</h3>
            <p>Hit Remix to copy this project into your Studio. Change the beat, add a verse and publish your own version.</p>
            <button type="button" className="btn btn-white btn-sm" onClick={onFork}><GitBranch size={15} /> Remix in Studio</button>
          </div>
        </aside>
      </div>

      {track && (
        <section className="track-songtree card" id="songtree" aria-label="Songtree">
          <div className="track-comments-head">
            <h2><GitBranch size={19} /> Songtree <span>{treeCount ?? 0}</span></h2>
            <span className="track-comments-hint">Branch off this track — reply, add notes or attach a remix idea. Each branch is its own thread.</span>
          </div>
          <SongtreeThread
            trackId={track.id}
            user={user}
            trackOwnerId={track.userId}
            trackAudioUrl={track.audioUrl}
            loginHref={`/login?next=${encodeURIComponent(location.pathname)}`}
            onCountChange={setTreeCount}
          />
        </section>
      )}

      {related.length > 0 && (
        <section className="track-related">
          <div className="profile-section-head">
            <div><h2>You may also like</h2><p>More {track.genre} tracks from the community.</p></div>
            <Link to={`/explore?genre=${encodeURIComponent(track.genre)}`} className="text-link">See all {track.genre} <ExternalLink size={14} /></Link>
          </div>
          <div className="track-grid related-grid">
            {related.map((r) => <TrackCard key={r.id} track={r} list={related} />)}
          </div>
        </section>
      )}
    </div>
  );
}
