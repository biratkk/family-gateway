import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { ConnectionView } from '../../src/domain/connections.ts';
import { disconnectProvider } from '../../src/domain/connections.ts';
import type { IssuedOpenCodeCredential } from '../../src/domain/opencode-credentials.ts';
import { revokeOpenCodeCredential } from '../../src/domain/opencode-credentials.ts';
import { sha256Hex } from '../../src/lib/crypto.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock } from '../../src/lib/time.ts';
import { startMockOpenCodeUpstream, type MockOpenCodeUpstream, type PilotReply } from '../helpers/mock-opencode-upstream.ts';
import { createHarness, devSignIn, type BrowserSession, type TestHarness } from '../helpers/test-app.ts';

const PILOT_SLUG = 'test-vendor/pilot-model';
const PILOT_WARNING_PATTERN = /Experimental self-hosted pilot/;

let upstream: MockOpenCodeUpstream;
let harness: TestHarness;
let ada: BrowserSession;
let eve: BrowserSession;
let keySequence = 0;

function defaultChatReply(): PilotReply {
  return {
    status: 200,
    body: {
      id: 'chatcmpl-pilot',
      object: 'chat.completion',
      created: 1,
      model: PILOT_SLUG,
      choices: [{ index: 0, message: { role: 'assistant', content: 'Mock reply.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
    },
  };
}

before(async () => {
  upstream = await startMockOpenCodeUpstream();
  harness = await createHarness({
    backend: 'sqlite',
    env: {
      AUTH_DEV_MODE: 'true',
      OPENCODE_PILOT_ENABLED: 'true',
      OPENCODE_PILOT_TIER_ALIAS: 'standard',
      OPENCODE_PILOT_MODEL_SLUG: PILOT_SLUG,
      OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '4096',
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
      OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
      RATE_LIMIT_AI_CALLS_PER_MINUTE: '1000',
      RATE_LIMIT_AI_TOKENS_PER_MINUTE: '10000000',
      RATE_LIMIT_MUTATIONS_PER_MINUTE: '1000',
    },
  });
  ada = await devSignIn(harness.app, 'ada@example.test', 'Ada Lovelace');
  eve = await devSignIn(harness.app, 'eve@example.test', 'Eve Outsider');
});

beforeEach(() => {
  harness.ctx.rateLimiter = new RateLimiter(harness.clock);
  upstream.requests.length = 0;
  upstream.onKey = () => ({
    status: 200,
    body: { data: { label: 'Pilot key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  upstream.onChat = () => defaultChatReply();
});

after(async () => {
  await harness.close();
  await upstream.close();
});

async function connectOpenRouter(browser: BrowserSession, label = 'Pilot OpenRouter key') {
  const apiKey = `sk-or-v1-pilot-secret-${++keySequence}-abcdef`;
  const response = await browser.request({
    method: 'POST',
    url: '/api/providers/connections',
    payload: { provider: 'openrouter', apiKey, label },
    csrf: true,
  });
  assert.equal(response.statusCode, 201, response.body);
  return { connection: (response.json() as { connection: ConnectionView }).connection, apiKey };
}

async function issueCredential(
  browser: BrowserSession,
  connectionId: string,
  name = 'OpenCode pilot',
): Promise<IssuedOpenCodeCredential> {
  const response = await browser.request({
    method: 'POST',
    url: '/api/tools/opencode/credentials',
    payload: { connectionId, name },
    csrf: true,
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json() as IssuedOpenCodeCredential;
}

function chat(token: string, payload: unknown, headers: Record<string, string> = {}) {
  return harness.app.inject({
    method: 'POST',
    url: '/api/tools/opencode/v1/chat/completions',
    headers: { authorization: `Bearer ${token}`, ...headers },
    payload: payload as object,
  });
}

function chatRequests() {
  return upstream.requests.filter((request) => request.path === '/openrouter/chat/completions');
}

async function waitForCondition(check: () => boolean | Promise<boolean>, message: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(message);
}

async function latestUsageEvent(credentialId: string): Promise<Record<string, unknown> | undefined> {
  return harness.db.get<Record<string, unknown>>(
    'SELECT * FROM usage_events WHERE credential_id = ? ORDER BY rowid DESC LIMIT 1',
    [credentialId],
  );
}

test('OpenCode pilot is disabled by default and exposes an explicit experimental status when enabled', async () => {
  const disabled = await createHarness({
    backend: 'sqlite',
    env: {
      AUTH_DEV_MODE: 'true',
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
      OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    },
  });
  try {
    const user = await devSignIn(disabled.app, 'disabled@example.test', 'Disabled Pilot');
    const status = await user.request({ method: 'GET', url: '/api/tools/opencode' });
    assert.equal(status.statusCode, 200);
    const body = status.json() as {
      pilot: { enabled: boolean; experimental: boolean; tierAlias: string | null; modelSlug: string | null; warning: string };
      credentials: unknown[];
    };
    assert.equal(body.pilot.enabled, false);
    assert.equal(body.pilot.experimental, true);
    assert.equal(body.pilot.tierAlias, null);
    assert.equal(body.pilot.modelSlug, null);
    assert.match(body.pilot.warning, PILOT_WARNING_PATTERN);
    assert.deepEqual(body.credentials, []);

    const issue = await user.request({
      method: 'POST',
      url: '/api/tools/opencode/credentials',
      payload: { connectionId: 'con_missing' },
      csrf: true,
    });
    assert.equal(issue.statusCode, 403);
    assert.equal((issue.json() as { error: { code: string } }).error.code, 'opencode_pilot_disabled');

    upstream.requests.length = 0;
    const proxy = await disabled.app.inject({
      method: 'POST',
      url: '/api/tools/opencode/v1/chat/completions',
      headers: { authorization: 'Bearer fgw_oc_anything' },
      payload: { model: 'standard', messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(proxy.statusCode, 403);
    assert.equal((proxy.json() as { error: { code: string } }).error.code, 'opencode_pilot_disabled');
    assert.equal(upstream.requests.length, 0, 'disabled pilot never contacts OpenRouter');
  } finally {
    await disabled.close();
  }

  const status = await ada.request({ method: 'GET', url: '/api/tools/opencode' });
  assert.equal(status.statusCode, 200);
  const body = status.json() as {
    pilot: {
      enabled: boolean;
      experimental: boolean;
      tierAlias: string;
      modelSlug: string;
      maxOutputTokens: number;
      baseUrl: string;
      warning: string;
      billingNotice: string;
      cancellationNotice: string;
    };
  };
  assert.equal(body.pilot.enabled, true);
  assert.equal(body.pilot.experimental, true);
  assert.equal(body.pilot.tierAlias, 'standard');
  assert.equal(body.pilot.modelSlug, PILOT_SLUG);
  assert.equal(body.pilot.maxOutputTokens, 4096);
  assert.equal(body.pilot.baseUrl, 'http://localhost:3000/api/tools/opencode/v1');
  assert.match(body.pilot.warning, PILOT_WARNING_PATTERN);
  assert.match(body.pilot.warning, /never shares allowances/);
  assert.match(body.pilot.warning, /never falls back/);
  assert.match(body.pilot.warning, /can incur charges/);
  assert.match(body.pilot.billingNotice, /not a spending limit or bill guarantee/);
  assert.match(body.pilot.cancellationNotice, /charges.*already incurred cannot be undone/);

  const signedOut = await harness.app.inject({ method: 'GET', url: '/api/tools/opencode' });
  assert.equal(signedOut.statusCode, 401);
});

test('OpenCode credential is issued once, stored only as a hash, and bound to an owned active OpenRouter connection', async () => {
  const { connection } = await connectOpenRouter(ada, 'Issuance key');
  upstream.requests.length = 0;
  const issued = await issueCredential(ada, connection.id, 'Laptop OpenCode');

  assert.match(issued.token, /^fgw_oc_[A-Za-z0-9_-]{40,}$/);
  assert.equal(issued.credential.name, 'Laptop OpenCode');
  assert.equal(issued.credential.connectionId, connection.id);
  assert.equal(issued.credential.connectionStatus, 'active');
  assert.equal(issued.credential.tierAlias, 'standard');
  assert.equal(issued.credential.modelSlug, PILOT_SLUG);
  assert.equal(issued.credential.tokenPrefix, issued.token.slice(0, 13));
  assert.equal(issued.credential.usable, true);
  assert.equal(issued.credential.status, 'active');
  assert.equal(issued.setup.baseUrl, 'http://localhost:3000/api/tools/opencode/v1');
  assert.equal(issued.setup.model, 'standard');
  assert.equal(issued.setup.experimental, true);
  assert.match(issued.setup.warning, PILOT_WARNING_PATTERN);

  const row = (await harness.db.get<Record<string, unknown>>(
    'SELECT * FROM gateway_credentials WHERE id = ?',
    [issued.credential.id],
  ))!;
  assert.equal(row.token_hash, sha256Hex(issued.token));
  assert.notEqual(row.token_hash, issued.token);
  assert.equal(row.token_prefix, issued.token.slice(0, 13));
  assert.equal(row.connection_id, connection.id);
  assert.equal(row.model_slug, PILOT_SLUG);
  assert.equal(row.tier_alias, 'standard');
  assert.equal(row.tool, 'opencode');
  assert.equal(row.revoked_at, null);
  assert.ok(!JSON.stringify(row).includes(issued.token), 'full token is never stored');

  const listed = await ada.request({ method: 'GET', url: '/api/tools/opencode' });
  assert.equal(listed.statusCode, 200);
  assert.ok(!listed.body.includes(issued.token), 'token is not returned again');
  assert.ok(!listed.body.includes(sha256Hex(issued.token)), 'token hash is not returned');
  const credentials = (listed.json() as { credentials: Array<Record<string, unknown>> }).credentials;
  assert.ok(credentials.some((credential) => credential.id === issued.credential.id && credential.usable === true));
  assert.equal(upstream.requests.length, 0, 'issuing a credential never contacts OpenRouter');

  const anthropicKey = 'sk-ant-pilot-test-key-123456';
  const anthropic = await ada.request({
    method: 'POST',
    url: '/api/providers/connections',
    payload: { provider: 'anthropic', apiKey: anthropicKey, label: 'Anthropic key' },
    csrf: true,
  });
  assert.equal(anthropic.statusCode, 201, anthropic.body);
  const anthropicConnection = (anthropic.json() as { connection: ConnectionView }).connection;
  const wrongProvider = await ada.request({
    method: 'POST',
    url: '/api/tools/opencode/credentials',
    payload: { connectionId: anthropicConnection.id },
    csrf: true,
  });
  assert.equal(wrongProvider.statusCode, 400);
  assert.equal((wrongProvider.json() as { error: { code: string } }).error.code, 'openrouter_connection_required');

  const notOwned = await eve.request({
    method: 'POST',
    url: '/api/tools/opencode/credentials',
    payload: { connectionId: connection.id },
    csrf: true,
  });
  assert.equal(notOwned.statusCode, 404);

  const disconnected = await connectOpenRouter(ada, 'To be disconnected');
  const disconnect = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${disconnected.connection.id}/disconnect`,
    payload: {},
    csrf: true,
  });
  assert.equal(disconnect.statusCode, 200, disconnect.body);
  const issueDisconnected = await ada.request({
    method: 'POST',
    url: '/api/tools/opencode/credentials',
    payload: { connectionId: disconnected.connection.id },
    csrf: true,
  });
  assert.equal(issueDisconnected.statusCode, 409);
  assert.equal((issueDisconnected.json() as { error: { code: string } }).error.code, 'connection_revoked');
  assert.equal(chatRequests().length, 0);
});

test('owner revoke, disconnect, disabled pilot, outdated settings, and invalid tokens are enforced before upstream calls', async () => {
  const { connection } = await connectOpenRouter(ada);
  const issued = await issueCredential(ada, connection.id);
  const payload = { model: 'standard', messages: [{ role: 'user', content: 'hello' }] };

  const notOwner = await eve.request({
    method: 'POST',
    url: `/api/tools/opencode/credentials/${issued.credential.id}/revoke`,
    payload: {},
    csrf: true,
  });
  assert.equal(notOwner.statusCode, 404);
  const stillActive = (await harness.db.get<{ revoked_at: string | null }>(
    'SELECT revoked_at FROM gateway_credentials WHERE id = ?',
    [issued.credential.id],
  ))!;
  assert.equal(stillActive.revoked_at, null);

  const revoked = await ada.request({
    method: 'POST',
    url: `/api/tools/opencode/credentials/${issued.credential.id}/revoke`,
    payload: {},
    csrf: true,
  });
  assert.equal(revoked.statusCode, 200, revoked.body);
  const revokedView = (revoked.json() as { credential: { status: string; revokedAt: string | null; usable: boolean } }).credential;
  assert.equal(revokedView.status, 'revoked');
  assert.ok(revokedView.revokedAt);
  assert.equal(revokedView.usable, false);

  upstream.requests.length = 0;
  const afterRevoke = await chat(issued.token, payload);
  assert.equal(afterRevoke.statusCode, 403);
  assert.equal((afterRevoke.json() as { error: { code: string } }).error.code, 'credential_revoked');
  assert.equal(upstream.requests.length, 0);

  const second = await connectOpenRouter(ada, 'Disconnect enforcement');
  const secondIssue = await issueCredential(ada, second.connection.id);
  const disconnect = await ada.request({
    method: 'POST',
    url: `/api/providers/connections/${second.connection.id}/disconnect`,
    payload: {},
    csrf: true,
  });
  assert.equal(disconnect.statusCode, 200, disconnect.body);
  const boundRow = (await harness.db.get<{ revoked_at: string | null }>(
    'SELECT revoked_at FROM gateway_credentials WHERE id = ?',
    [secondIssue.credential.id],
  ))!;
  assert.ok(boundRow.revoked_at, 'disconnecting the provider connection revokes its bound credential');
  const afterDisconnect = await chat(secondIssue.token, payload);
  assert.equal(afterDisconnect.statusCode, 403);
  assert.equal((afterDisconnect.json() as { error: { code: string } }).error.code, 'credential_revoked');
  assert.equal(chatRequests().length, 0);

  const invalid = await chat('fgw_oc_not-a-real-credential', payload);
  assert.equal(invalid.statusCode, 401);
  assert.equal((invalid.json() as { error: { code: string } }).error.code, 'invalid_gateway_credential');
  const missing = await harness.app.inject({
    method: 'POST',
    url: '/api/tools/opencode/v1/chat/completions',
    headers: { cookie: ada.header() },
    payload,
  });
  assert.equal(missing.statusCode, 401);
  assert.equal(chatRequests().length, 0);

  const third = await connectOpenRouter(ada, 'Settings enforcement');
  const thirdIssue = await issueCredential(ada, third.connection.id);
  const savedPilot = { ...harness.ctx.config.opencodePilot };
  try {
    harness.ctx.config.opencodePilot = { ...savedPilot, enabled: false };
    const disabledCall = await chat(thirdIssue.token, payload);
    assert.equal(disabledCall.statusCode, 403);
    assert.equal((disabledCall.json() as { error: { code: string } }).error.code, 'opencode_pilot_disabled');
    const canStillRevoke = await ada.request({
      method: 'POST',
      url: `/api/tools/opencode/credentials/${thirdIssue.credential.id}/revoke`,
      payload: {},
      csrf: true,
    });
    assert.equal(canStillRevoke.statusCode, 200, 'owner can revoke while the pilot is disabled');

    harness.ctx.config.opencodePilot = savedPilot;
    const fourthIssue = await issueCredential(ada, third.connection.id);
    harness.ctx.config.opencodePilot = { ...savedPilot, modelSlug: 'test-vendor/different-model' };
    const outdatedCall = await chat(fourthIssue.token, payload);
    assert.equal(outdatedCall.statusCode, 403);
    assert.equal((outdatedCall.json() as { error: { code: string } }).error.code, 'credential_outdated');
  } finally {
    harness.ctx.config.opencodePilot = savedPilot;
  }
  assert.equal(chatRequests().length, 0);
});

test('revocation and connection state are rechecked immediately before upstream dispatch', async () => {
  const { connection } = await connectOpenRouter(ada, 'Predispatch key');
  const issued = await issueCredential(ada, connection.id);
  const payload = { model: 'standard', messages: [{ role: 'user', content: 'hello' }] };
  const credentialRow = (await harness.db.get<{ user_id: string }>(
    'SELECT user_id FROM gateway_credentials WHERE id = ?',
    [issued.credential.id],
  ))!;

  function armTokenConsume(callback: () => void): void {
    const limiter = new RateLimiter(harness.clock);
    const original = limiter.consume.bind(limiter);
    let fired = false;
    limiter.consume = (key, limit, windowMs, amount = 1) => {
      const result = original(key, limit, windowMs, amount);
      if (!fired && key.startsWith('opencode-tokens:')) {
        fired = true;
        callback();
      }
      return result;
    };
    harness.ctx.rateLimiter = limiter;
  }

  upstream.requests.length = 0;
  armTokenConsume(() => {
    void revokeOpenCodeCredential(harness.ctx, credentialRow.user_id, issued.credential.id);
  });
  const revoked = await chat(issued.token, payload);
  assert.equal(revoked.statusCode, 403);
  assert.equal((revoked.json() as { error: { code: string } }).error.code, 'credential_revoked');
  assert.equal(chatRequests().length, 0, 'revoked credential never dispatches upstream');

  const disconnectedIssue = await issueCredential(ada, connection.id);
  armTokenConsume(() => {
    void disconnectProvider(harness.ctx, credentialRow.user_id, connection.id);
  });
  const disconnected = await chat(disconnectedIssue.token, payload);
  assert.equal(disconnected.statusCode, 403);
  assert.equal((disconnected.json() as { error: { code: string } }).error.code, 'credential_revoked');
  assert.equal(chatRequests().length, 0, 'disconnected connection never dispatches upstream');

  const { connection: secondConnection } = await connectOpenRouter(ada, 'Direct connection cutoff');
  const secondIssue = await issueCredential(ada, secondConnection.id);
  armTokenConsume(() => {
    void harness.db.run(
      "UPDATE provider_connections SET status = 'revoked', credential_ciphertext = '', credential_iv = '', credential_tag = '' WHERE id = ?",
      [secondConnection.id],
    );
  });
  const unavailable = await chat(secondIssue.token, payload);
  assert.equal(unavailable.statusCode, 403);
  assert.equal((unavailable.json() as { error: { code: string } }).error.code, 'connection_disconnected');
  assert.equal(chatRequests().length, 0, 'inactive connection never dispatches upstream');
});

test('chat completions constrain models, body fields, upstream headers, and record usage without prompts', async () => {
  const { connection, apiKey } = await connectOpenRouter(ada);
  const issued = await issueCredential(ada, connection.id);
  upstream.requests.length = 0;

  const response = await chat(
    issued.token,
    {
      model: 'standard',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Prompt secret alpha' },
      ],
      temperature: 0.2,
      max_tokens: 100,
      tools: [
        {
          type: 'function',
          function: {
            name: 'lookup',
            description: 'Look up a value',
            parameters: { type: 'object', properties: { q: { type: 'string' } } },
          },
        },
      ],
      tool_choice: 'auto',
      stream: false,
    },
    {
      'x-injected': 'must-not-forward',
      cookie: 'other=secret',
      accept: 'text/plain',
      'x-api-key': 'must-not-forward-either',
    },
  );
  assert.equal(response.statusCode, 200, response.body);
  assert.match(String(response.headers['content-type']), /application\/json/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(!response.body.includes(apiKey), 'provider key is never in the response');
  assert.ok(!response.body.includes(issued.token), 'gateway token is never in the response');
  const responseBody = response.json() as { model: string; choices: Array<{ message: { content: string } }> };
  assert.equal(responseBody.model, PILOT_SLUG);
  assert.equal(responseBody.choices[0]!.message.content, 'Mock reply.');

  const calls = chatRequests();
  assert.equal(calls.length, 1);
  const upstreamCall = calls[0]!;
  assert.equal(upstreamCall.method, 'POST');
  assert.equal(upstreamCall.headers.authorization, `Bearer ${apiKey}`);
  assert.equal(upstreamCall.headers['content-type'], 'application/json');
  assert.equal(upstreamCall.headers.accept, 'application/json');
  assert.equal(upstreamCall.headers['x-injected'], undefined);
  assert.equal(upstreamCall.headers['x-api-key'], undefined);
  assert.equal(upstreamCall.headers.cookie, undefined);
  assert.ok(!JSON.stringify(upstreamCall.headers).includes(issued.token), 'gateway credential is not sent upstream');

  const upstreamBody = upstreamCall.bodyJson as Record<string, unknown>;
  assert.deepEqual(Object.keys(upstreamBody).sort(), [
    'max_tokens',
    'messages',
    'model',
    'stream',
    'temperature',
    'tool_choice',
    'tools',
  ]);
  assert.equal(upstreamBody.model, PILOT_SLUG);
  assert.equal(upstreamBody.stream, false);
  assert.equal(upstreamBody.temperature, 0.2);
  assert.equal(upstreamBody.max_tokens, 100);
  assert.equal(upstreamBody.tool_choice, 'auto');
  assert.equal((upstreamBody.messages as unknown[]).length, 2);
  assert.equal((upstreamBody.tools as unknown[]).length, 1);
  assert.ok(!upstreamCall.bodyText.includes(apiKey), 'provider key is never sent in the request body');

  const usage = await latestUsageEvent(issued.credential.id);
  assert.ok(usage);
  assert.equal(usage.provider, 'openrouter');
  assert.equal(usage.model, PILOT_SLUG);
  assert.equal(usage.tier, 'standard');
  assert.equal(usage.status, 'completed');
  assert.equal(usage.prompt_tokens, 12);
  assert.equal(usage.completion_tokens, 5);
  assert.equal(usage.cost_source, 'provider_reported');
  assert.equal(usage.share_id, null);
  const usageText = JSON.stringify(usage);
  assert.ok(!usageText.includes('Prompt secret alpha'), 'prompt text is not stored in usage events');
  assert.ok(!usageText.includes('Be brief.'), 'system prompt is not stored in usage events');
  assert.ok(!usageText.includes('Mock reply.'), 'response text is not stored in usage events');
  const credentialRow = (await harness.db.get<{ last_used_at: string | null }>(
    'SELECT last_used_at FROM gateway_credentials WHERE id = ?',
    [issued.credential.id],
  ))!;
  assert.ok(credentialRow.last_used_at);

  upstream.requests.length = 0;
  const wrongModel = await chat(issued.token, {
    model: 'test-vendor/other-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(wrongModel.statusCode, 400);
  assert.equal((wrongModel.json() as { error: { code: string } }).error.code, 'model_not_allowed');
  const missingModel = await chat(issued.token, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(missingModel.statusCode, 400);
  assert.equal((missingModel.json() as { error: { code: string } }).error.code, 'model_not_allowed');

  for (const field of ['models', 'provider', 'route', 'transforms', 'plugins', 'fallback']) {
    const rejected = await chat(issued.token, {
      model: 'standard',
      messages: [{ role: 'user', content: 'hi' }],
      [field]: 'anything',
    });
    assert.equal(rejected.statusCode, 400, `${field} must be rejected`);
    assert.equal((rejected.json() as { error: { code: string } }).error.code, 'routing_not_allowed');
  }
  const unknown = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'hi' }],
    user: 'track-me',
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal((unknown.json() as { error: { code: string } }).error.code, 'unsupported_parameter');
  const image = await chat(issued.token, {
    model: 'standard',
    messages: [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: 'https://example.test/image.png' } }],
      },
    ],
  });
  assert.equal(image.statusCode, 400);
  assert.equal((image.json() as { error: { code: string } }).error.code, 'unsupported_message_content');
  assert.equal(upstream.requests.length, 0, 'rejected requests never reach OpenRouter');

  const slugAccepted = await chat(issued.token, {
    model: PILOT_SLUG,
    messages: [{ role: 'user', content: 'use configured slug' }],
  });
  assert.equal(slugAccepted.statusCode, 200, slugAccepted.body);
  assert.equal(chatRequests().length, 1);
  assert.equal((chatRequests()[0]!.bodyJson as { model: string }).model, PILOT_SLUG);
});

test('streaming chat completions pass SSE chunks and tool round-trips through and capture provider usage', async () => {
  const { connection } = await connectOpenRouter(ada);
  const issued = await issueCredential(ada, connection.id);
  upstream.requests.length = 0;
  upstream.onChat = () => ({
    status: 200,
    chunks: [
      'data: {"id":"chunk-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"chunk-2","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"README.md\\"}"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"chunk-3","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":20,',
      '"completion_tokens":9,"total_tokens":29}}\n\n',
      'data: [DONE]\n\n',
    ],
  });

  const response = await chat(issued.token, {
    model: 'standard',
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'system', content: 'Stream prompt secret system' },
      { role: 'user', content: 'Stream prompt secret user' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_prev',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":"old.txt"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_prev', name: 'read_file', content: 'old file contents' },
    ],
    tools: [
      {
        type: 'function',
        function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } },
      },
      {
        type: 'function',
        function: { name: 'write_file', description: 'Write a file', parameters: { type: 'object' } },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'read_file' } },
    parallel_tool_calls: false,
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.match(String(response.headers['content-type']), /text\/event-stream/);
  assert.equal(response.headers['cache-control'], 'no-cache, no-store');
  assert.equal(response.headers['x-accel-buffering'], 'no');
  assert.match(response.body, /"tool_calls"/);
  assert.match(response.body, /read_file/);
  assert.match(response.body, /data: \[DONE\]/);
  assert.ok(!response.body.includes('sk-or-v1-'));

  const calls = chatRequests();
  assert.equal(calls.length, 1);
  const upstreamCall = calls[0]!;
  assert.equal(upstreamCall.headers.accept, 'text/event-stream');
  const body = upstreamCall.bodyJson as Record<string, unknown>;
  assert.equal(body.model, PILOT_SLUG);
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 4096);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.parallel_tool_calls, false);
  assert.deepEqual(body.tool_choice, { type: 'function', function: { name: 'read_file' } });
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.equal(messages.length, 4);
  assert.equal(messages[2]!.role, 'assistant');
  assert.equal((messages[2]!.tool_calls as unknown[]).length, 1);
  assert.deepEqual(messages[3], { role: 'tool', name: 'read_file', tool_call_id: 'call_prev', content: 'old file contents' });
  assert.equal((body.tools as unknown[]).length, 2);

  await waitForCondition(
    async () => (await latestUsageEvent(issued.credential.id))?.status === 'completed',
    'streamed usage event should be recorded',
  );
  const usage = (await latestUsageEvent(issued.credential.id))!;
  assert.equal(usage.prompt_tokens, 20);
  assert.equal(usage.completion_tokens, 9);
  assert.equal(usage.model, PILOT_SLUG);
  assert.equal(usage.tier, 'standard');
  const usageText = JSON.stringify(usage);
  assert.ok(!usageText.includes('Stream prompt secret'), 'streamed prompt is not stored');
  assert.ok(!usageText.includes('old file contents'), 'tool result is not stored');
});

test('output caps are always bounded for upstream calls, conflicts are rejected, and reported usage is validated', async () => {
  const { connection } = await connectOpenRouter(ada);
  const issued = await issueCredential(ada, connection.id);
  upstream.requests.length = 0;

  const omittedCap = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'no explicit cap' }],
  });
  assert.equal(omittedCap.statusCode, 200, omittedCap.body);
  const firstBody = chatRequests()[0]!.bodyJson as Record<string, unknown>;
  assert.equal(firstBody.max_tokens, 4096);
  assert.equal(firstBody.max_completion_tokens, undefined);

  upstream.onChat = () => ({
    status: 200,
    body: {
      id: 'chatcmpl-invalid-usage',
      object: 'chat.completion',
      created: 1,
      model: PILOT_SLUG,
      choices: [{ index: 0, message: { role: 'assistant', content: 'Reply.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: -4, completion_tokens: 1.5, total_tokens: 99 },
    },
  });
  const invalidUsage = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'bad usage' }],
    max_completion_tokens: 100,
  });
  assert.equal(invalidUsage.statusCode, 200, invalidUsage.body);
  const secondBody = chatRequests()[1]!.bodyJson as Record<string, unknown>;
  assert.equal(secondBody.max_completion_tokens, 100);
  assert.equal(secondBody.max_tokens, undefined);
  const usage = (await latestUsageEvent(issued.credential.id))!;
  assert.equal(usage.prompt_tokens, null);
  assert.equal(usage.completion_tokens, null);
  assert.equal(usage.cost_source, 'gateway_estimate');
  assert.equal(usage.status, 'completed');

  upstream.requests.length = 0;
  const conflicting = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 100,
    max_completion_tokens: 100,
  });
  assert.equal(conflicting.statusCode, 400);
  assert.equal((conflicting.json() as { error: { code: string } }).error.code, 'conflicting_output_caps');
  const overCap = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 4097,
  });
  assert.equal(overCap.statusCode, 400);
  assert.equal((overCap.json() as { error: { code: string } }).error.code, 'output_cap_exceeded');
  assert.equal(chatRequests().length, 0, 'rejected caps never reach OpenRouter');
});

test('upstream redirects are rejected without contacting the redirected host', async () => {
  const redirectTarget = await startMockOpenCodeUpstream();
  try {
    const { connection } = await connectOpenRouter(ada);
    const issued = await issueCredential(ada, connection.id);
    upstream.requests.length = 0;
    upstream.onChat = () => ({
      status: 302,
      headers: { location: `${redirectTarget.baseUrl}/redirect-target` },
      body: { should_not_be_followed: true },
    });
    const redirected = await chat(issued.token, {
      model: 'standard',
      messages: [{ role: 'user', content: 'hello' }],
    });
    assert.equal(redirected.statusCode, 502);
    assert.equal((redirected.json() as { error: { code: string } }).error.code, 'provider_redirect_rejected');
    assert.ok(!redirected.body.includes(redirectTarget.baseUrl));
    assert.equal(redirectTarget.requests.length, 0, 'redirected host receives no request');
    assert.equal(chatRequests().length, 1);
    assert.equal((await latestUsageEvent(issued.credential.id))?.status, 'failed');
    assert.equal((await latestUsageEvent(issued.credential.id))?.error_code, 'provider_redirect_rejected');

    upstream.requests.length = 0;
    upstream.onKey = () => ({
      status: 307,
      headers: { location: `${redirectTarget.baseUrl}/redirect-key` },
      body: { should_not_be_followed: true },
    });
    const keyRedirect = await ada.request({
      method: 'POST',
      url: '/api/providers/connections',
      payload: {
        provider: 'openrouter',
        apiKey: 'sk-or-v1-redirect-test-key-123456',
        label: 'Redirect key',
      },
      csrf: true,
    });
    assert.equal(keyRedirect.statusCode, 502);
    assert.equal((keyRedirect.json() as { error: { code: string } }).error.code, 'provider_redirect_rejected');
    assert.equal(redirectTarget.requests.length, 0, 'verification redirect never reaches the redirected host');
    const saved = await harness.db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM provider_connections WHERE label = 'Redirect key'",
    );
    assert.equal(saved?.count, 0);
  } finally {
    await redirectTarget.close();
  }
});

test('upstream errors are mapped safely without echoing provider bodies or falling back', async () => {
  const { connection } = await connectOpenRouter(ada);
  const issued = await issueCredential(ada, connection.id);
  upstream.requests.length = 0;
  upstream.onChat = () => ({
    status: 429,
    headers: { 'retry-after': '7' },
    body: { error: { message: 'provider secret error body' } },
  });

  const rateLimited = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(rateLimited.statusCode, 429);
  assert.equal(rateLimited.headers['retry-after'], '7');
  assert.equal((rateLimited.json() as { error: { code: string } }).error.code, 'provider_rate_limited');
  assert.ok(!rateLimited.body.includes('provider secret error body'));
  assert.ok(!rateLimited.body.includes('sk-or-v1-'));
  assert.equal(chatRequests().length, 1);
  const firstBody = chatRequests()[0]!.bodyJson as Record<string, unknown>;
  assert.equal(firstBody.model, PILOT_SLUG);
  assert.equal('models' in firstBody, false);
  assert.equal('provider' in firstBody, false);
  assert.equal((await latestUsageEvent(issued.credential.id))?.status, 'failed');
  assert.equal((await latestUsageEvent(issued.credential.id))?.error_code, 'provider_rate_limited');

  upstream.onChat = () => ({ status: 401, body: { error: { message: 'bad key detail' } } });
  const rejectedKey = await chat(issued.token, {
    model: 'standard',
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(rejectedKey.statusCode, 502);
  assert.equal((rejectedKey.json() as { error: { code: string } }).error.code, 'provider_error');
  assert.ok(!rejectedKey.body.includes('bad key detail'));
  assert.equal(chatRequests().length, 2);
  assert.equal((await latestUsageEvent(issued.credential.id))?.status, 'failed');
  assert.equal((await latestUsageEvent(issued.credential.id))?.error_code, 'provider_error');
});

test('provider-reported usage reconciles the preflight token budget entry', async () => {
  const savedLimit = harness.ctx.config.rateLimits.aiTokensPerMinute;
  try {
    harness.ctx.config.rateLimits.aiTokensPerMinute = 1000;
    harness.ctx.rateLimiter = new RateLimiter(harness.clock);
    const { connection } = await connectOpenRouter(ada, 'Reconciliation key');
    const issued = await issueCredential(ada, connection.id);
    upstream.requests.length = 0;
    upstream.onChat = () => ({
      status: 200,
      body: {
        id: 'chatcmpl-reconcile',
        object: 'chat.completion',
        created: 1,
        model: PILOT_SLUG,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Reconciled.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 500, completion_tokens: 400, total_tokens: 900 },
      },
    });
    const payload = {
      model: 'standard',
      messages: [{ role: 'user', content: 'short' }],
      max_tokens: 100,
    };
    const first = await chat(issued.token, payload);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(chatRequests().length, 1);
    const usage = (await latestUsageEvent(issued.credential.id))!;
    assert.equal(usage.prompt_tokens, 500);
    assert.equal(usage.completion_tokens, 400);

    const second = await chat(issued.token, payload);
    assert.equal(second.statusCode, 429);
    assert.equal((second.json() as { error: { code: string } }).error.code, 'rate_limited');
    assert.equal(chatRequests().length, 1, 'reconciled reported usage blocks the next call before dispatch');
  } finally {
    harness.ctx.config.rateLimits.aiTokensPerMinute = savedLimit;
    harness.ctx.rateLimiter = new RateLimiter(harness.clock);
  }
});

test('reported usage crossing the token rate window is accounted in the completion window', async () => {
  const clock = new ManualClock('2026-12-16T12:00:00Z');
  const crossed = await createHarness({
    backend: 'sqlite',
    clock,
    env: {
      AUTH_DEV_MODE: 'true',
      OPENCODE_PILOT_ENABLED: 'true',
      OPENCODE_PILOT_TIER_ALIAS: 'standard',
      OPENCODE_PILOT_MODEL_SLUG: PILOT_SLUG,
      OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '200',
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      RATE_LIMIT_AI_CALLS_PER_MINUTE: '100',
      RATE_LIMIT_AI_TOKENS_PER_MINUTE: '1000',
      RATE_LIMIT_MUTATIONS_PER_MINUTE: '1000',
    },
  });
  try {
    async function makeCredential(email: string, label: string): Promise<string> {
      const browser = await devSignIn(crossed.app, email, label);
      const key = await browser.request({
        method: 'POST',
        url: '/api/providers/connections',
        payload: { provider: 'openrouter', apiKey: 'sk-or-v1-window-test-key-123456', label },
        csrf: true,
      });
      assert.equal(key.statusCode, 201, key.body);
      const connection = (key.json() as { connection: ConnectionView }).connection;
      const issue = await browser.request({
        method: 'POST',
        url: '/api/tools/opencode/credentials',
        payload: { connectionId: connection.id },
        csrf: true,
      });
      assert.equal(issue.statusCode, 201, issue.body);
      return (issue.json() as IssuedOpenCodeCredential).token;
    }
    const call = (token: string) =>
      crossed.app.inject({
        method: 'POST',
        url: '/api/tools/opencode/v1/chat/completions',
        headers: { authorization: `Bearer ${token}` },
        payload: { model: 'standard', messages: [{ role: 'user', content: 'short' }], max_tokens: 100 },
      });

    const token = await makeCredential('window-reported@example.test', 'Window Reported');
    upstream.requests.length = 0;
    upstream.onChat = () => {
      crossed.clock.advanceMs(61_000);
      return {
        status: 200,
        body: {
          id: 'chatcmpl-window',
          object: 'chat.completion',
          created: 1,
          model: PILOT_SLUG,
          choices: [{ index: 0, message: { role: 'assistant', content: 'Window reply.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 500, completion_tokens: 400, total_tokens: 900 },
        },
      };
    };
    const first = await call(token);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(chatRequests().length, 1);
    const second = await call(token);
    assert.equal(second.statusCode, 429);
    assert.equal((second.json() as { error: { code: string } }).error.code, 'rate_limited');
    assert.equal(chatRequests().length, 1, 'reported usage counts in the window where the call completed');

    const missingToken = await makeCredential('window-missing@example.test', 'Window Missing');
    upstream.requests.length = 0;
    upstream.onChat = () => {
      crossed.clock.advanceMs(61_000);
      return {
        status: 200,
        body: {
          id: 'chatcmpl-window-missing',
          object: 'chat.completion',
          created: 1,
          model: PILOT_SLUG,
          choices: [{ index: 0, message: { role: 'assistant', content: 'Window reply.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: -1, completion_tokens: 1.5 },
        },
      };
    };
    assert.equal((await call(missingToken)).statusCode, 200);
    assert.equal(
      (await call(missingToken)).statusCode,
      200,
      'without valid reported usage the expired estimate is not invented into the new window',
    );
    assert.equal(chatRequests().length, 2);
  } finally {
    await crossed.close();
  }
});

test('AI call and token rate limits reject before contacting OpenRouter', async () => {
  const limited = await createHarness({
    backend: 'sqlite',
    env: {
      AUTH_DEV_MODE: 'true',
      OPENCODE_PILOT_ENABLED: 'true',
      OPENCODE_PILOT_TIER_ALIAS: 'standard',
      OPENCODE_PILOT_MODEL_SLUG: PILOT_SLUG,
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      RATE_LIMIT_AI_CALLS_PER_MINUTE: '2',
      RATE_LIMIT_AI_TOKENS_PER_MINUTE: '1000000',
      RATE_LIMIT_MUTATIONS_PER_MINUTE: '1000',
    },
  });
  try {
    const user = await devSignIn(limited.app, 'limited@example.test', 'Limited Pilot');
    const key = await user.request({
      method: 'POST',
      url: '/api/providers/connections',
      payload: { provider: 'openrouter', apiKey: 'sk-or-v1-limited-key-123456', label: 'Limited key' },
      csrf: true,
    });
    assert.equal(key.statusCode, 201, key.body);
    const connection = (key.json() as { connection: ConnectionView }).connection;
    const issue = await user.request({
      method: 'POST',
      url: '/api/tools/opencode/credentials',
      payload: { connectionId: connection.id },
      csrf: true,
    });
    assert.equal(issue.statusCode, 201, issue.body);
    const token = (issue.json() as IssuedOpenCodeCredential).token;
    const payload = { model: 'standard', messages: [{ role: 'user', content: 'hi' }] };
    const call = () =>
      limited.app.inject({
        method: 'POST',
        url: '/api/tools/opencode/v1/chat/completions',
        headers: { authorization: `Bearer ${token}` },
        payload,
      });

    upstream.requests.length = 0;
    assert.equal((await call()).statusCode, 200);
    assert.equal((await call()).statusCode, 200);
    const third = await call();
    assert.equal(third.statusCode, 429);
    assert.equal((third.json() as { error: { code: string } }).error.code, 'rate_limited');
    assert.ok(Number(third.headers['retry-after']) >= 1);
    assert.equal(chatRequests().length, 2);

    limited.ctx.config.rateLimits.aiTokensPerMinute = 50;
    limited.ctx.rateLimiter = new RateLimiter(limited.ctx.clock);
    upstream.requests.length = 0;
    const tokenLimited = await limited.app.inject({
      method: 'POST',
      url: '/api/tools/opencode/v1/chat/completions',
      headers: { authorization: `Bearer ${token}` },
      payload: { model: 'standard', messages: [{ role: 'user', content: 'hi' }], max_tokens: 500 },
    });
    assert.equal(tokenLimited.statusCode, 429);
    assert.equal((tokenLimited.json() as { error: { code: string } }).error.code, 'rate_limited');
    assert.match((tokenLimited.json() as { error: { message: string } }).error.message, /estimated token limit/);
    assert.equal(upstream.requests.length, 0, 'token-limited call never reaches OpenRouter');
  } finally {
    await limited.close();
  }
});
