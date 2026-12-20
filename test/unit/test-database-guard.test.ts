import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import {
  assertLoopbackTestDatabaseUrl,
  parseLoopbackTestDatabaseUrl,
  testDatabaseClientConfig,
} from '../helpers/test-database.ts';
import { createHarness } from '../helpers/test-app.ts';

test('test harness allows only numeric loopback TEST_DATABASE_URL values without URL parameters', () => {
  for (const url of [
    'postgresql://postgres:secret@db.example.test:5432/family_gateway',
    'postgresql://postgres:secret@10.0.0.5:5432/family_gateway',
    'postgresql://postgres:secret@0.0.0.0:5432/family_gateway',
    'postgresql://postgres:secret@localhost:5432/family_gateway',
    'postgresql://postgres:secret@127.0.0.1:5432/family_gateway?sslmode=disable',
    'postgresql://postgres:secret@127.0.0.1:5432/family_gateway?host=db.example.test',
    'postgresql://postgres:secret@127.0.0.1:5432/family_gateway?ssl=true',
    'postgresql://postgres:secret@127.0.0.1:5432/family_gateway#fragment',
    'http://127.0.0.1:5432/family_gateway',
    'not-a-url',
  ]) {
    assert.throws(
      () => assertLoopbackTestDatabaseUrl(url),
      (error: unknown) => error instanceof Error && !error.message.includes('secret'),
      `expected ${url} to be rejected`,
    );
  }
  for (const url of [
    'postgresql://postgres:test@127.0.0.1:55432/family_gateway_test',
    'postgresql://postgres:test@[::1]:5432/family_gateway_test',
  ]) {
    assert.equal(assertLoopbackTestDatabaseUrl(url), url);
  }
  const parsed = parseLoopbackTestDatabaseUrl('postgresql://postgres:test@127.0.0.1:55432/family_gateway_test');
  assert.deepEqual(parsed, {
    host: '127.0.0.1',
    port: 55432,
    database: 'family_gateway_test',
    user: 'postgres',
    password: 'test',
  });
  assert.deepEqual(testDatabaseClientConfig(parsed), {
    host: '127.0.0.1',
    port: 55432,
    database: 'family_gateway_test',
    user: 'postgres',
    password: 'test',
    ssl: false,
    connectionTimeoutMillis: 5_000,
  });
});

test('hostile and non-loopback test database URLs are rejected before any socket connection', async () => {
  let connections = 0;
  const listener = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('listener did not bind');
  const port = address.port;
  const previous = process.env.TEST_DATABASE_URL;
  try {
    const hostileUrls = [
      `postgresql://postgres:secret@127.0.0.1:${port}/family_gateway?host=127.0.0.1&port=${port}`,
      `postgresql://postgres:secret@127.0.0.1:${port}/family_gateway?sslmode=require`,
      `postgresql://postgres:secret@127.0.0.1:${port}/family_gateway?ssl=true`,
      `postgresql://postgres:secret@localhost:${port}/family_gateway`,
      `postgresql://postgres:secret@db.example.test:${port}/family_gateway`,
    ];
    for (const url of hostileUrls) {
      process.env.TEST_DATABASE_URL = url;
      await assert.rejects(createHarness({ backend: 'postgres' }), /Refusing to use TEST_DATABASE_URL|must be a valid|must use/);
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(connections, 0, 'no connection attempt may reach the network for rejected test URLs');
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
});
