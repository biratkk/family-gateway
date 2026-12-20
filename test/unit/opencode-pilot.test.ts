import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from '../../src/config.ts';
import { buildOpenCodeChatRequest } from '../../src/opencode/chat-request.ts';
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
