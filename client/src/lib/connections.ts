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

export function refreshFailureMessage(connectionLabel: string, error: unknown): string {
  return `Could not refresh ${connectionLabel}. The last verified snapshot was kept. ${errorMessage(error)}`;
}
