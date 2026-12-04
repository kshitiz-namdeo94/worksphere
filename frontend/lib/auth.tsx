'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from './api';

export interface AuthUser { id: string; email: string; fullName: string; }
interface AuthCtx {
  user: AuthUser | null;
  role: string;
  setRole: (r: string) => void;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, fullName: string) => Promise<void>;
  logout: () => void;
  loading: boolean;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [role, setRoleState] = useState('member');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setRoleState(localStorage.getItem('ws-role') ?? 'member');
    const token = localStorage.getItem('ws-access-token');
    if (!token) { setLoading(false); return; }
    apiFetch<AuthUser>('/auth/me').then(setUser).catch(() => localStorage.removeItem('ws-access-token')).finally(() => setLoading(false));
  }, []);

  const setRole = useCallback((r: string) => { setRoleState(r); localStorage.setItem('ws-role', r); }, []);

  const save = useCallback((data: { accessToken: string; refreshToken: string; user: AuthUser }) => {
    localStorage.setItem('ws-access-token', data.accessToken);
    localStorage.setItem('ws-refresh-token', data.refreshToken);
    setUser(data.user);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const data = await apiFetch<{ accessToken: string; refreshToken: string; user: AuthUser }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    save(data);
  }, [save]);

  const register = useCallback(async (email: string, password: string, fullName: string) => {
    const data = await apiFetch<{ accessToken: string; refreshToken: string; user: AuthUser }>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, fullName }) });
    save(data);
  }, [save]);

  const logout = useCallback(() => {
    localStorage.removeItem('ws-access-token');
    localStorage.removeItem('ws-refresh-token');
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, role, setRole, login, register, logout, loading }), [user, role, setRole, login, register, logout, loading]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
