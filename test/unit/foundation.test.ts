import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { flushPendingWalTruncation, openDatabase, tryTruncateWal } from '../../src/db/index.ts';
import { decryptSecret, encryptSecret, maskSecret, safeEqual, sha256Hex } from '../../src/lib/crypto.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock, weekWindow } from '../../src/lib/time.ts';

test('secrets round-trip and reject tampering or a wrong key', () => {
  const key = Buffer.alloc(32, 1);
  const secret = encryptSecret('sk-or-v1-example-key', key);
  assert.notEqual(secret.ciphertext, 'sk-or-v1-example-key');
  assert.equal(decryptSecret(secret, key), 'sk-or-v1-example-key');

  assert.throws(() => decryptSecret(secret, Buffer.alloc(32, 2)));
  const tampered = { ...secret, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptSecret(tampered, key));
});

test('token helpers hash deterministically and compare safely', () => {
  assert.equal(sha256Hex('abc'), sha256Hex('abc'));
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'));
  assert.equal(safeEqual('token', 'token'), true);
  assert.equal(safeEqual('token', 'tokeN'), false);
  assert.equal(safeEqual('short', 'longer'), false);
  assert.equal(maskSecret('sk-or-v1-1234567890'), 'sk-o…7890');
});

test('weekly usage windows run Monday to Monday in UTC', () => {
  const sunday = weekWindow(new Date('2026-12-20T23:59:59Z'));
  assert.deepEqual(sunday, { start: '2026-12-14T00:00:00.000Z', end: '2026-12-21T00:00:00.000Z' });

  const monday = weekWindow(new Date('2026-12-21T00:00:00Z'));
  assert.deepEqual(monday, { start: '2026-12-21T00:00:00.000Z', end: '2026-12-28T00:00:00.000Z' });
});

test('rate limiter rejects over-limit traffic and recovers after the window', () => {
  const clock = new ManualClock('2026-12-20T10:00:00Z');
  const limiter = new RateLimiter(clock);
  assert.equal(limiter.consume('k', 2, 60_000).allowed, true);
  assert.equal(limiter.consume('k', 2, 60_000).allowed, true);
  const blocked = limiter.consume('k', 2, 60_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(limiter.consume('other', 2, 60_000).allowed, true);
  clock.advanceMs(61_000);
  assert.equal(limiter.consume('k', 2, 60_000).allowed, true);
});

test('WAL truncation reports contention and flushes after the reader releases', () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-wal-'));
  const path = join(directory, 'gateway.sqlite');
  const db = openDatabase(path);
  try {
    const marker = 'CIPHERTEXTMARKER1234567890';
    db.prepare(
      "INSERT INTO users (id, oidc_issuer, oidc_subject, email, name, created_at) VALUES ('u1','i','s','e','n','t')",
    ).run();
    db.prepare(
      `INSERT INTO provider_connections (id, user_id, provider, label, credential_ciphertext, credential_iv,
        credential_tag, credential_hint, sharing_capability, tracking_capability, created_at)
       VALUES ('c1', 'u1', 'openrouter', 'label', ?, 'iv', 'tag', 'hint', 'unsupported', 'supported', 't')`,
    ).run(marker);
    db.prepare(
      "UPDATE provider_connections SET credential_ciphertext = '', credential_iv = '', credential_tag = '' WHERE id = 'c1'",
    ).run();

    const reader = new DatabaseSync(path, { readOnly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) AS n FROM provider_connections').get();
    assert.equal(tryTruncateWal(db), false, 'a read transaction blocks WAL truncation');
    assert.ok(readFileSync(`${path}-wal`).includes(Buffer.from(marker)));
    reader.exec('COMMIT');
    reader.close();

    flushPendingWalTruncation(db);
    assert.equal(readFileSync(`${path}-wal`).includes(Buffer.from(marker)), false);
    assert.equal(tryTruncateWal(db), true);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('database migrations create the expected tables', () => {
  const db = openDatabase(':memory:');
  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
  ).map((row) => row.name);
  for (const expected of [
    'users',
    'sessions',
    'groups',
    'memberships',
    'invitations',
    'provider_connections',
    'gateway_allowances',
    'requests',
    'shares',
    'gateway_credentials',
    'usage_events',
    'notifications',
    'audit_events',
  ]) {
    assert.ok(tables.includes(expected), `missing table ${expected}`);
  }
  db.close();
});
