import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from './context.ts';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const HTML_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function isBackendPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/')
  );
}

function notFoundJson(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: { code: 'not_found', message: 'That page or endpoint does not exist.' } });
}

function cacheControlFor(pathname: string): string {
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  if (pathname.startsWith('/fonts/')) return 'public, max-age=604800';
  return 'no-store';
}

function sendFile(request: FastifyRequest, reply: FastifyReply, filePath: string, pathname: string): FastifyReply {
  const extension = extname(filePath).toLowerCase();
  const isHtml = extension === '.html';
  reply
    .header('Content-Type', CONTENT_TYPES[extension] ?? 'application/octet-stream')
    .header('Cache-Control', cacheControlFor(isHtml ? '/' : pathname));
  if (isHtml) reply.header('Content-Security-Policy', HTML_SECURITY_POLICY);
  if (request.method === 'HEAD') return reply.send();
  return reply.send(createReadStream(filePath));
}

export function registerClientServing(app: FastifyInstance, ctx: AppContext): void {
  const root = resolve(ctx.config.clientDistPath);
  const indexFile = join(root, 'index.html');
  const hasBuild = existsSync(indexFile);

  app.get('/', (request, reply) => {
    if (!hasBuild) {
      return reply.code(404).type('text/plain; charset=utf-8').send('The Family Gateway web client has not been built. Run: npm run build');
    }
    return sendFile(request, reply, indexFile, '/');
  });

  app.get('/*', (request, reply) => {
    const rawPath = request.url.split('?')[0] ?? '/';
    let pathname: string;
    try {
      pathname = decodeURIComponent(rawPath);
    } catch {
      return notFoundJson(reply);
    }
    if (isBackendPath(pathname)) return notFoundJson(reply);
    if (!hasBuild) {
      return reply
        .code(404)
        .type('text/plain; charset=utf-8')
        .send('The Family Gateway web client has not been built. Run: npm run build');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return notFoundJson(reply);

    const segments = pathname.split('/').filter(Boolean);
    if (segments.some((segment) => segment === '..' || segment === '.')) return notFoundJson(reply);
    const candidate = resolve(root, ...segments);
    if (candidate !== root && !candidate.startsWith(root + sep)) return notFoundJson(reply);

    let candidateIsFile = false;
    try {
      candidateIsFile = existsSync(candidate) && statSync(candidate).isFile();
    } catch {
      candidateIsFile = false;
    }
    if (candidateIsFile && candidate !== indexFile) {
      return sendFile(request, reply, candidate, pathname);
    }

    const looksLikeAsset = segments[0] === 'assets' || segments[0] === 'fonts' || extname(pathname) !== '';
    if (looksLikeAsset) return notFoundJson(reply);
    return sendFile(request, reply, indexFile, '/');
  });
}
