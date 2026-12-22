'use client';

import * as React from 'react';
import { Link } from '../lib/router.tsx';
import { useAppOutletContext, type AppOutletContext } from '../components/layout.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field, FieldDescription, FieldError, FieldLabel } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select.tsx';
import { ApiError, apiRequest, errorMessage } from '../lib/api.ts';
import {
  mergeLoadedConnections,
  refreshConnectionSnapshot,
  refreshFailureMessage,
  replaceConnection,
  type RefreshedConnection,
} from '../lib/connections.ts';
import { formatDateTime, formatResetTime, formatUsd } from '../lib/format.ts';
import { formatExpiredReset, formatLastVerified, usageSnapshotState } from '../lib/usage-status.ts';
import { ACCENT_ALERT_CLASS, WARN_BADGE_CLASS, capabilityBadge, sharingCapabilityBadge } from '../lib/ui.ts';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import type { ConnectionView, ProviderId, ProviderInfo } from '../lib/types.ts';

function isKeyRejectionError(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'provider_key_rejected' || error.code === 'invalid_api_key');
}

function UsageBlock({ connection }: { connection: ConnectionView }) {
  const usage = connection.usage;
  const state = usageSnapshotState(connection);
  if (connection.tracking.capability !== 'supported') {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="outline" className={WARN_BADGE_CLASS}>
            Limit unknown
          </Badge>
          <span className="small muted">No balance is shown for this provider.</span>
        </div>
        <p className="ledger-row__body mt-2">{connection.tracking.reason}</p>
      </div>
    );
  }

  if (usage.needsRefresh) {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="outline" className={WARN_BADGE_CLASS}>
            Unverified snapshot
          </Badge>
          <span className="small muted">Stored usage is hidden until you refresh this connection.</span>
        </div>
        <p className="ledger-row__body mt-2">{usage.note}</p>
      </div>
    );
  }

  if (!usage.providerLimitKnown || usage.limitUnits === null) {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="outline" className={WARN_BADGE_CLASS}>
            Limit unknown
          </Badge>
          <span className="small muted">Remaining balance unknown — not a confirmed amount.</span>
        </div>
        <div className="stat-line mt-2">
          <span>
            Spend to date: <strong>{usage.usedUnits !== null ? formatUsd(usage.usedUnits) : 'Unknown'}</strong>
          </span>
          <span>Provider limit: unknown</span>
        </div>
        <p className="ledger-row__body mt-2">{usage.note}</p>
      </div>
    );
  }

  if (state === 'expired') {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="outline" className={`${WARN_BADGE_CLASS} usage-warning-badge`}>
            Estimate expired · refresh to update
          </Badge>
          <span className="small muted">
            {formatLastVerified(connection.verifiedAt)} · stored figures are stale and not current.
          </span>
        </div>
        <div className="stat-line mt-2">
          <span>
            Limit: <strong>{formatUsd(usage.limitUnits)}</strong>
          </span>
          <span>
            Used: <strong>{usage.usedUnits !== null ? formatUsd(usage.usedUnits) : 'Unknown'}</strong>
          </span>
          <span>
            {usage.remainingUnits === null ? (
              <>
                Remaining: <strong>Unknown</strong>
              </>
            ) : usage.remainingCalculated ? (
              <>
                Calculated last verified remaining: <strong>{formatUsd(usage.remainingUnits)}</strong>
              </>
            ) : (
              <>
                Last verified remaining: <strong>{formatUsd(usage.remainingUnits)}</strong>
              </>
            )}
          </span>
          <span>{formatExpiredReset(usage)}</span>
        </div>
        {usage.usedUnits !== null && usage.limitUnits > 0 ? (
          <div
            className="usage-meter"
            role="img"
            aria-label={`Last verified ${formatUsd(usage.usedUnits)} used of ${formatUsd(usage.limitUnits)} reported limit; estimate expired`}
          >
            <div className="allowance-meter">
              <span
                className="allowance-meter__fill allowance-meter__fill--stale"
                style={{ width: `${Math.min(100, Math.max(0, (usage.usedUnits / usage.limitUnits) * 100))}%` }}
              />
            </div>
            <div className="allowance-scale">
              <span>Last verified used {formatUsd(usage.usedUnits)}</span>
              <span>Reported limit {formatUsd(usage.limitUnits)}</span>
            </div>
          </div>
        ) : null}
        <p className="ledger-row__body mt-2">
          {usage.note} Stored figures are from the last verified snapshot and are not current until you refresh.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant="default">Provider-reported limit</Badge>
        <span className="xs muted">Reported by {connection.providerName}, not set by Family Gateway.</span>
      </div>
      <div className="stat-line mt-2">
        <span>
          Limit: <strong>{formatUsd(usage.limitUnits)}</strong>
        </span>
        <span>
          Used: <strong>{usage.usedUnits !== null ? formatUsd(usage.usedUnits) : 'Unknown'}</strong>
        </span>
        <span>
          {usage.remainingUnits === null ? (
            <>
              Remaining: <strong>Unknown</strong>
            </>
          ) : usage.remainingCalculated ? (
            <>
              Calculated remaining: <strong>{formatUsd(usage.remainingUnits)}</strong>
            </>
          ) : (
            <>
              Remaining: <strong>{formatUsd(usage.remainingUnits)}</strong>
            </>
          )}
        </span>
        <span>{formatResetTime(usage.resetsAt, usage.resetTimeEstimated)}</span>
      </div>
      {usage.usedUnits !== null && usage.limitUnits > 0 ? (
        <div
          className="usage-meter"
          role="img"
          aria-label={`${formatUsd(usage.usedUnits)} used of ${formatUsd(usage.limitUnits)} reported limit`}
        >
          <div className="allowance-meter">
            <span
              className="allowance-meter__fill"
              style={{ width: `${Math.min(100, Math.max(0, (usage.usedUnits / usage.limitUnits) * 100))}%` }}
            />
          </div>
          <div className="allowance-scale">
            <span>Used {formatUsd(usage.usedUnits)}</span>
            <span>Reported limit {formatUsd(usage.limitUnits)}</span>
          </div>
        </div>
      ) : null}
      <p className="ledger-row__body mt-2">{usage.note}</p>
    </div>
  );
}

export function ProvidersPage() {
  useDocumentTitle('Provider connections');
  const { session } = useAppOutletContext();
  const [providers, setProviders] = React.useState<ProviderInfo[]>([]);
  const [connections, setConnections] = React.useState<ConnectionView[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [refreshingIds, setRefreshingIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const loadSequence = React.useRef(0);
  const refreshVersion = React.useRef(0);
  const refreshedConnections = React.useRef(new Map<string, RefreshedConnection>());

  const [provider, setProvider] = React.useState<ProviderId>('openrouter');
  const [apiKey, setApiKey] = React.useState('');
  const [label, setLabel] = React.useState('');
  const [connectKeyError, setConnectKeyError] = React.useState<string | null>(null);
  const [connectFormError, setConnectFormError] = React.useState<string | null>(null);
  const connectKeyRef = React.useRef<HTMLInputElement>(null);

  function clearConnectErrors() {
    setConnectKeyError(null);
    setConnectFormError(null);
  }

  const load = React.useCallback(async () => {
    const sequence = ++loadSequence.current;
    const refreshWatermark = refreshVersion.current;
    try {
      const result = await apiRequest<{ providers: ProviderInfo[]; connections: ConnectionView[] }>('/api/providers');
      if (sequence !== loadSequence.current) return;
      setProviders(result.providers);
      setConnections(mergeLoadedConnections(result.connections, refreshedConnections.current, refreshWatermark));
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

  const selectedInfo = providers.find((item) => item.id === provider);

  async function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setActionError(null);
    setActionNote(null);
    clearConnectErrors();
    const key = apiKey.trim();
    if (!key) {
      setConnectKeyError('Paste the provider API key to verify it. Nothing was saved.');
      connectKeyRef.current?.focus();
      return;
    }
    setBusy('connect');
    try {
      const result = await apiRequest<{ connection: ConnectionView }>('/api/providers/connections', {
        method: 'POST',
        body: { provider, apiKey: key, label: label.trim() || undefined },
        csrfToken: session.csrfToken,
      });
      setApiKey('');
      setLabel('');
      setActionNote(
        `${result.connection.providerName} key verified and saved encrypted at rest. It is shown only as ${result.connection.credentialHint}. Capability: ${result.connection.capabilityLabel}.`,
      );
      await load();
    } catch (error) {
      const message = errorMessage(error);
      if (isKeyRejectionError(error)) {
        setConnectKeyError(message);
        connectKeyRef.current?.focus();
      } else {
        setConnectFormError(message);
      }
    } finally {
      setBusy(null);
    }
  }

  async function refresh(connection: ConnectionView) {
    setRefreshingIds((current) => new Set(current).add(connection.id));
    setActionError(null);
    setActionNote(null);
    try {
      const updated = await refreshConnectionSnapshot(connection.id, session.csrfToken);
      const version = ++refreshVersion.current;
      refreshedConnections.current.set(updated.id, { version, connection: updated });
      setConnections((current) => replaceConnection(current, updated));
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

  async function disconnect(connection: ConnectionView) {
    setBusy(`disconnect:${connection.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      const result = await apiRequest<{ connection: ConnectionView; revokedShares: number; canceledRequests: number }>(
        `/api/providers/connections/${encodeURIComponent(connection.id)}/disconnect`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      setActionNote(
        `Disconnected ${result.connection.label}. The live stored credential was cleared. ${result.revokedShares} active share(s) stopped and ${result.canceledRequests} pending request(s) canceled.`,
      );
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <p className="loading-line" role="status">
        Loading provider capabilities…
      </p>
    );
  }

  if (loadError && providers.length === 0) {
    return (
      <div className="pt-10">
        <Alert variant="destructive" role="alert">
          {loadError}
        </Alert>
        <div className="btn-row mt-6">
          <Button type="button" variant="outline" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const orderedConnections = [...connections].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Provider connections</h1>
        <p className="page-lede">
          Each connection records what the provider actually allows: sharing supported, usage tracking only, or neither.
          Credentials are encrypted at rest, never returned to the browser, and never logged. Disconnect at any time.
        </p>
        <p className="mt-3">
          <Button asChild variant="link" className="provider-doc-link h-auto justify-start px-0">
            <Link to="/docs/providers">Read the provider and tracking guide</Link>
          </Button>
        </p>
      </header>

      {loadError ? (
        <Alert variant="destructive" role="alert" className="mb-8">
          {loadError}
          <div className="btn-row mt-3">
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}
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

      <section className="dash-section" aria-labelledby="capabilities-title">
        <h2 className="section-title" id="capabilities-title">
          What each provider supports
        </h2>
        <p className="section-lede">
          Family Gateway has no verified provider-supported member-sharing mechanism. Subscription logins are never
          pooled or treated as transferable, and an unknown limit is never shown as a confirmed balance.
        </p>
        <div className="provider-grid">
          {providers.map((info) => (
            <article className="provider-entry" key={info.id}>
              <div className="provider-entry__head">
                <h3 className="provider-entry__name">{info.name}</h3>
                <Badge {...sharingCapabilityBadge(info)}>
                  {info.sharing.summary}
                </Badge>
                <Badge variant={info.tracking.capability === 'supported' ? 'default' : 'secondary'}>
                  {info.tracking.summary}
                </Badge>
              </div>
              <p>
                <strong>Sharing:</strong> {info.sharing.reason}
              </p>
              <p>
                <strong>Usage tracking:</strong> {info.tracking.reason}
              </p>
              <p>
                {info.note}{' '}
                <Button asChild variant="link" className="provider-doc-link h-auto justify-start px-0">
                  <a href={info.docsUrl} target="_blank" rel="noreferrer" aria-label={`${info.name} API docs (opens in a new tab)`}>
                    {info.name} API docs
                  </a>
                </Button>
              </p>
            </article>
          ))}
        </div>
        <div className="provider-disclosure">
          <h3 className="provider-disclosure__title">Key and disconnect notes</h3>
          <ul className="disclosure-list">
            <li>
              <strong>Keys stay secret.</strong> Provider keys are verified before saving, encrypted at rest, and never
              returned by the API or written to logs.
            </li>
            <li>
              <strong>Disconnect is not physical erasure.</strong> Disconnecting clears the live stored credential and
              stops active shares and pending requests, but cleanup is best effort and not a guarantee of physical
              erasure: database logs, old row versions, replicas, backups, and filesystem snapshots may retain older
              copies until they expire.
            </li>
            <li>
              <strong>OpenRouter labels are literal.</strong> Reset times estimated from the key’s reset cadence are
              labelled as estimates; remaining amounts calculated from the reported limit minus reported spend are
              labelled as calculated; missing spend stays unknown instead of becoming zero, and no reported limit leaves
              the balance unknown.
            </li>
          </ul>
        </div>
      </section>

      <section className="dash-section" aria-labelledby="connect-title">
        <h2 className="section-title" id="connect-title">
          Connect a provider key
        </h2>
        <p className="section-lede">
          Family Gateway verifies the key against the provider before saving anything. Rejected or unreachable keys
          save nothing. Signing in to Family Gateway stays separate from provider connections.
        </p>
        <form className="form-panel" onSubmit={connect} noValidate autoComplete="off">
          {connectFormError ? (
            <Alert id="connect-form-error" variant="destructive" role="alert">
              {connectFormError}
            </Alert>
          ) : null}
          <div className="form-grid form-grid--2">
            <Field>
              <FieldLabel htmlFor="connect-provider">Provider</FieldLabel>
              <Select
                value={provider}
                onValueChange={(value) => {
                  setProvider(value as ProviderId);
                  clearConnectErrors();
                }}
              >
                <SelectTrigger id="connect-provider" className="w-full">
                  <SelectValue placeholder="Choose provider" />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="connect-label">Connection label (optional)</FieldLabel>
              <Input
                id="connect-label"
                name="label"
                maxLength={60}
                placeholder={selectedInfo?.name ?? 'Provider'}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                aria-describedby="connect-label-hint"
              />
              <FieldDescription id="connect-label-hint">For example: Household key</FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="connect-key">{selectedInfo?.credentialLabel ?? 'API key'}</FieldLabel>
            <Input
              ref={connectKeyRef}
              id="connect-key"
              name="apiKey"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={selectedInfo?.credentialPlaceholder ?? ''}
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value);
                if (connectKeyError || connectFormError) clearConnectErrors();
              }}
              required
              aria-invalid={connectKeyError ? true : undefined}
              aria-describedby={connectKeyError ? 'connect-key-hint connect-key-error' : 'connect-key-hint'}
            />
            <FieldDescription id="connect-key-hint">
              Pasted keys are sent only to Family Gateway over this connection and never shown again after saving.
            </FieldDescription>
            {connectKeyError ? <FieldError id="connect-key-error">{connectKeyError}</FieldError> : null}
          </Field>
          {selectedInfo ? (
            <p className="small muted">
              {selectedInfo.name} will be recorded as <strong>{selectedInfo.capabilityLabel}</strong>. {selectedInfo.note}
            </p>
          ) : null}
          <div className="form-actions">
            <Button type="submit" disabled={busy === 'connect'} aria-busy={busy === 'connect'}>
              {busy === 'connect' ? 'Verifying with provider…' : 'Verify and connect'}
            </Button>
            <span className="xs muted">Verification may take a few seconds.</span>
          </div>
        </form>
      </section>

      <section className="dash-section" aria-labelledby="connections-title">
        <h2 className="section-title" id="connections-title">
          Your connections
        </h2>
        <p className="section-lede">
          Only you can see these connections. Refresh updates the stored provider snapshot; if a refresh fails, the
          last verified snapshot stays as it was.
        </p>

        {orderedConnections.length === 0 ? (
          <p className="empty-note">
            No provider connections yet. Connect an OpenRouter key to see provider-reported spend and limits, or verify
            an Anthropic or OpenAI key. A verified key alone does not enable sharing.
          </p>
        ) : (
          <div className="ledger">
            {orderedConnections.map((connection) => {
              const active = connection.status === 'active';
              const refreshing = refreshingIds.has(connection.id);
              return (
                <article className="ledger-row" key={connection.id} aria-labelledby={`connection-${connection.id}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title" id={`connection-${connection.id}`}>
                      {connection.providerName} · {connection.label}
                    </h3>
                    <Badge {...capabilityBadge(connection)}>{connection.capabilityLabel}</Badge>
                    {!active ? <Badge variant="secondary">Disconnected</Badge> : null}
                  </div>
                  <p className="ledger-row__meta">
                    Key {connection.credentialHint} · Added {formatDateTime(connection.createdAt)}
                    {connection.verifiedAt ? ` · Last verified ${formatDateTime(connection.verifiedAt)}` : ''}
                    {connection.revokedAt ? ` · Disconnected ${formatDateTime(connection.revokedAt)}` : ''}
                  </p>

                  {active ? (
                    <>
                      <UsageBlock connection={connection} />
                      <div className="mt-3">
                        <p className="ledger-row__body">
                          <strong>Sharing:</strong> {connection.sharing.reason}
                        </p>
                      </div>
                      <div className="btn-row mt-4">
                        {connection.tracking.capability === 'supported' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={refreshing}
                            aria-busy={refreshing}
                            onClick={() => void refresh(connection)}
                            aria-label={`Refresh ${connection.label}`}
                          >
                            {refreshing ? 'Refreshing…' : 'Refresh usage'}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={busy === `disconnect:${connection.id}`}
                          aria-busy={busy === `disconnect:${connection.id}`}
                          onClick={() => void disconnect(connection)}
                          aria-label={`Disconnect ${connection.label}`}
                        >
                          {busy === `disconnect:${connection.id}` ? 'Disconnecting…' : 'Disconnect'}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <p className="ledger-row__body mt-2">
                      This connection was disconnected. Its live stored credential was cleared, and any shares or
                      pending requests tied to it were stopped. Cleanup is best effort and not a guarantee of physical
                      erasure: database logs, old row versions, replicas, backups, and filesystem snapshots may retain
                      older copies until they expire.
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
