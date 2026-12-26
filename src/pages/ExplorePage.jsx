import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Disc3, Flame, Headphones, Loader2, Music2, Play, Search, Sparkles, TrendingUp, UserPlus, Users, X,
} from 'lucide-react';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import TrackCard from '../components/TrackCard.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatCount } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const GENRE_TILES = [
  { name: 'Hip Hop', cls: 'g-hiphop', emoji: '🎤' },
  { name: 'Pop', cls: 'g-pop', emoji: '✨' },
  { name: 'Electronic', cls: 'g-electronic', emoji: '⚡' },
  { name: 'R&B', cls: 'g-rnb', emoji: '🌙' },
  { name: 'Rock', cls: 'g-rock', emoji: '🎸' },
  { name: 'Lo-Fi', cls: 'g-lofi', emoji: '🌆' },
];

export default function ExplorePage() {
  usePageTitle('Explore');
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const genre = params.get('genre') || '';
  const [input, setInput] = useState(q);
  const [tracks, setTracks] = useState([]);
  const [artists, setArtists] = useState([]);
  const [total, setTotal] = useState(0);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reqRef = useRef(0);

  useEffect(() => { setInput(q); }, [q]);

  useEffect(() => {
    api('/meta').then(setMeta).catch(() => {});
  }, []);

  useEffect(() => {
    const reqId = ++reqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (genre) search.set('genre', genre);
    api(`/search?${search.toString()}`, { signal: controller.signal })
      .then((d) => {
        if (reqId !== reqRef.current) return;
        setTracks(d.tracks || []); setArtists(d.artists || []); setTotal(d.total || 0);
      })
      .catch((err) => {
        if (err.name === 'AbortError' || reqId !== reqRef.current) return;
        setError(err.message || 'Search failed.');
      })
      .finally(() => { if (reqId === reqRef.current) setLoading(false); });
    return () => controller.abort();
  }, [q, genre]);

  const applyParams = (nextQ, nextGenre) => {
    const p = new URLSearchParams();
    if (nextQ) p.set('q', nextQ);
    if (nextGenre) p.set('genre', nextGenre);
    const s = p.toString();
    navigate(`/explore${s ? `?${s}` : ''}`);
  };

  const submit = (e) => {
    e.preventDefault();
    applyParams(input.trim(), genre);
  };

  const toggleFollow = async (artist) => {
    if (!user) { navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
    try {
      const d = await api(`/users/${artist.username}/follow`, { method: artist.isFollowing ? 'DELETE' : 'POST' });
      setArtists((list) => list.map((a) => (a.id === artist.id ? { ...a, isFollowing: d.isFollowing, followersCount: d.followersCount } : a)));
      setTracks((list) => list.map((t) => (t.userId === artist.id ? { ...t, isFollowing: d.isFollowing } : t)));
    } catch (err) { toast(err.message, 'error'); }
  };

  const hasFilter = Boolean(q || genre);
  const genreCount = (name) => meta?.genres?.find((g) => g.name === name)?.count || 0;

  return (
    <div className="explore-page page-bg">
      <div className="explore-hero">
        <div className="explore-hero-inner">
          <span className="kicker"><CompassIcon /> Explore BandCraft</span>
          <h1>Find your next favorite sound.</h1>
          <p>Search real tracks and artists from the community, or dive into a genre.</p>
          <form className="explore-search" onSubmit={submit} role="search">
            <Search size={20} />
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Search tracks, artists, genres or #tags" aria-label="Search tracks and artists" />
            {input && <button type="button" className="explore-clear" onClick={() => { setInput(''); if (q) applyParams('', genre); }} aria-label="Clear search"><X size={17} /></button>}
            <button type="submit" className="btn btn-red">Search</button>
          </form>
          {meta?.trendingTags?.length > 0 && (
            <div className="explore-trending">
              <span><TrendingUp size={14} /> Trending:</span>
              {meta.trendingTags.slice(0, 7).map((t) => (
                <button key={t.tag} type="button" onClick={() => applyParams(t.tag, '')}>#{t.tag}</button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="explore-body">
        <div className="explore-genres-strip">
          <button type="button" className={`genre-pill ${!genre ? 'active' : ''}`} onClick={() => applyParams(q, '')}>All genres</button>
          {(meta?.genres || GENRE_TILES.map((g) => ({ name: g.name, count: 0 }))).map((g) => (
            <button key={g.name} type="button" className={`genre-pill ${genre === g.name ? 'active' : ''}`} onClick={() => applyParams(q, genre === g.name ? '' : g.name)}>
              {g.name}{g.count > 0 ? <span>{g.count}</span> : null}
            </button>
          ))}
        </div>

        {!hasFilter && (
          <section className="explore-section">
            <div className="explore-section-head">
              <div><h2>Browse by genre</h2><p>Pick a lane and see what creators are making.</p></div>
            </div>
            <div className="genre-tiles">
              {GENRE_TILES.map((g) => (
                <button key={g.name} type="button" className={`genre-tile ${g.cls}`} onClick={() => applyParams('', g.name)}>
                  <span className="genre-tile-icon">{g.emoji}</span>
                  <span className="genre-tile-text"><strong>{g.name}</strong><small>{genreCount(g.name) > 0 ? `${genreCount(g.name)} track${genreCount(g.name) === 1 ? '' : 's'}` : 'Explore genre'}</small></span>
                  <ArrowRight size={18} />
                </button>
              ))}
            </div>
          </section>
        )}

        {hasFilter && (
          <div className="explore-result-head">
            <div>
              <h2>{q ? <>Results for <span>“{q}”</span></> : genre ? <>{genre} tracks</> : 'Search results'}</h2>
              <p>{loading ? 'Searching…' : `${total} track${total === 1 ? '' : 's'}${q && genre ? ` in ${genre}` : ''}${artists.length ? ` · ${artists.length} artist${artists.length === 1 ? '' : 's'}` : ''}`}</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => applyParams('', '')}>Clear filters</button>
          </div>
        )}

        {loading && (
          <div className="explore-loading"><Loader2 size={24} className="spin" /><span>Loading tracks…</span></div>
        )}
        {!loading && error && (
          <div className="explore-empty"><div className="explore-empty-icon"><Disc3 size={26} /></div><h3>Search is temporarily off-beat</h3><p>{error}</p><button type="button" className="btn btn-dark btn-sm" onClick={() => applyParams(q, genre)}>Try again</button></div>
        )}

        {!loading && !error && artists.length > 0 && (
          <section className="explore-artists">
            <h3 className="explore-subhead"><Users size={17} /> Artists</h3>
            <div className="artist-result-grid">
              {artists.map((a) => (
                <div className="artist-result card" key={a.id}>
                  <Link to={`/${a.username}`}><Avatar user={a} size={56} /></Link>
                  <div className="artist-result-meta">
                    <Link to={`/${a.username}`} className="artist-result-name">{a.displayName}</Link>
                    <span>@{a.username} · {a.tracksCount} track{a.tracksCount === 1 ? '' : 's'}</span>
                  </div>
                  {(!user || user.id !== a.id) && (
                    <button type="button" className={`follow-btn small ${a.isFollowing ? 'following' : ''}`} onClick={() => toggleFollow(a)}>
                      {a.isFollowing ? 'Following' : <><UserPlus size={13} /> Follow</>}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {!loading && !error && (
          <section className="explore-tracks">
            <div className="explore-section-head">
              <div>
                <h2>{hasFilter ? 'Tracks' : 'All tracks'}</h2>
                <p>{hasFilter ? 'Matching releases from the community.' : 'Every published track, ranked by what people are loving right now.'}</p>
              </div>
              {tracks.length > 0 && <span className="explore-count">{tracks.length} showing</span>}
            </div>
            {tracks.length === 0 ? (
              <div className="explore-empty">
                <div className="explore-empty-icon"><Music2 size={26} /></div>
                <h3>No tracks found{hasFilter ? <> for {q ? `“${q}”` : genre}</> : ' yet'}</h3>
                <p>{hasFilter ? 'Try a different spelling, a broader search, or clear your filters. Or make the first track for this sound yourself.' : 'Nothing has been published yet. Be the first — your track will appear here and on Hot Now.'}</p>
                <div className="explore-empty-actions">
                  {hasFilter && <button type="button" className="btn btn-outline btn-sm" onClick={() => applyParams('', '')}>Clear filters</button>}
                  <Link to={user ? '/studio' : '/signup'} className="btn btn-red btn-sm"><Sparkles size={15} /> {user ? 'Open Studio' : 'Start creating'}</Link>
                </div>
              </div>
            ) : (
              <div className="track-grid">
                {tracks.map((t) => <TrackCard key={t.id} track={t} list={tracks} />)}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function CompassIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" /><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </svg>
  );
}
