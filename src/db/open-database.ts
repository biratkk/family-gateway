import type { DatabaseConfig, Db } from './app-db.ts';
import { migratePostgresDatabase, openPostgresAppDatabase } from './postgres-adapter.ts';
import { openSqliteAppDatabase } from './sqlite-adapter.ts';

export type { DatabaseConfig, Db } from './app-db.ts';
export { rowOrder } from './app-db.ts';

export interface OpenAppDatabaseOptions {
  rejectHardlinkedFiles?: boolean;
  schema?: string;
}

export async function migrateDatabase(
  config: DatabaseConfig,
  options: OpenAppDatabaseOptions = {},
): Promise<void> {
  if (config.driver === 'postgres') {
    await migratePostgresDatabase(config, options.schema ? { schema: options.schema } : {});
    return;
  }
  const raw = openSqliteAppDatabase(config.path, { rejectHardlinkedFiles: options.rejectHardlinkedFiles });
  await raw.close();
}

export async function openAppDatabase(
  config: DatabaseConfig,
  options: OpenAppDatabaseOptions = {},
): Promise<Db> {
  if (config.driver === 'postgres') {
    return openPostgresAppDatabase(config, options.schema ? { schema: options.schema } : {});
  }
  return openSqliteAppDatabase(config.path, { rejectHardlinkedFiles: options.rejectHardlinkedFiles });
}
