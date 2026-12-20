export const WARN_BADGE_CLASS = 'badge--warn';

export const WARN_ALERT_CLASS = 'alert--warn';

export const ACCENT_ALERT_CLASS = 'alert--accent';

export type BadgeStyle = { variant: 'default' | 'secondary' | 'destructive' | 'outline'; className?: string };

export function capabilityBadge(label: string): BadgeStyle {
  if (label === 'Usage tracking only') return { variant: 'default' };
  if (label === 'Neither yet') return { variant: 'secondary' };
  return { variant: 'outline', className: WARN_BADGE_CLASS };
}
