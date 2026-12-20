import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { UpstreamReply } from '../helpers/mock-upstream.ts';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';
import { createHarness, devSignIn, type BrowserSession, type TestHarness } from '../helpers/test-app.ts';
import { decryptSecret } from '../../src/lib/crypto.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { OPENROUTER_BALANCE_PROVENANCE } from '../../src/providers/openrouter.ts';
import type { ConnectionView } from '../../src/domain/connections.ts';
import type { ProviderInfo } from '../../src/domain/providers.ts';

let upstream: MockUpstream;
let harness: TestHarness;
let ada: BrowserSession;
let eve: BrowserSession;

const OPENROUTER_KEY = 'sk-or-v1-test-secret-key-123456';
const ANTHROPIC_KEY = 'sk-ant-api03-test-secret-abcdef';
const OPENAI_KEY = 'sk-proj-test-secret-abcdef';

before(async () => {
  upstream = await startMockUpstream();
  harness = await createHarness({
    env: {
      AUTH_DEV_MODE: 'true',
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
      OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    },
  });
  ada = await devSignIn(harness.app, 'ada@example.test', 'Ada Lovelace');
  eve = await devSignIn(harness.app, 'eve@example.test', 'Eve Outsider');
});

beforeEach(() => {
  harness.ctx.rateLimiter = new RateLimiter(harness.clock);
});

after(async () => {
  await harness.close();
  await upstream.close();
});

async function connect(browser: BrowserSession, payload: Record<string, unknown>) {
  return browser.request({ method: 'POST', url: '/api/providers/connections', payload, csrf: true });
}

async function waitForCondition(check: () => boolean, message: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(message);
}

test('OpenRouter connection reports a real provider limit, spend, and reset when the key has them', async () => {
  upstream.requests.length = 0;
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Family key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  const response = await connect(ada, { provider: 'openrouter', apiKey: OPENROUTER_KEY, label: 'OpenRouter key' });
  assert.equal(response.statusCode, 201, response.body);
  assert.ok(!response.body.includes(OPENROUTER_KEY), 'API key never appears in the response');
  const connection = (response.json() as { connection: ConnectionView }).connection;
  assert.equal(connection.provider, 'openrouter');
  assert.equal(connection.status, 'active');
  assert.equal(connection.credentialHint, 'sk-o…3456');
  assert.equal(connection.capabilityLabel, 'Usage tracking only');
  assert.equal(connection.sharing.capability, 'unsupported');
  assert.equal(connection.tracking.capability, 'supported');
  assert.equal(connection.usage.providerLimitKnown, true);
  assert.equal(connection.usage.source, 'provider_reported');
  assert.equal(connection.usage.limitUnits, 20_000_000);
  assert.equal(connection.usage.usedUnits, 5_000_000);
  assert.equal(connection.usage.remainingUnits, 15_000_000);
  assert.equal(connection.usage.remainingCalculated, false);
  assert.doesNotMatch(connection.usage.note, /Remaining is calculated by Family Gateway/);
  assert.equal(connection.usage.resetCadence, 'weekly');
  assert.equal(connection.usage.resetsAt, '2026-12-21T00:00:00.000Z');
  assert.equal(connection.usage.resetTimeEstimated, true);
  assert.match(connection.usage.note, /reset time is estimated from the key’s weekly reset cadence/);

  const upstreamCall = upstream.requests.find((r) => r.path === '/openrouter/key');
  assert.ok(upstreamCall);
  assert.equal(upstreamCall.authorization, `Bearer ${OPENROUTER_KEY}`);

  const row = harness.db
    .prepare('SELECT credential_ciphertext, credential_iv, credential_tag, credential_hint, sharing_capability, tracking_capability FROM provider_connections WHERE id = ?')
    .get(connection.id) as {
    credential_ciphertext: string;
    credential_iv: string;
    credential_tag: string;
    credential_hint: string;
    sharing_capability: string;
    tracking_capability: string;
  };
  assert.ok(!row.credential_ciphertext.includes(OPENROUTER_KEY));
  assert.notEqual(row.credential_ciphertext, OPENROUTER_KEY);
  assert.equal(
    decryptSecret(
      { ciphertext: row.credential_ciphertext, iv: row.credential_iv, tag: row.credential_tag },
      harness.ctx.config.encryptionKey,
    ),
    OPENROUTER_KEY,
  );
  assert.equal(row.credential_hint, 'sk-o…3456');

  const listed = await ada.request({ method: 'GET', url: '/api/providers' });
  assert.equal(listed.statusCode, 200);
  assert.ok(!listed.body.includes(OPENROUTER_KEY));
  const body = listed.json() as { providers: ProviderInfo[]; connections: ConnectionView[] };
  assert.equal(body.providers.length, 3);
  assert.ok(body.providers.every((p) => p.sharing.capability === 'unsupported'), 'no launch provider is marked shareable');
  assert.ok(body.connections.some((c) => c.id === connection.id));
});

test('OpenRouter without a key limit shows spend but never a confirmed balance', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'No limit key', limit: null, limit_remaining: null, usage: 2.5, limit_reset: null } },
  });
  const response = await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-no-limit-key-999999' });
  assert.equal(response.statusCode, 201, response.body);
  const connection = (response.json() as { connection: ConnectionView }).connection;
  assert.equal(connection.label, 'OpenRouter key');
  assert.equal(connection.usage.providerLimitKnown, false);
  assert.equal(connection.usage.limitUnits, null);
  assert.equal(connection.usage.remainingUnits, null);
  assert.equal(connection.usage.resetsAt, null);
  assert.equal(connection.usage.usedUnits, 2_500_000);
  assert.equal(connection.usage.resetTimeEstimated, false);
  assert.equal(connection.usage.source, 'unknown');
  assert.match(connection.usage.note, /remaining balance is unknown/);
});

test('OpenRouter missing spend stays unknown and reset estimates are labelled as estimates', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Partial key', limit: 20, limit_remaining: null, usage: null, limit_reset: 'weekly' } },
  });
  const response = await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-partial-limit-key-111111', label: 'Partial key' });
  assert.equal(response.statusCode, 201, response.body);
  const connection = (response.json() as { connection: ConnectionView }).connection;
  const usage = connection.usage;
  assert.equal(usage.providerLimitKnown, true);
  assert.equal(usage.limitUnits, 20_000_000);
  assert.equal(usage.usedUnits, null, 'missing spend is not converted to zero');
  assert.equal(usage.remainingUnits, null, 'remaining balance is not invented from missing spend');
  assert.equal(usage.resetsAt, '2026-12-21T00:00:00.000Z');
  assert.equal(usage.resetTimeEstimated, true);
  assert.equal(usage.source, 'provider_reported');
  assert.match(usage.note, /did not report spend for this key/);
  assert.match(usage.note, /reset time is estimated/);
  const row = harness.db
    .prepare('SELECT provider_used_units, provider_remaining_units FROM provider_connections WHERE id = ?')
    .get(connection.id) as { provider_used_units: number | null; provider_remaining_units: number | null };
  assert.equal(row.provider_used_units, null);
  assert.equal(row.provider_remaining_units, null);
});

test('OpenRouter keeps a reported remaining balance when only spend is missing', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Remaining only key', limit: 20, limit_remaining: 16, usage: null, limit_reset: null } },
  });
  const response = await connect(ada, {
    provider: 'openrouter',
    apiKey: 'sk-or-v1-remaining-only-key-222222',
    label: 'Remaining only key',
  });
  assert.equal(response.statusCode, 201, response.body);
  const usage = (response.json() as { connection: ConnectionView }).connection.usage;
  assert.equal(usage.limitUnits, 20_000_000);
  assert.equal(usage.usedUnits, null);
  assert.equal(usage.remainingUnits, 16_000_000);
  assert.equal(usage.resetsAt, null);
  assert.match(usage.note, /The remaining balance is the amount OpenRouter reported/);
  assert.doesNotMatch(usage.note, /remaining balance are unknown/);
});

test('OpenRouter omitted remaining balance is calculated and labelled as calculated', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Calculated key', limit: 20, limit_remaining: null, usage: 5, limit_reset: null } },
  });
  const response = await connect(ada, {
    provider: 'openrouter',
    apiKey: 'sk-or-v1-calculated-remaining-key-333333',
    label: 'Calculated key',
  });
  assert.equal(response.statusCode, 201, response.body);
  const usage = (response.json() as { connection: ConnectionView }).connection.usage;
  assert.equal(usage.limitUnits, 20_000_000);
  assert.equal(usage.usedUnits, 5_000_000);
  assert.equal(usage.remainingUnits, 15_000_000);
  assert.equal(usage.remainingCalculated, true);
  assert.match(usage.note, /Remaining is calculated by Family Gateway as the reported limit minus reported spend/);
});

function deferredReply(): { promise: Promise<UpstreamReply>; resolve: (reply: UpstreamReply) => void } {
  let resolve!: (reply: UpstreamReply) => void;
  const promise = new Promise<UpstreamReply>((resolved) => {
    resolve = resolved;
  });
  return { promise, resolve };
}

test('a refresh cannot update a connection disconnected while the provider request is in flight', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Race key', limit: 10, limit_remaining: 5, usage: 5, limit_reset: 'weekly' } },
  });
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-race-disconnect-key-888888' })).json() as {
    connection: ConnectionView;
  };
  const pending = deferredReply();
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  upstream.openRouter = () => {
    started();
    return pending.promise;
  };

  const refreshPromise = ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/refresh`,
    csrf: true,
  });
  await startedPromise;
  const disconnected = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/disconnect`,
    csrf: true,
  });
  assert.equal(disconnected.statusCode, 200, disconnected.body);
  pending.resolve({
    status: 200,
    body: { data: { label: 'Race key', limit: 5, limit_remaining: 4, usage: 1, limit_reset: 'daily' } },
  });
  const refresh = await refreshPromise;
  assert.equal(refresh.statusCode, 409);
  assert.equal((refresh.json() as { error: { code: string } }).error.code, 'connection_revoked');

  const row = harness.db
    .prepare(
      'SELECT status, provider_limit_units, provider_used_units, refresh_version, credential_ciphertext FROM provider_connections WHERE id = ?',
    )
    .get(created.connection.id) as {
    status: string;
    provider_limit_units: number;
    provider_used_units: number;
    refresh_version: number;
    credential_ciphertext: string;
  };
  assert.equal(row.status, 'revoked');
  assert.equal(row.provider_limit_units, 10_000_000, 'the in-flight refresh does not update the revoked row');
  assert.equal(row.provider_used_units, 5_000_000);
  assert.equal(row.refresh_version, 0);
  assert.equal(row.credential_ciphertext, '');
});

test('an older refresh response cannot overwrite a newer refresh snapshot', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Order key', limit: 10, limit_remaining: 9, usage: 1, limit_reset: 'weekly' } },
  });
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-out-of-order-key-777777' })).json() as {
    connection: ConnectionView;
  };
  const firstReply = deferredReply();
  const secondReply = deferredReply();
  let call = 0;
  let secondStarted!: () => void;
  const secondStartedPromise = new Promise<void>((resolve) => {
    secondStarted = resolve;
  });
  upstream.openRouter = () => {
    call += 1;
    if (call === 1) return firstReply.promise;
    secondStarted();
    return secondReply.promise;
  };

  const firstRefresh = ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/refresh`,
    csrf: true,
  });
  await waitForCondition(() => call === 1, 'first refresh should reach the mock provider');
  const secondRefresh = ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/refresh`,
    csrf: true,
  });
  await secondStartedPromise;

  secondReply.resolve({
    status: 200,
    body: { data: { label: 'Order key', limit: 8, limit_remaining: 6, usage: 2, limit_reset: 'weekly' } },
  });
  const newer = await secondRefresh;
  assert.equal(newer.statusCode, 200, newer.body);

  firstReply.resolve({
    status: 200,
    body: { data: { label: 'Order key', limit: 10, limit_remaining: 7, usage: 3, limit_reset: 'daily' } },
  });
  const older = await firstRefresh;
  assert.equal(older.statusCode, 409);
  assert.equal((older.json() as { error: { code: string } }).error.code, 'refresh_superseded');

  const stored = (await ada.request({ method: 'GET', url: '/api/providers' })).json() as { connections: ConnectionView[] };
  const connection = stored.connections.find((item) => item.id === created.connection.id)!;
  assert.equal(connection.usage.limitUnits, 8_000_000);
  assert.equal(connection.usage.usedUnits, 2_000_000);
  assert.equal(connection.usage.remainingUnits, 6_000_000);
  assert.equal(connection.usage.resetCadence, 'weekly');
  const row = harness.db
    .prepare('SELECT refresh_version FROM provider_connections WHERE id = ?')
    .get(created.connection.id) as { refresh_version: number };
  assert.equal(row.refresh_version, 1);
});

test('OpenRouter rows without balance provenance stay unverified until refreshed', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Legacy key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-legacy-provenance-444444', label: 'Legacy key' }))
    .json() as { connection: ConnectionView };
  harness.db
    .prepare(
      `UPDATE provider_connections
       SET provider_meta_json = ?, provider_limit_units = 20000000, provider_used_units = 5000000,
           provider_remaining_units = 15000000, provider_reset_at = '2026-12-21T00:00:00.000Z',
           provider_limit_source = 'reported'
       WHERE id = ?`,
    )
    .run(JSON.stringify({ resetCadence: 'weekly' }), created.connection.id);

  const listed = (await ada.request({ method: 'GET', url: '/api/providers' })).json() as { connections: ConnectionView[] };
  const unverified = listed.connections.find((item) => item.id === created.connection.id)!;
  assert.equal(unverified.usage.needsRefresh, true);
  assert.equal(unverified.usage.providerLimitKnown, false);
  assert.equal(unverified.usage.limitUnits, null);
  assert.equal(unverified.usage.usedUnits, null);
  assert.equal(unverified.usage.remainingUnits, null);
  assert.equal(unverified.usage.remainingCalculated, false);
  assert.equal(unverified.usage.source, 'unknown');
  assert.match(unverified.usage.note, /saved without balance provenance/);
  assert.match(unverified.usage.note, /hidden until you refresh/);

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Legacy key', limit: 30, limit_remaining: 20, usage: 10, limit_reset: 'daily' } },
  });
  const refreshed = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/refresh`,
    csrf: true,
  });
  assert.equal(refreshed.statusCode, 200, refreshed.body);
  const verified = (refreshed.json() as { connection: ConnectionView }).connection.usage;
  assert.equal(verified.needsRefresh, false);
  assert.equal(verified.providerLimitKnown, true);
  assert.equal(verified.limitUnits, 30_000_000);
  assert.equal(verified.usedUnits, 10_000_000);
  assert.equal(verified.remainingUnits, 20_000_000);
  assert.equal(verified.source, 'provider_reported');
  const meta = JSON.parse(
    (harness.db.prepare('SELECT provider_meta_json FROM provider_connections WHERE id = ?').get(created.connection.id) as {
      provider_meta_json: string;
    }).provider_meta_json,
  ) as { balanceProvenance?: number };
  assert.equal(meta.balanceProvenance, OPENROUTER_BALANCE_PROVENANCE);
});

test('rejected keys, upstream errors, and unreachable providers save nothing and never leak the key', async () => {
  const before = (harness.db.prepare('SELECT COUNT(*) AS n FROM provider_connections').get() as { n: number }).n;

  upstream.openRouter = () => ({ status: 401, body: { error: { message: 'No auth' } } });
  const rejected = await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-rejected-secret-000000' });
  assert.equal(rejected.statusCode, 400);
  assert.equal((rejected.json() as { error: { code: string } }).error.code, 'provider_key_rejected');
  assert.ok(!rejected.body.includes('rejected-secret'));

  upstream.openRouter = () => ({ status: 500, body: { error: 'boom' } });
  const errored = await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-error-secret-000000' });
  assert.equal(errored.statusCode, 502);
  assert.equal((errored.json() as { error: { code: string } }).error.code, 'provider_error');

  upstream.openRouter = () => ({ status: 200, body: { unexpected: true } });
  const malformed = await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-malformed-secret-00000' });
  assert.equal(malformed.statusCode, 502);

  const invalid = await connect(ada, { provider: 'openrouter', apiKey: 'short' });
  assert.equal(invalid.statusCode, 400);
  const unknown = await connect(ada, { provider: 'gemini', apiKey: 'sk-or-v1-whatever-000000' });
  assert.equal(unknown.statusCode, 400);
  const withCsrf = await ada.request({
    method: 'POST',
    url: '/api/providers/connections',
    payload: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
  });
  assert.equal(withCsrf.statusCode, 403);

  const afterCount = (harness.db.prepare('SELECT COUNT(*) AS n FROM provider_connections').get() as { n: number }).n;
  assert.equal(afterCount, before);

  const broken = await createHarness({ env: { AUTH_DEV_MODE: 'true', OPENROUTER_BASE_URL: 'http://127.0.0.1:1' } });
  try {
    const browser = await devSignIn(broken.app, 'offline@example.test');
    const response = await browser.request({
      method: 'POST',
      url: '/api/providers/connections',
      payload: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
      csrf: true,
    });
    assert.equal(response.statusCode, 502);
    assert.equal((response.json() as { error: { code: string } }).error.code, 'provider_unreachable');
    assert.equal((broken.db.prepare('SELECT COUNT(*) AS n FROM provider_connections').get() as { n: number }).n, 0);
  } finally {
    await broken.close();
  }
});

test('Anthropic and OpenAI keys are verified with their real headers and labelled Neither yet', async () => {
  upstream.requests.length = 0;
  upstream.anthropic = () => ({ status: 200, body: { data: [{ id: 'claude-model' }] } });
  upstream.openai = () => ({ status: 200, body: { data: [{ id: 'gpt-model' }] } });

  const anthropicResponse = await connect(ada, { provider: 'anthropic', apiKey: ANTHROPIC_KEY, label: 'Claude key' });
  assert.equal(anthropicResponse.statusCode, 201, anthropicResponse.body);
  const anthropicConnection = (anthropicResponse.json() as { connection: ConnectionView }).connection;
  assert.equal(anthropicConnection.capabilityLabel, 'Neither yet');
  assert.equal(anthropicConnection.sharing.capability, 'unsupported');
  assert.equal(anthropicConnection.tracking.capability, 'unavailable');
  assert.equal(anthropicConnection.usage.providerLimitKnown, false);
  assert.equal(anthropicConnection.usage.limitUnits, null);
  assert.equal(anthropicConnection.usage.remainingUnits, null);
  assert.equal(anthropicConnection.usage.usedUnits, null);
  const anthropicCall = upstream.requests.find((r) => r.path === '/anthropic/v1/models');
  assert.equal(anthropicCall?.apiKey, ANTHROPIC_KEY);
  assert.equal(anthropicCall?.anthropicVersion, '2023-06-01');

  const openaiResponse = await connect(ada, { provider: 'openai', apiKey: OPENAI_KEY, label: 'OpenAI key' });
  assert.equal(openaiResponse.statusCode, 201, openaiResponse.body);
  const openaiConnection = (openaiResponse.json() as { connection: ConnectionView }).connection;
  assert.equal(openaiConnection.capabilityLabel, 'Neither yet');
  assert.equal(openaiConnection.usage.limitUnits, null);
  const openaiCall = upstream.requests.find((r) => r.path === '/openai/v1/models');
  assert.equal(openaiCall?.authorization, `Bearer ${OPENAI_KEY}`);

  upstream.anthropic = () => ({ status: 401, body: { error: 'bad key' } });
  const anthropicRejected = await connect(ada, { provider: 'anthropic', apiKey: 'sk-ant-api03-bad-key-000000' });
  assert.equal(anthropicRejected.statusCode, 400);
  assert.equal((anthropicRejected.json() as { error: { code: string } }).error.code, 'provider_key_rejected');
});

test('connections are private to their owner and can be refreshed', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Refresh key', limit: 10, limit_remaining: 9.5, usage: 0.5, limit_reset: 'daily' } },
  });
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-refresh-key-777777' })).json() as {
    connection: ConnectionView;
  };
  const id = created.connection.id;

  const eveList = (await eve.request({ method: 'GET', url: '/api/providers' })).json() as { connections: ConnectionView[] };
  assert.ok(!eveList.connections.some((c) => c.id === id));

  const eveRefresh = await eve.request({
    method: 'POST',
    url: `/api/providers/connections/${id}/refresh`,
    csrf: true,
  });
  assert.equal(eveRefresh.statusCode, 404);
  const eveDisconnect = await eve.request({
    method: 'POST',
    url: `/api/providers/connections/${id}/disconnect`,
    csrf: true,
  });
  assert.equal(eveDisconnect.statusCode, 404);

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Refresh key', limit: 10, limit_remaining: 8, usage: 2, limit_reset: 'daily' } },
  });
  const refreshed = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${id}/refresh`,
    csrf: true,
  });
  assert.equal(refreshed.statusCode, 200, refreshed.body);
  const updated = (refreshed.json() as { connection: ConnectionView }).connection;
  assert.equal(updated.usage.remainingUnits, 8_000_000);
  assert.equal(updated.usage.usedUnits, 2_000_000);
  assert.equal(updated.usage.resetsAt, '2026-12-17T00:00:00.000Z');

  const withoutCsrf = await ada.request({ method: 'POST', url: `/api/providers/connections/${id}/refresh` });
  assert.equal(withoutCsrf.statusCode, 403);

  upstream.openRouter = () => ({ status: 401, body: {} });
  const failedRefresh = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${id}/refresh`,
    csrf: true,
  });
  assert.equal(failedRefresh.statusCode, 400);
  const stillThere = await ada.request({ method: 'GET', url: '/api/providers' });
  const stored = (stillThere.json() as { connections: ConnectionView[] }).connections.find((c) => c.id === id)!;
  assert.equal(stored.status, 'active');
  assert.equal(stored.usage.remainingUnits, 8_000_000, 'a failed refresh keeps the last verified snapshot');
});

function seedCommitments(connectionId: string, recipientId: string, requesterId: string) {
  const now = harness.clock.now().toISOString();
  const windowStart = '2026-12-14T00:00:00.000Z';
  const windowEnd = '2026-12-21T00:00:00.000Z';
  const groupId = `grp_test_${Math.random().toString(36).slice(2)}`;
  harness.db.prepare("INSERT INTO groups (id, name, owner_id, created_at) VALUES (?, 'Fixture House', ?, ?)").run(groupId, recipientId, now);
  harness.db.prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(groupId, recipientId, now);
  harness.db.prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(groupId, requesterId, now);
  const requestId = `req_test_${Math.random().toString(36).slice(2)}`;
  harness.db
    .prepare(
      `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
        total_allowance_units, requested_units, window_start, window_end, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'openrouter', 10, 1000000, 100000, ?, ?, 'approved', ?)`,
    )
    .run(requestId, groupId, requesterId, recipientId, connectionId, windowStart, windowEnd, now);
  const shareId = `shr_test_${Math.random().toString(36).slice(2)}`;
  harness.db
    .prepare(
      `INSERT INTO shares (id, request_id, group_id, requester_id, recipient_id, recipient_connection_id, provider,
        window_start, window_end, granted_units, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'openrouter', ?, ?, 100000, 'active', ?, ?)`,
    )
    .run(shareId, requestId, groupId, requesterId, recipientId, connectionId, windowStart, windowEnd, now, now);
  const pendingId = `req_test_${Math.random().toString(36).slice(2)}`;
  harness.db
    .prepare(
      `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
        total_allowance_units, requested_units, window_start, window_end, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'openrouter', 5, 1000000, 50000, ?, ?, 'pending', ?)`,
    )
    .run(pendingId, groupId, requesterId, recipientId, connectionId, windowStart, windowEnd, now);
  return { groupId, requestId, shareId, pendingId };
}

test('disconnecting a provider revokes active shares, cancels pending requests, and notifies the requester', async () => {
  upstream.openRouter = () => ({ status: 200, body: { data: { limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' } } });
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-shared-key-555555' })).json() as {
    connection: ConnectionView;
  };
  const adaSession = (await ada.request({ method: 'GET', url: '/api/session' })).json() as { user: { id: string } };
  const eveSession = (await eve.request({ method: 'GET', url: '/api/session' })).json() as { user: { id: string } };
  const fixture = seedCommitments(created.connection.id, adaSession.user.id, eveSession.user.id);

  const disconnected = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/disconnect`,
    csrf: true,
  });
  assert.equal(disconnected.statusCode, 200, disconnected.body);
  const result = disconnected.json() as { connection: ConnectionView; revokedShares: number; canceledRequests: number };
  assert.equal(result.connection.status, 'revoked');
  assert.ok(result.connection.revokedAt);
  assert.equal(result.revokedShares, 1);
  assert.equal(result.canceledRequests, 1);

  const wiped = harness.db
    .prepare(
      'SELECT credential_ciphertext, credential_iv, credential_tag, credential_hint FROM provider_connections WHERE id = ?',
    )
    .get(created.connection.id) as {
    credential_ciphertext: string;
    credential_iv: string;
    credential_tag: string;
    credential_hint: string;
  };
  assert.deepEqual(
    { ciphertext: wiped.credential_ciphertext, iv: wiped.credential_iv, tag: wiped.credential_tag },
    { ciphertext: '', iv: '', tag: '' },
    'disconnecting removes the encrypted credential from storage',
  );
  assert.equal(wiped.credential_hint, 'sk-o…5555');
  assert.throws(
    () =>
      decryptSecret(
        { ciphertext: wiped.credential_ciphertext, iv: wiped.credential_iv, tag: wiped.credential_tag },
        harness.ctx.config.encryptionKey,
      ),
    'no credential remains to decrypt after disconnecting',
  );

  const share = harness.db.prepare('SELECT status FROM shares WHERE id = ?').get(fixture.shareId) as { status: string };
  assert.equal(share.status, 'revoked');
  const pending = harness.db.prepare('SELECT status, decided_at, decided_by FROM requests WHERE id = ?').get(fixture.pendingId) as {
    status: string;
    decided_at: string | null;
    decided_by: string | null;
  };
  assert.equal(pending.status, 'canceled');
  assert.ok(pending.decided_at);
  assert.equal(pending.decided_by, adaSession.user.id);

  const eveNotifications = (await eve.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string }>;
  };
  assert.ok(eveNotifications.notifications.some((n) => n.kind === 'share.revoked'));
  assert.ok(eveNotifications.notifications.some((n) => n.kind === 'request.canceled'));

  const refreshAfter = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/refresh`,
    csrf: true,
  });
  assert.equal(refreshAfter.statusCode, 409);
  const disconnectAgain = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${created.connection.id}/disconnect`,
    csrf: true,
  });
  assert.equal(disconnectAgain.statusCode, 409);
});

test('removing or leaving a group stops that group’s shares and pending requests', async () => {
  upstream.openRouter = () => ({ status: 200, body: { data: { limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' } } });
  const adaSession = (await ada.request({ method: 'GET', url: '/api/session' })).json() as { user: { id: string } };
  const eveSession = (await eve.request({ method: 'GET', url: '/api/session' })).json() as { user: { id: string } };
  const created = (await connect(ada, { provider: 'openrouter', apiKey: 'sk-or-v1-leave-key-444444' })).json() as {
    connection: ConnectionView;
  };
  const fixture = seedCommitments(created.connection.id, adaSession.user.id, eveSession.user.id);

  const leave = await eve.request({ method: 'POST', url: `/api/groups/${fixture.groupId}/leave`, csrf: true });
  assert.equal(leave.statusCode, 200, leave.body);
  const leaveResult = leave.json() as { revokedShares: number; canceledRequests: number };
  assert.equal(leaveResult.revokedShares, 1);
  assert.equal(leaveResult.canceledRequests, 1);
  const share = harness.db.prepare('SELECT status FROM shares WHERE id = ?').get(fixture.shareId) as { status: string };
  assert.equal(share.status, 'revoked');
  const pending = harness.db.prepare('SELECT status FROM requests WHERE id = ?').get(fixture.pendingId) as { status: string };
  assert.equal(pending.status, 'canceled');
});
