import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, Bookmark, Check, ChevronRight, Compass, Copy, Edit3, Flame, Headphones, Heart,
  Layers, Library, Loader2, MessageCircle, MoreHorizontal, Music2, Paperclip, Pause, Play,
  Plus, Radio, Send, Share2, Sparkles, Trash2, TrendingUp, UserPlus, Users, X,
} from 'lucide-react';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import TrackCard from '../components/TrackCard.jsx';
import CommentsDrawer from '../components/CommentsDrawer.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { copyToClipboard, formatCount, formatDuration, linkifyHashtags, timeAgo } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const PAGE_SIZE = 12;

function TrackAttachment({ track, queue, onOpenComments, onCountChange }) {
  const { current, isPlaying, playTrack } = usePlayer();
  const playingThis = current?.id === track.id && isPlaying;
  return (
    <div className="post-attachment">
      <Link to={`/track/${track.id}`} className="pa-cover" aria-label={`Open ${track.title}`}>
        <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={10} showTitle={false} />
      </Link>
      <div className="pa-body">
        <div className="pa-top">
          <Link to={`/track/${track.id}`} className="pa-title">{track.title}</Link>
          <span className="pa-genre">{track.genre}</span>
        </div>
        <Link to={`/${track.artist.username}`} className="pa-artist">{track.artist.displayName}</Link>
        <div className="pa-bottom">
          <span className="pa-stat"><Play size={12} fill="currentColor" /> {formatCount(track.plays)} plays</span>
          <span className="pa-dot">·</span>
          <span className="pa-stat"><Heart size={12} /> {formatCount(track.likesCount)}</span>
          <span className="pa-dot">·</span>
          <span className="pa-stat">{formatDuration(track.duration)}</span>
        </div>
      </div>
      <div className="pa-side">
        <button type="button" className={`pa-play ${playingThis ? 'playing' : ''}`} onClick={(e) => { e.stopPropagation(); playTrack(track, queue, { toggle: true }); }} aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}>
          {playingThis ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <button type="button" className="pa-comment" onClick={() => onOpenComments(track)}><MessageCircle size={14} /> {track.commentsCount ?? 0}</button>
      </div>
    </div>
  );
}

export default function FeedPage() {
  usePageTitle('Community Feed');
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const player = usePlayer();

  const [tab, setTab] = useState('latest');
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState(null);
  const [suggested, setSuggested] = useState([]);
  const [composerText, setComposerText] = useState('');
  const [attachId, setAttachId] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [ownTracks, setOwnTracks] = useState([]);
  const [posting, setPosting] = useState(false);
  const [menuPostId, setMenuPostId] = useState(null);
  const [commentsTrack, setCommentsTrack] = useState(null);
  const [busyLikeId, setBusyLikeId] = useState(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const postsRef = useRef(posts);
  const menuRef = useRef(null);
  useEffect(() => { postsRef.current = posts; }, [posts]);

  const requireLogin = () => {
    if (user) return true;
    navigate(`/login?next=${encodeURIComponent(location.pathname)}`);
    return false;
  };

  const loadFeed = useCallback(async (nextTab = tab, append = false) => {
    if (nextTab === 'following' && !user) {
      setPosts([]); setHasMore(false); setLoading(false); setError('');
      return;
    }
    if (append) setLoadingMore(true); else { setLoading(true); setError(''); }
    try {
      const offset = append ? postsRef.current.length : 0;
      const d = await api(`/feed?tab=${nextTab}&limit=${PAGE_SIZE}&offset=${offset}`);
      setPosts((prev) => (append ? [...prev, ...(d.posts || [])] : (d.posts || [])));
      setHasMore(!!d.hasMore);
    } catch (err) {
      if (append) toast(err.message, 'error'); else setError(err.message || 'Could not load the feed.');
    } finally {
      setLoading(false); setLoadingMore(false);
    }
  }, [tab, user, toast]);

  useEffect(() => { setTab('latest'); }, [user?.id]);
  useEffect(() => { loadFeed(tab, false); }, [tab, loadFeed, user?.id]);
  useEffect(() => {
    api('/meta').then(setMeta).catch(() => {});
    api('/users/suggestions').then((d) => setSuggested(d.users || [])).catch(() => {});
    if (user) {
      api(`/tracks?username=${encodeURIComponent(user.username)}&limit=50&sort=new`).then((d) => setOwnTracks(d.tracks || [])).catch(() => {});
    } else setOwnTracks([]);
  }, [user, location.key]);

  useEffect(() => {
    const onDoc = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuPostId(null); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const patchPost = (id, patch) => setPosts((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const patchPostsByAuthor = (userId, patch) => setPosts((list) => list.map((p) => (p.userId === userId ? { ...p, ...patch } : p)));

  const submitPost = async (e) => {
    e?.preventDefault();
    if (!requireLogin()) return;
    if (!composerText.trim() && !attachId) return;
    setPosting(true);
    try {
      const d = await api('/posts', { method: 'POST', body: { body: composerText.trim(), trackId: attachId } });
      setPosts((list) => [d.post, ...list]);
      setComposerText(''); setAttachId(null); setPickerOpen(false); setComposerFocused(false);
      setTab('latest');
      toast('Posted to the community feed', 'success');
    } catch (err) { toast(err.message, 'error'); }
    finally { setPosting(false); }
  };

  const toggleFollow = async (author, currentlyFollowing) => {
    if (!requireLogin()) return;
    try {
      const d = await api(`/users/${author.username}/follow`, { method: currentlyFollowing ? 'DELETE' : 'POST' });
      patchPostsByAuthor(author.id, { isFollowing: d.isFollowing });
      setSuggested((list) => list.map((u) => (u.id === author.id ? { ...u, isFollowing: d.isFollowing, followersCount: d.followersCount } : u)));
    } catch (err) { toast(err.message, 'error'); }
  };

  const likePost = async (post) => {
    if (!requireLogin()) return;
    if (busyLikeId === post.id) return;
    setBusyLikeId(post.id);
    try {
      const d = await api(`/posts/${post.id}/like`, { method: post.liked ? 'DELETE' : 'POST' });
      patchPost(post.id, { liked: d.liked, likesCount: d.likesCount });
      if (d.liked) window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyLikeId(null); }
  };

  const sharePost = async (post) => {
    const url = post.track ? `${window.location.origin}/track/${post.track.id}` : `${window.location.origin}/feed#post-${post.id}`;
    const ok = await copyToClipboard(url);
    toast(ok ? 'Link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error');
    setMenuPostId(null);
  };

  const deletePost = async (post) => {
    setMenuPostId(null);
    if (!window.confirm('Delete this post? This cannot be undone.')) return;
    try {
      await api(`/posts/${post.id}`, { method: 'DELETE' });
      setPosts((list) => list.filter((p) => p.id !== post.id));
      toast('Post deleted', 'success');
    } catch (err) { toast(err.message, 'error'); }
  };

  const attachedTrack = ownTracks.find((t) => t.id === attachId) || null;
  const topTracks = meta?.topTracks || [];
  const attachedQueue = posts.map((p) => p.track).filter(Boolean);

  return (
    <div className="feed-page page-bg">
      <div className="feed-layout">
        <main className="feed-main">
          <div className="feed-page-head">
            <div>
              <h1>Community</h1>
              <p>Fresh tracks, studio updates and posts from creators.</p>
            </div>
            <div className="segmented">
              <button type="button" className={tab === 'latest' ? 'active' : ''} onClick={() => setTab('latest')}>Latest</button>
              <button type="button" className={tab === 'following' ? 'active' : ''} onClick={() => setTab('following')}>Following</button>
            </div>
          </div>

          {user ? (
            <form className={`composer card ${composerFocused ? 'focused' : ''}`} onSubmit={submitPost}>
              <div className="composer-row">
                <Avatar user={user} size={44} />
                <textarea
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  onFocus={() => setComposerFocused(true)}
                  placeholder="What's new? Share an update or a track…"
                  rows={composerFocused || composerText ? 3 : 1}
                  maxLength={1000}
                  aria-label="Write a post"
                />
              </div>
              {attachedTrack && (
                <div className="composer-attached">
                  <CoverArt seed={attachedTrack.id} title={attachedTrack.title} color={attachedTrack.coverColor} rounded={8} showTitle={false} />
                  <div><strong>{attachedTrack.title}</strong><small>{attachedTrack.genre} · {formatDuration(attachedTrack.duration)}</small></div>
                  <button type="button" onClick={() => setAttachId(null)} aria-label="Remove attached track"><X size={16} /></button>
                </div>
              )}
              {pickerOpen && (
                <div className="composer-picker">
                  <div className="composer-picker-head">
                    <span>Attach one of your published tracks</span>
                    <button type="button" className="icon-btn small" onClick={() => setPickerOpen(false)} aria-label="Close track picker"><X size={15} /></button>
                  </div>
                  {ownTracks.length === 0 ? (
                    <div className="composer-picker-empty">
                      <Music2 size={18} /> You haven't published a track yet. <Link to="/studio">Open Studio</Link> to release your first one.
                    </div>
                  ) : (
                    <div className="composer-picker-list">
                      {ownTracks.map((t) => (
                        <button key={t.id} type="button" className={`picker-track ${attachId === t.id ? 'selected' : ''}`} onClick={() => { setAttachId(t.id); setPickerOpen(false); }}>
                          <CoverArt seed={t.id} title={t.title} color={t.coverColor} rounded={7} showTitle={false} />
                          <span><strong>{t.title}</strong><small>{t.genre} · {formatDuration(t.duration)}</small></span>
                          {attachId === t.id && <Check size={16} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="composer-bar">
                <div className="composer-tools">
                  <button type="button" className={`composer-tool ${pickerOpen || attachId ? 'active' : ''}`} onClick={() => setPickerOpen((v) => !v)}><Paperclip size={15} /> Attach track</button>
                  <span className="composer-count">{composerText.length > 0 ? `${composerText.length}/1000` : 'Share something real'}</span>
                </div>
                <button type="submit" className="btn btn-red btn-sm" disabled={posting || (!composerText.trim() && !attachId)}>
                  {posting ? <Loader2 size={15} className="spin" /> : <Send size={15} />} Post
                </button>
              </div>
            </form>
          ) : (
            <div className="composer card composer-guest">
              <div className="composer-guest-icon"><Users size={22} /></div>
              <div><strong>Join the conversation</strong><span>Log in to post updates, share tracks and follow creators.</span></div>
              <div className="composer-guest-actions"><Link to={`/login?next=${encodeURIComponent(location.pathname)}`} className="btn btn-outline btn-sm">Log in</Link><Link to="/signup" className="btn btn-red btn-sm">Sign up</Link></div>
            </div>
          )}

          {tab === 'latest' && topTracks.length > 0 && (
            <section className="trending-block card">
              <div className="trending-head">
                <div><h2><Flame size={18} /> Trending now</h2><p>Real tracks climbing the Hot Now chart.</p></div>
                <Link to="/discover/hot-now" className="text-link">Open Hot Now <ChevronRight size={15} /></Link>
              </div>
              <div className="trending-row">
                {topTracks.map((t, i) => (
                  <div className="trending-card" key={t.id}>
                    <div className="trending-art">
                      <Link to={`/track/${t.id}`}><CoverArt seed={t.id} title={t.title} color={t.coverColor} rounded={12} /></Link>
                      <span className="trending-rank">{i + 1}</span>
                      <button type="button" className="trending-play" onClick={() => player.playTrack(t, topTracks, { toggle: true })} aria-label={`Play ${t.title}`}>
                        {player.current?.id === t.id && player.isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                      </button>
                    </div>
                    <Link to={`/track/${t.id}`} className="trending-title">{t.title}</Link>
                    <Link to={`/${t.artist.username}`} className="trending-artist">{t.artist.displayName}</Link>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="feed-posts">
            {loading && (
              <div className="feed-skeleton card">
                <Loader2 size={22} className="spin" />
                <span>Loading posts…</span>
              </div>
            )}
            {!loading && error && (
              <div className="feed-empty card">
                <div className="feed-empty-icon"><Radio size={26} /></div>
                <h3>We couldn't load the feed</h3>
                <p>{error}</p>
                <button type="button" className="btn btn-dark btn-sm" onClick={() => loadFeed(tab, false)}>Retry</button>
              </div>
            )}
            {!loading && !error && tab === 'following' && !user && (
              <div className="feed-empty card">
                <div className="feed-empty-icon"><Users size={26} /></div>
                <h3>Follow creators you love</h3>
                <p>Log in to build a personal feed with posts from the artists you follow.</p>
                <Link to={`/login?next=${encodeURIComponent(location.pathname)}`} className="btn btn-red btn-sm">Log in</Link>
              </div>
            )}
            {!loading && !error && !(tab === 'following' && !user) && posts.length === 0 && (
              <div className="feed-empty card">
                <div className="feed-empty-icon">{tab === 'following' ? <UserPlus size={26} /> : <Sparkles size={26} />}</div>
                <h3>{tab === 'following' ? 'Your following feed is quiet' : 'No posts yet'}</h3>
                <p>{tab === 'following' ? 'Follow a few creators and their posts will appear here. You can find them in Latest.' : 'Be the first to post an update — or publish a track in Studio and it will land here automatically.'}</p>
                {tab === 'following'
                  ? <button type="button" className="btn btn-dark btn-sm" onClick={() => setTab('latest')}>Discover creators</button>
                  : <Link to={user ? '/studio' : '/signup'} className="btn btn-red btn-sm"><Sparkles size={15} /> {user ? 'Open Studio' : 'Join free'}</Link>}
              </div>
            )}

            {!loading && posts.map((post) => {
              const isOwn = user && user.id === post.userId;
              const tokens = linkifyHashtags(post.body);
              return (
                <article className="post-card card" key={post.id} id={`post-${post.id}`}>
                  <header className="post-head">
                    <Link to={`/${post.author.username}`} className="post-avatar-wrap"><Avatar user={post.author} size={44} /></Link>
                    <div className="post-head-meta">
                      <div className="post-head-line">
                        <Link to={`/${post.author.username}`} className="post-author">{post.author.displayName}</Link>
                        {post.postKind === 'new_track' && <span className="post-chip">New release</span>}
                      </div>
                      <div className="post-sub"><Link to={`/${post.author.username}`}>@{post.author.username}</Link><span>·</span><span>{timeAgo(post.createdAt)}</span></div>
                    </div>
                    {!isOwn && (
                      <button type="button" className={`follow-btn ${post.isFollowing ? 'following' : ''}`} onClick={() => toggleFollow(post.author, post.isFollowing)}>
                        {post.isFollowing ? 'Following' : 'Follow'}
                      </button>
                    )}
                    <div className="post-more-wrap" ref={menuPostId === post.id ? menuRef : null}>
                      <button type="button" className="icon-btn small" onClick={(e) => { e.stopPropagation(); setMenuPostId((v) => (v === post.id ? null : post.id)); }} aria-label="Post options"><MoreHorizontal size={19} /></button>
                      {menuPostId === post.id && (
                        <div className="post-menu">
                          <button type="button" onClick={() => sharePost(post)}><Copy size={15} /> Copy link</button>
                          {post.track && <Link to={`/track/${post.track.id}`} onClick={() => setMenuPostId(null)}><Music2 size={15} /> Open track</Link>}
                          {isOwn && <button type="button" className="danger" onClick={() => deletePost(post)}><Trash2 size={15} /> Delete post</button>}
                        </div>
                      )}
                    </div>
                  </header>

                  {post.body && (
                    <p className="post-body">
                      {tokens.map((tok) => (tok.type === 'tag'
                        ? <Link key={tok.key} to={`/explore?q=${encodeURIComponent(tok.value)}`} className="post-hashtag">#{tok.value}</Link>
                        : <React.Fragment key={tok.key}>{tok.value}</React.Fragment>))}
                    </p>
                  )}

                  {post.track && (
                    <TrackAttachment
                      track={post.track}
                      queue={attachedQueue}
                      onOpenComments={(tr) => setCommentsTrack(tr)}
                      onCountChange={(count) => {
                        setPosts((list) => list.map((p) => (p.id === post.id && p.track ? { ...p, track: { ...p.track, commentsCount: count } } : p)));
                        setCommentsTrack((t) => (t ? { ...t, commentsCount: count } : t));
                      }}
                    />
                  )}

                  <footer className="post-foot">
                    <button type="button" className={`post-action ${post.liked ? 'liked' : ''}`} onClick={() => likePost(post)} aria-pressed={post.liked}>
                      <Heart size={18} fill={post.liked ? 'currentColor' : 'none'} /> <span>{formatCount(post.likesCount)}</span>
                    </button>
                    {post.track ? (
                      <button type="button" className="post-action" onClick={() => setCommentsTrack(post.track)}>
                        <MessageCircle size={18} /> <span>{formatCount(post.track.commentsCount ?? 0)}</span>
                      </button>
                    ) : (
                      <span className="post-action muted"><MessageCircle size={18} /> <span>0</span></span>
                    )}
                    <button type="button" className="post-action" onClick={() => sharePost(post)}>
                      <Share2 size={17} /> <span>Share</span>
                    </button>
                    <span className="post-foot-spacer" />
                    {post.track && (
                      <Link to={`/track/${post.track.id}`} className="post-listen"><Headphones size={15} /> Listen on track page</Link>
                    )}
                  </footer>
                </article>
              );
            })}

            {!loading && hasMore && (
              <button type="button" className="btn btn-outline feed-more" onClick={() => loadFeed(tab, true)} disabled={loadingMore}>
                {loadingMore ? <Loader2 size={16} className="spin" /> : null}{loadingMore ? 'Loading…' : 'Load more posts'}
              </button>
            )}
          </div>
        </main>

        <aside className="feed-side">
          <section className="side-card card">
            <div className="side-card-head"><h3>BandLab services</h3><Link to="/services">All</Link></div>
            <div className="side-services">
              <Link to="/studio"><span style={{ background: '#fff0ee', color: '#f12c18' }}><Headphones size={19} /></span><small>Studio</small></Link>
              <Link to="/explore"><span style={{ background: '#eef7ff', color: '#0ea5e9' }}><Compass size={19} /></span><small>Explore</small></Link>
              <Link to="/library"><span style={{ background: '#eefbf3', color: '#16a34a' }}><Library size={19} /></span><small>Library</small></Link>
              <Link to="/discover/hot-now"><span style={{ background: '#f5f0ff', color: '#8b5cf6' }}><Flame size={19} /></span><small>Hot Now</small></Link>
            </div>
          </section>

          {user ? (
            <section className="side-card card">
              <div className="side-card-head"><h3>Your studio</h3><Link to="/library">Library</Link></div>
              <div className="side-user">
                <Avatar user={user} size={44} />
                <div><strong>{user.displayName}</strong><span>@{user.username}</span></div>
              </div>
              <div className="side-stats">
                <div><strong>{ownTracks.length}</strong><span>Published</span></div>
                <div><strong>{formatCount(ownTracks.reduce((sum, t) => sum + (t.plays || 0), 0))}</strong><span>Total plays</span></div>
                <div><strong>{formatCount(ownTracks.reduce((sum, t) => sum + (t.likesCount || 0), 0))}</strong><span>Likes</span></div>
              </div>
              <Link to="/studio" className="btn btn-red side-cta"><Plus size={16} /> New project in Studio</Link>
            </section>
          ) : (
            <section className="side-card side-join card">
              <div className="side-join-art"><CoverArt seed="join-bandlab" title="Create" rounded={14} /></div>
              <h3>Make your first track today</h3>
              <p>Free studio, real instruments and a community ready to listen.</p>
              <Link to="/signup" className="btn btn-red side-cta">Create free account</Link>
              <Link to="/login" className="btn btn-outline side-cta">Log in</Link>
            </section>
          )}

          <section className="side-card card">
            <div className="side-card-head"><h3>People to follow</h3><span className="side-count">{suggested.length}</span></div>
            {suggested.length === 0 ? (
              <div className="side-empty">
                <div className="side-empty-icon"><UserPlus size={19} /></div>
                <strong>Grow your circle</strong>
                <p>New artists will appear here as they join. Share your profile so friends can find your music.</p>
                {user && <button type="button" className="btn btn-outline btn-sm" onClick={async () => { const ok = await copyToClipboard(`${window.location.origin}/${user.username}`); toast(ok ? 'Profile link copied' : 'Could not copy link', ok ? 'success' : 'error'); }}><Copy size={14} /> Copy profile link</button>}
              </div>
            ) : (
              <div className="suggest-list">
                {suggested.map((u) => {
                  const own = user && u.id === user.id;
                  if (own) return null;
                  return (
                    <div className="suggest-row" key={u.id}>
                      <Link to={`/${u.username}`}><Avatar user={u} size={38} /></Link>
                      <div className="suggest-meta"><Link to={`/${u.username}`}>{u.displayName}</Link><span>{u.tracksCount} track{u.tracksCount === 1 ? '' : 's'} · {formatCount(u.followersCount)} followers</span></div>
                      <button type="button" className={`follow-btn small ${u.isFollowing ? 'following' : ''}`} onClick={() => toggleFollow({ id: u.id, username: u.username }, u.isFollowing)}>{u.isFollowing ? 'Following' : 'Follow'}</button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="side-card side-promo">
            <div className="side-promo-bars">{Array.from({ length: 20 }, (_, i) => <i key={i} style={{ height: `${16 + ((i * 37) % 70)}%` }} />)}</div>
            <span className="side-promo-kicker"><Sparkles size={13} /> BandLab Studio</span>
            <h3>Your next release starts with one idea.</h3>
            <p>Record, program beats, mix and publish — right from your browser.</p>
            <Link to="/studio" className="btn btn-white btn-sm">Open Studio <ChevronRight size={15} /></Link>
          </section>

          <p className="feed-side-foot">BandLab rebuilt · real accounts, real audio, real posts.</p>
        </aside>
      </div>

      <CommentsDrawer
        track={commentsTrack}
        open={Boolean(commentsTrack)}
        onClose={() => setCommentsTrack(null)}
        onCountChange={(count) => {
          if (!commentsTrack) return;
          setPosts((list) => list.map((p) => (p.track && p.track.id === commentsTrack.id ? { ...p, track: { ...p.track, commentsCount: count } } : p)));
          setCommentsTrack((t) => (t ? { ...t, commentsCount: count } : t));
        }}
      />
    </div>
  );
}
