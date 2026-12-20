import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../client/src/lib/api.ts';
import { mergeLoadedConnections, refreshFailureMessage, replaceConnection } from '../../client/src/lib/connections.ts';
import type { ConnectionView } from '../../client/src/lib/types.ts';

function connectionView(overrides: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id: 'con_1',
    provider: 'openrouter',
    providerName: 'OpenRouter',
    label: 'Legacy key',
    status: 'active',
    credentialHint: 'sk-o…1234',
    capabilityLabel: 'Usage tracking only',
    sharing: { capability: 'unsupported', summary: 'Sharing not supported', reason: 'Not supported.' },
    tracking: { capability: 'supported', summary: 'Usage tracking only', reason: 'Supported.' },
    usage: {
      providerLimitKnown: false,
      limitUnits: null,
      usedUnits: null,
      remainingUnits: null,
      remainingCalculated: false,
      needsRefresh: true,
      resetsAt: null,
      resetCadence: null,
      resetTimeEstimated: false,
      source: 'unknown',
      note: 'Stored usage is hidden until you refresh the connection.',
    },
    note: 'Provider note.',
    createdAt: '2026-01-01T00:00:00.000Z',
    verifiedAt: '2026-01-01T00:00:00.000Z',
    revokedAt: null,
    ...overrides,
  };
}

test('refresh failure wording keeps verified snapshots and hides unverified legacy figures', () => {
  const error = new ApiError(502, 'provider_error', 'OpenRouter refused the key check.');
  const verified = connectionView({
    label: 'Verified key',
    usage: { ...connectionView().usage, needsRefresh: false, source: 'provider_reported' },
  });
  const legacyMessage = refreshFailureMessage(connectionView(), error);
  assert.equal(
    legacyMessage,
    'Could not refresh Legacy key. This connection has no verified figures yet, so stored figures stay hidden. OpenRouter refused the key check.',
  );
  assert.equal(legacyMessage.includes('last verified snapshot was kept'), false);
  assert.equal(
    refreshFailureMessage(verified, error),
    'Could not refresh Verified key. The last verified snapshot was kept. OpenRouter refused the key check.',
  );
});

test('replaceConnection updates only the matching card', () => {
  const first = connectionView({ id: 'con_1', label: 'First' });
  const second = connectionView({ id: 'con_2', label: 'Second' });
  const updated = { ...first, label: 'First updated' };
  assert.deepEqual(replaceConnection([first, second], updated), [updated, second]);
});

test('mergeLoadedConnections keeps refreshes newer than the load', () => {
  const loaded = connectionView({ id: 'con_1', label: 'Old snapshot' });
  const other = connectionView({ id: 'con_2', label: 'Other card' });
  const refreshed = connectionView({ id: 'con_1', label: 'Fresh refresh' });
  const updates = new Map<string, { version: number; connection: ConnectionView }>([
    [refreshed.id, { version: 2, connection: refreshed }],
  ]);
  assert.deepEqual(mergeLoadedConnections([loaded, other], updates, 1), [refreshed, other]);
  assert.deepEqual(mergeLoadedConnections([loaded, other], updates, 2), [loaded, other]);
});
