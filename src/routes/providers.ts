import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, enforceRateLimit, requireMutation, requireSession } from '../auth/guards.ts';
import {
  connectProvider,
  disconnectProvider,
  listConnections,
  refreshConnection,
} from '../domain/connections.ts';
import { providerList } from '../domain/providers.ts';

function bodyOf(request: { body?: unknown }): Record<string, unknown> {
  return (request.body ?? {}) as Record<string, unknown>;
}

export function registerProviderRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/providers', async (request, reply) => {
    const session = await requireSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return {
      providers: providerList(),
      connections: await listConnections(ctx, session.user.id),
    };
  });

  app.post('/api/providers/connections', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    enforceRateLimit(ctx, `provider-connect:${session.user.id}`, 10, 60_000, reply);
    const body = bodyOf(request);
    const connection = await connectProvider(ctx, session.user.id, {
      provider: body.provider,
      apiKey: body.apiKey,
      label: body.label,
    });
    return reply.code(201).send({ connection });
  });

  app.post('/api/providers/connections/:connectionId/refresh', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { connectionId } = request.params as { connectionId: string };
    const connection = await refreshConnection(ctx, session.user.id, connectionId);
    return reply.send({ connection });
  });

  app.post('/api/providers/connections/:connectionId/disconnect', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { connectionId } = request.params as { connectionId: string };
    return reply.send(await disconnectProvider(ctx, session.user.id, connectionId));
  });
}
