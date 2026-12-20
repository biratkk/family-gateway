import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
import { newId } from '../lib/crypto.ts';
import { conflict, forbidden, notFound } from '../lib/errors.ts';
import type { Clock } from '../lib/time.ts';
import { requireTrimmedString } from '../lib/validate.ts';
import { recordAudit } from './audit.ts';
import { releaseMemberCommitments } from './commitments.ts';
import { notify } from './notifications.ts';

export type MembershipRole = 'owner' | 'member';

export interface GroupSummary {
  id: string;
  name: string;
  ownerId: string;
  role: MembershipRole;
  memberCount: number;
  createdAt: string;
}

export interface GroupMember {
  userId: string;
  email: string;
  name: string;
  role: MembershipRole;
  joinedAt: string;
}

export interface GroupDetail {
  id: string;
  name: string;
  ownerId: string;
  role: MembershipRole;
  createdAt: string;
  members: GroupMember[];
}

interface GroupRow {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
}

interface MemberRow {
  user_id: string;
  email: string;
  name: string;
  role: MembershipRole;
  joined_at: string;
}

export async function createGroup(db: Db, ownerId: string, rawName: unknown, clock: Clock): Promise<GroupDetail> {
  const name = requireTrimmedString(rawName, 'Group name', 2, 60);
  const id = newId('grp');
  const now = clock.now().toISOString();
  return db.transaction(async (tx) => {
    await tx.run('INSERT INTO groups (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)', [id, name, ownerId, now]);
    await tx.run("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", [
      id,
      ownerId,
      now,
    ]);
    await recordAudit(tx, {
      groupId: id,
      actorId: ownerId,
      action: 'group.created',
      subjectType: 'group',
      subjectId: id,
      metadata: { name },
      at: now,
    });
    return getGroupForMember(tx, id, ownerId);
  });
}

export async function listGroupsForUser(db: Db, userId: string): Promise<GroupSummary[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    owner_id: string;
    created_at: string;
    role: MembershipRole;
    member_count: number;
  }>(
    `SELECT g.id, g.name, g.owner_id, g.created_at, m.role,
            (SELECT COUNT(*) FROM memberships mm WHERE mm.group_id = g.id) AS member_count
     FROM groups g JOIN memberships m ON m.group_id = g.id AND m.user_id = ?
     ORDER BY g.created_at DESC, ${rowOrder(db, 'g')} DESC`,
    [userId],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    role: row.role,
    memberCount: Number(row.member_count),
    createdAt: row.created_at,
  }));
}

export async function membershipRole(db: Db, groupId: string, userId: string): Promise<MembershipRole | null> {
  const row = await db.get<{ role: MembershipRole }>(
    'SELECT role FROM memberships WHERE group_id = ? AND user_id = ?',
    [groupId, userId],
  );
  return row?.role ?? null;
}

export async function isMember(db: Db, groupId: string, userId: string): Promise<boolean> {
  return (await membershipRole(db, groupId, userId)) !== null;
}

export async function requireMember(db: Db, groupId: string, userId: string): Promise<MembershipRole> {
  const role = await membershipRole(db, groupId, userId);
  if (!role) throw notFound('That group does not exist, or you are not a member.');
  return role;
}

export async function requireOwner(db: Db, groupId: string, userId: string): Promise<void> {
  const role = await requireMember(db, groupId, userId);
  if (role !== 'owner') throw forbidden('Only the group owner can do that.');
}

export async function getGroupForMember(db: Db, groupId: string, userId: string): Promise<GroupDetail> {
  const role = await requireMember(db, groupId, userId);
  const group = await db.get<GroupRow>('SELECT id, name, owner_id, created_at FROM groups WHERE id = ?', [groupId]);
  if (!group) throw notFound('That group does not exist, or you are not a member.');
  const memberRows = await db.all<MemberRow>(
    `SELECT m.user_id, u.email, u.name, m.role, m.joined_at
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.group_id = ?
     ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.joined_at ASC, u.name ASC`,
    [groupId],
  );
  return {
    id: group.id,
    name: group.name,
    ownerId: group.owner_id,
    role,
    createdAt: group.created_at,
    members: memberRows.map((row) => ({
      userId: row.user_id,
      email: row.email,
      name: row.name,
      role: row.role,
      joinedAt: row.joined_at,
    })),
  };
}

async function cancelPendingRequests(
  db: Db,
  groupId: string,
  userId: string,
  actorId: string,
  now: string,
): Promise<number> {
  const pending = await db.all<{ id: string; requester_id: string; recipient_id: string }>(
    `SELECT id, requester_id, recipient_id FROM requests
     WHERE group_id = ? AND status = 'pending' AND (requester_id = ? OR recipient_id = ?)`,
    [groupId, userId, userId],
  );
  for (const request of pending) {
    const otherId = request.requester_id === userId ? request.recipient_id : request.requester_id;
    await notify(db, {
      userId: otherId,
      kind: 'request.canceled',
      title: 'A request was canceled',
      body: 'A pending request in your group was canceled because a member left or was removed.',
      link: `/app/groups/${groupId}`,
      at: now,
    });
  }
  return (await releaseMemberCommitments(db, groupId, userId, now)).canceledRequests;
}

async function detachGroupLinks(db: Db, groupId: string, userId?: string): Promise<void> {
  const link = `/app/groups/${groupId}`;
  if (userId) {
    await db.run('UPDATE notifications SET link = NULL WHERE user_id = ? AND link = ?', [userId, link]);
    return;
  }
  await db.run('UPDATE notifications SET link = NULL WHERE link = ?', [link]);
}

export async function removeMember(
  db: Db,
  groupId: string,
  actorId: string,
  targetUserId: string,
  clock: Clock,
): Promise<{ removed: true; revokedShares: number; canceledRequests: number }> {
  const now = clock.now().toISOString();
  return db.transaction(async (tx) => {
    await requireOwner(tx, groupId, actorId);
    if (targetUserId === actorId) {
      throw conflict('cannot_remove_owner', 'The group owner cannot remove themselves. Transfer or delete the group instead.');
    }
    const targetRole = await membershipRole(tx, groupId, targetUserId);
    if (!targetRole) throw notFound('That person is not a member of this group.');
    if (targetRole === 'owner') throw forbidden('The group owner cannot be removed.');
    const group = await tx.get<{ name: string }>('SELECT name FROM groups WHERE id = ?', [groupId]);
    const target = await tx.get<{ name: string }>('SELECT name FROM users WHERE id = ?', [targetUserId]);
    const revoked = await releaseMemberCommitments(tx, groupId, targetUserId, now);
    await tx.run('DELETE FROM memberships WHERE group_id = ? AND user_id = ?', [groupId, targetUserId]);
    await detachGroupLinks(tx, groupId, targetUserId);
    await recordAudit(tx, {
      groupId,
      actorId,
      action: 'member.removed',
      subjectType: 'user',
      subjectId: targetUserId,
      metadata: { name: target?.name ?? '' },
      at: now,
    });
    await notify(tx, {
      userId: targetUserId,
      kind: 'group.removed',
      title: `You were removed from ${group?.name ?? 'the group'}`,
      body: 'Any pending requests you were part of were canceled, and shared allowances in that group stopped.',
      at: now,
    });
    return { removed: true as const, revokedShares: revoked.revokedShares, canceledRequests: revoked.canceledRequests };
  });
}

export async function leaveGroup(
  db: Db,
  groupId: string,
  userId: string,
  clock: Clock,
): Promise<{ left: true; groupDeleted: boolean; revokedShares: number; canceledRequests: number }> {
  const now = clock.now().toISOString();
  return db.transaction(async (tx) => {
    const role = await requireMember(tx, groupId, userId);
    const group = await tx.get<{ id: string; name: string; owner_id: string }>(
      'SELECT id, name, owner_id FROM groups WHERE id = ?',
      [groupId],
    );
    if (!group) throw notFound('That group does not exist, or you are not a member.');
    if (role === 'owner') {
      const others = await tx.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM memberships WHERE group_id = ? AND user_id <> ?',
        [groupId, userId],
      );
      if (Number(others?.n ?? 0) > 0) {
        throw conflict(
          'owner_must_remove_members',
          'Remove the other members before leaving this group. A group cannot be left without an owner.',
        );
      }
      await tx.run('DELETE FROM groups WHERE id = ?', [groupId]);
      await detachGroupLinks(tx, groupId);
      return { left: true as const, groupDeleted: true, revokedShares: 0, canceledRequests: 0 };
    }
    const revoked = await releaseMemberCommitments(tx, groupId, userId, now);
    await cancelPendingRequests(tx, groupId, userId, userId, now);
    await tx.run('DELETE FROM memberships WHERE group_id = ? AND user_id = ?', [groupId, userId]);
    await detachGroupLinks(tx, groupId, userId);
    await recordAudit(tx, {
      groupId,
      actorId: userId,
      action: 'member.left',
      subjectType: 'user',
      subjectId: userId,
      at: now,
    });
    await notify(tx, {
      userId: group.owner_id,
      kind: 'group.member_left',
      title: `${group.name} member left`,
      body: 'A member left the group. Their pending requests were canceled and shared allowances stopped.',
      link: `/app/groups/${groupId}`,
      at: now,
    });
    return {
      left: true as const,
      groupDeleted: false,
      revokedShares: revoked.revokedShares,
      canceledRequests: revoked.canceledRequests,
    };
  });
}
