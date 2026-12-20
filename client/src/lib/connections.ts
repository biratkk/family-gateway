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

export function replaceConnection(connections: ConnectionView[], updated: ConnectionView): ConnectionView[] {
  return connections.map((connection) => (connection.id === updated.id ? updated : connection));
}

export function refreshFailureMessage(connection: ConnectionView, error: unknown): string {
  const kept = connection.usage.needsRefresh
    ? 'This connection has no verified figures yet, so stored figures stay hidden.'
    : 'The last verified snapshot was kept.';
  return `Could not refresh ${connection.label}. ${kept} ${errorMessage(error)}`;
}
