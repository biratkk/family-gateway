import { existsSync } from 'node:fs';
import { loadConfig } from '../config.ts';
import { openAppDatabase } from '../db/open-database.ts';
import { DatabaseWriterLockError, HardlinkedDatabaseError } from '../db/writer-lock.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
try {
  const db = await openAppDatabase(config.database, { rejectHardlinkedFiles: config.opencodePilot.enabled });
  await db.close();
  console.log(
    config.database.driver === 'sqlite'
      ? `Database ready at ${config.database.path}`
      : `Database ready (PostgreSQL, ssl=${config.database.sslMode})`,
  );
} catch (error) {
  console.error(
    error instanceof DatabaseWriterLockError || error instanceof HardlinkedDatabaseError ? error.message : error,
  );
  process.exit(1);
}
