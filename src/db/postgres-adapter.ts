import pg from 'pg';
import { assertMigrationHistory } from './migrations.ts';
import { POSTGRES_MIGRATIONS } from './postgres-schema.ts';
import type { Db, PostgresDatabaseConfig } from './app-db.ts';

const { Client, Pool, types } = pg;

types.setTypeParser(20, (value) => Number(value));

const MIGRATION_LOCK_KEY = 1179082057;
const WRITE_LOCK_KEY = 1179082058;

export interface OpenPostgresOptions {
  schema?: string;
  runMigrations?: boolean;
}

function migrationConfigOf(config: PostgresDatabaseConfig): PostgresDatabaseConfig {
  if (!config.migrationUrl) return config;
  return {
    ...config,
    url: config.migrationUrl,
    sslMode: config.migrationSslMode ?? config.sslMode,
  };
}

function normalizeParams(params: readonly unknown[] = []): unknown[] {
  return params.map((value) => (value === undefined ? null : value));
}

export function translatePlaceholders(sql: string): string {
  let result = '';
  let placeholder = 1;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!;
    if (quote) {
      result += char;
      if (char === quote) {
        if (sql[index + 1] === quote) {
          result += sql[index + 1]!;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      result += char;
      continue;
    }
    if (char === '?') {
      result += `$${placeholder}`;
      placeholder += 1;
      continue;
    }
    result += char;
  }
  return result;
}

function sslOptions(mode: PostgresDatabaseConfig['sslMode']): pg.PoolConfig['ssl'] {
  if (mode === 'disable') return false;
  if (mode === 'verify-full') return { rejectUnauthorized: true };
  return { rejectUnauthorized: false };
}

function connectionStringWithoutSslMode(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  return parsed.toString();
}

function basePoolConfig(config: PostgresDatabaseConfig): pg.PoolConfig {
  return {
    connectionString: connectionStringWithoutSslMode(config.url),
    ssl: sslOptions(config.sslMode),
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: 30_000,
  };
}

function assertSchemaName(schema: string): void {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    throw new Error('PostgreSQL schema names must be lowercase identifiers.');
  }
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function ensureSchema(config: PostgresDatabaseConfig, schema: string): Promise<void> {
  assertSchemaName(schema);
  const client = new Client({
    connectionString: connectionStringWithoutSslMode(config.url),
    ssl: sslOptions(config.sslMode),
    connectionTimeoutMillis: config.connectionTimeoutMs,
  });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)}`);
  } finally {
    await client.end();
  }
}

async function runMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`);
    const appliedResult = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
    const applied = new Set(appliedResult.rows.map((row) => row.version));
    assertMigrationHistory(applied, POSTGRES_MIGRATIONS.length);
    for (const [index, sql] of POSTGRES_MIGRATIONS.entries()) {
      const version = index + 1;
      if (applied.has(version)) continue;
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [
          version,
          new Date().toISOString(),
        ]);
        await client.query('COMMIT');
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // The migration transaction may already be rolled back.
        }
        throw error;
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch {
      // The connection may be broken; PostgreSQL releases the session lock when it closes.
    }
    client.release();
  }
}

class PostgresTransactionDb implements Db {
  readonly dialect = 'postgres' as const;
  private readonly client: pg.PoolClient;

  constructor(client: pg.PoolClient) {
    this.client = client;
  }

  async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    const result = await this.client.query(translatePlaceholders(sql), normalizeParams(params));
    return result.rows as T[];
  }

  async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> {
    const result = await this.client.query(translatePlaceholders(sql), normalizeParams(params));
    return { changes: result.rowCount ?? 0 };
  }

  transaction<T>(): Promise<T> {
    throw new Error('Nested database transactions are not supported.');
  }

  close(): Promise<void> {
    throw new Error('A transaction handle cannot close the database.');
  }
}

class PostgresAppDb implements Db {
  readonly dialect = 'postgres' as const;
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
    pool.on('error', () => undefined);
  }

  async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    const result = await this.pool.query(translatePlaceholders(sql), normalizeParams(params));
    return result.rows as T[];
  }

  async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> {
    const result = await this.pool.query(translatePlaceholders(sql), normalizeParams(params));
    return { changes: result.rowCount ?? 0 };
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [WRITE_LOCK_KEY]);
      const result = await fn(new PostgresTransactionDb(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The transaction may already be aborted or the connection may be gone.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function openPostgresAppDatabase(
  config: PostgresDatabaseConfig,
  options: OpenPostgresOptions = {},
): Promise<PostgresAppDb> {
  const migrationConfig = migrationConfigOf(config);
  let schema: string | undefined;
  if (options.schema) {
    schema = options.schema;
    await ensureSchema(migrationConfig, schema);
  }
  const poolConfig = basePoolConfig(config);
  if (schema) {
    poolConfig.options = `-c search_path=${schema}`;
  }
  const pool = new Pool(poolConfig);
  let separateMigrationPool: pg.Pool | null = null;
  if (options.runMigrations !== false && migrationConfig !== config) {
    const migrationPoolConfig = basePoolConfig(migrationConfig);
    if (schema) migrationPoolConfig.options = `-c search_path=${schema}`;
    separateMigrationPool = new Pool(migrationPoolConfig);
  }
  try {
    if (options.runMigrations !== false) {
      await runMigrations(separateMigrationPool ?? pool);
    }
    await pool.query('SELECT 1');
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  } finally {
    await separateMigrationPool?.end().catch(() => undefined);
  }
  return new PostgresAppDb(pool);
}
