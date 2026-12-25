import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell, CheckCheck, Disc3, Heart, Loader2, MessageCircle, Radio, RefreshCw, UserPlus, Users,
} from 'lucide-react';
import Avatar from '../components/Avatar.jsx';
import CoverArt from '../components/CoverArt.jsx';
import { api } from '../api.js';
import { useToast } from '../context/ToastContext.jsx';
import { timeAgo } from '../utils.js';
import usePageTitle from '../hooks/usePageTitle.js';

const TYPE_META = {
  track_like: { icon: Heart, tone: '#f43f5e', bg: '#fff1f2' },
  comment: { icon: MessageCircle, tone: '#0ea5e9', bg: '#eff8ff' },
  follow: { icon: UserPlus, tone: '#8b5cf6', bg: '#f5f3ff' },
  new_track: { icon: Disc3, tone: '#16a34a', bg: '#f0fdf4' },
  post_like: { icon: Heart, tone: '#f43f5e', bg: '#fff1f2' },
};

export default function NotificationsPage() {
  usePageTitle('Notifications');
  const { toast } = useToast();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [unreadIds, setUnreadIds] = useState(new Set());

  const load = useCallback(async (markRead = true) => {
    setLoading(true); setError('');
    try {
      const d = await api('/notifications');
      const list = d.notifications || [];
      setItems(list);
      setUnreadIds(new Set(list.filter((n) => !n.read).map((n) => n.id)));
      if (markRead && (d.unreadCount || 0) > 0) {
        api('/notifications/read', { method: 'POST' }).then(() => {
          window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
        }).catch(() => {});
      }
    } catch (err) { setError(err.message || 'Could not load notifications.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(true); }, [load]);

  const markAll = async () => {
    try {
      await api('/notifications/read', { method: 'POST' });
      setUnreadIds(new Set());
      setItems((list) => list.map((n) => ({ ...n, read: true })));
      window.dispatchEvent(new CustomEvent('bl-notifications-changed'));
      toast('All notifications marked as read', 'success');
    } catch (err) { toast(err.message, 'error'); }
  };

  const shown = useMemo(() => (filter === 'unread' ? items.filter((n) => unreadIds.has(n.id)) : items), [items, filter, unreadIds]);
  const unreadCount = unreadIds.size;

  return (
    <div className="notifications-page page-bg">
      <div className="notifications-wrap">
        <div className="notifications-head">
          <div>
            <span className="kicker">Activity</span>
            <h1>Notifications {unreadCount > 0 && <span className="notif-count-pill">{unreadCount} new</span>}</h1>
            <p>Likes, comments, follows and new drops from your community.</p>
          </div>
          <div className="notifications-actions">
            <button type="button" className="btn btn-outline btn-sm" onClick={() => load(false)}><RefreshCw size={14} /> Refresh</button>
            <button type="button" className="btn btn-dark btn-sm" onClick={markAll} disabled={unreadCount === 0 && items.every((n) => n.read)}><CheckCheck size={15} /> Mark all read</button>
          </div>
        </div>

        <div className="notif-tabs">
          <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All <span>{items.length}</span></button>
          <button type="button" className={filter === 'unread' ? 'active' : ''} onClick={() => setFilter('unread')}>Unread <span>{unreadCount}</span></button>
        </div>

        {loading ? (
          <div className="notif-state card"><Loader2 size={24} className="spin" /><span>Loading your notifications…</span></div>
        ) : error ? (
          <div className="notif-state card"><Bell size={28} /><h3>Couldn't load notifications</h3><p>{error}</p><button type="button" className="btn btn-dark btn-sm" onClick={() => load(false)}>Try again</button></div>
        ) : shown.length === 0 ? (
          <div className="notif-empty card">
            <div className="notif-empty-icon"><Bell size={28} /></div>
            <h3>{filter === 'unread' ? 'You’re all caught up' : 'Nothing here yet'}</h3>
            <p>{filter === 'unread' ? 'No unread notifications. Switch to All to see your history.' : 'When someone likes your track, leaves a comment or follows you, you’ll see it here.'}</p>
            {filter === 'unread' ? <button type="button" className="btn btn-outline btn-sm" onClick={() => setFilter('all')}>View all notifications</button> : <Link to="/discover/hot-now" className="btn btn-red btn-sm"><Radio size={15} /> Explore Hot Now</Link>}
          </div>
        ) : (
          <div className="notif-list card">
            {shown.map((n) => {
              const meta = TYPE_META[n.type] || TYPE_META.follow;
              const Icon = meta.icon;
              const unread = unreadIds.has(n.id);
              let text = null;
              if (n.type === 'track_like') text = <>liked your track {n.track ? <Link to={`/track/${n.track.id}`} className="notif-link">“{n.track.title}”</Link> : ''}</>;
              else if (n.type === 'comment') text = <>commented on {n.track ? <Link to={`/track/${n.track.id}`} className="notif-link">“{n.track.title}”</Link> : 'your track'}</>;
              else if (n.type === 'follow') text = <>started following you</>;
              else if (n.type === 'new_track') text = <>dropped a new track {n.track ? <Link to={`/track/${n.track.id}`} className="notif-link">“{n.track.title}”</Link> : ''}</>;
              else if (n.type === 'post_like') text = <>liked your <Link to="/feed" className="notif-link">post</Link>{n.track ? <> about <Link to={`/track/${n.track.id}`} className="notif-link">“{n.track.title}”</Link></> : ''}</>;
              const target = n.track ? `/track/${n.track.id}` : n.actor ? `/${n.actor.username}` : '/feed';
              return (
                <div className={`notif-row ${unread ? 'unread' : ''}`} key={n.id}>
                  <span className="notif-type-icon" style={{ background: meta.bg, color: meta.tone }}><Icon size={17} /></span>
                  <Link to={n.actor ? `/${n.actor.username}` : target} className="notif-avatar-wrap">
                    {n.actor ? <Avatar user={{ ...n.actor, displayName: n.actor.displayName || n.actor.username }} size={44} /> : <span className="notif-system-avatar"><Bell size={19} /></span>}
                    {unread && <span className="notif-unread-dot" />}
                  </Link>
                  <div className="notif-body">
                    <p>
                      {n.actor && <Link to={`/${n.actor.username}`} className="notif-actor">{n.actor.displayName || `@${n.actor.username}`}</Link>} {text}
                    </p>
                    {n.type === 'comment' && n.commentBody && <div className="notif-quote">“{n.commentBody}”</div>}
                    <span className="notif-time">{timeAgo(n.createdAt)}</span>
                  </div>
                  {n.track && (
                    <Link to={`/track/${n.track.id}`} className="notif-track-art" aria-label={`Open ${n.track.title}`}>
                      <CoverArt seed={n.track.id} title={n.track.title} color={n.track.coverColor} rounded={10} showTitle={false} />
                    </Link>
                  )}
                  {n.type === 'follow' && n.actor && (
                    <Link to={`/${n.actor.username}`} className="btn btn-outline btn-xs notif-view">View profile</Link>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
