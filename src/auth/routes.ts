import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { isSecureBaseUrl } from '../config.ts';
import { enforceRateLimit, readSession, requireMutation } from './guards.ts';
import { createSession, destroySession } from './sessions.ts';
import { OidcError, type OidcIdentity } from './oidc.ts';
import { upsertOidcUser } from './users.ts';
import { safeEqual, sha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { resolveClientIp } from '../lib/proxy-trust.ts';

const OIDC_STATE_COOKIE = 'fg_oidc';
const OIDC_STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SAFE_ERROR_CODES = new Set(['provider', 'state', 'signin', 'config']);

export function sanitizeReturnTo(value: unknown): string {
  if (typeof value !== 'string') return '/app';
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/app';
  if (trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) return '/app';
  return trimmed;
}

function sessionCookieOptions(ctx: AppContext) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isSecureBaseUrl(ctx.config),
    path: '/',
    maxAge: ctx.config.sessionTtlHours * 60 * 60,
  };
}

function setSessionCookie(reply: FastifyReply, ctx: AppContext, token: string): void {
  reply.setCookie(ctx.config.sessionCookieName, token, sessionCookieOptions(ctx));
}

function redirectToSignIn(reply: FastifyReply, code: string): FastifyReply {
  const safe = SAFE_ERROR_CODES.has(code) ? code : 'signin';
  return reply.redirect(`/signin?error=${safe}`);
}

function safeErrorName(error: unknown): string {
  if (error instanceof OidcError) return error.message;
  if (error instanceof Error) return error.name;
  return 'unknown';
}

interface StateRow {
  code_verifier: string;
  nonce: string;
  return_to: string;
  expires_at: string;
}

async function consumeOidcState(ctx: AppContext, stateHash: string): Promise<StateRow | null> {
  return ctx.db.transaction(async (tx) => {
    const row = await tx.get<StateRow>(
      'SELECT code_verifier, nonce, return_to, expires_at FROM oidc_states WHERE state_hash = ?',
      [stateHash],
    );
    await tx.run('DELETE FROM oidc_states WHERE state_hash = ?', [stateHash]);
    if (!row || Date.parse(row.expires_at) <= ctx.clock.now().getTime()) return null;
    return row;
  });
}

async function replaceSession(
  ctx: AppContext,
  userId: string,
  previousToken: string | undefined,
): Promise<{ token: string }> {
  return ctx.db.transaction(async (tx) => {
    await destroySession(tx, previousToken);
    return createSession(tx, userId, ctx.clock, ctx.config.sessionTtlHours);
  });
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/auth/google', async (request, reply) => {
    enforceRateLimit(ctx, `google-auth:${resolveClientIp(request, ctx.config)}`, ctx.config.rateLimits.authPerMinute, 60_000, reply);
    const oidc = ctx.oidc;
    if (!oidc) return redirectToSignIn(reply, 'config');
    const query = request.query as { returnTo?: string };
    const state = oidc.newAuthorizationRequest();
    const returnTo = sanitizeReturnTo(query.returnTo);
    const now = ctx.clock.now();
    try {
      const url = await oidc.authorizationUrl({
        state: state.state,
        nonce: state.nonce,
        codeVerifier: state.codeVerifier,
      });
      await ctx.db.transaction(async (tx) => {
        await tx.run('DELETE FROM oidc_states WHERE expires_at <= ?', [now.toISOString()]);
        await tx.run(
          'INSERT INTO oidc_states (state_hash, code_verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
          [
            sha256Hex(state.state),
            state.codeVerifier,
            state.nonce,
            returnTo,
            now.toISOString(),
            new Date(now.getTime() + OIDC_STATE_TTL_MS).toISOString(),
          ],
        );
      });
      reply.setCookie(OIDC_STATE_COOKIE, state.state, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureBaseUrl(ctx.config),
        path: '/auth',
        maxAge: OIDC_STATE_TTL_MS / 1000,
      });
      return reply.redirect(url);
    } catch (error) {
      request.log.warn({ reason: safeErrorName(error) }, 'oidc authorization start failed');
      return redirectToSignIn(reply, 'provider');
    }
  });

  app.get('/auth/callback', async (request, reply) => {
    enforceRateLimit(ctx, `google-callback:${resolveClientIp(request, ctx.config)}`, ctx.config.rateLimits.authPerMinute, 60_000, reply);
    const oidc = ctx.oidc;
    const query = request.query as { code?: string; state?: string; error?: string };
    const stateCookie = request.cookies[OIDC_STATE_COOKIE];
    reply.clearCookie(OIDC_STATE_COOKIE, { path: '/auth' });
    if (!oidc) return redirectToSignIn(reply, 'config');
    if (query.error) return redirectToSignIn(reply, 'provider');
    if (typeof query.code !== 'string' || typeof query.state !== 'string' || !stateCookie) {
      return redirectToSignIn(reply, 'state');
    }
    if (!safeEqual(query.state, stateCookie)) return redirectToSignIn(reply, 'state');

    const storedState = await consumeOidcState(ctx, sha256Hex(query.state));
    if (!storedState) return redirectToSignIn(reply, 'state');

    try {
      const idToken = await oidc.exchangeCode({ code: query.code, codeVerifier: storedState.code_verifier });
      const identity: OidcIdentity = await oidc.verifyIdToken(idToken, storedState.nonce);
      const user = await upsertOidcUser(ctx.db, identity, ctx.clock);
      const previousToken = request.cookies[ctx.config.sessionCookieName];
      const created = await replaceSession(ctx, user.id, previousToken);
      setSessionCookie(reply, ctx, created.token);
      return reply.redirect(sanitizeReturnTo(storedState.return_to));
    } catch (error) {
      request.log.warn({ reason: safeErrorName(error) }, 'oidc sign-in failed');
      return redirectToSignIn(reply, 'signin');
    }
  });

  app.post('/auth/dev', async (request, reply) => {
    if (!ctx.config.authDevMode || ctx.config.env === 'production') {
      return reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } });
    }
    enforceRateLimit(ctx, `dev-signin:${resolveClientIp(request, ctx.config)}`, ctx.config.rateLimits.authPerMinute, 60_000, reply);
    const body = (request.body ?? {}) as { email?: unknown; name?: unknown; returnTo?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
      throw new AppError(400, 'invalid_email', 'Enter a valid email address.');
    }
    const rawName = typeof body.name === 'string' ? body.name.trim() : '';
    if (rawName.length > 80) throw new AppError(400, 'invalid_name', 'Keep the display name under 80 characters.');
    const name = rawName.length > 0 ? rawName : email.split('@')[0]!;
    const identity: OidcIdentity = { issuer: 'dev', subject: email, email, name, avatarUrl: null };
    const user = await upsertOidcUser(ctx.db, identity, ctx.clock);
    const previousToken = request.cookies[ctx.config.sessionCookieName];
    const created = await replaceSession(ctx, user.id, previousToken);
    setSessionCookie(reply, ctx, created.token);
    return reply.send({ redirectTo: sanitizeReturnTo(body.returnTo) });
  });

  app.post('/api/auth/signout', async (request, reply) => {
    const session = await requireMutation(request, ctx);
    const token = request.cookies[ctx.config.sessionCookieName];
    await destroySession(ctx.db, token);
    reply.clearCookie(ctx.config.sessionCookieName, { path: '/' });
    request.log.info({ userId: session.user.id }, 'user signed out');
    return reply.send({ ok: true });
  });

  app.get('/api/session', async (request, reply) => {
    const session = await readSession(request, ctx);
    reply.header('Cache-Control', 'no-store');
    return reply.send({
      authenticated: Boolean(session),
      user: session ? session.user : null,
      csrfToken: session ? session.csrfToken : null,
      auth: {
        google: Boolean(ctx.oidc),
        devMode: ctx.config.authDevMode && ctx.config.env !== 'production',
      },
    });
  });
}
