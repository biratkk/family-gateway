import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capabilityBadge, sharingCapabilityBadge, WARN_BADGE_CLASS } from '../../client/src/lib/ui.ts';

test('capability badges follow actual capability statuses for current and future supported providers', () => {
  assert.deepEqual(
    capabilityBadge({
      sharing: { capability: 'supported' },
      tracking: { capability: 'supported' },
    }),
    { variant: 'default' },
    'future providers supporting sharing and usage tracking are not marked as warnings',
  );
  assert.deepEqual(
    capabilityBadge({
      sharing: { capability: 'unsupported' },
      tracking: { capability: 'supported' },
    }),
    { variant: 'default' },
    'OpenRouter usage-tracking-only connections keep the supported default badge',
  );
  assert.deepEqual(
    capabilityBadge({
      sharing: { capability: 'supported' },
      tracking: { capability: 'unavailable' },
    }),
    { variant: 'default' },
    'a future supported sharing capability is not marked as a warning',
  );
  assert.deepEqual(
    capabilityBadge({
      sharing: { capability: 'unsupported' },
      tracking: { capability: 'unavailable' },
    }),
    { variant: 'secondary' },
    'currently unsupported Anthropic/OpenAI connections stay quiet and truthful',
  );
});

test('sharing badges are driven by sharing capability status', () => {
  assert.deepEqual(
    sharingCapabilityBadge({ sharing: { capability: 'supported' } }),
    { variant: 'default' },
    'supported sharing becomes a normal supported badge',
  );
  assert.deepEqual(
    sharingCapabilityBadge({ sharing: { capability: 'unsupported' } }),
    { variant: 'outline', className: WARN_BADGE_CLASS },
    'unsupported sharing keeps the warning outline badge',
  );
});
