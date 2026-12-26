import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useToast } from './ToastContext.jsx';
import { useAuth } from './AuthContext.jsx';

const PlayerContext = createContext(null);

const readVolume = () => {
  try {
    const v = parseFloat(localStorage.getItem('bl_volume'));
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.8;
  } catch { return 0.8; }
};

export function PlayerProvider({ children }) {
  const { toast } = useToast();
  const { user, preferences, updatePreferences } = useAuth();
  const [queue, setQueue] = useState([]);
  const [index, setIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(readVolume);
  const [loadingTrack, setLoadingTrack] = useState(false);

  const audioRef = useRef(null);
  const queueRef = useRef(queue);
  const indexRef = useRef(index);
  const volumeRef = useRef(volume);
  const durationRef = useRef(duration);
  const countedRef = useRef(new Set());
  const currentIdRef = useRef(null);
  const volumePrefSynced = useRef(false);
  const volumeSaveTimer = useRef(null);

  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { indexRef.current = index; }, [index]);
  useEffect(() => { durationRef.current = duration; }, [duration]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);

  // Adopt the account's SQLite-backed volume once per sign-in.
  useEffect(() => {
    if (!user) { volumePrefSynced.current = false; return; }
    if (!preferences || volumePrefSynced.current) return;
    volumePrefSynced.current = true;
    const vol = Math.max(0, Math.min(1, Number(preferences.volume)));
    if (!Number.isFinite(vol)) return;
    setVolumeState(vol);
    volumeRef.current = vol;
    if (audioRef.current) audioRef.current.volume = vol;
    try { localStorage.setItem('bl_volume', String(vol)); } catch { /* noop */ }
  }, [user, preferences]);

  useEffect(() => () => { if (volumeSaveTimer.current) clearTimeout(volumeSaveTimer.current); }, []);

  const current = index >= 0 && index < queue.length ? queue[index] : null;
  const currentId = current?.id || null;
  useEffect(() => { currentIdRef.current = currentId; }, [currentId]);

  const startTrack = useCallback((track, autoplay = true) => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    const needsLoad = audio.dataset.trackId !== track.id || audio.dataset.src !== track.audioUrl;
    if (needsLoad) {
      audio.dataset.trackId = track.id;
      audio.dataset.src = track.audioUrl;
      audio.src = track.audioUrl;
      audio.load();
      setCurrentTime(0);
      setDuration(Number(track.duration) || 0);
      setLoadingTrack(true);
    }
    audio.volume = volumeRef.current;
    if (autoplay) {
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          setIsPlaying(false);
          setLoadingTrack(false);
        });
      }
    }
    if (!countedRef.current.has(track.id)) {
      countedRef.current.add(track.id);
      api(`/tracks/${track.id}/play`, { method: 'POST' }).then(({ plays }) => {
        setQueue((q) => q.map((t) => (t.id === track.id ? { ...t, plays: typeof plays === 'number' ? plays : (t.plays || 0) + 1 } : t)));
      }).catch(() => {});
    }
  }, []);

  // Create the single shared audio element and wire its events.
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = volumeRef.current;
    audioRef.current = audio;

    const onPlay = () => { setIsPlaying(true); setLoadingTrack(false); };
    const onPause = () => setIsPlaying(false);
    const onTime = () => setCurrentTime(audio.currentTime || 0);
    const onMeta = () => {
      setLoadingTrack(false);
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
    };
    const onEnded = () => {
      const q = queueRef.current;
      const nextIndex = indexRef.current + 1;
      if (nextIndex < q.length) {
        indexRef.current = nextIndex;
        setIndex(nextIndex);
        startTrack(q[nextIndex], true);
      } else {
        setIsPlaying(false);
        setCurrentTime(durationRef.current || audio.duration || 0);
      }
    };
    const onError = () => {
      setIsPlaying(false);
      setLoadingTrack(false);
      if (audio.dataset.trackId) toast('This audio could not be played.', 'error');
    };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('playing', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onMeta);
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    return () => {
      audio.pause();
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('playing', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onMeta);
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audioRef.current = null;
    };
  }, [startTrack, toast]);

  const playTrack = useCallback((track, list = null, opts = {}) => {
    if (!track) return;
    const audio = audioRef.current;
    const existingIndex = indexRef.current;
    const existing = queueRef.current[existingIndex];
    if (existing && existing.id === track.id) {
      // Same track: act as a play/pause toggle unless explicitly asked to restart.
      if (opts.restart && audio) {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } else if (audio) {
        if (audio.paused) audio.play().catch(() => {});
        else if (opts.toggle !== false) audio.pause();
      }
      return;
    }
    let nextQueue;
    if (Array.isArray(list) && list.length > 0) {
      nextQueue = list.some((t) => t.id === track.id) ? list : [track, ...list];
    } else if (queueRef.current.some((t) => t.id === track.id)) {
      nextQueue = queueRef.current;
    } else {
      nextQueue = [track];
    }
    const nextIndex = nextQueue.findIndex((t) => t.id === track.id);
    queueRef.current = nextQueue;
    indexRef.current = nextIndex;
    setQueue(nextQueue);
    setIndex(nextIndex);
    startTrack(nextQueue[nextIndex], true);
  }, [startTrack]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!currentIdRef.current) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }, []);

  const seekTo = useCallback((time) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current || 0;
    const t = Math.max(0, Math.min(max || 0, Number(time) || 0));
    try { audio.currentTime = t; } catch {}
    setCurrentTime(t);
  }, []);

  const goTo = useCallback((nextIndex, autoplay = true) => {
    const q = queueRef.current;
    if (!q.length) return;
    const ni = ((nextIndex % q.length) + q.length) % q.length;
    indexRef.current = ni;
    setIndex(ni);
    startTrack(q[ni], autoplay);
  }, [startTrack]);

  const next = useCallback(() => { goTo(indexRef.current + 1, true); }, [goTo]);
  const prev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) { seekTo(0); return; }
    goTo(indexRef.current - 1, true);
  }, [goTo, seekTo]);

  const setVolume = useCallback((v) => {
    const vol = Math.max(0, Math.min(1, Number(v) || 0));
    setVolumeState(vol);
    volumeRef.current = vol;
    if (audioRef.current) audioRef.current.volume = vol;
    try { localStorage.setItem('bl_volume', String(vol)); } catch {}
    if (user) {
      if (volumeSaveTimer.current) clearTimeout(volumeSaveTimer.current);
      volumeSaveTimer.current = setTimeout(() => {
        volumeSaveTimer.current = null;
        updatePreferences({ volume: vol });
      }, 250);
    }
  }, [user, updatePreferences]);

  const updateTrack = useCallback((trackId, patch) => {
    setQueue((q) => q.map((t) => (t.id === trackId ? { ...t, ...patch } : t)));
  }, []);

  const value = useMemo(() => ({
    queue, index, current, isPlaying, currentTime, duration, volume, loadingTrack,
    playTrack, toggle, next, prev, seekTo, setVolume, updateTrack,
  }), [queue, index, current, isPlaying, currentTime, duration, volume, loadingTrack, playTrack, toggle, next, prev, seekTo, setVolume, updateTrack]);

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}
