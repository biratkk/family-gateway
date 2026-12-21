import { existsSync } from 'node:fs';
import { loadDatabaseConfig } from '../config.ts';
import { migrateDatabase } from '../db/open-database.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
try {
  const config = loadDatabaseConfig();
  await migrateDatabase(config);
  console.log(
    `Database migrations ready (PostgreSQL, ssl=${(config.migrationConnection ?? config.connection).sslMode})`,
  );
} catch (error) {
  console.error(error);
  process.exit(1);
}
