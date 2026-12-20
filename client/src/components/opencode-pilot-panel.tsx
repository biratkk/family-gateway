import * as React from 'react';
import { Link } from 'react-router-dom';
import type { AppOutletContext } from './layout.tsx';
import { Alert } from './ui/alert.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Field, FieldDescription, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select.tsx';
import { apiRequest, errorMessage } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { ACCENT_ALERT_CLASS, WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
import type {
  ConnectionView,
  IssuedOpenCodeCredential,
  OpenCodeCredentialView,
  OpenCodePilotResponse,
  OpenCodePilotTierAlias,
} from '../lib/types.ts';

const TIER_NAMES: Record<OpenCodePilotTierAlias, string> = {
  quick: 'Quick',
  standard: 'Standard',
  deep: 'Deep',
};

const TIERS: Array<{ id: OpenCodePilotTierAlias; speed: string; reasoning: string; capabilities: string }> = [
  {
    id: 'quick',
    speed: 'Fastest responses',
    reasoning: 'Light reasoning for short edits, lookups, and quick questions',
    capabilities: 'Text and tool use',
  },
  {
    id: 'standard',
    speed: 'Balanced pace',
    reasoning: 'Everyday reasoning for multi-step coding tasks',
    capabilities: 'Text, tool use, and image input',
  },
  {
    id: 'deep',
    speed: 'Slowest, deliberate',
    reasoning: 'Deepest reasoning for hard debugging and design work',
    capabilities: 'Text, tool use, and image input',
  },
];

interface OpenCodePilotPanelProps {
  session: AppOutletContext['session'];
  initial: OpenCodePilotResponse;
}

function buildConfigSnippet(issued: IssuedOpenCodeCredential, tierName: string): string {
  return JSON.stringify(
    {
      model: `${issued.setup.providerId}/${issued.setup.model}`,
      provider: {
        [issued.setup.providerId]: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Family Gateway',
          options: {
            baseURL: issued.setup.baseUrl,
            apiKey: issued.token,
          },
          models: {
            [issued.setup.model]: { name: tierName },
          },
        },
      },
    },
    null,
    2,
  );
}

export function OpenCodePilotPanel({ session, initial }: OpenCodePilotPanelProps) {
  const { pilot } = initial;
  const [credentials, setCredentials] = React.useState<OpenCodeCredentialView[]>(initial.credentials);
  const [connections, setConnections] = React.useState<ConnectionView[]>([]);
  const [connectionId, setConnectionId] = React.useState('');
  const [name, setName] = React.useState('');
  const [issued, setIssued] = React.useState<IssuedOpenCodeCredential | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);

  const tierAlias = pilot.tierAlias ?? 'standard';
  const tierName = TIER_NAMES[tierAlias];

  React.useEffect(() => {
    let cancelled = false;
    apiRequest<{ connections: ConnectionView[] }>('/api/providers')
      .then((result) => {
        if (cancelled) return;
        const eligible = result.connections.filter(
          (connection) => connection.provider === 'openrouter' && connection.status === 'active',
        );
        setConnections(eligible);
        setConnectionId((current) =>
          eligible.some((connection) => connection.id === current) ? current : (eligible[0]?.id ?? ''),
        );
      })
      .catch((loadFailure) => {
        if (!cancelled) setError(errorMessage(loadFailure));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function issueCredential(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNote(null);
    if (!connectionId) {
      setError('Connect your own active OpenRouter API key before issuing an OpenCode credential.');
      return;
    }
    setBusy('issue');
    try {
      const result = await apiRequest<IssuedOpenCodeCredential>('/api/tools/opencode/credentials', {
        method: 'POST',
        body: { connectionId, name: name.trim() || undefined },
        csrfToken: session.csrfToken,
      });
      setIssued(result);
      setCredentials((current) => [result.credential, ...current]);
      setName('');
      setNote(
        `Issued ${result.credential.name}. Copy the token now: only its hash is stored, so it cannot be shown again.`,
      );
    } catch (issueFailure) {
      setError(errorMessage(issueFailure));
    } finally {
      setBusy(null);
    }
  }

  async function revokeCredential(credential: OpenCodeCredentialView) {
    setError(null);
    setNote(null);
    setBusy(`revoke:${credential.id}`);
    try {
      const result = await apiRequest<{ credential: OpenCodeCredentialView }>(
        `/api/tools/opencode/credentials/${credential.id}/revoke`,
        { method: 'POST', body: {}, csrfToken: session.csrfToken },
      );
      setCredentials((current) =>
        current.map((item) => (item.id === result.credential.id ? result.credential : item)),
      );
      if (issued?.credential.id === result.credential.id) setIssued(null);
      setNote(`Revoked ${result.credential.name}. Any OpenCode client using it will be refused.`);
    } catch (revokeFailure) {
      setError(errorMessage(revokeFailure));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Coding tools.</h1>
        <p className="page-lede">
          The opt-in OpenCode pilot routes only your own active OpenRouter API connection through Family Gateway. Each
          OpenCode connection gets a narrow, revocable gateway credential instead of your provider key.
        </p>
      </header>

      <Alert className={WARN_ALERT_CLASS}>
        <span className="block font-semibold">Experimental self-hosted OpenCode pilot.</span>
        <span className="block">{pilot.warning}</span>
      </Alert>

      {error ? (
        <Alert variant="destructive" role="alert" className="mt-6">
          {error}
        </Alert>
      ) : null}
      {note ? (
        <Alert className={`${ACCENT_ALERT_CLASS} mt-6`} role="status">
          {note}
        </Alert>
      ) : null}

      {issued ? (
        <section className="dash-section" aria-labelledby="opencode-token-title">
          <h2 className="section-title" id="opencode-token-title">
            Your new OpenCode credential
          </h2>
          <Alert className={`${ACCENT_ALERT_CLASS} mt-4`} role="status">
            <span className="block font-semibold">Copy this credential now. It is shown once and never again.</span>
            <p className="mt-2 break-all">
              <code>{issued.token}</code>
            </p>
            <p className="ledger-row__body mt-3">
              Paste this configuration into your isolated OpenCode config. It points OpenCode at the gateway base URL
              with the tier alias <strong>{tierName}</strong>; the gateway always maps that alias to the one configured
              model.
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-background/70 p-3 text-xs">
              <code>{buildConfigSnippet(issued, tierName)}</code>
            </pre>
          </Alert>
        </section>
      ) : null}

      <section className="dash-section" aria-labelledby="opencode-setup-title">
        <h2 className="section-title" id="opencode-setup-title">
          Issue an OpenCode credential
        </h2>
        <p className="section-lede">
          A credential is bound to one owned, active OpenRouter connection and to the pilot’s single configured tier.
          Revoke it at any time; disconnecting the provider connection also revokes it.
        </p>
        <div className="ledger mt-4">
          <div className="ledger-row ledger-row--split">
            <div>
              <h3 className="ledger-row__title">Gateway base URL</h3>
              <p className="ledger-row__body mt-1 break-all">
                <code>{pilot.baseUrl}</code>
              </p>
            </div>
            <Badge variant="outline" className={WARN_BADGE_CLASS}>
              Experimental · {tierName}
            </Badge>
          </div>
        </div>

        {connections.length === 0 ? (
          <div className="mt-6">
            <p className="section-lede">
              No active OpenRouter connection is available. Connect your own OpenRouter API key first; Anthropic and
              OpenAI connections cannot be used by this pilot.
            </p>
            <div className="btn-row mt-4">
              <Button asChild>
                <Link to="/app/providers">Manage provider connections</Link>
              </Button>
            </div>
          </div>
        ) : (
          <form className="form-panel mt-6" onSubmit={issueCredential} noValidate autoComplete="off">
            <div className="form-grid form-grid--2">
              <Field>
                <FieldLabel htmlFor="opencode-connection">Owned OpenRouter connection</FieldLabel>
                <Select value={connectionId} onValueChange={setConnectionId}>
                  <SelectTrigger id="opencode-connection" className="w-full">
                    <SelectValue placeholder="Choose an OpenRouter connection" />
                  </SelectTrigger>
                  <SelectContent>
                    {connections.map((connection) => (
                      <SelectItem key={connection.id} value={connection.id}>
                        {connection.label} · {connection.credentialHint}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>Only your own active OpenRouter connections are listed.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="opencode-credential-name">Credential name (optional)</FieldLabel>
                <Input
                  id="opencode-credential-name"
                  maxLength={60}
                  placeholder="OpenCode pilot"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <FieldDescription>Name this credential for the device or OpenCode profile that uses it.</FieldDescription>
              </Field>
            </div>
            <div className="form-actions">
              <Button type="submit" disabled={busy === 'issue'} aria-busy={busy === 'issue'}>
                {busy === 'issue' ? 'Issuing credential…' : 'Issue OpenCode credential'}
              </Button>
              <span className="xs muted">The full token is shown once. Only a hash is stored.</span>
            </div>
          </form>
        )}
      </section>

      <section className="dash-section" aria-labelledby="opencode-credentials-title">
        <h2 className="section-title" id="opencode-credentials-title">
          Your OpenCode credentials
        </h2>
        <p className="section-lede">
          Revoking a credential stops any OpenCode client using it without touching your provider connection.
        </p>
        {credentials.length === 0 ? (
          <p className="section-lede mt-6">No OpenCode credentials issued yet.</p>
        ) : (
          <div className="ledger mt-6">
            {credentials.map((credential) => {
              const active = credential.status === 'active';
              return (
                <article className="ledger-row" key={credential.id} aria-labelledby={`opencode-credential-${credential.id}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="ledger-row__title" id={`opencode-credential-${credential.id}`}>
                      {credential.name}
                    </h3>
                    <Badge variant={active ? 'default' : 'secondary'}>{active ? 'Active' : 'Revoked'}</Badge>
                    {active && !credential.usable ? (
                      <Badge variant="outline" className={WARN_BADGE_CLASS}>
                        Not usable
                      </Badge>
                    ) : null}
                    <Badge variant="outline">{credential.tierAlias ?? tierAlias}</Badge>
                  </div>
                  <p className="ledger-row__meta">
                    Token {credential.tokenPrefix}… · Connection {credential.connectionLabel ?? 'missing'} · Created{' '}
                    {formatDateTime(credential.createdAt)}
                    {credential.lastUsedAt ? ` · Last used ${formatDateTime(credential.lastUsedAt)}` : ' · Never used'}
                    {credential.revokedAt ? ` · Revoked ${formatDateTime(credential.revokedAt)}` : ''}
                  </p>
                  <p className="ledger-row__body mt-2">
                    {credential.usable
                      ? 'Bound to an active OpenRouter connection and the configured pilot tier. Requests are limited to this one model; no sharing, subscriptions, or fallback are used.'
                      : active
                        ? 'This credential is not usable because its OpenRouter connection is disconnected or the pilot model settings changed. Revoke it and issue a new credential.'
                        : 'This credential is revoked and cannot be used for OpenCode calls.'}
                  </p>
                  {active ? (
                    <div className="btn-row mt-4">
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy === `revoke:${credential.id}`}
                        aria-busy={busy === `revoke:${credential.id}`}
                        onClick={() => void revokeCredential(credential)}
                        aria-label={`Revoke ${credential.name}`}
                      >
                        {busy === `revoke:${credential.id}` ? 'Revoking…' : 'Revoke'}
                      </Button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="dash-section" aria-labelledby="tools-list-title">
        <h2 className="section-title" id="tools-list-title">
          Supported tools
        </h2>
        <p className="section-lede">
          OpenCode connects through the opt-in pilot. T3Code and Pi remain unavailable until their integration and
          provider checks are implemented.
        </p>
        <div className="ledger">
          <div className="ledger-row ledger-row--split">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="ledger-row__title">OpenCode</h3>
                <Badge variant="outline" className={WARN_BADGE_CLASS}>
                  Experimental pilot
                </Badge>
              </div>
              <p className="ledger-row__body mt-1">
                OpenAI-compatible Chat Completions through the gateway, with streaming and tool round-trips. Uses only
                your own active OpenRouter connection.
              </p>
            </div>
            <span className="xs muted">Self-hosted opt-in</span>
          </div>
          {[
            {
              name: 'T3Code',
              body: 'T3Code would connect with its own revocable gateway credential, so disconnecting it never touches your provider connection.',
            },
            {
              name: 'Pi',
              body: 'Pi would use the same gateway credential flow and the same tier names as the dashboard.',
            },
          ].map((tool) => (
            <div className="ledger-row ledger-row--split" key={tool.name}>
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{tool.name}</h3>
                  <Badge variant="secondary">Not available yet</Badge>
                </div>
                <p className="ledger-row__body mt-1">{tool.body}</p>
              </div>
              <span className="xs muted">No setup steps offered</span>
            </div>
          ))}
        </div>
      </section>

      <section className="dash-section" aria-labelledby="tiers-title">
        <h2 className="section-title" id="tiers-title">
          Model tiers
        </h2>
        <p className="section-lede">
          OpenCode uses tier aliases instead of provider model names. This pilot offers only the single configured tier
          and refuses other models instead of silently falling back.
        </p>
        <div className="ledger">
          {TIERS.map((tier) => {
            const current = tier.id === tierAlias;
            return (
              <div className="ledger-row" key={tier.id}>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{TIER_NAMES[tier.id]}</h3>
                  <Badge variant={current ? 'default' : 'secondary'}>
                    {current ? 'Pilot tier' : 'Not offered yet'}
                  </Badge>
                </div>
                <dl className="form-grid form-grid--3 mt-2 small">
                  <div>
                    <dt className="text-sm font-medium">Speed</dt>
                    <dd className="m-0 muted">{tier.speed}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-medium">Reasoning depth</dt>
                    <dd className="m-0 muted">{tier.reasoning}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-medium">Capabilities</dt>
                    <dd className="m-0 muted">{tier.capabilities}</dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
