import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/button.tsx';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsGettingStartedPage() {
  return (
    <DocsArticle
      title="Getting started"
      lede="Set up a Family Gateway account, start a private group, connect a provider key, and know what works today."
    >
      <DocsSection id="what-family-gateway-does" title="What Family Gateway does">
        <p>
          Family Gateway is a private workspace for groups that want to share AI usage allowances when a provider allows
          it. Today it covers the groundwork: Google sign-in, private groups and invitations, encrypted provider key
          connections, and read-only OpenRouter usage tracking.
        </p>
        <p>
          Family Gateway does not share or transfer allowance yet. It has no verified provider-approved allowance-sharing
          mechanism for any launch provider, so request creation is refused and no balance changes.
        </p>
      </DocsSection>

      <DocsSection id="set-up-your-account" title="Set up your account">
        <ol className="docs-steps">
          <li>
            <div>
              <h3>Sign in with Google</h3>
              <p>
                Open <Link to="/signin">Sign in</Link> and continue with Google. The first sign-in creates your account;
                later sign-ins with the same Google account return to it. Google sign-in uses only the{' '}
                <code>openid email profile</code> permissions. See <Link to="/docs/google-sign-in">Google sign in</Link>.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Create a private group</h3>
              <p>
                In your overview, name a new group (2 to 60 characters) and create it. You become the owner. Only current
                members can see the group and its activity.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Invite people you know</h3>
              <p>
                Group owners invite by email. Each invitation is tied to that address, works once, expires after seven
                days, and can be revoked. The invited person must sign in with the same email address to accept. See{' '}
                <Link to="/docs/groups-and-invites">groups and invites</Link>.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Connect a provider key</h3>
              <p>
                Open <Link to="/app/providers">Provider connections</Link> and connect an Anthropic, OpenAI, or OpenRouter
                API key. Family Gateway verifies the key with the provider before saving it encrypted at rest. Keys stay
                private to your account. See <Link to="/docs/providers">provider connections</Link>.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Check what is tracked</h3>
              <p>
                OpenRouter connections can show provider-reported spend and key limits, including an estimated reset time
                and calculated remaining balance where needed. Anthropic and OpenAI connections verify the key only;
                their usage tracking is not available yet.
              </p>
            </div>
          </li>
        </ol>
        <div className="btn-row">
          <Button asChild>
            <Link to="/signin">Sign in</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/app">Open overview</Link>
          </Button>
        </div>
      </DocsSection>

      <DocsSection id="what-does-not-work-yet" title="What does not work yet">
        <DocsCallout tone="warn" title="Allowance sharing is not available today.">
          Requesting, approving, reserving, or transferring another member’s allowance is blocked for every launch
          provider. There is no request form, and the sharing readiness view on a group page is read-only.
        </DocsCallout>
        <ul className="docs-list">
          <li>
            <strong>Anthropic and OpenAI usage tracking</strong> is not implemented. The key is verified and nothing is
            shown as a balance.
          </li>
          <li>
            <strong>OpenCode pilot</strong> is experimental and disabled by default. It requires operator opt-in on
            SQLite and is unavailable on PostgreSQL. T3Code and Pi are not available.
          </li>
          <li>
            <strong>Subscriptions are never shared.</strong> Family Gateway never pools logins or treats a subscription
            as transferable.
          </li>
        </ul>
        <p>
          For details, read <Link to="/docs/sharing">sharing availability</Link> and{' '}
          <Link to="/docs/coding-tools">coding tools</Link>.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}
