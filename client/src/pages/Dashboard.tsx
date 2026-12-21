import * as React from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import type { AppOutletContext } from '../components/layout.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field, FieldDescription, FieldError, FieldLabel } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import {
  mergeLoadedConnections,
  refreshConnectionSnapshot,
  refreshFailureMessage,
  replaceConnection,
  type RefreshedConnection,
} from '../lib/connections.ts';
import { formatDateTime, formatUsd, formatResetTime } from '../lib/format.ts';
import { formatExpiredReset, formatLastVerified, isPastTimestamp, usageSnapshotState } from '../lib/usage-status.ts';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS, capabilityBadge, type BadgeStyle } from '../lib/ui.ts';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import type {
  ConnectionView,
  GroupDetail,
  GroupSummary,
  NotificationRecord,
  ProviderInfo,
  RequestSummary,
} from '../lib/types.ts';

interface DashboardData {
  groups: GroupSummary[];
  providers: ProviderInfo[];
  connections: ConnectionView[];
  requests: RequestSummary[];
  notifications: NotificationRecord[];
  unreadCount: number;
}

const STATUS_BADGE: Record<RequestSummary['status'], BadgeStyle> = {
  pending: { variant: 'outline', className: WARN_BADGE_CLASS },
  approved: { variant: 'default' },
  declined: { variant: 'destructive' },
  canceled: { variant: 'secondary' },
  expired: { variant: 'secondary' },
};

function usageSummary(
  connection: ConnectionView,
  now = new Date(),
): { label: string; figure: string; detail: string; expired: boolean } {
  const usage = connection.usage;
  const state = usageSnapshotState(connection, now);
  if (connection.tracking.capability !== 'supported') {
    return {
      label: 'Limit unknown',
      figure: 'No balance shown',
      detail: `${connection.providerName} usage tracking is not available yet. This connection only proves the API key works.`,
      expired: false,
    };
  }
  if (usage.needsRefresh) {
    return {
      label: 'Unverified snapshot',
      figure: 'Refresh required',
      detail: usage.note,
      expired: false,
    };
  }
  if (!usage.providerLimitKnown || usage.limitUnits === null) {
    return {
      label: 'Limit unknown',
      figure: usage.usedUnits !== null ? `${formatUsd(usage.usedUnits)} spent to date` : 'No balance shown',
      detail: usage.note,
      expired: false,
    };
  }
  const figure =
    usage.remainingUnits !== null
      ? `${formatUsd(usage.remainingUnits)} remaining${usage.remainingCalculated ? ' (calculated)' : ''}`
      : 'Remaining unknown';
  const figuresDetail = `${usage.usedUnits !== null ? `${formatUsd(usage.usedUnits)} used` : 'Spend unknown'} of ${formatUsd(usage.limitUnits)}.${usage.remainingCalculated ? ' Remaining calculated from the reported limit minus reported spend.' : ''}`;
  if (state === 'expired') {
    return {
      label: 'Last verified snapshot',
      figure,
      detail: `${figuresDetail} ${formatExpiredReset(usage)}. ${formatLastVerified(connection.verifiedAt)}. Stored figures are stale and not current until you refresh.`,
      expired: true,
    };
  }
  return {
    label: 'Provider-reported limit',
    figure,
    detail: `${figuresDetail} ${formatResetTime(usage.resetsAt, usage.resetTimeEstimated)}.`,
    expired: false,
  };
}

interface ReportedAllowance {
  id: string;
  name: string;
  limitUnits: number;
  usedUnits: number | null;
  remainingUnits: number | null;
  remainingCalculated: boolean;
  usedPercent: number | null;
  expired: boolean;
  verifiedAt: string | null;
}

function allowanceBarWidth(used: number, limit: number): string {
  return `${Math.min(100, Math.max(0, (used / limit) * 100))}%`;
}

function reportedAllowance(connection: ConnectionView, now = new Date()): ReportedAllowance | null {
  const usage = connection.usage;
  const state = usageSnapshotState(connection, now);
  const knownLimit = usage.providerLimitKnown && usage.limitUnits !== null && usage.limitUnits > 0;
  if (state === 'limit-unknown' || state === 'unverified' || !knownLimit || usage.limitUnits === null) return null;
  return {
    id: connection.id,
    name: `${connection.providerName} · ${connection.label}`,
    limitUnits: usage.limitUnits,
    usedUnits: usage.usedUnits,
    remainingUnits: usage.remainingUnits,
    remainingCalculated: usage.remainingCalculated,
    usedPercent: usage.usedUnits === null ? null : (usage.usedUnits / usage.limitUnits) * 100,
    expired: state === 'expired',
    verifiedAt: connection.verifiedAt,
  };
}

function lastVerifiedContext(connections: ConnectionView[]): string {
  if (connections.some((connection) => !connection.verifiedAt)) return 'last verified time unknown';
  const verifiedLabels = new Set(connections.map((connection) => formatDateTime(connection.verifiedAt as string)));
  if (verifiedLabels.size > 1) return 'last verified varies by connection';
  const verifiedAt = connections[0]?.verifiedAt ?? null;
  return verifiedAt ? `last verified ${formatDateTime(verifiedAt)}` : 'last verified time unknown';
}

function usageWindowBadges(
  activeConnections: ConnectionView[],
  now = new Date(),
): { daily: string; weekly: string; dailyExpired: boolean; weeklyExpired: boolean } {
  const tracking = activeConnections.filter((connection) => connection.tracking.capability === 'supported');
  const reported = tracking.filter((connection) => connection.usage.providerLimitKnown);
  const daily = reported.filter((connection) => connection.usage.resetCadence === 'daily');
  const weekly = reported.filter(
    (connection) => connection.usage.resetCadence === 'weekly' && connection.usage.limitUnits !== null,
  );

  let dailyLabel = 'Not available';
  let dailyExpired = false;
  if (daily.length > 0) {
    const hasUnknownReset = daily.some((connection) => !connection.usage.resetsAt);
    const hasExpiredReset = daily.some((connection) => isPastTimestamp(connection.usage.resetsAt, now));
    if (hasExpiredReset) {
      dailyExpired = true;
      dailyLabel = hasUnknownReset
        ? `Estimate expired · refresh to update · reset time unknown for other connections · ${lastVerifiedContext(daily)}`
        : `Estimate expired · refresh to update · ${lastVerifiedContext(daily)}`;
    } else if (hasUnknownReset) {
      dailyLabel = 'Reset time unknown';
    } else {
      const resetTimes = new Set(daily.map((connection) => connection.usage.resetsAt));
      if (resetTimes.size > 1) {
        dailyLabel = 'Resets vary by connection';
      } else {
        const resetAt = daily[0]?.usage.resetsAt ?? null;
        const estimated = daily.some((connection) => connection.usage.resetTimeEstimated);
        dailyLabel = resetAt
          ? `${estimated ? 'Estimated reset' : 'Resets'} ${formatDateTime(resetAt)}`
          : 'Reset time unknown';
      }
    }
  }

  let weeklyLabel = 'Not available';
  let weeklyExpired = false;
  if (weekly.length > 0) {
    const limits = new Set(weekly.map((connection) => connection.usage.limitUnits));
    let limitLabel: string;
    if (limits.size === 1) {
      const limit = weekly[0]?.usage.limitUnits ?? null;
      limitLabel = limit !== null ? `${formatUsd(limit)} provider-reported` : 'Unknown';
    } else {
      limitLabel = 'Reported limits vary by connection';
    }
    if (limitLabel === 'Unknown') {
      weeklyLabel = 'Unknown';
    } else {
      const expired = weekly.some((connection) => isPastTimestamp(connection.usage.resetsAt, now));
      weeklyExpired = expired;
      const freshness = `${expired ? 'estimate expired · refresh to update · ' : ''}${lastVerifiedContext(weekly)}`;
      weeklyLabel = `${limitLabel} · ${freshness}`;
    }
  } else if (tracking.length > 0) {
    weeklyLabel = 'Unknown';
  }

  return { daily: dailyLabel, weekly: weeklyLabel, dailyExpired, weeklyExpired };
}

function AllowanceOverview({ activeConnections }: { activeConnections: ConnectionView[] }) {
  const rows = activeConnections.flatMap((connection) => {
    const row = reportedAllowance(connection);
    return row ? [row] : [];
  });

  return (
    <div className="overview-panel">
      <div className="overview-head">
        <div>
          <h2 className="overview-title">
            <span className="status-dot status-dot--accent" aria-hidden="true" />
            Allowance overview
          </h2>
          <p className="small muted mt-1">
            Provider-reported limits only. An unknown limit is never shown as a confirmed balance.
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="allowance-empty">
          <p className="allowance-empty__title">No reported limit to show yet</p>
          <p className="small muted">
            Limits appear only when the provider reports them. Refresh an OpenRouter snapshot or connect a provider key
            to see what the provider actually reports.
          </p>
          <Button asChild variant="outline" size="sm">
            <Link to="/app/providers">{activeConnections.length === 0 ? 'Connect a provider' : 'Manage providers'}</Link>
          </Button>
        </div>
      ) : (
        <div className="allowance-board">
          {rows.map((row) => {
            const usedLabel = row.usedUnits === null ? 'Spend unknown' : `Used ${formatUsd(row.usedUnits)}`;
            const percentLabel =
              row.usedPercent === null ? 'Spend not reported' : `${Math.round(row.usedPercent)}% of reported limit used`;
            return (
              <div className="allowance-item" key={row.id}>
                <div className="allowance-item__head">
                  <span className="allowance-item__name">
                    {row.name}
                  </span>
                  <span className="overview-meta">{percentLabel}</span>
                </div>
                {row.expired ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className={`${WARN_BADGE_CLASS} usage-warning-badge`}>
                      Estimate expired · refresh to update
                    </Badge>
                    <span className="xs muted">{formatLastVerified(row.verifiedAt)} · stored figures are not current.</span>
                  </div>
                ) : null}
                <p className="allowance-item__value">
                  {row.remainingUnits === null ? 'Unknown' : formatUsd(row.remainingUnits)}
                  <span className="allowance-item__unit">
                    {row.remainingUnits === null
                      ? row.expired
                        ? ' remaining · last verified'
                        : ' remaining'
                      : row.expired
                        ? ` last verified remaining${row.remainingCalculated ? ' · calculated' : ''}`
                        : ` remaining${row.remainingCalculated ? ' · calculated' : ''}`}
                  </span>
                </p>
                {row.usedUnits !== null && row.usedPercent !== null ? (
                  <div
                    className="allowance-meter"
                    role="img"
                    aria-label={
                      row.expired
                        ? `Last verified ${formatUsd(row.usedUnits)} used of ${formatUsd(row.limitUnits)} reported limit; estimate expired`
                        : `${formatUsd(row.usedUnits)} used of ${formatUsd(row.limitUnits)} reported limit`
                    }
                  >
                    <span
                      className={`allowance-meter__fill${row.expired ? ' allowance-meter__fill--stale' : ''}`}
                      style={{ width: allowanceBarWidth(row.usedUnits, row.limitUnits) }}
                    />
                  </div>
                ) : (
                  <div className="allowance-meter allowance-meter--empty" aria-hidden="true" />
                )}
                <div className="allowance-scale">
                  <span>{usedLabel}</span>
                  <span>Reported limit {formatUsd(row.limitUnits)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DashboardPage() {
  useDocumentTitle('Overview');
  const { session } = useOutletContext<AppOutletContext>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const focusIntent = searchParams.get('focus');
  const handledFocusIntent = React.useRef<string | null>(null);
  const [data, setData] = React.useState<DashboardData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);
  const [groupName, setGroupName] = React.useState('');
  const [groupError, setGroupError] = React.useState<string | null>(null);
  const [creatingGroup, setCreatingGroup] = React.useState(false);
  const groupInputRef = React.useRef<HTMLInputElement>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [refreshingIds, setRefreshingIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const loadSequence = React.useRef(0);
  const refreshVersion = React.useRef(0);
  const refreshedConnections = React.useRef(new Map<string, RefreshedConnection>());

  const load = React.useCallback(async () => {
    const sequence = ++loadSequence.current;
    const refreshWatermark = refreshVersion.current;
    try {
      const [groupsRes, providersRes, requestsRes, notificationsRes] = await Promise.all([
        apiRequest<{ groups: GroupSummary[] }>('/api/groups'),
        apiRequest<{ providers: ProviderInfo[]; connections: ConnectionView[] }>('/api/providers'),
        apiRequest<{ requests: RequestSummary[] }>('/api/requests'),
        apiRequest<{ notifications: NotificationRecord[]; unreadCount: number }>('/api/notifications'),
      ]);
      if (sequence !== loadSequence.current) return;
      setData({
        groups: groupsRes.groups,
        providers: providersRes.providers,
        connections: mergeLoadedConnections(
          providersRes.connections,
          refreshedConnections.current,
          refreshWatermark,
        ),
        requests: requestsRes.requests,
        notifications: notificationsRes.notifications,
        unreadCount: notificationsRes.unreadCount,
      });
      setLoadError(null);
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(errorMessage(error));
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    if (!data || !focusIntent || handledFocusIntent.current === focusIntent) return;
    if (focusIntent === 'create-family') {
      handledFocusIntent.current = focusIntent;
      const input = document.getElementById('group-name') as HTMLInputElement | null;
      if (input) {
        input.scrollIntoView({ block: 'center', behavior: 'instant' });
        input.focus({ preventScroll: true });
      }
    } else if (focusIntent === 'join-family') {
      handledFocusIntent.current = focusIntent;
      const heading = document.getElementById('groups-title');
      if (heading) {
        if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
        heading.scrollIntoView({ block: 'start', behavior: 'instant' });
        heading.focus({ preventScroll: true });
      }
    }
  }, [data, focusIntent]);

  async function createGroup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError(null);
    setActionNote(null);
    setGroupError(null);
    const name = groupName.trim();
    if (name.length < 2) {
      setGroupError('Give the group a name of at least 2 characters.');
      groupInputRef.current?.focus();
      return;
    }
    setCreatingGroup(true);
    try {
      const result = await apiRequest<{ group: GroupDetail }>('/api/groups', {
        method: 'POST',
        body: { name },
        csrfToken: session.csrfToken,
      });
      navigate(`/app/groups/${result.group.id}`);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setCreatingGroup(false);
    }
  }

  async function markNotificationRead(id: string) {
    setBusyId(id);
    setActionError(null);
    setActionNote(null);
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST', csrfToken: session.csrfToken });
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyId(null);
    }
  }

  async function markAllRead() {
    setBusyId('all');
    setActionError(null);
    setActionNote(null);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST', csrfToken: session.csrfToken });
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyId(null);
    }
  }

  async function decideRequest(request: RequestSummary, action: 'cancel' | 'decline') {
    setBusyId(request.id);
    setActionError(null);
    setActionNote(null);
    try {
      await apiRequest(`/api/groups/${request.groupId}/requests/${request.id}/${action}`, {
        method: 'POST',
        csrfToken: session.csrfToken,
      });
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyId(null);
    }
  }

  async function refreshConnection(connection: ConnectionView) {
    setRefreshingIds((current) => new Set(current).add(connection.id));
    setActionError(null);
    setActionNote(null);
    try {
      const updated = await refreshConnectionSnapshot(connection.id, session.csrfToken);
      const version = ++refreshVersion.current;
      refreshedConnections.current.set(updated.id, { version, connection: updated });
      setData((current) =>
        current ? { ...current, connections: replaceConnection(current.connections, updated) } : current,
      );
      setActionNote(`Refreshed ${updated.label}. ${updated.usage.note}`);
    } catch (error) {
      setActionError(refreshFailureMessage(connection, error));
    } finally {
      setRefreshingIds((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
    }
  }

  if (loading) {
    return (
      <p className="loading-line" role="status">
        Opening your overview…
      </p>
    );
  }

  if (!data) {
    return (
      <div className="pt-10">
        <Alert variant="destructive" role="alert">
          {loadError ?? 'Could not load your overview.'}
        </Alert>
        <div className="btn-row mt-6">
          <Button type="button" variant="outline" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const activeConnections = data.connections.filter((connection) => connection.status === 'active');
  const incomingPending = data.requests.filter(
    (request) => request.recipientId === session.user.id && request.status === 'pending',
  );
  const outgoingPending = data.requests.filter(
    (request) => request.requesterId === session.user.id && request.status === 'pending',
  );
  const history = data.requests.filter((request) => request.status !== 'pending');
  const ownedGroups = data.groups.filter((group) => group.role === 'owner').length;
  const disconnectedCount = data.connections.length - activeConnections.length;
  const pendingTotal = incomingPending.length + outgoingPending.length;
  const windowStatus = usageWindowBadges(activeConnections);

  const stats = [
    {
      label: 'Active connections',
      value: activeConnections.length,
      meta: disconnectedCount > 0 ? `${disconnectedCount} disconnected` : 'All stored connections active',
    },
    {
      label: 'Groups',
      value: data.groups.length,
      meta: data.groups.length === 0 ? 'None joined yet' : `${ownedGroups} owned by you`,
    },
    {
      label: 'Pending requests',
      value: pendingTotal,
      meta: pendingTotal === 0 ? 'None waiting' : `${incomingPending.length} incoming · ${outgoingPending.length} outgoing`,
    },
    {
      label: 'Unread',
      value: data.unreadCount,
      meta: data.notifications.length === 0 ? 'No notifications yet' : `${data.notifications.length} in total`,
    },
  ];

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Overview</h1>
        <p className="page-lede">Your groups, provider connections, requests, and notifications in one place.</p>
        <div className="dashboard-windows" role="group" aria-label="Usage windows">
          <Badge variant="outline" className={windowStatus.dailyExpired ? WARN_BADGE_CLASS : undefined}>
            Daily usage window: {windowStatus.daily}
          </Badge>
          <Badge variant="outline" className={windowStatus.weeklyExpired ? WARN_BADGE_CLASS : undefined}>
            Weekly window limit: {windowStatus.weekly}
          </Badge>
        </div>
      </header>

      <Alert className={WARN_ALERT_CLASS} role="status">
        <span className="block font-semibold">Sharing is off for now.</span>
        Family Gateway has no verified provider-supported member-sharing mechanism for any launch provider. There is no
        request form while sharing is gated; open a group to see why each provider is unavailable. No balances change,
        and Family Gateway never falls back to spending a provider key without consent.{' '}
        <Link to="/app/providers">See what each connection supports</Link>.
      </Alert>

      {loadError ? (
        <Alert variant="destructive" className="mt-6" role="alert">
          {loadError}
          <div className="btn-row mt-3">
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert variant="destructive" className="mt-6" role="alert">
          {actionError}
        </Alert>
      ) : null}
      {actionNote ? (
        <Alert className={`${ACCENT_ALERT_CLASS} mt-6`} role="status">
          {actionNote}
        </Alert>
      ) : null}

      <section className="overview-grid" aria-label="Usage overview">
        <AllowanceOverview activeConnections={activeConnections} />
        <section className="stat-stack" aria-label="At a glance">
          {stats.map((stat) => (
            <div className="stat-card" key={stat.label}>
              <span className="stat-card__label">{stat.label}</span>
              <span className="stat-card__figure">{stat.value}</span>
              <span className="stat-card__meta">{stat.meta}</span>
            </div>
          ))}
        </section>
      </section>

      <section className="dash-section" aria-labelledby="groups-title">
        <div className="dash-head">
          <div>
            <h2 className="section-title" id="groups-title">
              Groups
            </h2>
            <p className="section-lede">
              Only current members can see the group and its activity, and only members who sent or received a request
              can see it; the owner can invite, revoke, or remove people.
            </p>
          </div>
        </div>

        <form className="form-panel" onSubmit={createGroup} noValidate>
          <div className="form-grid form-grid--2 items-end">
            <Field>
              <FieldLabel htmlFor="group-name">New group name</FieldLabel>
              <Input
                ref={groupInputRef}
                id="group-name"
                name="group"
                value={groupName}
                onChange={(event) => {
                  setGroupName(event.target.value);
                  if (groupError) setGroupError(null);
                }}
                maxLength={60}
                placeholder="Lovelace House"
                required
                aria-invalid={groupError ? true : undefined}
                aria-describedby={groupError ? 'group-name-hint group-name-error' : 'group-name-hint'}
              />
              <FieldDescription id="group-name-hint">
                2 to 60 characters. You become the owner.
              </FieldDescription>
              {groupError ? <FieldError id="group-name-error">{groupError}</FieldError> : null}
            </Field>
            <div className="form-actions">
              <Button type="submit" disabled={creatingGroup} aria-busy={creatingGroup}>
                {creatingGroup ? 'Creating…' : 'Create private group'}
              </Button>
            </div>
          </div>
        </form>

        {data.groups.length === 0 ? (
          <p className="empty-note">
            You are not in a group yet. Create one above, or open an invitation link someone sent you.
          </p>
        ) : (
          <div className="ledger mt-5">
            {data.groups.map((group) => (
              <div className="ledger-row ledger-row--split" key={group.id}>
                <div className="entity">
                  <span className="avatar-tile" aria-hidden="true">
                    {group.name.trim().charAt(0).toUpperCase() || 'G'}
                  </span>
                  <div>
                    <h3 className="ledger-row__title">{group.name}</h3>
                    <p className="ledger-row__meta">
                      {group.role === 'owner' ? 'You own this group' : 'You are a member'} · {group.memberCount}{' '}
                      {group.memberCount === 1 ? 'member' : 'members'}
                    </p>
                  </div>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link to={`/app/groups/${group.id}`}>Open group</Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="dash-section" aria-labelledby="requests-title">
        <h2 className="section-title" id="requests-title">
          Requests
        </h2>
        <p className="section-lede">
          Requests ask for a percentage of another member’s allowance for the current window; nothing moves without
          approval, sharing stays gated, and only requests involving you appear.
        </p>

        {incomingPending.length > 0 ? (
          <div className="mb-6">
            <h3 className="ledger-row__title mb-2">Incoming requests</h3>
            <div className="ledger">
              {incomingPending.map((request) => (
                <div className="ledger-row ledger-row--split" key={request.id}>
                  <div>
                    <p className="ledger-row__title">
                      {request.requesterName} asked for {request.percent}% of your {request.providerName} allowance
                    </p>
                    <p className="ledger-row__meta">
                      {formatUsd(request.requestedUnits)} of {formatUsd(request.totalAllowanceUnits)} · Resets{' '}
                      {formatDateTime(request.windowEnd)}
                    </p>
                    <p className="ledger-row__body">
                      You would keep {formatUsd(request.totalAllowanceUnits - request.requestedUnits)} of that provider
                      allowance. Approving stays unavailable until Family Gateway verifies a provider-supported
                      member-sharing mechanism; you can decline the request now.
                    </p>
                  </div>
                  <div className="btn-row">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={busyId === request.id}
                      aria-busy={busyId === request.id}
                      onClick={() => void decideRequest(request, 'decline')}
                    >
                      Decline
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {outgoingPending.length > 0 ? (
          <div className="mb-6">
            <h3 className="ledger-row__title mb-2">Your pending requests</h3>
            <div className="ledger">
              {outgoingPending.map((request) => (
                <div className="ledger-row ledger-row--split" key={request.id}>
                  <div>
                    <p className="ledger-row__title">
                      You asked {request.recipientName} for {request.percent}% of their {request.providerName} allowance
                    </p>
                    <p className="ledger-row__meta">
                      {formatUsd(request.requestedUnits)} of {formatUsd(request.totalAllowanceUnits)} · Resets{' '}
                      {formatDateTime(request.windowEnd)}
                    </p>
                  </div>
                  <div className="btn-row">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyId === request.id}
                      aria-busy={busyId === request.id}
                      onClick={() => void decideRequest(request, 'cancel')}
                    >
                      Cancel request
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {data.requests.length === 0 ? (
          <p className="empty-note">
            No requests involving you yet. Open a group to see why sharing is unavailable for each provider. Requests
            can be sent only after Family Gateway verifies a provider-supported member-sharing mechanism.
          </p>
        ) : (
          <div className="ledger">
            {[...incomingPending, ...outgoingPending, ...history].map((request) => (
              <div className="ledger-row" key={request.id}>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">
                    {request.requesterName} → {request.recipientName}: {request.percent}% of {request.providerName}
                  </h3>
                  <Badge {...STATUS_BADGE[request.status]}>{request.status}</Badge>
                </div>
                <p className="ledger-row__meta">
                  Requested {formatUsd(request.requestedUnits)} of {formatUsd(request.totalAllowanceUnits)} · Window
                  resets {formatDateTime(request.windowEnd)}
                </p>
                {request.decidedAt ? (
                  <p className="ledger-row__meta">
                    {request.status === 'approved' ? 'Approved' : request.status === 'declined' ? 'Declined' : 'Canceled'}{' '}
                    {formatDateTime(request.decidedAt)}
                  </p>
                ) : null}
                {request.expiredAt ? (
                  <p className="ledger-row__meta">Expired {formatDateTime(request.expiredAt)} because the window ended</p>
                ) : null}
                {request.message ? <p className="ledger-row__body">“{request.message}”</p> : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="dash-section" aria-labelledby="allowances-title">
        <div className="dash-head">
          <div>
            <h2 className="section-title" id="allowances-title">
              Provider allowances
            </h2>
            <p className="section-lede">
              Limits appear only when the provider reports them; an unknown limit is never shown as a balance, and any
              gateway-set limit would be labelled a gateway limit.
            </p>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link to="/app/providers">Manage providers</Link>
          </Button>
        </div>

        {activeConnections.length === 0 ? (
          <p className="empty-note">
            No active provider connections; connect an OpenRouter key to see provider-reported spend and limits, or
            verify an Anthropic or OpenAI key.
          </p>
        ) : (
          <div className="ledger">
            {activeConnections.map((connection) => {
              const usage = usageSummary(connection);
              const refreshing = refreshingIds.has(connection.id);
              const reported = reportedAllowance(connection);
              return (
                <article
                  className="ledger-row"
                  key={connection.id}
                  aria-labelledby={`dashboard-connection-${connection.id}`}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title" id={`dashboard-connection-${connection.id}`}>
                      {connection.providerName} · {connection.label}
                    </h3>
                    <Badge {...capabilityBadge(connection)}>{connection.capabilityLabel}</Badge>
                  </div>
                  <p className="ledger-row__meta">
                    Key {connection.credentialHint} · Sharing{' '}
                    {connection.sharing.capability === 'supported' ? 'supported' : 'not available'}
                    {connection.verifiedAt ? ` · Last verified ${formatDateTime(connection.verifiedAt)}` : ''}
                  </p>
                  <div className="mt-1">
                    {usage.expired ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className={`${WARN_BADGE_CLASS} usage-warning-badge`}>
                          Estimate expired · refresh to update
                        </Badge>
                        <span className="xs muted">{formatLastVerified(connection.verifiedAt)} · stored figures are not current.</span>
                      </div>
                    ) : null}
                    <p className="stat-line">
                      <span>{usage.label}</span>
                      <strong>{usage.figure}</strong>
                    </p>
                    <p className="ledger-row__body mt-1">{usage.detail}</p>
                  </div>
                  {reported && reported.usedUnits !== null && reported.usedPercent !== null ? (
                    <div className="usage-meter" aria-hidden="true">
                      <div className="allowance-meter">
                        <span
                          className={`allowance-meter__fill${reported.expired ? ' allowance-meter__fill--stale' : ''}`}
                          style={{ width: allowanceBarWidth(reported.usedUnits, reported.limitUnits) }}
                        />
                      </div>
                      <div className="allowance-scale">
                        <span>Used {formatUsd(reported.usedUnits)}</span>
                        <span>Reported limit {formatUsd(reported.limitUnits)}</span>
                      </div>
                    </div>
                  ) : null}
                  {connection.tracking.capability === 'supported' ? (
                    <div className="btn-row mt-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={refreshing}
                        aria-busy={refreshing}
                        onClick={() => void refreshConnection(connection)}
                        aria-label={`Refresh ${connection.label}`}
                      >
                        {refreshing ? 'Refreshing…' : 'Refresh usage'}
                      </Button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="dash-section" aria-labelledby="notifications-title">
        <div className="dash-head">
          <div>
            <h2 className="section-title" id="notifications-title">
              Notifications{' '}
              {data.unreadCount > 0 ? (
                <Badge variant="default" className="align-middle">
                  {data.unreadCount} unread
                </Badge>
              ) : null}
            </h2>
            <p className="section-lede">
              Invitations, group changes, and request decisions that involve you appear here, private to your account.
            </p>
          </div>
          {data.unreadCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void markAllRead()}
              disabled={busyId === 'all'}
              aria-busy={busyId === 'all'}
            >
              Mark all read
            </Button>
          ) : null}
        </div>

        {data.notifications.length === 0 ? (
          <p className="empty-note">
            No notifications yet — accept an invitation or join a group and updates will appear here.
          </p>
        ) : (
          <ul className="ledger list-none p-0">
            {data.notifications.map((notification) => (
              <li
                className={`notice-item${notification.readAt ? '' : ' notice-item--unread'}`}
                key={notification.id}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="notice-title">{notification.title}</span>
                  <span className="xs muted num">{formatDateTime(notification.createdAt)}</span>
                </div>
                <p className="notice-body">{notification.body}</p>
                <div className="flex flex-wrap items-center gap-4">
                  {notification.link ? (
                    <Button asChild variant="link" className="h-auto justify-start px-0">
                      <Link to={notification.link}>Open</Link>
                    </Button>
                  ) : null}
                  {!notification.readAt ? (
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto px-0"
                      onClick={() => void markNotificationRead(notification.id)}
                      disabled={busyId === notification.id}
                    >
                      {busyId === notification.id ? 'Saving…' : 'Mark read'}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
