import { existsSync } from 'node:fs';
import { loadConfig } from '../config.ts';
import { openDatabase } from '../db/index.ts';
import { DatabaseWriterLockError, HardlinkedDatabaseError } from '../db/writer-lock.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
try {
  const db = openDatabase(config.databasePath, { rejectHardlinkedFiles: config.opencodePilot.enabled });
  db.close();
  console.log(`Database ready at ${config.databasePath}`);
} catch (error) {
  console.error(
    error instanceof DatabaseWriterLockError || error instanceof HardlinkedDatabaseError ? error.message : error,
  );
  process.exit(1);
}
