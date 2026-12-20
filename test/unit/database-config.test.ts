import assert from 'node:assert/strict';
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

test('SQLite remains the local default and PostgreSQL is selected by DATABASE_URL', () => {
  const local = makeTestConfig();
  assert.deepEqual(local.database, { driver: 'sqlite', path: ':memory:' });

  const postgres = makeTestConfig({
    DATABASE_URL: 'postgresql://user:secret@db.internal:5432/family_gateway?sslmode=require',
    DATABASE_POOL_MAX: '7',
    DATABASE_CONNECT_TIMEOUT_MS: '2500',
  });
  assert.equal(postgres.database.driver, 'postgres');
  if (postgres.database.driver !== 'postgres') throw new Error('expected postgres');
  assert.equal(postgres.database.sslMode, 'require');
  assert.equal(postgres.database.poolMax, 7);
  assert.equal(postgres.database.connectionTimeoutMs, 2500);
  assert.equal(postgres.database.migrationUrl, undefined);

  const verified = makeTestConfig({
    DATABASE_URL: 'postgresql://user:secret@db.internal:5432/family_gateway?sslmode=verify-full',
    DATABASE_MIGRATION_URL: 'postgresql://owner:secret@db.internal:5432/family_gateway?sslmode=verify-ca',
  });
  if (verified.database.driver !== 'postgres') throw new Error('expected postgres');
  assert.equal(verified.database.sslMode, 'verify-full');
  assert.equal(verified.database.migrationSslMode, 'verify-full');
  assert.ok(verified.database.migrationUrl);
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
  const loopback = makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@127.0.0.1:5432/fg?sslmode=disable',
  });
  if (loopback.database.driver !== 'postgres') throw new Error('expected postgres');
  assert.equal(loopback.database.sslMode, 'disable');
  const defaultTls = makeTestConfig({
    ...BASE,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:secret@db.example/fg',
  });
  if (defaultTls.database.driver !== 'postgres') throw new Error('expected postgres');
  assert.equal(defaultTls.database.sslMode, 'require');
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
