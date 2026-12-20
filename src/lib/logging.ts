export function sanitizeLogUrl(rawUrl: string): string {
  if (!rawUrl) return '/';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, 'http://log.invalid');
  } catch {
    return '[unparseable-url]';
  }
  let path = parsed.pathname;
  if (/^\/invite\/[^/]+/.test(path)) path = path.replace(/^\/invite\/[^/]+/, '/invite/[redacted]');
  if (/^\/api\/invitations\/[^/]+/.test(path)) {
    path = path.replace(/^\/api\/invitations\/[^/]+/, '/api/invitations/[redacted]');
  }
  if (parsed.search) return `${path}?[redacted]`;
  return path;
}
