export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export class ManualClock implements Clock {
  private current: Date;

  constructor(start: Date | string) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(date: Date | string): void {
    this.current = new Date(date);
  }

  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export interface UsageWindow {
  start: string;
  end: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function weekWindow(at: Date): UsageWindow {
  const dayStart = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const daysSinceMonday = (new Date(dayStart).getUTCDay() + 6) % 7;
  const start = dayStart - daysSinceMonday * DAY_MS;
  return {
    start: new Date(start).toISOString(),
    end: new Date(start + WEEK_MS).toISOString(),
  };
}

export function sameWindow(a: UsageWindow, b: UsageWindow): boolean {
  return a.start === b.start && a.end === b.end;
}

export function windowIsCurrent(window: UsageWindow, now: Date): boolean {
  const ms = now.getTime();
  return ms >= Date.parse(window.start) && ms < Date.parse(window.end);
}

export function addMs(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

export function addDays(date: Date, days: number): Date {
  return addMs(date, days * DAY_MS);
}

export function addHours(date: Date, hours: number): Date {
  return addMs(date, hours * 60 * 60 * 1000);
}

export function iso(date: Date): string {
  return date.toISOString();
}

export function formatResetTime(isoDate: string): string {
  const date = new Date(isoDate);
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(date);
}
