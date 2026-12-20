import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import * as React from 'react';
import { Menu, X } from 'lucide-react';
import { Button } from './ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import type { SessionResponse } from '../lib/types.ts';

const APP_LINKS = [
  { to: '/app', label: 'Ledger', end: true },
  { to: '/app/providers', label: 'Providers', end: false },
  { to: '/app/tools', label: 'Coding tools', end: false },
  { to: '/docs', label: 'Docs', end: false },
];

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

function Brand({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="brand" aria-label={label}>
      <img
        className="brand-mark"
        src="/brand/family-gateway-mark.png"
        alt=""
        width={512}
        height={512}
        decoding="async"
      />
      <span className="brand-wordmark">Family Gateway</span>
    </Link>
  );
}

function MenuToggle({
  open,
  onToggle,
  controls,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
}) {
  return (
    <button
      type="button"
      className="menu-toggle"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={open ? 'Close menu' : 'Open menu'}
      onClick={onToggle}
    >
      {open ? <X size={18} strokeWidth={1.75} aria-hidden="true" /> : <Menu size={18} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
}

export function SiteHeader() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const location = useLocation();

  React.useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.hash]);

  function closeMobileMenu(): void {
    setMenuOpen(false);
    document.getElementById('main')?.focus({ preventScroll: true });
  }

  return (
    <header className="site-nav">
      <div className="container site-nav__inner">
        <Brand to="/" label="Family Gateway home" />
        <nav className="nav-links" aria-label="Main">
          <Link className="nav-link" to="/#how-it-works">
            How it works
          </Link>
          <Link className="nav-link" to="/#provider-status">
            Provider status
          </Link>
          <NavLink className="nav-link" to="/docs">
            Docs
          </NavLink>
        </nav>
        <div className="nav-actions">
          {authenticated ? (
            <Link className="nav-cta" to="/app">
              Open dashboard
            </Link>
          ) : (
            <Link className="nav-cta" to="/signin">
              Sign in
            </Link>
          )}
          <MenuToggle open={menuOpen} onToggle={() => setMenuOpen((open) => !open)} controls="site-menu" />
        </div>
      </div>
      {menuOpen ? (
        <div className="nav-sheet" id="site-menu">
          <nav className="container nav-sheet__inner" aria-label="Main menu">
            <Link className="nav-link" to="/#how-it-works" onClick={closeMobileMenu}>
              How it works
            </Link>
            <Link className="nav-link" to="/#provider-status" onClick={closeMobileMenu}>
              Provider status
            </Link>
            <NavLink className="nav-link" to="/docs" onClick={closeMobileMenu}>
              Docs
            </NavLink>
          </nav>
        </div>
      ) : null}
    </header>
  );
}

export function SiteLayout() {
  return (
    <div className="app-frame">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="page" tabIndex={-1}>
        <Outlet />
      </main>
      <SiteFooter />
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <Brand to="/" label="Family Gateway home" />
            <p className="footer-note">
              A private ledger for sharing AI usage allowances inside a group. Sharing stays off in Family Gateway until
              a verified provider-supported member-sharing mechanism exists.
            </p>
          </div>
          <div>
            <p className="footer-col-title">Gateway</p>
            <ul className="footer-links">
              <li>
                <Link to="/">Overview</Link>
              </li>
              <li>
                <Link to="/docs">Docs</Link>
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
  const [menuOpen, setMenuOpen] = React.useState(false);
  const location = useLocation();

  React.useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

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
    <div className="app-frame">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-nav">
        <div className="container site-nav__inner">
          <Brand to="/app" label="Family Gateway dashboard" />
          <nav className="nav-links" aria-label="Dashboard">
            {APP_LINKS.map((link) => (
              <NavLink key={link.to} className="nav-link" to={link.to} end={link.end}>
                {link.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-actions">
            <span className="nav-user" data-testid="nav-user">
              {session.user.name}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={handleSignOut} disabled={signingOut}>
              {signingOut ? 'Signing out…' : 'Sign out'}
            </Button>
            <MenuToggle open={menuOpen} onToggle={() => setMenuOpen((open) => !open)} controls="app-menu" />
          </div>
        </div>
        {menuOpen ? (
          <div className="nav-sheet" id="app-menu">
            <nav className="container nav-sheet__inner" aria-label="Dashboard menu">
              {APP_LINKS.map((link) => (
                <NavLink key={link.to} className="nav-link" to={link.to} end={link.end}>
                  {link.label}
                </NavLink>
              ))}
              <span className="nav-sheet__user">Signed in as {session.user.name}</span>
            </nav>
          </div>
        ) : null}
      </header>
      <main id="main" className="page app-main">
        <div className="container">
          <Outlet context={{ session: { ...session, user: session.user } } satisfies AppOutletContext} />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
