import * as React from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/ui/alert.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';

const ERROR_COPY: Record<string, string> = {
  provider: 'Google sign-in could not be completed. Nothing was changed. Try again.',
  state: 'That sign-in link expired or was already used. Start sign-in again.',
  signin:
    'Google did not return a verified email address, or the identity check failed. Use a Google account with a verified email.',
  config: 'Google sign-in is not configured on this server yet. Set the OIDC settings from .env.example to turn it on.',
};

function safeReturnTo(value: string | null): string {
  if (!value) return '/app';
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/app';
  return trimmed;
}

export function SignInPage() {
  const { session, loading, refresh } = useSession();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const returnTo = safeReturnTo(searchParams.get('returnTo'));
  const errorCode = searchParams.get('error');

  const [email, setEmail] = React.useState('');
  const [name, setName] = React.useState('');
  const [devError, setDevError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  if (loading) {
    return (
      <div className="container auth-wrap">
        <p className="loading-line">Checking your session…</p>
      </div>
    );
  }

  if (session?.authenticated && session.user) {
    return (
      <div className="container auth-wrap">
        <div className="auth-panel">
          <h1 className="page-title">You’re signed in.</h1>
          <p className="page-lede">
            Signed in as <strong>{session.user.name}</strong> ({session.user.email}).
          </p>
          <div className="btn-row mt-6">
            <Button asChild>
              <Link to={returnTo}>Continue</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to="/">Back to overview</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const googleEnabled = Boolean(session?.auth.google);
  const devMode = Boolean(session?.auth.devMode);

  async function handleDevSignIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDevError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setDevError('Enter an email address for the local development account.');
      return;
    }
    setSubmitting(true);
    try {
      const result = await apiRequest<{ redirectTo: string }>('/auth/dev', {
        method: 'POST',
        body: { email: trimmedEmail, name: name.trim() || undefined, returnTo },
      });
      await refresh();
      navigate(result.redirectTo, { replace: true });
    } catch (error) {
      setDevError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="container auth-wrap">
      <div className="auth-panel">
        <h1 className="page-title">Sign in to Family Gateway.</h1>
        <p className="page-lede">
          Google sign-in uses OpenID Connect with only the permissions needed to sign you in: your name, email address,
          and basic profile. Signing out of Family Gateway does not sign you out of Google. Your Google account stays
          separate from any AI provider connection.
        </p>

        {errorCode ? (
          <Alert variant="danger" className="mt-6" role="alert">
            {ERROR_COPY[errorCode] ?? ERROR_COPY.provider}
          </Alert>
        ) : null}

        <div className="form-panel">
          <h2 className="section-title text-xl">Continue with Google</h2>
          {googleEnabled ? (
            <>
              <p className="small muted">
                You’ll be sent to Google, then returned to Family Gateway
                {returnTo === '/app' ? ' dashboard' : ' to finish what you started'}.
              </p>
              <a className="btn btn--primary" href={`/auth/google?returnTo=${encodeURIComponent(returnTo)}`}>
                Continue with Google
              </a>
            </>
          ) : (
            <>
              <p className="small muted">
                Google sign-in is not configured on this server. An operator needs to set OIDC_CLIENT_ID,
                OIDC_CLIENT_SECRET, and OIDC_ISSUER (or OIDC_DISCOVERY_URL).
              </p>
              <button type="button" className="btn btn--primary" disabled>
                Continue with Google
              </button>
            </>
          )}
          <p className="xs muted">
            First sign-in creates your Family Gateway account. Later sign-ins with the same Google account return to
            the same account.
          </p>
        </div>

        {devMode ? (
          <>
            <div className="auth-divider">Local development only</div>
            <form className="form-panel" onSubmit={handleDevSignIn} noValidate>
              <Alert variant="warn">
                <span className="callout-title">Development sign-in is enabled.</span>
                This bypasses Google and is only for local development and tests. Never enable AUTH_DEV_MODE in
                production.
              </Alert>
              {devError ? (
                <Alert variant="danger" role="alert">
                  {devError}
                </Alert>
              ) : null}
              <Field label="Email address" htmlFor="dev-email">
                <Input
                  id="dev-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="ada@example.test"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  aria-describedby={devError ? undefined : 'dev-email-hint'}
                />
              </Field>
              <Field label="Display name (optional)" htmlFor="dev-name">
                <Input
                  id="dev-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  placeholder="Ada Lovelace"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={80}
                />
              </Field>
              <div className="form-actions">
                <Button type="submit" variant="secondary" disabled={submitting} aria-busy={submitting}>
                  {submitting ? 'Signing in…' : 'Sign in for development'}
                </Button>
              </div>
            </form>
          </>
        ) : null}

        <p className="small muted mt-6">
          <Link to="/">Back to overview</Link>
        </p>
      </div>
    </div>
  );
}
