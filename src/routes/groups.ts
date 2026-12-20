import type { FastifyInstance } from 'fastify';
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

function bodyOf(request: { body?: unknown }): Record<string, unknown> {
  return (request.body ?? {}) as Record<string, unknown>;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

export function registerGroupRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/groups', async (request, reply) => {
    const session = await requireSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return { groups: await listGroupsForUser(ctx.db, session.user.id) };
  });

  app.post('/api/groups', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const group = await createGroup(ctx.db, session.user.id, bodyOf(request).name, ctx.clock);
    return reply.code(201).send({ group });
  });

  app.get('/api/groups/:groupId', async (request, reply) => {
    const session = await requireSession(request, ctx);
    const { groupId } = request.params as { groupId: string };
    const group = await getGroupForMember(ctx.db, groupId, session.user.id);
    reply.header('Cache-Control', 'no-store');
    return {
      group,
      invitations: group.role === 'owner' ? await listInvitations(ctx.db, groupId, session.user.id, ctx.clock) : [],
      activity: await listGroupActivity(ctx.db, groupId, session.user.id),
    };
  });

  app.post('/api/groups/:groupId/invitations', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId } = request.params as { groupId: string };
    const invitation = await createInvitation(ctx.db, groupId, session.user.id, bodyOf(request).email, ctx.clock);
    return reply.code(201).send({ invitation });
  });

  app.post('/api/groups/:groupId/invitations/:invitationId/revoke', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId, invitationId } = request.params as { groupId: string; invitationId: string };
    const invitation = await revokeInvitation(ctx.db, groupId, invitationId, session.user.id, ctx.clock);
    return reply.send({ invitation });
  });

  app.post('/api/groups/:groupId/members/:userId/remove', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId, userId } = request.params as { groupId: string; userId: string };
    return reply.send(await removeMember(ctx.db, groupId, session.user.id, userId, ctx.clock));
  });

  app.post('/api/groups/:groupId/leave', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId } = request.params as { groupId: string };
    return reply.send(await leaveGroup(ctx.db, groupId, session.user.id, ctx.clock));
  });

  app.get('/api/invitations/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const invitation = await findInvitationByToken(ctx.db, token, ctx.clock);
    if (!invitation) throw notFound('This invitation link is not valid.');
    const session = await readSession(request, ctx);
    if (!session) {
      reply.header('Cache-Control', 'no-store');
      return {
        invitation: { ...invitation, email: maskEmail(invitation.email) },
        canAccept: false,
        reason: 'signed_out' as const,
      };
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
    reply.header('Cache-Control', 'no-store');
    return {
      invitation: {
        ...invitation,
        email: emailMatches ? invitation.email : maskEmail(invitation.email),
      },
      canAccept: reason === null,
      reason,
    };
  });

  app.post('/api/invitations/:token/accept', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { token } = request.params as { token: string };
    const result = await acceptInvitation(ctx.db, token, session.user, ctx.clock);
    return reply.send(result);
  });

  app.get('/api/notifications', async (request, reply) => {
    const session = await requireSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return {
      notifications: await listNotifications(ctx.db, session.user.id),
      unreadCount: await countUnreadNotifications(ctx.db, session.user.id),
    };
  });

  app.post('/api/notifications/read-all', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    const updated = await markAllNotificationsRead(ctx.db, session.user.id, ctx.clock.now().toISOString());
    return reply.send({ updated });
  });

  app.post('/api/notifications/:notificationId/read', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    const { notificationId } = request.params as { notificationId: string };
    const ok = await markNotificationRead(ctx.db, session.user.id, notificationId, ctx.clock.now().toISOString());
    if (!ok) throw notFound('That notification does not exist.');
    return reply.send({ ok: true });
  });
}
