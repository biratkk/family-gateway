import { apiRequest, errorMessage } from './api.ts';
import type { ConnectionView } from './types.ts';

export async function refreshConnectionSnapshot(
  connectionId: string,
  csrfToken: string | null,
): Promise<ConnectionView> {
  const result = await apiRequest<{ connection: ConnectionView }>(
    `/api/providers/connections/${encodeURIComponent(connectionId)}/refresh`,
    { method: 'POST', csrfToken },
  );
  return result.connection;
}

export interface RefreshedConnection {
  version: number;
  connection: ConnectionView;
}

export function replaceConnection(connections: ConnectionView[], updated: ConnectionView): ConnectionView[] {
  return connections.map((connection) => (connection.id === updated.id ? updated : connection));
}

export function mergeLoadedConnections(
  loaded: ConnectionView[],
  refreshed: ReadonlyMap<string, RefreshedConnection>,
  sinceVersion: number,
): ConnectionView[] {
  return loaded.map((connection) => {
    const update = refreshed.get(connection.id);
    return update && update.version > sinceVersion ? update.connection : connection;
  });
}

export function refreshFailureMessage(connection: ConnectionView, error: unknown): string {
  const kept = connection.usage.needsRefresh
    ? 'This connection has no verified figures yet, so stored figures stay hidden.'
    : 'The last verified snapshot was kept.';
  return `Could not refresh ${connection.label}. ${kept} ${errorMessage(error)}`;
}
