import { inImmediateTransaction, type Db } from '../db/index.ts';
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

export function createGroup(db: Db, ownerId: string, rawName: unknown, clock: Clock): GroupDetail {
  const name = requireTrimmedString(rawName, 'Group name', 2, 60);
  const id = newId('grp');
  const now = clock.now().toISOString();
  return inImmediateTransaction(db, () => {
    db.prepare('INSERT INTO groups (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)').run(id, name, ownerId, now);
    db.prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(
      id,
      ownerId,
      now,
    );
    recordAudit(db, {
      groupId: id,
      actorId: ownerId,
      action: 'group.created',
      subjectType: 'group',
      subjectId: id,
      metadata: { name },
      at: now,
    });
    return getGroupForMember(db, id, ownerId);
  });
}

export function listGroupsForUser(db: Db, userId: string): GroupSummary[] {
  const rows = db
    .prepare(
      `SELECT g.id, g.name, g.owner_id, g.created_at, m.role,
              (SELECT COUNT(*) FROM memberships mm WHERE mm.group_id = g.id) AS member_count
       FROM groups g JOIN memberships m ON m.group_id = g.id AND m.user_id = ?
       ORDER BY g.created_at DESC, g.rowid DESC`,
    )
    .all(userId) as unknown as Array<{
    id: string;
    name: string;
    owner_id: string;
    created_at: string;
    role: MembershipRole;
    member_count: number;
  }>;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    role: row.role,
    memberCount: Number(row.member_count),
    createdAt: row.created_at,
  }));
}

export function membershipRole(db: Db, groupId: string, userId: string): MembershipRole | null {
  const row = db.prepare('SELECT role FROM memberships WHERE group_id = ? AND user_id = ?').get(groupId, userId) as
    | { role: MembershipRole }
    | undefined;
  return row?.role ?? null;
}

export function isMember(db: Db, groupId: string, userId: string): boolean {
  return membershipRole(db, groupId, userId) !== null;
}

export function requireMember(db: Db, groupId: string, userId: string): MembershipRole {
  const role = membershipRole(db, groupId, userId);
  if (!role) throw notFound('That group does not exist, or you are not a member.');
  return role;
}

export function requireOwner(db: Db, groupId: string, userId: string): void {
  const role = requireMember(db, groupId, userId);
  if (role !== 'owner') throw forbidden('Only the group owner can do that.');
}

export function getGroupForMember(db: Db, groupId: string, userId: string): GroupDetail {
  const role = requireMember(db, groupId, userId);
  const group = db.prepare('SELECT id, name, owner_id, created_at FROM groups WHERE id = ?').get(groupId) as
    | GroupRow
    | undefined;
  if (!group) throw notFound('That group does not exist, or you are not a member.');
  const memberRows = db
    .prepare(
      `SELECT m.user_id, u.email, u.name, m.role, m.joined_at
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.group_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.joined_at ASC, u.name ASC`,
    )
    .all(groupId) as unknown as MemberRow[];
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

function cancelPendingRequests(db: Db, groupId: string, userId: string, actorId: string, now: string): number {
  const pending = db
    .prepare(
      `SELECT id, requester_id, recipient_id FROM requests
       WHERE group_id = ? AND status = 'pending' AND (requester_id = ? OR recipient_id = ?)`,
    )
    .all(groupId, userId, userId) as unknown as Array<{ id: string; requester_id: string; recipient_id: string }>;
  for (const request of pending) {
    const otherId = request.requester_id === userId ? request.recipient_id : request.requester_id;
    notify(db, {
      userId: otherId,
      kind: 'request.canceled',
      title: 'A request was canceled',
      body: 'A pending request in your group was canceled because a member left or was removed.',
      link: `/app/groups/${groupId}`,
      at: now,
    });
  }
  return Number(releaseMemberCommitments(db, groupId, userId, now).canceledRequests);
}

function detachGroupLinks(db: Db, groupId: string, userId?: string): void {
  const link = `/app/groups/${groupId}`;
  if (userId) {
    db.prepare('UPDATE notifications SET link = NULL WHERE user_id = ? AND link = ?').run(userId, link);
    return;
  }
  db.prepare('UPDATE notifications SET link = NULL WHERE link = ?').run(link);
}

export function removeMember(
  db: Db,
  groupId: string,
  actorId: string,
  targetUserId: string,
  clock: Clock,
): { removed: true; revokedShares: number; canceledRequests: number } {
  const now = clock.now().toISOString();
  return inImmediateTransaction(db, () => {
    requireOwner(db, groupId, actorId);
    if (targetUserId === actorId) {
      throw conflict('cannot_remove_owner', 'The group owner cannot remove themselves. Transfer or delete the group instead.');
    }
    const targetRole = membershipRole(db, groupId, targetUserId);
    if (!targetRole) throw notFound('That person is not a member of this group.');
    if (targetRole === 'owner') throw forbidden('The group owner cannot be removed.');
    const group = db.prepare('SELECT name FROM groups WHERE id = ?').get(groupId) as { name: string };
    const target = db.prepare('SELECT name FROM users WHERE id = ?').get(targetUserId) as { name: string };
    const revoked = releaseMemberCommitments(db, groupId, targetUserId, now);
    db.prepare('DELETE FROM memberships WHERE group_id = ? AND user_id = ?').run(groupId, targetUserId);
    detachGroupLinks(db, groupId, targetUserId);
    recordAudit(db, {
      groupId,
      actorId,
      action: 'member.removed',
      subjectType: 'user',
      subjectId: targetUserId,
      metadata: { name: target.name },
      at: now,
    });
    notify(db, {
      userId: targetUserId,
      kind: 'group.removed',
      title: `You were removed from ${group.name}`,
      body: 'Any pending requests you were part of were canceled, and shared allowances in that group stopped.',
      at: now,
    });
    return { removed: true as const, revokedShares: revoked.revokedShares, canceledRequests: revoked.canceledRequests };
  });
}

export function leaveGroup(
  db: Db,
  groupId: string,
  userId: string,
  clock: Clock,
): { left: true; groupDeleted: boolean; revokedShares: number; canceledRequests: number } {
  const now = clock.now().toISOString();
  return inImmediateTransaction(db, () => {
    const role = requireMember(db, groupId, userId);
    const group = db.prepare('SELECT id, name, owner_id FROM groups WHERE id = ?').get(groupId) as {
      id: string;
      name: string;
      owner_id: string;
    };
    if (role === 'owner') {
      const others = db
        .prepare('SELECT COUNT(*) AS n FROM memberships WHERE group_id = ? AND user_id <> ?')
        .get(groupId, userId) as { n: number };
      if (Number(others.n) > 0) {
        throw conflict(
          'owner_must_remove_members',
          'Remove the other members before leaving this group. A group cannot be left without an owner.',
        );
      }
      db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
      detachGroupLinks(db, groupId);
      return { left: true as const, groupDeleted: true, revokedShares: 0, canceledRequests: 0 };
    }
    const revoked = releaseMemberCommitments(db, groupId, userId, now);
    cancelPendingRequests(db, groupId, userId, userId, now);
    db.prepare('DELETE FROM memberships WHERE group_id = ? AND user_id = ?').run(groupId, userId);
    detachGroupLinks(db, groupId, userId);
    recordAudit(db, {
      groupId,
      actorId: userId,
      action: 'member.left',
      subjectType: 'user',
      subjectId: userId,
      at: now,
    });
    notify(db, {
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
