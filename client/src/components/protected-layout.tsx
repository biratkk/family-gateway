'use client';

import * as React from 'react';
import { Link, useLocation, useNavigate } from '../lib/router.tsx';
import { Alert } from './ui/alert.tsx';
import { Button } from './ui/button.tsx';
import { AppLayout } from './layout.tsx';
import { useSession } from '../lib/session.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';

export function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const { session, loading, error, refresh } = useSession();
  const location = useLocation();
  const navigate = useNavigate();

  React.useEffect(() => {
    if (loading || session?.authenticated) return;
    if (error && !session) return;
    if (!session?.authenticated || !session.user) {
      const returnTo = `${location.pathname}${location.search}`;
      navigate(`/signin?returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
    }
  }, [loading, error, session, location.pathname, location.search, navigate]);

  if (loading) {
    return (
      <div className="container">
        <p className="loading-line" role="status">Checking your session…</p>
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="container pt-10">
        <Alert variant="destructive" role="alert">
          {error}
        </Alert>
        <div className="btn-row mt-6">
          <Button variant="outline" type="button" onClick={() => void refresh()}>
            Try again
          </Button>
          <Button asChild variant="ghost">
            <Link to="/signin">Go to sign in</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (!session?.authenticated || !session.user) {
    return (
      <div className="container">
        <p className="loading-line" role="status">Checking your session…</p>
      </div>
    );
  }

  return <AppLayout>{children}</AppLayout>;
}

export function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <div className="container auth-wrap">
      <div className="auth-panel">
        <h1 className="page-title">That page was not found</h1>
        <p className="page-lede">The address may be mistyped, or the page may have moved.</p>
        <div className="btn-row mt-6">
          <Button asChild>
            <Link to="/">Back to overview</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
