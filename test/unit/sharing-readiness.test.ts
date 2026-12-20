import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerList } from '../../src/domain/providers.ts';
import { buildSharingReadiness } from '../../client/src/lib/sharing-readiness.ts';

test('sharing readiness offers a next step only where the provider supports something usable', () => {
  const readiness = buildSharingReadiness(providerList());
  assert.deepEqual(
    readiness.map(({ provider }) => provider.id),
    ['anthropic', 'openai', 'openrouter'],
  );

  for (const provider of ['anthropic', 'openai'] as const) {
    const item = readiness.find((entry) => entry.provider.id === provider);
    assert.ok(item);
    assert.equal(item.nextStep, null);
    assert.equal(item.provider.sharing.capability, 'unsupported');
    assert.ok(item.provider.sharing.reason.length > 0);
  }

  const openRouter = readiness.find((entry) => entry.provider.id === 'openrouter');
  assert.ok(openRouter);
  assert.equal(openRouter.provider.sharing.capability, 'unsupported');
  assert.ok(openRouter.nextStep);
  assert.equal(openRouter.nextStep.to, '/app/providers');
  assert.equal(openRouter.nextStep.label, 'Track OpenRouter usage');
  assert.match(openRouter.nextStep.detail, /does not enable sharing/);
});
