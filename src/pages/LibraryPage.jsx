import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Clock, Disc3, ExternalLink, FolderOpen, Headphones, Heart, Layers,
  Loader2, Music2, Pause, Play, Plus, Search, Sparkles, Trash2, UploadCloud, X,
} from 'lucide-react';
import CoverArt from '../components/CoverArt.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatCount, formatDate, formatDuration, formatRelativeModified, timeAgo } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const TABS = [
  { id: 'projects', label: 'Projects', icon: FolderOpen, hint: 'Unreleased and published studio sessions' },
  { id: 'published', label: 'Published', icon: Disc3, hint: 'Tracks released to your profile and feeds' },
  { id: 'liked', label: 'Liked songs', icon: Heart, hint: 'Tracks you’ve liked across BandCraft' },
];

export default function LibraryPage() {
  usePageTitle('Your Library');
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const player = usePlayer();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'projects';
  const [projects, setProjects] = useState([]);
  const [published, setPublished] = useState([]);
  const [liked, setLiked] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [busyId, setBusyId] = useState(null);

  const loadAll = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const [p, pub, lk] = await Promise.all([
        api('/projects'),
        api(`/tracks?username=${encodeURIComponent(user.username)}&sort=new&limit=50`),
        api('/me/likes'),
      ]);
      setProjects(p.projects || []);
      setPublished(pub.tracks || []);
      setLiked(lk.tracks || []);
    } catch (err) {
      toast(err.message || 'Could not load your library.', 'error');
    } finally {
      setLoading(false);
    }
  }, [user, toast]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const setTab = (id) => {
    setFilter('');
    setParams(id === 'projects' ? {} : { tab: id }, { replace: true });
  };

  const deleteProject = async (project) => {
    if (!window.confirm(`Delete the project “${project.title}”? ${project.publishedTrack ? 'Its published track will stay online, but the studio project will be gone.' : 'This cannot be undone.'}`)) return;
    setBusyId(project.id);
    try {
      await api(`/projects/${project.id}`, { method: 'DELETE' });
      setProjects((list) => list.filter((p) => p.id !== project.id));
      toast('Project deleted', 'success');
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyId(null); }
  };

  const deleteTrack = async (track) => {
    if (!window.confirm(`Take “${track.title}” offline? It will be removed from feeds, profiles and search.`)) return;
    setBusyId(track.id);
    try {
      await api(`/tracks/${track.id}`, { method: 'DELETE' });
      setPublished((list) => list.filter((t) => t.id !== track.id));
      setProjects((list) => list.map((p) => (p.publishedTrack?.id === track.id ? { ...p, publishedTrack: null } : p)));
      toast('Track removed from your published music', 'success');
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyId(null); }
  };

  const unlikeTrack = async (track) => {
    setBusyId(track.id);
    try {
      await api(`/tracks/${track.id}/like`, { method: 'DELETE' });
      setLiked((list) => list.filter((t) => t.id !== track.id));
      player.updateTrack(track.id, { liked: false, likesCount: Math.max(0, (track.likesCount || 1) - 1) });
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyId(null); }
  };

  const counts = { projects: projects.length, published: published.length, liked: liked.length };
  const query = filter.trim().toLowerCase();
  const shownProjects = useMemo(() => projects.filter((p) => !query || p.title.toLowerCase().includes(query)), [projects, query]);
  const shownPublished = useMemo(() => published.filter((t) => !query || t.title.toLowerCase().includes(query) || (t.genre || '').toLowerCase().includes(query)), [published, query]);
  const shownLiked = useMemo(() => liked.filter((t) => !query || t.title.toLowerCase().includes(query) || t.artist.displayName.toLowerCase().includes(query)), [liked, query]);
  const activeTab = TABS.find((t) => t.id === tab) || TABS[0];

  return (
    <div className="library-page">
      <div className="library-layout">
        <aside className="library-side">
          <div className="library-side-head">
            <span className="kicker">Your music</span>
            <h1>Library</h1>
            <p>Projects, releases and saved tracks.</p>
          </div>
          <nav className="library-tabs" aria-label="Library sections">
            {TABS.map((t) => (
              <button key={t.id} type="button" className={`library-tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                <t.icon size={18} />
                <span>{t.label}</span>
                <em>{counts[t.id]}</em>
              </button>
            ))}
          </nav>
          <div className="library-side-card">
            <div className="lsc-icon"><Sparkles size={18} /></div>
            <strong>Everything autosaves</strong>
            <p>Changes in Studio are saved to your library as you work. Publish when you're ready for the world to hear it.</p>
          </div>
        </aside>

        <main className="library-main">
          <div className="library-toolbar">
            <div className="library-title">
              <h2>{activeTab.label} <span>{loading ? '…' : counts[tab]}</span></h2>
              <p>{activeTab.hint}</p>
            </div>
            <div className="library-tools">
              <div className="library-search">
                <Search size={16} />
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search your library" aria-label="Search your library" />
                {filter && <button type="button" onClick={() => setFilter('')} aria-label="Clear search"><X size={14} /></button>}
              </div>
              <Link to="/studio" className="btn btn-dark btn-sm new-project-btn"><Plus size={16} /> New</Link>
            </div>
          </div>

          {loading ? (
            <div className="library-loading"><Loader2 size={24} className="spin" /><span>Loading your library…</span></div>
          ) : (
            <>
              {tab === 'projects' && (
                shownProjects.length === 0 ? (
                  <LibraryEmpty
                    filter={filter}
                    icon={FolderOpen}
                    title={filter ? 'No projects match your search' : 'Start your first project'}
                    text={filter ? 'Try a different project title or clear the search.' : 'Open Studio to record an idea, program a beat or import audio. It will appear here automatically.'}
                    actionLabel="Open Studio"
                    actionTo="/studio"
                  />
                ) : (
                  <div className="library-list">
                    {shownProjects.map((p) => (
                      <div key={p.id} className="library-row" onClick={() => navigate(`/studio?project=${p.id}`)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/studio?project=${p.id}`); }}>
                        <div className="library-row-art">
                          <CoverArt seed={p.id} title={p.title} rounded={10} />
                          <span className="library-row-play"><Play size={16} fill="currentColor" /></span>
                        </div>
                        <div className="library-row-main">
                          <div className="library-row-title-line">
                            <strong>{p.title}</strong>
                            {p.publishedTrack ? <span className="chip chip-green">Published</span> : <span className="chip chip-gray">Draft</span>}
                            {p.forkedFrom && <span className="chip chip-purple">Remix</span>}
                          </div>
                          <div className="library-row-meta">
                            <span><Clock size={13} /> Modified {formatRelativeModified(p.updatedAt)}</span>
                            {p.publishedTrack && <><span className="meta-dot">·</span><span>{formatCount(p.publishedTrack.plays || 0)} plays</span><span className="meta-dot">·</span><span>{formatCount(p.publishedTrack.likesCount || 0)} likes</span></>}
                          </div>
                        </div>
                        <div className="library-row-actions" onClick={(e) => e.stopPropagation()}>
                          {p.publishedTrack && <Link to={`/track/${p.publishedTrack.id}`} className="icon-text-btn" title="View published track"><ExternalLink size={15} /><span>View</span></Link>}
                          <Link to={`/studio?project=${p.id}`} className="btn btn-outline btn-xs">Open</Link>
                          <button type="button" className="icon-btn danger-hover" onClick={() => deleteProject(p)} disabled={busyId === p.id} aria-label={`Delete ${p.title}`} title="Delete project">{busyId === p.id ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              )}

              {tab === 'published' && (
                shownPublished.length === 0 ? (
                  <LibraryEmpty
                    filter={filter}
                    icon={UploadCloud}
                    title={filter ? 'No released tracks match your search' : 'You haven’t published a track yet'}
                    text={filter ? 'Try a different title or genre.' : 'Finish a project in Studio and hit Publish. Your release will show up here, on your profile and in Hot Now.'}
                    actionLabel="Publish from Studio"
                    actionTo="/studio"
                  />
                ) : (
                  <div className="library-list">
                    {shownPublished.map((t) => {
                      const playingThis = player.current?.id === t.id && player.isPlaying;
                      return (
                        <div key={t.id} className="library-row library-track-row">
                          <button type="button" className={`row-play-btn ${playingThis ? 'playing' : ''}`} onClick={() => player.playTrack(t, shownPublished, { toggle: true })} aria-label={playingThis ? `Pause ${t.title}` : `Play ${t.title}`}>
                            {playingThis ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />}
                          </button>
                          <Link to={`/track/${t.id}`} className="library-row-art static"><CoverArt seed={t.id} title={t.title} color={t.coverColor} rounded={10} /></Link>
                          <div className="library-row-main">
                            <div className="library-row-title-line"><Link to={`/track/${t.id}`} className="row-title-link">{t.title}</Link><span className="chip chip-gray">{t.genre}</span></div>
                            <div className="library-row-meta">
                              <span>Published {formatDate(t.publishedAt)}</span><span className="meta-dot">·</span><span>{formatDuration(t.duration)}</span><span className="meta-dot">·</span><span>{formatCount(t.plays)} plays</span><span className="meta-dot">·</span><span>{formatCount(t.likesCount)} likes</span><span className="meta-dot">·</span><span>{formatCount(t.commentsCount)} comments</span>
                            </div>
                          </div>
                          <div className="library-row-actions">
                            <Link to={`/track/${t.id}`} className="icon-text-btn"><ExternalLink size={15} /><span>View</span></Link>
                            <button type="button" className="icon-btn danger-hover" onClick={() => deleteTrack(t)} disabled={busyId === t.id} aria-label={`Delete ${t.title}`} title="Take track offline">{busyId === t.id ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}

              {tab === 'liked' && (
                shownLiked.length === 0 ? (
                  <LibraryEmpty
                    filter={filter}
                    icon={Heart}
                    title={filter ? 'No liked tracks match your search' : 'No liked songs yet'}
                    text={filter ? 'Try searching for a different title or artist.' : 'Tap the heart on tracks you love in Hot Now, Explore or the feed. They’ll be collected here for quick listening.'}
                    actionLabel="Explore tracks"
                    actionTo="/explore"
                  />
                ) : (
                  <div className="library-list">
                    {shownLiked.map((t) => {
                      const playingThis = player.current?.id === t.id && player.isPlaying;
                      return (
                        <div key={t.id} className="library-row library-track-row">
                          <button type="button" className={`row-play-btn ${playingThis ? 'playing' : ''}`} onClick={() => player.playTrack(t, shownLiked, { toggle: true })} aria-label={playingThis ? `Pause ${t.title}` : `Play ${t.title}`}>
                            {playingThis ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />}
                          </button>
                          <Link to={`/track/${t.id}`} className="library-row-art static"><CoverArt seed={t.id} title={t.title} color={t.coverColor} rounded={10} /></Link>
                          <div className="library-row-main">
                            <div className="library-row-title-line"><Link to={`/track/${t.id}`} className="row-title-link">{t.title}</Link><span className="chip chip-gray">{t.genre}</span></div>
                            <div className="library-row-meta">
                              <Link to={`/${t.artist.username}`} className="meta-link">{t.artist.displayName}</Link><span className="meta-dot">·</span><span>{formatDuration(t.duration)}</span><span className="meta-dot">·</span><span>{formatCount(t.plays)} plays</span><span className="meta-dot">·</span><span>{formatCount(t.likesCount)} likes</span>
                            </div>
                          </div>
                          <div className="library-row-actions">
                            <button type="button" className="icon-btn liked-heart" onClick={() => unlikeTrack(t)} disabled={busyId === t.id} aria-label={`Unlike ${t.title}`} title="Remove from liked songs"><Heart size={17} fill="currentColor" /></button>
                            <Link to={`/track/${t.id}`} className="icon-text-btn"><ExternalLink size={15} /><span>View</span></Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </>
          )}
        </main>

        <aside className="library-promo">
          <div className="library-promo-art">
            <CoverArt seed="new-project-promo" title="New project" color="#f12c18" rounded={16} />
            <span className="library-promo-badge"><Sparkles size={14} /> Studio</span>
          </div>
          <h3>Got an idea? Put it down before it slips away.</h3>
          <p>Start a blank project, program a beat, record a voice memo or drop in an audio file. You can shape it later.</p>
          <ul>
            <li><Layers size={15} /> Multitrack timeline</li>
            <li><Music2 size={15} /> Beat Maker instruments</li>
            <li><Headphones size={15} /> One-click publishing</li>
          </ul>
          <Link to="/studio" className="btn btn-dark side-cta"><Plus size={16} /> New project</Link>
          <Link to="/explore" className="library-promo-link">Need inspiration? Explore tracks <ArrowRight size={14} /></Link>
        </aside>
      </div>
    </div>
  );
}

function LibraryEmpty({ filter, icon: Icon, title, text, actionLabel, actionTo }) {
  return (
    <div className="library-empty">
      <div className="library-empty-art">
        <Icon size={30} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      <div className="library-empty-actions">
        {filter && <Link to="/library" className="btn btn-outline btn-sm">Clear search</Link>}
        <Link to={actionTo} className="btn btn-red btn-sm">{actionLabel} <ArrowRight size={15} /></Link>
      </div>
    </div>
  );
}
