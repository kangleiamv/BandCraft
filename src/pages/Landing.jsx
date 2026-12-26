import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  ArrowRight, AudioLines, Check, Disc3, Drum, Globe2, Headphones, Heart, Mic2,
  Music2, Play, Radio, Share2, Sparkles, Users, Waves, Zap,
} from 'lucide-react';
import Logo from '../components/Logo.jsx';
import CoverArt from '../components/CoverArt.jsx';
import TrackCard from '../components/TrackCard.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api.js';
import { formatCount } from '../utils.js';

const FEATURES = [
  { icon: Mic2, title: 'Record anything', tone: '#f12c18', text: 'Capture vocals, guitar or a quick idea with your mic or import existing audio files straight into the timeline.' },
  { icon: Drum, title: 'Beat Maker built in', tone: '#f59e0b', text: 'Program drums, bass, keys and synth lines on a 16-step grid. Every pattern renders to real audio you can edit.' },
  { icon: AudioLines, title: 'A real multitrack studio', tone: '#0ea5e9', text: 'Drag clips across tracks, trim, split, mute, solo and mix with per-track gain — then export the full mix.' },
  { icon: Globe2, title: 'Publish in one click', tone: '#22c55e', text: 'Render your song and release it to the Hot Now feed, your profile and your followers instantly.' },
  { icon: Disc3, title: 'Remix culture', tone: '#8b5cf6', text: 'Fork any track with an open studio project into your own workspace and make it yours.' },
  { icon: Users, title: 'A community that listens', tone: '#ec4899', text: 'Follow creators, like tracks, join the conversation in comments and post updates to the community feed.' },
];

const STEPS = [
  { n: '01', title: 'Capture the idea', text: 'Open Studio, pick a tempo and start. Record with your mic, import audio or program a beat from scratch.' },
  { n: '02', title: 'Shape the record', text: 'Arrange clips on the timeline, balance the mix with mute, solo and volume controls, then hit preview.' },
  { n: '03', title: 'Release it to the world', text: 'Publish your mix with artwork and tags. It lands in Hot Now, the community feed and on your artist profile.' },
];

export default function Landing() {
  const { user, loading } = useAuth();
  const [meta, setMeta] = useState(null);
  useEffect(() => {
    api('/meta').then(setMeta).catch(() => {});
  }, []);
  if (!loading && user) return <Navigate to="/discover/hot-now" replace />;

  const stats = meta?.stats;
  const hasTracks = (stats?.tracks || 0) > 0;
  const topTracks = meta?.topTracks || [];

  return (
    <div className="landing">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <Link to="/" aria-label="BandCraft home"><Logo height={30} light /></Link>
          <nav className="landing-links" aria-label="Landing navigation">
            <a href="#studio">Studio</a>
            <a href="#features">Features</a>
            <a href="#community">Community</a>
          </nav>
          <div className="landing-actions">
            {user ? (
              <Link to="/discover/hot-now" className="btn btn-white">Open BandCraft</Link>
            ) : (
              <>
                <Link to="/login" className="landing-login">Log in</Link>
                <Link to="/signup" className="btn btn-red">Sign up free</Link>
              </>
            )}
          </div>
        </div>
      </header>

      <section className="hero" id="studio">
        <div className="hero-glow hero-glow-a" />
        <div className="hero-glow hero-glow-b" />
        <div className="hero-grid" aria-hidden="true" />
        <div className="landing-container hero-inner">
          <div className="hero-copy">
            <span className="hero-eyebrow"><span className="pulse-dot" /> The browser studio for what's next</span>
            <h1>Make music <span className="grad-text">anywhere.</span><br />Share it with everyone.</h1>
            <p className="hero-sub">
              Record, arrange, mix and release original tracks right from your browser.
              BandCraft gives you a full multitrack studio, a real community and a backend that saves every idea.
            </p>
            <div className="hero-ctas">
              <Link to={user ? '/studio' : '/signup'} className="btn btn-red btn-lg"><Sparkles size={18} /> Start creating free</Link>
              <Link to="/discover/hot-now" className="btn btn-ghost btn-lg"><Play size={17} fill="currentColor" /> Explore Hot Now</Link>
            </div>
            <div className="hero-proof">
              {hasTracks ? (
                <>
                  <span><strong>{formatCount(stats?.artists || 0)}</strong> creators</span>
                  <span><strong>{formatCount(stats?.tracks || 0)}</strong> tracks published</span>
                  <span><strong>{formatCount(stats?.plays || 0)}</strong> plays</span>
                </>
              ) : (
                <>
                  <span><Check size={14} /> Real audio engine</span>
                  <span><Check size={14} /> Built-in instruments</span>
                  <span><Check size={14} /> Your own backend</span>
                </>
              )}
            </div>
          </div>

          <div className="hero-visual" aria-label="BandCraft Studio preview">
            <div className="hero-visual-bg" />
            <div className="hero-window">
              <div className="hw-top">
                <div className="hw-dots"><i /><i /><i /></div>
                <span className="hw-name">MIDNIGHT DRIVE <em>· 96 BPM</em></span>
                <div className="hw-actions"><span className="hw-save">Saved</span><span className="hw-publish">Publish</span></div>
              </div>
              <div className="hw-transport">
                <span className="hw-time">00:24.6</span>
                <div className="hw-play"><Play size={14} fill="currentColor" /></div>
                <div className="hw-meter">{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ height: `${25 + ((i * 37) % 70)}%` }} />)}</div>
                <span className="hw-time dim">01:48.0</span>
              </div>
              <div className="hw-body">
                <div className="hw-tracks">
                  {[
                    { name: 'Drums', color: '#ff7a1a', icon: Drum },
                    { name: 'Bass', color: '#8b5cf6', icon: Waves },
                    { name: 'Keys', color: '#0ea5e9', icon: Music2 },
                    { name: 'Vocals', color: '#22c55e', icon: Mic2 },
                  ].map((t) => (
                    <div className="hw-track-label" key={t.name}>
                      <span className="hw-track-dot" style={{ background: t.color }}><t.icon size={12} /></span>
                      <span>{t.name}</span>
                      <div className="hw-track-btns"><i>M</i><i>S</i></div>
                    </div>
                  ))}
                </div>
                <div className="hw-lanes">
                  <div className="hw-ruler">{['1', '2', '3', '4', '5', '6', '7', '8'].map((b) => <span key={b}>{b}</span>)}</div>
                  <div className="hw-playhead" />
                  <div className="hw-lane">
                    <div className="hw-clip" style={{ left: '2%', width: '31%', '--c': '#ff7a1a' }}><span>Boom Bap 96</span><ClipWave seed="hw1" /></div>
                    <div className="hw-clip" style={{ left: '34%', width: '21%', '--c': '#ff7a1a' }}><span>Boom Bap 96</span><ClipWave seed="hw2" /></div>
                    <div className="hw-clip" style={{ left: '57%', width: '31%', '--c': '#ff7a1a' }}><span>Boom Bap 96</span><ClipWave seed="hw3" /></div>
                  </div>
                  <div className="hw-lane">
                    <div className="hw-clip" style={{ left: '2%', width: '40%', '--c': '#8b5cf6' }}><span>Sub Bass — Cmin</span><ClipWave seed="hw4" /></div>
                    <div className="hw-clip" style={{ left: '44%', width: '44%', '--c': '#8b5cf6' }}><span>Sub Bass — Cmin</span><ClipWave seed="hw5" /></div>
                  </div>
                  <div className="hw-lane">
                    <div className="hw-clip" style={{ left: '13%', width: '30%', '--c': '#0ea5e9' }}><span>Warm Keys</span><ClipWave seed="hw6" /></div>
                    <div className="hw-clip" style={{ left: '46%', width: '42%', '--c': '#0ea5e9' }}><span>Warm Keys</span><ClipWave seed="hw7" /></div>
                  </div>
                  <div className="hw-lane">
                    <div className="hw-clip hw-vocal" style={{ left: '15%', width: '38%', '--c': '#22c55e' }}><span>Lead vocal</span><ClipWave seed="hw8" /></div>
                    <div className="hw-clip hw-vocal" style={{ left: '58%', width: '29%', '--c': '#22c55e' }}><span>Hook</span><ClipWave seed="hw9" /></div>
                  </div>
                </div>
              </div>
              <div className="hw-bottom">
                <span><Sparkles size={13} /> Sounds</span>
                <span><Mic2 size={13} /> Record</span>
                <span><AudioLines size={13} /> Arrangement</span>
              </div>
            </div>
            <div className="hero-float hero-float-a">
              <div className="hf-icon"><Drum size={17} /></div>
              <div><strong>Beat Maker</strong><small>16-step patterns → audio</small></div>
            </div>
            <div className="hero-float hero-float-b">
              <div className="hf-avatar-stack"><i /><i /><i /></div>
              <div><strong>Published to Hot Now</strong><small>Your track, live in seconds</small></div>
            </div>
          </div>
        </div>
      </section>

      <section className="landing-section landing-features" id="features">
        <div className="landing-container">
          <div className="section-head">
            <span className="kicker">Everything you need</span>
            <h2>One studio. Every part of the song.</h2>
            <p>No plugins to install, no lite versions, no mock buttons. Each tool below is wired to real audio and saved in your library.</p>
          </div>
          <div className="feature-grid">
            {FEATURES.map((f) => (
              <div className="feature-card" key={f.title}>
                <span className="feature-icon" style={{ background: `${f.tone}16`, color: f.tone }}><f.icon size={22} /></span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="landing-section landing-steps">
        <div className="landing-container">
          <div className="steps-layout">
            <div className="steps-copy">
              <span className="kicker">From first take to first listen</span>
              <h2>Three moves from idea to release.</h2>
              <p>The workflow mirrors a real studio, just faster. Everything is stored in your private library until you decide to publish.</p>
              <Link to="/signup" className="btn btn-dark">Open your studio <ArrowRight size={16} /></Link>
            </div>
            <div className="steps-list">
              {STEPS.map((s) => (
                <div className="step-item" key={s.n}>
                  <span className="step-num">{s.n}</span>
                  <div><h3>{s.title}</h3><p>{s.text}</p></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="landing-section landing-community" id="community">
        <div className="landing-container">
          {hasTracks ? (
            <>
              <div className="section-head row">
                <div>
                  <span className="kicker">Live on BandCraft</span>
                  <h2>Hear what creators are dropping.</h2>
                </div>
                <Link to="/discover/hot-now" className="btn btn-outline">Open Hot Now <ArrowRight size={16} /></Link>
              </div>
              <div className="landing-tracks">
                {topTracks.map((t) => <TrackCard key={t.id} track={t} list={topTracks} />)}
              </div>
            </>
          ) : (
            <div className="community-empty">
              <div className="ce-art">
                <CoverArt seed="first-track" title="Your first track" color="#f12c18" rounded={22} />
                <span className="ce-badge"><Sparkles size={15} /> The first release is yours</span>
              </div>
              <div className="ce-copy">
                <span className="kicker">Fresh platform, real music</span>
                <h2>Every song here was made by a real creator. Be the first to press publish.</h2>
                <p>BandCraft is a brand-new, independent music platform with its own database, accounts and audio pipeline. Nothing on the feed is filler — what you publish is what people hear.</p>
                <div className="ce-actions">
                  <Link to="/signup" className="btn btn-red btn-lg"><Mic2 size={18} /> Create your account</Link>
                  <Link to="/feed" className="btn btn-outline btn-lg"><Radio size={17} /> See the community</Link>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="landing-cta">
        <div className="landing-container">
          <div className="cta-panel">
            <div className="cta-glow" />
            <div className="cta-copy">
              <h2>Your next track starts right here.</h2>
              <p>Free to join. Real studio tools, real audio, real people listening.</p>
              <div className="hero-ctas">
                <Link to={user ? '/studio' : '/signup'} className="btn btn-white btn-lg"><Zap size={18} /> Start creating free</Link>
                <Link to="/explore" className="btn btn-ghost btn-lg"><Headphones size={17} /> Explore tracks</Link>
              </div>
            </div>
            <div className="cta-bars" aria-hidden="true">
              {Array.from({ length: 42 }, (_, i) => <i key={i} style={{ height: `${16 + ((i * 29) % 76)}%` }} />)}
            </div>
          </div>
        </div>
      </section>

      <footer className="landing-footer">
        <div className="landing-container footer-inner">
          <div className="footer-brand">
            <Logo height={26} light />
            <p>Make music anywhere. Share it with everyone.</p>
          </div>
          <div className="footer-cols">
            <div><h4>Create</h4><Link to="/studio">Studio</Link><Link to="/library">Library</Link><Link to="/services">Services</Link></div>
            <div><h4>Discover</h4><Link to="/discover/hot-now">Hot Now</Link><Link to="/feed">Community feed</Link><Link to="/explore">Explore</Link></div>
            <div><h4>Account</h4><Link to="/login">Log in</Link><Link to="/signup">Sign up</Link><Link to="/signup">Creator profile</Link></div>
          </div>
        </div>
        <div className="landing-container footer-bottom">
          <span>© {new Date().getFullYear()} BandCraft — independent full-stack project with its own backend.</span>
          <span className="footer-badges"><span><Heart size={12} /> Built for creators</span><span><Share2 size={12} /> Share everywhere</span></span>
        </div>
      </footer>
    </div>
  );
}

function ClipWave({ seed }) {
  const bars = Array.from({ length: 22 }, (_, i) => 18 + ((i * 47 + seed.length * 13 + i * i * 7) % 70));
  return (
    <div className="hw-wave">{bars.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div>
  );
}
