import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import {
  parseLoopbackTestDatabaseUrl,
  testDatabaseClientConfig,
  type TestDatabaseConnection,
} from '../helpers/test-database.ts';
import { makeTestConfig } from '../helpers/test-app.ts';
import {
  connectTrackedClient,
  rejectWithTrackedResource,
  runWithIndependentCleanup,
  trackResource,
} from '../helpers/cleanup.ts';
import { migrateDatabase, openAppDatabase } from '../../src/db/open-database.ts';
import { upsertOidcUser } from '../../src/auth/users.ts';
import { ManualClock } from '../../src/lib/time.ts';

const tlsDatabaseUrl = process.env.TEST_TLS_DATABASE_URL?.trim();
const wrongHostDatabaseUrl = process.env.TEST_TLS_WRONG_HOST_DATABASE_URL?.trim();
const caPath = process.env.TEST_TLS_CA_PATH?.trim();
const wrongCaPath = process.env.TEST_TLS_WRONG_CA_PATH?.trim();
const skip = !tlsDatabaseUrl || !wrongHostDatabaseUrl || !caPath || !wrongCaPath
  ? 'Set TEST_TLS_DATABASE_URL, TEST_TLS_WRONG_HOST_DATABASE_URL, TEST_TLS_CA_PATH, and TEST_TLS_WRONG_CA_PATH to run TLS verification tests'
  : false;
const tlsConnection: TestDatabaseConnection | null = tlsDatabaseUrl ? parseLoopbackTestDatabaseUrl(tlsDatabaseUrl) : null;
const wrongHostConnection: TestDatabaseConnection | null = wrongHostDatabaseUrl
  ? parseLoopbackTestDatabaseUrl(wrongHostDatabaseUrl)
  : null;

function createTlsAdminClient(
  connection: TestDatabaseConnection,
  ca: string,
  options: { allowHostnameMismatch?: boolean } = {},
): pg.Client {
  return new pg.Client({
    ...testDatabaseClientConfig(connection),
    ssl: {
      rejectUnauthorized: true,
      ca,
      ...(options.allowHostnameMismatch ? { checkServerIdentity: () => undefined } : {}),
    },
  });
}

test('PostgreSQL verify-full succeeds over TLS with the configured CA and matching hostname and rejects wrong CA or hostname', { skip }, async () => {
  if (!tlsDatabaseUrl || !wrongHostDatabaseUrl || !caPath || !wrongCaPath || !tlsConnection || !wrongHostConnection) {
    throw new Error('TLS test environment missing');
  }
  const ca = readFileSync(caPath, 'utf8');
  const wrongCa = readFileSync(wrongCaPath, 'utf8');
  const schema = `fg_tls_ca_${randomBytes(5).toString('hex')}`;
  const wrongHostSchema = `fg_tls_host_${randomBytes(5).toString('hex')}`;
  await runWithIndependentCleanup(async (addCleanup) => {
    const admin = await connectTrackedClient(addCleanup, 'TLS admin client', createTlsAdminClient(tlsConnection, ca));
    addCleanup(`drop schema ${schema}`, () => admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
    const wrongHostAdmin = await connectTrackedClient(
      addCleanup,
      'wrong-host TLS admin client',
      createTlsAdminClient(wrongHostConnection, ca, { allowHostnameMismatch: true }),
    );
    addCleanup(`drop wrong-host schema ${wrongHostSchema}`, () =>
      wrongHostAdmin.query(`DROP SCHEMA IF EXISTS "${wrongHostSchema}" CASCADE`),
    );

    const sslRow = await admin.query<{ ssl: boolean }>(
      'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
    );
    assert.equal(sslRow.rows[0]?.ssl, true, 'admin setup connection must use TLS');
    const wrongHostSslRow = await wrongHostAdmin.query<{ ssl: boolean }>(
      'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
    );
    assert.equal(wrongHostSslRow.rows[0]?.ssl, true, 'wrong-host cleanup admin connection must use TLS');
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const baseEnv = {
      DATABASE_URL: tlsDatabaseUrl,
      DATABASE_SSL_MODE: 'verify-full',
    };
    const verifiedConfig = makeTestConfig({ ...baseEnv, DATABASE_SSL_CA_PATH: caPath });
    if (verifiedConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    assert.equal(verifiedConfig.database.connection.sslMode, 'verify-full');
    await migrateDatabase(verifiedConfig.database, { schema });
    const db = await trackResource(
      addCleanup,
      'verified TLS app database',
      () => openAppDatabase(verifiedConfig.database, { schema }),
      (resource) => resource.close(),
    );
    const pemConfig = makeTestConfig({ ...baseEnv, DATABASE_SSL_CA_PEM: ca });
    if (pemConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    assert.equal(pemConfig.database.connection.sslCa, ca);
    const pemDb = await trackResource(
      addCleanup,
      'PEM CA TLS app database',
      () => openAppDatabase(pemConfig.database, { schema }),
      (resource) => resource.close(),
    );
    assert.equal((await pemDb.get<{ ok: number }>('SELECT 1 AS ok'))?.ok, 1);
    const user = await upsertOidcUser(
      db,
      { issuer: 'https://accounts.google.com', subject: 'tls-sub', email: 'tls@example.test', name: 'TLS User', avatarUrl: null },
      new ManualClock('2026-12-16T12:00:00Z'),
    );
    assert.ok(user.id);

    const wrongCaConfig = makeTestConfig({ ...baseEnv, DATABASE_SSL_CA_PATH: wrongCaPath });
    if (wrongCaConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    await assert.rejects(
      rejectWithTrackedResource(
        addCleanup,
        'unexpected wrong-CA app database',
        () => openAppDatabase(wrongCaConfig.database, { schema }),
        (resource) => resource.close(),
      ),
      /self-signed certificate|certificate|unable to verify/i,
      'verify-full must reject a server certificate signed by a different CA',
    );

    const wrongHostConfig = makeTestConfig({
      DATABASE_URL: wrongHostDatabaseUrl,
      DATABASE_SSL_MODE: 'verify-full',
      DATABASE_SSL_CA_PATH: caPath,
    });
    if (wrongHostConfig.database.driver !== 'postgres') throw new Error('expected postgres');
    await assert.rejects(
      migrateDatabase(wrongHostConfig.database, { schema: wrongHostSchema }),
      /Hostname\/IP address does not match certificate's altnames|altnames|does not match/i,
      'verify-full must reject a trusted certificate for the wrong hostname',
    );
    await assert.rejects(
      rejectWithTrackedResource(
        addCleanup,
        'unexpected wrong-host app database',
        () => openAppDatabase(wrongHostConfig.database, { schema: wrongHostSchema }),
        (resource) => resource.close(),
      ),
      /Hostname\/IP address does not match certificate's altnames|altnames|does not match/i,
      'runtime verify-full must reject a trusted certificate for the wrong hostname',
    );
    const absent = await wrongHostAdmin.query<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM pg_namespace WHERE nspname = $1',
      [wrongHostSchema],
    );
    assert.equal(absent.rows[0]?.n, 0, 'wrong-hostname rejection must not create schema objects');
  });
});

test(
  'PostgreSQL migration and runtime endpoints must resolve to the same cluster and database',
  { skip: skip || (process.env.TEST_DATABASE_URL?.trim() ? false : 'TEST_DATABASE_URL is not set') },
  async () => {
    const mainUrl = process.env.TEST_DATABASE_URL?.trim();
    if (!tlsDatabaseUrl || !caPath || !tlsConnection) throw new Error('TLS test environment missing');
    if (!mainUrl) throw new Error('TEST_DATABASE_URL is required');
    const mainConnection = parseLoopbackTestDatabaseUrl(mainUrl);
    assert.equal(
      tlsConnection.database,
      mainConnection.database,
      'TEST_DATABASE_URL and TEST_TLS_DATABASE_URL must use the same database name for the cross-cluster identity test',
    );
    const runtimeUrl = new URL(tlsDatabaseUrl);
    runtimeUrl.searchParams.set('sslmode', 'verify-full');
    const migrationUrl = new URL(mainUrl);
    migrationUrl.searchParams.set('sslmode', 'disable');
    const config = makeTestConfig({
      DATABASE_URL: runtimeUrl.toString(),
      DATABASE_MIGRATION_URL: migrationUrl.toString(),
      DATABASE_SSL_CA_PATH: caPath,
    });
    if (config.database.driver !== 'postgres') throw new Error('expected postgres');
    assert.equal(config.database.connection.sslMode, 'verify-full');
    assert.equal(config.database.migrationConnection?.sslMode, 'disable');
    const schema = `fg_identity_${randomBytes(5).toString('hex')}`;
    const ca = readFileSync(caPath, 'utf8');
    await runWithIndependentCleanup(async (addCleanup) => {
      const mainAdmin = await connectTrackedClient(
        addCleanup,
        'main cluster admin client',
        new pg.Client(testDatabaseClientConfig(mainConnection)),
      );
      const tlsAdmin = await connectTrackedClient(
        addCleanup,
        'TLS cluster admin client',
        createTlsAdminClient(tlsConnection, ca),
      );
      addCleanup(`drop main cluster schema ${schema}`, () =>
        mainAdmin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`),
      );
      addCleanup(`drop TLS cluster schema ${schema}`, () =>
        tlsAdmin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`),
      );

      await assert.rejects(
        migrateDatabase(config.database, { schema }),
        /same PostgreSQL cluster and database/,
        'different clusters with the same database name must fail closed before migration',
      );
      for (const admin of [mainAdmin, tlsAdmin]) {
        const result = await admin.query<{ n: number }>(
          'SELECT COUNT(*)::int AS n FROM pg_namespace WHERE nspname = $1',
          [schema],
        );
        assert.equal(result.rows[0]?.n, 0, 'mismatched clusters must not be mutated');
      }
    });
  },
);
