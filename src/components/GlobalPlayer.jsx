import React from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, ListMusic } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext.jsx';
import CoverArt from './CoverArt.jsx';
import { formatDuration } from '../utils.js';

export default function GlobalPlayer() {
  const {
    current, isPlaying, currentTime, duration, volume, loadingTrack,
    toggle, next, prev, seekTo, setVolume, queue, index,
  } = usePlayer();
  if (!current) return null;
  const dur = Number.isFinite(duration) && duration > 0 ? duration : (current.duration || 0);
  const pct = dur > 0 ? Math.min(100, (currentTime / dur) * 100) : 0;
  return (
    <div className="global-player" role="region" aria-label="Now playing">
      <div className="gp-track">
        <Link to={`/track/${current.id}`} className="gp-cover" aria-label={`Open ${current.title}`}>
          <CoverArt seed={current.id} title={current.title} color={current.coverColor} rounded={10} showTitle={false} />
        </Link>
        <div className="gp-meta">
          <Link to={`/track/${current.id}`} className="gp-title">{current.title}</Link>
          <Link to={`/${current.artist?.username}`} className="gp-artist">{current.artist?.displayName || 'Unknown artist'}</Link>
        </div>
      </div>
      <div className="gp-center">
        <div className="gp-controls">
          <button type="button" className="gp-btn" onClick={prev} aria-label="Previous track"><SkipBack size={18} fill="currentColor" /></button>
          <button type="button" className="gp-play" onClick={toggle} aria-label={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />}
          </button>
          <button type="button" className="gp-btn" onClick={next} aria-label="Next track"><SkipForward size={18} fill="currentColor" /></button>
        </div>
        <div className="gp-progress">
          <span className="gp-time">{formatDuration(currentTime)}</span>
          <input
            type="range"
            className="range range-progress"
            min="0"
            max={Math.max(1, dur)}
            step="0.05"
            value={Math.min(dur || 1, currentTime)}
            onChange={(e) => seekTo(Number(e.target.value))}
            style={{ '--pct': `${pct}%` }}
            aria-label="Seek"
          />
          <span className="gp-time">{formatDuration(dur)}</span>
        </div>
      </div>
      <div className="gp-right">
        <span className="gp-queue" title={`Track ${index + 1} of ${queue.length}`}><ListMusic size={17} />{index + 1}/{queue.length}</span>
        <button type="button" className="gp-btn" onClick={() => setVolume(volume > 0 ? 0 : 0.8)} aria-label={volume > 0 ? 'Mute' : 'Unmute'}>
          {volume > 0 ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
        <input
          type="range"
          className="range range-volume"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ '--pct': `${Math.round(volume * 100)}%` }}
          aria-label="Volume"
        />
        {loadingTrack && <span className="gp-loading" aria-label="Loading audio" />}
      </div>
    </div>
  );
}
