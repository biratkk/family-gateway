import { readFileSync, statSync } from 'node:fs';
import type {
  DatabaseSslMode,
  PostgresConnectionConfig,
  PostgresDatabaseConfig,
} from './db/app-db.ts';

export type AppEnv = 'development' | 'test' | 'production';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  discoveryUrl?: string;
  scopes: string;
  requireHttps: boolean;
}

export interface UpstreamConfig {
  openrouterBaseUrl: string;
  anthropicBaseUrl: string;
  openaiBaseUrl: string;
  requestTimeoutMs: number;
}

export interface RateLimitConfig {
  authPerMinute: number;
  mutationsPerMinute: number;
}

export interface Config {
  env: AppEnv;
  database: PostgresDatabaseConfig;
  appBaseUrl: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  encryptionKey: Buffer;
  authDevMode: boolean;
  oidc: OidcConfig | null;
  upstream: UpstreamConfig;
  rateLimits: RateLimitConfig;
  maxBodyBytes: number;
}

export class ConfigError extends Error {}

const DEV_ENCRYPTION_KEY = Buffer.alloc(32, 7);

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(value.toLowerCase())) return true;
  if (['0', 'false', 'no', 'off'].includes(value.toLowerCase())) return false;
  throw new ConfigError(`Expected a boolean (true/false) but got "${value}".`);
}

function parsePositiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ConfigError(`${name} must be a positive integer.`);
  }
  return parsed;
}

function requireHttpsUrlInProduction(name: string, value: string, env: AppEnv): string {
  if (env !== 'production') return value;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a valid https:// URL in production.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new ConfigError(`${name} must use https:// in production.`);
  }
  return value;
}

function parseProviderBaseUrl(name: string, raw: string | undefined, fallback: string, env: AppEnv): string {
  const value = (raw ?? fallback).replace(/\/+$/, '');
  return requireHttpsUrlInProduction(name, value, env);
}

function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw) throw new ConfigError('FAMILY_GATEWAY_ENCRYPTION_KEY is required. Generate one with: openssl rand -base64 32');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new ConfigError('FAMILY_GATEWAY_ENCRYPTION_KEY must decode to exactly 32 bytes (use: openssl rand -base64 32).');
  }
  return key;
}

const DATABASE_SSL_MODES: readonly DatabaseSslMode[] = ['disable', 'require', 'verify-full'];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const ALLOWED_DATABASE_QUERY_KEYS = new Set(['sslmode']);
type DatabaseUrlEnvName = 'DATABASE_URL' | 'DATABASE_MIGRATION_URL';
const SSL_CA_ENV: Record<DatabaseUrlEnvName, { path: string; pem: string }> = {
  DATABASE_URL: { path: 'DATABASE_SSL_CA_PATH', pem: 'DATABASE_SSL_CA_PEM' },
  DATABASE_MIGRATION_URL: { path: 'DATABASE_MIGRATION_SSL_CA_PATH', pem: 'DATABASE_MIGRATION_SSL_CA_PEM' },
};
const SSL_SERVER_NAME_ENV: Record<DatabaseUrlEnvName, string> = {
  DATABASE_URL: 'DATABASE_SSL_SERVERNAME',
  DATABASE_MIGRATION_URL: 'DATABASE_MIGRATION_SSL_SERVERNAME',
};

function parseSslMode(
  env: NodeJS.ProcessEnv,
  url: URL,
  appEnv: AppEnv,
  urlEnvName: DatabaseUrlEnvName,
): DatabaseSslMode {
  const explicit = env.DATABASE_SSL_MODE?.trim().toLowerCase();
  if (explicit) {
    if (!(DATABASE_SSL_MODES as readonly string[]).includes(explicit)) {
      throw new ConfigError('DATABASE_SSL_MODE must be disable, require, or verify-full.');
    }
    const mode = explicit as DatabaseSslMode;
    if (appEnv === 'production') {
      if (mode === 'disable' && !LOOPBACK_HOSTS.has(url.hostname)) {
        throw new ConfigError('DATABASE_SSL_MODE=disable is not allowed for non-loopback PostgreSQL in production.');
      }
      if (mode === 'require') {
        throw new ConfigError(
          'DATABASE_SSL_MODE=require is not allowed in production because it does not verify the server certificate; use DATABASE_SSL_MODE=verify-full with DATABASE_SSL_CA_PATH, DATABASE_SSL_CA_PEM, or system CAs.',
        );
      }
    }
    return mode;
  }
  const modes = url.searchParams.getAll('sslmode').map((value) => value.trim().toLowerCase());
  if (modes.length > 1) throw new ConfigError('Database URL must not specify sslmode more than once.');
  const fromUrl = modes[0];
  if (fromUrl) {
    if (fromUrl === 'disable') return parseSslMode({ ...env, DATABASE_SSL_MODE: 'disable' }, url, appEnv, urlEnvName);
    if (fromUrl === 'verify-ca' || fromUrl === 'verify-full') return 'verify-full';
    if (fromUrl === 'prefer' || fromUrl === 'allow' || fromUrl === 'require' || fromUrl === 'no-verify') {
      if (appEnv === 'production') {
        throw new ConfigError(
          `${urlEnvName} sslmode=${fromUrl} is not allowed in production because it does not verify the server certificate; use sslmode=verify-full.`,
        );
      }
      return 'require';
    }
    throw new ConfigError('Database URL contains an unsupported sslmode value.');
  }
  return appEnv === 'production' ? 'verify-full' : 'disable';
}

function loadSslCa(
  env: NodeJS.ProcessEnv,
  urlEnvName: DatabaseUrlEnvName,
  mode: DatabaseSslMode,
): string | undefined {
  const names = SSL_CA_ENV[urlEnvName];
  const rawPath = env[names.path]?.trim();
  const rawPem = env[names.pem];
  const hasPem = Boolean(rawPem?.trim());
  if (rawPath && hasPem) {
    throw new ConfigError(`Set either ${names.path} or ${names.pem}, not both.`);
  }
  if (!rawPath && !hasPem) return undefined;
  const name = rawPath ? names.path : names.pem;
  if (mode !== 'verify-full') {
    throw new ConfigError(
      `${name} requires verified TLS; use DATABASE_SSL_MODE=verify-full or ${urlEnvName} sslmode=verify-full.`,
    );
  }
  if (rawPath) {
    try {
      const stats = statSync(rawPath);
      if (!stats.isFile() || stats.size === 0 || stats.size > 1_000_000) {
        throw new Error('invalid CA file');
      }
      const pem = readFileSync(rawPath, 'utf8');
      if (!pem.includes('-----BEGIN CERTIFICATE-----') || !pem.includes('-----END CERTIFICATE-----')) {
        throw new Error('invalid CA file');
      }
      return pem;
    } catch {
      throw new ConfigError(`${name} must point to a readable PEM CA certificate file.`);
    }
  }
  const pem = rawPem ?? '';
  if (
    pem.length > 1_000_000 ||
    !pem.includes('-----BEGIN CERTIFICATE-----') ||
    !pem.includes('-----END CERTIFICATE-----')
  ) {
    throw new ConfigError(`${name} must contain a PEM CA certificate.`);
  }
  return pem;
}

function loadSslServerName(
  env: NodeJS.ProcessEnv,
  urlEnvName: DatabaseUrlEnvName,
  mode: DatabaseSslMode,
): string | undefined {
  const name = SSL_SERVER_NAME_ENV[urlEnvName];
  const value = env[name]?.trim();
  if (!value) return undefined;
  if (mode !== 'verify-full') {
    throw new ConfigError(
      `${name} requires verified TLS; use DATABASE_SSL_MODE=verify-full or ${urlEnvName} sslmode=verify-full.`,
    );
  }
  if (value.length > 253 || !/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value)) {
    throw new ConfigError(`${name} must be a hostname without a scheme, port, or path.`);
  }
  return value.toLowerCase();
}

function parsePostgresConnectionUrl(
  rawUrl: string | undefined,
  appEnv: AppEnv,
  env: NodeJS.ProcessEnv,
  urlEnvName: DatabaseUrlEnvName,
): PostgresConnectionConfig | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ConfigError(`${urlEnvName} must be a valid postgres:// or postgresql:// connection URL.`);
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new ConfigError(`${urlEnvName} must use the postgres:// or postgresql:// scheme.`);
  }
  if (!url.hostname || !url.pathname || url.pathname === '/' || url.pathname.endsWith('/')) {
    throw new ConfigError(`${urlEnvName} must include a host and database name.`);
  }
  if (url.hash) throw new ConfigError(`${urlEnvName} must not include a URL fragment.`);
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_DATABASE_QUERY_KEYS.has(key)) {
      throw new ConfigError(`${urlEnvName} contains unsupported query parameters; only sslmode is allowed.`);
    }
  }
  const rawPort = url.port;
  const port = rawPort === '' ? 5432 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigError(`${urlEnvName} must include a valid port between 1 and 65535.`);
  }
  const user = decodeURIComponent(url.username);
  if (!user) throw new ConfigError(`${urlEnvName} must include a user name.`);
  const host = url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!database || database.includes('/')) {
    throw new ConfigError(`${urlEnvName} must include a database name.`);
  }
  const sslMode = parseSslMode(env, url, appEnv, urlEnvName);
  const sslCa = loadSslCa(env, urlEnvName, sslMode);
  const sslServerName = loadSslServerName(env, urlEnvName, sslMode);
  return {
    host,
    port,
    database,
    user,
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    sslMode,
    ...(sslCa ? { sslCa } : {}),
    ...(sslServerName ? { sslServerName } : {}),
  };
}

function parseDatabaseSchema(raw: string | undefined): string {
  const schema = raw?.trim() || 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    throw new ConfigError('DATABASE_SCHEMA must be a lowercase PostgreSQL schema identifier.');
  }
  return schema;
}

export function loadDatabaseConfig(env: NodeJS.ProcessEnv = process.env, appEnv?: AppEnv): PostgresDatabaseConfig {
  const resolvedEnv = appEnv ?? toAppEnv(env.NODE_ENV);
  const rawUrl = env.DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new ConfigError(
      'DATABASE_URL is required. Family Gateway uses PostgreSQL only; set DATABASE_URL to a postgres:// or postgresql:// connection URL.',
    );
  }
  const connection = parsePostgresConnectionUrl(rawUrl, resolvedEnv, env, 'DATABASE_URL');
  if (!connection) throw new ConfigError('DATABASE_URL is required for PostgreSQL.');
  const migrationConnection = parsePostgresConnectionUrl(
    env.DATABASE_MIGRATION_URL,
    resolvedEnv,
    env,
    'DATABASE_MIGRATION_URL',
  );
  if (!migrationConnection) {
    if (env.DATABASE_MIGRATION_SSL_CA_PATH?.trim() || env.DATABASE_MIGRATION_SSL_CA_PEM?.trim()) {
      throw new ConfigError(
        'DATABASE_MIGRATION_SSL_CA_PATH and DATABASE_MIGRATION_SSL_CA_PEM require DATABASE_MIGRATION_URL.',
      );
    }
    if (env.DATABASE_MIGRATION_SSL_SERVERNAME?.trim()) {
      throw new ConfigError('DATABASE_MIGRATION_SSL_SERVERNAME requires DATABASE_MIGRATION_URL.');
    }
  }
  if (migrationConnection && migrationConnection.database !== connection.database) {
    throw new ConfigError('DATABASE_MIGRATION_URL must target the same database name as DATABASE_URL.');
  }
  return {
    driver: 'postgres',
    schema: parseDatabaseSchema(env.DATABASE_SCHEMA),
    connection,
    ...(migrationConnection ? { migrationConnection } : {}),
    poolMax: parsePositiveInt('DATABASE_POOL_MAX', env.DATABASE_POOL_MAX, 10),
    connectionTimeoutMs: parsePositiveInt('DATABASE_CONNECT_TIMEOUT_MS', env.DATABASE_CONNECT_TIMEOUT_MS, 10_000),
  };
}

function toAppEnv(raw: string | undefined): AppEnv {
  const appEnv = (raw ?? 'development') as AppEnv;
  if (!['development', 'test', 'production'].includes(appEnv)) {
    throw new ConfigError(`NODE_ENV must be development, test, or production (got "${appEnv}").`);
  }
  return appEnv;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appEnv = toAppEnv(env.NODE_ENV);
  const database = loadDatabaseConfig(env, appEnv);
  const appBaseUrl = (env.APP_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const authDevMode = parseBool(env.AUTH_DEV_MODE, false);
  if (authDevMode && appEnv === 'production') {
    throw new ConfigError('AUTH_DEV_MODE cannot be enabled when NODE_ENV=production.');
  }
  if (appEnv === 'production' && !appBaseUrl.startsWith('https://')) {
    throw new ConfigError('APP_BASE_URL must use https:// in production.');
  }

  const encryptionKeyRaw = env.FAMILY_GATEWAY_ENCRYPTION_KEY;
  let encryptionKey: Buffer;
  if (encryptionKeyRaw) {
    encryptionKey = parseEncryptionKey(encryptionKeyRaw);
  } else if (appEnv === 'test') {
    encryptionKey = DEV_ENCRYPTION_KEY;
  } else {
    throw new ConfigError('FAMILY_GATEWAY_ENCRYPTION_KEY is required. Generate one with: openssl rand -base64 32');
  }

  let oidc: OidcConfig | null = null;
  if (env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET) {
    const issuer = env.OIDC_ISSUER || 'https://accounts.google.com';
    const discoveryUrl = env.OIDC_DISCOVERY_URL || undefined;
    const redirectUri = env.OIDC_REDIRECT_URI || `${appBaseUrl}/auth/callback`;
    requireHttpsUrlInProduction('OIDC_ISSUER', issuer, appEnv);
    if (discoveryUrl) requireHttpsUrlInProduction('OIDC_DISCOVERY_URL', discoveryUrl, appEnv);
    requireHttpsUrlInProduction('OIDC_REDIRECT_URI', redirectUri, appEnv);
    oidc = {
      issuer,
      clientId: env.OIDC_CLIENT_ID,
      clientSecret: env.OIDC_CLIENT_SECRET,
      redirectUri,
      discoveryUrl,
      // Only the scopes needed to sign the user in. No AI-provider scopes are ever requested.
      scopes: 'openid email profile',
      requireHttps: appEnv === 'production',
    };
  }

  return {
    env: appEnv,
    database,
    appBaseUrl,
    sessionCookieName: 'fg_session',
    sessionTtlHours: parsePositiveInt('SESSION_TTL_HOURS', env.SESSION_TTL_HOURS, 24 * 14),
    encryptionKey,
    authDevMode,
    oidc,
    upstream: {
      openrouterBaseUrl: parseProviderBaseUrl(
        'OPENROUTER_BASE_URL',
        env.OPENROUTER_BASE_URL,
        'https://openrouter.ai/api/v1',
        appEnv,
      ),
      anthropicBaseUrl: parseProviderBaseUrl(
        'ANTHROPIC_BASE_URL',
        env.ANTHROPIC_BASE_URL,
        'https://api.anthropic.com',
        appEnv,
      ),
      openaiBaseUrl: parseProviderBaseUrl(
        'OPENAI_BASE_URL',
        env.OPENAI_BASE_URL,
        'https://api.openai.com',
        appEnv,
      ),
      requestTimeoutMs: parsePositiveInt('UPSTREAM_TIMEOUT_MS', env.UPSTREAM_TIMEOUT_MS, 60_000),
    },
    rateLimits: {
      authPerMinute: parsePositiveInt('RATE_LIMIT_AUTH_PER_MINUTE', env.RATE_LIMIT_AUTH_PER_MINUTE, 20),
      mutationsPerMinute: parsePositiveInt('RATE_LIMIT_MUTATIONS_PER_MINUTE', env.RATE_LIMIT_MUTATIONS_PER_MINUTE, 60),
    },
    maxBodyBytes: parsePositiveInt('MAX_BODY_BYTES', env.MAX_BODY_BYTES, 1_000_000),
  };
}

export function isSecureBaseUrl(config: Config): boolean {
  return config.appBaseUrl.startsWith('https://');
}
