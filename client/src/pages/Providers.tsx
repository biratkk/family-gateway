import * as React from 'react';
import { useOutletContext } from 'react-router-dom';
import type { AppOutletContext } from '../components/layout.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field } from '../components/ui/field.tsx';
import { Input } from '../components/ui/input.tsx';
import { Select } from '../components/ui/select.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { formatDateTime, formatResetTime, formatUsd } from '../lib/format.ts';
import type { ConnectionView, ProviderId, ProviderInfo } from '../lib/types.ts';

function capabilityVariant(label: string): 'accent' | 'warn' | 'neutral' {
  if (label === 'Usage tracking only') return 'accent';
  if (label === 'Sharing and usage tracking') return 'accent';
  return 'neutral';
}

function UsageBlock({ connection }: { connection: ConnectionView }) {
  const usage = connection.usage;
  if (connection.tracking.capability !== 'supported') {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="warn">Limit unknown</Badge>
          <span className="small muted">No balance is shown for this provider.</span>
        </div>
        <p className="ledger-row__body mt-2">{connection.tracking.reason}</p>
      </div>
    );
  }

  if (!usage.providerLimitKnown || usage.limitUnits === null) {
    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="warn">Limit unknown</Badge>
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

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant="accent">Provider-reported limit</Badge>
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
          Remaining: <strong>{usage.remainingUnits !== null ? formatUsd(usage.remainingUnits) : 'Unknown'}</strong>
        </span>
        <span>{formatResetTime(usage.resetsAt, usage.resetTimeEstimated)}</span>
      </div>
      <p className="ledger-row__body mt-2">{usage.note}</p>
    </div>
  );
}

export function ProvidersPage() {
  const { session } = useOutletContext<AppOutletContext>();
  const [providers, setProviders] = React.useState<ProviderInfo[]>([]);
  const [connections, setConnections] = React.useState<ConnectionView[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const [provider, setProvider] = React.useState<ProviderId>('openrouter');
  const [apiKey, setApiKey] = React.useState('');
  const [label, setLabel] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const result = await apiRequest<{ providers: ProviderInfo[]; connections: ConnectionView[] }>('/api/providers');
      setProviders(result.providers);
      setConnections(result.connections);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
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
    const key = apiKey.trim();
    if (!key) {
      setActionError('Paste the provider API key to verify it. Nothing was saved.');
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
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function refresh(connection: ConnectionView) {
    setBusy(`refresh:${connection.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      const result = await apiRequest<{ connection: ConnectionView }>(
        `/api/providers/connections/${encodeURIComponent(connection.id)}/refresh`,
        { method: 'POST', csrfToken: session.csrfToken },
      );
      setActionNote(`Refreshed ${result.connection.label}. ${result.connection.usage.note}`);
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
      await load();
    } finally {
      setBusy(null);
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
        `Disconnected ${result.connection.label}. ${result.revokedShares} active share(s) stopped and ${result.canceledRequests} pending request(s) canceled.`,
      );
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return <p className="loading-line">Loading provider capabilities…</p>;
  }

  if (loadError) {
    return (
      <div className="pt-10">
        <Alert variant="danger" role="alert">
          {loadError}
        </Alert>
        <div className="btn-row mt-6">
          <Button variant="secondary" onClick={() => void load()}>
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
        <h1 className="page-title">Provider connections.</h1>
        <p className="page-lede">
          Each connection records what the provider actually allows: sharing supported, usage tracking only, or neither.
          Credentials are encrypted at rest, never returned to the browser, and never logged. Disconnect at any time.
        </p>
      </header>

      {actionError ? (
        <Alert variant="danger" role="alert" className="mb-8">
          {actionError}
        </Alert>
      ) : null}
      {actionNote ? (
        <Alert variant="accent" role="status" className="mb-8">
          {actionNote}
        </Alert>
      ) : null}

      <section className="dash-section" aria-labelledby="capabilities-title">
        <h2 className="section-title" id="capabilities-title">
          What each provider supports
        </h2>
        <p className="section-lede">
          No launch provider is marked as supporting sharing. Subscription logins are never pooled or treated as
          transferable, and an unknown limit is never shown as a confirmed balance.
        </p>
        <div>
          {providers.map((info) => (
            <article className="provider-entry" key={info.id}>
              <div className="provider-entry__head">
                <h3 className="provider-entry__name">{info.name}</h3>
                <Badge variant={info.sharing.capability === 'supported' ? 'accent' : 'warn'}>{info.sharing.summary}</Badge>
                <Badge variant={info.tracking.capability === 'supported' ? 'accent' : 'neutral'}>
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
                <a className="link-action" href={info.docsUrl} target="_blank" rel="noreferrer">
                  {info.name} API docs
                </a>
              </p>
            </article>
          ))}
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
          <div className="form-grid form-grid--2">
            <Field label="Provider" htmlFor="connect-provider">
              <Select
                id="connect-provider"
                name="provider"
                value={provider}
                onChange={(event) => setProvider(event.target.value as ProviderId)}
              >
                {providers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Connection label (optional)" htmlFor="connect-label" hint="For example: Household key">
              <Input
                id="connect-label"
                name="label"
                maxLength={60}
                placeholder={selectedInfo?.name ?? 'Provider'}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Field>
          </div>
          <Field
            label={selectedInfo?.credentialLabel ?? 'API key'}
            htmlFor="connect-key"
            hint="Pasted keys are sent only to Family Gateway over this connection and never shown again after saving."
          >
            <Input
              id="connect-key"
              name="apiKey"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={selectedInfo?.credentialPlaceholder ?? ''}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              required
            />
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
          <p className="section-lede mt-6">
            No provider connections yet. Connect an OpenRouter key to see provider-reported spend and limits, or verify
            an Anthropic or OpenAI key. A verified key alone does not enable sharing.
          </p>
        ) : (
          <div className="ledger mt-6">
            {orderedConnections.map((connection) => {
              const active = connection.status === 'active';
              return (
                <article className="ledger-row" key={connection.id} aria-labelledby={`connection-${connection.id}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title" id={`connection-${connection.id}`}>
                      {connection.providerName} · {connection.label}
                    </h3>
                    <Badge variant={active ? capabilityVariant(connection.capabilityLabel) : 'neutral'}>
                      {connection.capabilityLabel}
                    </Badge>
                    {!active ? <Badge variant="neutral">Disconnected</Badge> : null}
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
                            variant="secondary"
                            size="small"
                            disabled={busy === `refresh:${connection.id}`}
                            aria-busy={busy === `refresh:${connection.id}`}
                            onClick={() => void refresh(connection)}
                            aria-label={`Refresh ${connection.label}`}
                          >
                            {busy === `refresh:${connection.id}` ? 'Refreshing…' : 'Refresh usage'}
                          </Button>
                        ) : null}
                        <Button
                          variant="danger"
                          size="small"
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
                      This connection was disconnected. Its stored credential was deleted, and any shares or pending
                      requests tied to it were stopped.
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
