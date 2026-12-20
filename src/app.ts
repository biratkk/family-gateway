import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { AppContext } from './context.ts';
import { registerAuthRoutes } from './auth/routes.ts';
import { registerGroupRoutes } from './routes/groups.ts';
import { registerProviderRoutes } from './routes/providers.ts';
import { registerRequestRoutes } from './routes/requests.ts';
import { registerOpenCodeRoutes } from './routes/opencode.ts';
import { acquireOpenCodePilotLease } from './opencode/process-lock.ts';
import { registerClientServing } from './static.ts';
import { flushPendingWalTruncation } from './db/index.ts';
import { AppError } from './lib/errors.ts';

export interface BuildAppOptions {
  logger?: boolean;
}

export async function buildApp(ctx: AppContext, options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      options.logger === false || ctx.config.env === 'test'
        ? false
        : {
            redact: [
              'req.headers.cookie',
              'req.headers.authorization',
              'res.headers["set-cookie"]',
              'req.headers["x-api-key"]',
            ],
          },
    trustProxy: ctx.config.trustProxy,
    bodyLimit: ctx.config.maxBodyBytes,
  });

  await app.register(cookie);

  if (ctx.config.opencodePilot.enabled) {
    const pilotLease = acquireOpenCodePilotLease(ctx.config.databasePath);
    app.addHook('onClose', async () => {
      pilotLease.release();
    });
  }

  app.addHook('onRequest', async () => {
    flushPendingWalTruncation(ctx.db);
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode === 429) {
        const retryAfter = error.details?.retryAfterSeconds;
        if (typeof retryAfter === 'number') reply.header('Retry-After', String(retryAfter));
      }
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: { code: 'bad_request', message: 'The request could not be read.' },
      });
    }
    const failure = error as { name?: string; message?: string };
    request.log.error({ err: { name: failure.name, message: failure.message } }, 'unhandled request error');
    return reply.code(500).send({
      error: { code: 'internal_error', message: 'Something went wrong on our side. Try again.' },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({ error: { code: 'not_found', message: 'That page or endpoint does not exist.' } });
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  registerAuthRoutes(app, ctx);
  registerGroupRoutes(app, ctx);
  registerProviderRoutes(app, ctx);
  registerRequestRoutes(app, ctx);
  registerOpenCodeRoutes(app, ctx);
  registerClientServing(app, ctx);

  return app;
}
