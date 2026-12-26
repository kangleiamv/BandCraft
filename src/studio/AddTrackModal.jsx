import React from 'react';
import {
  AudioLines, Drum, KeyboardMusic, Mic2, Plus, UploadCloud,
} from 'lucide-react';
import Modal from '../components/Modal.jsx';
import { allInstruments } from './instrumentsCatalog.js';
import { MAX_TRACKS } from './model.js';

/**
 * BandCraft Studio — "Add a track" chooser.
 *
 * Opens from every Add Track control (toolbar Track button, timeline + Track
 * corner button and the Add track row). Instead of dropping a blank lane
 * straight onto the timeline it offers the real starting points: record a
 * take, import audio, add a Virtual Instruments track, program a Beat Maker
 * groove, or add an empty audio track.
 */
const OPTIONS = [
  {
    id: 'record',
    title: 'Record a take',
    desc: 'Capture audio with your device microphone',
    icon: Mic2,
    tone: 'red',
  },
  {
    id: 'import',
    title: 'Import audio',
    desc: 'Add WAV, MP3, M4A, OGG or WebM files',
    icon: UploadCloud,
    tone: 'blue',
  },
  {
    id: 'instruments',
    title: 'Virtual Instruments',
    desc: 'Drums, keys, synths, guitars, strings & more',
    icon: KeyboardMusic,
    tone: 'violet',
    badge: null,
    feature: true,
    needsNewTrack: true,
  },
  {
    id: 'beat',
    title: 'Beat Maker',
    desc: 'Program drums, bass & keys on a step grid',
    icon: Drum,
    tone: 'amber',
  },
  {
    id: 'empty',
    title: 'Empty audio track',
    desc: 'Start with a blank lane and add audio later',
    icon: AudioLines,
    tone: 'slate',
    needsNewTrack: true,
  },
];

export const ADD_TRACK_MAX = MAX_TRACKS;

export default function AddTrackModal({
  open, onClose, onPick, trackCount = 0, maxTracks = ADD_TRACK_MAX, importing = false,
}) {
  const atLimit = trackCount >= maxTracks;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a track"
      subtitle="What do you want to add to your song?"
      size="md"
      className="at-modal"
    >
      <div className="at-grid" role="group" aria-label="Track options">
        {OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const disabled = Boolean(opt.needsNewTrack && atLimit);
          const desc = disabled
            ? `Track limit reached (${maxTracks} tracks)`
            : opt.id === 'import' && importing
              ? 'An import is already underway…'
              : opt.desc;
          const badge = opt.id === 'instruments' ? String(allInstruments().length) : opt.badge;
          return (
            <button
              key={opt.id}
              type="button"
              className={`at-opt at-${opt.tone} ${opt.feature ? 'is-feature' : ''}`}
              data-add={opt.id}
              onClick={() => onPick?.(opt.id)}
              disabled={disabled}
              title={disabled ? `Track limit reached (${maxTracks} tracks)` : opt.title}
            >
              <span className="at-opt-icon" aria-hidden="true"><Icon size={19} /></span>
              <span className="at-opt-text">
                <span className="at-opt-title">
                  <strong>{opt.title}</strong>
                  {badge && <em>{badge}</em>}
                </span>
                <small>{desc}</small>
              </span>
              <span className="at-opt-go" aria-hidden="true"><Plus size={15} /></span>
            </button>
          );
        })}
      </div>
      <p className="at-foot">
        <strong>{trackCount}</strong> of {maxTracks} tracks used · you can also drag &amp; drop audio files straight onto the timeline.
      </p>
    </Modal>
  );
}
