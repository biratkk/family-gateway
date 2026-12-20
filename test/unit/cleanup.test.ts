import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectTrackedClient,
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

test('cleanup failures never mask the original body failure and run in LIFO order', async () => {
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
    (error: unknown) => error === bodyError,
  );
  assert.deepEqual(events, ['second registered', 'first registered']);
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
