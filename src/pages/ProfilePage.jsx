import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  CalendarDays, Camera, Check, Copy, Edit3, ExternalLink, Heart, Headphones, Loader2,
  MapPin, Mic2, Music2, Play, Plus, Share2, Sparkles, Trash2, UserCheck, UserPlus, Users, X,
} from 'lucide-react';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import TrackCard from '../components/TrackCard.jsx';
import Modal from '../components/Modal.jsx';
import { api, uploadAvatar } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { copyToClipboard, formatCount, formatDate } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const AVATAR_COLORS = ['#f12c18', '#ff7a1a', '#f5b41a', '#22c55e', '#14b8a6', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#f43f5e'];

export default function ProfilePage() {
  const { username } = useParams();
  const { user, setUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [profile, setProfile] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState('');
  const [followBusy, setFollowBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  usePageTitle(notFound ? 'Profile not found' : profile ? `${profile.displayName} (@${profile.username})` : `@${username}`);
  const openedFromState = useRef(false);

  const load = useCallback(async () => {
    setLoading(true); setNotFound(false); setError('');
    try {
      const d = await api(`/users/${encodeURIComponent(username)}`);
      setProfile(d.user); setTracks(d.tracks || []);
    } catch (err) {
      if (err.status === 404) { setNotFound(true); setProfile(null); }
      else setError(err.message || 'Could not load this profile.');
    } finally { setLoading(false); }
  }, [username]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (location.state?.editProfile && user && user.username.toLowerCase() === String(username).toLowerCase() && !openedFromState.current) {
      openedFromState.current = true;
      setEditOpen(true);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location, user, username, navigate]);

  const isSelf = Boolean(user && profile && user.id === profile.id);

  const toggleFollow = async () => {
    if (!user) { navigate(`/login?next=${encodeURIComponent(location.pathname)}`); return; }
    if (!profile || followBusy) return;
    setFollowBusy(true);
    try {
      const d = await api(`/users/${profile.username}/follow`, { method: profile.isFollowing ? 'DELETE' : 'POST' });
      setProfile((p) => ({ ...p, isFollowing: d.isFollowing, followersCount: d.followersCount }));
      if (d.isFollowing) window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
    } catch (err) { toast(err.message, 'error'); }
    finally { setFollowBusy(false); }
  };

  const shareProfile = async () => {
    const ok = await copyToClipboard(`${window.location.origin}/${profile.username}`);
    toast(ok ? 'Profile link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error');
  };

  if (loading) {
    return <div className="profile-page page-bg"><div className="profile-loading"><Loader2 size={26} className="spin" /><span>Loading profile…</span></div></div>;
  }
  if (notFound) {
    return (
      <div className="profile-page page-bg">
        <div className="profile-missing card">
          <div className="profile-missing-art"><Music2 size={30} /></div>
          <h1>@{username} isn't on BandCraft</h1>
          <p>This profile doesn't exist yet — or the username was changed. The name might be free if you want to claim it.</p>
          <div className="profile-missing-actions">
            <Link to="/explore" className="btn btn-dark"><Users size={16} /> Explore artists</Link>
            <Link to="/signup" className="btn btn-red"><Sparkles size={16} /> Create an account</Link>
          </div>
        </div>
      </div>
    );
  }
  if (error || !profile) {
    return (
      <div className="profile-page page-bg">
        <div className="profile-missing card">
          <div className="profile-missing-art"><X size={28} /></div>
          <h1>We couldn't load this profile</h1>
          <p>{error}</p>
          <button type="button" className="btn btn-dark" onClick={load}>Try again</button>
        </div>
      </div>
    );
  }

  const coverPal = profile.avatarColor || '#3b82f6';

  return (
    <div className="profile-page page-bg">
      <div className="profile-cover" style={{ '--pc': coverPal }}>
        <div className="profile-cover-mesh" aria-hidden="true">
          <span className="pc-blob b1" /><span className="pc-blob b2" /><span className="pc-grid" />
          <div className="pc-wave">{Array.from({ length: 64 }, (_, i) => <i key={i} style={{ height: `${10 + ((i * 37 + 13) % 76)}%` }} />)}</div>
        </div>
      </div>

      <div className="profile-wrap">
        <div className="profile-head card">
          <div className="profile-avatar-wrap">
            <Avatar user={profile} size={116} className="profile-avatar" />
            {isSelf && <button type="button" className="profile-avatar-edit" onClick={() => setEditOpen(true)} aria-label="Edit profile photo"><Camera size={16} /></button>}
          </div>
          <div className="profile-head-main">
            <div className="profile-title-row">
              <div>
                <h1>{profile.displayName}</h1>
                <div className="profile-handle-line">
                  <span>@{profile.username}</span>
                  {profile.location && <><span className="dot">·</span><span><MapPin size={13} /> {profile.location}</span></>}
                </div>
              </div>
              <div className="profile-actions">
                {isSelf ? (
                  <>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditOpen(true)}><Edit3 size={15} /> Edit profile</button>
                    <Link to="/studio" className="btn btn-red btn-sm"><Plus size={16} /> New project</Link>
                  </>
                ) : (
                  <button type="button" className={`btn btn-sm ${profile.isFollowing ? 'btn-outline' : 'btn-red'}`} onClick={toggleFollow} disabled={followBusy}>
                    {followBusy ? <Loader2 size={15} className="spin" /> : profile.isFollowing ? <UserCheck size={16} /> : <UserPlus size={16} />}
                    {profile.isFollowing ? 'Following' : 'Follow'}
                  </button>
                )}
                <button type="button" className="icon-btn bordered" onClick={shareProfile} aria-label="Copy profile link" title="Copy profile link"><Share2 size={17} /></button>
              </div>
            </div>
            {profile.bio ? <p className="profile-bio">{profile.bio}</p> : <p className="profile-bio muted">{isSelf ? 'Add a short bio so listeners know who you are.' : 'This artist hasn’t written a bio yet.'}</p>}
            <div className="profile-stats">
              <div><strong>{profile.tracksCount}</strong><span>Tracks</span></div>
              <div><strong>{formatCount(profile.followersCount)}</strong><span>Followers</span></div>
              <div><strong>{formatCount(profile.followingCount)}</strong><span>Following</span></div>
              <div><strong>{formatCount(profile.playsTotal)}</strong><span>Plays</span></div>
              <div><strong>{formatCount(profile.likesTotal)}</strong><span>Likes</span></div>
            </div>
          </div>
        </div>

        <div className="profile-body">
          <main className="profile-main">
            <div className="profile-section-head">
              <div><h2>Tracks <span>{tracks.length}</span></h2><p>{isSelf ? 'Everything you have published.' : `Original music published by ${profile.displayName}.`}</p></div>
              {isSelf && tracks.length > 0 && <Link to="/studio" className="text-link"><Plus size={15} /> Release something new</Link>}
            </div>
            {tracks.length === 0 ? (
              <div className="profile-empty card">
                <div className="profile-empty-art"><Headphones size={28} /></div>
                <h3>{isSelf ? 'Your artist page is ready for its first release' : `${profile.displayName} hasn't published a track yet`}</h3>
                <p>{isSelf ? 'Open Studio, make a track and hit Publish. It will show up here, on Hot Now and in the community feed.' : 'Follow to get notified when they drop something new.'}</p>
                <div className="profile-empty-actions">
                  {isSelf ? <Link to="/studio" className="btn btn-red btn-sm"><Mic2 size={16} /> Open Studio</Link> : <button type="button" className={`btn btn-sm ${profile.isFollowing ? 'btn-outline' : 'btn-red'}`} onClick={toggleFollow}>{profile.isFollowing ? 'Following' : 'Follow'} {profile.displayName}</button>}
                </div>
              </div>
            ) : (
              <div className="track-grid profile-track-grid">
                {tracks.map((t) => <TrackCard key={t.id} track={t} list={tracks} showArtist={false} />)}
              </div>
            )}
          </main>

          <aside className="profile-side">
            <div className="card profile-about">
              <h3>About</h3>
              {profile.bio && <p className="profile-about-bio">{profile.bio}</p>}
              <div className="profile-about-row"><MapPin size={15} /><span>{profile.location || 'Location not set'}</span></div>
              <div className="profile-about-row"><CalendarDays size={15} /><span>Joined {formatDate(profile.createdAt)}</span></div>
              <div className="profile-about-row"><Users size={15} /><span>{formatCount(profile.followersCount)} follower{profile.followersCount === 1 ? '' : 's'}</span></div>
              <div className="profile-about-row"><Heart size={15} /><span>{formatCount(profile.likesTotal)} like{profile.likesTotal === 1 ? '' : 's'} received</span></div>
              <button type="button" className="btn btn-outline btn-sm side-cta" onClick={shareProfile}><Copy size={14} /> Copy profile link</button>
            </div>
            {isSelf && (
              <div className="profile-side-promo">
                <div className="psp-art"><CoverArt seed={`${profile.id}-promo`} title="Next drop" color={coverPal} rounded={14} /></div>
                <h3>What's dropping next?</h3>
                <p>Your next track could be one Studio session away.</p>
                <Link to="/studio" className="btn btn-white btn-sm"><Sparkles size={15} /> Open Studio</Link>
              </div>
            )}
            {!isSelf && tracks.length > 0 && (
              <div className="profile-side-promo">
                <div className="psp-art"><CoverArt seed={tracks[0].id} title={tracks[0].title} color={tracks[0].coverColor} rounded={14} /></div>
                <h3>Now playing: {tracks[0].title}</h3>
                <p>{tracks[0].genre} · {formatCount(tracks[0].plays)} plays</p>
                <Link to={`/track/${tracks[0].id}`} className="btn btn-white btn-sm"><Play size={15} fill="currentColor" /> Open track</Link>
              </div>
            )}
          </aside>
        </div>
      </div>

      {isSelf && (
        <EditProfileModal
          open={editOpen}
          onClose={() => setEditOpen(false)}
          profile={profile}
          onSaved={(fresh) => { setProfile((p) => ({ ...p, ...fresh })); load(); }}
        />
      )}
    </div>
  );
}

function EditProfileModal({ open, onClose, profile, onSaved }) {
  const { setUser } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState({ displayName: '', bio: '', location: '', avatarColor: '#3b82f6', avatarUrl: null });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  useEffect(() => {
    if (open) {
      setForm({ displayName: profile.displayName || '', bio: profile.bio || '', location: profile.location || '', avatarColor: profile.avatarColor || '#3b82f6', avatarUrl: profile.avatarUrl || null });
      setError('');
    }
  }, [open, profile]);

  const onPickFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { setError('Choose a JPEG, PNG, WebP or GIF image.'); return; }
    setError('');
    setUploading(true);
    try {
      const blob = await resizeImage(file, 512, 0.9);
      const d = await uploadAvatar(blob);
      setForm((f) => ({ ...f, avatarUrl: d.avatarUrl }));
      setUser(d.user);
      toast('Photo uploaded — save changes to finish', 'success');
    } catch (err) { setError(err.message || 'Photo upload failed.'); }
    finally { setUploading(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.displayName.trim()) { setError('Display name cannot be empty.'); return; }
    setBusy(true);
    try {
      const d = await api('/auth/profile', { method: 'PATCH', body: { displayName: form.displayName.trim(), bio: form.bio.trim(), location: form.location.trim(), avatarColor: form.avatarColor, avatarUrl: form.avatarUrl } });
      setUser(d.user);
      onSaved?.(d.user);
      toast('Profile updated', 'success');
      onClose?.();
    } catch (err) { setError(err.message || 'Could not save profile.'); }
    finally { setBusy(false); }
  };

  const previewUser = { displayName: form.displayName || profile.displayName, username: profile.username, avatarColor: form.avatarColor, avatarUrl: form.avatarUrl };

  return (
    <Modal open={open} onClose={onClose} title="Edit profile" subtitle="This is how listeners see you across BandCraft." size="md">
      <form className="edit-profile-form" onSubmit={save}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="edit-avatar-row">
          <Avatar user={previewUser} size={76} />
          <div className="edit-avatar-actions">
            <div className="edit-avatar-btns">
              <button type="button" className="btn btn-dark btn-sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                {uploading ? <Loader2 size={15} className="spin" /> : <Camera size={15} />} {uploading ? 'Uploading…' : 'Upload photo'}
              </button>
              {form.avatarUrl && <button type="button" className="btn btn-outline btn-sm" onClick={() => setForm((f) => ({ ...f, avatarUrl: null }))}><Trash2 size={14} /> Remove</button>}
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={onPickFile} />
            </div>
            <span className="edit-avatar-hint">Square images look best. Uploads are resized to 512px.</span>
          </div>
        </div>
        <div className="edit-color-row">
          <span className="field-label">Or pick an avatar color</span>
          <div className="color-swatches">
            {AVATAR_COLORS.map((c) => (
              <button key={c} type="button" className={`swatch ${form.avatarColor === c && !form.avatarUrl ? 'active' : form.avatarColor === c ? 'chosen' : ''}`} style={{ background: c }} onClick={() => setForm((f) => ({ ...f, avatarColor: c }))} aria-label={`Use color ${c}`}>
                {form.avatarColor === c && <Check size={14} />}
              </button>
            ))}
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="edit-display-name">Display name</label>
            <input id="edit-display-name" value={form.displayName} onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))} maxLength={40} />
          </div>
          <div className="field">
            <label htmlFor="edit-location">Location <span className="label-optional">optional</span></label>
            <div className="input-wrap plain"><MapPin size={15} /><input id="edit-location" value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} placeholder="City, Country" maxLength={80} /></div>
          </div>
        </div>
        <div className="field">
          <label htmlFor="edit-bio">Bio <span className="label-optional">{form.bio.length}/300</span></label>
          <textarea id="edit-bio" value={form.bio} onChange={(e) => setForm((f) => ({ ...f, bio: e.target.value }))} rows={4} maxLength={300} placeholder="Tell listeners about your sound, your story, your next release…" />
        </div>
        <div className="modal-inline-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-red" disabled={busy || uploading}>{busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />} {busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Modal>
  );
}

function resizeImage(file, maxSize = 512, quality = 0.9) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Could not process that image.'));
        }, 'image/jpeg', quality);
      } catch (err) { URL.revokeObjectURL(url); reject(err); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image file.')); };
    img.src = url;
  });
}
