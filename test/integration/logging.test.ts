import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDispatcher } from '../../src/http/router.ts';
import { createHarness, createTestApp } from '../helpers/test-app.ts';

test('request logs redact sensitive paths, queries, and headers and only trust Vercel client addresses', async () => {
  const harness = await createHarness();
  const lines: string[] = [];
  const app = createTestApp(createDispatcher(harness.ctx, { logStream: { write: (line) => lines.push(line) } }));
  const previous = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    const headers = {
      cookie: 'fg_session=secret-cookie-token',
      authorization: 'Bearer secret-auth-token',
      'x-api-key': 'secret-api-key-token',
      'x-csrf-token': 'secret-csrf-token',
      'x-vercel-forwarded-for': '203.0.113.10',
    };
    await app.inject({ method: 'GET', url: '/api/invitations/secret-invite-token?token=secret-query', headers });
    await app.inject({ method: 'GET', url: '/auth/callback?code=secret-auth-code&state=secret-auth-state', headers });
    process.env.VERCEL = '1';
    await app.inject({ method: 'GET', url: '/api/session?token=secret-session-query', headers });
    const records = lines.map((line) => JSON.parse(line) as { req: { url: string; clientAddress: string } });
    assert.deepEqual(records.map((record) => record.req.url), [
      '/api/invitations/[redacted]?[redacted]', '/auth/callback?[redacted]', '/api/session?[redacted]',
    ]);
    assert.deepEqual(records.map((record) => record.req.clientAddress), ['unknown', 'unknown', '203.0.113.10']);
    const output = lines.join('');
    for (const secret of ['secret-invite-token', 'secret-query', 'secret-auth-code', 'secret-auth-state',
      'secret-session-query', 'secret-cookie-token', 'secret-auth-token', 'secret-api-key-token', 'secret-csrf-token']) {
      assert.ok(!output.includes(secret), `log output must not contain ${secret}`);
    }
  } finally {
    if (previous === undefined) delete process.env.VERCEL; else process.env.VERCEL = previous;
    await harness.close();
  }
});
