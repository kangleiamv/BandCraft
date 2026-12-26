import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Clock, Disc3, Drum, FolderOpen, Headphones, Loader2, Mic2, Music2, Plus, Radio, Sparkles, UploadCloud,
} from 'lucide-react';
import Logo from '../components/Logo.jsx';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatCount, formatRelativeModified } from '../utils.js';

export default function StudioStart() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    api('/projects')
      .then((d) => { setProjects(d.projects || []); setError(''); })
      .catch((err) => setError(err.message || 'Could not load your projects.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { document.title = 'Studio — BandCraft'; }, []);

  const createProject = async (template) => {
    if (creating) return;
    setCreating(template);
    try {
      const isBeat = template === 'beat';
      const d = await api('/projects', {
        method: 'POST',
        body: {
          title: isBeat ? 'Beat starter' : 'Untitled project',
          data: { version: 1, bpm: isBeat ? 96 : 92, tracks: [], clips: [] },
        },
      });
      navigate(`/studio?project=${d.project.id}${isBeat ? '&beat=1' : ''}`);
    } catch (err) {
      toast(err.message || 'Could not create a project.', 'error');
      setCreating('');
    }
  };

  const totalPublished = projects.filter((p) => p.publishedTrack).length;

  return (
    <div className="studio-start">
      <header className="ss-header">
        <div className="ss-header-left">
          <Link to="/discover/hot-now" className="ss-logo" aria-label="BandCraft home"><Logo height={27} light /></Link>
          <span className="ss-divider" />
          <span className="ss-studio-tag"><Headphones size={14} /> Studio</span>
        </div>
        <div className="ss-header-right">
          <Link to="/library" className="ss-link"><FolderOpen size={15} /> Library</Link>
          <Link to="/discover/hot-now" className="ss-link">Hot Now</Link>
          {user && <Link to={`/${user.username}`} aria-label="Your profile"><Avatar user={user} size={32} /></Link>}
        </div>
      </header>

      <main className="ss-main">
        <div className="ss-glow ss-glow-a" aria-hidden="true" />
        <div className="ss-glow ss-glow-b" aria-hidden="true" />
        <div className="ss-hero">
          <span className="ss-eyebrow"><span className="pulse-dot" /> BandCraft Studio</span>
          <h1>Start something <span className="grad-text">worth hearing.</span></h1>
          <p>Open a blank timeline or let the Beat Maker lay down the first groove. Everything you make autosaves to your library.</p>
        </div>

        <div className="ss-templates">
          <button
            type="button"
            className="ss-template card-blank"
            onClick={() => createProject('blank')}
            disabled={Boolean(creating)}
            aria-label="Create a blank project"
          >
            <div className="ss-template-art blank-art">
              <div className="ss-blank-lanes" aria-hidden="true">
                <div><span style={{ left: '4%', width: '46%', '--c': '#f12c18' }}><i /></span></div>
                <div><span style={{ left: '30%', width: '54%', '--c': '#8b5cf6' }}><i /></span></div>
                <div><span style={{ left: '12%', width: '38%', '--c': '#0ea5e9' }}><i /></span></div>
              </div>
              <span className="ss-template-play">{creating === 'blank' ? <Loader2 size={22} className="spin" /> : <Plus size={24} />}</span>
            </div>
            <div className="ss-template-body">
              <span className="ss-template-kicker">Blank project</span>
              <h3>Start with an empty timeline</h3>
              <p>Record with your mic, import audio files or add tracks and build your song from scratch.</p>
              <span className="ss-template-cta">Create blank project <ArrowRight size={16} /></span>
            </div>
          </button>

          <button
            type="button"
            className="ss-template card-beat"
            onClick={() => createProject('beat')}
            disabled={Boolean(creating)}
            aria-label="Start with Beat Maker"
          >
            <div className="ss-template-art beat-art">
              <div className="ss-beat-steps" aria-hidden="true">
                {Array.from({ length: 24 }, (_, i) => (
                  <span key={i} className={[0, 3, 6, 9, 12, 15, 17, 20].includes(i) ? 'on' : ''} style={{ '--c': ['#ff7a1a', '#f472b6', '#a855f7', '#22d3ee'][i % 4] }} />
                ))}
              </div>
              <span className="ss-template-play">{creating === 'beat' ? <Loader2 size={22} className="spin" /> : <Drum size={23} />}</span>
              <span className="ss-beat-tag"><Sparkles size={13} /> Opens Beat Maker</span>
            </div>
            <div className="ss-template-body">
              <span className="ss-template-kicker">Beat starter</span>
              <h3>Program a groove first</h3>
              <p>Choose a kit, tap out drums, bass, keys and synths on the step grid. It renders to real audio in your project.</p>
              <span className="ss-template-cta">Start with Beat Maker <ArrowRight size={16} /></span>
            </div>
          </button>
        </div>

        <div className="ss-feature-strip">
          <div><span style={{ background: '#fff0ee', color: '#f12c18' }}><Mic2 size={17} /></span><div><strong>Record & import</strong><small>Mic takes and audio files on any track</small></div></div>
          <div><span style={{ background: '#f5f0ff', color: '#8b5cf6' }}><Drum size={17} /></span><div><strong>Beat Maker</strong><small>Drums, bass, keys and plucks rendered offline</small></div></div>
          <div><span style={{ background: '#eef8ff', color: '#0ea5e9' }}><UploadCloud size={17} /></span><div><strong>Mix & publish</strong><small>Export WAV or release to Hot Now in one click</small></div></div>
        </div>

        <section className="ss-recent">
          <div className="ss-recent-head">
            <div>
              <h2><FolderOpen size={19} /> Recent projects</h2>
              <p>{projects.length > 0 ? `${projects.length} project${projects.length === 1 ? '' : 's'} in your library${totalPublished ? ` · ${totalPublished} published` : ''}` : 'Your projects will show up here as soon as you start one.'}</p>
            </div>
            <Link to="/library" className="ss-view-all">Open Library <ArrowRight size={15} /></Link>
          </div>

          {loading ? (
            <div className="ss-recent-state"><Loader2 size={22} className="spin" /> Loading your projects…</div>
          ) : error ? (
            <div className="ss-recent-state error"><span>{error}</span><button type="button" className="btn btn-outline-dark btn-sm" onClick={load}>Try again</button></div>
          ) : projects.length === 0 ? (
            <div className="ss-recent-empty">
              <div className="ss-recent-empty-art"><Music2 size={26} /></div>
              <div>
                <strong>Nothing here yet</strong>
                <p>Pick one of the two starts above — your new project saves itself automatically.</p>
              </div>
            </div>
          ) : (
            <div className="ss-project-grid">
              {projects.slice(0, 6).map((p) => (
                <Link to={`/studio?project=${p.id}`} className="ss-project" key={p.id}>
                  <div className="ss-project-art">
                    <CoverArt seed={p.id} title={p.title} rounded={14} />
                    <span className="ss-project-open"><Headphones size={18} /></span>
                    {p.publishedTrack && <span className="ss-project-live"><Radio size={12} /> Live</span>}
                  </div>
                  <div className="ss-project-meta">
                    <strong>{p.title}</strong>
                    <span><Clock size={12} /> {formatRelativeModified(p.updatedAt)}</span>
                    {p.publishedTrack && <span className="ss-project-stats"><Disc3 size={12} /> {formatCount(p.publishedTrack.plays)} plays · {formatCount(p.publishedTrack.likesCount)} likes</span>}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="ss-foot">
        <Link to="/discover/hot-now"><ArrowLeft size={14} /> Back to BandCraft</Link>
        <span>Autosave is always on in Studio.</span>
      </footer>
    </div>
  );
}
