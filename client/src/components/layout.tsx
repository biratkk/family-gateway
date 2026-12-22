'use client';

import { Link, NavLink, useLocation } from '../lib/router.tsx';
import * as React from 'react';
import { Menu, X } from 'lucide-react';
import { Button } from './ui/button.tsx';
import { ThemeMenu, ThemeOptions } from './theme-switcher.tsx';
import { useSession } from '../lib/session.tsx';
import type { SessionResponse } from '../lib/types.ts';

const APP_LINKS = [
  { to: '/app', label: 'Overview', end: true },
  { to: '/app/providers', label: 'Providers', end: false },
  { to: '/docs', label: 'Docs', end: false },
];

function focusHashTarget(target: HTMLElement): void {
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}

function focusMainContent(options: { scroll?: boolean } = {}): void {
  const main = document.getElementById('main');
  if (!main) return;
  main.focus({ preventScroll: true });
  if (options.scroll) main.scrollIntoView({ block: 'start', behavior: 'instant' });
}

function scrollToTop(): void {
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
}

function runAfterLayout(work: () => void): () => void {
  let secondFrame = 0;
  const firstFrame = requestAnimationFrame(() => {
    secondFrame = requestAnimationFrame(work);
  });
  return () => {
    cancelAnimationFrame(firstFrame);
    cancelAnimationFrame(secondFrame);
  };
}

function isControlVisibleInViewport(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
}

function isNormalControlFocused(): boolean {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element === document.body || !element.isConnected) return false;
  const isControl = element.matches(
    'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="combobox"], [tabindex]:not([tabindex="-1"])',
  );
  if (!isControl) return false;
  const isHeaderOrContentControl = Boolean(element.closest('.site-nav') || element.closest('#main'));
  return isHeaderOrContentControl && isControlVisibleInViewport(element);
}

function SkipLink() {
  return (
    <a
      className="skip-link"
      href="#main"
      onClick={(event) => {
        event.preventDefault();
        focusMainContent({ scroll: true });
      }}
    >
      Skip to content
    </a>
  );
}

export function HashScroller() {
  const location = useLocation();
  const initialRender = React.useRef(true);

  React.useEffect(() => {
    const isInitialRender = initialRender.current;
    initialRender.current = false;
    const targetId = location.hash ? location.hash.slice(1) : '';
    const focusIntent = new URLSearchParams(location.search).get('focus');
    if (!targetId && focusIntent === 'create-family') return;
    if (!isInitialRender) {
      return runAfterLayout(() => {
        if (targetId) {
          const target = document.getElementById(targetId);
          if (target) {
            target.scrollIntoView({ block: 'start', behavior: 'instant' });
            focusHashTarget(target);
            return;
          }
        }
        scrollToTop();
      });
    }
    if (targetId) {
      const target = document.getElementById(targetId);
      if (target) {
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
        return;
      }
    }
    window.scrollTo(0, 0);
  }, [location.pathname, location.hash, location.key]);

  return null;
}

export function RouteFocus() {
  const location = useLocation();
  const previousLocation = React.useRef(location.key);

  React.useEffect(() => {
    if (previousLocation.current === location.key) return;
    previousLocation.current = location.key;
    if (location.hash) return;
    const focusIntent = new URLSearchParams(location.search).get('focus');
    if (focusIntent === 'create-family') return;
    return runAfterLayout(() => {
      scrollToTop();
      if (isNormalControlFocused()) return;
      focusMainContent();
    });
  }, [location.pathname, location.hash, location.key]);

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
  buttonRef,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      ref={buttonRef}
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

function useMenuDisclosure() {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const toggleRef = React.useRef<HTMLButtonElement | null>(null);
  const closeMenu = React.useCallback((restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) toggleRef.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!menuOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeMenu(true);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen, closeMenu]);

  return { menuOpen, setMenuOpen, closeMenu, toggleRef };
}

export function SiteHeader() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);
  const { menuOpen, setMenuOpen, closeMenu, toggleRef } = useMenuDisclosure();
  const location = useLocation();

  React.useEffect(() => {
    closeMenu(false);
  }, [location.pathname, location.hash, closeMenu]);

  function closeMobileMenu(): void {
    closeMenu(false);
    focusMainContent();
  }

  return (
    <header className="site-nav">
      <div className="container site-nav__inner">
        <Brand to="/" label="Family Gateway home" />
        <div className="nav-right">
          <nav className="nav-links" aria-label="Main">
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
            <div className="theme-menu">
              <ThemeMenu />
            </div>
            <MenuToggle
              open={menuOpen}
              onToggle={() => setMenuOpen((open) => !open)}
              controls="site-menu"
              buttonRef={toggleRef}
            />
          </div>
        </div>
      </div>
      {menuOpen ? (
        <div className="nav-sheet" id="site-menu">
          <nav className="container nav-sheet__inner" aria-label="Main menu">
            <NavLink className="nav-link" to="/docs" onClick={closeMobileMenu}>
              Docs
            </NavLink>
          </nav>
          <div className="container nav-sheet__theme">
            <ThemeOptions />
          </div>
        </div>
      ) : null}
    </header>
  );
}

export function SiteLayout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const frameRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const frame = frameRef.current;
    const nav = frame?.querySelector<HTMLElement>('.site-nav');
    if (!frame || !nav) return;
    const syncNavHeight = () => {
      frame.style.setProperty('--site-nav-height', `${nav.getBoundingClientRect().height}px`);
    };
    syncNavHeight();
    const observer = new ResizeObserver(syncNavHeight);
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);

  const isLanding = location.pathname === '/';
  return (
    <div className="app-frame" ref={frameRef}>
      <SkipLink />
      <SiteHeader />
      <main id="main" className={isLanding ? 'page page--landing' : 'page'} tabIndex={-1}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}

export function SiteFooter() {
  const location = useLocation();

  function focusCurrentPage(path: string, event: React.MouseEvent<HTMLAnchorElement>): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (path !== location.pathname || location.search || location.hash) return;
    event.preventDefault();
    scrollToTop();
    focusMainContent();
  }

  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <Brand to="/" label="Family Gateway home" />
            <p className="footer-note">
              Private groups, provider connections, and OpenRouter usage for your family. Sharing unused AI usage is
              planned but stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.
            </p>
          </div>
          <div>
            <p className="footer-col-title">Gateway</p>
            <ul className="footer-links">
              <li>
                <Link to="/" onClick={(event) => focusCurrentPage('/', event)}>Overview</Link>
              </li>
              <li>
                <Link to="/docs" onClick={(event) => focusCurrentPage('/docs', event)}>Docs</Link>
              </li>
              <li>
                <Link to="/signin" onClick={(event) => focusCurrentPage('/signin', event)}>Sign in</Link>
              </li>
              <li>
                <Link to="/app" onClick={(event) => focusCurrentPage('/app', event)}>Dashboard</Link>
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
      </div>
    </footer>
  );
}

export interface AppOutletContext {
  session: SessionResponse & { user: NonNullable<SessionResponse['user']> };
}

const AppOutletContextValue = React.createContext<AppOutletContext | null>(null);

export function useAppOutletContext(): AppOutletContext {
  const value = React.useContext(AppOutletContextValue);
  if (!value) throw new Error('useAppOutletContext must be used inside AppLayout.');
  return value;
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const { session, signOut } = useSession();
  const [signingOut, setSigningOut] = React.useState(false);
  const { menuOpen, setMenuOpen, closeMenu, toggleRef } = useMenuDisclosure();
  const location = useLocation();

  React.useEffect(() => {
    closeMenu(false);
  }, [location.pathname, closeMenu]);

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
      <SkipLink />
      <header className="site-nav">
        <div className="container site-nav__inner">
          <Brand to="/app" label="Family Gateway dashboard" />
          <div className="nav-right">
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
              <div className="theme-menu">
                <ThemeMenu />
              </div>
              <MenuToggle
                open={menuOpen}
                onToggle={() => setMenuOpen((open) => !open)}
                controls="app-menu"
                buttonRef={toggleRef}
              />
            </div>
          </div>
        </div>
        {menuOpen ? (
          <div className="nav-sheet" id="app-menu">
            <nav className="container nav-sheet__inner" aria-label="Dashboard menu">
              {APP_LINKS.map((link) => (
                <NavLink
                  key={link.to}
                  className="nav-link"
                  to={link.to}
                  end={link.end}
                  onClick={() => {
                    closeMenu(false);
                    focusMainContent();
                  }}
                >
                  {link.label}
                </NavLink>
              ))}
              <div className="nav-sheet__theme">
                <ThemeOptions />
              </div>
              <span className="nav-sheet__user">Signed in as {session.user.name}</span>
            </nav>
          </div>
        ) : null}
      </header>
      <main id="main" className="page app-main" tabIndex={-1}>
        <div className="container">
          <AppOutletContextValue.Provider value={{ session: { ...session, user: session.user } }}>{children}</AppOutletContextValue.Provider>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
