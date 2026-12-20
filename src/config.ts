import type { DatabaseConfig, DatabaseSslMode, PostgresDatabaseConfig } from './db/app-db.ts';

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

export type OpenCodePilotTierAlias = 'quick' | 'standard' | 'deep';

export interface OpenCodePilotConfig {
  enabled: boolean;
  tierAlias: OpenCodePilotTierAlias | null;
  modelSlug: string | null;
  maxOutputTokens: number;
}

export interface RateLimitConfig {
  authPerMinute: number;
  mutationsPerMinute: number;
  aiCallsPerMinute: number;
  aiTokensPerMinute: number;
}

export interface Config {
  env: AppEnv;
  port: number;
  host: string;
  database: DatabaseConfig;
  appBaseUrl: string;
  sessionCookieName: string;
  sessionTtlHours: number;
  encryptionKey: Buffer;
  authDevMode: boolean;
  oidc: OidcConfig | null;
  upstream: UpstreamConfig;
  rateLimits: RateLimitConfig;
  opencodePilot: OpenCodePilotConfig;
  trustProxy: boolean;
  maxBodyBytes: number;
  clientDistPath: string;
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

const OPENCODE_TIER_ALIASES: readonly OpenCodePilotTierAlias[] = ['quick', 'standard', 'deep'];
const OPENCODE_MODEL_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS = 32_768;
const MAX_OPENCODE_MAX_OUTPUT_TOKENS = 131_072;

function parseOpenCodePilotConfig(env: NodeJS.ProcessEnv): OpenCodePilotConfig {
  const enabled = parseBool(env.OPENCODE_PILOT_ENABLED, false);
  if (!enabled) {
    return { enabled: false, tierAlias: null, modelSlug: null, maxOutputTokens: DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS };
  }
  const tierAlias = (env.OPENCODE_PILOT_TIER_ALIAS ?? '').trim().toLowerCase() as OpenCodePilotTierAlias;
  if (!OPENCODE_TIER_ALIASES.includes(tierAlias)) {
    throw new ConfigError('OPENCODE_PILOT_TIER_ALIAS must be quick, standard, or deep when OPENCODE_PILOT_ENABLED=true.');
  }
  const modelSlug = (env.OPENCODE_PILOT_MODEL_SLUG ?? '').trim();
  if (
    !modelSlug ||
    !OPENCODE_MODEL_SLUG_PATTERN.test(modelSlug) ||
    modelSlug.toLowerCase() === 'openrouter/auto'
  ) {
    throw new ConfigError(
      'OPENCODE_PILOT_MODEL_SLUG must be one fixed OpenRouter model slug (vendor/model) that you have verified against the provider and model terms. Routing aliases such as openrouter/auto are not allowed.',
    );
  }
  const maxOutputTokens = parsePositiveInt(
    'OPENCODE_PILOT_MAX_OUTPUT_TOKENS',
    env.OPENCODE_PILOT_MAX_OUTPUT_TOKENS,
    DEFAULT_OPENCODE_MAX_OUTPUT_TOKENS,
  );
  if (maxOutputTokens > MAX_OPENCODE_MAX_OUTPUT_TOKENS) {
    throw new ConfigError(
      `OPENCODE_PILOT_MAX_OUTPUT_TOKENS must be at most ${MAX_OPENCODE_MAX_OUTPUT_TOKENS} tokens.`,
    );
  }
  return { enabled: true, tierAlias, modelSlug, maxOutputTokens };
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

function parseSslMode(env: NodeJS.ProcessEnv, url: URL, appEnv: AppEnv): DatabaseSslMode {
  const explicit = env.DATABASE_SSL_MODE?.trim().toLowerCase();
  if (explicit) {
    if (!(DATABASE_SSL_MODES as readonly string[]).includes(explicit)) {
      throw new ConfigError('DATABASE_SSL_MODE must be disable, require, or verify-full.');
    }
    const mode = explicit as DatabaseSslMode;
    if (appEnv === 'production' && mode === 'disable' && !LOOPBACK_HOSTS.has(url.hostname)) {
      throw new ConfigError('DATABASE_SSL_MODE=disable is not allowed for non-loopback PostgreSQL in production.');
    }
    return mode;
  }
  const fromUrl = url.searchParams.get('sslmode')?.trim().toLowerCase();
  if (fromUrl) {
    if (fromUrl === 'disable') return parseSslMode({ ...env, DATABASE_SSL_MODE: 'disable' }, url, appEnv);
    if (fromUrl === 'verify-ca' || fromUrl === 'verify-full') return 'verify-full';
    if (fromUrl === 'prefer' || fromUrl === 'allow' || fromUrl === 'require' || fromUrl === 'no-verify') return 'require';
    throw new ConfigError('DATABASE_URL contains an unsupported sslmode value.');
  }
  return appEnv === 'production' ? 'require' : 'disable';
}

function parseDatabaseConfig(env: NodeJS.ProcessEnv, appEnv: AppEnv): DatabaseConfig {
  const rawUrl = env.DATABASE_URL?.trim();
  if (!rawUrl) {
    if (appEnv === 'production') {
      throw new ConfigError(
        'DATABASE_URL is required when NODE_ENV=production. Use PostgreSQL; local SQLite files are not a durable production database.',
      );
    }
    return { driver: 'sqlite', path: env.DATABASE_PATH ?? './data/family-gateway.sqlite' };
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ConfigError('DATABASE_URL must be a valid postgres:// or postgresql:// connection URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new ConfigError('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  if (!url.hostname || !url.pathname || url.pathname === '/') {
    throw new ConfigError('DATABASE_URL must include a host and database name.');
  }
  const rawMigrationUrl = env.DATABASE_MIGRATION_URL?.trim();
  let migrationUrl: string | undefined;
  let migrationSslMode: DatabaseSslMode | undefined;
  if (rawMigrationUrl) {
    let migrationParsed: URL;
    try {
      migrationParsed = new URL(rawMigrationUrl);
    } catch {
      throw new ConfigError('DATABASE_MIGRATION_URL must be a valid postgres:// or postgresql:// connection URL.');
    }
    if (migrationParsed.protocol !== 'postgres:' && migrationParsed.protocol !== 'postgresql:') {
      throw new ConfigError('DATABASE_MIGRATION_URL must use the postgres:// or postgresql:// scheme.');
    }
    if (!migrationParsed.hostname || !migrationParsed.pathname || migrationParsed.pathname === '/') {
      throw new ConfigError('DATABASE_MIGRATION_URL must include a host and database name.');
    }
    migrationUrl = rawMigrationUrl;
    migrationSslMode = parseSslMode(env, migrationParsed, appEnv);
  }
  const database: PostgresDatabaseConfig = {
    driver: 'postgres',
    url: rawUrl,
    sslMode: parseSslMode(env, url, appEnv),
    ...(migrationUrl ? { migrationUrl, migrationSslMode } : {}),
    poolMax: parsePositiveInt('DATABASE_POOL_MAX', env.DATABASE_POOL_MAX, 10),
    connectionTimeoutMs: parsePositiveInt('DATABASE_CONNECT_TIMEOUT_MS', env.DATABASE_CONNECT_TIMEOUT_MS, 10_000),
  };
  return database;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appEnv = (env.NODE_ENV ?? 'development') as AppEnv;
  if (!['development', 'test', 'production'].includes(appEnv)) {
    throw new ConfigError(`NODE_ENV must be development, test, or production (got "${appEnv}").`);
  }
  const database = parseDatabaseConfig(env, appEnv);
  const opencodePilot = parseOpenCodePilotConfig(env);
  if (opencodePilot.enabled && database.driver === 'postgres') {
    throw new ConfigError(
      'OPENCODE_PILOT_ENABLED is not supported with PostgreSQL. The pilot fails closed on PostgreSQL; leave OPENCODE_PILOT_ENABLED=false.',
    );
  }
  const port = parsePositiveInt('PORT', env.PORT, 3000);
  const appBaseUrl = (env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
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

  const maxBodyBytes = parsePositiveInt('MAX_BODY_BYTES', env.MAX_BODY_BYTES, 1_000_000);

  return {
    env: appEnv,
    port,
    host: env.HOST ?? '127.0.0.1',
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
      aiCallsPerMinute: parsePositiveInt('RATE_LIMIT_AI_CALLS_PER_MINUTE', env.RATE_LIMIT_AI_CALLS_PER_MINUTE, 60),
      aiTokensPerMinute: parsePositiveInt('RATE_LIMIT_AI_TOKENS_PER_MINUTE', env.RATE_LIMIT_AI_TOKENS_PER_MINUTE, 500_000),
    },
    opencodePilot,
    trustProxy: parseBool(env.TRUST_PROXY, false),
    maxBodyBytes,
    clientDistPath: env.CLIENT_DIST_PATH ?? 'dist/client',
  };
}

export function isSecureBaseUrl(config: Config): boolean {
  return config.appBaseUrl.startsWith('https://');
}
