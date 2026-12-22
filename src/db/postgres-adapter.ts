import { checkServerIdentity } from 'node:tls';
import pg from 'pg';
import { assertMigrationHistory } from './migrations.ts';
import {
  POSTGRES_APP_SEQUENCES,
  POSTGRES_APP_TABLES,
  POSTGRES_CHECK_CONSTRAINTS,
  POSTGRES_FOREIGN_KEYS,
  POSTGRES_INDEX_CONTRACT,
  POSTGRES_MIGRATIONS,
  POSTGRES_PRIMARY_KEYS,
  POSTGRES_REQUIRED_COLUMNS,
  POSTGRES_UNIQUE_CONSTRAINTS,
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
    if (connection.sslCa || connection.sslServerName) {
      throw new Error('SSL CA or server name is set while PostgreSQL TLS is disabled.');
    }
    return false;
  }
  if (connection.sslMode === 'verify-full') {
    const expectedServerName = connection.sslServerName;
    return {
      rejectUnauthorized: true,
      ...(connection.sslCa ? { ca: connection.sslCa } : {}),
      ...(expectedServerName
        ? { checkServerIdentity: (_host: string, cert: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(expectedServerName, cert) }
        : {}),
    };
  }
  if (connection.sslCa || connection.sslServerName) {
    throw new Error('SSL CA and server name require verify-full certificate verification.');
  }
  return { rejectUnauthorized: true };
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
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)}`);
    await client.query(`SET search_path TO ${quoteIdentifier(schema)}`);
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

function normalizeExpression(expression: string): string {
  return expression.replace(/::text/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeSqlToken(expression: string): string {
  return expression.replace(/\s+/g, '');
}

async function verifySchemaTarget(client: pg.PoolClient, schema: string): Promise<void> {
  const result = await client.query<{ current_schema: string | null }>(
    'SELECT current_schema() AS current_schema',
  );
  const actual = result.rows[0]?.current_schema;
  if (actual !== schema) {
    throw new Error(
      `Database connection resolved schema "${actual ?? 'none'}", but this build requires schema "${schema}".`,
    );
  }
}

async function verifyInitialized(client: pg.PoolClient, schema: string): Promise<void> {
  const table = await client.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1
         AND c.relname = 'schema_migrations'
         AND c.relkind IN ('r', 'p')
     ) AS present`,
    [schema],
  );
  if (!table.rows[0]?.present) {
    throw new Error(
      `Database schema "${schema}" is not initialized. Run \`npm run db:migrate\` before starting the server.`,
    );
  }
}

async function verifyGrantsAndRelations(client: pg.PoolClient, schema: string): Promise<void> {
  const schemaPrivilege = await client.query<{ can_use: boolean }>(
    "SELECT has_schema_privilege(current_user, $1::text, 'USAGE') AS can_use",
    [schema],
  );
  const userResult = await client.query<{ current_user: string }>('SELECT current_user');
  const role = userResult.rows[0]?.current_user ?? 'runtime role';
  const missingGrants: string[] = [];
  if (!schemaPrivilege.rows[0]?.can_use) missingGrants.push(`schema "${schema}" (USAGE)`);
  const migrationGrant = await client.query<{ can_select: boolean }>(
    `SELECT has_table_privilege(current_user, c.oid, 'SELECT') AS can_select
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1
       AND c.relname = 'schema_migrations'
       AND c.relkind IN ('r', 'p')`,
    [schema],
  );
  if (migrationGrant.rows[0]?.can_select !== true) missingGrants.push('schema_migrations (SELECT)');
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
  for (const table of POSTGRES_APP_TABLES) {
    const row = tables.get(table)!;
    const denied: string[] = [];
    if (!row.can_select) denied.push('SELECT');
    if (!row.can_insert) denied.push('INSERT');
    if (!row.can_update) denied.push('UPDATE');
    if (!row.can_delete) denied.push('DELETE');
    if (denied.length > 0) missingGrants.push(`${table} (${denied.join(', ')})`);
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

async function verifySchemaVersion(client: pg.PoolClient, schema: string): Promise<void> {
  const appliedResult = await client.query<{ version: number }>(
    `SELECT version FROM ${quoteIdentifier(schema)}.schema_migrations`,
  );
  const applied = new Set(appliedResult.rows.map((row) => row.version));
  assertMigrationHistory(applied, POSTGRES_MIGRATIONS.length);
  const missing = POSTGRES_MIGRATIONS.map((_, index) => index + 1).filter((version) => !applied.has(version));
  if (missing.length > 0) {
    throw new Error(
      `Database schema "${schema}" is missing migrations ${missing.join(', ')}. Run \`npm run db:migrate\` with the migration role before starting the server.`,
    );
  }
}

async function verifyColumns(client: pg.PoolClient, schema: string): Promise<string[]> {
  const rows = await client.query<{ table_name: string; column_name: string; data_type: string; not_null: boolean }>(
    `SELECT t.relname AS table_name,
            a.attname AS column_name,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            a.attnotnull AS not_null
     FROM pg_attribute a
     JOIN pg_class t ON t.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = $1
       AND t.relname = ANY($2::text[])
       AND a.attnum > 0
       AND NOT a.attisdropped`,
    [schema, POSTGRES_APP_TABLES],
  );
  const actualByTable = new Map<string, Map<string, { type: string; notNull: boolean }>>();
  for (const row of rows.rows) {
    let columns = actualByTable.get(row.table_name);
    if (!columns) {
      columns = new Map();
      actualByTable.set(row.table_name, columns);
    }
    columns.set(row.column_name, { type: row.data_type, notNull: row.not_null });
  }
  const problems: string[] = [];
  for (const table of POSTGRES_APP_TABLES) {
    const expected = POSTGRES_REQUIRED_COLUMNS[table];
    const actual = actualByTable.get(table) ?? new Map<string, { type: string; notNull: boolean }>();
    for (const [column, expectedContract] of Object.entries(expected)) {
      const found = actual.get(column);
      if (!found) {
        problems.push(`${table}.${column} (missing)`);
        continue;
      }
      if (found.type !== expectedContract.type) {
        problems.push(`${table}.${column} (expected type ${expectedContract.type}, found ${found.type})`);
      }
      if (found.notNull !== !expectedContract.nullable) {
        problems.push(
          `${table}.${column} (expected ${expectedContract.nullable ? 'nullable' : 'NOT NULL'}, found ${found.notNull ? 'NOT NULL' : 'nullable'})`,
        );
      }
    }
    for (const column of actual.keys()) {
      if (!Object.hasOwn(expected, column)) problems.push(`${table}.${column} (unexpected column)`);
    }
  }
  return problems;
}

interface ConstraintRow {
  conname: string;
  contype: string;
  table_name: string;
  referenced_table: string | null;
  referenced_schema: string | null;
  convalidated: boolean;
  condeferrable: boolean;
  condeferred: boolean;
  confdeltype: string | null;
  confupdtype: string | null;
  columns: string[] | null;
  referenced_columns: string[] | null;
  check_definition: string | null;
}

async function verifyConstraints(client: pg.PoolClient, schema: string): Promise<string[]> {
  const rows = await client.query<ConstraintRow>(
    `SELECT con.conname,
            con.contype,
            tbl.relname AS table_name,
            ref.relname AS referenced_table,
            ref_ns.nspname AS referenced_schema,
            con.convalidated,
            con.condeferrable,
            con.condeferred,
            con.confdeltype,
            con.confupdtype,
            ARRAY(
              SELECT a.attname::text
              FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
              ORDER BY k.ord
            ) AS columns,
            ARRAY(
              SELECT a.attname::text
              FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
              ORDER BY k.ord
            ) AS referenced_columns,
            CASE WHEN con.contype = 'c' THEN pg_get_constraintdef(con.oid) ELSE NULL END AS check_definition
     FROM pg_constraint con
     JOIN pg_class tbl ON tbl.oid = con.conrelid
     JOIN pg_namespace n ON n.oid = con.connamespace
     LEFT JOIN pg_class ref ON ref.oid = con.confrelid
     LEFT JOIN pg_namespace ref_ns ON ref_ns.oid = ref.relnamespace
     WHERE n.nspname = $1
       AND tbl.relname = ANY($2::text[])
       AND con.contype IN ('p', 'u', 'f', 'c')`,
    [schema, POSTGRES_APP_TABLES],
  );
  const problems: string[] = [];
  const primaryKeys = new Map<string, string[]>();
  const uniqueConstraints = new Set<string>();
  const foreignKeys = new Set<string>();
  const checksByTable = new Map<string, string[]>();
  for (const row of rows.rows) {
    const columns = row.columns ?? [];
    const referencedColumns = row.referenced_columns ?? [];
    const kind =
      row.contype === 'p'
        ? 'primary key'
        : row.contype === 'u'
          ? 'unique'
          : row.contype === 'f'
            ? 'foreign key'
            : 'check';
    if (row.convalidated !== true) {
      problems.push(`${row.table_name} (${kind} constraint ${row.conname} is NOT VALID)`);
    }
    if (row.condeferrable || row.condeferred) {
      problems.push(`${row.table_name} (${kind} constraint ${row.conname} must be non-deferrable and initially immediate)`);
    }
    if (row.contype === 'f' && row.referenced_schema !== schema) {
      problems.push(
        `${row.table_name} (foreign key ${row.conname} references schema "${row.referenced_schema ?? 'none'}", expected "${schema}")`,
      );
    }
    if (row.contype === 'p') {
      if (primaryKeys.has(row.table_name)) problems.push(`${row.table_name} (duplicate primary key)`);
      primaryKeys.set(row.table_name, columns);
    } else if (row.contype === 'u') {
      uniqueConstraints.add(`${row.table_name}(${columns.join(',')})`);
    } else if (row.contype === 'f') {
      if (row.confupdtype !== 'a') problems.push(`${row.table_name}(${columns.join(',')}) (foreign key update action changed)`);
      const onDelete =
        row.confdeltype === 'a' ? 'no_action' : row.confdeltype === 'c' ? 'cascade' : row.confdeltype === 'n' ? 'set_null' : row.confdeltype;
      foreignKeys.add(
        `${row.table_name}(${columns.join(',')})->${row.referenced_table}(${referencedColumns.join(',')}):${onDelete}`,
      );
    } else if (row.contype === 'c') {
      const checks = checksByTable.get(row.table_name) ?? [];
      checks.push(normalizeExpression(row.check_definition ?? ''));
      checksByTable.set(row.table_name, checks);
    }
  }
  for (const table of POSTGRES_APP_TABLES) {
    const expectedPrimaryKey = [...POSTGRES_PRIMARY_KEYS[table]];
    const actualPrimaryKey = primaryKeys.get(table);
    if (!actualPrimaryKey || actualPrimaryKey.join(',') !== expectedPrimaryKey.join(',')) {
      problems.push(
        `${table} (primary key expected (${expectedPrimaryKey.join(', ')}), found ${actualPrimaryKey ? `(${actualPrimaryKey.join(', ')})` : 'none'})`,
      );
    }
  }
  const expectedUnique = new Set(
    POSTGRES_UNIQUE_CONSTRAINTS.map((constraint) => `${constraint.table}(${constraint.columns.join(',')})`),
  );
  for (const unique of expectedUnique) {
    if (!uniqueConstraints.has(unique)) problems.push(`missing unique constraint ${unique}`);
  }
  for (const unique of uniqueConstraints) {
    if (!expectedUnique.has(unique)) problems.push(`unexpected unique constraint ${unique}`);
  }
  const expectedForeignKeys = new Set(
    POSTGRES_FOREIGN_KEYS.map(
      (key) =>
        `${key.table}(${key.columns.join(',')})->${key.referencedTable}(${key.referencedColumns.join(',')}):${key.onDelete}`,
    ),
  );
  for (const foreignKey of expectedForeignKeys) {
    if (!foreignKeys.has(foreignKey)) problems.push(`missing foreign key ${foreignKey}`);
  }
  for (const foreignKey of foreignKeys) {
    if (!expectedForeignKeys.has(foreignKey)) problems.push(`unexpected foreign key ${foreignKey}`);
  }
  for (const table of POSTGRES_APP_TABLES) {
    const expectedChecks = POSTGRES_CHECK_CONSTRAINTS[table].map(normalizeExpression).sort();
    const actualChecks = [...(checksByTable.get(table) ?? [])].sort();
    if (expectedChecks.join('|') !== actualChecks.join('|')) {
      problems.push(
        `${table} (check constraints expected ${expectedChecks.join(' | ') || 'none'}, found ${actualChecks.join(' | ') || 'none'})`,
      );
    }
  }
  return problems;
}

async function verifyIndexes(client: pg.PoolClient, schema: string): Promise<string[]> {
  const expectedNames = Object.keys(POSTGRES_INDEX_CONTRACT);
  const rows = await client.query<{
    index_name: string;
    table_name: string;
    indisunique: boolean;
    indisvalid: boolean;
    indisready: boolean;
    indislive: boolean;
    indnkeyatts: number;
    indnatts: number;
    predicate: string | null;
    key_columns: string[];
  }>(
    `SELECT idx.relname AS index_name,
            tbl.relname AS table_name,
            i.indisunique,
            i.indisvalid,
            i.indisready,
            i.indislive,
            i.indnkeyatts,
            i.indnatts,
            pg_get_expr(i.indpred, i.indrelid) AS predicate,
            ARRAY(
              SELECT a.attname::text
              FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
              WHERE k.ord <= i.indnkeyatts
              ORDER BY k.ord
            ) AS key_columns
     FROM pg_index i
     JOIN pg_class idx ON idx.oid = i.indexrelid
     JOIN pg_class tbl ON tbl.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = idx.relnamespace
     WHERE n.nspname = $1 AND idx.relname = ANY($2::text[])`,
    [schema, expectedNames],
  );
  const indexes = new Map(rows.rows.map((row) => [row.index_name, row]));
  const problems: string[] = [];
  for (const [name, expected] of Object.entries(POSTGRES_INDEX_CONTRACT)) {
    const actual = indexes.get(name);
    if (!actual) {
      problems.push(`missing index ${name}`);
      continue;
    }
    if (actual.table_name !== expected.table) {
      problems.push(`${name} (expected on ${expected.table}, found on ${actual.table_name})`);
    }
    if (!actual.indisvalid || !actual.indisready || !actual.indislive) {
      problems.push(`${name} (index is not valid/ready/live)`);
    }
    if (actual.indisunique !== expected.unique) {
      problems.push(`${name} (expected unique=${String(expected.unique)}, found ${String(actual.indisunique)})`);
    }
    if (actual.indnkeyatts !== expected.keyColumns.length || actual.indnatts !== expected.keyColumns.length) {
      problems.push(`${name} (expected ${expected.keyColumns.length} key columns, found ${actual.indnkeyatts} key/${actual.indnatts} total)`);
    }
    if ((actual.key_columns ?? []).join(',') !== expected.keyColumns.join(',')) {
      problems.push(
        `${name} (expected key columns (${expected.keyColumns.join(', ')}), found (${(actual.key_columns ?? []).join(', ')}))`,
      );
    }
    const expectedPredicate = expected.predicate === null ? null : normalizeSqlToken(expected.predicate);
    const actualPredicate = actual.predicate === null ? null : normalizeSqlToken(normalizeExpression(actual.predicate));
    if (actualPredicate !== expectedPredicate) {
      problems.push(
        `${name} (expected predicate ${expectedPredicate ?? 'none'}, found ${actualPredicate ?? 'none'})`,
      );
    }
  }
  return problems;
}

async function verifySchemaShape(client: pg.PoolClient, schema: string): Promise<void> {
  const columnProblems = await verifyColumns(client, schema);
  if (columnProblems.length > 0) {
    throw new Error(`Database schema "${schema}" does not match the supported schema: ${columnProblems.join('; ')}.`);
  }
  const constraintProblems = await verifyConstraints(client, schema);
  if (constraintProblems.length > 0) {
    throw new Error(
      `Database schema "${schema}" has unsupported or missing constraints: ${constraintProblems.join('; ')}.`,
    );
  }
  const indexProblems = await verifyIndexes(client, schema);
  if (indexProblems.length > 0) {
    throw new Error(`Database schema "${schema}" has unsupported or missing indexes: ${indexProblems.join('; ')}.`);
  }
}

export async function verifyPostgresReadiness(pool: pg.Pool, schema: string): Promise<void> {
  assertSchemaName(schema);
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    try {
      await verifyInitialized(client, schema);
      await verifyGrantsAndRelations(client, schema);
      await verifySchemaTarget(client, schema);
      await verifySchemaVersion(client, schema);
      await verifySchemaShape(client, schema);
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

async function readClusterIdentity(
  client: pg.Client | pg.PoolClient,
): Promise<{ systemIdentifier: string; database: string }> {
  const result = await client.query<{ system_identifier: string; database: string }>(
    'SELECT system_identifier::text AS system_identifier, current_database() AS database FROM pg_control_system()',
  );
  const row = result.rows[0];
  if (!row?.system_identifier || !row.database) {
    throw new Error('Could not read PostgreSQL cluster identity.');
  }
  return { systemIdentifier: row.system_identifier, database: row.database };
}

export async function migratePostgresDatabase(
  config: PostgresDatabaseConfig,
  options: OpenPostgresOptions = {},
): Promise<void> {
  const connection = config.migrationConnection ?? config.connection;
  const schema = resolvedSchema(config, options);
  const migrationClient = new Client(connectionConfig(connection, config, schema));
  await migrationClient.connect();
  let runtimePool: pg.Pool | null = null;
  try {
    const migrationIdentity = await readClusterIdentity(migrationClient);
    runtimePool = new Pool(poolConfig(config.connection, config, schema));
    const runtimeClient = await runtimePool.connect();
    let runtimeIdentity: { systemIdentifier: string; database: string };
    try {
      runtimeIdentity = await readClusterIdentity(runtimeClient);
    } finally {
      runtimeClient.release();
    }
    if (
      runtimeIdentity.systemIdentifier !== migrationIdentity.systemIdentifier ||
      runtimeIdentity.database !== migrationIdentity.database
    ) {
      throw new Error(
        'DATABASE_URL and DATABASE_MIGRATION_URL do not resolve to the same PostgreSQL cluster and database; refusing to migrate or verify a mismatched target.',
      );
    }
    await migrateWithClient(migrationClient, schema);
    await verifyPostgresReadiness(runtimePool, schema);
  } finally {
    await runtimePool?.end().catch(() => undefined);
    await migrationClient.end().catch(() => undefined);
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
