import type { AppContext } from '../context.ts';
import { isSecureBaseUrl } from '../config.ts';
import { enforceRateLimit, readSession, requireMutation } from '../auth/guards.ts';
import { createSession, destroySession } from '../auth/sessions.ts';
import { OidcError, type OidcIdentity } from '../auth/oidc.ts';
import { upsertOidcUser } from '../auth/users.ts';
import { safeEqual, sha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import type { ApiRequest } from './request.ts';
import { clearCookie, json, redirect, setCookie } from './response.ts';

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

function redirectToSignIn(code: string): Response {
  const safe = SAFE_ERROR_CODES.has(code) ? code : 'signin';
  return redirect(`/signin?error=${safe}`);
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

export async function googleSignIn(request: ApiRequest, ctx: AppContext): Promise<Response> {
  await enforceRateLimit(ctx, `google-auth:${request.clientIp}`, ctx.config.rateLimits.authPerMinute, 60_000);
  const oidc = ctx.oidc;
  if (!oidc) return redirectToSignIn('config');
  const returnTo = sanitizeReturnTo(request.url.searchParams.get('returnTo') ?? undefined);
  const state = oidc.newAuthorizationRequest();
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
    return setCookie(redirect(url), OIDC_STATE_COOKIE, state.state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureBaseUrl(ctx.config),
      path: '/auth',
      maxAge: OIDC_STATE_TTL_MS / 1000,
    });
  } catch (error) {
    console.warn(
      JSON.stringify({ level: 'warn', msg: 'oidc authorization start failed', reason: safeErrorName(error) }),
    );
    return redirectToSignIn('provider');
  }
}

export async function googleCallback(request: ApiRequest, ctx: AppContext): Promise<Response> {
  await enforceRateLimit(ctx, `google-callback:${request.clientIp}`, ctx.config.rateLimits.authPerMinute, 60_000);
  const oidc = ctx.oidc;
  const query = request.url.searchParams;
  const stateCookie = request.cookies[OIDC_STATE_COOKIE];
  const withoutState = (response: Response) =>
    clearCookie(response, OIDC_STATE_COOKIE, { path: '/auth' });
  if (!oidc) return withoutState(redirectToSignIn('config'));
  if (query.get('error')) return withoutState(redirectToSignIn('provider'));
  const code = query.get('code');
  const state = query.get('state');
  if (typeof code !== 'string' || typeof state !== 'string' || !stateCookie) {
    return withoutState(redirectToSignIn('state'));
  }
  if (!safeEqual(state, stateCookie)) return withoutState(redirectToSignIn('state'));

  const storedState = await consumeOidcState(ctx, sha256Hex(state));
  if (!storedState) return withoutState(redirectToSignIn('state'));

  try {
    const idToken = await oidc.exchangeCode({ code, codeVerifier: storedState.code_verifier });
    const identity: OidcIdentity = await oidc.verifyIdToken(idToken, storedState.nonce);
    const user = await upsertOidcUser(ctx.db, identity, ctx.clock);
    const previousToken = request.cookies[ctx.config.sessionCookieName];
    const created = await replaceSession(ctx, user.id, previousToken);
    const response = withoutState(redirect(sanitizeReturnTo(storedState.return_to)));
    return setCookie(response, ctx.config.sessionCookieName, created.token, sessionCookieOptions(ctx));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'oidc sign-in failed', reason: safeErrorName(error) }));
    return withoutState(redirectToSignIn('signin'));
  }
}

export async function devSignIn(request: ApiRequest, ctx: AppContext): Promise<Response> {
  if (!ctx.config.authDevMode || ctx.config.env === 'production') {
    return json(404, { error: { code: 'not_found', message: 'Not found.' } });
  }
  await enforceRateLimit(ctx, `dev-signin:${request.clientIp}`, ctx.config.rateLimits.authPerMinute, 60_000);
  const body = request.body;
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
  const response = json(200, { redirectTo: sanitizeReturnTo(body.returnTo) });
  return setCookie(response, ctx.config.sessionCookieName, created.token, sessionCookieOptions(ctx));
}

export async function signOut(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  const token = request.cookies[ctx.config.sessionCookieName];
  await destroySession(ctx.db, token);
  const response = json(200, { ok: true });
  console.info(JSON.stringify({ level: 'info', msg: 'user signed out', userId: session.user.id }));
  return clearCookie(response, ctx.config.sessionCookieName, { path: '/' });
}

export async function getSessionResponse(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await readSession(request, ctx);
  return json(
    200,
    {
      authenticated: Boolean(session),
      user: session ? session.user : null,
      csrfToken: session ? session.csrfToken : null,
      auth: {
        google: Boolean(ctx.oidc),
        devMode: ctx.config.authDevMode && ctx.config.env !== 'production',
      },
    },
    { 'cache-control': 'no-store' },
  );
}
