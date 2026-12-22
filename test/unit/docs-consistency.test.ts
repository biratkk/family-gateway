import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');

function readText(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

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
