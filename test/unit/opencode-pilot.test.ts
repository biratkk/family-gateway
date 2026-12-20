import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { ConfigError } from '../../src/config.ts';
import { buildOpenCodeChatRequest } from '../../src/opencode/chat-request.ts';
import { isDownstreamClosed } from '../../src/opencode/downstream.ts';
import {
  acquireOpenCodePilotLease,
  OpenCodePilotSingleProcessError,
} from '../../src/opencode/process-lock.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock } from '../../src/lib/time.ts';
import { makeTestConfig } from '../helpers/test-app.ts';

test('OpenCode pilot is disabled by default and ignores unset model settings', () => {
  const config = makeTestConfig();
  assert.deepEqual(config.opencodePilot, {
    enabled: false,
    tierAlias: null,
    modelSlug: null,
    maxOutputTokens: 32_768,
  });
});

test('enabling the OpenCode pilot requires a fixed slug and a known tier alias', () => {
  assert.throws(
    () => makeTestConfig({ OPENCODE_PILOT_ENABLED: 'true', OPENCODE_PILOT_MODEL_SLUG: 'vendor/model' }),
    ConfigError,
  );
  assert.throws(
    () => makeTestConfig({ OPENCODE_PILOT_ENABLED: 'true', OPENCODE_PILOT_TIER_ALIAS: 'standard' }),
    ConfigError,
  );
  assert.throws(
    () =>
      makeTestConfig({
        OPENCODE_PILOT_ENABLED: 'true',
        OPENCODE_PILOT_TIER_ALIAS: 'turbo',
        OPENCODE_PILOT_MODEL_SLUG: 'vendor/model',
      }),
    ConfigError,
  );
  assert.throws(
    () =>
      makeTestConfig({
        OPENCODE_PILOT_ENABLED: 'true',
        OPENCODE_PILOT_TIER_ALIAS: 'standard',
        OPENCODE_PILOT_MODEL_SLUG: 'openrouter/auto',
      }),
    ConfigError,
  );
  assert.throws(
    () =>
      makeTestConfig({
        OPENCODE_PILOT_ENABLED: 'true',
        OPENCODE_PILOT_TIER_ALIAS: 'standard',
        OPENCODE_PILOT_MODEL_SLUG: 'not-a-slug',
      }),
    ConfigError,
  );
  const enabled = makeTestConfig({
    OPENCODE_PILOT_ENABLED: 'true',
    OPENCODE_PILOT_TIER_ALIAS: 'Standard',
    OPENCODE_PILOT_MODEL_SLUG: 'vendor/pilot-model',
    OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '4096',
  });
  assert.deepEqual(enabled.opencodePilot, {
    enabled: true,
    tierAlias: 'standard',
    modelSlug: 'vendor/pilot-model',
    maxOutputTokens: 4096,
  });
  assert.throws(
    () =>
      makeTestConfig({
        OPENCODE_PILOT_ENABLED: 'true',
        OPENCODE_PILOT_TIER_ALIAS: 'standard',
        OPENCODE_PILOT_MODEL_SLUG: 'vendor/pilot-model',
        OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '131073',
      }),
    ConfigError,
  );
});

test('chat request sanitizer maps accepted aliases to the one configured model and blocks routing fields', () => {
  const pilot = { tierAlias: 'standard', modelSlug: 'vendor/pilot-model', maxOutputTokens: 4096 };
  const aliasBody = buildOpenCodeChatRequest(
    {
      model: 'standard',
      messages: [
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
          ],
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'contents' },
      ],
      tools: [
        {
          type: 'function',
          function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } },
        },
      ],
      stream: true,
      stream_options: { include_usage: true },
    },
    pilot,
  );
  assert.equal(aliasBody.stream, true);
  assert.equal(aliasBody.upstreamBody.model, 'vendor/pilot-model');
  assert.equal(aliasBody.upstreamBody.stream, true);
  assert.ok(Array.isArray(aliasBody.upstreamBody.tools));
  assert.equal(aliasBody.upstreamBody.max_tokens, 4096);
  assert.ok(aliasBody.estimatedTokens > 4_096);

  const slugBody = buildOpenCodeChatRequest(
    { model: 'vendor/pilot-model', messages: [{ role: 'user', content: 'hello' }] },
    pilot,
  );
  assert.equal(slugBody.upstreamBody.model, 'vendor/pilot-model');
  assert.equal(slugBody.stream, false);

  const callerCap = buildOpenCodeChatRequest(
    {
      model: 'standard',
      messages: [{ role: 'user', content: 'hello' }],
      max_completion_tokens: 32000,
    },
    { ...pilot, maxOutputTokens: 32768 },
  );
  assert.equal(callerCap.upstreamBody.max_completion_tokens, 32000);
  assert.equal(callerCap.upstreamBody.max_tokens, undefined);

  assert.throws(
    () =>
      buildOpenCodeChatRequest(
        {
          model: 'standard',
          messages: [{ role: 'user', content: 'hello' }],
          max_tokens: 100,
          max_completion_tokens: 100,
        },
        pilot,
      ),
    (error: unknown) => (error as { code?: string }).code === 'conflicting_output_caps',
  );
  assert.throws(
    () =>
      buildOpenCodeChatRequest(
        { model: 'standard', messages: [{ role: 'user', content: 'hello' }], max_tokens: 4097 },
        pilot,
      ),
    (error: unknown) => (error as { code?: string }).code === 'output_cap_exceeded',
  );
  assert.throws(
    () =>
      buildOpenCodeChatRequest(
        { model: 'standard', messages: [{ role: 'user', content: 'hello' }], max_tokens: 0 },
        pilot,
      ),
    (error: unknown) => (error as { code?: string }).code === 'invalid_parameter',
  );

  assert.throws(
    () => buildOpenCodeChatRequest({ model: 'vendor/other', messages: [{ role: 'user', content: 'hi' }] }, pilot),
    /configured OpenCode pilot tier/,
  );
  for (const field of ['models', 'provider', 'route', 'transforms', 'plugins', 'fallback']) {
    assert.throws(
      () =>
        buildOpenCodeChatRequest(
          { model: 'standard', messages: [{ role: 'user', content: 'hi' }], [field]: 'anything' },
          pilot,
        ),
      /Routing, provider overrides, and model fallbacks are disabled/,
    );
  }
  assert.throws(
    () =>
      buildOpenCodeChatRequest(
        { model: 'standard', messages: [{ role: 'user', content: 'hi' }], unknown_field: true },
        pilot,
      ),
    /Unsupported Chat Completions parameter "unknown_field"/,
  );
  assert.throws(
    () =>
      buildOpenCodeChatRequest(
        {
          model: 'standard',
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.test/a.png' } }] }],
        },
        pilot,
      ),
    /only accepts text message parts/,
  );
});

test('rate limiter reconciles a preflight reservation entry with reported usage', () => {
  const clock = new ManualClock('2026-12-20T10:00:00Z');
  const limiter = new RateLimiter(clock);
  const first = limiter.consume('tokens', 100, 60_000, 80);
  assert.equal(first.allowed, true);
  assert.notEqual(first.entryId, null);
  limiter.reconcile('tokens', first.entryId, 30, 60_000);
  assert.equal(limiter.consume('tokens', 100, 60_000, 70).allowed, true, 'lower reported usage frees budget');
  assert.equal(limiter.consume('tokens', 100, 60_000, 1).allowed, false);

  const over = limiter.consume('other', 100, 60_000, 20);
  assert.equal(over.allowed, true);
  limiter.reconcile('other', over.entryId, 90, 60_000);
  assert.equal(limiter.consume('other', 100, 60_000, 20).allowed, false, 'higher reported usage consumes extra budget');
  limiter.reconcile('other', over.entryId, 90, 60_000);
  limiter.reconcile('other', null, 90, 60_000);
  limiter.reconcile('other', over.entryId, -1, 60_000);
});

test('downstream closure detection covers aborted requests, destroyed sockets, and finished replies', () => {
  assert.equal(isDownstreamClosed({}, {}), false);
  assert.equal(isDownstreamClosed({ aborted: false, socket: { destroyed: false } }, { destroyed: false }), false);
  assert.equal(isDownstreamClosed({ aborted: true }, {}), true);
  assert.equal(isDownstreamClosed({ socket: { destroyed: true } }, {}), true);
  assert.equal(isDownstreamClosed({}, { destroyed: true }), true);
  assert.equal(isDownstreamClosed({}, { writableEnded: true }), true);
  assert.equal(isDownstreamClosed({}, { socket: { destroyed: true } }), true);
});

test('OpenCode pilot holds an exclusive single-process lock per database file across processes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-pilot-lock-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const lockUrl = pathToFileURL(join(import.meta.dirname, '../../src/opencode/process-lock.ts')).href;
  const childScript = `
    import { acquireOpenCodePilotLease } from ${JSON.stringify(lockUrl)};
    const lease = acquireOpenCodePilotLease(process.argv[1]);
    lease.release();
  `;
  try {
    const lease = acquireOpenCodePilotLease(databasePath);
    assert.notEqual(lease.path, ':memory:');
    assert.throws(() => acquireOpenCodePilotLease(databasePath), OpenCodePilotSingleProcessError);

    const blocked = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '-e', childScript, databasePath],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.notEqual(blocked.status, 0, 'a second process must not acquire the pilot lock');
    assert.match(blocked.stderr, /single-process deployment/i);

    lease.release();
    lease.release();
    const secondProcess = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '-e', childScript, databasePath],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(secondProcess.status, 0, secondProcess.stderr);
    const reacquired = acquireOpenCodePilotLease(databasePath);
    reacquired.release();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const memoryLease = acquireOpenCodePilotLease(':memory:');
  assert.equal(memoryLease.path, ':memory:');
  memoryLease.release();
});
