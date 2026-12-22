export interface ApiRequest {
  raw: Request;
  url: URL;
  method: string;
  headers: Headers;
  params: Record<string, string>;
  cookies: Record<string, string>;
  body: Record<string, unknown>;
  clientIp: string;
}

export function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in cookies)) cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}
