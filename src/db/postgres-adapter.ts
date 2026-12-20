import pg from 'pg';
import { assertMigrationHistory } from './migrations.ts';
import {
  POSTGRES_APP_SEQUENCES,
  POSTGRES_APP_TABLES,
  POSTGRES_MIGRATIONS,
  POSTGRES_REQUIRED_COLUMNS,
  POSTGRES_REQUIRED_INDEXES,
} from './postgres-schema.ts';
import type { Db, PostgresConnectionConfig, PostgresDatabaseConfig } from './app-db.ts';

const { Client, Pool, types } = pg;

types.setTypeParser(20, (value) => Number(value));

const MIGRATION_LOCK_KEY = 1179082057;
const WRITE_LOCK_KEY = 1179082058;

export interface OpenPostgresOptions {
  schema?: string;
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

function sslOptions(connection: PostgresConnectionConfig): pg.PoolConfig['ssl'] {
  if (connection.sslMode === 'disable') {
    if (connection.sslCa) throw new Error('SSL CA is set while PostgreSQL TLS is disabled.');
    return false;
  }
  if (connection.sslMode === 'verify-full') {
    return {
      rejectUnauthorized: true,
      ...(connection.sslCa ? { ca: connection.sslCa } : {}),
    };
  }
  if (connection.sslCa) throw new Error('SSL CA requires verify-full certificate verification.');
  return { rejectUnauthorized: false };
}

function connectionConfig(
  connection: PostgresConnectionConfig,
  config: PostgresDatabaseConfig,
  schema?: string,
): pg.ClientConfig {
  return {
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    ...(connection.password !== undefined ? { password: connection.password } : {}),
    ssl: sslOptions(connection),
    connectionTimeoutMillis: config.connectionTimeoutMs,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  };
}

function poolConfig(
  connection: PostgresConnectionConfig,
  config: PostgresDatabaseConfig,
  schema: string,
): pg.PoolConfig {
  return {
    ...connectionConfig(connection, config, schema),
    max: config.poolMax,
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

function resolvedSchema(config: PostgresDatabaseConfig, options: OpenPostgresOptions): string {
  const schema = options.schema ?? config.schema;
  assertSchemaName(schema);
  return schema;
}

async function migrateWithClient(client: pg.Client, schema: string): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)}`);
  await client.query(`SET search_path TO ${quoteIdentifier(schema)}`);
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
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
  }
}

async function verifySchemaVersion(client: pg.PoolClient, schema: string): Promise<void> {
  const table = await client.query<{ table_name: string | null }>(
    "SELECT to_regclass(format('%I.%I', $1::text, 'schema_migrations'))::text AS table_name",
    [schema],
  );
  if (!table.rows[0]?.table_name) {
    throw new Error(
      `Database schema "${schema}" is not initialized. Run \`npm run db:migrate\` before starting the server.`,
    );
  }
  let appliedResult: pg.QueryResult<{ version: number }>;
  try {
    appliedResult = await client.query<{ version: number }>(
      `SELECT version FROM ${quoteIdentifier(schema)}.schema_migrations`,
    );
  } catch (error) {
    if ((error as { code?: string }).code === '42501') {
      throw new Error('Database runtime role lacks the required SELECT grant on schema_migrations.');
    }
    throw error;
  }
  const applied = new Set(appliedResult.rows.map((row) => row.version));
  assertMigrationHistory(applied, POSTGRES_MIGRATIONS.length);
  const missing = POSTGRES_MIGRATIONS.map((_, index) => index + 1).filter((version) => !applied.has(version));
  if (missing.length > 0) {
    throw new Error(
      `Database schema "${schema}" is missing migrations ${missing.join(', ')}. Run \`npm run db:migrate\` with the migration role before starting the server.`,
    );
  }
}

async function verifyGrants(client: pg.PoolClient, schema: string): Promise<void> {
  const schemaPrivilege = await client.query<{ current_schema: string | null; can_use: boolean }>(
    "SELECT current_schema() AS current_schema, has_schema_privilege(current_user, $1, 'USAGE') AS can_use",
    [schema],
  );
  const schemaRow = schemaPrivilege.rows[0];
  if (schemaRow?.current_schema !== schema) {
    throw new Error(
      `Database connection resolved schema "${schemaRow?.current_schema ?? 'none'}", but this build requires schema "${schema}".`,
    );
  }
  if (!schemaRow.can_use) {
    throw new Error(`Database runtime role cannot use schema "${schema}" (missing USAGE grant).`);
  }
  const userResult = await client.query<{ current_user: string }>('SELECT current_user');
  const role = userResult.rows[0]?.current_user ?? 'runtime role';
  const tableRows = await client.query<{
    relname: string;
    can_select: boolean;
    can_insert: boolean;
    can_update: boolean;
    can_delete: boolean;
  }>(
    `SELECT c.relname,
            has_table_privilege(current_user, c.oid, 'SELECT') AS can_select,
            has_table_privilege(current_user, c.oid, 'INSERT') AS can_insert,
            has_table_privilege(current_user, c.oid, 'UPDATE') AS can_update,
            has_table_privilege(current_user, c.oid, 'DELETE') AS can_delete
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1
       AND c.relkind IN ('r', 'p')
       AND c.relname = ANY($2::text[])`,
    [schema, POSTGRES_APP_TABLES],
  );
  const tables = new Map(tableRows.rows.map((row) => [row.relname, row]));
  const missingTables = POSTGRES_APP_TABLES.filter((table) => !tables.has(table));
  if (missingTables.length > 0) {
    throw new Error(`Database schema "${schema}" is missing expected tables: ${missingTables.join(', ')}.`);
  }
  const columnRows = await client.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = ANY($2::text[])`,
    [schema, POSTGRES_APP_TABLES],
  );
  const columnsByTable = new Map<string, string[]>();
  for (const row of columnRows.rows) {
    const existing = columnsByTable.get(row.table_name) ?? [];
    existing.push(row.column_name);
    columnsByTable.set(row.table_name, existing);
  }
  const schemaProblems: string[] = [];
  for (const table of POSTGRES_APP_TABLES) {
    const expected = [...POSTGRES_REQUIRED_COLUMNS[table]].sort();
    const actual = [...(columnsByTable.get(table) ?? [])].sort();
    if (expected.length !== actual.length || expected.some((column, index) => column !== actual[index])) {
      const missingColumns = expected.filter((column) => !actual.includes(column));
      const unexpectedColumns = actual.filter((column) => !expected.includes(column));
      const details = [
        missingColumns.length > 0 ? `missing columns: ${missingColumns.join(', ')}` : '',
        unexpectedColumns.length > 0 ? `unexpected columns: ${unexpectedColumns.join(', ')}` : '',
      ].filter(Boolean);
      schemaProblems.push(`${table} (${details.join('; ') || 'column order or count mismatch'})`);
    }
  }
  if (schemaProblems.length > 0) {
    throw new Error(`Database schema "${schema}" does not match the supported schema: ${schemaProblems.join('; ')}.`);
  }
  const indexRows = await client.query<{ index_name: string }>(
    `SELECT c.relname AS index_name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1
       AND c.relkind = 'i'
       AND c.relname = ANY($2::text[])`,
    [schema, POSTGRES_REQUIRED_INDEXES],
  );
  const existingIndexes = new Set(indexRows.rows.map((row) => row.index_name));
  const missingIndexes = POSTGRES_REQUIRED_INDEXES.filter((index) => !existingIndexes.has(index));
  if (missingIndexes.length > 0) {
    throw new Error(`Database schema "${schema}" is missing expected indexes: ${missingIndexes.join(', ')}.`);
  }
  const missingGrants: string[] = [];
  for (const table of POSTGRES_APP_TABLES) {
    const row = tables.get(table)!;
    const denied: string[] = [];
    if (!row.can_select) denied.push('SELECT');
    if (!row.can_insert) denied.push('INSERT');
    if (!row.can_update) denied.push('UPDATE');
    if (!row.can_delete) denied.push('DELETE');
    if (denied.length > 0) missingGrants.push(`${table} (${denied.join(', ')})`);
  }
  const sequenceRows = await client.query<{ relname: string; can_use: boolean }>(
    `SELECT c.relname,
            has_sequence_privilege(current_user, c.oid, 'USAGE') AS can_use
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1
       AND c.relkind = 'S'
       AND c.relname = ANY($2::text[])`,
    [schema, POSTGRES_APP_SEQUENCES],
  );
  const sequences = new Map(sequenceRows.rows.map((row) => [row.relname, row.can_use]));
  const missingSequences = POSTGRES_APP_SEQUENCES.filter((sequence) => !sequences.has(sequence));
  if (missingSequences.length > 0) {
    throw new Error(`Database schema "${schema}" is missing expected sequences: ${missingSequences.join(', ')}.`);
  }
  for (const sequence of POSTGRES_APP_SEQUENCES) {
    if (!sequences.get(sequence)) missingGrants.push(`${sequence} (USAGE)`);
  }
  if (missingGrants.length > 0) {
    throw new Error(
      `Database runtime role "${role}" is missing required grants: ${missingGrants.join('; ')}. Grant runtime DML privileges through the migration role before starting the server.`,
    );
  }
}

export async function verifyPostgresReadiness(pool: pg.Pool, schema: string): Promise<void> {
  assertSchemaName(schema);
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    try {
      await verifySchemaVersion(client, schema);
      await verifyGrants(client, schema);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The read-only verification transaction may already be aborted.
      }
      throw error;
    }
  } finally {
    client.release();
  }
}

export async function migratePostgresDatabase(
  config: PostgresDatabaseConfig,
  options: OpenPostgresOptions = {},
): Promise<void> {
  const connection = config.migrationConnection ?? config.connection;
  const schema = resolvedSchema(config, options);
  const client = new Client(connectionConfig(connection, config, schema));
  await client.connect();
  try {
    await migrateWithClient(client, schema);
  } finally {
    await client.end().catch(() => undefined);
  }
  const runtimePool = new Pool(poolConfig(config.connection, config, schema));
  try {
    await verifyPostgresReadiness(runtimePool, schema);
  } finally {
    await runtimePool.end().catch(() => undefined);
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
  const schema = resolvedSchema(config, options);
  const pool = new Pool(poolConfig(config.connection, config, schema));
  try {
    await verifyPostgresReadiness(pool, schema);
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  return new PostgresAppDb(pool);
}
