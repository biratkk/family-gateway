import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { buildApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import type { AppContext } from '../../src/context.ts';
import { openAppDatabase } from '../../src/db/open-database.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock } from '../../src/lib/time.ts';

test('application logs include the resolved client IP only when the proxy secret is valid', async () => {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  const proxySecret = 'logging-proxy-secret-0123456789abcdef';
  const config = loadConfig({
    NODE_ENV: 'development',
    DATABASE_PATH: ':memory:',
    FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 6).toString('base64'),
    PROXY_SHARED_SECRET: proxySecret,
  });
  const db = await openAppDatabase(config.database);
  const clock = new ManualClock('2026-12-16T12:00:00Z');
  const ctx: AppContext = {
    config,
    db,
    clock,
    rateLimiter: new RateLimiter(clock),
    oidc: null,
    fetchImpl: fetch,
  };
  const app = await buildApp(ctx, { logStream: stream });
  try {
    const allowed = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: {
        'x-family-gateway-proxy-secret': proxySecret,
        'x-family-gateway-client-ip': '203.0.113.10',
        'x-forwarded-for': '198.51.100.1',
      },
    });
    assert.equal(allowed.statusCode, 200);
    await new Promise((resolve) => setImmediate(resolve));
    const allowedOutput = chunks.join('');
    assert.match(allowedOutput, /"clientAddress":"203\.0\.113\.10"/);
    assert.ok(!allowedOutput.includes('198.51.100.1'), 'raw forwarding headers are never logged as verified');
    assert.ok(!allowedOutput.includes(proxySecret), 'proxy secret must not appear in logs');

    chunks.length = 0;
    const rejected = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: {
        'x-family-gateway-proxy-secret': 'wrong-proxy-secret-0123456789abcdef',
        'x-family-gateway-client-ip': '203.0.113.99',
        'x-forwarded-for': '198.51.100.2',
      },
    });
    assert.equal(rejected.statusCode, 403);
    await new Promise((resolve) => setImmediate(resolve));
    const rejectedOutput = chunks.join('');
    assert.match(rejectedOutput, /"clientAddress":"127\.0\.0\.1"/);
    assert.ok(!rejectedOutput.includes('203.0.113.99'), 'untrusted client IP headers are not logged');
    assert.ok(!rejectedOutput.includes('198.51.100.2'));
  } finally {
    await app.close();
    await db.close();
  }
});

test('application logs redact invite tokens, query strings, cookies, and auth headers', async () => {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  const config = loadConfig({
    NODE_ENV: 'development',
    DATABASE_PATH: ':memory:',
    FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 6).toString('base64'),
    AUTH_DEV_MODE: 'true',
  });
  const db = await openAppDatabase(config.database);
  const clock = new ManualClock('2026-12-16T12:00:00Z');
  const ctx: AppContext = {
    config,
    db,
    clock,
    rateLimiter: new RateLimiter(clock),
    oidc: null,
    fetchImpl: fetch,
  };
  const app = await buildApp(ctx, { logStream: stream });
  try {
    const headers = {
      cookie: 'fg_session=secret-cookie-token',
      authorization: 'Bearer secret-auth-token',
      'x-api-key': 'secret-api-key-token',
      'x-csrf-token': 'secret-csrf-token',
      'x-family-gateway-proxy-secret': 'secret-proxy-token',
    };
    await app.inject({ method: 'GET', url: '/invite/secret-invite-token?email=secret@example.test', headers });
    await app.inject({ method: 'GET', url: '/api/invitations/secret-invite-token-2?token=secret-query', headers });
    await app.inject({
      method: 'GET',
      url: '/auth/callback?code=secret-auth-code&state=secret-auth-state',
      headers,
    });
    await app.inject({ method: 'GET', url: '/api/session?token=secret-session-query', headers });
    await new Promise((resolve) => setImmediate(resolve));
    const output = chunks.join('');
    assert.match(output, /"url":"\/invite\/\[redacted\]\?\[redacted\]"/);
    assert.match(output, /"url":"\/api\/invitations\/\[redacted\]\?\[redacted\]"/);
    assert.match(output, /"url":"\/auth\/callback\?\[redacted\]"/);
    assert.match(output, /"url":"\/api\/session\?\[redacted\]"/);
    for (const secret of [
      'secret-invite-token',
      'secret-invite-token-2',
      'secret-query',
      'secret-auth-code',
      'secret-auth-state',
      'secret-session-query',
      'secret-cookie-token',
      'secret-auth-token',
      'secret-api-key-token',
      'secret-csrf-token',
      'secret-proxy-token',
    ]) {
      assert.ok(!output.includes(secret), `log output must not contain ${secret}: ${output}`);
    }
  } finally {
    await app.close();
    await db.close();
  }
});
