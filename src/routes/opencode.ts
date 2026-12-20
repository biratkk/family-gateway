import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, enforceRateLimit, requireMutation, requireSession } from '../auth/guards.ts';
import {
  authenticateOpenCodeCredential,
  issueOpenCodeCredential,
  listOpenCodeCredentials,
  opencodePilotInfo,
  revokeOpenCodeCredential,
} from '../domain/opencode-credentials.ts';
import { tooManyRequests } from '../lib/errors.ts';
import { buildOpenCodeChatRequest } from '../opencode/chat-request.ts';
import { proxyOpenCodeChatCompletion } from '../opencode/proxy.ts';
import { OPENCODE_TOKEN_WINDOW_MS, opencodeTokenBudgetKey } from '../opencode/token-budget.ts';

function bodyOf(request: { body?: unknown }): Record<string, unknown> {
  return (request.body ?? {}) as Record<string, unknown>;
}

export function registerOpenCodeRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/tools/opencode', async (request, reply) => {
    const session = await requireSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return {
      pilot: opencodePilotInfo(ctx.config, ctx.db),
      credentials: await listOpenCodeCredentials(ctx, session.user.id),
    };
  });

  app.post('/api/tools/opencode/credentials', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    enforceRateLimit(ctx, `opencode-issue:${session.user.id}`, 10, 60_000, reply);
    const body = bodyOf(request);
    const issued = await issueOpenCodeCredential(ctx, session.user.id, {
      connectionId: body.connectionId,
      name: body.name,
    });
    reply.header('Cache-Control', 'no-store');
    return reply.code(201).send(issued);
  });

  app.post('/api/tools/opencode/credentials/:credentialId/revoke', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    enforceMutationRateLimit(ctx, session.user.id, reply);
    const { credentialId } = request.params as { credentialId: string };
    const credential = await revokeOpenCodeCredential(ctx, session.user.id, credentialId);
    reply.header('Cache-Control', 'no-store');
    return reply.send({ credential });
  });

  app.get('/api/tools/opencode/v1/models', async (request, reply) => {
    const caller = await authenticateOpenCodeCredential(ctx, request.headers.authorization);
    enforceRateLimit(ctx, `opencode-models:${caller.credentialId}`, 60, 60_000, reply);
    reply.header('Cache-Control', 'no-store');
    return {
      object: 'list',
      data: [
        {
          id: caller.tierAlias,
          object: 'model',
          created: 0,
          owned_by: 'family-gateway',
        },
      ],
    };
  });

  app.post('/api/tools/opencode/v1/chat/completions', async (request, reply) => {
    const caller = await authenticateOpenCodeCredential(ctx, request.headers.authorization);
    enforceRateLimit(
      ctx,
      `opencode-calls:${caller.credentialId}`,
      ctx.config.rateLimits.aiCallsPerMinute,
      60_000,
      reply,
    );
    const sanitized = buildOpenCodeChatRequest(request.body, {
      tierAlias: caller.tierAlias,
      modelSlug: caller.modelSlug,
      maxOutputTokens: ctx.config.opencodePilot.maxOutputTokens,
    });
    const tokens = ctx.rateLimiter.consume(
      opencodeTokenBudgetKey(caller.userId),
      ctx.config.rateLimits.aiTokensPerMinute,
      OPENCODE_TOKEN_WINDOW_MS,
      sanitized.estimatedTokens,
    );
    if (!tokens.allowed) {
      reply.header('Retry-After', String(tokens.retryAfterSeconds));
      throw tooManyRequests(
        'This credential reached its estimated token limit per minute. Wait a moment and try again.',
        tokens.retryAfterSeconds,
      );
    }
    return proxyOpenCodeChatCompletion(ctx, request, reply, caller, sanitized, tokens.entryId);
  });
}
