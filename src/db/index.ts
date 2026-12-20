import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertMigrationHistory } from './migrations.ts';
import { MIGRATIONS } from './schema.ts';
import { acquireDatabaseWriterLock, assertDatabaseNotHardlinked } from './writer-lock.ts';

export type Db = DatabaseSync;

export interface OpenDatabaseOptions {
  rejectHardlinkedFiles?: boolean;
}

const pendingWalTruncations = new WeakSet<Db>();

export function openDatabase(path: string, options: OpenDatabaseOptions = {}): Db {
  if (path !== ':memory:' && options.rejectHardlinkedFiles) assertDatabaseNotHardlinked(path);
  const lease = path === ':memory:' ? null : acquireDatabaseWriterLock(path);
  let db: DatabaseSync | null = null;
  try {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }
    db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA secure_delete = ON;');
    if (path !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    migrate(db);
    if (path !== ':memory:') tryTruncateWal(db);
    if (lease) {
      const instance = db;
      const originalClose = instance.close.bind(instance);
      let released = false;
      Object.defineProperty(instance, 'close', {
        configurable: true,
        value: () => {
          originalClose();
          if (!released) {
            released = true;
            lease.release();
          }
        },
      });
    }
    return db;
  } catch (error) {
    try {
      db?.close();
    } catch {
      // The database may not have opened.
    }
    lease?.release();
    throw error;
  }
}

export function migrate(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );`);
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((row) => row.version),
  );
  assertMigrationHistory(applied, MIGRATIONS.length);
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    if (applied.has(version)) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

export function inImmediateTransaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function tryTruncateWal(db: Db): boolean {
  let previousTimeout = 5000;
  try {
    const row = db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined;
    if (typeof row?.timeout === 'number') previousTimeout = row.timeout;
    db.exec('PRAGMA busy_timeout = 0;');
    const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy?: number } | undefined;
    const truncated = (result?.busy ?? 0) === 0;
    if (truncated) pendingWalTruncations.delete(db);
    else pendingWalTruncations.add(db);
    return truncated;
  } catch {
    pendingWalTruncations.add(db);
    return false;
  } finally {
    try {
      db.exec(`PRAGMA busy_timeout = ${previousTimeout};`);
    } catch {
      // The database may already be closed during shutdown.
    }
  }
}

export function flushPendingWalTruncation(db: Db): void {
  if (pendingWalTruncations.has(db)) tryTruncateWal(db);
}
