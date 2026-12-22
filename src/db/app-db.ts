export type DatabaseSslMode = 'disable' | 'require' | 'verify-full';

export interface PostgresConnectionConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  sslMode: DatabaseSslMode;
  sslCa?: string;
  sslServerName?: string;
}

export interface PostgresDatabaseConfig {
  driver: 'postgres';
  schema: string;
  connection: PostgresConnectionConfig;
  migrationConnection?: PostgresConnectionConfig;
  poolMax: number;
  connectionTimeoutMs: number;
}

export type DatabaseConfig = PostgresDatabaseConfig;

export interface Db {
  readonly dialect: 'postgres';
  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined>;
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function rowOrder(_db: Db, alias: string): string {
  return `${alias}.seq`;
}
