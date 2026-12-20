import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLoopbackTestDatabaseUrl } from '../helpers/test-database.ts';
import { createHarness } from '../helpers/test-app.ts';

test('test harness refuses non-loopback TEST_DATABASE_URL values before any connection', () => {
  for (const url of [
    'postgresql://postgres:secret@db.example.test:5432/family_gateway',
    'postgresql://postgres:secret@10.0.0.5:5432/family_gateway',
    'postgresql://postgres:secret@0.0.0.0:5432/family_gateway',
    'http://localhost:5432/family_gateway',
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
    'postgresql://postgres:test@localhost:5432/family_gateway_test',
    'postgresql://postgres:test@[::1]:5432/family_gateway_test',
  ]) {
    assert.equal(assertLoopbackTestDatabaseUrl(url), url);
  }
});

test('createHarness refuses a non-loopback PostgreSQL URL before schema or connection work', async () => {
  const previous = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = 'postgresql://postgres:secret@db.example.test:5432/family_gateway';
  try {
    await assert.rejects(createHarness({ backend: 'postgres' }), /Refusing to use TEST_DATABASE_URL/);
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});
