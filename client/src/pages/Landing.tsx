import { Fragment } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  Check,
  ClipboardCheck,
  KeyRound,
  LockKeyhole,
  MessageSquareOff,
  ShieldCheck,
  Unplug,
  UserCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { useTheme } from '../lib/theme.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import { WARN_BADGE_CLASS } from '../lib/ui.ts';
import '../styles/landing.css';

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

const HERO_LEDGER_NODES = [
  {
    icon: Users,
    title: 'Groups & invites',
    meta: 'Invite · revoke · remove',
  },
  {
    icon: KeyRound,
    title: 'Provider keys',
    meta: 'Anthropic · OpenAI · OpenRouter',
  },
  {
    icon: Activity,
    title: 'OpenRouter usage',
    meta: 'Spend & limits when reported',
  },
];

const PROVIDER_DOCS = [
  {
    name: 'Anthropic',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
  },
  {
    name: 'OpenAI',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    name: 'OpenRouter',
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
  },
];

type FeatureGlyphKind = 'group' | 'visibility' | 'keys' | 'usage';

const AVAILABLE_FEATURES: Array<{ title: string; body: string; glyph: FeatureGlyphKind }> = [
  {
    title: 'Private groups and invitations',
    body: 'Create a private group, invite by email, revoke unused links, and remove members at once.',
    glyph: 'group',
  },
  {
    title: 'Visibility stays private',
    body: 'Group content is visible to current members; only owners manage invitations and members.',
    glyph: 'visibility',
  },
  {
    title: 'Provider connections',
    body: 'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
    glyph: 'keys',
  },
  {
    title: 'OpenRouter usage',
    body: 'Read OpenRouter spend and limits when reported, with missing spend kept unknown instead of zero.',
    glyph: 'usage',
  },
];

const PLANNED_FLOW_STEPS: Array<{ icon: LucideIcon; title: string; body: string }> = [
  {
    icon: ShieldCheck,
    title: 'Check sharing readiness',
    body: 'See what each provider would need before any request is recorded.',
  },
  {
    icon: UserCheck,
    title: 'Recipient decides',
    body: 'When sharing is on, only the recipient can approve or decline — and they see how much they keep.',
  },
  {
    icon: LockKeyhole,
    title: 'Reserve once, atomically',
    body: 'Once a provider-supported sharing mechanism is verified, approval reserves the share once and a retry can never apply it twice.',
  },
  {
    icon: Unplug,
    title: 'Stop when the ground shifts',
    body: 'When calls are routed, leaving the group or disconnecting the provider stops new calls against the share.',
  },
];

const HOUSE_RULES: Array<{ icon: LucideIcon; title: string; body: string }> = [
  {
    icon: KeyRound,
    title: 'Credentials stay private',
    body: 'Provider keys are encrypted at rest; the full key is never returned to the browser, logged, or shown to other members — only a short hint and label are visible.',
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

function HeroLedgerIllustration() {
  return (
    <figure
      className="hero-ledger"
      data-illustration="hero-ledger"
      aria-label="Ledger preview: private groups and invitations, provider keys, and OpenRouter usage"
    >
      <div className="hero-ledger__sheet" aria-hidden="true">
        <div className="hero-ledger__head">
          <span className="hero-ledger__title">
            <span className="status-dot status-dot--accent" />
            Ledger preview
          </span>
          <span className="hero-ledger__chip">
            <LockKeyhole size={12} strokeWidth={1.75} aria-hidden="true" />
            Private group
          </span>
        </div>
        <div className="hero-ledger__flow">
          {HERO_LEDGER_NODES.map((node, index) => {
            const NodeIcon = node.icon;
            return (
              <Fragment key={node.title}>
                <div className="hero-ledger__node">
                  <div className="hero-ledger__node-head">
                    <span className="hero-ledger__node-icon" aria-hidden="true">
                      <NodeIcon size={16} strokeWidth={1.75} />
                    </span>
                    <span className="hero-ledger__node-title">{node.title}</span>
                  </div>
                  <span className="hero-ledger__node-meta">{node.meta}</span>
                </div>
                {index < HERO_LEDGER_NODES.length - 1 ? <span className="hero-ledger__beam" /> : null}
              </Fragment>
            );
          })}
        </div>
      </div>
    </figure>
  );
}

function FeatureGlyph({ kind }: { kind: FeatureGlyphKind }) {
  return (
    <svg
      className="feature-glyph"
      data-illustration="feature-glyph"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 96 64"
      fill="none"
    >
      <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        {kind === 'group' ? (
          <>
            <circle cx="16" cy="16" r="6" />
            <circle cx="16" cy="48" r="6" />
            <circle cx="38" cy="32" r="6" />
            <path d="M22 18 L32 28" />
            <path d="M22 46 L32 36" />
            <path d="M44 32 H56" />
            <rect x="56" y="14" width="34" height="36" rx="4" />
            <rect x="67" y="31" width="12" height="10" rx="2" className="illustration-accent" />
            <path d="M70 31 V27 A3 3 0 0 1 76 27 V31" className="illustration-accent" />
            <circle cx="73" cy="36" r="1.2" fill="var(--color-accent-strong)" stroke="none" />
          </>
        ) : null}
        {kind === 'visibility' ? (
          <>
            <path d="M48 6 L76 16 V32 C76 46 63 55 48 59 C33 55 20 46 20 32 V16 Z" />
            <circle cx="38" cy="27" r="4" />
            <circle cx="58" cy="27" r="4" />
            <circle cx="48" cy="42" r="4" className="illustration-accent" />
            <path d="M42 27 H54" />
            <path d="M40 30 L46 39" />
            <path d="M56 30 L50 39" />
          </>
        ) : null}
        {kind === 'keys' ? (
          <>
            <circle cx="18" cy="32" r="8" className="illustration-accent" />
            <path d="M26 32 H44" className="illustration-accent" />
            <path d="M36 32 V38 M42 32 V36" className="illustration-accent" />
            <path d="M44 32 H54" />
            <rect x="54" y="12" width="32" height="40" rx="4" />
            <circle cx="65" cy="22" r="2.5" />
            <circle cx="65" cy="32" r="2.5" />
            <circle cx="65" cy="42" r="2.5" />
            <path d="M72 22 H78 M72 32 H78 M72 42 H78" />
          </>
        ) : null}
        {kind === 'usage' ? (
          <>
            <rect x="18" y="8" width="60" height="48" rx="4" />
            <path d="M18 20 H78" />
            <path d="M28 30 H68 M28 48 H56" />
            <polyline points="28,40 38,40 44,31 52,45 60,37 68,37" className="illustration-accent" />
          </>
        ) : null}
      </g>
    </svg>
  );
}

function RulesIllustration() {
  return (
    <figure
      className="rules-illustration"
      data-illustration="rules-ledger"
      role="img"
      aria-label="Sealed ledger illustration: private keys, private content, and recorded decisions"
    >
      <svg viewBox="0 0 280 128" fill="none" aria-hidden="true" focusable="false">
        <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="24" y="12" width="232" height="104" rx="4" />
          <path d="M24 32 H256" />
          <path d="M44 22 H92" />
          <path d="M204 32 V116" />
          <path d="M62 46 H184 M62 73 H184 M62 100 H184" />
          <circle cx="44" cy="46" r="4" className="illustration-accent" />
          <path d="M48 46 H56 M52 46 V50" className="illustration-accent" />
          <rect x="39" y="67" width="12" height="10" rx="2" />
          <path d="M39 77 L51 67" />
          <path d="M39 98 L44 103 L53 93" />
          <circle cx="226" cy="74" r="16" className="illustration-accent" />
          <rect x="219" y="72" width="14" height="12" rx="2" className="illustration-accent" />
          <path d="M222 72 V68 A4 4 0 0 1 230 68 V72" className="illustration-accent" />
          <circle cx="226" cy="78" r="1.4" fill="var(--color-accent-strong)" stroke="none" />
        </g>
      </svg>
    </figure>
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
            <p className="hero-lede">
              A quiet ledger for private groups to connect provider keys and follow OpenRouter usage in one place.
            </p>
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
                <a href="#what-works-today">
                  See what works today
                  <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
                </a>
              </Button>
            </div>
            <p className="hero-availability">
              Private groups and OpenRouter usage today; allowance sharing is planned.
            </p>
            <HeroProviderLogos />
            <HeroLedgerIllustration />
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="how-it-works" aria-labelledby="how-title">
        <div className="container">
          <header className="landing-section__head landing-section__head--wide">
            <p className="flow-eyebrow">
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Planned
              </Badge>
            </p>
            <h2 className="doc-title landing-flow-title" id="how-title">
              A request is a promise, not a transfer
            </h2>
            <p className="doc-lede">
              How sharing could work — one request, one provider, one week, and nothing moves unless the recipient says
              yes and the provider allows it.
            </p>
          </header>
          <div className="stage stage--flow">
            <ol className="flow-diagram" data-illustration="planned-flow" aria-label="Planned sharing request flow">
              {PLANNED_FLOW_STEPS.map((step, index) => {
                const StepIcon = step.icon;
                return (
                  <li className="flow-step" key={step.title}>
                    <div className="flow-step__head">
                      <span className="flow-step__index" aria-hidden="true">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="flow-step__icon" aria-hidden="true">
                        <StepIcon size={18} strokeWidth={1.75} />
                      </span>
                    </div>
                    <h3 className="flow-step__title">{step.title}</h3>
                    <p className="flow-step__body">{step.body}</p>
                    {index < PLANNED_FLOW_STEPS.length - 1 ? (
                      <span className="flow-step__arrow" aria-hidden="true">
                        <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <p className="flow-docs">
              <Button asChild variant="link" className="h-auto px-0">
                <Link to="/docs/sharing">Sharing availability and details in Docs</Link>
              </Button>
            </p>
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="what-works-today" aria-labelledby="today-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="today-title">
              What works today
            </h2>
            <p className="doc-lede">Private groups, connected provider keys, and OpenRouter usage are ready to use.</p>
          </header>
          <div className="stage stage--today">
            <ul className="today-features" aria-label="Available features">
              {AVAILABLE_FEATURES.map((feature) => (
                <li className="today-feature" key={feature.title}>
                  <div className="today-feature__head">
                    <span className="today-feature__icon today-feature__icon--available" aria-hidden="true">
                      <Check size={18} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <h3 className="today-feature__title">{feature.title}</h3>
                  </div>
                  <div className="today-feature__main">
                    <p className="today-feature__body">{feature.body}</p>
                    <FeatureGlyph kind={feature.glyph} />
                  </div>
                </li>
              ))}
            </ul>
            <div className="today-docs">
              <p className="today-docs__availability">
                <Button asChild variant="link" className="h-auto px-0">
                  <Link to="/docs">Current availability and details in Docs</Link>
                </Button>
              </p>
              <ul className="provider-doc-links" aria-label="Provider documentation">
                {PROVIDER_DOCS.map((provider) => (
                  <li key={provider.name}>
                    <a
                      href={provider.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${provider.name} API documentation (opens in a new tab)`}
                    >
                      Read {provider.name} docs
                    </a>
                  </li>
                ))}
              </ul>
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
          <RulesIllustration />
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
