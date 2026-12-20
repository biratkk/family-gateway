export type DbDialect = 'sqlite' | 'postgres';

export type DatabaseSslMode = 'disable' | 'require' | 'verify-full';

export interface SqliteDatabaseConfig {
  driver: 'sqlite';
  path: string;
}

export interface PostgresConnectionConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  sslMode: DatabaseSslMode;
  sslCa?: string;
}

export interface PostgresDatabaseConfig {
  driver: 'postgres';
  schema: string;
  connection: PostgresConnectionConfig;
  migrationConnection?: PostgresConnectionConfig;
  poolMax: number;
  connectionTimeoutMs: number;
}

export type DatabaseConfig = SqliteDatabaseConfig | PostgresDatabaseConfig;

export interface Db {
  readonly dialect: DbDialect;
  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined>;
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  flushPendingCleanup?(): Promise<void>;
  cleanupAfterSecretRemoval?(): Promise<void>;
}

export function rowOrder(db: Db, alias: string): string {
  return db.dialect === 'postgres' ? `${alias}.seq` : `${alias}.rowid`;
}
