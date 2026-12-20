import { formatDateTime } from './format.ts';
import type { ConnectionView, ConnectionUsage } from './types.ts';

export type UsageSnapshotState = 'limit-unknown' | 'unverified' | 'expired' | 'fresh';

export function isPastTimestamp(iso: string | null, now = new Date()): boolean {
  if (!iso) return false;
  const time = Date.parse(iso);
  return Number.isFinite(time) && time <= now.getTime();
}

export function usageSnapshotState(
  connection: Pick<ConnectionView, 'tracking' | 'usage'>,
  now = new Date(),
): UsageSnapshotState {
  if (connection.tracking.capability !== 'supported') return 'limit-unknown';
  const usage = connection.usage;
  if (usage.needsRefresh) return 'unverified';
  if (!usage.providerLimitKnown || usage.limitUnits === null) return 'limit-unknown';
  if (isPastTimestamp(usage.resetsAt, now)) return 'expired';
  return 'fresh';
}

export function isUsageSnapshotExpired(
  connection: Pick<ConnectionView, 'tracking' | 'usage'>,
  now = new Date(),
): boolean {
  return usageSnapshotState(connection, now) === 'expired';
}

export function formatLastVerified(verifiedAt: string | null): string {
  return verifiedAt ? `Last verified ${formatDateTime(verifiedAt)}` : 'Last verified time unknown';
}

export function formatExpiredReset(usage: ConnectionUsage): string {
  if (!usage.resetsAt) return 'Reset time unknown';
  return `${usage.resetTimeEstimated ? 'Estimated reset' : 'Reset'} ${formatDateTime(usage.resetsAt)} expired`;
}
