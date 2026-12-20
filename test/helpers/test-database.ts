import pg from 'pg';

export interface TestDatabaseConnection {
  host: '127.0.0.1' | '::1';
  port: number;
  database: string;
  user: string;
  password?: string;
}

export interface TestDatabaseClientConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  ssl: false;
  connectionTimeoutMillis: number;
}

const NUMERIC_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);

export function parseLoopbackTestDatabaseUrl(raw: string): TestDatabaseConnection {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid postgres:// or postgresql:// URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('TEST_DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  const hostname = url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  if (!NUMERIC_LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      'Refusing to use TEST_DATABASE_URL: the test harness only allows numeric loopback hosts (127.0.0.1 or ::1), not DNS names or remote hosts. Use a disposable local PostgreSQL instance; loopback may be an SSH tunnel or port forward, which is never allowed.',
    );
  }
  if (url.search || raw.includes('?')) {
    throw new Error(
      'Refusing to use TEST_DATABASE_URL with query parameters: they can alter connection host or TLS settings. Use a plain postgres://user:pass@127.0.0.1:port/database URL.',
    );
  }
  if (url.hash) {
    throw new Error('Refusing to use TEST_DATABASE_URL with a URL fragment.');
  }
  const user = decodeURIComponent(url.username);
  if (!user) throw new Error('TEST_DATABASE_URL must include a user name.');
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!database || database.includes('/')) throw new Error('TEST_DATABASE_URL must include a database name.');
  const port = url.port === '' ? 5432 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('TEST_DATABASE_URL must include a valid port.');
  }
  const password = url.password ? decodeURIComponent(url.password) : undefined;
  return {
    host: hostname as TestDatabaseConnection['host'],
    port,
    database,
    user,
    ...(password !== undefined ? { password } : {}),
  };
}

export function assertLoopbackTestDatabaseUrl(raw: string): string {
  parseLoopbackTestDatabaseUrl(raw);
  return raw;
}

export function getLoopbackTestDatabaseUrl(): string | null {
  const raw = process.env.TEST_DATABASE_URL?.trim();
  return raw ? assertLoopbackTestDatabaseUrl(raw) : null;
}

export function testDatabaseClientConfig(
  connection: TestDatabaseConnection,
  overrides: { database?: string } = {},
): TestDatabaseClientConfig {
  return {
    host: connection.host,
    port: connection.port,
    database: overrides.database ?? connection.database,
    user: connection.user,
    ...(connection.password !== undefined ? { password: connection.password } : {}),
    ssl: false,
    connectionTimeoutMillis: 5_000,
  };
}

export function createTestAdminClient(connection: TestDatabaseConnection): pg.Client {
  return new pg.Client(testDatabaseClientConfig(connection));
}
