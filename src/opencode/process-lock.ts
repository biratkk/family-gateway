import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface OpenCodePilotLease {
  path: string;
  release(): void;
}

export class OpenCodePilotSingleProcessError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OpenCodePilotSingleProcessError';
  }
}

export function acquireOpenCodePilotLease(databasePath: string): OpenCodePilotLease {
  if (databasePath === ':memory:') {
    return { path: ':memory:', release: () => undefined };
  }
  const lockPath = `${databasePath}.opencode-pilot.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(lockPath);
    db.exec('PRAGMA busy_timeout = 0;');
    db.exec('PRAGMA locking_mode = EXCLUSIVE;');
    db.exec('CREATE TABLE IF NOT EXISTS pilot_lock (id INTEGER PRIMARY KEY);');
    db.exec('BEGIN EXCLUSIVE;');
    db.exec('INSERT OR REPLACE INTO pilot_lock (id) VALUES (1);');
    db.exec('COMMIT;');
  } catch (error) {
    db?.close();
    throw new OpenCodePilotSingleProcessError(
      `The OpenCode pilot requires a single-process deployment, but it could not acquire the exclusive lock for ${lockPath}. Another Family Gateway process is using this database. Disable OPENCODE_PILOT_ENABLED or run only one gateway process per database.`,
      { cause: error },
    );
  }
  let released = false;
  const lockDb = db;
  return {
    path: lockPath,
    release() {
      if (released) return;
      released = true;
      try {
        lockDb.close();
      } catch {
        return;
      }
    },
  };
}
