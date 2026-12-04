import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api';

export interface User {
  id: number;
  username: string;
  fullName: string;
  role: 'ADMIN' | 'CONTRACTOR' | 'ENGINEER' | 'PM';
  companyName: string | null;
  packageIds: number[];
}
interface ClockState {
  enabled: boolean;
  now: string;
  offsetMs: number;
}
interface AuthCtx {
  user: User | null;
  clock: ClockState | null;
  ready: boolean;
  signIn: (u: string, p: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshClock: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [clock, setClock] = useState<ClockState | null>(null);
  const [ready, setReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const me = await api.get('/auth/me');
      setUser(me.user);
      setClock(me.clock);
    } catch {
      setUser(null);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    load();
    const expired = () => setUser(null);
    window.addEventListener('session-expired', expired);
    return () => window.removeEventListener('session-expired', expired);
  }, [load]);

  const signIn = async (username: string, password: string) => {
    await api.post('/auth/login', { username, password });
    await load();
  };
  const signOut = async () => {
    await api.post('/auth/logout');
    setUser(null);
  };
  const refreshClock = async () => setClock(await api.get('/clock'));

  return <Ctx.Provider value={{ user, clock, ready, signIn, signOut, refreshClock }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
