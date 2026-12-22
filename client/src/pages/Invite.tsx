'use client';

import * as React from 'react';
import { Link, useNavigate, useParams } from '../lib/router.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useSession } from '../lib/session.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
import type { InvitationLookup } from '../lib/types.ts';

const STATUS_COPY: Record<InvitationLookup['invitation']['status'], string> = {
  pending: 'Awaiting response',
  accepted: 'Already accepted',
  revoked: 'Revoked',
  expired: 'Expired',
};

export function InvitePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { session, loading: sessionLoading, signOut } = useSession();
  const [lookup, setLookup] = React.useState<InvitationLookup | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  useDocumentTitle(lookup ? `Join ${lookup.invitation.groupName}` : 'Invitation');

  const loadLookup = React.useCallback(async () => {
    try {
      const result = await apiRequest<InvitationLookup>(`/api/invitations/${encodeURIComponent(token)}`);
      setLookup(result);
      setError(null);
    } catch (cause) {
      setLookup(null);
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [token]);

  React.useEffect(() => {
    setLoading(true);
    void loadLookup();
  }, [loadLookup, session?.authenticated]);

  async function accept() {
    if (!session?.csrfToken) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await apiRequest<{ groupId: string; groupName: string }>(
        `/api/invitations/${encodeURIComponent(token)}/accept`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      navigate(`/app/groups/${result.groupId}`, { replace: true });
    } catch (cause) {
      setActionError(errorMessage(cause));
      await loadLookup();
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount() {
    setBusy(true);
    try {
      await signOut();
      await loadLookup();
    } finally {
      setBusy(false);
    }
  }

  if (loading || sessionLoading) {
    return (
      <div className="container auth-wrap">
        <p className="loading-line" role="status">
          Checking this invitation…
        </p>
      </div>
    );
  }

  if (error || !lookup) {
    return (
      <div className="container auth-wrap">
        <div className="auth-panel">
          <h1 className="page-title">Invitation not found</h1>
          <Alert variant="destructive" className="mt-6" role="alert">
            {error ?? 'This invitation link is not valid.'}
          </Alert>
          <p className="small muted mt-6">
            Ask the group owner for a fresh invitation, or <Link to="/">return to the overview</Link>.
          </p>
        </div>
      </div>
    );
  }

  const { invitation, canAccept, reason } = lookup;
  const signedIn = Boolean(session?.authenticated && session.user);

  return (
    <div className="container auth-wrap">
      <div className="auth-panel">
        <h1 className="page-title">Join {invitation.groupName}</h1>
        <p className="page-lede">
          {invitation.inviterName} invited <strong>{invitation.email}</strong> to a private group on Family Gateway.
        </p>

        <div className="form-panel">
          <div className="flex flex-wrap items-center gap-3">
            <Badge
              variant={invitation.status === 'pending' ? 'outline' : 'secondary'}
              className={invitation.status === 'pending' ? WARN_BADGE_CLASS : undefined}
            >
              {STATUS_COPY[invitation.status]}
            </Badge>
            <span className="small muted">Expires {formatDateTime(invitation.expiresAt)}</span>
          </div>

          {actionError ? (
            <Alert variant="destructive" role="alert">
              {actionError}
            </Alert>
          ) : null}

          {reason === 'signed_out' && invitation.status === 'pending' ? (
            <>
              <p className="small">
                Sign in with the Google account for <strong>{invitation.email}</strong> to accept; this invitation is
                tied to that email address and works once.
              </p>
              <div className="btn-row">
                <Button asChild>
                  <Link to={`/signin?returnTo=${encodeURIComponent(`/invite/${token}`)}`}>Sign in to accept</Link>
                </Button>
              </div>
            </>
          ) : null}

          {reason === 'email_mismatch' && session?.user ? (
            <>
              <Alert className={WARN_ALERT_CLASS}>
                This invitation was sent to <strong>{invitation.email}</strong>, but you are signed in as{' '}
                <strong>{session.user.email}</strong>; nothing was changed.
              </Alert>
              <div className="btn-row">
                <Button
                  type="button"
                  variant="outline"
                  onClick={switchAccount}
                  disabled={busy}
                  aria-busy={busy}
                >
                  {busy ? 'Signing out…' : 'Sign out and switch account'}
                </Button>
                <Button asChild variant="ghost">
                  <Link to="/app">Go to overview</Link>
                </Button>
              </div>
            </>
          ) : null}

          {reason === 'not_pending' || (reason === 'signed_out' && invitation.status !== 'pending') ? (
            <Alert variant={invitation.status === 'revoked' ? 'destructive' : 'default'} className={invitation.status === 'revoked' ? undefined : WARN_ALERT_CLASS}>
              {invitation.status === 'revoked'
                ? 'This invitation was revoked by the group owner. Ask them for a new invitation if you still want to join.'
                : invitation.status === 'expired'
                  ? 'This invitation has expired. Ask the group owner for a new one.'
                  : 'This invitation was already accepted. An invitation link only works once.'}
            </Alert>
          ) : null}

          {reason === 'already_member' ? (
            <>
              <Alert className={ACCENT_ALERT_CLASS}>You are already a member of {invitation.groupName}.</Alert>
              <div className="btn-row">
                <Button asChild>
                  <Link to="/app">Open overview</Link>
                </Button>
              </div>
            </>
          ) : null}

          {canAccept && signedIn ? (
            <>
              <p className="small">
                Accepting adds you to <strong>{invitation.groupName}</strong>. Group members can see each other’s names
                and group activity. Requests are visible only to the current members who sent or received them.
                Allowance sharing stays off in Family Gateway until a provider-supported member-sharing mechanism is
                verified.
              </p>
              <div className="btn-row">
                <Button type="button" onClick={accept} disabled={busy} aria-busy={busy}>
                  {busy ? 'Joining…' : `Join ${invitation.groupName}`}
                </Button>
                <Button asChild variant="ghost">
                  <Link to="/app">Not now</Link>
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
