'use client';

import type * as React from 'react';
import { Link } from '../lib/router.tsx';
import { ArrowRight } from 'lucide-react';
import { Alert } from './ui/alert.tsx';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS } from '../lib/ui.ts';

type CalloutTone = 'neutral' | 'warn' | 'accent' | 'danger';

const CALLOUT_CLASS: Record<CalloutTone, string> = {
  neutral: '',
  warn: WARN_ALERT_CLASS,
  accent: ACCENT_ALERT_CLASS,
  danger: 'alert--destructive',
};

export function DocsArticle({
  title,
  lede,
  eyebrow = 'Family Gateway docs',
  children,
}: {
  title: string;
  lede: string;
  eyebrow?: string;
  children: React.ReactNode;
}) {
  return (
    <article className="docs-article">
      <header className="docs-article__head">
        <p className="docs-eyebrow">{eyebrow}</p>
        <h1 className="docs-title">{title}</h1>
        <p className="docs-lede">{lede}</p>
      </header>
      <div className="docs-sections">{children}</div>
    </article>
  );
}

export function DocsSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="docs-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export function DocsCallout({
  tone = 'neutral',
  title,
  children,
}: {
  tone?: CalloutTone;
  title?: string;
  children: React.ReactNode;
}) {
  const className = ['docs-callout', CALLOUT_CLASS[tone]].filter(Boolean).join(' ');
  return (
    <Alert className={className} role="note" variant={tone === 'danger' ? 'destructive' : 'default'}>
      {title ? <span className="docs-callout__title">{title}</span> : null}
      {children}
    </Alert>
  );
}

export function DocsLinkCard({
  to,
  title,
  children,
}: {
  to: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Link className="docs-link-card" to={to}>
      <span className="docs-link-card__title">
        {title}
        <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
      </span>
      <span className="docs-link-card__body">{children}</span>
    </Link>
  );
}

export function DocsCodeBlock({ children }: { children: string }) {
  return (
    <pre className="docs-code">
      <code>{children}</code>
    </pre>
  );
}
