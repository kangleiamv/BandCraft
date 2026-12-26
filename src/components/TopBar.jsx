import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, ChevronDown, Compass, Headphones, Heart, Home, LayoutGrid, Library, ListMusic,
  LogOut, MessageCircle, Plus, Search, Settings, Sparkles, User as UserIcon, X, Radio, Users, Mic2,
} from 'lucide-react';
import Logo from './Logo.jsx';
import Avatar from './Avatar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api.js';

const NAV = [
  { to: '/discover/hot-now', label: 'Home', icon: Home, match: (p) => p.startsWith('/discover') },
  { to: '/feed', label: 'Feed', icon: Radio, match: (p) => p.startsWith('/feed') },
  { to: '/services', label: 'Services', icon: Sparkles, match: (p) => p.startsWith('/services') },
  { to: '/library', label: 'Library', icon: Library, match: (p) => p.startsWith('/library') },
];

const SERVICES = [
  { to: '/studio', title: 'Studio', desc: 'Record, arrange and mix', icon: Headphones, tone: '#f12c18' },
  { to: '/explore', title: 'Explore', desc: 'Find tracks and artists', icon: Compass, tone: '#0ea5e9' },
  { to: '/feed', title: 'Community', desc: 'Posts from creators', icon: Users, tone: '#8b5cf6' },
  { to: '/library', title: 'Library', desc: 'Projects and releases', icon: Library, tone: '#22c55e' },
];

export default function TopBar() {
  const { user, logout, preferences, updatePreferences } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [unread, setUnread] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [bannerOpen, setBannerOpen] = useState(() => {
    try { return localStorage.getItem('bl_promo_dismissed') !== '1'; } catch { return true; }
  });
  const bannerPrefSynced = useRef(false);
  const menuRef = useRef(null);
  const appsRef = useRef(null);
  const wrapRef = useRef(null);

  // Adopt the account's database-backed banner preference once per sign-in.
  useEffect(() => {
    if (!user) { bannerPrefSynced.current = false; return; }
    if (!preferences || bannerPrefSynced.current) return;
    bannerPrefSynced.current = true;
    setBannerOpen(!preferences.promoDismissed);
    try {
      if (preferences.promoDismissed) localStorage.setItem('bl_promo_dismissed', '1');
      else localStorage.removeItem('bl_promo_dismissed');
    } catch { /* noop */ }
  }, [user, preferences]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const setVar = () => document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`);
    setVar();
    const ro = new ResizeObserver(setVar);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bannerOpen]);

  useEffect(() => {
    if (location.pathname === '/explore') {
      const sp = new URLSearchParams(location.search);
      setQ(sp.get('q') || '');
    }
    setMenuOpen(false);
    setAppsOpen(false);
  }, [location.pathname, location.search]);

  const loadUnread = useCallback(() => {
    if (!user) { setUnread(0); return; }
    api('/notifications').then((d) => setUnread(d.unreadCount || 0)).catch(() => {});
  }, [user]);

  useEffect(() => {
    loadUnread();
    const t = setInterval(loadUnread, 45000);
    const onChange = () => loadUnread();
    window.addEventListener('bl-notifications-changed', onChange);
    return () => { clearInterval(t); window.removeEventListener('bl-notifications-changed', onChange); };
  }, [loadUnread, location.pathname]);

  useEffect(() => {
    const onDocClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
      if (appsRef.current && !appsRef.current.contains(e.target)) setAppsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const onSearch = (e) => {
    e.preventDefault();
    const query = q.trim();
    navigate(query ? `/explore?q=${encodeURIComponent(query)}` : '/explore');
  };
  const dismissBanner = () => {
    setBannerOpen(false);
    try { localStorage.setItem('bl_promo_dismissed', '1'); } catch {}
    if (user) updatePreferences({ promoDismissed: true });
  };
  const handleLogout = async () => {
    await logout();
    setMenuOpen(false);
    navigate('/');
  };

  const homeTo = user ? '/discover/hot-now' : '/';

  return (
    <header className="topbar-wrap" ref={wrapRef}>
      {bannerOpen && (
        <div className="promo-banner">
          <div className="promo-banner-inner">
            <span className="promo-pill">NEW</span>
            <span className="promo-copy"><strong>Studio 2.0 is live</strong> — record, arrange and publish a track right from your browser.</span>
            <Link to={user ? '/studio' : '/signup'} className="promo-cta">Open Studio <span aria-hidden="true">→</span></Link>
          </div>
          <button type="button" className="promo-close" onClick={dismissBanner} aria-label="Dismiss announcement"><X size={15} /></button>
        </div>
      )}
      <div className="topbar">
        <div className="topbar-left">
          <Link to={homeTo} className="topbar-logo" aria-label="BandCraft home"><Logo height={28} /></Link>
          <div className="apps-wrap" ref={appsRef}>
            <button type="button" className="icon-btn apps-btn" onClick={() => setAppsOpen((v) => !v)} aria-label="Open services" aria-expanded={appsOpen}>
              <LayoutGrid size={19} />
            </button>
            {appsOpen && (
              <div className="apps-popover">
                <div className="popover-label">BandCraft services</div>
                <div className="apps-grid">
                  {SERVICES.map((s) => (
                    <Link key={s.to} to={s.to} className="app-tile" onClick={() => setAppsOpen(false)}>
                      <span className="app-tile-icon" style={{ background: `${s.tone}18`, color: s.tone }}><s.icon size={19} /></span>
                      <span><strong>{s.title}</strong><small>{s.desc}</small></span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
          <nav className="main-nav" aria-label="Primary navigation">
            {NAV.map((item) => {
              const active = item.match(location.pathname);
              return (
                <Link key={item.label} to={item.to} className={`nav-pill ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
                  <item.icon size={15} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="topbar-right">
          <form className="topbar-search" onSubmit={onSearch} role="search">
            <Search size={16} className="search-icon" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search for tracks, artists, genres"
              aria-label="Search BandCraft"
              autoComplete="off"
            />
            {q && <button type="button" className="search-clear" onClick={() => setQ('')} aria-label="Clear search"><X size={14} /></button>}
          </form>

          {user ? (
            <>
              <Link to="/feed" className="icon-btn topbar-chat" aria-label="Community feed" title="Community"><MessageCircle size={20} /></Link>
              <Link to="/notifications" className="icon-btn topbar-bell" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} title="Notifications">
                <Bell size={20} />
                {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
              </Link>
              <Link to="/studio" className="studio-pill" title="Open Studio"><Sparkles size={15} /><span>Studio</span></Link>
              <div className="account-wrap" ref={menuRef}>
                <button type="button" className="account-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="Account menu" aria-expanded={menuOpen}>
                  <Avatar user={user} size={34} />
                  <ChevronDown size={14} className="account-chevron" />
                </button>
                {menuOpen && (
                  <div className="account-menu">
                    <div className="account-menu-head">
                      <Avatar user={user} size={40} />
                      <div><strong>{user.displayName}</strong><small>@{user.username}</small></div>
                    </div>
                    <Link to={`/${user.username}`}><UserIcon size={16} />Your profile</Link>
                    <Link to="/library"><Library size={16} />Library</Link>
                    <Link to="/notifications"><Bell size={16} />Notifications{unread > 0 ? <span className="menu-count">{unread}</span> : null}</Link>
                    <Link to="/services"><Sparkles size={16} />Services</Link>
                    <Link to={`/${user.username}`} state={{ editProfile: true }}><Settings size={16} />Edit profile</Link>
                    <button type="button" onClick={handleLogout}><LogOut size={16} />Log out</button>
                  </div>
                )}
              </div>
              <Link to="/studio" className="create-btn"><Plus size={17} strokeWidth={2.6} /><span>Create</span></Link>
            </>
          ) : (
            <>
              <Link to="/login" className="login-link">Log in</Link>
              <Link to="/signup" className="signup-btn">Sign up</Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function MobileTopBar({ dark = false }) {
  const { user } = useAuth();
  const location = useLocation();
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!user) { setUnread(0); return; }
    api('/notifications').then((d) => setUnread(d.unreadCount || 0)).catch(() => {});
  }, [user, location.pathname]);
  if (dark) return null;
  return (
    <header className="mobile-topbar">
      <Link to={user ? '/discover/hot-now' : '/'} className="mobile-logo" aria-label="BandCraft home"><Logo height={24} /></Link>
      <div className="mobile-topbar-actions">
        <Link to="/explore" className="icon-btn" aria-label="Search"><Search size={20} /></Link>
        {user ? (
          <>
            <Link to="/notifications" className="icon-btn mobile-bell" aria-label="Notifications">
              <Bell size={20} />
              {unread > 0 && <span className="notif-badge">{unread > 9 ? '9+' : unread}</span>}
            </Link>
            <Link to={`/${user.username}`} aria-label="Your profile"><Avatar user={user} size={30} /></Link>
          </>
        ) : (
          <>
            <Link to="/login" className="mobile-login">Log in</Link>
            <Link to="/signup" className="signup-btn small">Sign up</Link>
          </>
        )}
      </div>
    </header>
  );
}

export function MobileNav() {
  const { user } = useAuth();
  const location = useLocation();
  const p = location.pathname;
  const items = [
    { label: 'Home', to: user ? '/discover/hot-now' : '/', icon: Home, active: user ? p.startsWith('/discover') : p === '/' },
    { label: 'Library', to: '/library', icon: Library, active: p.startsWith('/library') },
    { label: 'Alerts', to: '/notifications', icon: Bell, active: p.startsWith('/notifications') },
    { label: 'Profile', to: user ? `/${user.username}` : '/login', icon: UserIcon, active: user ? p === `/${user.username}` : false },
  ];
  return (
    <nav className="mobile-nav" aria-label="Mobile navigation">
      {items.slice(0, 2).map((it) => (
        <Link key={it.label} to={it.to} className={`mnav-item ${it.active ? 'active' : ''}`}>
          <it.icon size={22} strokeWidth={it.active ? 2.4 : 1.9} /><span>{it.label}</span>
        </Link>
      ))}
      <Link to={user ? '/studio' : '/login?next=/studio'} className="mnav-create" aria-label="Create in Studio">
        <span className="mnav-create-circle"><Plus size={26} strokeWidth={2.6} /></span>
      </Link>
      {items.slice(2).map((it) => (
        <Link key={it.label} to={it.to} className={`mnav-item ${it.active ? 'active' : ''}`}>
          <it.icon size={22} strokeWidth={it.active ? 2.4 : 1.9} /><span>{it.label}</span>
        </Link>
      ))}
    </nav>
  );
}
