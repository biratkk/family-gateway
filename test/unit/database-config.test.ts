import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { AppError } from '../../src/lib/errors.ts';
import { opencodePilotInfo, requireOpenCodePilotEnabled } from '../../src/domain/opencode-credentials.ts';
import type { Db } from '../../src/db/app-db.ts';
import { makeTestConfig } from '../helpers/test-app.ts';

const BASE = {
  FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
  APP_BASE_URL: 'https://gateway.example',
};

function postgresDatabase(config: ReturnType<typeof makeTestConfig>) {
  if (config.database.driver !== 'postgres') throw new Error('expected postgres config');
  return config.database;
}

test('SQLite remains the local default and PostgreSQL is selected by DATABASE_URL', () => {
  const local = makeTestConfig();
  assert.deepEqual(local.database, { driver: 'sqlite', path: ':memory:' });

  const postgres = makeTestConfig({
    DATABASE_URL: 'postgresql://user:secret@db.internal:5432/family_gateway?sslmode=require',
    DATABASE_POOL_MAX: '7',
    DATABASE_CONNECT_TIMEOUT_MS: '2500',
  });
  const database = postgresDatabase(postgres);
  assert.deepEqual(database.connection, {
    host: 'db.internal',
    port: 5432,
    database: 'family_gateway',
    user: 'user',
    password: 'secret',
    sslMode: 'require',
  });
  assert.equal(database.poolMax, 7);
  assert.equal(database.connectionTimeoutMs, 2500);
  assert.equal(database.migrationConnection, undefined);

  const verified = makeTestConfig({
    DATABASE_URL: 'postgresql://user:secret@db.internal:5432/family_gateway?sslmode=verify-full',
    DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.internal:5432/family_gateway?sslmode=verify-ca',
  });
  const verifiedDatabase = postgresDatabase(verified);
  assert.equal(verifiedDatabase.connection.sslMode, 'verify-full');
  assert.equal(verifiedDatabase.migrationConnection?.sslMode, 'verify-full');
  assert.equal(verifiedDatabase.migrationConnection?.user, 'owner');

  const ipv6 = postgresDatabase(makeTestConfig({ DATABASE_URL: 'postgresql://user@[::1]:6543/fg' }));
  assert.equal(ipv6.connection.host, '::1');
  assert.equal(ipv6.connection.port, 6543);
  assert.equal(ipv6.connection.password, undefined);
});

test('PostgreSQL URL query parameters cannot override validated TLS or connection settings', () => {
  const bypasses = [
    'postgresql://user:secret@db.example/fg?ssl=true',
    'postgresql://user:secret@db.example/fg?sslmode=require&host=evil.example',
    'postgresql://user:secret@db.example/fg?sslmode=require&port=1234',
    'postgresql://user:secret@db.example/fg?sslmode=require&user=evil',
    'postgresql://user:secret@db.example/fg?sslmode=require&password=evil',
    'postgresql://user:secret@db.example/fg?sslmode=require&options=-c%20search_path%3Dpublic',
    'postgresql://user:secret@db.example/fg?sslmode=require&sslrootcert=/tmp/ca.pem',
    'postgresql://user:secret@db.example/fg?sslmode=require&sslcert=/tmp/client.pem',
    'postgresql://user:secret@db.example/fg?sslmode=require&sslkey=/tmp/client.key',
    'postgresql://user:secret@db.example/fg?sslmode=require&sslmode=disable',
    'postgresql://user:secret@db.example/fg?sslmode=require#fragment',
  ];
  for (const url of bypasses) {
    assert.throws(
      () => makeTestConfig({ DATABASE_URL: url }),
      (error: unknown) => error instanceof ConfigError && !String(error.message).includes('secret'),
      `expected ${url} to be rejected`,
    );
  }
  const explicitWins = postgresDatabase(
    makeTestConfig({
      DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=disable',
      DATABASE_SSL_MODE: 'verify-full',
    }),
  );
  assert.equal(explicitWins.connection.sslMode, 'verify-full');
  assert.throws(
    () => makeTestConfig({ DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?ssl=true' }),
    (error: unknown) => error instanceof ConfigError && !String(error.message).includes('secret'),
  );
  assert.throws(
    () => makeTestConfig({ DATABASE_URL: 'postgresql://user:secret@db.example/fg/' }),
    ConfigError,
  );
});

test('PostgreSQL schema target and migration/runtime database name are explicitly validated', () => {
  const defaults = postgresDatabase(
    makeTestConfig({ DATABASE_URL: 'postgresql://user:secret@db.example/fg' }),
  );
  assert.equal(defaults.schema, 'public');
  const customSchema = postgresDatabase(
    makeTestConfig({ DATABASE_URL: 'postgresql://user:secret@db.example/fg', DATABASE_SCHEMA: 'gateway_app' }),
  );
  assert.equal(customSchema.schema, 'gateway_app');
  for (const schema of ['Public', 'bad-schema', 'a;drop schema', '']) {
    if (schema === '') continue;
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg',
          DATABASE_SCHEMA: schema,
        }),
      ConfigError,
    );
  }
  assert.throws(
    () =>
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@db.example/fg',
        DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/other_database',
      }),
    (error: unknown) => error instanceof ConfigError && /same database name/.test(error.message),
  );
  const separateEndpoint = postgresDatabase(
    makeTestConfig({
      DATABASE_URL: 'postgresql://user:secret@db-public.example/fg',
      DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db-private.example/fg',
    }),
  );
  assert.equal(separateEndpoint.migrationConnection?.host, 'db-private.example');
});

test('verified TLS supports a configured CA certificate and rejects mismatched CA settings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-ca-'));
  const caPath = join(directory, 'ca.pem');
  const migrationCaPath = join(directory, 'migration-ca.pem');
  writeFileSync(caPath, '-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----\n');
  writeFileSync(migrationCaPath, '-----BEGIN CERTIFICATE-----\nMIGRATIONCA\n-----END CERTIFICATE-----\n');
  try {
    const verified = makeTestConfig({
      DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
      DATABASE_SSL_CA_PATH: caPath,
    });
    const database = postgresDatabase(verified);
    assert.match(database.connection.sslCa ?? '', /TESTCA/);
    assert.equal(database.migrationConnection, undefined);

    const withMigration = makeTestConfig({
      DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
      DATABASE_SSL_CA_PATH: caPath,
      DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=verify-full',
      DATABASE_MIGRATION_SSL_CA_PATH: migrationCaPath,
    });
    const migrationDatabase = postgresDatabase(withMigration);
    assert.match(migrationDatabase.connection.sslCa ?? '', /TESTCA/);
    assert.match(migrationDatabase.migrationConnection?.sslCa ?? '', /MIGRATIONCA/);
    const runtimeCaOnly = postgresDatabase(
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
        DATABASE_SSL_CA_PATH: caPath,
        DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=disable',
      }),
    );
    assert.match(runtimeCaOnly.connection.sslCa ?? '', /TESTCA/);
    assert.equal(runtimeCaOnly.migrationConnection?.sslMode, 'disable');
    assert.equal(runtimeCaOnly.migrationConnection?.sslCa, undefined);

    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=require',
          DATABASE_SSL_CA_PATH: caPath,
        }),
      (error: unknown) => error instanceof ConfigError && /verify-full/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_SSL_CA_PATH: join(directory, 'missing.pem'),
        }),
      (error: unknown) => error instanceof ConfigError && /readable PEM CA certificate/.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production requires PostgreSQL, TLS, and rejects insecure database configuration', () => {
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_PATH: './data/family-gateway.sqlite' }),
    (error: unknown) => error instanceof ConfigError && /DATABASE_URL is required/.test(error.message),
  );
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'http://user:secret@db.example/fg' }),
    (error: unknown) => error instanceof ConfigError && /postgres:\/\//.test(error.message) && !String(error.message).includes('secret'),
  );
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:secret@db.example/fg' , DATABASE_SSL_MODE: 'disable' }),
    (error: unknown) => error instanceof ConfigError && /DATABASE_SSL_MODE=disable/.test(error.message),
  );
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=disable' }),
    (error: unknown) => error instanceof ConfigError && /DATABASE_SSL_MODE=disable/.test(error.message),
  );
  const loopback = postgresDatabase(makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@127.0.0.1:5432/fg?sslmode=disable',
  }));
  assert.equal(loopback.connection.sslMode, 'disable');
  const defaultTls = postgresDatabase(makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@db.example/fg',
  }));
  assert.equal(defaultTls.connection.sslMode, 'require');
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:secret@db.example/fg', DATABASE_SSL_MODE: 'bogus' }),
    ConfigError,
  );
  assert.throws(
    () => makeTestConfig({ DATABASE_URL: 'postgresql://user:secret@db.example' }),
    (error: unknown) => error instanceof ConfigError && /host and database name/.test(error.message),
  );
});

test('the OpenCode pilot fails closed on PostgreSQL in config and at runtime', () => {
  assert.throws(
    () =>
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@127.0.0.1:5432/fg',
        OPENCODE_PILOT_ENABLED: 'true',
        OPENCODE_PILOT_TIER_ALIAS: 'standard',
        OPENCODE_PILOT_MODEL_SLUG: 'vendor/model',
      }),
    (error: unknown) => error instanceof ConfigError && /not supported with PostgreSQL/.test(error.message),
  );
  const enabledConfig = makeTestConfig({
    OPENCODE_PILOT_ENABLED: 'true',
    OPENCODE_PILOT_TIER_ALIAS: 'standard',
    OPENCODE_PILOT_MODEL_SLUG: 'vendor/model',
  });
  const fakePostgresDb = { dialect: 'postgres' as const } as unknown as Db;
  assert.equal(opencodePilotInfo(enabledConfig, fakePostgresDb).enabled, false);
  assert.throws(
    () => requireOpenCodePilotEnabled(enabledConfig, fakePostgresDb),
    (error: unknown) => error instanceof AppError && error.code === 'opencode_pilot_disabled',
  );
  assert.equal(loadConfig({ NODE_ENV: 'test', FAMILY_GATEWAY_ENCRYPTION_KEY: BASE.FAMILY_GATEWAY_ENCRYPTION_KEY }).database.driver, 'sqlite');
});
