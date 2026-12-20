import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createTestAdminClient, parseLoopbackTestDatabaseUrl } from '../helpers/test-database.ts';
import { makeTestConfig } from '../helpers/test-app.ts';
import { migrateDatabase, openAppDatabase } from '../../src/db/open-database.ts';
import { upsertOidcUser } from '../../src/auth/users.ts';
import { ManualClock } from '../../src/lib/time.ts';

const tlsDatabaseUrl = process.env.TEST_TLS_DATABASE_URL?.trim();
const caPath = process.env.TEST_TLS_CA_PATH?.trim();
const wrongCaPath = process.env.TEST_TLS_WRONG_CA_PATH?.trim();
const missingEnv = !tlsDatabaseUrl || !caPath || !wrongCaPath;
const skip = missingEnv
  ? 'Set TEST_TLS_DATABASE_URL, TEST_TLS_CA_PATH, and TEST_TLS_WRONG_CA_PATH to run TLS verification tests'
  : false;
if (tlsDatabaseUrl) parseLoopbackTestDatabaseUrl(tlsDatabaseUrl);
const tlsConnection = tlsDatabaseUrl ? parseLoopbackTestDatabaseUrl(tlsDatabaseUrl) : null;

test('PostgreSQL verify-full succeeds with the configured CA and matching hostname and rejects a wrong CA', { skip }, async () => {
  if (!tlsDatabaseUrl || !caPath || !wrongCaPath || !tlsConnection) throw new Error('TLS test environment missing');
  const schema = `fg_tls_ca_${randomBytes(5).toString('hex')}`;
  const admin = createTestAdminClient(tlsConnection);
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end();
  }
  let db: Awaited<ReturnType<typeof openAppDatabase>> | undefined;
  try {
    const baseEnv = {
      DATABASE_URL: tlsDatabaseUrl,
      DATABASE_SSL_MODE: 'verify-full',
    };
    const verifiedConfig = makeTestConfig({ ...baseEnv, DATABASE_SSL_CA_PATH: caPath });
    if (verifiedConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    assert.equal(verifiedConfig.database.connection.sslMode, 'verify-full');
    await migrateDatabase(verifiedConfig.database, { schema });
    db = await openAppDatabase(verifiedConfig.database, { schema });
    const user = await upsertOidcUser(
      db,
      { issuer: 'https://accounts.google.com', subject: 'tls-sub', email: 'tls@example.test', name: 'TLS User', avatarUrl: null },
      new ManualClock('2026-12-16T12:00:00Z'),
    );
    assert.ok(user.id);
    await db.close();
    db = undefined;

    const wrongCaConfig = makeTestConfig({ ...baseEnv, DATABASE_SSL_CA_PATH: wrongCaPath });
    if (wrongCaConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    await assert.rejects(
      openAppDatabase(wrongCaConfig.database, { schema }),
      /self-signed certificate|certificate|unable to verify/i,
      'verify-full must reject a server certificate signed by a different CA',
    );
  } finally {
    await db?.close();
    const cleanup = createTestAdminClient(tlsConnection);
    await cleanup.connect();
    try {
      await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await cleanup.end();
    }
  }
});
