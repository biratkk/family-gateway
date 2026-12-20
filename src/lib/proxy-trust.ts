import { isIP } from 'node:net';
import type { Config } from '../config.ts';
import { PROXY_CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from '../shared/proxy-contract.ts';
import { safeEqual } from './crypto.ts';

type HeaderRecord = Record<string, string | string[] | undefined>;

function singleHeader(headers: HeaderRecord, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

export function hasValidProxySecret(headers: HeaderRecord, secret: string | null): boolean {
  if (!secret) return false;
  const provided = singleHeader(headers, PROXY_SECRET_HEADER);
  if (!provided) return false;
  return safeEqual(provided, secret);
}

export function resolveClientIp(
  request: { headers: HeaderRecord; ip: string; socket: { remoteAddress?: string } },
  config: Config,
): string {
  if (config.proxySharedSecret && hasValidProxySecret(request.headers, config.proxySharedSecret)) {
    const forwarded = singleHeader(request.headers, PROXY_CLIENT_IP_HEADER)?.trim();
    if (forwarded && forwarded.length <= 64 && isIP(forwarded) !== 0) return forwarded;
  }
  return request.ip;
}
