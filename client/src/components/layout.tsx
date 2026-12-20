import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import * as React from 'react';
import { Button } from './ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import type { SessionResponse } from '../lib/types.ts';

export function HashScroller() {
  const location = useLocation();

  React.useEffect(() => {
    if (location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) {
        target.scrollIntoView({ block: 'start' });
        return;
      }
    }
    window.scrollTo(0, 0);
  }, [location.pathname, location.hash]);

  return null;
}

export function SiteHeader() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <header className="site-nav">
      <div className="container site-nav__inner">
        <Link to="/" className="brand" aria-label="Family Gateway home">
          <span className="brand-mark" aria-hidden="true" />
          Family Gateway
        </Link>
        <nav className="nav-links" aria-label="Main">
          <Link className="nav-link" to="/#how-it-works">
            How it works
          </Link>
          <Link className="nav-link" to="/#provider-status">
            Provider status
          </Link>
        </nav>
        <div className="nav-actions">
          {authenticated ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/app">Open dashboard</Link>
            </Button>
          ) : (
            <Button asChild size="sm">
              <Link to="/signin">Sign in</Link>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}

export function SiteLayout() {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="page">
        <Outlet />
      </main>
      <SiteFooter />
    </>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <p className="footer-brand">Family Gateway</p>
            <p className="footer-note">
              A private ledger for sharing AI usage allowances inside a group. Sharing stays off until a provider
              confirms it is allowed.
            </p>
          </div>
          <div>
            <p className="footer-col-title">Gateway</p>
            <ul className="footer-links">
              <li>
                <Link to="/">Overview</Link>
              </li>
              <li>
                <Link to="/signin">Sign in</Link>
              </li>
              <li>
                <Link to="/app">Dashboard</Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="footer-col-title">Provider docs</p>
            <ul className="footer-links">
              <li>
                <a href="https://docs.anthropic.com/en/api/getting-started" rel="noreferrer" target="_blank">
                  Anthropic API
                </a>
              </li>
              <li>
                <a href="https://platform.openai.com/docs/api-reference" rel="noreferrer" target="_blank">
                  OpenAI API
                </a>
              </li>
              <li>
                <a href="https://openrouter.ai/docs/api-reference/overview" rel="noreferrer" target="_blank">
                  OpenRouter API
                </a>
              </li>
            </ul>
          </div>
        </div>
        <p className="colophon">
          <span>Sign-in: Google OpenID Connect</span>
          <span>Provider keys encrypted at rest</span>
          <span>Balances shown in the provider’s own units</span>
        </p>
      </div>
    </footer>
  );
}

export interface AppOutletContext {
  session: SessionResponse & { user: NonNullable<SessionResponse['user']> };
}

export function AppLayout() {
  const { session, signOut } = useSession();
  const [signingOut, setSigningOut] = React.useState(false);

  if (!session?.authenticated || !session.user) return null;

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-nav">
        <div className="container site-nav__inner">
          <Link to="/app" className="brand" aria-label="Family Gateway dashboard">
            <span className="brand-mark" aria-hidden="true" />
            Family Gateway
          </Link>
          <nav className="nav-links" aria-label="Dashboard">
            <NavLink className="nav-link" to="/app" end>
              Ledger
            </NavLink>
            <NavLink className="nav-link" to="/app/providers">
              Providers
            </NavLink>
            <NavLink className="nav-link" to="/app/tools">
              Coding tools
            </NavLink>
          </nav>
          <div className="nav-actions">
            <span className="small muted" data-testid="nav-user">
              {session.user.name}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={handleSignOut} disabled={signingOut}>
              {signingOut ? 'Signing out…' : 'Sign out'}
            </Button>
          </div>
        </div>
      </header>
      <main id="main" className="page app-main">
        <div className="container">
          <Outlet context={{ session: { ...session, user: session.user } } satisfies AppOutletContext} />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
