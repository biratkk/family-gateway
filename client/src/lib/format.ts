const MICRO_USD = 1_000_000;

export function formatUsd(microUnits: number): string {
  const dollars = microUnits / MICRO_USD;
  if (dollars !== 0 && Math.abs(dollars) < 0.01) return `$${dollars.toFixed(4)}`;
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatUnits(microUnits: number): string {
  return `${formatUsd(microUnits)} (${microUnits.toLocaleString('en-US')} micro-USD)`;
}

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function formatDateTime(iso: string): string {
  return `${dateTimeFormatter.format(new Date(iso))} UTC`;
}

export function formatDate(iso: string): string {
  return `${dateFormatter.format(new Date(iso))} UTC`;
}

export function formatResetTime(iso: string | null, estimated = false): string {
  if (!iso) return 'Reset time unknown';
  return `${estimated ? 'Estimated reset' : 'Resets'} ${formatDateTime(iso)}`;
}

export function nextWeeklyReset(now = new Date()): Date {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceMonday = (new Date(dayStart).getUTCDay() + 6) % 7;
  return new Date(dayStart + (7 - daysSinceMonday) * 24 * 60 * 60 * 1000);
}

export function windowResetLabel(): string {
  return `${dateTimeFormatter.format(nextWeeklyReset())} UTC`;
}

export function formatPercent(value: number): string {
  return `${value}%`;
}

export function currentWindowStartIso(now = new Date()): string {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceMonday = (new Date(dayStart).getUTCDay() + 6) % 7;
  return new Date(dayStart - daysSinceMonday * 24 * 60 * 60 * 1000).toISOString();
}
