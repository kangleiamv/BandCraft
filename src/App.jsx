import React, { useEffect } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Compass, Home, Loader2 } from 'lucide-react';
import TopBar, { MobileNav, MobileTopBar } from './components/TopBar.jsx';
import GlobalPlayer from './components/GlobalPlayer.jsx';
import Logo from './components/Logo.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { usePlayer } from './context/PlayerContext.jsx';
import Landing from './pages/Landing.jsx';
import AuthPage from './pages/AuthPage.jsx';
import DiscoverPage from './pages/DiscoverPage.jsx';
import FeedPage from './pages/FeedPage.jsx';
import ExplorePage from './pages/ExplorePage.jsx';
import LibraryPage from './pages/LibraryPage.jsx';
import TrackPage from './pages/TrackPage.jsx';
import NotificationsPage from './pages/NotificationsPage.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import ServicesPage from './pages/ServicesPage.jsx';
import StudioPage from './pages/StudioPage.jsx';
import usePageTitle from './hooks/usePageTitle.js';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!pathname.startsWith('/discover')) window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function RequireAuth({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return children;
}

function Shell() {
  const location = useLocation();
  const { user } = useAuth();
  const { current } = usePlayer();
  const isDiscover = location.pathname.startsWith('/discover');
  return (
    <div className={`app-shell ${isDiscover ? 'is-discover' : ''} ${user ? 'has-user' : 'is-guest'} ${current ? 'has-player' : ''}`}>
      <TopBar />
      <MobileTopBar dark={isDiscover} />
      <div className="app-content">
        <Outlet />
      </div>
      <MobileNav />
      <GlobalPlayer />
    </div>
  );
}

function NotFound() {
  usePageTitle('Page not found');
  return (
    <div className="notfound-page">
      <Link to="/" className="notfound-logo" aria-label="BandCraft home"><Logo height={30} /></Link>
      <div className="notfound-card">
        <span className="notfound-code">404</span>
        <h1>This page went off-beat.</h1>
        <p>The page you were looking for doesn’t exist, or it moved somewhere else in the mix.</p>
        <div className="notfound-actions">
          <Link to="/" className="btn btn-red"><Home size={16} /> Back home</Link>
          <Link to="/explore" className="btn btn-outline-dark"><Compass size={16} /> Explore tracks</Link>
        </div>
      </div>
    </div>
  );
}

function BootSplash() {
  return (
    <div className="boot-splash" role="status" aria-live="polite">
      <Logo height={34} />
      <Loader2 size={22} className="spin" />
    </div>
  );
}

export default function App() {
  const { loading } = useAuth();
  if (loading) return <BootSplash />;
  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />

        <Route element={<Shell />}>
          <Route path="/discover" element={<Navigate to="/discover/hot-now" replace />} />
          <Route path="/discover/:tab" element={<DiscoverPage />} />
          <Route path="/feed" element={<FeedPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/track/:id" element={<TrackPage />} />
          <Route path="/library" element={<RequireAuth><LibraryPage /></RequireAuth>} />
          <Route path="/notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
          <Route path="/:username" element={<ProfilePage />} />
        </Route>

        <Route path="/studio" element={<RequireAuth><StudioPage /></RequireAuth>} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}
