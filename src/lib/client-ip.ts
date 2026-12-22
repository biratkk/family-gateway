import { isIP } from 'node:net';

export function resolveClientIp(headers: Headers): string {
  if (process.env.VERCEL !== '1') return 'unknown';
  const candidate = headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  return candidate && isIP(candidate) !== 0 ? candidate : 'unknown';
}
