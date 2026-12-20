import { ArrowDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
import '../styles/landing.css';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

interface ProviderLedgerRow {
  name: string;
  sharing: string;
  sharingVariant: BadgeVariant;
  sharingClass?: string;
  tracking: string;
  trackingVariant: BadgeVariant;
  summary: string;
  docsUrl: string;
}

const PROVIDER_LEDGER: ProviderLedgerRow[] = [
  {
    name: 'Anthropic',
    sharing: 'Sharing not supported',
    sharingVariant: 'destructive',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'secondary',
    summary: 'Anthropic subscriptions stay with their owner — Family Gateway never pools subscription logins.',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
  },
  {
    name: 'OpenAI',
    sharing: 'Sharing not supported',
    sharingVariant: 'destructive',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'secondary',
    summary: 'OpenAI subscriptions stay with their owner — Family Gateway never pools subscription logins.',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    name: 'OpenRouter',
    sharing: 'Sharing not verified',
    sharingVariant: 'outline',
    sharingClass: WARN_BADGE_CLASS,
    tracking: 'Usage tracking only',
    trackingVariant: 'default',
    summary: 'OpenRouter reports spend and key limits when it can, labels estimated resets and calculated remaining amounts, keeps missing spend unknown instead of zero, and keeps sharing off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
  },
];

const TODAY_ROWS: Array<{ title: string; status: string; variant: BadgeVariant; className?: string; body: string }> = [
  {
    title: 'Sign in with Google',
    status: 'Available',
    variant: 'default',
    body: 'Sign in once with Google and return to the same private account every time.',
  },
  {
    title: 'Private groups and invitations',
    status: 'Available',
    variant: 'default',
    body: 'Invite by email, revoke unused links, and remove members at once — only current members who sent or received a request can see it.',
  },
  {
    title: 'Provider connections',
    status: 'Partial',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    body: 'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
  },
  {
    title: 'Usage tracking',
    status: 'OpenRouter only',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    body: 'OpenRouter spend and limits are read when reported, while missing spend stays unknown instead of becoming zero.',
  },
  {
    title: 'Allowance requests and sharing',
    status: 'Gated',
    variant: 'destructive',
    body: 'Requesting or approving another member’s allowance is blocked while sharing stays gated.',
  },
  {
    title: 'Coding tool connections',
    status: 'Opt-in pilot',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    body: 'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, while T3Code and Pi stay unavailable.',
  },
];

const FLOW_STEPS = [
  {
    title: 'Check sharing readiness',
    body: 'See why each provider is blocked, with no request recorded while sharing stays off.',
  },
  {
    title: 'Recipient decides',
    body: 'When sharing is on, only the recipient can approve or decline — and they see how much they keep.',
  },
  {
    title: 'Reserve once, atomically',
    body: 'Once Family Gateway verifies a provider-supported member-sharing mechanism, approval reserves the share once and a retry can never apply it twice.',
  },
  {
    title: 'Stop when the ground shifts',
    body: 'When calls are routed, leaving the group or disconnecting the provider stops new calls against the share.',
  },
];

const HOUSE_RULES = [
  {
    title: 'Credentials stay private',
    body: 'Provider keys are encrypted at rest and never returned to the browser, logged, or shown to other members.',
  },
  {
    title: 'Prompts and responses stay out of the ledger',
    body: 'Family Gateway records usage amounts, not the content of your work.',
  },
  {
    title: 'Decisions are recorded',
    body: 'Every request you decline or cancel records who decided and when.',
  },
];

const PREVIEW_TILES = [
  {
    kicker: 'Provider',
    title: 'Anthropic',
    meta: 'Sharing not supported',
    detail: 'Usage tracking not available yet',
    dot: 'status-dot--danger',
    tone: 'plain' as const,
  },
  {
    kicker: 'Provider',
    title: 'OpenAI',
    meta: 'Sharing not supported',
    detail: 'Usage tracking not available yet',
    dot: 'status-dot--danger',
    tone: 'plain' as const,
  },
  {
    kicker: 'Provider',
    title: 'OpenRouter',
    meta: 'Sharing not verified',
    detail: 'Usage tracking only',
    dot: 'status-dot--warn',
    tone: 'accent' as const,
  },
  {
    kicker: 'Step 01',
    title: 'Request',
    meta: 'Ask for a percentage of the current weekly window',
    tone: 'plain' as const,
  },
  {
    kicker: 'Step 02',
    title: 'Recipient decides',
    meta: 'They approve with a clear view of what they keep',
    tone: 'plain' as const,
  },
  {
    kicker: 'Step 03',
    title: 'Reserve once',
    meta: 'Approval reserves the share once, so retries never double it',
    tone: 'plain' as const,
  },
];

function ReadinessPreview() {
  return (
    <aside className="preview-panel" aria-label="Sharing readiness preview">
      <ul className="specimen-grid">
        {PREVIEW_TILES.map((tile) => (
          <li
            className={`specimen-tile${tile.tone === 'accent' ? ' specimen-tile--accent' : ''}`}
            key={tile.kicker + tile.title}
          >
            <span className="specimen-tile__kicker">{tile.kicker}</span>
            <span className="specimen-tile__title">{tile.title}</span>
            <span className="specimen-tile__meta">
              {tile.dot ? <span className={`status-dot ${tile.dot}`} aria-hidden="true" /> : null}
              {tile.meta}
            </span>
            {tile.detail ? <span className="specimen-tile__detail">{tile.detail}</span> : null}
          </li>
        ))}
      </ul>
    </aside>
  );
}

export function LandingPage() {
  useDocumentTitle('Private AI allowance ledger');
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <div className="landing-page">
      <section className="hero">
        <div className="container">
          <div className="landing-hero-layout">
            <div className="landing-hero">
              <p className="hero-eyebrow">Private AI allowance ledger</p>
              <h1 className="hero-title">Share the AI usage you don’t need</h1>
              <p className="hero-lede">A quiet ledger for the AI allowance your household or group can honestly share.</p>
              <div className="hero-actions">
                {authenticated ? (
                  <Button asChild size="lg">
                    <Link to="/app">Open your ledger</Link>
                  </Button>
                ) : (
                  <Button asChild size="lg">
                    <Link to="/signin">Sign in to start a group</Link>
                  </Button>
                )}
                <Button asChild variant="secondary" size="lg">
                  <a href="#provider-status">
                    Read the provider ledger
                    <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                </Button>
              </div>
              <div className="hero-foot">
                <Badge variant="outline" className={WARN_BADGE_CLASS}>
                  Sharing is gated
                </Badge>
                <span>Family Gateway has no verified provider-supported member-sharing mechanism yet.</span>
              </div>
            </div>
            <ReadinessPreview />
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="how-it-works" aria-labelledby="how-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="how-title">
              A request is a promise, not a transfer
            </h2>
          </header>
          <div className="stage">
            <div className="stage-panel">
              <div className="stage-panel__bar">
                <div>
                  <p className="stage-panel__kicker">Request flow</p>
                  <p className="stage-panel__title">How a request would work</p>
                </div>
                <span className="preview-chip">Read-only</span>
              </div>
              <div className="doc-grid doc-grid--asym landing-work-grid">
                <div className="prose">
                  <p className="landing-summary">
                    One request, one provider, one week — and nothing moves unless the recipient says yes and the
                    provider allows it.
                  </p>
                  <Alert className={WARN_ALERT_CLASS} role="status">
                    <span className="block font-semibold">Sharing is not switched on.</span>
                    Family Gateway has no verified provider-supported member-sharing mechanism for Anthropic, OpenAI, or
                    OpenRouter, so there is no request form and no balance changes.
                  </Alert>
                </div>
                <ol className="steps">
                  {FLOW_STEPS.map((step) => (
                    <li key={step.title}>
                      <div>
                        <h3>{step.title}</h3>
                        <p>{step.body}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="provider-status" aria-labelledby="provider-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="provider-title">
              What each provider supports in Family Gateway
            </h2>
            <p className="doc-lede">Every connection carries its own honest label, never a hopeful guess.</p>
          </header>
          <div className="stage stage--providers">
            <div className="landing-provider-grid">
              {PROVIDER_LEDGER.map((provider) => (
                <article className="landing-provider" key={provider.name}>
                  <div className="landing-provider__head">
                    <h3 className="landing-provider__name">{provider.name}</h3>
                    <div className="landing-provider__badges">
                      <Badge variant={provider.sharingVariant} className={provider.sharingClass}>
                        {provider.sharing}
                      </Badge>
                      <Badge variant={provider.trackingVariant}>{provider.tracking}</Badge>
                    </div>
                  </div>
                  <p>{provider.summary}</p>
                  <p className="landing-provider__docs">
                    <Button asChild variant="link" className="h-auto justify-start px-0">
                      <a
                        href={provider.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${provider.name} API documentation (opens in a new tab)`}
                      >
                        Read {provider.name} docs
                      </a>
                    </Button>
                  </p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="what-works-today" aria-labelledby="today-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="today-title">
              What works today, plainly
            </h2>
            <p className="doc-lede">Here is what runs today, and what stays off until Family Gateway verifies member sharing.</p>
          </header>
          <div className="stage stage--today">
            <div className="today-grid">
              {TODAY_ROWS.map((row) => (
                <article className="today-card" key={row.title}>
                  <div className="today-card__head">
                    <h3 className="today-card__title">{row.title}</h3>
                    <Badge variant={row.variant} className={row.className}>
                      {row.status}
                    </Badge>
                  </div>
                  <p className="today-card__body">{row.body}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="house-rules" aria-labelledby="rules-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="rules-title">
              House rules
            </h2>
            <p className="doc-lede">A few plain promises keep every member’s keys and work private.</p>
          </header>
          <div className="landing-rules">
            <ul className="landing-rules__list">
              {HOUSE_RULES.map((rule) => (
                <li className="landing-rule" key={rule.title}>
                  <h3 className="landing-rule__title">{rule.title}</h3>
                  <p>{rule.body}</p>
                </li>
              ))}
            </ul>
            <div className="stage landing-rules__stage">
              <div className="stage-panel landing-closing">
                <Alert className={ACCENT_ALERT_CLASS} role="status">
                  <span className="block font-semibold">Start where the ground is solid.</span>
                  Sign in, start a private group, and connect a provider to see what usage can honestly be tracked —
                  sharing turns on only after Family Gateway verifies a provider-supported member-sharing mechanism.
                </Alert>
                <div className="btn-row">
                  {authenticated ? (
                    <Button asChild size="lg">
                      <Link to="/app">Open your ledger</Link>
                    </Button>
                  ) : (
                    <Button asChild size="lg">
                      <Link to="/signin">Sign in</Link>
                    </Button>
                  )}
                  <Button asChild variant="secondary" size="lg">
                    <Link to="/#provider-status">Compare providers</Link>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
