import * as React from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import type { AppOutletContext } from '../components/layout.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field, FieldDescription, FieldLabel } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.tsx';
import { Textarea } from '../components/ui/textarea.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { formatDate, formatDateTime, formatUsd, windowResetLabel } from '../lib/format.ts';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
import type {
  ActivityRecord,
  CreatedInvitation,
  GroupDetail,
  InvitationSummary,
  ProviderId,
  RequestSummary,
} from '../lib/types.ts';

interface GroupPayload {
  group: GroupDetail;
  invitations: InvitationSummary[];
  activity: ActivityRecord[];
}

const PROVIDER_OPTIONS: Array<{ id: ProviderId; name: string }> = [
  { id: 'anthropic', name: 'Anthropic' },
  { id: 'openai', name: 'OpenAI' },
  { id: 'openrouter', name: 'OpenRouter' },
];

type BadgeStyle = { variant: 'default' | 'secondary' | 'destructive' | 'outline'; className?: string };

const INVITATION_BADGE: Record<InvitationSummary['status'], BadgeStyle> = {
  pending: { variant: 'outline', className: WARN_BADGE_CLASS },
  accepted: { variant: 'default' },
  revoked: { variant: 'secondary' },
  expired: { variant: 'secondary' },
};

const REQUEST_BADGE: Record<RequestSummary['status'], BadgeStyle> = {
  pending: { variant: 'outline', className: WARN_BADGE_CLASS },
  approved: { variant: 'default' },
  declined: { variant: 'destructive' },
  canceled: { variant: 'secondary' },
  expired: { variant: 'secondary' },
};

const ACTION_COPY: Record<string, string> = {
  'group.created': 'created the group',
  'member.joined': 'joined the group',
  'member.left': 'left the group',
  'member.removed': 'was removed from the group',
  'request.created': 'sent an allowance request',
  'request.canceled': 'canceled a request',
  'request.declined': 'declined a request',
  'request.expired': 'had a request expire',
  'request.approved': 'approved a request',
  'share.created': 'reserved shared allowance',
};

function describeActivity(entry: ActivityRecord): string {
  const action = ACTION_COPY[entry.action] ?? entry.action;
  if (entry.action === 'member.removed') {
    const name = typeof entry.metadata?.name === 'string' ? entry.metadata.name : 'A member';
    return `${entry.actorName ?? 'The owner'} removed ${name}`;
  }
  if (entry.action === 'member.joined') {
    const name = typeof entry.metadata?.name === 'string' ? entry.metadata.name : entry.actorName ?? 'A member';
    return `${name} joined the group`;
  }
  if (entry.action === 'group.created') {
    return `${entry.actorName ?? 'The owner'} created the group`;
  }
  return `${entry.actorName ?? 'A member'} ${action}`;
}

export function GroupPage() {
  const { groupId = '' } = useParams();
  const { session } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();
  const [payload, setPayload] = React.useState<GroupPayload | null>(null);
  const [requests, setRequests] = React.useState<RequestSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = React.useState('');
  const [createdInvite, setCreatedInvite] = React.useState<CreatedInvitation | null>(null);
  const [copyState, setCopyState] = React.useState<'idle' | 'copied' | 'failed'>('idle');

  const [recipientId, setRecipientId] = React.useState('');
  const [provider, setProvider] = React.useState<ProviderId>('openrouter');
  const [percent, setPercent] = React.useState('50');
  const [message, setMessage] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const [groupRes, requestRes] = await Promise.all([
        apiRequest<GroupPayload>(`/api/groups/${encodeURIComponent(groupId)}`),
        apiRequest<{ requests: RequestSummary[] }>(`/api/groups/${encodeURIComponent(groupId)}/requests`),
      ]);
      setPayload(groupRes);
      setRequests(requestRes.requests);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  React.useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const members = payload?.group.members ?? [];
  const otherMembers = members.filter((member) => member.userId !== session.user.id);

  React.useEffect(() => {
    if (!otherMembers.some((member) => member.userId === recipientId)) {
      setRecipientId(otherMembers[0]?.userId ?? '');
    }
  }, [otherMembers, recipientId]);

  if (loading) {
    return <p className="loading-line">Opening group…</p>;
  }

  if (loadError || !payload) {
    return (
      <div className="pt-10">
        <Alert variant="destructive" role="alert">
          {loadError ?? 'That group could not be loaded.'}
        </Alert>
        <div className="btn-row mt-6">
          <Button asChild variant="outline">
            <Link to="/app">Back to your ledger</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { group, invitations, activity } = payload;
  const isOwner = group.role === 'owner';
  const memberCount = group.members.length;
  const selectedRecipient = otherMembers.find((member) => member.userId === recipientId);
  const selectedProvider = PROVIDER_OPTIONS.find((option) => option.id === provider) ?? PROVIDER_OPTIONS[0]!;
  const parsedPercent = Number(percent);

  async function runAction(id: string, work: () => Promise<void>) {
    setBusy(id);
    setActionError(null);
    setActionNote(null);
    try {
      await work();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function sendInvite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction('invite', async () => {
      const email = inviteEmail.trim();
      if (!email) throw new Error('Enter an email address to invite.');
      const result = await apiRequest<{ invitation: CreatedInvitation }>(
        `/api/groups/${encodeURIComponent(group.id)}/invitations`,
        { method: 'POST', body: { email }, csrfToken: session.csrfToken },
      );
      setCreatedInvite(result.invitation);
      setInviteEmail('');
      setCopyState('idle');
      setActionNote(`Invitation created for ${result.invitation.email}. Copy the link now — the token is only shown once.`);
      await load();
    });
  }

  async function revokeInvite(invitation: InvitationSummary) {
    await runAction(`revoke:${invitation.id}`, async () => {
      await apiRequest(
        `/api/groups/${encodeURIComponent(group.id)}/invitations/${encodeURIComponent(invitation.id)}/revoke`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      if (createdInvite?.id === invitation.id) setCreatedInvite(null);
      setActionNote(`Invitation for ${invitation.email} was revoked. The link no longer works.`);
      await load();
    });
  }

  async function removeMember(userId: string, name: string) {
    await runAction(`remove:${userId}`, async () => {
      const result = await apiRequest<{ removed: boolean; revokedShares: number; canceledRequests: number }>(
        `/api/groups/${encodeURIComponent(group.id)}/members/${encodeURIComponent(userId)}/remove`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      setActionNote(
        `Removed ${name}. ${result.canceledRequests} pending request(s) canceled and ${result.revokedShares} active share(s) stopped.`,
      );
      await load();
    });
  }

  async function leaveGroup() {
    await runAction('leave', async () => {
      await apiRequest(`/api/groups/${encodeURIComponent(group.id)}/leave`, {
        method: 'POST',
        csrfToken: session.csrfToken,
      });
      navigate('/app', { replace: true });
    });
  }

  async function sendRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction('request', async () => {
      if (!selectedRecipient) throw new Error('Invite another member before sending a request.');
      if (!Number.isInteger(parsedPercent) || parsedPercent < 1 || parsedPercent > 100) {
        throw new Error('Enter a whole percentage between 1 and 100.');
      }
      await apiRequest(`/api/groups/${encodeURIComponent(group.id)}/requests`, {
        method: 'POST',
        body: {
          recipientId: selectedRecipient.userId,
          provider: selectedProvider.id,
          percent: parsedPercent,
          message: message.trim() || undefined,
        },
        csrfToken: session.csrfToken,
      });
      setMessage('');
      setActionNote('Request sent. Nothing changes until the recipient approves.');
      await load();
    });
  }

  async function requestAction(request: RequestSummary, action: 'cancel' | 'decline') {
    await runAction(`${action}:${request.id}`, async () => {
      await apiRequest(
        `/api/groups/${encodeURIComponent(group.id)}/requests/${encodeURIComponent(request.id)}/${action}`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      setActionNote(action === 'cancel' ? 'Request canceled. No balances changed.' : 'Request declined. No balances changed.');
      await load();
    });
  }

  async function copyInviteLink() {
    if (!createdInvite) return;
    const url = `${window.location.origin}${createdInvite.invitePath}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  const inviteUrl = createdInvite ? `${window.location.origin}${createdInvite.invitePath}` : '';

  return (
    <>
      <header className="page-head">
        <p className="small muted mb-3">
          <Link to="/app">← Your ledger</Link>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{group.name}</h1>
          <Badge variant={isOwner ? 'default' : 'secondary'}>{isOwner ? 'Owner' : 'Member'}</Badge>
        </div>
        <p className="page-lede">
          Private group · {memberCount} {memberCount === 1 ? 'member' : 'members'} · Created {formatDate(group.createdAt)}.
          Only current members can see this group and its activity. Requests are visible only to current members who
          sent or received them.
        </p>
      </header>

      {actionError ? (
        <Alert variant="destructive" role="alert" className="mb-8">
          {actionError}
        </Alert>
      ) : null}
      {actionNote ? (
        <Alert className={`${ACCENT_ALERT_CLASS} mb-8`} role="status">
          {actionNote}
        </Alert>
      ) : null}

      <section className="dash-section" aria-labelledby="requests-title">
        <h2 className="section-title" id="requests-title">
          Requests
        </h2>
        <p className="section-lede">
          Ask another member for a percentage of their total allowance for the current weekly window. Requests are
          refused for providers that have not verified allowance sharing.
        </p>

        {otherMembers.length === 0 ? (
          <p className="section-lede mt-6">
            {isOwner
              ? 'Invite another member below before sending a request.'
              : 'This group has no other members yet. Ask the owner to invite someone.'}
          </p>
        ) : (
          <form className="form-panel" onSubmit={sendRequest} noValidate>
            <div className="form-grid form-grid--3">
              <Field>
                <FieldLabel htmlFor="request-recipient">Ask</FieldLabel>
                <Select value={recipientId} onValueChange={setRecipientId}>
                  <SelectTrigger id="request-recipient" className="w-full">
                    <SelectValue placeholder="Choose a member" />
                  </SelectTrigger>
                  <SelectContent>
                    {otherMembers.map((member) => (
                      <SelectItem key={member.userId} value={member.userId}>
                        {member.name} ({member.email})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="request-provider">Provider</FieldLabel>
                <Select value={provider} onValueChange={(value) => setProvider(value as ProviderId)}>
                  <SelectTrigger id="request-provider" className="w-full">
                    <SelectValue placeholder="Choose provider" />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVIDER_OPTIONS.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="request-percent">Percentage of their total allowance</FieldLabel>
                <Input
                  id="request-percent"
                  name="percent"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={100}
                  step={1}
                  value={percent}
                  onChange={(event) => setPercent(event.target.value)}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="request-message">Message (optional)</FieldLabel>
              <Textarea
                id="request-message"
                name="message"
                maxLength={240}
                placeholder="Why do you need it, and until when?"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
            </Field>

            <Alert className={WARN_ALERT_CLASS} role="status">
              <span className="block font-semibold">Before you send</span>
              <span className="block">
                Provider: <strong>{selectedProvider.name}</strong> · Recipient:{' '}
                <strong>{selectedRecipient?.name ?? '—'}</strong>
              </span>
              <span className="block">
                Amount:{' '}
                <strong>
                  {Number.isInteger(parsedPercent) && parsedPercent >= 1 && parsedPercent <= 100 ? parsedPercent : '—'}%
                </strong>{' '}
                of their <strong>total</strong> {selectedProvider.name} allowance for this window — calculated from
                their total allowance, not what is left.
              </span>
              <span className="block">
                Window resets: <strong>{windowResetLabel()}</strong>. Unused shared allowance never carries into the next
                window.
              </span>
              <span className="block mt-2">
                No launch provider has verified allowance sharing, so the server will refuse this request with an
                explanation and change no balances.
              </span>
            </Alert>

            <div className="form-actions">
              <Button type="submit" disabled={busy === 'request'} aria-busy={busy === 'request'}>
                {busy === 'request' ? 'Sending…' : 'Send request'}
              </Button>
              <span className="xs muted">Both balances stay unchanged until the recipient approves.</span>
            </div>
          </form>
        )}

        {requests.length > 0 ? (
          <div className="ledger mt-8">
            {requests.map((request) => {
              const isRecipient = request.recipientId === session.user.id;
              const isRequester = request.requesterId === session.user.id;
              const pending = request.status === 'pending';
              return (
                <div className="ledger-row" key={request.id}>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title">
                      {request.requesterName} → {request.recipientName}: {request.percent}% of {request.providerName}
                    </h3>
                    <Badge {...REQUEST_BADGE[request.status]}>{request.status}</Badge>
                  </div>
                  <p className="ledger-row__meta">
                    {formatUsd(request.requestedUnits)} of {formatUsd(request.totalAllowanceUnits)} · Window ends{' '}
                    {formatDateTime(request.windowEnd)}
                  </p>
                  {request.message ? <p className="ledger-row__body">“{request.message}”</p> : null}
                  {pending && isRequester ? (
                    <div className="btn-row">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy === `cancel:${request.id}`}
                        aria-busy={busy === `cancel:${request.id}`}
                        onClick={() => void requestAction(request, 'cancel')}
                      >
                        Cancel request
                      </Button>
                    </div>
                  ) : null}
                  {pending && isRecipient ? (
                    <div className="btn-row">
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy === `decline:${request.id}`}
                        aria-busy={busy === `decline:${request.id}`}
                        onClick={() => void requestAction(request, 'decline')}
                      >
                        Decline
                      </Button>
                      <span className="xs muted">
                        Approving is unavailable until a provider is verified for sharing.
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="small muted mt-6">
            No requests involving you in this group yet. A request you send or receive stays pending until it is
            answered or the usage window ends.
          </p>
        )}
      </section>

      <section className="dash-section" aria-labelledby="invite-title">
        <h2 className="section-title" id="invite-title">
          Invite someone
        </h2>
        <p className="section-lede">
          Only the group owner can invite people. An invitation is tied to the email address, works once, and expires
          after seven days or when revoked.
        </p>

        {isOwner ? (
          <form className="form-panel" onSubmit={sendInvite} noValidate>
            <div className="form-grid form-grid--2 items-end">
              <Field>
                <FieldLabel htmlFor="invite-email">Email address to invite</FieldLabel>
                <Input
                  id="invite-email"
                  name="email"
                  type="email"
                  autoComplete="off"
                  inputMode="email"
                  placeholder="grace@example.test"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  required
                  aria-describedby="invite-email-hint"
                />
                <FieldDescription id="invite-email-hint">They must sign in with this email.</FieldDescription>
              </Field>
              <div className="form-actions">
                <Button type="submit" disabled={busy === 'invite'} aria-busy={busy === 'invite'}>
                  {busy === 'invite' ? 'Creating invite…' : 'Create invitation'}
                </Button>
              </div>
            </div>
          </form>
        ) : (
          <Alert role="status">Only the group owner can invite or remove people in this group.</Alert>
        )}

        {createdInvite ? (
          <Alert className={`${ACCENT_ALERT_CLASS} mt-6`} role="status">
            <span className="block font-semibold">Invitation link for {createdInvite.email}</span>
            <span className="block mb-3">
              This link is shown once. Send it to them directly. It expires {formatDateTime(createdInvite.expiresAt)}.
            </span>
            <div className="form-actions">
              <Label className="sr-only" htmlFor="invite-link">
                Invitation link
              </Label>
              <Input id="invite-link" readOnly value={inviteUrl} className="font-mono text-xs" />
              <Button type="button" variant="outline" size="sm" onClick={() => void copyInviteLink()}>
                {copyState === 'copied' ? 'Copied' : 'Copy link'}
              </Button>
            </div>
            {copyState === 'failed' ? (
              <span className="block xs mt-2">
                Copying automatically failed. Select the link above and copy it manually.
              </span>
            ) : null}
          </Alert>
        ) : null}

        {isOwner && invitations.length > 0 ? (
          <div className="ledger mt-8">
            {invitations.map((invitation) => (
              <div className="ledger-row ledger-row--split" key={invitation.id}>
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title">{invitation.email}</h3>
                    <Badge {...INVITATION_BADGE[invitation.status]}>{invitation.status}</Badge>
                  </div>
                  <p className="ledger-row__meta">
                    Created {formatDateTime(invitation.createdAt)} · Expires {formatDateTime(invitation.expiresAt)}
                    {invitation.acceptedAt ? ` · Accepted ${formatDateTime(invitation.acceptedAt)}` : ''}
                    {invitation.revokedAt ? ` · Revoked ${formatDateTime(invitation.revokedAt)}` : ''}
                  </p>
                </div>
                {invitation.status === 'pending' ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy === `revoke:${invitation.id}`}
                    aria-busy={busy === `revoke:${invitation.id}`}
                    onClick={() => void revokeInvite(invitation)}
                    aria-label={`Revoke invitation for ${invitation.email}`}
                  >
                    Revoke
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="dash-section" aria-labelledby="members-title">
        <div className="dash-head">
          <div>
            <h2 className="section-title" id="members-title">
              Members
            </h2>
            <p className="section-lede">
              Removal takes effect immediately: the person loses access to the group, its requests, and any pending
              requests or active shares they were part of.
            </p>
          </div>
        </div>
        <div className="ledger">
          {group.members.map((member) => (
            <div className="ledger-row ledger-row--split" key={member.userId}>
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{member.name}</h3>
                  <Badge variant={member.role === 'owner' ? 'default' : 'secondary'}>{member.role}</Badge>
                  {member.userId === session.user.id ? <span className="xs muted">You</span> : null}
                </div>
                <p className="ledger-row__meta">
                  {member.email} · Joined {formatDate(member.joinedAt)}
                </p>
              </div>
              {isOwner && member.role !== 'owner' ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={busy === `remove:${member.userId}`}
                  aria-busy={busy === `remove:${member.userId}`}
                  onClick={() => void removeMember(member.userId, member.name)}
                  aria-label={`Remove ${member.name} from ${group.name}`}
                >
                  Remove
                </Button>
              ) : null}
            </div>
          ))}
        </div>

        <div className="mt-8">
          {isOwner && memberCount > 1 ? (
            <div className="form-actions">
              <Button type="button" variant="destructive" disabled>
                Leave group
              </Button>
              <span className="small muted">Remove the other members before leaving. A group cannot be left without an owner.</span>
            </div>
          ) : (
            <div className="form-actions">
              <Button
                type="button"
                variant="destructive"
                disabled={busy === 'leave'}
                aria-busy={busy === 'leave'}
                onClick={() => void leaveGroup()}
              >
                {busy === 'leave' ? 'Leaving…' : isOwner ? 'Delete group' : 'Leave group'}
              </Button>
              <span className="small muted">
                {isOwner
                  ? 'You are the only member, so leaving deletes this group.'
                  : 'Leaving removes your access immediately and cancels pending requests you were part of.'}
              </span>
            </div>
          )}
        </div>
      </section>

      <section className="dash-section" aria-labelledby="activity-title">
        <h2 className="section-title" id="activity-title">
          Activity
        </h2>
        <p className="section-lede">
          What happened in this group, newest first. Invitation details are kept owner-only and never appear here for
          members.
        </p>
        {activity.length === 0 ? (
          <p className="small muted mt-6">Nothing has happened in this group yet.</p>
        ) : (
          <ul className="ledger mt-6 list-none p-0">
            {activity.map((entry) => (
              <li className="ledger-row ledger-row--split" key={entry.id}>
                <span className="small">{describeActivity(entry)}</span>
                <span className="xs muted num">{formatDateTime(entry.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
