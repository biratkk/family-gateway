import { Link } from 'react-router-dom';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';

interface ProviderLedgerRow {
  name: string;
  sharing: string;
  sharingVariant: 'warn' | 'danger' | 'accent';
  tracking: string;
  trackingVariant: 'accent' | 'warn' | 'neutral';
  paragraphs: string[];
  docsUrl: string;
}

const PROVIDER_LEDGER: ProviderLedgerRow[] = [
  {
    name: 'Anthropic',
    sharing: 'Sharing not supported',
    sharingVariant: 'danger',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'neutral',
    paragraphs: [
      'Claude Pro and Max subscriptions cannot be shared between accounts, and Anthropic does not offer delegated usage from one account to another. Family Gateway never pools subscription logins.',
      'You can verify an Anthropic API key and keep it encrypted at rest. Family Gateway does not read Anthropic usage or limits yet, so nothing is presented as a balance.',
    ],
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
  },
  {
    name: 'OpenAI',
    sharing: 'Sharing not supported',
    sharingVariant: 'danger',
    tracking: 'Usage tracking not available yet',
    trackingVariant: 'neutral',
    paragraphs: [
      'ChatGPT subscriptions cannot be shared between accounts, and OpenAI does not offer delegated usage between accounts. Family Gateway never pools subscription logins.',
      'You can verify an OpenAI API key and keep it encrypted at rest. Family Gateway does not read OpenAI usage or limits yet, so nothing is presented as a balance.',
    ],
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    name: 'OpenRouter',
    sharing: 'Sharing not verified',
    sharingVariant: 'warn',
    tracking: 'Usage tracking only',
    trackingVariant: 'accent',
    paragraphs: [
      'OpenRouter has not been verified as allowing one member’s allowance to be transferred to another member, so sharing stays off. Family Gateway will not spend from a connected key on anyone else’s behalf.',
      'Family Gateway reads spend and any key limit from OpenRouter’s own key endpoint. When OpenRouter reports a key limit, it is shown with the provider reset time. When it reports no limit, spend to date is shown and the remaining balance stays unknown.',
    ],
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
  },
];

const TODAY_ROWS: Array<{ title: string; status: string; variant: 'accent' | 'warn' | 'neutral' | 'danger'; body: string }> = [
  {
    title: 'Sign in with Google',
    status: 'Available',
    variant: 'accent',
    body: 'OpenID Connect with only the openid, email, and profile scopes. First sign-in creates an account; later sign-ins with the same Google account return to it. Signing out ends only the Family Gateway session.',
  },
  {
    title: 'Private groups and invitations',
    status: 'Available',
    variant: 'accent',
    body: 'Create a private group, invite people by email, revoke unused invitations, remove members, and leave a group. Non-members cannot see a group or its requests, and removed members lose access immediately.',
  },
  {
    title: 'Provider connections',
    status: 'Partial',
    variant: 'warn',
    body: 'Anthropic, OpenAI, and OpenRouter API keys are verified against the provider, encrypted at rest, and can be disconnected or refreshed at any time.',
  },
  {
    title: 'Usage tracking',
    status: 'OpenRouter only',
    variant: 'warn',
    body: 'OpenRouter spend and limits are read from the provider. Anthropic and OpenAI show neither a limit nor a balance yet, and unknown limits are never shown as a confirmed amount.',
  },
  {
    title: 'Allowance requests and sharing',
    status: 'Gated',
    variant: 'danger',
    body: 'Requesting or approving another member’s allowance is blocked. No launch provider has verified that sharing allowance between accounts is allowed, so the server refuses requests with an explanation and changes no balances.',
  },
  {
    title: 'Coding tool connections',
    status: 'Not yet',
    variant: 'neutral',
    body: 'Gateway credentials for T3Code, OpenCode, and Pi depend on routed calls. They stay off until a provider is verified for sharing, so no setup steps are offered that would not work.',
  },
];

export function LandingPage() {
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <>
      <section className="hero">
        <div className="container">
          <h1 className="hero-title">Share the AI usage you don’t need.</h1>
          <p className="hero-lede">
            Family Gateway is a private ledger for your household or group. Ask another member for part of their AI
            allowance, approve what you can spare, and see which provider limits are real. Nothing moves until both
            sides agree — and nothing moves at all unless the provider allows it.
          </p>
          <div className="hero-actions">
            {authenticated ? (
              <Button asChild>
                <Link to="/app">Open your ledger</Link>
              </Button>
            ) : (
              <Button asChild>
                <Link to="/signin">Sign in to start a group</Link>
              </Button>
            )}
            <a className="btn btn--secondary" href="#provider-status">
              Read the provider ledger
            </a>
          </div>
          <div className="hero-foot">
            <Badge variant="warn">Sharing is gated</Badge>
            <span>No launch provider has verified allowance sharing between accounts yet.</span>
          </div>
        </div>
      </section>

      <section className="doc-section" id="how-it-works" aria-labelledby="how-title">
        <div className="container">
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
                provider limit still applies to the share.
              </p>
              <p>
                <strong>One provider, one window.</strong> A share can only be spent on the provider and window named on
                the request. It stops for new calls if either member leaves the group or the underlying provider
                connection is disconnected.
              </p>
              <p>
                <strong>No pooling, no subscription sharing.</strong> Family Gateway does not combine provider accounts
                or treat a consumer subscription as transferable. Every shared amount has to rest on an allowance the
                provider actually permits.
              </p>
              <Alert variant="warn" className="mt-6">
                <span className="callout-title">Sharing is not switched on.</span>
                No launch provider — Anthropic, OpenAI, or OpenRouter — has confirmed that transferring allowance between
                accounts is allowed. Requests sent today are refused with the reason, both balances stay unchanged, and
                no provider limit is raised.
              </Alert>
            </div>
            <ol className="steps">
              <li>
                <div>
                  <h3>Ask for a percentage</h3>
                  <p>
                    Pick a group member, a provider they have connected, and a percentage of their total allowance for
                    the current window. Before anything is sent, you see the provider, the calculated amount, and the
                    reset time.
                  </p>
                </div>
              </li>
              <li>
                <div>
                  <h3>The recipient decides</h3>
                  <p>
                    Only the recipient can approve or decline. Before approving they see how much allowance they keep.
                    Until then, neither balance changes.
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
      </section>

      <section className="doc-section" id="provider-status" aria-labelledby="provider-title">
        <div className="container">
          <h2 className="doc-title" id="provider-title">
            What each provider allows today.
          </h2>
          <p className="doc-lede">
            Capabilities are recorded per connection. A connection is either sharing supported, usage tracking only, or
            neither — never assumed.
          </p>
          <div className="mt-8">
            {PROVIDER_LEDGER.map((provider) => (
              <article className="provider-entry" key={provider.name}>
                <div className="provider-entry__head">
                  <h3 className="provider-entry__name">{provider.name}</h3>
                  <Badge variant={provider.sharingVariant}>{provider.sharing}</Badge>
                  <Badge variant={provider.trackingVariant}>{provider.tracking}</Badge>
                </div>
                {provider.paragraphs.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
                <p>
                  <a
                    className="link-action"
                    href={provider.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`${provider.name} API documentation (opens in a new tab)`}
                  >
                    Read {provider.name} docs
                  </a>
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="doc-section" aria-labelledby="today-title">
        <div className="container">
          <h2 className="doc-title" id="today-title">
            What works today, plainly.
          </h2>
          <p className="doc-lede">
            Everything listed here is implemented and covered by automated tests. Anything gated is refused by the
            server, not hidden behind a disabled button.
          </p>
          <div className="ledger mt-8">
            {TODAY_ROWS.map((row) => (
              <div className="ledger-row" key={row.title}>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{row.title}</h3>
                  <Badge variant={row.variant}>{row.status}</Badge>
                </div>
                <p className="ledger-row__body">{row.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="doc-section" aria-labelledby="rules-title">
        <div className="container">
          <h2 className="doc-title" id="rules-title">
            House rules.
          </h2>
          <div className="doc-grid doc-grid--asym">
            <div className="prose">
              <p>
                <strong>Credentials stay private.</strong> Provider keys are encrypted at rest and never returned to the
                browser, logged, or shown to other members. You can disconnect a provider at any time.
              </p>
              <p>
                <strong>Prompts and responses stay out of the ledger.</strong> Family Gateway records usage amounts, not
                the content of your work. One member never sees another member’s prompts, responses, or unrelated usage.
              </p>
              <p>
                <strong>Decisions are recorded.</strong> Every request stores who approved, declined, or canceled it and
                when. Pending requests expire when their usage window ends, and only current group members can read them.
              </p>
            </div>
            <div>
              <div className="callout callout--accent">
                <span className="callout-title">Start where the ground is solid.</span>
                Sign in with Google, create a private group, invite someone you trust, and connect a provider to see what
                usage can honestly be tracked. Sharing turns on only after a provider verifies it.
              </div>
              <div className="btn-row mt-6">
                {authenticated ? (
                  <Button asChild>
                    <Link to="/app">Open your ledger</Link>
                  </Button>
                ) : (
                  <Button asChild>
                    <Link to="/signin">Sign in</Link>
                  </Button>
                )}
                <Button asChild variant="secondary">
                  <Link to="/#provider-status">Compare providers</Link>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
