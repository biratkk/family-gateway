import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { safeEqual } from '../lib/crypto.ts';
import { forbidden, tooManyRequests, unauthorized } from '../lib/errors.ts';
import { getSession, type SessionContext } from './sessions.ts';

export async function readSession(request: FastifyRequest, ctx: AppContext): Promise<SessionContext | null> {
  const token = request.cookies[ctx.config.sessionCookieName];
  return getSession(ctx.db, token, ctx.clock);
}

export async function requireSession(request: FastifyRequest, ctx: AppContext): Promise<SessionContext> {
  const session = await readSession(request, ctx);
  if (!session) throw unauthorized();
  return session;
}

export function requireCsrf(request: FastifyRequest, session: SessionContext): void {
  const header = request.headers['x-csrf-token'];
  if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
    throw forbidden('The request could not be verified. Refresh the page and try again.');
  }
}

export async function requireMutation(request: FastifyRequest, ctx: AppContext): Promise<SessionContext> {
  const session = await requireSession(request, ctx);
  requireCsrf(request, session);
  return session;
}

export function enforceRateLimit(
  ctx: AppContext,
  key: string,
  limit: number,
  windowMs: number,
  reply?: FastifyReply,
  amount = 1,
): void {
  const result = ctx.rateLimiter.consume(key, limit, windowMs, amount);
  if (!result.allowed) {
    reply?.header('Retry-After', String(result.retryAfterSeconds));
    throw tooManyRequests('Too many attempts. Wait a moment and try again.', result.retryAfterSeconds);
  }
}

export function enforceMutationRateLimit(ctx: AppContext, userId: string, reply?: FastifyReply): void {
  enforceRateLimit(ctx, `mutations:${userId}`, ctx.config.rateLimits.mutationsPerMinute, 60_000, reply);
}
