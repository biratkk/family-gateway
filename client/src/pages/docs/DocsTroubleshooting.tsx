import { Link } from 'react-router-dom';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsTroubleshootingPage() {
  return (
    <DocsArticle
      title="Troubleshooting"
      lede="Plain fixes for common sign-in, invitation, provider key, usage, and coding-tool problems."
    >
      <DocsSection id="sign-in-problems" title="Sign-in problems">
        <ul className="docs-list">
          <li>
            <strong>“That sign-in link expired or was already used.”</strong> Start again from{' '}
            <Link to="/signin">Sign in</Link>. Each sign-in attempt works once and expires after a short time.
          </li>
          <li>
            <strong>Google sign-in is not configured.</strong> An operator needs to set <code>OIDC_CLIENT_ID</code> and{' '}
            <code>OIDC_CLIENT_SECRET</code>; <code>OIDC_ISSUER</code> defaults to{' '}
            <code>https://accounts.google.com</code>, or set <code>OIDC_DISCOVERY_URL</code>. See{' '}
            <Link to="/docs/google-sign-in">Google sign in</Link>.
          </li>
          <li>
            <strong>Google did not return a verified email.</strong> Use a Google account with a verified email address,
            then try again.
          </li>
          <li>
            <strong>Signing out did not sign out of Google.</strong> That is expected. Family Gateway ends only its own
            session.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="invitation-problems" title="Invitation problems">
        <ul className="docs-list">
          <li>
            <strong>Signed in with the wrong account.</strong> The invitation is tied to one email address. Family
            Gateway changes nothing; sign out and switch account, then open the link again.
          </li>
          <li>
            <strong>Link expired, was revoked, or was already used.</strong> Each invitation works once and expires after
            seven days. Ask the group owner for a fresh invitation.
          </li>
          <li>
            <strong>Already accepted.</strong> Reopening an accepted invitation shows that it was already accepted. Open{' '}
            <Link to="/app">your overview</Link> to see your groups.
          </li>
          <li>
            <strong>Already a member.</strong> If you already belong to the group and open a still-pending invitation for
            your email, the page points you to your overview instead of joining twice.
          </li>
          <li>
            <strong>Cannot invite or remove members.</strong> Only the group owner can invite, revoke invitations, and
            remove members. See <Link to="/docs/groups-and-invites">groups and invites</Link>.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="provider-connection-problems" title="Provider connection problems">
        <ul className="docs-list">
          <li>
            <strong>A key was rejected or the provider was unreachable.</strong> Nothing was saved. Check that you
            pasted the right provider API key and try again.
          </li>
          <li>
            <strong>Anthropic or OpenAI shows no balance.</strong> Expected. Those keys are verified only; Family Gateway
            does not read Anthropic or OpenAI usage or limits yet.
          </li>
          <li>
            <strong>OpenRouter says limit unknown or spend unknown.</strong> OpenRouter did not report that value.
            Missing spend stays unknown instead of becoming zero, and a missing limit leaves the balance unknown.
          </li>
          <li>
            <strong>Refresh failed.</strong> The last verified snapshot stays in place. An unverified legacy connection
            keeps stored usage hidden and says so.
          </li>
          <li>
            <strong>An OpenRouter label says estimated or calculated.</strong> Estimated reset times come from the key’s
            reset cadence; calculated remaining amounts subtract reported spend from the reported limit. Both labels are
            literal.
          </li>
          <li>
            <strong>Disconnected, but copies may remain.</strong> Disconnect clears the live stored credential and stops
            tied shares and pending requests, but WAL files, old row versions, replicas, backups, and snapshots may
            retain older copies until they expire. See <Link to="/docs/privacy-and-security">privacy and security</Link>.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="allowance-and-coding-tool-questions" title="Allowance and coding-tool questions">
        <ul className="docs-list">
          <li>
            <strong>Why can’t I request or approve allowance?</strong> Sharing is gated for every launch provider. There
            is no request form, request creation returns <code>409 sharing_unsupported</code>, and approval is
            unavailable. See <Link to="/docs/sharing">sharing availability</Link>.
          </li>
          <li>
            <strong>Why is Coding tools showing the pilot as disabled?</strong> The OpenCode pilot is off unless an
            operator explicitly enables it on SQLite. It is unavailable on PostgreSQL. T3Code and Pi are not available.
          </li>
          <li>
            <strong>An OpenCode credential says not usable.</strong> Its OpenRouter connection was disconnected or the
            pilot’s model settings changed. Reconnect the provider or ask the operator, then revoke the old credential
            and issue a new one.
          </li>
          <li>
            <strong>Images, audio, or files were refused.</strong> Expected. The pilot accepts only text content and
            function tools, with SSE streaming and function tool round-trips.
          </li>
          <li>
            <strong>A pilot call returned a rate-limit error.</strong> AI call and estimated token limits are in-memory
            throttles per process, not spending caps. Wait a moment and try again. The output cap is also not a spending
            limit.
          </li>
          <li>
            <strong>A revoked credential still incurred charges.</strong> Revocation blocks new calls immediately, but
            already active calls are only canceled on a best-effort basis. Charges already incurred cannot be undone.
          </li>
        </ul>
        <DocsCallout tone="neutral" title="Where to get help">
          Family Gateway has no in-app support channel or admin console. Ask your group owner about membership and
          invitations, or ask the operator who runs this Family Gateway instance about sign-in configuration and
          deployment.
        </DocsCallout>
      </DocsSection>
    </DocsArticle>
  );
}
