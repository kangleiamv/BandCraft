import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';

const AuthContext = createContext(null);
const DEFAULT_PREFERENCES = { volume: 0.8, promoDismissed: false };

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [preferences, setPreferences] = useState(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const data = await api('/auth/me');
      setUser(data.user || null);
      setPreferences(data.user ? (data.preferences || DEFAULT_PREFERENCES) : null);
      return data.user || null;
    } catch {
      setUser(null);
      setPreferences(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const login = useCallback(async (loginValue, password) => {
    const data = await api('/auth/login', { method: 'POST', body: { login: loginValue, password } });
    setUser(data.user);
    setPreferences(data.preferences || DEFAULT_PREFERENCES);
    return data.user;
  }, []);

  const register = useCallback(async (payload) => {
    const data = await api('/auth/register', { method: 'POST', body: payload });
    setUser(data.user);
    setPreferences(data.preferences || DEFAULT_PREFERENCES);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch {}
    setUser(null);
    setPreferences(null);
  }, []);

  const updatePreferences = useCallback(async (patch) => {
    if (!user) return null;
    setPreferences((p) => ({ ...DEFAULT_PREFERENCES, ...(p || {}), ...patch }));
    try {
      const data = await api('/me/preferences', { method: 'PATCH', body: patch });
      if (data?.preferences) setPreferences(data.preferences);
      return data?.preferences || null;
    } catch { return null; }
  }, [user]);

  const value = useMemo(() => ({
    user, preferences, loading, login, register, logout, refresh, setUser, updatePreferences,
  }), [user, preferences, loading, login, register, logout, refresh, updatePreferences]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
