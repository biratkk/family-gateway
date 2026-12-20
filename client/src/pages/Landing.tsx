import { ArrowDown, ArrowRight, Check, ClipboardCheck, KeyRound, MessageSquareOff, Minus, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { useTheme } from '../lib/theme.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import { WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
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

const HERO_PROVIDERS = [
  {
    name: 'Anthropic',
    lightSrc: '/brand/providers/anthropic-symbol-slate.svg',
    darkSrc: '/brand/providers/anthropic-symbol-ivory.svg',
    logoClass: 'hero-provider__logo--anthropic',
  },
  {
    name: 'OpenAI',
    lightSrc: '/brand/providers/openai-blossom-black.svg',
    darkSrc: '/brand/providers/openai-blossom-white.svg',
    logoClass: 'hero-provider__logo--openai',
  },
];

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

const TODAY_ROWS: Array<{
  title: string;
  status: string;
  variant: BadgeVariant;
  className?: string;
  available: boolean;
  body: string;
}> = [
  {
    title: 'Sign in with Google',
    status: 'Available',
    variant: 'default',
    available: true,
    body: 'Sign in once with Google and return to the same private account every time.',
  },
  {
    title: 'Private groups and invitations',
    status: 'Available',
    variant: 'default',
    available: true,
    body: 'Invite by email, revoke unused links, and remove members at once — only current members who sent or received a request can see it.',
  },
  {
    title: 'Provider connections',
    status: 'Partial',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    available: false,
    body: 'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
  },
  {
    title: 'Usage tracking',
    status: 'OpenRouter only',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    available: false,
    body: 'OpenRouter spend and limits are read when reported, while missing spend stays unknown instead of becoming zero.',
  },
  {
    title: 'Allowance requests and sharing',
    status: 'Gated',
    variant: 'destructive',
    available: false,
    body: 'Requesting or approving another member’s allowance is blocked while sharing stays gated.',
  },
  {
    title: 'Coding tool connections',
    status: 'Opt-in pilot',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    available: false,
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

const HOUSE_RULES: Array<{ icon: LucideIcon; title: string; body: string }> = [
  {
    icon: KeyRound,
    title: 'Credentials stay private',
    body: 'Provider keys are encrypted at rest and never returned to the browser, logged, or shown to other members.',
  },
  {
    icon: MessageSquareOff,
    title: 'Prompts and responses stay out of the ledger',
    body: 'Family Gateway records usage amounts, not the content of your work.',
  },
  {
    icon: ClipboardCheck,
    title: 'Decisions are recorded',
    body: 'Every request you decline or cancel records who decided and when.',
  },
];

function HeroProviderLogos() {
  const { resolvedTheme } = useTheme();

  return (
    <ul className="hero-providers" aria-label="Providers shown">
      {HERO_PROVIDERS.map((provider) => (
        <li key={provider.name}>
          <span className="hero-provider">
            <img
              className={`hero-provider__logo ${provider.logoClass}`}
              src={resolvedTheme === 'dark' ? provider.darkSrc : provider.lightSrc}
              alt={provider.name}
              width={provider.name === 'OpenAI' ? 64 : 46}
              height={provider.name === 'OpenAI' ? 64 : 32}
              decoding="async"
            />
          </span>
        </li>
      ))}
    </ul>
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
            <HeroProviderLogos />
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="how-it-works" aria-labelledby="how-title">
        <div className="container">
          <header className="landing-section__head landing-section__head--wide">
            <h2 className="doc-title landing-flow-title" id="how-title">
              A request is a promise, not a transfer
            </h2>
            <p className="doc-lede">
              One request, one provider, one week — and nothing moves unless the recipient says yes and the provider
              allows it.
            </p>
          </header>
          <div className="stage stage--flow">
            <div className="flow-status">
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Illustrative future flow
              </Badge>
              <Alert className={WARN_ALERT_CLASS} role="status">
                <span className="block font-semibold">Sharing is not switched on.</span>
                This is an illustrative future flow only: Family Gateway has no verified provider-supported
                member-sharing mechanism yet, so there is no request form and no balance changes.
              </Alert>
            </div>
            <ol className="flow-diagram" aria-label="Illustrative request flow">
              {FLOW_STEPS.map((step, index) => (
                <li className="flow-step" key={step.title}>
                  <span className="flow-step__index" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <h3 className="flow-step__title">{step.title}</h3>
                  <p className="flow-step__body">{step.body}</p>
                  {index < FLOW_STEPS.length - 1 ? (
                    <span className="flow-step__arrow" aria-hidden="true">
                      <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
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
              What works today
            </h2>
          </header>
          <div className="stage stage--today">
            <ul className="today-features" aria-label="Current capabilities">
              {TODAY_ROWS.map((row) => (
                <li className="today-feature" data-available={row.available} key={row.title}>
                  <span
                    className={`today-feature__icon${row.available ? ' today-feature__icon--available' : ''}`}
                    aria-hidden="true"
                  >
                    {row.available ? (
                      <Check size={18} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Minus size={18} strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </span>
                  <div className="today-feature__content">
                    <div className="today-feature__head">
                      <h3 className="today-feature__title">{row.title}</h3>
                      <Badge variant={row.variant} className={row.className}>
                        {row.status}
                      </Badge>
                    </div>
                    <p className="today-feature__body">{row.body}</p>
                  </div>
                </li>
              ))}
            </ul>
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
              {HOUSE_RULES.map((rule) => {
                const RuleIcon = rule.icon;
                return (
                  <li className="landing-rule" key={rule.title}>
                    <span className="landing-rule__icon" aria-hidden="true">
                      <RuleIcon size={18} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <div>
                      <h3 className="landing-rule__title">{rule.title}</h3>
                      <p>{rule.body}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
