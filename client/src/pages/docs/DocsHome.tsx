import { Link } from 'react-router-dom';
import { Badge } from '../../components/ui/badge.tsx';
import { Button } from '../../components/ui/button.tsx';
import { DocsArticle, DocsCallout, DocsLinkCard, DocsSection } from '../../components/docs-ui.tsx';
import { useSession } from '../../lib/session.tsx';
import { WARN_BADGE_CLASS } from '../../lib/ui.ts';

const START_LINKS = [
  {
    to: '/docs/getting-started',
    title: 'Getting started',
    body: 'Set up your account, create a group, and connect your first provider key.',
  },
  {
    to: '/docs/google-sign-in',
    title: 'Google sign in',
    body: 'What Google OpenID Connect sign-in asks for and how sign-out works.',
  },
  {
    to: '/docs/groups-and-invites',
    title: 'Groups and invites',
    body: 'Private groups, single-use email invitations, and managing members.',
  },
  {
    to: '/docs/providers',
    title: 'Provider connections',
    body: 'What Anthropic, OpenAI, and OpenRouter support today, and how tracking works.',
  },
  {
    to: '/docs/coding-tools',
    title: 'Coding tools',
    body: 'The disabled-by-default OpenCode pilot, and why T3Code and Pi are unavailable.',
  },
  {
    to: '/docs/sharing',
    title: 'Sharing availability',
    body: 'Why allowance sharing is off in Family Gateway and what stays blocked.',
  },
  {
    to: '/docs/troubleshooting',
    title: 'Troubleshooting',
    body: 'Plain fixes for sign-in, invitation, provider key, and coding-tool problems.',
  },
  {
    to: '/docs/privacy-and-security',
    title: 'Privacy and security',
    body: 'Key encryption, group visibility, usage records, and retention limits.',
  },
];

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

const STATUS_ROWS: Array<{
  title: string;
  badges: Array<{ label: string; variant: BadgeVariant; className?: string }>;
  body: string;
}> = [
  {
    title: 'Google sign-in',
    badges: [{ label: 'Available', variant: 'default' }],
    body: 'Sign in with Google using OpenID Connect. Your first sign-in creates your Family Gateway account, and later sign-ins return to the same account.',
  },
  {
    title: 'Private groups and invitations',
    badges: [{ label: 'Available', variant: 'default' }],
    body: 'Create a private group, invite people by email with a single-use link, accept with the matching Google account, and manage membership.',
  },
  {
    title: 'Provider connections',
    badges: [{ label: 'Partial', variant: 'outline', className: WARN_BADGE_CLASS }],
    body: 'Verify and store Anthropic, OpenAI, or OpenRouter API keys encrypted at rest. Keys are owner-only and can be disconnected at any time.',
  },
  {
    title: 'Usage tracking',
    badges: [{ label: 'OpenRouter only', variant: 'outline', className: WARN_BADGE_CLASS }],
    body: 'OpenRouter spend and key limits are shown when OpenRouter reports them. Anthropic and OpenAI usage tracking is not available yet.',
  },
  {
    title: 'Allowance sharing',
    badges: [{ label: 'Gated', variant: 'destructive' }],
    body: 'Sharing, approval, reservation, and balance transfers are gated off in Family Gateway for every launch provider. No request can be created and no balance changes.',
  },
  {
    title: 'Coding tools',
    badges: [{ label: 'Opt-in pilot', variant: 'outline', className: WARN_BADGE_CLASS }],
    body: 'The OpenCode pilot is disabled by default, experimental, opt-in on SQLite, and unavailable on PostgreSQL. It does not share allowances. T3Code and Pi are not available.',
  },
];

export function DocsHomePage() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <DocsArticle
      title="Family Gateway docs"
      lede="How to sign in, create a private group, connect AI providers, and see what Family Gateway honestly supports today."
    >
      <DocsSection id="start-here" title="Start here">
        <p>
          Family Gateway is a private allowance workspace for a group. Today members can sign in, manage private groups,
          verify provider API keys, and view OpenRouter usage when the provider reports it. Allowance sharing stays
          switched off.
        </p>
        <div className="btn-row">
          <Button asChild>
            <Link to="/docs/getting-started">Start with setup</Link>
          </Button>
          {authenticated ? (
            <Button asChild variant="secondary">
              <Link to="/app">Open overview</Link>
            </Button>
          ) : (
            <Button asChild variant="secondary">
              <Link to="/signin">Sign in</Link>
            </Button>
          )}
        </div>
        <div className="docs-link-grid">
          {START_LINKS.map((item) => (
            <DocsLinkCard key={item.to} to={item.to} title={item.title}>
              {item.body}
            </DocsLinkCard>
          ))}
        </div>
      </DocsSection>

      <DocsSection id="what-works-today" title="What works today">
        <p>
          Every status below matches the product today. Nothing is switched on before Family Gateway verifies a
          provider-supported member-sharing mechanism.
        </p>
        <ul className="docs-status-list">
          {STATUS_ROWS.map((row) => (
            <li className="docs-status-row" key={row.title}>
              <div className="docs-status-row__head">
                <h3 className="docs-status-row__title">{row.title}</h3>
                {row.badges.map((badge) => (
                  <Badge key={badge.label} variant={badge.variant} className={badge.className}>
                    {badge.label}
                  </Badge>
                ))}
              </div>
              <p className="docs-status-row__body">{row.body}</p>
            </li>
          ))}
        </ul>
      </DocsSection>

      <DocsSection id="current-limits" title="Current limits">
        <DocsCallout tone="warn" title="Sharing is off for now.">
          Family Gateway has no verified provider-approved allowance-sharing mechanism for any launch provider. Family
          Gateway never pools subscription logins, never treats a subscription as transferable, and never falls back to
          spending without consent.
        </DocsCallout>
        <ul className="docs-list">
          <li>
            Requesting or approving another member’s allowance is blocked. The API refuses request creation with{' '}
            <code>409 sharing_unsupported</code> and nothing is recorded or transferred.
          </li>
          <li>
            The OpenCode pilot uses only your own active OpenRouter connection. It is disabled by default, requires an
            operator opt-in on SQLite, and fails closed on PostgreSQL. T3Code and Pi have no integration.
          </li>
          <li>
            Anthropic and OpenAI keys are verified only. Their usage and limits are not read, and nothing is shown as a
            balance for those providers.
          </li>
          <li>
            There is no admin console, billing reconciliation, or background job worker. Request and invitation expiry
            are evaluated when records are read or acted on.
          </li>
        </ul>
        <p>
          Read <Link to="/docs/sharing">sharing availability</Link>,{' '}
          <Link to="/docs/providers">provider connections</Link>, and{' '}
          <Link to="/docs/coding-tools">coding tools</Link> for the exact limits.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}
