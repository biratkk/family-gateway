import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import {
  createTestAdminClient,
  getLoopbackTestDatabaseUrl,
  parseLoopbackTestDatabaseUrl,
  type TestDatabaseConnection,
} from '../helpers/test-database.ts';import { startMockOidcProvider } from '../helpers/mock-oidc.ts';
import { startMockUpstream } from '../helpers/mock-upstream.ts';
import {
  BrowserSession,
  createHarness,
  devSignIn,
  makeTestConfig,
  type TestHarness,
} from '../helpers/test-app.ts';
import { decryptSecret } from '../../src/lib/crypto.ts';
import { ManualClock } from '../../src/lib/time.ts';
import { migrateDatabase, openAppDatabase } from '../../src/db/open-database.ts';
import type { PostgresDatabaseConfig } from '../../src/db/app-db.ts';
import { upsertOidcUser } from '../../src/auth/users.ts';
import { createGroup } from '../../src/domain/groups.ts';

const TEST_DATABASE_URL = getLoopbackTestDatabaseUrl() ?? undefined;
const TEST_DATABASE_CONNECTION: TestDatabaseConnection | null = TEST_DATABASE_URL
  ? parseLoopbackTestDatabaseUrl(TEST_DATABASE_URL)
  : null;
const skip = TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL is not set';

function uniqueName(prefix: string): string {
  return `${prefix}_${randomBytes(5).toString('hex')}`;
}

function postgresDatabase(config: ReturnType<typeof makeTestConfig>): PostgresDatabaseConfig {
  if (config.database.driver !== 'postgres') throw new Error('expected PostgreSQL config');
  return config.database;
}

function directConfig(): PostgresDatabaseConfig {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set.');
  return postgresDatabase(
    makeTestConfig({
      DATABASE_URL: TEST_DATABASE_URL,
      DATABASE_SSL_MODE: 'disable',
      DATABASE_POOL_MAX: '10',
      DATABASE_CONNECT_TIMEOUT_MS: '5000',
    }),
  );
}

async function withAdmin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  if (!TEST_DATABASE_CONNECTION) throw new Error('TEST_DATABASE_URL is not set.');
  const client = createTestAdminClient(TEST_DATABASE_CONNECTION);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function dropSchema(schema: string): Promise<void> {
  await withAdmin(async (client) => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  });
}

async function startGoogleSignIn(
  harness: TestHarness,
  browser: BrowserSession,
  returnTo = '/app',
): Promise<{ start: Awaited<ReturnType<BrowserSession['request']>>; result: Awaited<ReturnType<BrowserSession['request']>> }> {
  const start = await browser.request({ method: 'GET', url: `/auth/google?returnTo=${encodeURIComponent(returnTo)}` });
  assert.equal(start.statusCode, 302);
  const authorizeUrl = start.headers.location as string;
  const providerResponse = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(providerResponse.status, 302);
  const callbackUrl = new URL(providerResponse.headers.get('location') as string);
  const result = await browser.request({ method: 'GET', url: `${callbackUrl.pathname}${callbackUrl.search}` });
  return { start, result };
}

test('PostgreSQL persists Google sign-in, groups, provider refresh choices, and disconnect across restart', { skip }, async () => {
  const oidc = await startMockOidcProvider();
  const upstream = await startMockUpstream();
  const schema = uniqueName('fg_persist');
  const env = { OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter` };
  const API_KEY = 'sk-or-v1-postgres-persistence-key-123456';
  let first: TestHarness | undefined;
  let second: TestHarness | undefined;
  try {
    first = await createHarness({ oidc, backend: 'postgres', schema, env });
    oidc.user = { sub: 'google-sub-pg-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
    const browser = new BrowserSession(first.app);
    const signIn = await startGoogleSignIn(first, browser);
    assert.equal(signIn.result.headers.location, '/app');
    const session = await browser.refreshSession();
    assert.equal(session.authenticated, true);
    const userId = session.user!.id;

    const groupResponse = await browser.request({
      method: 'POST',
      url: '/api/groups',
      payload: { name: 'Postgres House' },
      csrf: true,
    });
    assert.equal(groupResponse.statusCode, 201, groupResponse.body);
    const groupId = (groupResponse.json() as { group: { id: string } }).group.id;

    const connected = await browser.request({
      method: 'POST',
      url: '/api/providers/connections',
      payload: { provider: 'openrouter', apiKey: API_KEY, label: 'Postgres key' },
      csrf: true,
    });
    assert.equal(connected.statusCode, 201, connected.body);
    const connectionId = (connected.json() as { connection: { id: string } }).connection.id;
    const atRest = await first.db.get<{
      credential_ciphertext: string;
      credential_iv: string;
      credential_tag: string;
    }>(
      'SELECT credential_ciphertext, credential_iv, credential_tag FROM provider_connections WHERE id = ?',
      [connectionId],
    );
    assert.ok(atRest);
    assert.ok(!atRest.credential_ciphertext.includes(API_KEY));
    assert.equal(
      decryptSecret(
        { ciphertext: atRest.credential_ciphertext, iv: atRest.credential_iv, tag: atRest.credential_tag },
        first.ctx.config.encryptionKey,
      ),
      API_KEY,
    );

    upstream.openRouter = () => ({
      status: 200,
      body: { data: { label: 'Postgres key', limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' } },
    });
    const refreshed = await browser.request({
      method: 'POST',
      url: `/api/providers/connections/${connectionId}/refresh`,
      csrf: true,
    });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    assert.equal((refreshed.json() as { connection: { usage: { limitUnits: number } } }).connection.usage.limitUnits, 30_000_000);

    const sessionCookie = new Map(browser.cookies);
    await first.close();
    first = undefined;

    second = await createHarness({ oidc, backend: 'postgres', schema, env });
    const carried = new BrowserSession(second.app);
    carried.cookies = sessionCookie;
    const carriedSession = await carried.refreshSession();
    assert.equal(carriedSession.authenticated, true);
    assert.equal(carriedSession.user!.id, userId);

    const groups = await carried.request({ method: 'GET', url: '/api/groups' });
    assert.ok((groups.json() as { groups: Array<{ id: string }> }).groups.some((group) => group.id === groupId));
    const providers = await carried.request({ method: 'GET', url: '/api/providers' });
    const stored = (providers.json() as { connections: Array<{ id: string; status: string; usage: { limitUnits: number } }> })
      .connections.find((connection) => connection.id === connectionId);
    assert.equal(stored?.status, 'active');
    assert.equal(stored?.usage.limitUnits, 30_000_000);

    const disconnected = await carried.request({
      method: 'POST',
      url: `/api/providers/connections/${connectionId}/disconnect`,
      csrf: true,
    });
    assert.equal(disconnected.statusCode, 200, disconnected.body);
    const wiped = await second.db.get<{
      status: string;
      credential_ciphertext: string;
      credential_iv: string;
      credential_tag: string;
    }>(
      'SELECT status, credential_ciphertext, credential_iv, credential_tag FROM provider_connections WHERE id = ?',
      [connectionId],
    );
    assert.deepEqual(wiped, {
      status: 'revoked',
      credential_ciphertext: '',
      credential_iv: '',
      credential_tag: '',
    });

    const signOut = await carried.request({ method: 'POST', url: '/api/auth/signout', payload: {}, csrf: true });
    assert.equal(signOut.statusCode, 200, signOut.body);
    assert.equal((await carried.refreshSession()).authenticated, false);

    const again = new BrowserSession(second.app);
    const repeat = await startGoogleSignIn(second, again);
    assert.equal(repeat.result.headers.location, '/app');
    const repeatSession = await again.refreshSession();
    assert.equal(repeatSession.user!.id, userId, 'same Google subject reuses the PostgreSQL account');

    await second.close();
    second = undefined;
  } finally {
    await first?.close();
    await second?.close();
    await oidc.close();
    await upstream.close();
    await dropSchema(schema);
  }
});

test('PostgreSQL serializes concurrent OIDC state consumption and invitation acceptance', { skip }, async () => {
  const oidc = await startMockOidcProvider();
  const oidcSchema = uniqueName('fg_race_oidc');
  let oidcHarness: TestHarness | undefined;
  try {
    oidcHarness = await createHarness({ oidc, backend: 'postgres', schema: oidcSchema });
    oidc.user = { sub: 'google-sub-pg-race', email: 'race@example.test', email_verified: true, name: 'Race Tester' };
    const start = await oidcHarness.app.inject({ method: 'GET', url: '/auth/google?returnTo=/app' });
    const authorizeUrl = start.headers.location as string;
    const providerResponse = await fetch(authorizeUrl, { redirect: 'manual' });
    const callbackUrl = new URL(providerResponse.headers.get('location') as string);
    const callbackPath = `${callbackUrl.pathname}${callbackUrl.search}`;
    const beforeTokens = oidc.tokenRequests;

    const first = new BrowserSession(oidcHarness.app);
    const second = new BrowserSession(oidcHarness.app);
    first.absorb(start);
    second.absorb(start);
    const [a, b] = await Promise.all([
      first.request({ method: 'GET', url: callbackPath }),
      second.request({ method: 'GET', url: callbackPath }),
    ]);
    const locations = [a.headers.location, b.headers.location].sort();
    assert.deepEqual(locations, ['/app', '/signin?error=state']);
    assert.equal(oidc.tokenRequests - beforeTokens, 1, 'only one callback may exchange the code');
    const userCount = await oidcHarness.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM users WHERE oidc_subject = 'google-sub-pg-race'",
    );
    assert.equal(userCount?.n, 1);
    const sessionCount = await oidcHarness.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions');
    assert.equal(sessionCount?.n, 1);
    const replay = await new BrowserSession(oidcHarness.app).request({ method: 'GET', url: callbackPath });
    assert.equal(replay.headers.location, '/signin?error=state');
  } finally {
    await oidcHarness?.close();
    await oidc.close();
    await dropSchema(oidcSchema);
  }

  const inviteSchema = uniqueName('fg_race_invite');
  let inviteHarness: TestHarness | undefined;
  try {
    inviteHarness = await createHarness({ backend: 'postgres', schema: inviteSchema, env: { AUTH_DEV_MODE: 'true' } });
    const owner = await devSignIn(inviteHarness.app, 'owner@example.test', 'Owner');
    const invitee = await devSignIn(inviteHarness.app, 'invitee@example.test', 'Invitee');
    const groupResponse = await owner.request({
      method: 'POST',
      url: '/api/groups',
      payload: { name: 'Race House' },
      csrf: true,
    });
    const groupId = (groupResponse.json() as { group: { id: string } }).group.id;
    const invitationResponse = await owner.request({
      method: 'POST',
      url: `/api/groups/${groupId}/invitations`,
      payload: { email: 'invitee@example.test' },
      csrf: true,
    });
    const token = (invitationResponse.json() as { invitation: { token: string } }).invitation.token;
    const attempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        invitee.request({ method: 'POST', url: `/api/invitations/${token}/accept`, payload: {}, csrf: true }),
      ),
    );
    const statuses = attempts.map((response) => response.statusCode).sort();
    assert.deepEqual(statuses, [200, 409, 409, 409]);
    for (const response of attempts.filter((attempt) => attempt.statusCode === 409)) {
      assert.equal((response.json() as { error: { code: string } }).error.code, 'invitation_used');
    }
    const membershipCount = await inviteHarness.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM memberships WHERE group_id = ?',
      [groupId],
    );
    assert.equal(membershipCount?.n, 2, 'owner plus exactly one invitee membership');
    const accepted = await inviteHarness.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM invitations WHERE group_id = ? AND accepted_at IS NOT NULL',
      [groupId],
    );
    assert.equal(accepted?.n, 1);
  } finally {
    await inviteHarness?.close();
    await dropSchema(inviteSchema);
  }
});

test('PostgreSQL serializes membership removal against a pending request decision', { skip }, async () => {
  const upstream = await startMockUpstream();
  const schema = uniqueName('fg_race_remove');
  let harness: TestHarness | undefined;
  try {
    harness = await createHarness({
      backend: 'postgres',
      schema,
      env: {
        AUTH_DEV_MODE: 'true',
        OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      },
    });
    const activeHarness = harness;
    const owner = await devSignIn(activeHarness.app, 'owner@example.test', 'Owner');
    const ownerId = (await owner.refreshSession()).user!.id;
    const connected = await owner.request({
      method: 'POST',
      url: '/api/providers/connections',
      payload: { provider: 'openrouter', apiKey: 'sk-or-v1-removal-race-key-123456' },
      csrf: true,
    });
    assert.equal(connected.statusCode, 201, connected.body);
    const connectionId = (connected.json() as { connection: { id: string } }).connection.id;

    for (let index = 0; index < 3; index += 1) {
      const email = `member${index}@example.test`;
      const member = await devSignIn(activeHarness.app, email, `Member ${index}`);
      const memberId = (await member.refreshSession()).user!.id;
      const created = await owner.request({
        method: 'POST',
        url: '/api/groups',
        payload: { name: `Removal Race ${index}` },
        csrf: true,
      });
      const groupId = (created.json() as { group: { id: string } }).group.id;
      const invitation = await owner.request({
        method: 'POST',
        url: `/api/groups/${groupId}/invitations`,
        payload: { email },
        csrf: true,
      });
      const token = (invitation.json() as { invitation: { token: string } }).invitation.token;
      assert.equal((await member.request({ method: 'POST', url: `/api/invitations/${token}/accept`, payload: {}, csrf: true })).statusCode, 200);
      const requestId = `req_race_${index}_${randomBytes(4).toString('hex')}`;
      const now = activeHarness.clock.now().toISOString();
      await activeHarness.db.run(
        `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
          total_allowance_units, requested_units, window_start, window_end, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'openrouter', 10, 1000000, 100000, '2026-12-14T00:00:00.000Z', '2026-12-21T00:00:00.000Z', 'pending', ?)`,
        [requestId, groupId, memberId, ownerId, connectionId, now],
      );

      const [decline, remove] = await Promise.all([
        owner.request({
          method: 'POST',
          url: `/api/groups/${groupId}/requests/${requestId}/decline`,
          payload: {},
          csrf: true,
        }),
        owner.request({
          method: 'POST',
          url: `/api/groups/${groupId}/members/${memberId}/remove`,
          payload: {},
          csrf: true,
        }),
      ]);
      assert.equal(remove.statusCode, 200, remove.body);
      assert.ok([200, 409].includes(decline.statusCode), decline.body);
      if (decline.statusCode === 409) {
        assert.equal((decline.json() as { error: { code: string } }).error.code, 'request_not_pending');
      }
      const row = await activeHarness.db.get<{ status: string; decided_by: string | null }>(
        'SELECT status, decided_by FROM requests WHERE id = ?',
        [requestId],
      );
      assert.ok(row);
      assert.notEqual(row.status, 'pending');
      if (row.status === 'declined') assert.equal(row.decided_by, ownerId);
      if (row.status === 'canceled') assert.equal(row.decided_by, null);
      const membership = await activeHarness.db.get<{ ok: number }>('SELECT 1 AS ok FROM memberships WHERE group_id = ? AND user_id = ?', [
        groupId,
        memberId,
      ]);
      assert.equal(membership, undefined);
    }
  } finally {
    await harness?.close();
    await upstream.close();
    await dropSchema(schema);
  }
});

test('PostgreSQL migration locking serializes concurrent migrators and readiness rejects schema mismatches', { skip }, async () => {
  const schema = uniqueName('fg_migrate');
  await withAdmin(async (client) => {
    await client.query(`CREATE SCHEMA "${schema}"`);
  });
  try {
    const config = directConfig();
    await Promise.all(Array.from({ length: 4 }, () => migrateDatabase(config, { schema })));
    const verified = await openAppDatabase(config, { schema });
    await verified.close();
    const versions = await withAdmin(async (client) => {
      await client.query(`SET search_path TO "${schema}"`);
      const result = await client.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
      return result.rows.map((row) => row.version);
    });
    assert.deepEqual(versions, [1, 2, 3]);

    await withAdmin(async (client) => {
      await client.query(`SET search_path TO "${schema}"`);
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES (99, $1)', [new Date().toISOString()]);
    });
    await assert.rejects(openAppDatabase(config, { schema }), /schema version 99 is not supported/);
    await assert.rejects(migrateDatabase(config, { schema }), /schema version 99 is not supported/);
    await withAdmin(async (client) => {
      await client.query(`SET search_path TO "${schema}"`);
      await client.query('DELETE FROM schema_migrations WHERE version = 99');
      await client.query('DELETE FROM schema_migrations WHERE version = 2');
    });
    await assert.rejects(openAppDatabase(config, { schema }), /gap at version 2/);
    await assert.rejects(migrateDatabase(config, { schema }), /gap at version 2/);
    await withAdmin(async (client) => {
      await client.query(`SET search_path TO "${schema}"`);
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES (2, $1)', [new Date().toISOString()]);
      await client.query('DELETE FROM schema_migrations WHERE version = 3');
    });
    await assert.rejects(openAppDatabase(config, { schema }), /missing migrations 3/);
  } finally {
    await dropSchema(schema);
  }

  const contractSchema = uniqueName('fg_schema_contract');
  const otherSchema = uniqueName('fg_schema_other');
  await withAdmin(async (client) => {
    await client.query(`CREATE SCHEMA "${contractSchema}"`);
    await client.query(`CREATE SCHEMA "${otherSchema}"`);
  });
  try {
    await migrateDatabase(directConfig(), { schema: contractSchema });
    const config = directConfig();
    const assertUnsupported = async (pattern: RegExp) => {
      await assert.rejects(openAppDatabase(config, { schema: contractSchema }), pattern);
    };

    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".users RENAME COLUMN name TO display_name`);
    });
    await assertUnsupported(/does not match the supported schema.*users\.name \(missing\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".users RENAME COLUMN display_name TO name`);
      await client.query(`ALTER TABLE "${contractSchema}".users ALTER COLUMN email TYPE integer USING 0`);
    });
    await assertUnsupported(/users\.email \(expected type text, found integer\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".users ALTER COLUMN email TYPE text USING email::text`);
      await client.query(`ALTER TABLE "${contractSchema}".users ALTER COLUMN email DROP NOT NULL`);
    });
    await assertUnsupported(/users\.email \(expected NOT NULL, found nullable\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".users ALTER COLUMN email SET NOT NULL`);
      await client.query(`ALTER TABLE "${contractSchema}".provider_connections DROP CONSTRAINT provider_connections_status_check`);
    });
    await assertUnsupported(/unsupported or missing constraints: provider_connections \(check constraints/);
    await withAdmin(async (client) => {
      await client.query(
        `ALTER TABLE "${contractSchema}".provider_connections ADD CONSTRAINT provider_connections_status_check CHECK (status IN ('active', 'revoked'))`,
      );
      await client.query(`ALTER TABLE "${contractSchema}".invitations DROP CONSTRAINT invitations_token_hash_key`);
    });
    await assertUnsupported(/missing unique constraint invitations\(token_hash\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".invitations ADD UNIQUE (token_hash)`);
      await client.query(`ALTER TABLE "${contractSchema}".sessions DROP CONSTRAINT sessions_pkey`);
    });
    await assertUnsupported(/sessions \(primary key expected \(id\), found none\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".sessions ADD PRIMARY KEY (id)`);
      await client.query(`ALTER TABLE "${contractSchema}".requests DROP CONSTRAINT requests_group_id_fkey`);
    });
    await assertUnsupported(/missing foreign key requests\(group_id\)->groups\(id\):cascade/);
    await withAdmin(async (client) => {
      await client.query(
        `ALTER TABLE "${contractSchema}".requests ADD CONSTRAINT requests_group_id_fkey FOREIGN KEY (group_id) REFERENCES "${contractSchema}".groups(id) ON DELETE CASCADE`,
      );
      await client.query(`DROP INDEX "${contractSchema}".requests_one_pending`);
    });
    await assertUnsupported(/missing index requests_one_pending/);
    await withAdmin(async (client) => {
      await client.query(
        `CREATE INDEX requests_one_pending ON "${contractSchema}".requests (group_id, requester_id, recipient_id, provider, window_start) WHERE status = 'pending'`,
      );
    });
    await assertUnsupported(/requests_one_pending \(expected unique=true, found false\)/);
    await withAdmin(async (client) => {
      await client.query(`DROP INDEX "${contractSchema}".requests_one_pending`);
      await client.query(
        `CREATE UNIQUE INDEX requests_one_pending ON "${contractSchema}".requests (group_id, requester_id, recipient_id, provider, created_at) WHERE status = 'pending'`,
      );
    });
    await assertUnsupported(/requests_one_pending \(expected key columns \(group_id, requester_id, recipient_id, provider, window_start\)/);
    await withAdmin(async (client) => {
      await client.query(`DROP INDEX "${contractSchema}".requests_one_pending`);
      await client.query(
        `CREATE UNIQUE INDEX requests_one_pending ON "${contractSchema}".requests (group_id, requester_id, recipient_id, provider, window_start) WHERE status IN ('pending', 'approved')`,
      );
    });
    await assertUnsupported(/requests_one_pending \(expected predicate \(status='pending'\), found/);
    await withAdmin(async (client) => {
      await client.query(`DROP INDEX "${contractSchema}".requests_one_pending`);
      await client.query(
        `CREATE UNIQUE INDEX requests_one_pending ON "${contractSchema}".requests (group_id, requester_id, recipient_id, provider, window_start) WHERE status = 'pending'`,
      );
      await client.query(`DROP INDEX "${contractSchema}".sessions_user_idx`);
      await client.query(`CREATE INDEX sessions_user_idx ON "${contractSchema}".sessions (created_at)`);
    });
    await assertUnsupported(/sessions_user_idx \(expected key columns \(user_id\), found \(created_at\)\)/);
    await withAdmin(async (client) => {
      await client.query(`DROP INDEX "${contractSchema}".sessions_user_idx`);
      await client.query(`CREATE INDEX sessions_user_idx ON "${contractSchema}".sessions (user_id)`);
      await client.query(`DROP INDEX "${contractSchema}".requests_one_pending`);
      await client.query(
        `CREATE UNIQUE INDEX requests_one_pending ON "${contractSchema}".requests (group_id, requester_id, recipient_id, provider, window_start) WHERE status = 'pending'`,
      );
      await client.query(
        `UPDATE pg_index SET indisvalid = false WHERE indexrelid = format('%I.%I', $1::text, 'requests_one_pending')::regclass`,
        [contractSchema],
      );
    });
    await assertUnsupported(/requests_one_pending \(index is not valid\/ready\/live\)/);
    await withAdmin(async (client) => {
      await client.query(
        `UPDATE pg_index SET indisvalid = true WHERE indexrelid = format('%I.%I', $1::text, 'requests_one_pending')::regclass`,
        [contractSchema],
      );
      await client.query(`ALTER TABLE "${contractSchema}".users ADD COLUMN "constructor" text`);
      await client.query(`ALTER TABLE "${contractSchema}".users ADD COLUMN "toString" text`);
    });
    await assertUnsupported(/users\.constructor \(unexpected column\).*users\.toString \(unexpected column\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".users DROP COLUMN "constructor"`);
      await client.query(`ALTER TABLE "${contractSchema}".users DROP COLUMN "toString"`);
      await client.query(`ALTER TABLE "${contractSchema}".shares DROP CONSTRAINT shares_granted_units_check`);
      await client.query(
        `ALTER TABLE "${contractSchema}".shares ADD CONSTRAINT shares_granted_units_check CHECK (granted_units > 0) NOT VALID`,
      );
    });
    await assertUnsupported(/shares \(check constraint shares_granted_units_check is NOT VALID\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".shares DROP CONSTRAINT shares_granted_units_check`);
      await client.query(
        `ALTER TABLE "${contractSchema}".shares ADD CONSTRAINT shares_granted_units_check CHECK (granted_units > 0)`,
      );
      await client.query(`ALTER TABLE "${contractSchema}".invitations DROP CONSTRAINT invitations_token_hash_key`);
      await client.query(
        `ALTER TABLE "${contractSchema}".invitations ADD CONSTRAINT invitations_token_hash_key UNIQUE (token_hash) DEFERRABLE INITIALLY DEFERRED`,
      );
    });
    await assertUnsupported(/invitations \(unique constraint invitations_token_hash_key must be non-deferrable and initially immediate\)/);
    await withAdmin(async (client) => {
      await client.query(`ALTER TABLE "${contractSchema}".invitations DROP CONSTRAINT invitations_token_hash_key`);
      await client.query(`ALTER TABLE "${contractSchema}".invitations ADD CONSTRAINT invitations_token_hash_key UNIQUE (token_hash)`);
      await client.query(`CREATE TABLE "${otherSchema}".groups (id TEXT PRIMARY KEY)`);
      await client.query(`ALTER TABLE "${contractSchema}".requests DROP CONSTRAINT requests_group_id_fkey`);
      await client.query(
        `ALTER TABLE "${contractSchema}".requests ADD CONSTRAINT requests_group_id_fkey FOREIGN KEY (group_id) REFERENCES "${otherSchema}".groups(id) ON DELETE CASCADE`,
      );
    });
    await assertUnsupported(/requests \(foreign key .* references schema "fg_schema_other_[^"]*", expected "fg_schema_contract_[^"]*"\)/);
  } finally {
    await dropSchema(contractSchema);
    await dropSchema(otherSchema);
  }

  const failedSchema = uniqueName('fg_migrate_fail');
  await withAdmin(async (client) => {
    await client.query(`CREATE SCHEMA "${failedSchema}"`);
    await client.query(`SET search_path TO "${failedSchema}"`);
    await client.query('CREATE TABLE users (id TEXT PRIMARY KEY)');
  });
  try {
    await assert.rejects(migrateDatabase(directConfig(), { schema: failedSchema }));
    const applied = await withAdmin(async (client) => {
      await client.query(`SET search_path TO "${failedSchema}"`);
      const result = await client.query<{ n: number }>('SELECT COUNT(*) AS n FROM schema_migrations');
      return result.rows[0]!.n;
    });
    assert.equal(applied, 0, 'a failed migration transaction rolls back its history row');
  } finally {
    await dropSchema(failedSchema);
  }
});

test('PostgreSQL serving process uses runtime credentials only, requires separate migration, and enforces schema and grant contracts', { skip }, async () => {
  const schema = uniqueName('fg_role_schema');
  const missingSequenceSchema = uniqueName('fg_missing_sequence_grants');
  const missingTableSchema = uniqueName('fg_missing_table_grants');
  const role = uniqueName('fg_app_role');
  const password = 'fg_app_password_123';
  let databaseName = '';
  await withAdmin(async (client) => {
    const currentUserResult = await client.query<{ current_user: string }>('SELECT current_user');
    const databaseResult = await client.query<{ current_database: string }>('SELECT current_database()');
    const owner = currentUserResult.rows[0]!.current_user;
    const database = databaseResult.rows[0]!.current_database;
    databaseName = database;
    await client.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await client.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
    for (const targetSchema of [schema, missingSequenceSchema, missingTableSchema]) {
      await client.query(`CREATE SCHEMA "${targetSchema}"`);
      await client.query(`GRANT USAGE ON SCHEMA "${targetSchema}" TO "${role}"`);
    }
    for (const targetSchema of [schema, missingSequenceSchema]) {
      await client.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA "${targetSchema}" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${role}"`,
      );
    }
    for (const targetSchema of [schema, missingTableSchema]) {
      await client.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA "${targetSchema}" GRANT USAGE, SELECT ON SEQUENCES TO "${role}"`,
      );
    }
  });
  let db: Awaited<ReturnType<typeof openAppDatabase>> | undefined;
  try {
    const runtimeUrl = new URL(TEST_DATABASE_URL!);
    runtimeUrl.username = role;
    runtimeUrl.password = password;
    const { loadConfig } = await import('../../src/config.ts');
    const runtimeOnlyConfig = loadConfig({
      NODE_ENV: 'test',
      FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      DATABASE_URL: runtimeUrl.toString(),
      DATABASE_SSL_MODE: 'disable',
    });
    assert.equal(runtimeOnlyConfig.database.driver, 'postgres');
    const migrationConfig = loadConfig({
      NODE_ENV: 'test',
      FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      DATABASE_URL: runtimeUrl.toString(),
      DATABASE_MIGRATION_URL: TEST_DATABASE_URL!,
      DATABASE_SSL_MODE: 'disable',
    });
    const runtimeDatabase = postgresDatabase(runtimeOnlyConfig);
    const migrationDatabase = postgresDatabase(migrationConfig);

    await assert.rejects(
      openAppDatabase(migrationDatabase, { schema }),
      /not initialized/,
      'serving must not create schema objects or use migration credentials',
    );
    const tableCount = await withAdmin(async (client) => {
      const result = await client.query<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')",
        [schema],
      );
      return result.rows[0]!.n;
    });
    assert.equal(tableCount, 0, 'serving process must not run migrations');

    await assert.rejects(
      migrateDatabase(runtimeDatabase, { schema }),
      /permission denied|must be owner/,
      'migration command requires migration credentials',
    );
    await migrateDatabase(migrationDatabase, { schema });
    db = await openAppDatabase(migrationDatabase, { schema });
    const clock = new ManualClock('2026-12-16T12:00:00Z');
    const user = await upsertOidcUser(
      db,
      { issuer: 'https://accounts.google.com', subject: 'role-sub', email: 'role@example.test', name: 'Role User', avatarUrl: null },
      clock,
    );
    const group = await createGroup(db, user.id, 'Restricted Role Group', clock);
    assert.equal(group.name, 'Restricted Role Group');
    assert.equal(group.members.length, 1);
    await assert.rejects(db.run('CREATE TABLE should_be_denied (id INTEGER)'), /permission denied|must be owner/);
    await assert.rejects(db.run('DROP TABLE users'), /permission denied|must be owner/);

    await withAdmin(async (client) => {
      await client.query(`REVOKE USAGE ON SCHEMA "${schema}" FROM "${role}"`);
    });
    await assert.rejects(
      openAppDatabase(migrationDatabase, { schema }),
      new RegExp(`missing required grants: schema "${schema}" \\(USAGE\\)`),
      'missing schema USAGE must be reported as a missing grant rather than a schema resolution error',
    );
    await assert.rejects(
      migrateDatabase(migrationDatabase, { schema }),
      new RegExp(`missing required grants: schema "${schema}" \\(USAGE\\)`),
      'db:migrate must report missing schema USAGE as a missing grant',
    );
    await withAdmin(async (client) => {
      await client.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
      await client.query(`REVOKE UPDATE ON TABLE "${schema}".users FROM "${role}"`);
    });
    await assert.rejects(
      openAppDatabase(migrationDatabase, { schema }),
      /missing required grants.*users \(UPDATE\)/,
      'runtime role missing an existing table grant must fail closed',
    );
    await assert.rejects(
      migrateDatabase(migrationDatabase, { schema }),
      /missing required grants.*users \(UPDATE\)/,
      'db:migrate also verifies the runtime role contract after migrations',
    );

    await assert.rejects(
      migrateDatabase(migrationDatabase, { schema: missingSequenceSchema }),
      /missing required grants.*users_seq_seq \(USAGE\)/,
      'db:migrate must fail closed when default sequence privileges are missing',
    );
    await assert.rejects(
      openAppDatabase(migrationDatabase, { schema: missingSequenceSchema }),
      /missing required grants.*users_seq_seq \(USAGE\)/,
      'runtime role without sequence grants must fail closed',
    );

    await assert.rejects(
      migrateDatabase(migrationDatabase, { schema: missingTableSchema }),
      /missing required grants: schema_migrations \(SELECT\); users \(SELECT, INSERT, UPDATE, DELETE\)/,
      'entirely missing default table grants must be reported as missing grants by db:migrate',
    );
    await assert.rejects(
      openAppDatabase(migrationDatabase, { schema: missingTableSchema }),
      /missing required grants: schema_migrations \(SELECT\); users \(SELECT, INSERT, UPDATE, DELETE\)/,
      'entirely missing default table grants must be reported as missing grants, not schema mismatch',
    );
  } finally {
    await db?.close();
    await withAdmin(async (client) => {
      for (const targetSchema of [schema, missingSequenceSchema, missingTableSchema]) {
        await client.query(`DROP SCHEMA IF EXISTS "${targetSchema}" CASCADE`);
      }
      await client.query(`REVOKE ALL PRIVILEGES ON DATABASE "${databaseName}" FROM "${role}"`);
      await client.query(`DROP ROLE IF EXISTS "${role}"`);
    });
  }
});

test('PostgreSQL adapter enforces configured TLS and does not allow URL parameter downgrades', { skip }, async () => {
  const schema = uniqueName('fg_tls');
  await withAdmin(async (client) => {
    await client.query(`CREATE SCHEMA "${schema}"`);
  });
  try {
    await migrateDatabase(directConfig(), { schema });
    const requiredUrl = new URL(TEST_DATABASE_URL!);
    requiredUrl.searchParams.set('sslmode', 'require');
    const requiredConfig = postgresDatabase(makeTestConfig({ DATABASE_URL: requiredUrl.toString() }));
    assert.equal(requiredConfig.connection.sslMode, 'require');
    await assert.rejects(
      openAppDatabase(requiredConfig, { schema }),
      /does not support SSL|SSL/,
      'sslmode=require must not silently fall back to plaintext',
    );
    const verifiedUrl = new URL(TEST_DATABASE_URL!);
    verifiedUrl.searchParams.set('sslmode', 'verify-full');
    const verifiedConfig = postgresDatabase(makeTestConfig({ DATABASE_URL: verifiedUrl.toString() }));
    assert.equal(verifiedConfig.connection.sslMode, 'verify-full');
    await assert.rejects(
      openAppDatabase(verifiedConfig, { schema }),
      /does not support SSL|SSL/,
      'verify-full must enforce TLS',
    );
    const explicitDisable = postgresDatabase(
      makeTestConfig({ DATABASE_URL: requiredUrl.toString(), DATABASE_SSL_MODE: 'disable' }),
    );
    assert.equal(explicitDisable.connection.sslMode, 'disable');
    const db = await openAppDatabase(explicitDisable, { schema });
    await db.close();
  } finally {
    await dropSchema(schema);
  }
});

test('PostgreSQL keeps the OpenCode pilot disabled and fail-closed through the API', { skip }, async () => {
  const schema = uniqueName('fg_pilot_pg');
  let harness: TestHarness | undefined;
  try {
    harness = await createHarness({ backend: 'postgres', schema, env: { AUTH_DEV_MODE: 'true' } });
    const browser = await devSignIn(harness.app, 'pilot@example.test');
    const info = await browser.request({ method: 'GET', url: '/api/tools/opencode' });
    assert.equal(info.statusCode, 200, info.body);
    assert.equal((info.json() as { pilot: { enabled: boolean } }).pilot.enabled, false);
    const issue = await browser.request({
      method: 'POST',
      url: '/api/tools/opencode/credentials',
      payload: { connectionId: 'con_missing' },
      csrf: true,
    });
    assert.equal(issue.statusCode, 403);
    assert.equal((issue.json() as { error: { code: string } }).error.code, 'opencode_pilot_disabled');

    harness.ctx.config.opencodePilot = {
      enabled: true,
      tierAlias: 'standard',
      modelSlug: 'test-vendor/pilot-model',
      maxOutputTokens: 4096,
    };
    const forced = await browser.request({
      method: 'POST',
      url: '/api/tools/opencode/credentials',
      payload: { connectionId: 'con_missing' },
      csrf: true,
    });
    assert.equal(forced.statusCode, 403);
    assert.equal((forced.json() as { error: { code: string } }).error.code, 'opencode_pilot_disabled');
    const forcedInfo = await browser.request({ method: 'GET', url: '/api/tools/opencode' });
    assert.equal((forcedInfo.json() as { pilot: { enabled: boolean } }).pilot.enabled, false);
  } finally {
    await harness?.close();
    await dropSchema(schema);
  }
});
