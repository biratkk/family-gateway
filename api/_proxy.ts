import type { IncomingHttpHeaders, IncomingMessage, RequestOptions, ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  MAX_PROXY_SECRET_LENGTH,
  MIN_PROXY_SECRET_LENGTH,
  PROXY_CLIENT_IP_HEADER,
  PROXY_HOST_HEADER,
  PROXY_PROTO_HEADER,
  PROXY_SECRET_HEADER,
} from '../src/shared/proxy-contract.ts';

export class ProxyConfigError extends Error {}

export interface GatewayProxyConfig {
  backendOrigin: string;
  proxySecret: string;
}

export interface GatewayProxyOptions extends GatewayProxyConfig {
  maxBodyBytes?: number;
  timeoutMs?: number;
  tlsCa?: string | Buffer;
  forwardedProto?: 'https' | 'http';
}

export type GatewayProxyHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'cookie', 'authorization', 'x-csrf-token'] as const;
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-powered-by',
]);
const HOST_PATTERN = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

class BodyTooLargeError extends Error {}
class BodyReadError extends Error {}

function singleHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function writeProxyError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
): void {
  if (res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({ error: { code, message } });
  res.statusCode = statusCode;
  applySecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  res.end(body);
}

function validateBackendOrigin(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ProxyConfigError('GATEWAY_BACKEND_ORIGIN must be a valid https:// origin.');
  }
  if (parsed.protocol !== 'https:') {
    throw new ProxyConfigError('GATEWAY_BACKEND_ORIGIN must use https://.');
  }
  if (parsed.username || parsed.password) {
    throw new ProxyConfigError('GATEWAY_BACKEND_ORIGIN must not include credentials.');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new ProxyConfigError('GATEWAY_BACKEND_ORIGIN must be an origin without a path, query, or fragment.');
  }
  return parsed;
}

function validateProxySecret(secret: string): string {
  if (
    secret.length < MIN_PROXY_SECRET_LENGTH ||
    secret.length > MAX_PROXY_SECRET_LENGTH ||
    /\s/.test(secret)
  ) {
    throw new ProxyConfigError(
      `GATEWAY_PROXY_SECRET must be ${MIN_PROXY_SECRET_LENGTH}-${MAX_PROXY_SECRET_LENGTH} characters with no whitespace.`,
    );
  }
  return secret;
}

function previewProxyEnabled(raw: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((raw ?? '').trim().toLowerCase());
}

export function loadGatewayProxyConfig(env: NodeJS.ProcessEnv = process.env): GatewayProxyConfig {
  const rawOrigin = env.GATEWAY_BACKEND_ORIGIN?.trim();
  if (!rawOrigin) throw new ProxyConfigError('GATEWAY_BACKEND_ORIGIN is not configured.');
  const backend = validateBackendOrigin(rawOrigin);
  const rawSecret = env.GATEWAY_PROXY_SECRET?.trim();
  if (!rawSecret) throw new ProxyConfigError('GATEWAY_PROXY_SECRET is not configured.');
  const proxySecret = validateProxySecret(rawSecret);
  if (env.VERCEL_ENV?.trim().toLowerCase() === 'preview' && !previewProxyEnabled(env.GATEWAY_ALLOW_PREVIEW_PROXY)) {
    throw new ProxyConfigError(
      'Preview deployments must explicitly opt in with GATEWAY_ALLOW_PREVIEW_PROXY=true after configuring an isolated preview backend.',
    );
  }
  return { backendOrigin: backend.origin, proxySecret };
}

function resolveTargetPath(rawUrl: string): { pathname: string; search: string } | null {
  const raw = rawUrl || '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, 'https://proxy.invalid');
  } catch {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (decoded.split('/').some((segment) => segment === '..' || segment === '.')) return null;
  const pathname = parsed.pathname;
  if (decoded === '/api/__gateway_auth' || decoded.startsWith('/api/__gateway_auth/')) return null;
  const allowed =
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/');
  if (!allowed) return null;
  return { pathname, search: parsed.search };
}

function pickClientIp(headers: IncomingHttpHeaders): string | undefined {
  for (const name of ['x-vercel-forwarded-for', 'x-real-ip']) {
    const raw = singleHeader(headers, name);
    if (!raw) continue;
    const candidate = raw.split(',')[0]?.trim() ?? '';
    if (candidate && candidate.length <= 64 && isIP(candidate) !== 0) return candidate;
  }
  return undefined;
}

function parseContentLength(headers: IncomingHttpHeaders): number | undefined {
  const raw = singleHeader(headers, 'content-length');
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onErrorOrAbort);
      req.off('aborted', onErrorOrAbort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        req.resume();
        fail(new BodyTooLargeError());
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onErrorOrAbort = () => fail(new BodyReadError());
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onErrorOrAbort);
    req.on('aborted', onErrorOrAbort);
  });
}

function copyResponseHeaders(upstreamHeaders: IncomingHttpHeaders, res: ServerResponse): void {
  for (const [name, value] of Object.entries(upstreamHeaders)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    res.setHeader(name, value);
  }
  applySecurityHeaders(res);
}

export function createGatewayProxy(options: GatewayProxyOptions): GatewayProxyHandler {
  const backend = validateBackendOrigin(options.backendOrigin);
  const proxySecret = validateProxySecret(options.proxySecret);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const forwardedProto = options.forwardedProto ?? 'https';
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new ProxyConfigError('Gateway proxy body limit must be a positive integer.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ProxyConfigError('Gateway proxy timeout must be a positive integer.');
  }

  async function forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      res.setHeader('Allow', [...ALLOWED_METHODS].join(', '));
      writeProxyError(res, 405, 'method_not_allowed', 'That method is not allowed through the gateway proxy.');
      return;
    }
    const host = singleHeader(req.headers, 'host');
    if (!host || !HOST_PATTERN.test(host)) {
      writeProxyError(res, 400, 'invalid_host', 'The request host is invalid.');
      return;
    }
    const targetPath = resolveTargetPath(req.url ?? '/');
    if (!targetPath) {
      writeProxyError(res, 400, 'invalid_path', 'That path cannot be proxied.');
      return;
    }
    let target: URL;
    try {
      target = new URL(`${targetPath.pathname}${targetPath.search}`, backend.origin);
    } catch {
      writeProxyError(res, 400, 'invalid_path', 'That path cannot be proxied.');
      return;
    }
    if (target.origin !== backend.origin) {
      writeProxyError(res, 400, 'invalid_path', 'That path cannot be proxied.');
      return;
    }

    const headers: Record<string, string> = {
      [PROXY_SECRET_HEADER]: proxySecret,
      [PROXY_HOST_HEADER]: host,
      [PROXY_PROTO_HEADER]: forwardedProto,
      'x-forwarded-host': host,
      'x-forwarded-proto': forwardedProto,
    };
    const clientIp = pickClientIp(req.headers);
    if (clientIp) {
      headers[PROXY_CLIENT_IP_HEADER] = clientIp;
      headers['x-forwarded-for'] = clientIp;
    }
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = singleHeader(req.headers, name);
      if (value !== undefined) headers[name] = value;
    }

    let body: Buffer | undefined;
    if (method === 'GET' || method === 'HEAD') {
      req.resume();
    } else {
      const declaredLength = parseContentLength(req.headers);
      if (declaredLength !== undefined && declaredLength > maxBodyBytes) {
        req.resume();
        writeProxyError(res, 413, 'payload_too_large', 'The request body is too large.');
        return;
      }
      body = await readRequestBody(req, maxBodyBytes);
      if (body.length > 0) headers['content-length'] = String(body.length);
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const requestOptions: RequestOptions = {
        protocol: backend.protocol,
        hostname: backend.hostname,
        port: backend.port || 443,
        method,
        path: `${target.pathname}${target.search}`,
        headers,
        ...(options.tlsCa !== undefined ? { ca: options.tlsCa } : {}),
      };
      const upstream = httpsRequest(requestOptions, (upstreamResponse) => {
        if (res.destroyed || res.writableEnded) {
          upstreamResponse.resume();
          upstream.destroy();
          finish();
          return;
        }
        res.statusCode = upstreamResponse.statusCode ?? 502;
        copyResponseHeaders(upstreamResponse.headers, res);
        upstreamResponse.on('error', () => {
          if (!res.destroyed) res.destroy();
          finish();
        });
        upstreamResponse.on('end', finish);
        upstreamResponse.pipe(res);
      });
      upstream.setTimeout(timeoutMs, () => {
        const error = new Error('Gateway backend timed out.');
        (error as NodeJS.ErrnoException).code = 'ETIMEDOUT';
        upstream.destroy(error);
      });
      upstream.on('error', (error) => {
        if (res.headersSent) {
          if (!res.destroyed) res.destroy();
        } else if (!res.destroyed && !res.writableEnded) {
          const timedOut = (error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
          writeProxyError(
            res,
            timedOut ? 504 : 502,
            timedOut ? 'gateway_timeout' : 'bad_gateway',
            timedOut ? 'The gateway backend timed out.' : 'The gateway backend is unavailable.',
          );
        }
        finish();
      });
      res.on('close', () => {
        if (!res.writableEnded) upstream.destroy();
        finish();
      });
      if (body) upstream.end(body);
      else upstream.end();
    });
  }

  return async (req, res) => {
    try {
      await forward(req, res);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        req.resume();
        writeProxyError(res, 413, 'payload_too_large', 'The request body is too large.');
        return;
      }
      if (error instanceof BodyReadError) {
        writeProxyError(res, 400, 'bad_request', 'The request could not be read.');
        return;
      }
      if (!res.headersSent && !res.writableEnded) {
        writeProxyError(res, 500, 'proxy_error', 'The gateway proxy could not complete the request.');
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  };
}
