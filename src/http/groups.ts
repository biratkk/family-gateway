import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, readSession, requireMutation, requireSession } from '../auth/guards.ts';
import { notFound } from '../lib/errors.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { listGroupActivity } from '../domain/audit.ts';
import {
  createGroup,
  getGroupForMember,
  leaveGroup,
  listGroupsForUser,
  removeMember,
} from '../domain/groups.ts';
import {
  acceptInvitation,
  createInvitation,
  findInvitationByToken,
  listInvitations,
  revokeInvitation,
} from '../domain/invitations.ts';
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../domain/notifications.ts';
import type { ApiRequest } from './request.ts';
import { json } from './response.ts';

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

export async function getGroups(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  return json(200, { groups: await listGroupsForUser(ctx.db, session.user.id) }, { 'cache-control': 'no-store' });
}

export async function postGroup(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const group = await createGroup(ctx.db, session.user.id, request.body.name, ctx.clock);
  return json(201, { group });
}

export async function getGroup(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  const groupId = request.params.groupId!;
  const group = await getGroupForMember(ctx.db, groupId, session.user.id);
  return json(
    200,
    {
      group,
      invitations: group.role === 'owner' ? await listInvitations(ctx.db, groupId, session.user.id, ctx.clock) : [],
      activity: await listGroupActivity(ctx.db, groupId, session.user.id),
    },
    { 'cache-control': 'no-store' },
  );
}

export async function postInvitation(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const invitation = await createInvitation(
    ctx.db,
    request.params.groupId!,
    session.user.id,
    request.body.email,
    ctx.clock,
  );
  return json(201, { invitation });
}

export async function postRevokeInvitation(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const invitation = await revokeInvitation(
    ctx.db,
    request.params.groupId!,
    request.params.invitationId!,
    session.user.id,
    ctx.clock,
  );
  return json(200, { invitation });
}

export async function postRemoveMember(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  return json(
    200,
    await removeMember(ctx.db, request.params.groupId!, session.user.id, request.params.userId!, ctx.clock),
  );
}

export async function postLeaveGroup(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  return json(200, await leaveGroup(ctx.db, request.params.groupId!, session.user.id, ctx.clock));
}

export async function getInvitation(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const token = request.params.token!;
  const invitation = await findInvitationByToken(ctx.db, token, ctx.clock);
  if (!invitation) throw notFound('This invitation link is not valid.');
  const session = await readSession(request, ctx);
  if (!session) {
    return json(
      200,
      {
        invitation: { ...invitation, email: maskEmail(invitation.email) },
        canAccept: false,
        reason: 'signed_out' as const,
      },
      { 'cache-control': 'no-store' },
    );
  }
  const emailMatches = session.user.email.toLowerCase() === invitation.email.toLowerCase();
  const invitationRow = await ctx.db.get<{ group_id: string }>(
    'SELECT group_id FROM invitations WHERE token_hash = ?',
    [sha256Hex(token)],
  );
  const already = invitationRow
    ? Boolean(
        await ctx.db.get('SELECT 1 AS ok FROM memberships WHERE group_id = ? AND user_id = ?', [
          invitationRow.group_id,
          session.user.id,
        ]),
      )
    : false;
  const reason =
    invitation.status !== 'pending'
      ? 'not_pending'
      : !emailMatches
        ? 'email_mismatch'
        : already
          ? 'already_member'
          : null;
  return json(
    200,
    {
      invitation: {
        ...invitation,
        email: emailMatches ? invitation.email : maskEmail(invitation.email),
      },
      canAccept: reason === null,
      reason,
    },
    { 'cache-control': 'no-store' },
  );
}

export async function postAcceptInvitation(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const result = await acceptInvitation(ctx.db, request.params.token!, session.user, ctx.clock);
  return json(200, result);
}

export async function getNotifications(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  return json(
    200,
    {
      notifications: await listNotifications(ctx.db, session.user.id),
      unreadCount: await countUnreadNotifications(ctx.db, session.user.id),
    },
    { 'cache-control': 'no-store' },
  );
}

export async function postReadAllNotifications(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  const updated = await markAllNotificationsRead(ctx.db, session.user.id, ctx.clock.now().toISOString());
  return json(200, { updated });
}

export async function postReadNotification(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  const ok = await markNotificationRead(
    ctx.db,
    session.user.id,
    request.params.notificationId!,
    ctx.clock.now().toISOString(),
  );
  if (!ok) throw notFound('That notification does not exist.');
  return json(200, { ok: true });
}
