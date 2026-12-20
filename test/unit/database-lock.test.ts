import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pickHostEnv } from '../helpers/host-env.ts';
import { test } from 'node:test';
import { openDatabase } from '../../src/db/index.ts';
import {
  acquireDatabaseWriterLock,
  canonicalDatabasePath,
  DatabaseWriterLockError,
  HardlinkedDatabaseError,
} from '../../src/db/writer-lock.ts';

const openDatabaseUrl = pathToFileURL(join(import.meta.dirname, '../../src/db/index.ts')).href;
const openChildScript = `
  import { openDatabase } from ${JSON.stringify(openDatabaseUrl)};
  const db = openDatabase(process.argv[1]);
  const row = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get();
  console.log('migrations=' + row.count);
  db.close();
`;

function runOpenChild(databasePath: string) {
  return spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '-e', openChildScript, databasePath],
    {
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...pickHostEnv(), OPENCODE_PILOT_ENABLED: 'false', NODE_ENV: 'test' },
    },
  );
}

test('database writer lock uses the canonical path for relative and symlink aliases', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-writer-lock-'));
  const stateDirectory = join(directory, 'state');
  mkdirSync(stateDirectory);
  const aliasDirectory = join(directory, 'alias-state');
  symlinkSync(stateDirectory, aliasDirectory, 'dir');
  const realPath = join(stateDirectory, 'gateway.sqlite');
  const aliasDirectoryPath = join(aliasDirectory, 'gateway.sqlite');
  const relativePath = relative(process.cwd(), realPath);
  const canonicalPath = join(realpathSync(stateDirectory), 'gateway.sqlite');
  try {
    assert.equal(canonicalDatabasePath(realPath), canonicalPath);
    assert.equal(canonicalDatabasePath(aliasDirectoryPath), canonicalPath);
    assert.equal(canonicalDatabasePath(relativePath), canonicalPath);

    const lease = acquireDatabaseWriterLock(relativePath);
    assert.equal(lease.canonicalPath, canonicalPath);
    assert.throws(() => acquireDatabaseWriterLock(aliasDirectoryPath), DatabaseWriterLockError);
    lease.release();
    lease.release();

    const db = openDatabase(realPath);
    try {
      const fileAliasPath = join(directory, 'file-alias.sqlite');
      symlinkSync(realPath, fileAliasPath);
      assert.equal(canonicalDatabasePath(fileAliasPath), canonicalPath);
      assert.throws(() => acquireDatabaseWriterLock(fileAliasPath), DatabaseWriterLockError);
    } finally {
      db.close();
    }
    const reacquired = acquireDatabaseWriterLock(aliasDirectoryPath);
    reacquired.release();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const memoryLease = acquireDatabaseWriterLock(':memory:');
  assert.equal(memoryLease.path, ':memory:');
  assert.equal(memoryLease.canonicalPath, ':memory:');
  memoryLease.release();
});

test('all gateway writers, including pilot-disabled processes, lock before opening or migrating a database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-writer-process-'));
  const databasePath = join(directory, 'state', 'gateway.sqlite');
  const aliasPath = join(directory, 'alias.sqlite');
  try {
    const lease = acquireDatabaseWriterLock(databasePath);
    const blockedBeforeMigration = runOpenChild(databasePath);
    assert.notEqual(blockedBeforeMigration.status, 0);
    assert.match(blockedBeforeMigration.stderr, /cooperative single-writer sidecar lock|Another Family Gateway process/);
    assert.equal(existsSync(databasePath), false, 'blocked process must not create or migrate the database');
    lease.release();

    const first = runOpenChild(databasePath);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /migrations=[1-9]\d*/);

    const holder = openDatabase(databasePath);
    try {
      symlinkSync(databasePath, aliasPath);
      const blockedDisabledPilot = runOpenChild(aliasPath);
      assert.notEqual(blockedDisabledPilot.status, 0, 'pilot-disabled process must also be refused');
      assert.match(blockedDisabledPilot.stderr, /cooperative single-writer sidecar lock|Another Family Gateway process/);
    } finally {
      holder.close();
    }

    const afterRelease = runOpenChild(aliasPath);
    assert.equal(afterRelease.status, 0, afterRelease.stderr);
    assert.match(afterRelease.stdout, /migrations=[1-9]\d*/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('pilot-enabled database opening rejects existing hardlinked database and sidecar files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-hardlink-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const hardlinkPath = join(directory, 'gateway-hardlink.sqlite');
  try {
    const initial = openDatabase(databasePath);
    initial.close();
    linkSync(databasePath, hardlinkPath);
    assert.equal(statSync(databasePath).nlink, 2);
    assert.throws(
      () => openDatabase(databasePath, { rejectHardlinkedFiles: true }),
      HardlinkedDatabaseError,
    );
    const allowedWhenPilotDisabled = openDatabase(databasePath);
    allowedWhenPilotDisabled.close();

    const sidecarDatabasePath = join(directory, 'sidecar.sqlite');
    const sidecarWalPath = `${sidecarDatabasePath}-wal`;
    const sidecarWalAlias = join(directory, 'wal-alias');
    writeFileSync(sidecarDatabasePath, '');
    writeFileSync(sidecarWalPath, '');
    linkSync(sidecarWalPath, sidecarWalAlias);
    assert.throws(
      () => openDatabase(sidecarDatabasePath, { rejectHardlinkedFiles: true }),
      HardlinkedDatabaseError,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
