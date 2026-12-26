import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Bell, Compass, Disc3, Drum, Flame, Headphones, Heart, Library, Mic2,
  Music2, Radio, Sparkles, UploadCloud, UserRound, Users,
} from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatCount } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

export default function ServicesPage() {
  usePageTitle('Services');
  const { user } = useAuth();
  const [meta, setMeta] = useState(null);
  useEffect(() => { api('/meta').then(setMeta).catch(() => {}); }, []);

  const services = [
    { to: '/studio', title: 'Studio', desc: 'A full multitrack music studio in your browser. Record, arrange, mix and publish.', icon: Headphones, tone: '#f12c18', bg: '#fff0ee', tag: 'Create' },
    { to: '/discover/hot-now', title: 'Hot Now', desc: 'The immersive feed of tracks climbing the charts right now.', icon: Flame, tone: '#f59e0b', bg: '#fff7e6', tag: meta ? `${formatCount(meta.stats.tracks)} tracks` : 'Discover' },
    { to: '/explore', title: 'Explore', desc: 'Search tracks, artists and genres — or browse by mood.', icon: Compass, tone: '#0ea5e9', bg: '#eef8ff', tag: 'Search' },
    { to: '/feed', title: 'Community Feed', desc: 'Posts, release announcements and conversations from creators.', icon: Radio, tone: '#8b5cf6', bg: '#f5f0ff', tag: 'Social' },
    { to: '/library', title: 'Library', desc: 'All your studio projects, published releases and liked songs.', icon: Library, tone: '#16a34a', bg: '#eefbf3', tag: 'Your music' },
    { to: '/notifications', title: 'Notifications', desc: 'Likes, comments, follows and new drops from artists you follow.', icon: Bell, tone: '#ec4899', bg: '#fff1f7', tag: 'Activity' },
    { to: user ? `/${user.username}` : '/login?next=/discover/hot-now', title: 'Artist Profile', desc: 'Your public home for tracks, bio, followers and stats.', icon: UserRound, tone: '#3b82f6', bg: '#eff6ff', tag: 'Profile' },
    { to: user ? `/${user.username}` : '/signup', title: 'Your Account', desc: 'Update your display name, photo, bio and avatar color.', icon: Users, tone: '#14b8a6', bg: '#effcf9', tag: 'Settings' },
  ];

  return (
    <div className="services-page page-bg">
      <div className="services-hero">
        <span className="kicker"><Sparkles size={14} /> BandCraft services</span>
        <h1>Everything you need to make, share and grow.</h1>
        <p>Every service below is part of this build and connected to the same account, library and audio backend.</p>
        <div className="services-stats">
          <div><strong>{formatCount(meta?.stats?.tracks || 0)}</strong><span>Tracks published</span></div>
          <div><strong>{formatCount(meta?.stats?.artists || 0)}</strong><span>Artists on board</span></div>
          <div><strong>{formatCount(meta?.stats?.plays || 0)}</strong><span>Total plays</span></div>
          <div><strong>{formatCount(meta?.stats?.likes || 0)}</strong><span>Likes given</span></div>
        </div>
      </div>

      <div className="services-grid">
        {services.map((s) => (
          <Link to={s.to} key={s.title} className="service-card card">
            <div className="service-card-top">
              <span className="service-icon" style={{ background: s.bg, color: s.tone }}><s.icon size={24} /></span>
              <span className="service-tag">{s.tag}</span>
            </div>
            <h3>{s.title}</h3>
            <p>{s.desc}</p>
            <span className="service-open">Open {s.title} <ArrowRight size={15} /></span>
          </Link>
        ))}
      </div>

      <div className="services-studio-tools">
        <div className="services-tools-head">
          <div>
            <span className="kicker">Inside Studio</span>
            <h2>Three ways to start a song.</h2>
          </div>
          <Link to="/studio" className="btn btn-red"><Headphones size={16} /> Open Studio</Link>
        </div>
        <div className="services-tool-grid">
          <div className="service-tool card">
            <div className="service-tool-art art-red"><Drum size={28} /><span className="st-bars">{Array.from({ length: 12 }, (_, i) => <i key={i} style={{ height: `${20 + ((i * 41) % 70)}%` }} />)}</span></div>
            <h3>Beat Maker</h3>
            <p>Program drums, bass, keys and synth patterns on a 16-step grid. Each pattern is rendered into real audio you can drag, trim and layer.</p>
            <Link to="/studio" className="text-link">Start with a beat <ArrowRight size={14} /></Link>
          </div>
          <div className="service-tool card">
            <div className="service-tool-art art-purple"><Mic2 size={28} /><span className="st-rings"><i /><i /><i /></span></div>
            <h3>Record & Import</h3>
            <p>Capture your microphone straight to a track at the playhead, or drop in WAV, MP3, M4A, OGG or WebM files you already have.</p>
            <Link to="/studio" className="text-link">Record a take <ArrowRight size={14} /></Link>
          </div>
          <div className="service-tool card">
            <div className="service-tool-art art-blue"><UploadCloud size={28} /><span className="st-disc"><Disc3 size={32} /></span></div>
            <h3>Mix & Publish</h3>
            <p>Balance levels with volume, mute and solo, then render the full stereo mix and release it to Hot Now in one step.</p>
            <Link to="/studio" className="text-link">Publish a track <ArrowRight size={14} /></Link>
          </div>
        </div>
      </div>
    </div>
  );
}
