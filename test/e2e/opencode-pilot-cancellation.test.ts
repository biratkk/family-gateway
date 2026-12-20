import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ConnectionView } from '../../src/domain/connections.ts';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockOpenCodeUpstream, type MockOpenCodeUpstream } from '../helpers/mock-opencode-upstream.ts';

const MODEL_SLUG = 'test-vendor/pilot-model';

interface Session {
  cookie: string;
  csrfToken: string;
}

async function signIn(server: RunningServer): Promise<Session> {
  const devResponse = await fetch(`${server.baseUrl}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'cancel.e2e@example.test', name: 'Cancel E2E', returnTo: '/app' }),
  });
  assert.equal(devResponse.status, 200);
  const rawCookies = devResponse.headers.getSetCookie?.() ?? [devResponse.headers.get('set-cookie') ?? ''];
  const cookie = rawCookies
    .filter(Boolean)
    .map((value) => value.split(';')[0])
    .join('; ');
  const sessionResponse = await fetch(`${server.baseUrl}/api/session`, { headers: { cookie } });
  assert.equal(sessionResponse.status, 200);
  const session = (await sessionResponse.json()) as { csrfToken: string | null };
  assert.ok(session.csrfToken);
  return { cookie, csrfToken: session.csrfToken };
}

async function connectOpenRouter(server: RunningServer, session: Session): Promise<ConnectionView> {
  const response = await fetch(`${server.baseUrl}/api/providers/connections`, {
    method: 'POST',
    headers: {
      cookie: session.cookie,
      'x-csrf-token': session.csrfToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      provider: 'openrouter',
      apiKey: 'sk-or-v1-cancellation-test-key-123456',
      label: 'Cancellation key',
    }),
  });
  if (response.status !== 201) assert.fail(`connect failed: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { connection: ConnectionView }).connection;
}

async function issueCredential(
  server: RunningServer,
  session: Session,
  connectionId: string,
): Promise<{ id: string; token: string }> {
  const response = await fetch(`${server.baseUrl}/api/tools/opencode/credentials`, {
    method: 'POST',
    headers: {
      cookie: session.cookie,
      'x-csrf-token': session.csrfToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ connectionId }),
  });
  if (response.status !== 201) assert.fail(`issue failed: ${response.status} ${await response.text()}`);
  const issued = (await response.json()) as { credential: { id: string }; token: string };
  return { id: issued.credential.id, token: issued.token };
}

function heldStreamChunk(): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-held',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL_SLUG,
    choices: [{ index: 0, delta: { role: 'assistant', content: 'HELD_START' }, finish_reason: null }],
  })}\n\n`;
}

function installHeldStream(upstream: MockOpenCodeUpstream): { waitClosed: () => Promise<void>; isClosed: () => boolean } {
  let closed = false;
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  upstream.onChat = () => ({
    status: 200,
    open: (response) => {
      response.write(heldStreamChunk());
      response.on('close', () => {
        closed = true;
        resolveClosed();
      });
    },
  });
  return {
    waitClosed: () => closedPromise,
    isClosed: () => closed,
  };
}

async function waitForCondition(check: () => boolean, message: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

function waitWithTimeout<T>(promise: Promise<T>, message: string, timeoutMs = 3_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      timer.unref?.();
    }),
  ]);
}

function latestUsageError(server: RunningServer, credentialId: string): string | null {
  const db = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT error_code FROM usage_events WHERE credential_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(credentialId) as { error_code: string | null } | undefined;
    return row?.error_code ?? null;
  } finally {
    db.close();
  }
}

async function startStreamingCall(
  server: RunningServer,
  token: string,
): Promise<{ controller: AbortController; response: Response; reader: ReadableStreamDefaultReader<Uint8Array> }> {
  const controller = new AbortController();
  const response = await fetch(`${server.baseUrl}/api/tools/opencode/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'standard',
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: 'user', content: 'hold the stream open' }],
    }),
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const first = await waitWithTimeout(reader.read(), 'first SSE chunk did not arrive');
  assert.equal(first.done, false);
  assert.match(Buffer.from(first.value).toString('utf8'), /HELD_START/);
  return { controller, response, reader };
}

test('closing downstream, revoking a credential, or disconnecting the provider aborts open upstream streams', async () => {
  const upstream = await startMockOpenCodeUpstream();
  const server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    OPENCODE_PILOT_ENABLED: 'true',
    OPENCODE_PILOT_TIER_ALIAS: 'standard',
    OPENCODE_PILOT_MODEL_SLUG: MODEL_SLUG,
    OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '4096',
    OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
    ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
    OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    RATE_LIMIT_AUTH_PER_MINUTE: '200',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
    RATE_LIMIT_AI_CALLS_PER_MINUTE: '200',
    UPSTREAM_TIMEOUT_MS: '60000',
  });
  try {
    const session = await signIn(server);
    const connection = await connectOpenRouter(server, session);

    const downstream = await issueCredential(server, session, connection.id);
    const downstreamStream = installHeldStream(upstream);
    const callOne = await startStreamingCall(server, downstream.token);
    callOne.controller.abort();
    await callOne.reader.cancel().catch(() => undefined);
    await waitWithTimeout(
      downstreamStream.waitClosed(),
      'gateway did not close the upstream mock stream after downstream disconnect',
    );
    assert.equal(downstreamStream.isClosed(), true);
    await waitForCondition(
      () => latestUsageError(server, downstream.id) === 'downstream_closed',
      'downstream abort should record failed downstream_closed usage event',
    );

    const revoked = await issueCredential(server, session, connection.id);
    const revokeStream = installHeldStream(upstream);
    const callTwo = await startStreamingCall(server, revoked.token);
    const revokeResponse = await fetch(`${server.baseUrl}/api/tools/opencode/credentials/${revoked.id}/revoke`, {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        'x-csrf-token': session.csrfToken,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    assert.equal(revokeResponse.status, 200);
    await waitWithTimeout(revokeStream.waitClosed(), 'credential revocation did not abort the open upstream stream');
    assert.equal(revokeStream.isClosed(), true);
    await waitWithTimeout(
      callTwo.reader.read().then(
        () => 'ended',
        () => 'errored',
      ),
      'downstream stream did not close after credential revocation',
    );
    await waitForCondition(
      () => latestUsageError(server, revoked.id) === 'credential_revoked',
      'revocation abort should record failed credential_revoked usage event',
    );

    const disconnected = await issueCredential(server, session, connection.id);
    const disconnectStream = installHeldStream(upstream);
    const callThree = await startStreamingCall(server, disconnected.token);
    const disconnectResponse = await fetch(
      `${server.baseUrl}/api/providers/connections/${connection.id}/disconnect`,
      {
        method: 'POST',
        headers: {
          cookie: session.cookie,
          'x-csrf-token': session.csrfToken,
          'content-type': 'application/json',
        },
        body: '{}',
      },
    );
    assert.equal(disconnectResponse.status, 200);
    await waitWithTimeout(
      disconnectStream.waitClosed(),
      'provider disconnect did not abort the open upstream stream',
    );
    assert.equal(disconnectStream.isClosed(), true);
    await waitWithTimeout(
      callThree.reader.read().then(
        () => 'ended',
        () => 'errored',
      ),
      'downstream stream did not close after provider disconnect',
    );
    await waitForCondition(
      () => latestUsageError(server, disconnected.id) === 'connection_disconnected',
      'disconnect abort should record failed connection_disconnected usage event',
    );
    callOne.reader.releaseLock();
    callTwo.reader.releaseLock();
    callThree.reader.releaseLock();
    assert.equal(upstream.requests.filter((request) => request.path.endsWith('/chat/completions')).length, 3);
  } finally {
    await server.stop();
    await upstream.close();
  }
});
