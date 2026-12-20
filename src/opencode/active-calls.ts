import type { Db } from '../db/app-db.ts';

export type OpenCodeCancelReason =
  | 'downstream_closed'
  | 'credential_revoked'
  | 'connection_disconnected'
  | 'provider_timeout';

export interface OpenCodeActiveCall {
  cancel(reason: OpenCodeCancelReason): void;
  reason(): OpenCodeCancelReason | null;
  unregister(): void;
}

interface ActiveCallEntry {
  credentialId: string;
  connectionId: string;
  cancel(reason: OpenCodeCancelReason): void;
}

const registries = new WeakMap<Db, Set<ActiveCallEntry>>();

function registryFor(db: Db): Set<ActiveCallEntry> {
  const existing = registries.get(db);
  if (existing) return existing;
  const created = new Set<ActiveCallEntry>();
  registries.set(db, created);
  return created;
}

export function registerOpenCodeCall(
  db: Db,
  input: {
    credentialId: string;
    connectionId: string;
    onCancel: (reason: OpenCodeCancelReason) => void;
  },
): OpenCodeActiveCall {
  const registry = registryFor(db);
  let cancelledWith: OpenCodeCancelReason | null = null;
  const entry: ActiveCallEntry = {
    credentialId: input.credentialId,
    connectionId: input.connectionId,
    cancel(reason) {
      if (cancelledWith) return;
      cancelledWith = reason;
      input.onCancel(reason);
    },
  };
  registry.add(entry);
  return {
    cancel: (reason) => entry.cancel(reason),
    reason: () => cancelledWith,
    unregister: () => {
      registry.delete(entry);
    },
  };
}

export function cancelOpenCodeCallsForCredential(
  db: Db,
  credentialId: string,
  reason: OpenCodeCancelReason = 'credential_revoked',
): void {
  const registry = registries.get(db);
  if (!registry) return;
  for (const entry of [...registry]) {
    if (entry.credentialId === credentialId) entry.cancel(reason);
  }
}

export function cancelOpenCodeCallsForConnection(
  db: Db,
  connectionId: string,
  reason: OpenCodeCancelReason = 'connection_disconnected',
): void {
  const registry = registries.get(db);
  if (!registry) return;
  for (const entry of [...registry]) {
    if (entry.connectionId === connectionId) entry.cancel(reason);
  }
}
