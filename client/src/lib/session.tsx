'use client';

import * as React from 'react';
import { apiRequest } from './api.ts';
import { parseSessionResponse } from './session-response.ts';
import type { SessionResponse } from './types.ts';

interface SessionContextValue {
  session: SessionResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<SessionResponse | null>;
  signOut: () => Promise<void>;
}

const SessionContext = React.createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<SessionResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async (): Promise<SessionResponse | null> => {
    try {
      const next = parseSessionResponse(await apiRequest<unknown>('/api/session'));
      setSession(next);
      setError(null);
      return next;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load your session.');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const signOut = React.useCallback(async () => {
    if (!session?.csrfToken) return;
    await apiRequest('/api/auth/signout', { method: 'POST', csrfToken: session.csrfToken });
    setSession({
      authenticated: false,
      user: null,
      csrfToken: null,
      auth: session.auth,
    });
  }, [session]);

  const value = React.useMemo<SessionContextValue>(
    () => ({ session, loading, error, refresh, signOut }),
    [session, loading, error, refresh, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = React.useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider.');
  return value;
}
