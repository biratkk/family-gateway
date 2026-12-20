import type { DatabaseConfig, Db } from './app-db.ts';
import { openPostgresAppDatabase, type OpenPostgresOptions } from './postgres-adapter.ts';
import { openSqliteAppDatabase } from './sqlite-adapter.ts';

export type { DatabaseConfig, Db } from './app-db.ts';
export { rowOrder } from './app-db.ts';

export interface OpenAppDatabaseOptions {
  rejectHardlinkedFiles?: boolean;
  schema?: string;
}

export async function openAppDatabase(
  config: DatabaseConfig,
  options: OpenAppDatabaseOptions = {},
): Promise<Db> {
  if (config.driver === 'postgres') {
    const postgresOptions: OpenPostgresOptions = {};
    if (options.schema) postgresOptions.schema = options.schema;
    return openPostgresAppDatabase(config, postgresOptions);
  }
  return openSqliteAppDatabase(config.path, { rejectHardlinkedFiles: options.rejectHardlinkedFiles });
}
