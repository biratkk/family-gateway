import { Link } from 'react-router-dom';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsPrivacyPage() {
  return (
    <DocsArticle
      title="Privacy and security"
      lede="How Family Gateway protects sign-in sessions, provider keys, group visibility, and usage records."
    >
      <DocsSection id="sign-in-and-sessions" title="Sign-in and sessions">
        <p>
          Sign-in uses Google OpenID Connect with only the <code>openid email profile</code> permissions. Family Gateway
          never requests AI provider permissions from Google and keeps Google sign-in separate from provider
          connections.
        </p>
        <ul className="docs-list">
          <li>
            Sign-in uses state, nonce, and PKCE checks, plus an opaque HttpOnly session cookie with SameSite protection.
            Session tokens are random and stored only as a hash.
          </li>
          <li>Mutations require a CSRF token. Sign-in start and callback are rate limited per client IP.</li>
          <li>Signing out ends only the current Family Gateway session; it does not sign you out of Google.</li>
          <li>
            The local development sign-in form exists only when an operator sets <code>AUTH_DEV_MODE=true</code> outside
            production. The server refuses to start in production with it enabled.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="provider-credentials" title="Provider credentials">
        <p>
          Provider API keys are verified with the provider before saving and encrypted at rest with AES-256-GCM. Keys are
          never returned by the API, shown in the browser after connecting, or written to logs. Connections are visible
          only to their owner.
        </p>
        <ul className="docs-list">
          <li>
            <strong>Encryption key.</strong> Stored keys are encrypted with <code>FAMILY_GATEWAY_ENCRYPTION_KEY</code>.
            Changing or losing that key makes existing stored provider keys unreadable, so keep it stable and backed up.
          </li>
          <li>
            <strong>Disconnect clears the live record.</strong> Disconnecting overwrites the stored ciphertext, IV, and
            tag, marks the connection revoked, stops active shares, and cancels pending requests tied to it.
          </li>
          <li>
            <strong>Cleanup is best effort.</strong> Disconnect is not a guarantee of physical erasure. SQLite WAL cleanup
            may be deferred if a reader blocks it, and PostgreSQL old row versions, WAL, replicas, backups, and filesystem
            snapshots may retain older copies until they expire.
          </li>
          <li>
            <strong>Transport.</strong> Production requires HTTPS for the app, provider endpoints, and OIDC endpoints.
            Non-loopback PostgreSQL in production requires verified TLS: <code>verify-full</code> is the production
            default, and production rejects <code>require</code>, unverified URL <code>sslmode</code> values, and{' '}
            <code>disable</code> for non-loopback hosts. <code>verify-full</code> verifies the server certificate and
            hostname using system CAs or a configured CA via <code>DATABASE_SSL_CA_PATH</code>/
            <code>DATABASE_SSL_CA_PEM</code>. Migration connections use their own{' '}
            <code>DATABASE_MIGRATION_SSL_CA_PATH</code>/<code>DATABASE_MIGRATION_SSL_CA_PEM</code>.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="group-and-request-visibility" title="Group and request visibility">
        <ul className="docs-list">
          <li>Only current members can see a private group and its activity.</li>
          <li>
            Requests are visible only to current members who sent or received them. Removing or leaving removes that
            access immediately.
          </li>
          <li>Invitation details stay owner-only and are not shown in group activity to members.</li>
          <li>
            One member never sees another member’s prompts, responses, unrelated usage, or provider keys. Family Gateway
            has no prompt or response display surface.
          </li>
          <li>
            Canceling or declining a request records who acted and when. Expiry is recorded as a system event without a
            member actor. There is no approval path today. See <Link to="/docs/sharing">sharing availability</Link>.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="coding-tool-usage-records" title="Coding-tool usage records">
        <p>
          When the opt-in OpenCode pilot is enabled, usage events record the tier, model, status, latency, error code, and
          any valid provider-reported prompt and completion token counts. The prompt and completion counts are stored
          individually; if only one is valid, the other stays unknown, and missing or invalid counts are never invented.
          Failed or canceled calls record no token counts. Prompts, responses, and tool results are not stored.
        </p>
        <ul className="docs-list">
          <li>
            Prompts and responses are never logged, and the pilot does not forward caller headers or the gateway token
            upstream.
          </li>
          <li>
            Request logs redact full query strings, invite tokens, cookies, CSRF tokens, authorization headers, and API
            keys.
          </li>
          <li>
            Rate limits and token estimates live in memory per process. They are abuse throttles, not spending caps or
            accurate bills.
          </li>
          <li>The pilot uses only your own active OpenRouter connection and never deducts a shared allowance.</li>
        </ul>
      </DocsSection>

      <DocsSection id="deployment-and-retention" title="Deployment and retention">
        <ul className="docs-list">
          <li>
            Production requires PostgreSQL, HTTPS endpoints, and a separate migration step. Local SQLite auto-migrates
            for development; there is no automatic SQLite-to-PostgreSQL data copy tool.
          </li>
          <li>
            PostgreSQL allows multiple app instances. Sessions, CSRF tokens, and OIDC sign-in state are stored in the
            database, so sign-in state is shared across instances. In-memory rate-limit windows, OpenCode token-budget
            entries, and active-call cancellation stay per process; the OpenCode pilot is disabled on PostgreSQL. On
            SQLite, cooperating Family Gateway processes take a single-writer sidecar lock.
          </li>
          <li>
            Backups, replicas, and filesystem snapshots are the operator’s responsibility. Restrict access, encrypt
            backups, and expire them according to your retention policy.
          </li>
          <li>Family Gateway has no admin console, billing reconciliation, or background job worker.</li>
        </ul>
        <DocsCallout tone="neutral" title="Disclosures live in one place">
          The same provider and coding-tool disclosures remain on the <Link to="/app/providers">Provider connections</Link>{' '}
          and <Link to="/app/tools">Coding tools</Link> pages. Read{' '}
          <Link to="/docs/providers">provider connections</Link> and <Link to="/docs/coding-tools">coding tools</Link>{' '}
          for the exact product behavior.
        </DocsCallout>
      </DocsSection>
    </DocsArticle>
  );
}
