import { lstatSync, mkdirSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DatabaseWriterLease {
  path: string;
  canonicalPath: string;
  release(): void;
}

export class DatabaseWriterLockError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DatabaseWriterLockError';
  }
}

const MAX_SYMLINK_DEPTH = 40;

function canonicalizePath(input: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new DatabaseWriterLockError(`Could not resolve database path "${input}": too many symbolic links.`);
  }
  const absolute = resolve(input);
  try {
    return realpathSync(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(absolute);
      return canonicalizePath(join(dirname(absolute), target), depth + 1);
    }
    return absolute;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const parent = dirname(absolute);
  if (parent === absolute) return absolute;
  return join(canonicalizePath(parent, depth + 1), basename(absolute));
}

export function canonicalDatabasePath(databasePath: string): string {
  return canonicalizePath(databasePath);
}

export function acquireDatabaseWriterLock(databasePath: string): DatabaseWriterLease {
  if (databasePath === ':memory:') {
    return {
      path: ':memory:',
      canonicalPath: ':memory:',
      release: () => undefined,
    };
  }
  const canonicalPath = canonicalDatabasePath(databasePath);
  const lockPath = `${canonicalPath}.family-gateway.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(lockPath);
    db.exec('PRAGMA busy_timeout = 0;');
    db.exec('PRAGMA locking_mode = EXCLUSIVE;');
    db.exec('CREATE TABLE IF NOT EXISTS writer_lock (id INTEGER PRIMARY KEY);');
    db.exec('BEGIN EXCLUSIVE;');
    db.exec('INSERT OR REPLACE INTO writer_lock (id) VALUES (1);');
    db.exec('COMMIT;');
  } catch (error) {
    db?.close();
    throw new DatabaseWriterLockError(
      `Family Gateway requires a single-process, single-writer deployment per database, but it could not acquire the exclusive lock for ${canonicalPath} (${lockPath}). Another Family Gateway process is using this database.`,
      { cause: error },
    );
  }
  let released = false;
  const lockDb = db;
  return {
    path: lockPath,
    canonicalPath,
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
