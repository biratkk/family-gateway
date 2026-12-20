import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';
import { createHarness, devSignIn, type BrowserSession, type TestHarness } from '../helpers/test-app.ts';
import { getGroupForMember } from '../../src/domain/groups.ts';
import { recordAudit } from '../../src/domain/audit.ts';
import { calculateRequestedUnits } from '../../src/domain/requests.ts';
import type { ConnectionView } from '../../src/domain/connections.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';

let upstream: MockUpstream;
let harness: TestHarness;
let ada: BrowserSession;
let grace: BrowserSession;
let eve: BrowserSession;
let adaId: string;
let graceId: string;
let groupId: string;
let connectionId: string;

const WINDOW_START = '2026-12-14T00:00:00.000Z';
const WINDOW_END = '2026-12-21T00:00:00.000Z';

before(async () => {
  upstream = await startMockUpstream();
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Family key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  harness = await createHarness({
    env: {
      AUTH_DEV_MODE: 'true',
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
    },
  });
  ada = await devSignIn(harness.app, 'ada@example.test', 'Ada Lovelace');
  grace = await devSignIn(harness.app, 'grace@example.test', 'Grace Hopper');
  eve = await devSignIn(harness.app, 'eve@example.test', 'Eve Outsider');
  adaId = (await ada.refreshSession()).user!.id;
  graceId = (await grace.refreshSession()).user!.id;

  const created = await ada.request({ method: 'POST', url: '/api/groups', payload: { name: 'Sharing House' }, csrf: true });
  groupId = (created.json() as { group: { id: string } }).group.id;
  const invite = await ada.request({
    method: 'POST',
    url: `/api/groups/${groupId}/invitations`,
    payload: { email: 'grace@example.test' },
    csrf: true,
  });
  const token = (invite.json() as { invitation: { token: string } }).invitation.token;
  await grace.request({ method: 'POST', url: `/api/invitations/${token}/accept`, csrf: true });

  const connected = await ada.request({
    method: 'POST',
    url: '/api/providers/connections',
    payload: { provider: 'openrouter', apiKey: 'sk-or-v1-requests-test-key-123456' },
    csrf: true,
  });
  assert.equal(connected.statusCode, 201, connected.body);
  connectionId = (connected.json() as { connection: ConnectionView }).connection.id;
});

after(async () => {
  await harness.close();
  await upstream.close();
});

beforeEach(async () => {
  harness.ctx.rateLimiter = new RateLimiter(harness.clock);
  harness.clock.set('2026-12-16T12:00:00.000Z');
  await harness.db.run('DELETE FROM requests');
});

async function seedPendingRequest(
  message: string | null = null,
  requesterId = graceId,
  recipientId = adaId,
): Promise<string> {
  const id = `req_fixture_${Math.random().toString(36).slice(2)}`;
  await harness.db.run(
    `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
      total_allowance_units, requested_units, window_start, window_end, status, message, created_at)
     VALUES (?, ?, ?, ?, ?, 'openrouter', 50, 20000000, 10000000, ?, ?, 'pending', ?, ?)`,
    [id, groupId, requesterId, recipientId, connectionId, WINDOW_START, WINDOW_END, message, harness.clock.now().toISOString()],
  );
  return id;
}

test('requested amount is calculated from the total allowance, not the remaining balance', () => {
  assert.equal(calculateRequestedUnits(100_000_000, 50), 50_000_000);
  assert.equal(calculateRequestedUnits(33_333_333, 10), 3_333_333);
  assert.equal(calculateRequestedUnits(0, 50), 0);
  assert.equal(calculateRequestedUnits(100, 0), 0);
  assert.equal(calculateRequestedUnits(100, 101), 0);
});

test('requests stay blocked with the same provider-wide refusal whether a recipient is connected or not', async () => {
  const anthropicConnected = await ada.request({
    method: 'POST',
    url: '/api/providers/connections',
    payload: { provider: 'anthropic', apiKey: 'sk-ant-api03-requests-test-key-123456' },
    csrf: true,
  });
  assert.equal(anthropicConnected.statusCode, 201, anthropicConnected.body);

  const ask = (requester: BrowserSession, recipientId: string, provider: 'anthropic' | 'openrouter') =>
    requester.request({
      method: 'POST',
      url: `/api/groups/${groupId}/requests`,
      payload: { recipientId, provider, percent: 50 },
      csrf: true,
    });

  for (const provider of ['anthropic', 'openrouter'] as const) {
    const connected = await ask(grace, adaId, provider);
    assert.equal(connected.statusCode, 409, `${provider} connected recipient`);
    assert.equal((connected.json() as { error: { code: string } }).error.code, 'sharing_unsupported');

    const notConnected = await ask(ada, graceId, provider);
    assert.equal(notConnected.statusCode, 409, `${provider} unconnected recipient`);
    const connectedError = (connected.json() as { error: { code: string; message: string } }).error;
    const notConnectedError = (notConnected.json() as { error: { code: string; message: string } }).error;
    assert.deepEqual(notConnectedError, connectedError, `${provider} refusal must not reveal connection state`);
    assert.match(notConnectedError.message, /Family Gateway has no verified member-to-member allowance-sharing mechanism/);
    assert.match(notConnectedError.message, /no balance changed/);
    assert.equal(/has not been verified as supporting allowance sharing/.test(notConnectedError.message), false);
    assert.equal(/cannot be shared between accounts|does not offer delegated usage/.test(notConnectedError.message), false);
    assert.equal(/has not connected an active/.test(notConnectedError.message), false);
  }

  const listed = await grace.request({ method: 'GET', url: `/api/groups/${groupId}/requests` });
  assert.deepEqual(listed.json(), { requests: [] });
  const adaNotifications = (await ada.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string }>;
  };
  assert.ok(!adaNotifications.notifications.some((n) => n.kind === 'request.created'));
  const shares = (await harness.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM shares'))!;
  assert.equal(shares.n, 0);
});

test('request inputs are validated and outsiders cannot read or send requests', async () => {
  const outsiderRead = await eve.request({ method: 'GET', url: `/api/groups/${groupId}/requests` });
  assert.equal(outsiderRead.statusCode, 404);
  const outsiderSend = await eve.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests`,
    payload: { recipientId: adaId, provider: 'openrouter', percent: 50 },
    csrf: true,
  });
  assert.equal(outsiderSend.statusCode, 404);

  const cases: Array<{ payload: Record<string, unknown>; code: string; status: number }> = [
    { payload: { recipientId: graceId, provider: 'openrouter', percent: 50 }, code: 'self_request', status: 400 },
    { payload: { recipientId: adaId, provider: 'openrouter', percent: 0 }, code: 'invalid_input', status: 400 },
    { payload: { recipientId: adaId, provider: 'openrouter', percent: 101 }, code: 'invalid_input', status: 400 },
    { payload: { recipientId: adaId, provider: 'openrouter', percent: 12.5 }, code: 'invalid_input', status: 400 },
    { payload: { recipientId: adaId, provider: 'gemini', percent: 50 }, code: 'unknown_provider', status: 400 },
    { payload: { recipientId: 'usr_missing', provider: 'openrouter', percent: 50 }, code: 'not_found', status: 404 },
  ];
  for (const item of cases) {
    const response = await grace.request({
      method: 'POST',
      url: `/api/groups/${groupId}/requests`,
      payload: item.payload,
      csrf: true,
    });
    assert.equal(response.statusCode, item.status, JSON.stringify(item.payload));
    assert.equal((response.json() as { error: { code: string } }).error.code, item.code);
  }

  const noCsrf = await grace.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests`,
    payload: { recipientId: adaId, provider: 'openrouter', percent: 50 },
  });
  assert.equal(noCsrf.statusCode, 403);
});

test('the requester can cancel a pending request and the recipient is notified', async () => {
  const requestId = await seedPendingRequest('Could I borrow half?');
  const list = (await grace.request({ method: 'GET', url: `/api/groups/${groupId}/requests` })).json() as {
    requests: Array<{ id: string; status: string; requestedUnits: number; totalAllowanceUnits: number; percent: number; requesterName: string; recipientName: string; providerName: string }>;
  };
  const found = list.requests.find((r) => r.id === requestId)!;
  assert.equal(found.status, 'pending');
  assert.equal(found.percent, 50);
  assert.equal(found.requestedUnits, 10_000_000);
  assert.equal(found.totalAllowanceUnits, 20_000_000);
  assert.equal(found.requesterName, 'Grace Hopper');
  assert.equal(found.recipientName, 'Ada Lovelace');
  assert.equal(found.providerName, 'OpenRouter');

  const outsider = await eve.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/cancel`,
    csrf: true,
  });
  assert.equal(outsider.statusCode, 404);
  const wrongPerson = await ada.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/cancel`,
    csrf: true,
  });
  assert.equal(wrongPerson.statusCode, 403);

  const canceled = await grace.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/cancel`,
    csrf: true,
  });
  assert.equal(canceled.statusCode, 200, canceled.body);
  const body = (canceled.json() as { request: { status: string; decidedBy: string; decidedAt: string | null } }).request;
  assert.equal(body.status, 'canceled');
  assert.equal(body.decidedBy, graceId);
  assert.ok(body.decidedAt);

  const notifications = (await ada.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ id: string; kind: string }>;
  };
  assert.ok(notifications.notifications.some((n) => n.kind === 'request.canceled'));

  const again = await grace.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/cancel`,
    csrf: true,
  });
  assert.equal(again.statusCode, 409);
  assert.equal((again.json() as { error: { code: string } }).error.code, 'request_not_pending');

  const shares = (await harness.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM shares'))!;
  assert.equal(shares.n, 0, 'canceling never creates or changes a share');
});

test('only the recipient can decline and declining notifies the requester without a share', async () => {
  const requestId = await seedPendingRequest();
  const requesterTries = await grace.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/decline`,
    csrf: true,
  });
  assert.equal(requesterTries.statusCode, 403);

  const declined = await ada.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/decline`,
    csrf: true,
  });
  assert.equal(declined.statusCode, 200, declined.body);
  const body = (declined.json() as { request: { status: string; decidedBy: string; decidedAt: string | null } }).request;
  assert.equal(body.status, 'declined');
  assert.equal(body.decidedBy, adaId);
  assert.ok(body.decidedAt);

  const graceNotifications = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string }>;
  };
  assert.ok(graceNotifications.notifications.some((n) => n.kind === 'request.declined'));

  const again = await ada.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/decline`,
    csrf: true,
  });
  assert.equal(again.statusCode, 409);
  const shares = (await harness.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM shares'))!;
  assert.equal(shares.n, 0);
});

test('pending requests expire when their usage window ends and cannot then be canceled', async () => {
  const requestId = await seedPendingRequest();
  harness.clock.set('2026-12-21T00:00:01.000Z');

  const list = (await grace.request({ method: 'GET', url: `/api/groups/${groupId}/requests` })).json() as {
    requests: Array<{ id: string; status: string; expiredAt: string | null; decidedAt: string | null }>;
  };
  const expired = list.requests.find((r) => r.id === requestId)!;
  assert.equal(expired.status, 'expired');
  assert.equal(expired.expiredAt, '2026-12-21T00:00:01.000Z');
  assert.equal(expired.decidedAt, null);

  const graceNotifications = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string; title: string }>;
  };
  assert.ok(graceNotifications.notifications.some((n) => n.kind === 'request.expired' && /expired/.test(n.title)));

  const cancel = await grace.request({
    method: 'POST',
    url: `/api/groups/${groupId}/requests/${requestId}/cancel`,
    csrf: true,
  });
  assert.equal(cancel.statusCode, 409);
  assert.equal((cancel.json() as { error: { code: string } }).error.code, 'request_not_pending');

  const row = (await harness.db.get<{ status: string }>('SELECT status FROM requests WHERE id = ?', [requestId]))!;
  assert.equal(row.status, 'expired');
  const shares = (await harness.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM shares'))!;
  assert.equal(shares.n, 0);

  harness.clock.set('2026-12-16T12:00:00.000Z');
});

test('requests are visible only to current members who are parties, including after removal or leaving', async () => {
  const zoe = await devSignIn(harness.app, 'zoe.third@example.test', 'Zoe Third');
  const zoeId = (await zoe.refreshSession()).user!.id;
  const addMembership = async (userId: string) => {
    await harness.db.run("DELETE FROM memberships WHERE group_id = ? AND user_id = ?", [groupId, userId]);
    await harness.db.run("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", [
      groupId,
      userId,
      harness.clock.now().toISOString(),
    ]);
  };
  await addMembership(zoeId);

  const listIds = async (browser: BrowserSession, url: string): Promise<string[]> => {
    const response = await browser.request({ method: 'GET', url });
    assert.equal(response.statusCode, 200, response.body);
    return (response.json() as { requests: Array<{ id: string }> }).requests.map((request) => request.id).sort();
  };

  try {
    const graceRequestId = await seedPendingRequest('Grace asks Ada.', graceId, adaId);
    const zoeRequestId = await seedPendingRequest('Zoe asks Ada.', zoeId, adaId);
    await recordAudit(harness.db, {
      groupId,
      actorId: graceId,
      action: 'request.created',
      subjectType: 'request',
      subjectId: graceRequestId,
      metadata: { provider: 'openrouter', percent: 50 },
      at: harness.clock.now().toISOString(),
    });
    const activityFor = async (browser: BrowserSession) => {
      const response = await browser.request({ method: 'GET', url: `/api/groups/${groupId}` });
      assert.equal(response.statusCode, 200, response.body);
      return response.json() as { activity: Array<{ action: string; subjectId: string | null }> };
    };

    assert.ok((await activityFor(ada)).activity.some((event) => event.subjectId === graceRequestId));
    assert.ok((await activityFor(grace)).activity.some((event) => event.subjectId === graceRequestId));
    const zoeActivity = await activityFor(zoe);
    assert.equal(
      zoeActivity.activity.some((event) => event.action.startsWith('request.')),
      false,
      'unrelated members do not see request activity',
    );
    assert.equal(JSON.stringify(zoeActivity).includes(graceRequestId), false);

    assert.deepEqual(await listIds(ada, `/api/groups/${groupId}/requests`), [graceRequestId, zoeRequestId].sort());
    assert.deepEqual(await listIds(ada, '/api/requests'), [graceRequestId, zoeRequestId].sort());
    assert.deepEqual(await listIds(grace, `/api/groups/${groupId}/requests`), [graceRequestId]);
    assert.deepEqual(await listIds(grace, '/api/requests'), [graceRequestId]);
    assert.deepEqual(await listIds(zoe, `/api/groups/${groupId}/requests`), [zoeRequestId]);
    assert.deepEqual(await listIds(zoe, '/api/requests'), [zoeRequestId]);
    assert.deepEqual(await listIds(eve, '/api/requests'), []);

    const detail = await ada.request({ method: 'GET', url: `/api/groups/${groupId}` });
    assert.equal(detail.statusCode, 200);
    const member = await getGroupForMember(harness.db, groupId, graceId);
    assert.equal(member.role, 'member');

    const removed = await ada.request({
      method: 'POST',
      url: `/api/groups/${groupId}/members/${graceId}/remove`,
      csrf: true,
    });
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal((removed.json() as { canceledRequests: number }).canceledRequests, 1);

    const row = (await harness.db.get<{ status: string; decided_by: string | null }>(
      'SELECT status, decided_by FROM requests WHERE id = ?',
      [graceRequestId],
    ))!;
    assert.equal(row.status, 'canceled');
    assert.equal(row.decided_by, null);

    const graceRead = await grace.request({ method: 'GET', url: `/api/groups/${groupId}/requests` });
    assert.equal(graceRead.statusCode, 404);
    assert.deepEqual(await listIds(grace, '/api/requests'), [], 'removed members lose their request history');
    assert.deepEqual(await listIds(zoe, '/api/requests'), [zoeRequestId]);
    assert.deepEqual(await listIds(ada, '/api/requests'), [graceRequestId, zoeRequestId].sort());
    const outsiderRead = await eve.request({ method: 'GET', url: `/api/groups/${groupId}/requests` });
    assert.equal(outsiderRead.statusCode, 404);

    await addMembership(graceId);
    assert.deepEqual(await listIds(grace, '/api/requests'), [graceRequestId]);

    const secondGraceRequestId = await seedPendingRequest('Grace asks again.', graceId, adaId);
    const left = await grace.request({ method: 'POST', url: `/api/groups/${groupId}/leave`, csrf: true });
    assert.equal(left.statusCode, 200, left.body);
    assert.equal((left.json() as { canceledRequests: number }).canceledRequests, 1);
    const afterLeave = await grace.request({ method: 'GET', url: `/api/groups/${groupId}/requests` });
    assert.equal(afterLeave.statusCode, 404);
    assert.deepEqual(await listIds(grace, '/api/requests'), [], 'members who leave lose their request history');
    assert.deepEqual(await listIds(ada, `/api/groups/${groupId}/requests`), [graceRequestId, zoeRequestId, secondGraceRequestId].sort());
  } finally {
    await harness.db.run("DELETE FROM memberships WHERE group_id = ? AND user_id = ? AND role = 'member'", [groupId, zoeId]);
    await getGroupForMember(harness.db, groupId, adaId);
    const existing = await harness.db.get('SELECT 1 AS ok FROM memberships WHERE group_id = ? AND user_id = ?', [
      groupId,
      graceId,
    ]);
    if (!existing) {
      await harness.db.run("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", [
        groupId,
        graceId,
        harness.clock.now().toISOString(),
      ]);
    }
  }
});
