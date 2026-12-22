import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { makeTestConfig } from '../helpers/test-app.ts';

const BASE = {
  FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
  APP_BASE_URL: 'https://gateway.example',
};

function postgresDatabase(config: ReturnType<typeof makeTestConfig>) {
  if (config.database.driver !== 'postgres') throw new Error('expected postgres config');
  return config.database;
}

test('PostgreSQL is selected by DATABASE_URL', () => {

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

    const pem = '-----BEGIN CERTIFICATE-----\nPEMCA\n-----END CERTIFICATE-----\n';
    const migrationPem = '-----BEGIN CERTIFICATE-----\nMIGRATIONPEMCA\n-----END CERTIFICATE-----\n';
    const pemConfig = postgresDatabase(
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
        DATABASE_SSL_CA_PEM: pem,
        DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=verify-full',
        DATABASE_MIGRATION_SSL_CA_PEM: migrationPem,
      }),
    );
    assert.equal(pemConfig.connection.sslCa, pem);
    assert.equal(pemConfig.migrationConnection?.sslCa, migrationPem);
    const separatePemRuntime = postgresDatabase(
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
        DATABASE_SSL_CA_PATH: caPath,
        DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=verify-full',
        DATABASE_MIGRATION_SSL_CA_PEM: migrationPem,
      }),
    );
    assert.match(separatePemRuntime.connection.sslCa ?? '', /TESTCA/);
    assert.equal(separatePemRuntime.migrationConnection?.sslCa, migrationPem);

    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=require',
          DATABASE_SSL_CA_PATH: caPath,
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        /DATABASE_SSL_CA_PATH requires verified TLS/.test(error.message) &&
        /verify-full/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_SSL_CA_PATH: join(directory, 'missing.pem'),
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        /DATABASE_SSL_CA_PATH must point to a readable PEM CA certificate file/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_SSL_CA_PEM: 'not a certificate',
        }),
      (error: unknown) =>
        error instanceof ConfigError && /DATABASE_SSL_CA_PEM must contain a PEM CA certificate/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_SSL_CA_PATH: caPath,
          DATABASE_SSL_CA_PEM: pem,
        }),
      (error: unknown) =>
        error instanceof ConfigError && /Set either DATABASE_SSL_CA_PATH or DATABASE_SSL_CA_PEM, not both/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=verify-full',
          DATABASE_MIGRATION_SSL_CA_PATH: join(directory, 'missing-migration.pem'),
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        /DATABASE_MIGRATION_SSL_CA_PATH must point to a readable PEM CA certificate file/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg?sslmode=disable',
          DATABASE_MIGRATION_SSL_CA_PATH: migrationCaPath,
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        /DATABASE_MIGRATION_SSL_CA_PATH requires verified TLS/.test(error.message) &&
        /verify-full/.test(error.message),
    );
    assert.throws(
      () =>
        makeTestConfig({
          DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-full',
          DATABASE_MIGRATION_SSL_CA_PEM: migrationPem,
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        /DATABASE_MIGRATION_SSL_CA_PATH and DATABASE_MIGRATION_SSL_CA_PEM require DATABASE_MIGRATION_URL/.test(
          error.message,
        ),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production requires PostgreSQL and verified PostgreSQL TLS', () => {
  assert.throws(
    () => loadConfig({ ...BASE, NODE_ENV: 'production' }),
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
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:secret@db.example/fg', DATABASE_SSL_MODE: 'require' }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /DATABASE_SSL_MODE=require is not allowed in production/.test(error.message) &&
      /verify-full/.test(error.message) &&
      !String(error.message).includes('secret'),
  );
  for (const sslmode of ['require', 'prefer', 'allow', 'no-verify']) {
    assert.throws(
      () =>
        makeTestConfig({
          ...BASE,
          NODE_ENV: 'production',
          DATABASE_URL: `postgresql://user:secret@db.example/fg?sslmode=${sslmode}`,
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        new RegExp(`sslmode=${sslmode} is not allowed in production`).test(error.message) &&
        /verify-full/.test(error.message),
      `production must reject sslmode=${sslmode}`,
    );
  }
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
  assert.equal(defaultTls.connection.sslMode, 'verify-full');
  assert.equal(defaultTls.connection.sslCa, undefined);
  const systemCaTls = postgresDatabase(makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@db.example/fg?sslmode=verify-ca',
  }));
  assert.equal(systemCaTls.connection.sslMode, 'verify-full');
  const caPem = '-----BEGIN CERTIFICATE-----\nPRODCA\n-----END CERTIFICATE-----\n';
  const configuredCa = postgresDatabase(makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@db.example/fg',
    DATABASE_SSL_CA_PEM: caPem,
    DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.example/fg',
    DATABASE_MIGRATION_SSL_CA_PEM: caPem,
  }));
  assert.equal(configuredCa.connection.sslMode, 'verify-full');
  assert.equal(configuredCa.connection.sslCa, caPem);
  assert.equal(configuredCa.migrationConnection?.sslMode, 'verify-full');
  assert.equal(configuredCa.migrationConnection?.sslCa, caPem);
  assert.throws(
    () => makeTestConfig({ ...BASE, NODE_ENV: 'production', DATABASE_URL: 'postgresql://user:secret@db.example/fg', DATABASE_SSL_MODE: 'bogus' }),
    ConfigError,
  );
  assert.throws(
    () => makeTestConfig({ DATABASE_URL: 'postgresql://user:secret@db.example' }),
    (error: unknown) => error instanceof ConfigError && /host and database name/.test(error.message),
  );
});

test('PostgreSQL TLS server name override requires verify-full and is validated', () => {
  const database = postgresDatabase(
    makeTestConfig({
      DATABASE_URL: 'postgresql://user:secret@proxy.example:48930/railway?sslmode=verify-full',
      DATABASE_SSL_SERVERNAME: ' PostgresStaging.Railway.Internal ',
      DATABASE_MIGRATION_URL: 'postgresql://owner:secret@proxy.example:48930/railway?sslmode=verify-full',
      DATABASE_MIGRATION_SSL_SERVERNAME: 'postgresstaging.railway.internal',
    }),
  );
  assert.equal(database.connection.sslServerName, 'postgresstaging.railway.internal');
  assert.equal(database.migrationConnection?.sslServerName, 'postgresstaging.railway.internal');

  assert.throws(
    () =>
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@proxy.example:48930/railway',
        DATABASE_SSL_MODE: 'require',
        DATABASE_SSL_SERVERNAME: 'postgresstaging.railway.internal',
      }),
    /DATABASE_SSL_SERVERNAME requires verified TLS/,
  );
  assert.throws(
    () =>
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@proxy.example:48930/railway?sslmode=verify-full',
        DATABASE_SSL_SERVERNAME: 'https://postgresstaging.railway.internal',
      }),
    /DATABASE_SSL_SERVERNAME must be a hostname/,
  );
  assert.throws(
    () =>
      makeTestConfig({
        DATABASE_URL: 'postgresql://user:secret@proxy.example:5432/railway?sslmode=verify-full',
        DATABASE_MIGRATION_SSL_SERVERNAME: 'postgresstaging.railway.internal',
      }),
    /DATABASE_MIGRATION_SSL_SERVERNAME requires DATABASE_MIGRATION_URL/,
  );
});
