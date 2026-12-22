import type { AppContext } from '../context.ts';
import { AppError } from '../lib/errors.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { sanitizeLogUrl } from '../lib/logging.ts';
import * as auth from './auth.ts';
import * as groups from './groups.ts';
import * as providers from './providers.ts';
import * as requests from './requests.ts';
import { parseCookies, type ApiRequest } from './request.ts';
import { json } from './response.ts';

type Handler = (request: ApiRequest, ctx: AppContext) => Promise<Response>;

interface Route {
  method: string;
  pattern: string;
  segments: string[];
  handler: Handler;
}

const ROUTES: Array<[string, string, Handler]> = [
  ['GET', '/api/health', async () => json(200, { status: 'ok' })],
  ['GET', '/auth/google', auth.googleSignIn],
  ['GET', '/auth/callback', auth.googleCallback],
  ['POST', '/auth/dev', auth.devSignIn],
  ['POST', '/api/auth/signout', auth.signOut],
  ['GET', '/api/session', auth.getSessionResponse],
  ['GET', '/api/groups', groups.getGroups],
  ['POST', '/api/groups', groups.postGroup],
  ['GET', '/api/groups/:groupId', groups.getGroup],
  ['POST', '/api/groups/:groupId/invitations', groups.postInvitation],
  ['POST', '/api/groups/:groupId/invitations/:invitationId/revoke', groups.postRevokeInvitation],
  ['POST', '/api/groups/:groupId/members/:userId/remove', groups.postRemoveMember],
  ['POST', '/api/groups/:groupId/leave', groups.postLeaveGroup],
  ['GET', '/api/invitations/:token', groups.getInvitation],
  ['POST', '/api/invitations/:token/accept', groups.postAcceptInvitation],
  ['GET', '/api/notifications', groups.getNotifications],
  ['POST', '/api/notifications/read-all', groups.postReadAllNotifications],
  ['POST', '/api/notifications/:notificationId/read', groups.postReadNotification],
  ['GET', '/api/providers', providers.getProviders],
  ['POST', '/api/providers/connections', providers.postConnection],
  ['POST', '/api/providers/connections/:connectionId/refresh', providers.postRefreshConnection],
  ['POST', '/api/providers/connections/:connectionId/disconnect', providers.postDisconnectConnection],
  ['GET', '/api/requests', requests.getRequests],
  ['GET', '/api/groups/:groupId/requests', requests.getGroupRequests],
  ['POST', '/api/groups/:groupId/requests', requests.postRequest],
  ['POST', '/api/groups/:groupId/requests/:requestId/cancel', requests.postCancelRequest],
  ['POST', '/api/groups/:groupId/requests/:requestId/decline', requests.postDeclineRequest],
];

function compileRoute(method: string, pattern: string, handler: Handler): Route {
  return { method, pattern, segments: pattern.split('/').filter(Boolean), handler };
}

const COMPILED_ROUTES = ROUTES.map(([method, pattern, handler]) => compileRoute(method, pattern, handler));

function matchRoute(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
  const parts = pathname.split('/').filter(Boolean);
  const effectiveMethod = method === 'HEAD' ? 'GET' : method;
  for (const route of COMPILED_ROUTES) {
    if (route.method !== effectiveMethod) continue;
    if (route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const segment = route.segments[index]!;
      const part = parts[index]!;
      if (segment.startsWith(':')) {
        try {
          params[segment.slice(1)] = decodeURIComponent(part);
        } catch {
          matched = false;
          break;
        }
      } else if (segment !== part) {
        matched = false;
        break;
      }
    }
    if (matched) return { route, params };
  }
  return null;
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export interface DispatcherOptions {
  logStream?: { write(chunk: string): void };
}

function applyHeaders(response: Response, ctx: AppContext, pathname: string): Response {
  const headers = new Headers(response.headers);
  if ((pathname === '/api' || pathname.startsWith('/api/') || pathname === '/auth' || pathname.startsWith('/auth/')) && !headers.has('cache-control')) {
    headers.set('cache-control', 'no-store');
  }
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (ctx.config.env === 'production' && ctx.config.appBaseUrl.startsWith('https://') && !headers.has('strict-transport-security')) {
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function readBody(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return {};
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    throw new AppError(413, 'bad_request', 'The request could not be read.');
  }
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError(413, 'bad_request', 'The request could not be read.');
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, 'bad_request', 'The request could not be read.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

function errorResponse(error: unknown, pathname: string): Response {
  if (error instanceof AppError) {
    const headers: Record<string, string> = {};
    if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/auth' || pathname.startsWith('/auth/')) {
      headers['cache-control'] = 'no-store';
    }
    if (error.statusCode === 429) {
      const retryAfter = error.details?.retryAfterSeconds;
      if (typeof retryAfter === 'number') headers['retry-after'] = String(retryAfter);
    }
    return json(
      error.statusCode,
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      headers,
    );
  }
  const failure = error as { name?: string; message?: string; statusCode?: number };
  console.error(JSON.stringify({ level: 'error', msg: 'unhandled request error', error: { name: failure?.name, message: failure?.message } }));
  if (typeof failure?.statusCode === 'number' && failure.statusCode >= 400 && failure.statusCode < 500) {
    return json(failure.statusCode, { error: { code: 'bad_request', message: 'The request could not be read.' } });
  }
  return json(500, { error: { code: 'internal_error', message: 'Something went wrong on our side. Try again.' } });
}

export function createDispatcher(
  ctx: AppContext,
  options: DispatcherOptions = {},
): (request: Request) => Promise<Response> {
  const logStream =
    options.logStream ?? (ctx.config.env === 'test' ? null : { write: (chunk: string) => process.stdout.write(chunk) });

  return async function handle(request: Request): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);
    const pathname = url.pathname;
    let response: Response;
    try {
      const matched = matchRoute(request.method.toUpperCase(), pathname);
      if (!matched) {
        response = errorResponse(new AppError(404, 'not_found', 'That page or endpoint does not exist.'), pathname);
      } else {
        const body = await readBody(request, ctx.config.maxBodyBytes);
        const apiRequest: ApiRequest = {
          raw: request,
          url,
          method: request.method.toUpperCase(),
          headers: request.headers,
          params: matched.params,
          cookies: parseCookies(request.headers.get('cookie')),
          body,
          clientIp: resolveClientIp(request.headers),
        };
        response = await matched.route.handler(apiRequest, ctx);
      }
    } catch (error) {
      response = errorResponse(error, pathname);
    }
    response = applyHeaders(response, ctx, pathname);
    if (logStream) {
      logStream.write(
        `${JSON.stringify({
          level: 'info',
          time: started,
          msg: 'request completed',
          req: {
            method: request.method.toUpperCase(),
            url: sanitizeLogUrl(`${pathname}${url.search}`),
            clientAddress: resolveClientIp(request.headers),
          },
          res: { statusCode: response.status },
        })}\n`,
      );
    }
    return response;
  };
}
