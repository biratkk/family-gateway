const LOOPBACK_TEST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertLoopbackTestDatabaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid postgres:// or postgresql:// URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('TEST_DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  if (!LOOPBACK_TEST_HOSTS.has(url.hostname)) {
    throw new Error(
      'Refusing to use TEST_DATABASE_URL: the test harness only allows loopback hosts (localhost, 127.0.0.1, or ::1). Use a disposable local PostgreSQL instance.',
    );
  }
  return raw;
}

export function getLoopbackTestDatabaseUrl(): string | null {
  const raw = process.env.TEST_DATABASE_URL?.trim();
  return raw ? assertLoopbackTestDatabaseUrl(raw) : null;
}
