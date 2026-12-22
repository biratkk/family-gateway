'use client';

import { Link } from '../../lib/router.tsx';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsGoogleSignInPage() {
  return (
    <DocsArticle
      title="Google sign in"
      lede="How Google OpenID Connect sign-in works, what Family Gateway asks for, and how sign-out behaves."
    >
      <DocsSection id="how-sign-in-works" title="How sign-in works">
        <p>
          Family Gateway signs you in with Google using OpenID Connect. It requests only the permissions needed to sign
          you in: <code>openid email profile</code>. It never asks Google for access to AI providers, and your Google
          account stays separate from every provider connection.
        </p>
        <ul className="docs-list">
          <li>Your first successful Google sign-in creates your Family Gateway account.</li>
          <li>Later sign-ins with the same Google account return to the same Family Gateway account.</li>
          <li>
            After sign-in you return to the page you started from, such as an invitation link, or to your overview.
          </li>
          <li>
            Sign-in uses state, nonce, and PKCE checks, an opaque HttpOnly session cookie backed by a server-side session,
            and CSRF protection on mutations. Sign-in start and callback are rate limited per client IP.
          </li>
        </ul>
        <p>
          Invitations are tied to the invited email address. If you open an invitation for another address, Family
          Gateway asks you to sign out and switch accounts instead of accepting with the wrong account.
        </p>
      </DocsSection>

      <DocsSection id="sign-out-and-switching-accounts" title="Sign out and switching accounts">
        <p>
          Signing out ends only your current Family Gateway session. It does not sign you out of Google, and it does not
          disconnect provider keys stored on your Family Gateway account.
        </p>
        <p>
          To use a different Google account, sign out from your overview, then sign in again. On an invitation page with
          the wrong account, use <strong>Sign out and switch account</strong>.
        </p>
      </DocsSection>

      <DocsSection id="if-sign-in-fails" title="If sign-in fails">
        <div className="docs-status-list">
          <div className="docs-status-row">
            <h3 className="docs-status-row__title">That sign-in link expired or was already used</h3>
            <p className="docs-status-row__body">
              Start sign-in again from <Link to="/signin">Sign in</Link>. Each sign-in attempt works once and expires
              after a short time.
            </p>
          </div>
          <div className="docs-status-row">
            <h3 className="docs-status-row__title">Google sign-in is not configured on this server</h3>
            <p className="docs-status-row__body">
              An operator needs to set <code>OIDC_CLIENT_ID</code> and <code>OIDC_CLIENT_SECRET</code>.{' '}
              <code>OIDC_ISSUER</code> defaults to <code>https://accounts.google.com</code>; set{' '}
              <code>OIDC_DISCOVERY_URL</code> to use a discovery document instead. <code>OIDC_REDIRECT_URI</code>{' '}
              defaults to <code>&lt;APP_BASE_URL&gt;/auth/callback</code>.
            </p>
          </div>
          <div className="docs-status-row">
            <h3 className="docs-status-row__title">Google did not return a verified email address</h3>
            <p className="docs-status-row__body">
              Use a Google account with a verified email address, then try again.
            </p>
          </div>
          <div className="docs-status-row">
            <h3 className="docs-status-row__title">Sign-in could not be completed</h3>
            <p className="docs-status-row__body">
              Nothing was changed. Wait a moment and try again; if it keeps failing, ask the operator to check the Google
              OIDC settings.
            </p>
          </div>
        </div>
        <DocsCallout tone="neutral" title="Local development only">
          On a development server, an operator may set <code>AUTH_DEV_MODE=true</code> to show a local sign-in form that
          bypasses Google. Never enable it in production; the server refuses to start with it when{' '}
          <code>NODE_ENV=production</code>.
        </DocsCallout>
      </DocsSection>
    </DocsArticle>
  );
}
