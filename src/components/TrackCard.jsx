import React from 'react';
import { Link } from 'react-router-dom';
import { Heart, Play, Pause } from 'lucide-react';
import CoverArt from './CoverArt.jsx';
import { formatCount, formatDuration } from '../utils.js';
import { usePlayer } from '../context/PlayerContext.jsx';

export default function TrackCard({ track, list = null, showArtist = true, compact = false }) {
  const { current, isPlaying, playTrack } = usePlayer();
  const playingThis = current?.id === track.id && isPlaying;
  const onPlay = (e) => {
    e.preventDefault();
    e.stopPropagation();
    playTrack(track, list || [track], { toggle: true });
  };
  return (
    <article className={`track-card ${compact ? 'track-card-compact' : ''}`}>
      <div className="track-card-art">
        <Link to={`/track/${track.id}`} aria-label={`Open ${track.title}`}>
          <CoverArt seed={track.id} title={track.title} color={track.coverColor} rounded={14} />
        </Link>
        <button type="button" className={`track-card-play ${playingThis ? 'playing' : ''}`} onClick={onPlay} aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}>
          {playingThis ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>
        <span className="track-card-duration">{formatDuration(track.duration)}</span>
      </div>
      <div className="track-card-info">
        <Link to={`/track/${track.id}`} className="track-card-title">{track.title}</Link>
        {showArtist && <Link to={`/${track.artist.username}`} className="track-card-artist">{track.artist.displayName}</Link>}
        <div className="track-card-stats">
          <span><Play size={12} fill="currentColor" /> {formatCount(track.plays)}</span>
          <span><Heart size={12} /> {formatCount(track.likesCount)}</span>
          {track.genre && <span className="track-card-genre">{track.genre}</span>}
        </div>
      </div>
    </article>
  );
}
