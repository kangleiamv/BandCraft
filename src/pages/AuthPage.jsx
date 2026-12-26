import React, { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, Loader2, Lock, Mail, Music2, User as UserIcon, AtSign, Sparkles, Mic2, Drum, Share2 } from 'lucide-react';
import Logo from '../components/Logo.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import usePageTitle from '../hooks/usePageTitle.js';

export default function AuthPage({ mode = 'login' }) {
  const { user, loading, login, register } = useAuth();
  usePageTitle(mode === 'signup' ? 'Sign up' : 'Log in');
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const next = params.get('next') || '';
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '';
  const isSignup = mode === 'signup';

  const [form, setForm] = useState({ displayName: '', username: '', email: '', login: '', password: '', confirm: '' });
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { setError(''); }, [mode]);
  if (!loading && user) return <Navigate to={safeNext || '/discover/hot-now'} replace />;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (isSignup) {
      if (!form.displayName.trim()) return setError('Tell us what to call you.');
      if (!/^[a-z0-9_.]{3,24}$/i.test(form.username.trim())) return setError('Username must be 3–24 characters using letters, numbers, dots or underscores.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim())) return setError('Enter a valid email address.');
      if (form.password.length < 8) return setError('Password must be at least 8 characters.');
      if (form.password !== form.confirm) return setError('Passwords do not match.');
    } else if (!form.login.trim() || !form.password) {
      return setError('Enter your username or email and password.');
    }
    setBusy(true);
    try {
      if (isSignup) {
        await register({ displayName: form.displayName.trim(), username: form.username.trim().toLowerCase(), email: form.email.trim(), password: form.password });
      } else {
        await login(form.login.trim(), form.password);
      }
      navigate(safeNext || '/discover/hot-now', { replace: true });
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const qs = safeNext ? `?next=${encodeURIComponent(safeNext)}` : '';

  return (
    <div className="auth-page">
      <aside className="auth-art">
        <div className="auth-art-glow a" />
        <div className="auth-art-glow b" />
        <div className="auth-art-top">
          <Link to="/" aria-label="Back to BandCraft home"><Logo height={30} light /></Link>
          <Link to="/" className="auth-back"><ArrowLeft size={15} /> Back home</Link>
        </div>
        <div className="auth-art-body">
          <span className="hero-eyebrow"><span className="pulse-dot" /> Your studio is waiting</span>
          <h1>Turn a spark into a song people can hear.</h1>
          <p>Record, build beats, mix and publish from one place. Everything you create is saved to your own library.</p>
          <div className="auth-points">
            <div><span><Mic2 size={17} /></span><div><strong>Record & arrange</strong><small>Real multitrack timeline with mic and file import</small></div></div>
            <div><span><Drum size={17} /></span><div><strong>Beat Maker</strong><small>Drums, bass, keys and synths rendered to audio</small></div></div>
            <div><span><Share2 size={17} /></span><div><strong>Publish & grow</strong><small>Release to Hot Now, the feed and your profile</small></div></div>
          </div>
        </div>
        <div className="auth-eq" aria-hidden="true">
          {Array.from({ length: 60 }, (_, i) => <i key={i} style={{ height: `${14 + ((i * 41) % 78)}%` }} />)}
        </div>
        <div className="auth-art-foot"><Lock size={13} /> Your projects stay private until you publish them.</div>
      </aside>

      <main className="auth-panel">
        <div className="auth-mobile-head">
          <Link to="/"><Logo height={26} /></Link>
        </div>
        <div className="auth-card">
          <div className="auth-card-head">
            <span className="auth-kicker">{isSignup ? 'Join BandCraft' : 'Welcome back'}</span>
            <h2>{isSignup ? 'Create your free account' : 'Log in to your studio'}</h2>
            <p>{isSignup ? 'Start making music in under a minute. No credit card, no installs.' : 'Pick up where you left off — your projects, tracks and followers are waiting.'}</p>
          </div>

          {error && <div className="form-error" role="alert">{error}</div>}

          <form className="auth-form" onSubmit={submit} noValidate>
            {isSignup ? (
              <>
                <div className="field">
                  <label htmlFor="displayName">Display name</label>
                  <div className="input-wrap"><UserIcon size={16} /><input id="displayName" value={form.displayName} onChange={set('displayName')} placeholder="How fans will see you" maxLength={40} autoComplete="name" /></div>
                </div>
                <div className="field">
                  <label htmlFor="username">Username</label>
                  <div className="input-wrap"><AtSign size={16} /><input id="username" value={form.username} onChange={set('username')} placeholder="yourartistname" maxLength={24} autoCapitalize="none" autoComplete="username" /></div>
                  <span className="field-hint">Your profile lives at BandCraft /{form.username.trim().toLowerCase() || 'username'}</span>
                </div>
                <div className="field">
                  <label htmlFor="email">Email</label>
                  <div className="input-wrap"><Mail size={16} /><input id="email" type="email" value={form.email} onChange={set('email')} placeholder="you@example.com" autoComplete="email" /></div>
                </div>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="password">Password</label>
                    <div className="input-wrap"><Lock size={16} /><input id="password" type={showPw ? 'text' : 'password'} value={form.password} onChange={set('password')} placeholder="At least 8 characters" autoComplete="new-password" /><button type="button" className="pw-toggle" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>{showPw ? <EyeOff size={15} /> : <Eye size={15} />}</button></div>
                  </div>
                  <div className="field">
                    <label htmlFor="confirm">Confirm password</label>
                    <div className="input-wrap"><Lock size={16} /><input id="confirm" type={showPw ? 'text' : 'password'} value={form.confirm} onChange={set('confirm')} placeholder="Repeat password" autoComplete="new-password" /></div>
                  </div>
                </div>
                <ul className="pw-rules">
                  <li className={form.password.length >= 8 ? 'ok' : ''}><Check size={13} /> 8+ characters</li>
                  <li className={/[A-Za-z]/.test(form.password) && /\d/.test(form.password) ? 'ok' : ''}><Check size={13} /> Letters & numbers recommended</li>
                  <li className={form.password && form.password === form.confirm ? 'ok' : ''}><Check size={13} /> Passwords match</li>
                </ul>
              </>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="login">Username or email</label>
                  <div className="input-wrap"><UserIcon size={16} /><input id="login" value={form.login} onChange={set('login')} placeholder="Enter your username or email" autoCapitalize="none" autoComplete="username" /></div>
                </div>
                <div className="field">
                  <label htmlFor="login-password">Password</label>
                  <div className="input-wrap"><Lock size={16} /><input id="login-password" type={showPw ? 'text' : 'password'} value={form.password} onChange={set('password')} placeholder="Your password" autoComplete="current-password" /><button type="button" className="pw-toggle" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>{showPw ? <EyeOff size={15} /> : <Eye size={15} />}</button></div>
                </div>
              </>
            )}
            <button type="submit" className="btn btn-red btn-lg auth-submit" disabled={busy}>
              {busy ? <Loader2 size={18} className="spin" /> : <Sparkles size={18} />}
              {busy ? (isSignup ? 'Creating your account…' : 'Logging you in…') : (isSignup ? 'Create my account' : 'Log in')}
              {!busy && <ArrowRight size={17} />}
            </button>
          </form>

          <div className="auth-switch">
            {isSignup ? (
              <span>Already making music here? <Link to={`/login${qs}`}>Log in</Link></span>
            ) : (
              <span>New to BandCraft? <Link to={`/signup${qs}`}>Create a free account</Link></span>
            )}
          </div>
          {isSignup && <p className="auth-terms">By creating an account you agree to keep the community respectful and only upload music you have the rights to share.</p>}
        </div>
        <div className="auth-panel-foot">
          <Link to="/explore"><Music2 size={14} /> Explore tracks without an account</Link>
        </div>
      </main>
    </div>
  );
}
