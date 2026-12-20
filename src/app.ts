import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { AppContext } from './context.ts';
import { registerAuthRoutes } from './auth/routes.ts';
import { registerGroupRoutes } from './routes/groups.ts';
import { registerProviderRoutes } from './routes/providers.ts';
import { registerRequestRoutes } from './routes/requests.ts';
import { registerOpenCodeRoutes } from './routes/opencode.ts';
import { registerClientServing } from './static.ts';
import { AppError } from './lib/errors.ts';
import { isBackendPath } from './lib/http-paths.ts';
import { sanitizeLogUrl } from './lib/logging.ts';
import { hasValidProxySecret, resolveClientIp } from './lib/proxy-trust.ts';
import { isSecureBaseUrl } from './config.ts';

export interface BuildAppOptions {
  logger?: boolean;
  logStream?: { write(chunk: string): void };
}

export async function buildApp(ctx: AppContext, options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const logger =
    options.logger === false || ctx.config.env === 'test'
      ? false
      : {
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.headers["x-csrf-token"]',
            'res.headers["set-cookie"]',
            'req.headers["x-api-key"]',
            'req.headers["x-family-gateway-proxy-secret"]',
          ],
          serializers: {
            req(request: {
              method?: string;
              url?: string;
              host?: string;
              hostname?: string;
              ip?: string;
              remotePort?: number;
              headers?: Record<string, string | string[] | undefined>;
              socket?: { remoteAddress?: string; remotePort?: number };
            }) {
              const clientAddress = resolveClientIp(
                {
                  headers: request.headers ?? {},
                  ip: request.ip ?? '',
                  socket: { remoteAddress: request.socket?.remoteAddress },
                },
                ctx.config,
              );
              return {
                method: request.method,
                url: sanitizeLogUrl(request.url ?? ''),
                host: request.host ?? request.hostname,
                remoteAddress: request.socket?.remoteAddress ?? request.ip,
                clientAddress,
                remotePort: request.socket?.remotePort ?? request.remotePort,
              };
            },
          },
          ...(options.logStream ? { stream: options.logStream } : {}),
        };
  const app = Fastify({
    logger,
    trustProxy: ctx.config.trustedProxies.length > 0 ? ctx.config.trustedProxies : false,
    bodyLimit: ctx.config.maxBodyBytes,
  });

  await app.register(cookie);

  app.addHook('onRequest', async (request, reply) => {
    if (ctx.config.proxySharedSecret) {
      const pathname = request.url.split('?')[0] ?? '/';
      const isHealthCheck = (request.method === 'GET' || request.method === 'HEAD') && pathname === '/api/health';
      if (!isHealthCheck && !hasValidProxySecret(request.headers, ctx.config.proxySharedSecret)) {
        reply.header('Cache-Control', 'no-store');
        return reply.code(403).send({
          error: {
            code: 'proxy_required',
            message: 'Requests must go through the configured gateway proxy.',
          },
        });
      }
    }
    await ctx.db.flushPendingCleanup?.();
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const pathname = request.url.split('?')[0] ?? '/';
    if (isBackendPath(pathname) && reply.getHeader('cache-control') === undefined) {
      reply.header('Cache-Control', 'no-store');
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (ctx.config.env === 'production' && isSecureBaseUrl(ctx.config)) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const pathname = request.url.split('?')[0] ?? '/';
    if (isBackendPath(pathname)) reply.header('Cache-Control', 'no-store');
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
    const pathname = request.url.split('?')[0] ?? '/';
    if (isBackendPath(pathname)) reply.header('Cache-Control', 'no-store');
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
