import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');

function readText(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

test('setup and deployment guides match the current split topology and verified TLS settings', () => {
  const setup = readText('docs/setup-and-troubleshooting.md');
  const deployment = readText('docs/deployment.md');

  for (const expected of [
    './deployment.md',
    'GATEWAY_BACKEND_ORIGIN',
    'GATEWAY_PROXY_SECRET',
    'GATEWAY_PROXY_ONLY',
    'GATEWAY_ALLOW_PREVIEW_PROXY',
    'PROXY_SHARED_SECRET',
    'DATABASE_SSL_MODE=verify-full',
    'DATABASE_SSL_CA_PATH',
    'DATABASE_SSL_CA_PEM',
    'DATABASE_MIGRATION_SSL_CA_PATH',
    'DATABASE_MIGRATION_SSL_CA_PEM',
    'tsconfig.server.json',
    'npm run build:server',
    'verify-full',
  ]) {
    assert.ok(setup.includes(expected), `setup guide must document ${expected}`);
  }
  assert.equal(/pending.*PR6/i.test(setup), false, 'setup guide must not claim the split deployment is pending PR6');
  assert.equal(/^DATABASE_SSL_MODE=require\s*$/m.test(setup), false, 'setup guide must not recommend require for production');
  assert.equal(setup.includes('Use `require` or `verify-full`'), false, 'setup guide must not treat require as acceptable');
  assert.match(setup, /`require` is rejected in production|rejects `DATABASE_SSL_MODE=require`|rejects `require`/i);
  assert.match(setup, /no live deployment was performed|no live Vercel, Railway/i);

  for (const expected of [
    'GATEWAY_BACKEND_ORIGIN',
    'GATEWAY_PROXY_SECRET',
    'GATEWAY_PROXY_ONLY',
    'GATEWAY_ALLOW_PREVIEW_PROXY',
    'PROXY_SHARED_SECRET',
    'DATABASE_SSL_MODE',
    'DATABASE_SSL_CA_PATH',
    'DATABASE_SSL_CA_PEM',
    'DATABASE_MIGRATION_SSL_CA_PATH',
    'DATABASE_MIGRATION_SSL_CA_PEM',
    'verify-full',
    'npm run build:server',
    'tsconfig.server.json',
  ]) {
    assert.ok(deployment.includes(expected), `deployment guide must document ${expected}`);
  }
  assert.equal(/^DATABASE_SSL_MODE=require\s*$/m.test(deployment), false, 'deployment guide must not recommend require');
  assert.equal(/^DATABASE_SSL_CA_PEM\s*=/m.test(deployment), false, 'deployment guide must not contain an assigned CA secret');
  assert.equal(/^DATABASE_MIGRATION_SSL_CA_PEM\s*=/m.test(deployment), false, 'deployment guide must not contain an assigned migration CA secret');

  const railwayVariables = deployment.indexOf('**Railway variables:**');
  const googleCloud = deployment.indexOf('**Google Cloud:**');
  const vercelVariables = deployment.indexOf('**Vercel variables:**');
  const migrationApproval = deployment.indexOf('**Migration approval and Railway deploy:**');
  const vercelDeploy = deployment.indexOf('**Vercel deploy:**');
  assert.ok(railwayVariables >= 0 && googleCloud > railwayVariables, 'Railway variables come before Google callback setup');
  assert.ok(vercelVariables > googleCloud, 'Vercel proxy variables come after the Railway domain and Google callback setup');
  assert.ok(migrationApproval > vercelVariables, 'migration approval comes after Railway/Vercel variable setup');
  assert.ok(vercelDeploy > migrationApproval, 'Vercel deploy comes after migration approval and Railway deploy');
});

test('provider sharing research describes the current scoped Family Gateway UI wording', () => {
  const research = readText('docs/provider-sharing-research.md');
  assert.equal(
    research.includes('does not offer delegated usage'),
    false,
    'research doc must not attribute outdated delegated-usage wording to the current UI',
  );
  assert.equal(
    research.includes('current UI reason text says'),
    false,
    'research doc must not describe superseded UI reason strings as current',
  );
  assert.ok(
    research.includes('has not verified or implemented a provider-delegated usage mechanism for member sharing'),
    'research doc must quote the current scoped UI reason wording',
  );
  assert.ok(research.includes('does not support allowance sharing for Anthropic'));
  assert.ok(research.includes('does not support allowance sharing for OpenAI'));
});

test('docs distinguish shared database sign-in state from per-process throttles and active calls', () => {
  const readme = readText('README.md');
  const privacyPage = readText('client/src/pages/docs/DocsPrivacy.tsx');
  const searchIndex = readText('client/src/lib/docs-search-text.ts');

  assert.equal(readme.includes('OIDC/CSRF/session secrets are still per process'), false);
  assert.equal(readme.includes('and secrets stay per process'), false);
  assert.ok(
    readme.includes('Sessions, CSRF tokens, and OIDC sign-in state are stored in the shared database'),
    'README must state that sign-in state is stored in the shared database',
  );
  assert.ok(readme.includes('In-memory rate-limit windows, OpenCode token-budget entries, and active-call cancellation are still per process'));
  assert.equal(privacyPage.includes('non-database secrets'), false);
  assert.ok(privacyPage.includes('Sessions, CSRF tokens, and OIDC sign-in state are stored in the'));
  assert.ok(privacyPage.includes('In-memory rate-limit windows, OpenCode token-budget'));
  assert.ok(
    searchIndex.includes('Sessions, CSRF tokens, and OIDC sign-in state are stored in the database'),
    'generated docs search index must match the corrected privacy guide',
  );
  assert.equal(searchIndex.includes('non-database secrets'), false);
});
