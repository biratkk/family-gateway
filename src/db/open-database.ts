import type { DatabaseConfig, Db } from './app-db.ts';
import { migratePostgresDatabase, openPostgresAppDatabase } from './postgres-adapter.ts';

export type { DatabaseConfig, Db } from './app-db.ts';
export { rowOrder } from './app-db.ts';

export interface OpenAppDatabaseOptions {
  schema?: string;
}

export async function migrateDatabase(
  config: DatabaseConfig,
  options: OpenAppDatabaseOptions = {},
): Promise<void> {
  await migratePostgresDatabase(config, options.schema ? { schema: options.schema } : {});
}

export async function openAppDatabase(
  config: DatabaseConfig,
  options: OpenAppDatabaseOptions = {},
): Promise<Db> {
  return openPostgresAppDatabase(config, options.schema ? { schema: options.schema } : {});
}
