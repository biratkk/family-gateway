'use client';

import * as React from 'react';
import { Link, NavLink, useLocation } from '../lib/router.tsx';
import { ArrowLeft, ArrowRight, Menu, Search, X } from 'lucide-react';
import { Input } from './ui/input.tsx';
import {
  DOC_NAV_GROUPS,
  getDocNeighbors,
  getDocPage,
  searchDocs,
} from '../lib/docs.ts';
import '../styles/docs.css';

function focusMainContent(): void {
  document.getElementById('main')?.focus({ preventScroll: true });
}

function DocsSearch({ onNavigate }: { onNavigate?: () => void }) {
  const location = useLocation();
  const previousLocation = React.useRef(`${location.key}:${location.pathname}`);
  const [query, setQuery] = React.useState('');
  const results = React.useMemo(() => searchDocs(query), [query]);
  const trimmed = query.trim();

  React.useEffect(() => {
    const nextLocation = `${location.key}:${location.pathname}`;
    if (previousLocation.current === nextLocation) return;
    previousLocation.current = nextLocation;
    setQuery('');
  }, [location.key, location.pathname]);
  const statusText = trimmed
    ? results.length === 0
      ? `No page matches “${trimmed}”.`
      : `${results.length} ${results.length === 1 ? 'page matches' : 'pages match'} “${trimmed}”.`
    : '';

  return (
    <div className="docs-search" role="search">
      <label className="docs-search__label" htmlFor="docs-search">
        Search docs
      </label>
      <div className="docs-search__field">
        <Search className="docs-search__icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        <Input
          id="docs-search"
          type="search"
          className="docs-search__input"
          placeholder="Search docs"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              setQuery('');
            }
          }}
        />
      </div>
      <p
        className={trimmed ? 'docs-search__meta' : 'docs-search__meta sr-only'}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusText}
      </p>
      {trimmed && results.length > 0 ? (
        <div className="docs-search__results">
          <ul className="docs-search__list" aria-label="Matching documentation pages">
            {results.map((page) => (
              <li key={page.path}>
                <Link
                  className="docs-search__result"
                  to={page.path}
                  onClick={() => {
                    setQuery('');
                    onNavigate?.();
                    focusMainContent();
                  }}
                >
                  <span className="docs-search__result-title">{page.title}</span>
                  <span className="docs-search__result-summary">{page.summary}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function DocsPager() {
  const location = useLocation();
  const page = getDocPage(location.pathname);
  const { previous, next } = getDocNeighbors(page);
  if (!previous && !next) return null;

  return (
    <nav className="docs-pager" aria-label="Docs pages">
      {previous ? (
        <Link className="docs-pager__link" to={previous.path}>
          <span className="docs-pager__label">
            <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
            Previous
          </span>
          <span className="docs-pager__title">{previous.navLabel}</span>
        </Link>
      ) : null}
      {next ? (
        <Link className="docs-pager__link docs-pager__link--next" to={next.path}>
          <span className="docs-pager__label">
            Next
            <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <span className="docs-pager__title">{next.navLabel}</span>
        </Link>
      ) : null}
    </nav>
  );
}

export function DocsLayout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [navOpen, setNavOpen] = React.useState(false);
  const toggleRef = React.useRef<HTMLButtonElement | null>(null);
  const previousLocation = React.useRef(`${location.key}:${location.pathname}`);
  const page = getDocPage(location.pathname);

  React.useEffect(() => {
    const nextLocation = `${location.key}:${location.pathname}`;
    if (previousLocation.current === nextLocation) return;
    previousLocation.current = nextLocation;
    setNavOpen(false);
    if (location.hash) return;
    focusMainContent();
  }, [location.key, location.pathname, location.hash]);

  React.useEffect(() => {
    if (!navOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setNavOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [navOpen]);

  React.useEffect(() => {
    const nextTitle = !page
      ? 'Docs page not found · Family Gateway docs'
      : page.path === '/docs'
        ? 'Family Gateway docs'
        : `${page.title} · Family Gateway docs`;
    document.title = nextTitle;
    return () => {
      document.title = 'Family Gateway';
    };
  }, [page]);

  return (
    <div className="docs-page">
      <div className="container docs-container">
        <div className="docs-mobile-bar">
          <p className="docs-mobile-title">Documentation</p>
          <button
            ref={toggleRef}
            type="button"
            className="docs-menu-toggle"
            aria-expanded={navOpen}
            aria-controls="docs-nav"
            aria-label={navOpen ? 'Close docs menu' : 'Open docs menu'}
            onClick={() => setNavOpen((open) => !open)}
          >
            {navOpen ? (
              <X size={18} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{navOpen ? 'Close' : 'Menu'}</span>
          </button>
        </div>
        <div className="docs-layout">
          <aside id="docs-nav" className={`docs-sidebar${navOpen ? ' docs-sidebar--open' : ''}`}>
            <DocsSearch onNavigate={() => setNavOpen(false)} />
            <nav className="docs-nav" aria-label="Documentation">
              <div className="docs-nav__group">
                <NavLink
                  className="docs-nav__link"
                  to="/docs"
                  end
                  onClick={() => {
                    setNavOpen(false);
                    focusMainContent();
                  }}
                >
                  Overview
                </NavLink>
              </div>
              {DOC_NAV_GROUPS.map((group) => (
                <div className="docs-nav__group" key={group.label}>
                  <p className="docs-nav__label">{group.label}</p>
                  {group.pages.map((item) => (
                    <NavLink
                      className="docs-nav__link"
                      key={item.path}
                      to={item.path}
                      onClick={() => {
                        setNavOpen(false);
                        focusMainContent();
                      }}
                    >
                      {item.navLabel}
                    </NavLink>
                  ))}
                </div>
              ))}
            </nav>
          </aside>
          <div className="docs-main">
            {children}
            <DocsPager />
          </div>
        </div>
      </div>
    </div>
  );
}
