import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Alert } from './components/ui/alert.tsx';
import { Button } from './components/ui/button.tsx';
import { AppLayout, HashScroller, RouteFocus, SiteLayout } from './components/layout.tsx';
import { SessionProvider, useSession } from './lib/session.tsx';
import { useDocumentTitle } from './lib/use-document-title.ts';
import { DashboardPage } from './pages/Dashboard.tsx';
import { GroupPage } from './pages/Group.tsx';
import { InvitePage } from './pages/Invite.tsx';
import { LandingPage } from './pages/Landing.tsx';
import { ProvidersPage } from './pages/Providers.tsx';
import { SignInPage } from './pages/SignIn.tsx';
import { ToolsPage } from './pages/Tools.tsx';

function ProtectedLayout() {
  const { session, loading, error, refresh } = useSession();
  const location = useLocation();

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
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to={`/signin?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }

  return <AppLayout />;
}

function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <div className="container auth-wrap">
      <div className="auth-panel">
        <h1 className="page-title">That page is not in the ledger</h1>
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

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <HashScroller />
        <RouteFocus />
        <Routes>
          <Route element={<SiteLayout />}>
            <Route path="/" element={<LandingPage />} />
            <Route path="/signin" element={<SignInPage />} />
            <Route path="/invite/:token" element={<InvitePage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
          <Route path="/app" element={<ProtectedLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="groups/:groupId" element={<GroupPage />} />
            <Route path="providers" element={<ProvidersPage />} />
            <Route path="tools" element={<ToolsPage />} />
          </Route>
        </Routes>
      </SessionProvider>
    </BrowserRouter>
  );
}
