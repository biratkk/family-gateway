import type { AppContext } from '../context.ts';
import type { ApiRequest } from '../http/request.ts';
import { safeEqual } from '../lib/crypto.ts';
import { forbidden, tooManyRequests, unauthorized } from '../lib/errors.ts';
import { getSession, type SessionContext } from './sessions.ts';

export async function readSession(request: ApiRequest, ctx: AppContext): Promise<SessionContext | null> {
  const token = request.cookies[ctx.config.sessionCookieName];
  return getSession(ctx.db, token, ctx.clock);
}

export async function requireSession(request: ApiRequest, ctx: AppContext): Promise<SessionContext> {
  const session = await readSession(request, ctx);
  if (!session) throw unauthorized();
  return session;
}

export function requireCsrf(request: ApiRequest, session: SessionContext): void {
  const header = request.headers.get('x-csrf-token');
  if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
    throw forbidden('The request could not be verified. Refresh the page and try again.');
  }
}

export async function requireMutation(request: ApiRequest, ctx: AppContext): Promise<SessionContext> {
  const session = await requireSession(request, ctx);
  requireCsrf(request, session);
  return session;
}

export async function enforceRateLimit(ctx: AppContext, key: string, limit: number, windowMs: number, amount = 1): Promise<void> {
  const result = await ctx.rateLimiter.consume(key, limit, windowMs, amount);
  if (!result.allowed) {
    throw tooManyRequests('Too many attempts. Wait a moment and try again.', result.retryAfterSeconds);
  }
}

export async function enforceMutationRateLimit(ctx: AppContext, userId: string): Promise<void> {
  await enforceRateLimit(ctx, `mutations:${userId}`, ctx.config.rateLimits.mutationsPerMinute, 60_000);
}
