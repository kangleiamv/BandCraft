import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Check, ChevronDown, Clock, ExternalLink, Flame, GitBranch, Heart, Link2, Loader2,
  MessageCircle, MoreHorizontal, Music2, Pause, Play, Search, Share2, Sparkles, TrendingUp, UserPlus,
} from 'lucide-react';
import CoverArt from '../components/CoverArt.jsx';
import CommentsDrawer from '../components/CommentsDrawer.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { copyToClipboard, formatCount, formatDuration, getCoverPalette } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const SORTS = [
  { id: 'hot', label: 'Hot Now', desc: 'What everyone is playing', icon: Flame },
  { id: 'new', label: 'Fresh Drops', desc: 'The newest uploads first', icon: Clock },
  { id: 'top', label: 'Most Played', desc: 'All-time favorites', icon: TrendingUp },
];
const GENRE_NAMES = ['Hip Hop', 'Pop', 'Rock', 'Electronic', 'R&B', 'Lo-Fi', 'Jazz', 'Indie', 'Classical', 'Other'];

export default function DiscoverPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const player = usePlayer();
  const {
    current, isPlaying, currentTime, duration, playTrack, toggle, updateTrack,
  } = player;

  const [sort, setSort] = useState('hot');
  const [genre, setGenre] = useState('');
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [commentsTrack, setCommentsTrack] = useState(null);
  const [busyLike, setBusyLike] = useState(false);
  const sortLabel = SORTS.find((s) => s.id === sort)?.label || 'Hot Now';
  usePageTitle(genre ? `${sortLabel} · ${genre}` : sortLabel);

  const scrollRef = useRef(null);
  const menuRef = useRef(null);
  const activeIndexRef = useRef(0);
  const tracksRef = useRef([]);
  const isPlayingRef = useRef(isPlaying);
  const currentIdRef = useRef(current?.id || null);
  const interactedRef = useRef(false);

  useEffect(() => { tracksRef.current = tracks; }, [tracks]);
  useEffect(() => { activeIndexRef.current = activeIndex; }, [activeIndex]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { currentIdRef.current = current?.id || null; }, [current]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ sort, limit: '30' });
      if (genre) params.set('genre', genre);
      const d = await api(`/tracks?${params.toString()}`);
      setTracks(d.tracks || []);
      setActiveIndex(0);
      activeIndexRef.current = 0;
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    } catch (err) {
      setError(err.message || 'Could not load the feed.');
    } finally {
      setLoading(false);
    }
  }, [sort, genre]);

  useEffect(() => { load(); }, [load]);

  // Deep link back to a track via history state (optional) is not required; scroll top on sort change.
  useEffect(() => { setMenuOpen(false); }, [location.key]);

  useEffect(() => {
    const onDoc = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const h = el.clientHeight || 1;
    const idx = Math.max(0, Math.min(tracksRef.current.length - 1, Math.round(el.scrollTop / h)));
    if (idx !== activeIndexRef.current) {
      activeIndexRef.current = idx;
      setActiveIndex(idx);
    }
  };

  // When the active slide changes and the feed is playing, keep the music in sync with the feed.
  useEffect(() => {
    if (!interactedRef.current) return undefined;
    const t = setTimeout(() => {
      if (!isPlayingRef.current) return;
      const tr = tracks[activeIndex];
      if (tr && currentIdRef.current !== tr.id) {
        playTrack(tr, tracks, { toggle: false });
      }
    }, 280);
    return () => clearTimeout(t);
  }, [activeIndex, tracks, playTrack]);

  const activeTrack = tracks[activeIndex] || tracks[0] || null;

  const patchTrack = (id, patch) => {
    setTracks((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    updateTrack(id, patch);
  };

  const requireLogin = (nextPath) => {
    if (user) return true;
    navigate(`/login?next=${encodeURIComponent(nextPath || '/discover/hot-now')}`);
    return false;
  };

  const handlePlay = (track) => {
    if (!track) return;
    interactedRef.current = true;
    if (current?.id === track.id) {
      toggle();
    } else {
      playTrack(track, tracks, { toggle: false });
    }
  };

  const handleLike = async (track) => {
    if (!requireLogin()) return;
    if (busyLike) return;
    setBusyLike(true);
    try {
      const d = await api(`/tracks/${track.id}/like`, { method: track.liked ? 'DELETE' : 'POST' });
      patchTrack(track.id, { liked: d.liked, likesCount: d.likesCount });
      if (d.liked) window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyLike(false); }
  };

  const handleFollow = async (track) => {
    if (!requireLogin()) return;
    if (user && track.userId === user.id) return;
    try {
      const d = await api(`/users/${track.artist.username}/follow`, { method: track.isFollowing ? 'DELETE' : 'POST' });
      setTracks((list) => list.map((t) => (t.userId === track.userId ? { ...t, isFollowing: d.isFollowing } : t)));
      player.queue.forEach((t) => { if (t.userId === track.userId) updateTrack(t.id, { isFollowing: d.isFollowing }); });
    } catch (err) { toast(err.message, 'error'); }
  };

  const handleShare = async (track) => {
    const url = `${window.location.origin}/track/${track.id}`;
    const ok = await copyToClipboard(url);
    toast(ok ? 'Track link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error');
  };

  const handleFork = async (track) => {
    if (!requireLogin()) return;
    try {
      const d = await api(`/tracks/${track.id}/fork`, { method: 'POST' });
      toast('Remix project created in your studio', 'success');
      navigate(`/studio?project=${d.project.id}`);
    } catch (err) { toast(err.message, 'error'); }
  };

  const sortMeta = SORTS.find((s) => s.id === sort) || SORTS[0];
  const showHeaderGlow = Boolean(activeTrack);

  return (
    <div className="discover-page">
      <div className="discover-overlay-top">
        <div className="discover-menu-wrap" ref={menuRef}>
          <button type="button" className="discover-title-btn" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}>
            <span>{sortMeta.label}{genre ? ` · ${genre}` : ''}</span>
            <ChevronDown size={18} style={{ transform: menuOpen ? 'rotate(180deg)' : 'none' }} />
          </button>
          {menuOpen && (
            <div className="discover-menu">
              <div className="discover-menu-label">Feed</div>
              {SORTS.map((s) => (
                <button key={s.id} type="button" className={`discover-opt ${sort === s.id ? 'active' : ''}`} onClick={() => { setSort(s.id); setMenuOpen(false); }}>
                  <span className="discover-opt-icon"><s.icon size={17} /></span>
                  <span className="discover-opt-text"><strong>{s.label}</strong><small>{s.desc}</small></span>
                  {sort === s.id && <Check size={16} />}
                </button>
              ))}
              <div className="discover-menu-label">Genre</div>
              <div className="discover-genres">
                <button type="button" className={`genre-chip-dark ${!genre ? 'active' : ''}`} onClick={() => { setGenre(''); setMenuOpen(false); }}>All genres</button>
                {GENRE_NAMES.map((g) => (
                  <button key={g} type="button" className={`genre-chip-dark ${genre === g ? 'active' : ''}`} onClick={() => { setGenre(g); setMenuOpen(false); }}>{g}</button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="discover-top-actions">
          <button type="button" className="media-top-btn" onClick={() => activeTrack && handleShare(activeTrack)} aria-label="Share current track" title="Share track"><Share2 size={19} /></button>
          <Link to="/explore" className="media-top-btn" aria-label="Search tracks and artists" title="Search"><Search size={20} /></Link>
        </div>
      </div>

      <div className="discover-scroll" ref={scrollRef} onScroll={handleScroll}>
        {loading && (
          <div className="discover-state dark">
            <div className="discover-state-art loading-art"><Loader2 size={30} className="spin" /></div>
            <h2>Tuning the feed…</h2>
            <p>Finding the tracks everyone is talking about.</p>
          </div>
        )}

        {!loading && error && (
          <div className="discover-state dark">
            <div className="discover-state-art"><Music2 size={30} /></div>
            <h2>We lost the beat</h2>
            <p>{error}</p>
            <button type="button" className="btn btn-white" onClick={load}>Try again</button>
          </div>
        )}

        {!loading && !error && tracks.length === 0 && (
          <div className="discover-state dark">
            <div className="discover-state-art"><Sparkles size={30} /></div>
            <h2>{genre ? `No ${genre} tracks yet` : 'Hot Now is warming up'}</h2>
            <p>{genre ? 'Be the first to drop a track in this genre — or explore everything else on the feed.' : 'No tracks have been published yet. Open Studio, make something real, and it will show up right here.'}</p>
            <div className="discover-state-actions">
              {genre && <button type="button" className="btn btn-ghost" onClick={() => setGenre('')}>Show all genres</button>}
              <Link to={user ? '/studio' : '/signup'} className="btn btn-red"><Sparkles size={16} /> {user ? 'Open Studio' : 'Start creating'}</Link>
            </div>
          </div>
        )}

        {!loading && !error && tracks.map((track, idx) => {
          const palette = getCoverPalette(track.id, track.coverColor);
          const isActive = idx === activeIndex;
          const isCurrent = current?.id === track.id;
          const playingThis = isCurrent && isPlaying;
          const dur = isCurrent && Number.isFinite(duration) && duration > 0 ? duration : (track.duration || 0);
          const pct = isActive && isCurrent && dur > 0 ? Math.min(100, (currentTime / dur) * 100) : 0;
          const isOwn = user && user.id === track.userId;
          return (
            <section
              key={track.id}
              className={`media-slide ${isActive ? 'active' : ''}`}
              style={{ '--glow': palette.via, '--deep': palette.to, '--accent': palette.accent }}
              aria-label={`${track.title} by ${track.artist.displayName}`}
            >
              <div className="media-bg" aria-hidden="true">
                <span className="media-orb orb-a" />
                <span className="media-orb orb-b" />
                <div className="media-noise" />
              </div>

              <div className="media-stage">
                <div className="media-cover-wrap">
                  <button type="button" className="media-cover-btn" onClick={() => handlePlay(track)} aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}>
                    <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={22} className="media-cover" />
                    <span className={`media-cover-play ${playingThis ? 'playing' : ''}`}>
                      {playingThis ? <Pause size={24} fill="currentColor" /> : <Play size={26} fill="currentColor" style={{ marginLeft: 3 }} />}
                    </span>
                  </button>
                  {playingThis && (
                    <div className="media-eq" aria-hidden="true">
                      {Array.from({ length: 5 }, (_, i) => <i key={i} style={{ animationDelay: `${i * 0.13}s` }} />)}
                    </div>
                  )}
                </div>
              </div>

              <div className="media-rail">
                <div className="rail-item">
                  <button type="button" className={`rail-btn ${track.liked ? 'liked' : ''}`} onClick={() => handleLike(track)} aria-label={track.liked ? 'Unlike track' : 'Like track'} aria-pressed={track.liked}>
                    <Heart size={23} fill={track.liked ? 'currentColor' : 'none'} />
                  </button>
                  <span>{formatCount(track.likesCount)}</span>
                </div>
                <div className="rail-item">
                  <button type="button" className="rail-btn" onClick={() => setCommentsTrack(track)} aria-label="Open comments">
                    <MessageCircle size={23} />
                  </button>
                  <span>{formatCount(track.commentsCount)}</span>
                </div>
                <div className="rail-item rail-fork">
                  <button type="button" className="rail-btn" onClick={() => handleFork(track)} aria-label="Remix this track in Studio" title="Remix in Studio">
                    <GitBranch size={22} />
                  </button>
                  <span>Remix</span>
                </div>
                <div className="rail-item">
                  <button type="button" className="rail-btn" onClick={() => handleShare(track)} aria-label="Share track">
                    <Share2 size={22} />
                  </button>
                  <span>Share</span>
                </div>
                <div className="rail-item rail-open">
                  <Link to={`/track/${track.id}`} className="rail-btn" aria-label="Open full track page" title="Open track page">
                    <ExternalLink size={21} />
                  </Link>
                  <span>More</span>
                </div>
              </div>

              <div className="media-bottom">
                <Link to={`/track/${track.id}`} className="media-thumb" aria-label={`Open ${track.title}`}>
                  <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={12} showTitle={false} />
                </Link>
                <div className="media-meta">
                  <Link to={`/track/${track.id}`} className="media-title">{track.title}</Link>
                  <div className="media-sub">
                    <Link to={`/${track.artist.username}`} className="media-artist">{track.artist.displayName}</Link>
                    <span className="media-dot">·</span>
                    <span>{track.genre}</span>
                    <span className="media-dot">·</span>
                    <span>{formatDuration(track.duration)}</span>
                  </div>
                  <div className="media-meta-actions">
                    {!isOwn && (
                      <button type="button" className={`media-follow ${track.isFollowing ? 'following' : ''}`} onClick={() => handleFollow(track)}>
                        {track.isFollowing ? 'Following' : <><UserPlus size={14} /> Follow</>}
                      </button>
                    )}
                    {isOwn && <span className="media-own-chip">Your track</span>}
                    {track.tags?.length > 0 && (
                      <div className="media-tags">
                        {track.tags.slice(0, 3).map((tag) => <Link key={tag} to={`/explore?q=${encodeURIComponent(tag)}`} className="media-tag">#{tag}</Link>)}
                      </div>
                    )}
                  </div>
                </div>
                <div className="media-controls-inline">
                  <button type="button" className="media-inline-play" onClick={() => handlePlay(track)} aria-label={playingThis ? 'Pause' : 'Play'}>
                    {playingThis ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                  </button>
                  <div className="media-inline-info">
                    <span className="media-inline-time">{isCurrent ? formatDuration(currentTime) : '0:00'} / {formatDuration(dur)}</span>
                    <div className="media-inline-bar"><i style={{ width: `${pct}%` }} /></div>
                  </div>
                </div>
              </div>

              <div className="media-progress" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
              {isActive && tracks.length > 1 && idx === 0 && (
                <div className="media-scroll-hint" aria-hidden="true"><ChevronDown size={16} /> Scroll for the next track</div>
              )}
            </section>
          );
        })}
      </div>

      <CommentsDrawer
        track={commentsTrack}
        open={Boolean(commentsTrack)}
        onClose={() => setCommentsTrack(null)}
        onCountChange={(count) => {
          if (!commentsTrack) return;
          patchTrack(commentsTrack.id, { commentsCount: count });
          setCommentsTrack((t) => (t ? { ...t, commentsCount: count } : t));
        }}
      />
    </div>
  );
}
