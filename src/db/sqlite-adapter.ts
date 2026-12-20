import type { DatabaseSync } from 'node:sqlite';
import {
  flushPendingWalTruncation,
  openDatabase,
  tryTruncateWal,
  type OpenDatabaseOptions,
} from './index.ts';
import type { Db } from './app-db.ts';

function bindableParams(params: readonly unknown[] = []): Array<string | number | null | bigint | Uint8Array> {
  return params.map((value) => (value === undefined ? null : (value as string | number | null | bigint | Uint8Array)));
}

function sqliteOperations(raw: DatabaseSync): Pick<Db, 'all' | 'get' | 'run'> {
  return {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      return raw.prepare(sql).all(...bindableParams(params)) as T[];
    },
    async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
      return raw.prepare(sql).get(...bindableParams(params)) as T | undefined;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> {
      const result = raw.prepare(sql).run(...bindableParams(params));
      return { changes: Number(result.changes) };
    },
  };
}

class SqliteTransactionDb implements Db {
  readonly dialect = 'sqlite' as const;
  private readonly operations;

  constructor(raw: DatabaseSync) {
    this.operations = sqliteOperations(raw);
  }

  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.operations.all<T>(sql, params);
  }

  get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined> {
    return this.operations.get<T>(sql, params);
  }

  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }> {
    return this.operations.run(sql, params);
  }

  transaction<T>(): Promise<T> {
    throw new Error('Nested database transactions are not supported.');
  }

  close(): Promise<void> {
    throw new Error('A transaction handle cannot close the database.');
  }
}

class SqliteAppDb implements Db {
  readonly dialect = 'sqlite' as const;
  private readonly raw: DatabaseSync;
  private readonly operations;
  private queue: Promise<void> = Promise.resolve();

  constructor(raw: DatabaseSync) {
    this.raw = raw;
    this.operations = sqliteOperations(raw);
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.enqueue(() => this.operations.all<T>(sql, params));
  }

  get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined> {
    return this.enqueue(() => this.operations.get<T>(sql, params));
  }

  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }> {
    return this.enqueue(() => this.operations.run(sql, params));
  }

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const tx = new SqliteTransactionDb(this.raw);
      this.raw.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(tx);
        this.raw.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.raw.exec('ROLLBACK');
        } catch {
          // The transaction may already be rolled back by SQLite.
        }
        throw error;
      }
    });
  }

  flushPendingCleanup(): Promise<void> {
    return this.enqueue(() => {
      flushPendingWalTruncation(this.raw);
    });
  }

  cleanupAfterSecretRemoval(): Promise<void> {
    return this.enqueue(() => {
      tryTruncateWal(this.raw);
    });
  }

  close(): Promise<void> {
    return this.enqueue(() => {
      this.raw.close();
    });
  }
}

export function openSqliteAppDatabase(path: string, options: OpenDatabaseOptions = {}): SqliteAppDb {
  return new SqliteAppDb(openDatabase(path, options));
}
