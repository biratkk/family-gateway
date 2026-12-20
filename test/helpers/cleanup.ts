export type CleanupAction = {
  label: string;
  run: () => Promise<unknown> | unknown;
};

export type CleanupRegistrar = (label: string, action: () => Promise<unknown> | unknown) => void;

export interface ConnectableClient {
  connect(): Promise<unknown>;
  end(): Promise<unknown>;
}

export async function runCleanupActionsIndependently(actions: readonly CleanupAction[]): Promise<Error[]> {
  const errors: Error[] = [];
  for (const action of actions) {
    try {
      await action.run();
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      errors.push(new Error(`${action.label}: ${normalized.message}`, { cause: normalized }));
    }
  }
  return errors;
}

export async function runWithIndependentCleanup(
  body: (addCleanup: CleanupRegistrar) => Promise<void>,
): Promise<void> {
  const actions: CleanupAction[] = [];
  const addCleanup: CleanupRegistrar = (label, action) => {
    actions.push({ label, run: action });
  };
  let bodyFailed = false;
  let bodyError: unknown;
  try {
    await body(addCleanup);
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  }
  const cleanupErrors = await runCleanupActionsIndependently([...actions].reverse());
  if (bodyFailed && cleanupErrors.length > 0) {
    const primaryMessage = bodyError instanceof Error ? bodyError.message : String(bodyError);
    const cleanupMessage = cleanupErrors.map((error) => error.message).join('; ');
    throw new AggregateError(
      [bodyError, ...cleanupErrors],
      `Test failed (${primaryMessage}) and cleanup failed (${cleanupMessage})`,
      { cause: bodyError },
    );
  }
  if (bodyFailed) throw bodyError;
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, `Cleanup failed: ${cleanupErrors.map((error) => error.message).join('; ')}`);
  }
}

export async function connectTrackedClient<C extends ConnectableClient>(
  addCleanup: CleanupRegistrar,
  label: string,
  client: C,
): Promise<C> {
  try {
    await client.connect();
  } catch (error) {
    try {
      await client.end();
    } catch {
      // The client may not have reached a closable state.
    }
    throw error;
  }
  addCleanup(`close ${label}`, () => client.end());
  return client;
}

export async function trackResource<T>(
  addCleanup: CleanupRegistrar,
  label: string,
  setup: () => Promise<T>,
  teardown: (resource: T) => Promise<unknown>,
): Promise<T> {
  const resource = await setup();
  addCleanup(`close ${label}`, () => teardown(resource));
  return resource;
}

export async function rejectWithTrackedResource<T>(
  addCleanup: CleanupRegistrar,
  label: string,
  operation: () => Promise<T>,
  teardown: (resource: T) => Promise<unknown>,
): Promise<never> {
  const resource = await operation();
  addCleanup(`close ${label}`, () => teardown(resource));
  throw new Error(`Expected ${label} to be rejected, but the operation unexpectedly succeeded.`);
}
