import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHarness, devSignIn, type BrowserSession, type TestHarness } from '../helpers/test-app.ts';
import type { GroupDetail, GroupSummary } from '../../src/domain/groups.ts';
import type { InvitationSummary } from '../../src/domain/invitations.ts';

let harness: TestHarness;
let ada: BrowserSession;
let grace: BrowserSession;
let eve: BrowserSession;

before(async () => {
  harness = await createHarness({ env: { AUTH_DEV_MODE: 'true' } });
  ada = await devSignIn(harness.app, 'ada@example.test', 'Ada Lovelace');
  grace = await devSignIn(harness.app, 'grace@example.test', 'Grace Hopper');
  eve = await devSignIn(harness.app, 'eve@example.test', 'Eve Outsider');
});

after(async () => {
  await harness.close();
});

async function createGroupAs(browser: BrowserSession, name: string): Promise<GroupDetail> {
  const response = await browser.request({ method: 'POST', url: '/api/groups', payload: { name }, csrf: true });
  assert.equal(response.statusCode, 201, response.body);
  return (response.json() as { group: GroupDetail }).group;
}

async function invite(browser: BrowserSession, groupId: string, email: string) {
  const response = await browser.request({
    method: 'POST',
    url: `/api/groups/${groupId}/invitations`,
    payload: { email },
    csrf: true,
  });
  return response;
}

async function acceptInvite(browser: BrowserSession, token: string) {
  return browser.request({ method: 'POST', url: `/api/invitations/${token}/accept`, csrf: true });
}

test('a signed-in user creates a private group and outsiders cannot see or touch it', async () => {
  const group = await createGroupAs(ada, 'Lovelace House');
  assert.equal(group.name, 'Lovelace House');
  assert.equal(group.role, 'owner');
  assert.equal(group.members.length, 1);
  assert.equal(group.members[0]!.email, 'ada@example.test');

  const adaGroups = (await ada.request({ method: 'GET', url: '/api/groups' })).json() as { groups: GroupSummary[] };
  assert.ok(adaGroups.groups.some((g) => g.id === group.id && g.memberCount === 1));

  const eveGroups = (await eve.request({ method: 'GET', url: '/api/groups' })).json() as { groups: GroupSummary[] };
  assert.ok(!eveGroups.groups.some((g) => g.id === group.id), 'outsiders do not see the group in their list');

  const read = await eve.request({ method: 'GET', url: `/api/groups/${group.id}` });
  assert.equal(read.statusCode, 404);
  const mutate = await invite(eve, group.id, 'eve@example.test');
  assert.equal(mutate.statusCode, 404);
  const remove = await eve.request({
    method: 'POST',
    url: `/api/groups/${group.id}/members/${group.ownerId}/remove`,
    csrf: true,
  });
  assert.equal(remove.statusCode, 404);
  const leave = await eve.request({ method: 'POST', url: `/api/groups/${group.id}/leave`, csrf: true });
  assert.equal(leave.statusCode, 404);

  const detail = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    group: GroupDetail;
    invitations: InvitationSummary[];
  };
  assert.equal(detail.invitations.length, 0);
  assert.equal(detail.group.members.length, 1);
});

test('mutations require a CSRF token', async () => {
  const withoutCsrf = await ada.request({ method: 'POST', url: '/api/groups', payload: { name: 'No Token' } });
  assert.equal(withoutCsrf.statusCode, 403);
  const badName = await ada.request({ method: 'POST', url: '/api/groups', payload: { name: 'x' }, csrf: true });
  assert.equal(badName.statusCode, 400);
});

test('owner invites a person, invitee accepts, and the invitation cannot be reused', async () => {
  const group = await createGroupAs(ada, 'Hopper Lab');
  const inviteResponse = await invite(ada, group.id, 'Grace@Example.test');
  assert.equal(inviteResponse.statusCode, 201, inviteResponse.body);
  const created = (inviteResponse.json() as { invitation: { id: string; email: string; token: string; invitePath: string } })
    .invitation;
  assert.equal(created.email, 'grace@example.test');
  assert.equal(created.invitePath, `/invite/${created.token}`);

  const signedOutLookup = await harness.app.inject({ method: 'GET', url: `/api/invitations/${created.token}` });
  assert.equal(signedOutLookup.statusCode, 200);
  const publicView = signedOutLookup.json() as {
    invitation: { groupName: string; email: string; status: string };
    canAccept: boolean;
    reason: string;
  };
  assert.equal(publicView.invitation.groupName, 'Hopper Lab');
  assert.equal(publicView.invitation.email, 'g•••@example.test');
  assert.equal(publicView.canAccept, false);
  assert.equal(publicView.reason, 'signed_out');

  const lookup = await grace.request({ method: 'GET', url: `/api/invitations/${created.token}` });
  const graceView = lookup.json() as { invitation: { email: string; status: string }; canAccept: boolean; reason: string | null };
  assert.equal(graceView.invitation.email, 'grace@example.test');
  assert.equal(graceView.canAccept, true);
  assert.equal(graceView.reason, null);

  const accepted = await acceptInvite(grace, created.token);
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.deepEqual(accepted.json(), { groupId: group.id, groupName: 'Hopper Lab' });

  const detail = (await grace.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    group: GroupDetail;
    invitations: InvitationSummary[];
    activity: Array<{ action: string }>;
  };
  assert.equal(detail.group.members.length, 2);
  assert.deepEqual(detail.group.members.map((m) => m.role), ['owner', 'member']);
  assert.deepEqual(detail.invitations, [], 'only the owner receives invitation metadata');
  assert.ok(detail.activity.some((event) => event.action === 'member.joined'));
  assert.ok(!detail.activity.some((event) => event.action.startsWith('invitation.')), 'invitation details stay owner-only');

  const reuse = await acceptInvite(grace, created.token);
  assert.equal(reuse.statusCode, 409);
  assert.equal((reuse.json() as { error: { code: string } }).error.code, 'invitation_used');

  const graceList = (await grace.request({ method: 'GET', url: '/api/groups' })).json() as { groups: GroupSummary[] };
  assert.ok(graceList.groups.some((g) => g.id === group.id && g.role === 'member'));

  const ownerDetail = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    invitations: InvitationSummary[];
  };
  assert.equal(ownerDetail.invitations.find((i) => i.id === created.id)?.status, 'accepted');

  const notifications = (await ada.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ title: string; body: string; kind: string; readAt: string | null }>;
    unreadCount: number;
  };
  assert.ok(notifications.notifications.some((n) => n.kind === 'group.member_joined' && n.title.includes('Grace')));
  assert.ok(notifications.unreadCount >= 1);
  const graceNotifications = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ title: string; body: string; kind: string }>;
  };
  const joinedNotice = graceNotifications.notifications.find((n) => n.kind === 'group.joined');
  assert.ok(joinedNotice);
  assert.equal(
    joinedNotice.body,
    'Your group is ready. Allowance sharing stays off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
  );
});

test('non-owners cannot invite, revoke, or remove members', async () => {
  const group = await createGroupAs(ada, 'Owner Only');
  const created = ((await invite(ada, group.id, 'grace@example.test')).json() as {
    invitation: { id: string; token: string };
  }).invitation;
  assert.equal((await acceptInvite(grace, created.token)).statusCode, 200);

  const graceInvite = await invite(grace, group.id, 'eve@example.test');
  assert.equal(graceInvite.statusCode, 403);
  const graceRevoke = await grace.request({
    method: 'POST',
    url: `/api/groups/${group.id}/invitations/${created.id}/revoke`,
    csrf: true,
  });
  assert.equal(graceRevoke.statusCode, 403);
  const graceDetail = (await grace.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    invitations: InvitationSummary[];
  };
  assert.equal(graceDetail.invitations.length, 0);

  const graceId = group.members.find((m) => m.email === 'ada@example.test')!.userId;
  const graceRemoveOwner = await grace.request({
    method: 'POST',
    url: `/api/groups/${group.id}/members/${graceId}/remove`,
    csrf: true,
  });
  assert.equal(graceRemoveOwner.statusCode, 403);
});

test('revoked invitations cannot be accepted and disappear from the pending state', async () => {
  const group = await createGroupAs(ada, 'Revoke House');
  const linus = await devSignIn(harness.app, 'linus@example.test', 'Linus');
  const created = ((await invite(ada, group.id, 'linus@example.test')).json() as {
    invitation: { id: string; token: string };
  }).invitation;

  const list = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    invitations: InvitationSummary[];
  };
  assert.equal(list.invitations[0]!.status, 'pending');

  const revoked = await ada.request({
    method: 'POST',
    url: `/api/groups/${group.id}/invitations/${created.id}/revoke`,
    csrf: true,
  });
  assert.equal(revoked.statusCode, 200);
  assert.equal((revoked.json() as { invitation: InvitationSummary }).invitation.status, 'revoked');

  const lookup = (await linus.request({ method: 'GET', url: `/api/invitations/${created.token}` })).json() as {
    invitation: { status: string };
    canAccept: boolean;
    reason: string;
  };
  assert.equal(lookup.invitation.status, 'revoked');
  assert.equal(lookup.canAccept, false);
  assert.equal(lookup.reason, 'not_pending');

  const accepted = await acceptInvite(linus, created.token);
  assert.equal(accepted.statusCode, 409);
  assert.equal((accepted.json() as { error: { code: string } }).error.code, 'invitation_revoked');

  const groupRead = await linus.request({ method: 'GET', url: `/api/groups/${group.id}` });
  assert.equal(groupRead.statusCode, 404);

  const secondRevoke = await ada.request({
    method: 'POST',
    url: `/api/groups/${group.id}/invitations/${created.id}/revoke`,
    csrf: true,
  });
  assert.equal(secondRevoke.statusCode, 409);

  const reInvite = await invite(ada, group.id, 'linus@example.test');
  assert.equal(reInvite.statusCode, 201, 'a revoked invitation can be replaced with a fresh one');
});

test('invitations expire, are bound to the invited email, and duplicate active invites are blocked', async () => {
  const group = await createGroupAs(ada, 'Bound House');
  const first = await invite(ada, group.id, 'friend@example.test');
  assert.equal(first.statusCode, 201);
  const duplicate = await invite(ada, group.id, 'friend@example.test');
  assert.equal(duplicate.statusCode, 409);
  assert.equal((duplicate.json() as { error: { code: string } }).error.code, 'invitation_exists');

  const created = (first.json() as { invitation: { token: string } }).invitation;
  const eveLookup = (await eve.request({ method: 'GET', url: `/api/invitations/${created.token}` })).json() as {
    invitation: { email: string };
    canAccept: boolean;
    reason: string;
  };
  assert.equal(eveLookup.canAccept, false);
  assert.equal(eveLookup.reason, 'email_mismatch');
  assert.equal(eveLookup.invitation.email, 'f•••@example.test');
  const wrongPerson = await acceptInvite(eve, created.token);
  assert.equal(wrongPerson.statusCode, 403);
  assert.match((wrongPerson.json() as { error: { message: string } }).error.message, /different email/);

  const invalid = await harness.app.inject({ method: 'GET', url: '/api/invitations/not-a-real-token-at-all' });
  assert.equal(invalid.statusCode, 404);

  harness.clock.advanceMs(8 * 24 * 60 * 60 * 1000);
  const expiredLookup = (await grace.request({ method: 'GET', url: `/api/invitations/${created.token}` })).json() as {
    invitation: { status: string };
    canAccept: boolean;
  };
  assert.equal(expiredLookup.invitation.status, 'expired');
  assert.equal(expiredLookup.canAccept, false);
  const expiredAccept = await acceptInvite(grace, created.token);
  assert.equal(expiredAccept.statusCode, 409);
  assert.equal((expiredAccept.json() as { error: { code: string } }).error.code, 'invitation_expired');
  harness.clock.advanceMs(-8 * 24 * 60 * 60 * 1000);
});

test('owner can remove a member and the removed member immediately loses access', async () => {
  const group = await createGroupAs(ada, 'Removal House');
  const created = ((await invite(ada, group.id, 'grace@example.test')).json() as { invitation: { token: string } }).invitation;
  assert.equal((await acceptInvite(grace, created.token)).statusCode, 200);
  const detail = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as { group: GroupDetail };
  const graceMember = detail.group.members.find((m) => m.email === 'grace@example.test')!;
  assert.notEqual(graceMember.userId, detail.group.ownerId);

  const removed = await ada.request({
    method: 'POST',
    url: `/api/groups/${group.id}/members/${graceMember.userId}/remove`,
    csrf: true,
  });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal((removed.json() as { removed: boolean }).removed, true);

  const afterRemoval = await grace.request({ method: 'GET', url: `/api/groups/${group.id}` });
  assert.equal(afterRemoval.statusCode, 404);
  const graceNotifications = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string; link: string | null }>;
  };
  assert.ok(graceNotifications.notifications.some((n) => n.kind === 'group.removed' && n.link === null));
  for (const notification of graceNotifications.notifications) {
    assert.equal(
      notification.link?.includes(group.id) ?? false,
      false,
      'removed members keep no notification links into a group they can no longer open',
    );
  }

  const graceSelfLeave = await grace.request({ method: 'POST', url: `/api/groups/${group.id}/leave`, csrf: true });
  assert.equal(graceSelfLeave.statusCode, 404);

  const removeOwner = await ada.request({
    method: 'POST',
    url: `/api/groups/${group.id}/members/${detail.group.ownerId}/remove`,
    csrf: true,
  });
  assert.equal(removeOwner.statusCode, 409);
  assert.equal((removeOwner.json() as { error: { code: string } }).error.code, 'cannot_remove_owner');
  const groupAfter = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    group: GroupDetail;
  };
  assert.equal(groupAfter.group.members.length, 1);
  const reInviteAfterRemoval = await invite(ada, group.id, 'grace@example.test');
  assert.equal(reInviteAfterRemoval.statusCode, 201, 'a removed member can be invited again');
});

test('members leave freely, while an owner must remove others first', async () => {
  const group = await createGroupAs(ada, 'Leaving House');
  const created = ((await invite(ada, group.id, 'grace@example.test')).json() as { invitation: { token: string } }).invitation;
  assert.equal((await acceptInvite(grace, created.token)).statusCode, 200);

  const ownerLeaves = await ada.request({ method: 'POST', url: `/api/groups/${group.id}/leave`, csrf: true });
  assert.equal(ownerLeaves.statusCode, 409);
  assert.equal((ownerLeaves.json() as { error: { code: string } }).error.code, 'owner_must_remove_members');

  const graceLeaves = await grace.request({ method: 'POST', url: `/api/groups/${group.id}/leave`, csrf: true });
  assert.equal(graceLeaves.statusCode, 200, graceLeaves.body);
  assert.deepEqual(graceLeaves.json(), { left: true, groupDeleted: false, revokedShares: 0, canceledRequests: 0 });
  assert.equal((await grace.request({ method: 'GET', url: `/api/groups/${group.id}` })).statusCode, 404);

  const remaining = (await ada.request({ method: 'GET', url: `/api/groups/${group.id}` })).json() as {
    group: GroupDetail;
  };
  assert.equal(remaining.group.members.length, 1);
  const adaNotifications = (await ada.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ kind: string }>;
  };
  assert.ok(adaNotifications.notifications.some((n) => n.kind === 'group.member_left'));

  const solo = await createGroupAs(grace, 'Solo House');
  const soloLeave = await grace.request({ method: 'POST', url: `/api/groups/${solo.id}/leave`, csrf: true });
  assert.equal(soloLeave.statusCode, 200);
  assert.equal((soloLeave.json() as { groupDeleted: boolean }).groupDeleted, true);
  assert.equal((await grace.request({ method: 'GET', url: `/api/groups/${solo.id}` })).statusCode, 404);
});

test('notifications are private to their recipient and can be marked read', async () => {
  const group = await createGroupAs(ada, 'Notice House');
  const created = ((await invite(ada, group.id, 'grace@example.test')).json() as { invitation: { token: string } }).invitation;
  await acceptInvite(grace, created.token);

  const graceList = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ id: string; kind: string; readAt: string | null }>;
    unreadCount: number;
  };
  const joined = graceList.notifications.find((n) => n.kind === 'group.joined');
  assert.ok(joined);
  const eveAttempt = await eve.request({ method: 'POST', url: `/api/notifications/${joined.id}/read`, csrf: true });
  assert.equal(eveAttempt.statusCode, 404);

  const read = await grace.request({ method: 'POST', url: `/api/notifications/${joined.id}/read`, csrf: true });
  assert.equal(read.statusCode, 200);
  const afterRead = (await grace.request({ method: 'GET', url: '/api/notifications' })).json() as {
    notifications: Array<{ id: string; readAt: string | null }>;
  };
  assert.ok(afterRead.notifications.find((n) => n.id === joined.id)?.readAt);
});
