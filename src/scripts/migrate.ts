import { existsSync } from 'node:fs';
import { loadConfig } from '../config.ts';
import { migrateDatabase } from '../db/open-database.ts';
import { DatabaseWriterLockError, HardlinkedDatabaseError } from '../db/writer-lock.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
try {
  await migrateDatabase(config.database, { rejectHardlinkedFiles: config.opencodePilot.enabled });
  console.log(
    config.database.driver === 'sqlite'
      ? `Database ready at ${config.database.path}`
      : `Database migrations ready (PostgreSQL, ssl=${(config.database.migrationConnection ?? config.database.connection).sslMode})`,
  );
} catch (error) {
  console.error(
    error instanceof DatabaseWriterLockError || error instanceof HardlinkedDatabaseError ? error.message : error,
  );
  process.exit(1);
}
