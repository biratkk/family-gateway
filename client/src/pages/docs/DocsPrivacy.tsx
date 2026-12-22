'use client';

import { Link } from '../../lib/router.tsx';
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
            <strong>Cleanup is best effort.</strong> Disconnect is not a guarantee of physical erasure. PostgreSQL old row versions, WAL, replicas, backups, and filesystem
            snapshots may retain older copies until they expire.
          </li>
          <li>
            <strong>Transport.</strong> Production requires HTTPS for the app, provider endpoints, and OIDC endpoints.
            Non-loopback PostgreSQL in production requires verified TLS: <code>verify-full</code> is the production
            default, and production rejects <code>require</code>, unverified URL <code>sslmode</code> values, and{' '}
            <code>disable</code> for non-loopback hosts. <code>verify-full</code> verifies the server certificate and
            hostname using system CAs or a configured CA via <code>DATABASE_SSL_CA_PATH</code>/
            <code>DATABASE_SSL_CA_PEM</code>. Migration connections use their own{' '}
            <code>DATABASE_MIGRATION_SSL_CA_PATH</code>/<code>DATABASE_MIGRATION_SSL_CA_PEM</code>. When a TCP
            proxy presents the database certificate under a different hostname, set <code>DATABASE_SSL_SERVERNAME</code>{' '}
            to the certificate hostname; the CA still has to validate the chain.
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


      <DocsSection id="deployment-and-retention" title="Deployment and retention">
        <ul className="docs-list">
          <li>
            PostgreSQL and HTTPS endpoints are required. Run migrations separately before deployment.
          </li>
          <li>
            Sessions, sign-in state, and rate limits are stored in PostgreSQL.
          </li>
          <li>
            Backups, replicas, and filesystem snapshots are the operator’s responsibility. Restrict access, encrypt
            backups, and expire them according to your retention policy.
          </li>
          <li>Family Gateway has no admin console, billing reconciliation, or background job worker.</li>
        </ul>
        <DocsCallout tone="neutral" title="Provider disclosures">
          Read <Link to="/docs/providers">provider connections</Link> for details.
        </DocsCallout>
      </DocsSection>
    </DocsArticle>
  );
}
