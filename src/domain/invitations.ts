import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
import { newId, randomToken, sha256Hex } from '../lib/crypto.ts';
import { conflict, forbidden, notFound } from '../lib/errors.ts';
import { addDays, type Clock } from '../lib/time.ts';
import { normalizeEmail } from '../lib/validate.ts';
import { recordAudit } from './audit.ts';
import { requireOwner } from './groups.ts';
import { notify } from './notifications.ts';

const INVITATION_TTL_DAYS = 7;

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface InvitationSummary {
  id: string;
  email: string;
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  acceptedAt: string | null;
}

export interface CreatedInvitation extends InvitationSummary {
  token: string;
  invitePath: string;
}

export interface PublicInvitation {
  groupName: string;
  inviterName: string;
  email: string;
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
}

interface InvitationRow {
  id: string;
  group_id: string;
  email: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  accepted_at: string | null;
}

function statusOf(row: Pick<InvitationRow, 'accepted_at' | 'revoked_at' | 'expires_at'>, now: Date): InvitationStatus {
  if (row.accepted_at) return 'accepted';
  if (row.revoked_at) return 'revoked';
  if (Date.parse(row.expires_at) <= now.getTime()) return 'expired';
  return 'pending';
}

export async function createInvitation(
  db: Db,
  groupId: string,
  actorId: string,
  rawEmail: unknown,
  clock: Clock,
): Promise<CreatedInvitation> {
  const email = normalizeEmail(rawEmail);
  const token = randomToken(32);
  const now = clock.now();
  const nowIso = now.toISOString();
  const expiresAt = addDays(now, INVITATION_TTL_DAYS).toISOString();
  return db.transaction(async (tx) => {
    await requireOwner(tx, groupId, actorId);
    const existingMember = await tx.get(
      `SELECT 1 AS ok FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.group_id = ? AND lower(u.email) = ?`,
      [groupId, email],
    );
    if (existingMember) throw conflict('already_member', 'That person is already a member of this group.');
    const existingInvite = await tx.get(
      `SELECT id FROM invitations
       WHERE group_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
      [groupId, email, nowIso],
    );
    if (existingInvite) {
      throw conflict('invitation_exists', 'An active invitation already exists for that email address. Revoke it first.');
    }
    const id = newId('inv');
    await tx.run(
      `INSERT INTO invitations (id, group_id, email, token_hash, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, groupId, email, sha256Hex(token), actorId, nowIso, expiresAt],
    );
    await recordAudit(tx, {
      groupId,
      actorId,
      action: 'invitation.created',
      subjectType: 'invitation',
      subjectId: id,
      metadata: { email, expiresAt },
      at: nowIso,
    });
    return {
      id,
      email,
      token,
      invitePath: `/invite/${token}`,
      status: 'pending',
      createdAt: nowIso,
      expiresAt,
      revokedAt: null,
      acceptedAt: null,
    };
  });
}

export async function listInvitations(
  db: Db,
  groupId: string,
  actorId: string,
  clock: Clock,
): Promise<InvitationSummary[]> {
  await requireOwner(db, groupId, actorId);
  const now = clock.now();
  const rows = await db.all<InvitationRow>(
    `SELECT id, group_id, email, created_by, created_at, expires_at, revoked_at, accepted_at
     FROM invitations WHERE group_id = ? ORDER BY created_at DESC, ${rowOrder(db, 'invitations')} DESC`,
    [groupId],
  );
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    status: statusOf(row, now),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    acceptedAt: row.accepted_at,
  }));
}

export async function revokeInvitation(
  db: Db,
  groupId: string,
  invitationId: string,
  actorId: string,
  clock: Clock,
): Promise<InvitationSummary> {
  const now = clock.now();
  const nowIso = now.toISOString();
  return db.transaction(async (tx) => {
    await requireOwner(tx, groupId, actorId);
    const row = await tx.get<InvitationRow>(
      `SELECT id, group_id, email, created_by, created_at, expires_at, revoked_at, accepted_at
       FROM invitations WHERE id = ? AND group_id = ?`,
      [invitationId, groupId],
    );
    if (!row) throw notFound('That invitation does not exist.');
    const status = statusOf(row, now);
    if (status === 'accepted') throw conflict('invitation_accepted', 'This invitation was already accepted.');
    if (status === 'revoked') throw conflict('invitation_revoked', 'This invitation was already revoked.');
    if (status === 'expired') throw conflict('invitation_expired', 'This invitation has already expired.');
    await tx.run('UPDATE invitations SET revoked_at = ? WHERE id = ?', [nowIso, row.id]);
    await recordAudit(tx, {
      groupId,
      actorId,
      action: 'invitation.revoked',
      subjectType: 'invitation',
      subjectId: row.id,
      metadata: { email: row.email },
      at: nowIso,
    });
    return {
      id: row.id,
      email: row.email,
      status: 'revoked' as const,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: nowIso,
      acceptedAt: null,
    };
  });
}

export async function findInvitationByToken(
  db: Db,
  token: string,
  clock: Clock,
): Promise<PublicInvitation | null> {
  if (token.length < 16 || token.length > 200) return null;
  const row = await db.get<{
    email: string;
    created_at: string;
    expires_at: string;
    revoked_at: string | null;
    accepted_at: string | null;
    group_name: string;
    inviter_name: string;
  }>(
    `SELECT i.email, i.created_at, i.expires_at, i.revoked_at, i.accepted_at,
            g.name AS group_name, u.name AS inviter_name
     FROM invitations i
     JOIN groups g ON g.id = i.group_id
     JOIN users u ON u.id = i.created_by
     WHERE i.token_hash = ?`,
    [sha256Hex(token)],
  );
  if (!row) return null;
  return {
    groupName: row.group_name,
    inviterName: row.inviter_name,
    email: row.email,
    status: statusOf(
      { accepted_at: row.accepted_at, revoked_at: row.revoked_at, expires_at: row.expires_at },
      clock.now(),
    ),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export async function acceptInvitation(
  db: Db,
  token: string,
  user: { id: string; email: string; name: string },
  clock: Clock,
): Promise<{ groupId: string; groupName: string }> {
  const now = clock.now();
  const nowIso = now.toISOString();
  return db.transaction(async (tx) => {
    if (token.length < 16 || token.length > 200) throw notFound('This invitation link is not valid.');
    const row = await tx.get<InvitationRow & { group_name: string; owner_id: string }>(
      `SELECT i.id, i.group_id, i.email, i.created_by, i.created_at, i.expires_at, i.revoked_at, i.accepted_at,
              g.name AS group_name, g.owner_id
       FROM invitations i JOIN groups g ON g.id = i.group_id
       WHERE i.token_hash = ?`,
      [sha256Hex(token)],
    );
    if (!row) throw notFound('This invitation link is not valid.');
    const status = statusOf(row, now);
    if (status === 'accepted') throw conflict('invitation_used', 'This invitation was already accepted.');
    if (status === 'revoked') throw conflict('invitation_revoked', 'This invitation was revoked by the group owner.');
    if (status === 'expired') {
      throw conflict('invitation_expired', 'This invitation has expired. Ask the group owner for a new one.');
    }
    if (user.email.toLowerCase() !== row.email.toLowerCase()) {
      throw forbidden(
        'This invitation was sent to a different email address. Sign in with the invited account to accept it.',
      );
    }
    const already = await tx.get('SELECT 1 AS ok FROM memberships WHERE group_id = ? AND user_id = ?', [
      row.group_id,
      user.id,
    ]);
    if (already) throw conflict('already_member', 'You are already a member of this group.');
    await tx.run("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", [
      row.group_id,
      user.id,
      nowIso,
    ]);
    const accepted = await tx.run(
      'UPDATE invitations SET accepted_at = ?, accepted_by = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL',
      [nowIso, user.id, row.id],
    );
    if (accepted.changes !== 1) throw conflict('invitation_used', 'This invitation was already accepted.');
    await recordAudit(tx, {
      groupId: row.group_id,
      actorId: user.id,
      action: 'invitation.accepted',
      subjectType: 'invitation',
      subjectId: row.id,
      at: nowIso,
    });
    await recordAudit(tx, {
      groupId: row.group_id,
      actorId: user.id,
      action: 'member.joined',
      subjectType: 'user',
      subjectId: user.id,
      metadata: { name: user.name },
      at: nowIso,
    });
    await notify(tx, {
      userId: row.owner_id,
      kind: 'group.member_joined',
      title: `${user.name} joined ${row.group_name}`,
      body: 'They accepted your invitation and can now take part in group requests.',
      link: `/app/groups/${row.group_id}`,
      at: nowIso,
    });
    await notify(tx, {
      userId: user.id,
      kind: 'group.joined',
      title: `You joined ${row.group_name}`,
      body: 'Your group is ready. Allowance sharing stays off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
      link: `/app/groups/${row.group_id}`,
      at: nowIso,
    });
    return { groupId: row.group_id, groupName: row.group_name };
  });
}
