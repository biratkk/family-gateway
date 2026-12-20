import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

interface ProviderLedgerRow {
  name: string;
  sharing: string;
  sharingVariant: BadgeVariant;
  sharingClass?: string;
  tracking: string;
  trackingVariant: BadgeVariant;
  paragraphs: string[];
  docsUrl: string;
}

const PROVIDER_LEDGER: ProviderLedgerRow[] = [
  {
    name: 'Anthropic',
    sharing: 'Sharing not supported',
    sharingVariant: 'destructive',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'secondary',
    paragraphs: [
      'Claude Pro and Max subscriptions cannot be shared between accounts, and Anthropic does not offer delegated usage from one account to another. Family Gateway never pools subscription logins.',
      'You can verify an Anthropic API key and keep it encrypted at rest. Family Gateway does not read Anthropic usage or limits yet, so nothing is presented as a balance.',
    ],
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
  },
  {
    name: 'OpenAI',
    sharing: 'Sharing not supported',
    sharingVariant: 'destructive',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'secondary',
    paragraphs: [
      'ChatGPT subscriptions cannot be shared between accounts, and OpenAI does not offer delegated usage between accounts. Family Gateway never pools subscription logins.',
      'You can verify an OpenAI API key and keep it encrypted at rest. Family Gateway does not read OpenAI usage or limits yet, so nothing is presented as a balance.',
    ],
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    name: 'OpenRouter',
    sharing: 'Sharing not verified',
    sharingVariant: 'outline',
    sharingClass: WARN_BADGE_CLASS,
    tracking: 'Usage tracking only',
    trackingVariant: 'default',
    paragraphs: [
      'OpenRouter has not been verified as allowing one member’s allowance to be transferred to another member, so sharing stays off. Family Gateway will not spend from a connected key on anyone else’s behalf.',
      'Family Gateway reads spend and any key limit from OpenRouter’s own key endpoint. When OpenRouter reports a key limit, it is shown with a reset time estimated from the key’s reset cadence and labelled as an estimate. If OpenRouter omits the remaining balance, any remaining amount is calculated from the reported limit minus reported spend and labelled as calculated. Missing spend stays unknown instead of becoming zero, and when OpenRouter reports no limit, the remaining balance stays unknown.',
    ],
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
  },
];

const TODAY_ROWS: Array<{ title: string; status: string; variant: BadgeVariant; className?: string; body: string }> = [
  {
    title: 'Sign in with Google',
    status: 'Available',
    variant: 'default',
    body: 'OpenID Connect with only the openid, email, and profile scopes. First sign-in creates an account; later sign-ins with the same Google account return to it. Signing out ends only the Family Gateway session.',
  },
  {
    title: 'Private groups and invitations',
    status: 'Available',
    variant: 'default',
    body: 'Create a private group, invite people by email, revoke unused invitations, remove members, and leave a group. Non-members cannot see a group or its requests, and removed members lose access immediately. Only current members who sent or received a request can see it.',
  },
  {
    title: 'Provider connections',
    status: 'Partial',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    body: 'Anthropic, OpenAI, and OpenRouter API keys are verified against the provider, encrypted at rest, and can be disconnected at any time. Disconnecting clears the live stored credential and attempts SQLite WAL cleanup, retried later or after restart if blocked; backups or snapshots may retain older copies until they expire. OpenRouter connections can be refreshed to update their usage snapshot.',
  },
  {
    title: 'Usage tracking',
    status: 'OpenRouter only',
    variant: 'outline',
    className: WARN_BADGE_CLASS,
    body: 'OpenRouter spend and limits are read from the provider when reported. Missing spend or limits stay unknown, estimated reset times are labelled as estimates, and Anthropic and OpenAI show neither a limit nor a balance yet.',
  },
  {
    title: 'Allowance requests and sharing',
    status: 'Gated',
    variant: 'destructive',
    body: 'Requesting or approving another member’s allowance is blocked. No launch provider has verified that sharing allowance between accounts is allowed, so the server refuses requests with an explanation and changes no balances.',
  },
  {
    title: 'Coding tool connections',
    status: 'Not yet',
    variant: 'secondary',
    body: 'Gateway credentials for T3Code, OpenCode, and Pi depend on routed calls. They stay off until a provider is verified for sharing, so no setup steps are offered that would not work.',
  },
];

const PREVIEW_STEPS = ['Request a percentage of the current window', 'Recipient approves and sees what they keep', 'Reserve once, atomically'];

function ReadinessPreview() {
  return (
    <aside className="preview-panel" aria-label="Sharing readiness preview">
      <div className="preview-head">
        <div>
          <p className="preview-kicker">Sharing readiness</p>
          <p className="preview-title">A private group, checked provider by provider</p>
        </div>
        <span className="preview-chip">Read-only</span>
      </div>
      <ul className="preview-list">
        {PROVIDER_LEDGER.map((provider) => {
          const active = provider.name === 'OpenRouter';
          return (
            <li className={`preview-row${active ? ' preview-row--focus' : ''}`} key={provider.name}>
              <div className="preview-row__head">
                <span className="preview-provider">{provider.name}</span>
                <span className="preview-status">
                  <span
                    className={`status-dot ${active ? 'status-dot--warn' : 'status-dot--quiet'}`}
                    aria-hidden="true"
                  />
                  {provider.sharing}
                </span>
              </div>
              <span className="preview-row__meta">
                {active ? 'Usage tracking only · spend and limits read when reported' : 'Usage tracking not available yet'}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="preview-flow">
        <p className="preview-kicker">Once a provider verifies sharing</p>
        <ol className="preview-steps">
          {PREVIEW_STEPS.map((step, index) => (
            <li key={step}>
              <span className="preview-step-num" aria-hidden="true">
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}

export function LandingPage() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <>
      <section className="hero">
        <div className="container hero__grid">
          <div className="hero-copy">
            <p className="hero-eyebrow">Private AI allowance ledger</p>
            <h1 className="hero-title">Share the AI usage you don’t need.</h1>
            <p className="hero-lede">
              Family Gateway is a private ledger for your household or group. Create a private group, see which provider
              limits are real, and check why allowance requests stay blocked until a provider allows sharing. Nothing
              moves until both sides agree — and nothing moves at all unless the provider allows it.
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
              <Button asChild variant="outline" size="lg">
                <a href="#provider-status">Read the provider ledger</a>
              </Button>
            </div>
            <div className="hero-foot">
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Sharing is gated
              </Badge>
              <span>No launch provider has verified allowance sharing between accounts yet.</span>
            </div>
          </div>
          <div className="hero-visual">
            <ReadinessPreview />
          </div>
        </div>
      </section>

      <section className="doc-section" id="how-it-works" aria-labelledby="how-title">
        <div className="container">
          <div className="doc-panel">
            <h2 className="doc-title" id="how-title">
              A request is a promise, not a transfer.
            </h2>
            <p className="doc-lede">
              An approved request would reserve part of one member’s allowance for another member of the same private
              group. A percentage always applies to the recipient’s total allowance for the current usage window — never
              to whatever happens to be left.
            </p>
            <div className="doc-grid doc-grid--asym">
              <div className="prose">
                <p>
                  Usage moves in weekly windows, Monday 00:00 UTC to the next Monday 00:00 UTC. Unused shared allowance
                  never carries into a new window. If the recipient’s provider resets sooner than the window ends, that
                  provider limit will still apply to the share.
                </p>
                <p>
                  <strong>One provider, one window.</strong> Once sharing is enabled, a share will only be spendable on
                  the provider and window named on the request. It will stop for new calls if either member leaves the
                  group or the underlying provider connection is disconnected.
                </p>
                <p>
                  <strong>No pooling, no subscription sharing.</strong> Family Gateway does not combine provider accounts
                  or treat a consumer subscription as transferable. Every shared amount has to rest on an allowance the
                  provider actually permits.
                </p>
                <Alert className={WARN_ALERT_CLASS} role="status">
                  <span className="block font-semibold">Sharing is not switched on.</span>
                  No launch provider — Anthropic, OpenAI, or OpenRouter — has confirmed that transferring allowance
                  between accounts is allowed. There is no request form while sharing is gated; the group page shows the
                  reason for each provider, both balances stay unchanged, and no provider limit is raised.
                </Alert>
              </div>
              <ol className="steps">
                <li>
                  <div>
                    <h3>Check sharing readiness</h3>
                    <p>
                      Open a group to see why each provider cannot be shared yet and where a real next step exists.
                      There is no request form while sharing is gated, so no request is recorded and no balance changes.
                      Once a provider supports sharing, the form will show the provider, recipient, percentage, and
                      window reset before anything is sent.
                    </p>
                  </div>
                </li>
                <li>
                  <div>
                    <h3>The recipient decides</h3>
                    <p>
                      When sharing is enabled, only the recipient can approve or decline, and they see how much allowance
                      they keep. Until then, neither balance changes. While sharing is gated, no request is recorded.
                    </p>
                  </div>
                </li>
                <li>
                  <div>
                    <h3>Reserve once, atomically</h3>
                    <p>
                      Once a provider is verified, approving will check that the recipient still has enough unused,
                      eligible allowance, then reserve the shared amount for the requester and remove it from the
                      recipient’s available balance in one operation. Retrying will never apply it twice.
                    </p>
                  </div>
                </li>
                <li>
                  <div>
                    <h3>Stop when the ground shifts</h3>
                    <p>
                      When calls are routed, leaving the group or disconnecting the provider will stop new calls against
                      the share. If the gateway cannot tell whether an allowance covers a call, it will not spend from
                      that allowance.
                    </p>
                  </div>
                </li>
              </ol>
            </div>
          </div>
        </div>
      </section>

      <section className="doc-section" id="provider-status" aria-labelledby="provider-title">
        <div className="container">
          <div className="doc-panel">
            <h2 className="doc-title" id="provider-title">
              What each provider allows today.
            </h2>
            <p className="doc-lede">
              Capabilities are recorded per connection. A connection is either sharing supported, usage tracking only,
              or neither — never assumed.
            </p>
            <div className="provider-grid">
              {PROVIDER_LEDGER.map((provider) => (
                <article className="provider-entry" key={provider.name}>
                  <div className="provider-entry__head">
                    <h3 className="provider-entry__name">{provider.name}</h3>
                    <Badge variant={provider.sharingVariant} className={provider.sharingClass}>
                      {provider.sharing}
                    </Badge>
                    <Badge variant={provider.trackingVariant}>{provider.tracking}</Badge>
                  </div>
                  {provider.paragraphs.map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                  <p>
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

      <section className="doc-section" aria-labelledby="today-title">
        <div className="container">
          <div className="doc-panel">
            <h2 className="doc-title" id="today-title">
              What works today, plainly.
            </h2>
            <p className="doc-lede">
              Everything listed here is implemented and covered by automated tests. Anything gated is refused by the
              server, not hidden behind a disabled button.
            </p>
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

      <section className="doc-section" aria-labelledby="rules-title">
        <div className="container">
          <div className="doc-panel">
            <h2 className="doc-title" id="rules-title">
              House rules
            </h2>
            <div className="doc-grid doc-grid--asym">
              <div className="prose">
                <p>
                  <strong>Credentials stay private.</strong> Provider keys are encrypted at rest and never returned to the
                  browser, logged, or shown to other members. You can disconnect a provider at any time.
                </p>
                <p>
                  <strong>Prompts and responses stay out of the ledger.</strong> Family Gateway records usage amounts,
                  not the content of your work. One member never sees another member’s prompts, responses, or unrelated
                  usage.
                </p>
                <p>
                  <strong>Decisions are recorded.</strong> Every stored request records who declined or canceled it and
                  when. Pending requests expire when their usage window ends, and only current group members who sent or
                  received a request can read it.
                </p>
              </div>
              <div className="cta-card">
                <Alert className={ACCENT_ALERT_CLASS} role="status">
                  <span className="block font-semibold">Start where the ground is solid.</span>
                  Sign in with Google, create a private group, invite someone you trust, and connect a provider to see
                  what usage can honestly be tracked. Sharing turns on only after a provider verifies it.
                </Alert>
                <div className="btn-row">
                  {authenticated ? (
                    <Button asChild>
                      <Link to="/app">Open your ledger</Link>
                    </Button>
                  ) : (
                    <Button asChild>
                      <Link to="/signin">Sign in</Link>
                    </Button>
                  )}
                  <Button asChild variant="outline">
                    <Link to="/#provider-status">Compare providers</Link>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
