import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, requireMutation, requireSession } from '../auth/guards.ts';
import {
  cancelRequest,
  createRequest,
  declineRequest,
  listGroupRequests,
  listRequestsForUser,
} from '../domain/requests.ts';

function bodyOf(request: { body?: unknown }): Record<string, unknown> {
  return (request.body ?? {}) as Record<string, unknown>;
}

export function registerRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/requests', async (request, reply) => {
    const session = await requireSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return { requests: await listRequestsForUser(ctx, session.user.id) };
  });

  app.get('/api/groups/:groupId/requests', async (request, reply) => {
    const session = await requireSession(request, ctx);
    const { groupId } = request.params as { groupId: string };
    reply.header('Cache-Control', 'no-store');
    return { requests: await listGroupRequests(ctx, groupId, session.user.id) };
  });

  app.post('/api/groups/:groupId/requests', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId } = request.params as { groupId: string };
    const body = bodyOf(request);
    const created = await createRequest(ctx, groupId, session.user.id, {
      recipientId: body.recipientId,
      provider: body.provider,
      percent: body.percent,
      message: body.message,
    });
    return reply.code(201).send({ request: created });
  });

  app.post('/api/groups/:groupId/requests/:requestId/cancel', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId, requestId } = request.params as { groupId: string; requestId: string };
    return reply.send({ request: await cancelRequest(ctx, groupId, requestId, session.user.id) });
  });

  app.post('/api/groups/:groupId/requests/:requestId/decline', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { groupId, requestId } = request.params as { groupId: string; requestId: string };
    return reply.send({ request: await declineRequest(ctx, groupId, requestId, session.user.id) });
  });
}
