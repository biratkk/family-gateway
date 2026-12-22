'use client';

import * as React from 'react';
import { Link, useNavigate, useSearchParams } from '../lib/router.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field, FieldLabel } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import { WARN_ALERT_CLASS } from '../lib/ui.ts';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';

const ERROR_COPY: Record<string, string> = {
  provider: 'Google sign-in could not be completed. Nothing was changed. Try again.',
  state: 'That sign-in link expired or was already used. Start sign-in again.',
  signin:
    'Google did not return a verified email address, or the identity check failed. Use a Google account with a verified email.',
  config: 'Google sign-in is not configured on this server yet. Set the OIDC settings from .env.example to turn it on.',
};

function GoogleMark() {
  return (
    <span className="google-signin-button__mark">
      <img src="/brand/google/g-logo.png" alt="Google" width={18} height={18} decoding="async" />
    </span>
  );
}

function GoogleButtonContent() {
  return (
    <>
      <GoogleMark />
      <span>Continue with Google</span>
    </>
  );
}

function safeReturnTo(value: string | null): string {
  if (!value) return '/app';
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/app';
  if (trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) return '/app';
  return trimmed;
}

export function SignInPage() {
  useDocumentTitle('Sign in');
  const { session, loading, error, refresh } = useSession();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const returnTo = safeReturnTo(searchParams.get('returnTo'));
  const errorCode = searchParams.get('error');

  const [email, setEmail] = React.useState('');
  const [name, setName] = React.useState('');
  const [devError, setDevError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const devEmailRef = React.useRef<HTMLInputElement>(null);
  const [retrying, setRetrying] = React.useState(false);

  async function retrySession() {
    setRetrying(true);
    try {
      await refresh();
    } finally {
      setRetrying(false);
    }
  }

  if (loading) {
    return (
      <div className="container auth-wrap">
        <p className="loading-line" role="status">Checking your session…</p>
      </div>
    );
  }

  if (session?.authenticated && session.user) {
    return (
      <div className="container auth-wrap">
        <div className="auth-panel">
          <h1 className="page-title">You’re signed in</h1>
          <p className="page-lede">
            Signed in as <strong>{session.user.name}</strong> ({session.user.email}).
          </p>
          <div className="btn-row mt-6">
            <Button asChild>
              <Link to={returnTo}>Continue</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/">Back to overview</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const backendUnavailable = Boolean(error);
  const googleEnabled = Boolean(session?.auth.google);
  const devMode = Boolean(session?.auth.devMode);

  async function handleDevSignIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDevError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setDevError('Enter an email address for the local development account.');
      devEmailRef.current?.focus();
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
        <h1 className="page-title">Sign in to Family Gateway</h1>
        <p className="page-lede">Use your Google account to open or create your Family Gateway account.</p>
        <p className="auth-note">
          Only your name, email address, and basic profile are requested. Your Google account stays separate from AI
          provider connections.
        </p>

        {errorCode ? (
          <Alert variant="destructive" className="mt-6" role="alert">
            {ERROR_COPY[errorCode] ?? ERROR_COPY.provider}
          </Alert>
        ) : null}

        <div className="form-panel">
          <h2 className="section-title text-xl">Google sign-in</h2>
          {backendUnavailable ? (
            <>
              <Alert variant="destructive" role="alert" data-testid="backend-unavailable-alert">
                <span className="block font-semibold">Family Gateway’s backend is unavailable right now.</span>
                The sign-in service could not be reached, so Google sign-in is disabled. This is a backend availability
                problem, not a missing Google or OIDC configuration.
              </Alert>
              {error ? (
                <p className="small muted" data-testid="backend-error-detail">
                  {error}
                </p>
              ) : null}
              <div className="btn-row auth-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void retrySession()}
                  disabled={retrying}
                  aria-busy={retrying}
                >
                  {retrying ? 'Checking again…' : 'Check again'}
                </Button>
                <div className="google-signin-action">
                  <Button
                    type="button"
                    variant="outline"
                    className="google-signin-button"
                    disabled
                    aria-label="Continue with Google"
                    aria-describedby="google-signin-unavailable"
                  >
                    <GoogleButtonContent />
                  </Button>
                  <p className="google-signin-status" id="google-signin-unavailable">
                    Unavailable
                  </p>
                </div>
              </div>
            </>
          ) : googleEnabled ? (
            <>
              <Button
                asChild
                variant="outline"
                className="google-signin-button"
                aria-label="Continue with Google"
              >
                <a href={`/auth/google?returnTo=${encodeURIComponent(returnTo)}`}>
                  <GoogleButtonContent />
                </a>
              </Button>
              <p className="small muted">
                You’ll return to Family Gateway after Google. First sign-in creates your account; later sign-ins return
                to the same account.
              </p>
            </>
          ) : (
            <>
              <p className="small muted">
                Google sign-in is not configured on this server. An operator needs to set OIDC_CLIENT_ID,
                OIDC_CLIENT_SECRET, and OIDC_ISSUER (or OIDC_DISCOVERY_URL).
              </p>
              <div className="google-signin-action">
                <Button
                  type="button"
                  variant="outline"
                  className="google-signin-button"
                  disabled
                  aria-label="Continue with Google"
                  aria-describedby="google-signin-unavailable"
                >
                  <GoogleButtonContent />
                </Button>
                <p className="google-signin-status" id="google-signin-unavailable">
                  Unavailable
                </p>
              </div>
            </>
          )}
        </div>

        {devMode ? (
          <>
            <div className="auth-divider">Local development only</div>
            <form className="form-panel" onSubmit={handleDevSignIn} noValidate>
              <Alert className={WARN_ALERT_CLASS}>
                <span className="block font-semibold">Development sign-in is enabled.</span>
                This bypasses Google for local development and tests. Never enable AUTH_DEV_MODE in production.
              </Alert>
              {devError ? (
                <Alert id="dev-signin-error" variant="destructive" role="alert">
                  {devError}
                </Alert>
              ) : null}
              <Field>
                <FieldLabel htmlFor="dev-email">Email address</FieldLabel>
                <Input
                  ref={devEmailRef}
                  id="dev-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="ada@example.test"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (devError) setDevError(null);
                  }}
                  required
                  aria-invalid={devError ? true : undefined}
                  aria-describedby={devError ? 'dev-signin-error' : undefined}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dev-name">Display name (optional)</FieldLabel>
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
                <Button type="submit" variant="outline" disabled={submitting} aria-busy={submitting}>
                  {submitting ? 'Signing in…' : 'Sign in for development'}
                </Button>
              </div>
            </form>
          </>
        ) : null}

        <p className="small muted mt-6">
          <Link className="back-link__link" to="/">
            Back to overview
          </Link>
        </p>
      </div>
    </div>
  );
}
