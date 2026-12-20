import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectTrackedClient,
  rejectWithTrackedResource,
  runCleanupActionsIndependently,
  runWithIndependentCleanup,
  trackResource,
  type ConnectableClient,
} from '../helpers/cleanup.ts';

test('independent cleanup runs every action even after failures and aggregates cleanup errors', async () => {
  const events: string[] = [];
  const errors = await runCleanupActionsIndependently([
    { label: 'first', run: () => events.push('first') },
    {
      label: 'second',
      run: () => {
        events.push('second');
        throw new Error('second failed');
      },
    },
    { label: 'third', run: async () => events.push('third') },
  ]);
  assert.deepEqual(events, ['first', 'second', 'third']);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /second: second failed/);

  await assert.rejects(
    runWithIndependentCleanup(async (addCleanup) => {
      addCleanup('first', () => {
        throw new Error('first cleanup failed');
      });
      addCleanup('second', () => undefined);
    }),
    (error: unknown) => error instanceof AggregateError && /first cleanup failed/.test(error.message),
  );
});

test('cleanup failures expose both the primary failure and cleanup failures without masking either', async () => {
  const events: string[] = [];
  const bodyError = new Error('original failure');
  await assert.rejects(
    runWithIndependentCleanup(async (addCleanup) => {
      addCleanup('first registered', () => events.push('first registered'));
      addCleanup('second registered', () => {
        events.push('second registered');
        throw new Error('cleanup failed');
      });
      throw bodyError;
    }),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.cause, bodyError);
      assert.equal(error.errors[0], bodyError);
      assert.equal(error.errors.length, 2);
      assert.match((error.errors[1] as Error).message, /second registered: cleanup failed/);
      assert.match(error.message, /Test failed \(original failure\) and cleanup failed/);
      assert.match(error.message, /second registered: cleanup failed/);
      return true;
    },
  );
  assert.deepEqual(events, ['second registered', 'first registered']);

  const cleanupFreeError = new Error('cleanup-free failure');
  await assert.rejects(
    runWithIndependentCleanup(async (addCleanup) => {
      addCleanup('closes cleanly', () => undefined);
      throw cleanupFreeError;
    }),
    (error: unknown) => error === cleanupFreeError,
  );
});

test('client tracking closes connected clients in cleanup and attempts end after connect failure', async () => {
  const events: string[] = [];
  await runWithIndependentCleanup(async (addCleanup) => {
    const client: ConnectableClient = {
      async connect() {
        events.push('connect success');
      },
      async end() {
        events.push('end success');
      },
    };
    await connectTrackedClient(addCleanup, 'success client', client);
    await assert.rejects(
      connectTrackedClient(addCleanup, 'failed client', {
        async connect() {
          events.push('connect fail');
          throw new Error('connection refused');
        },
        async end() {
          events.push('end failed client');
        },
      }),
      /connection refused/,
    );
    await trackResource(
      addCleanup,
      'resource',
      async () => {
        events.push('resource setup');
        return 'resource';
      },
      async (resource) => {
        events.push(`resource teardown ${resource}`);
      },
    );
  });
  assert.deepEqual(events, [
    'connect success',
    'connect fail',
    'end failed client',
    'resource setup',
    'resource teardown resource',
    'end success',
  ]);
});

test('unexpected success tracks the opened resource for cleanup while rejection propagates the original error', async () => {
  const events: string[] = [];
  await runWithIndependentCleanup(async (addCleanup) => {
    await assert.rejects(
      rejectWithTrackedResource(
        addCleanup,
        'unexpected resource',
        async () => ({ id: 'opened' }),
        async (resource) => {
          events.push(`closed ${resource.id}`);
        },
      ),
      /unexpectedly succeeded/,
    );
    const originalError = new Error('connection refused');
    await assert.rejects(
      rejectWithTrackedResource(
        addCleanup,
        'rejected resource',
        async () => {
          throw originalError;
        },
        async () => {
          events.push('must not close rejected resource');
        },
      ),
      (error: unknown) => error === originalError,
    );
  });
  assert.deepEqual(events, ['closed opened']);
});
