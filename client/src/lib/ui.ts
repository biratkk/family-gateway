export const WARN_BADGE_CLASS = 'border-warn/40 bg-warn-soft text-warn';

export const WARN_ALERT_CLASS = 'border-warn/50 bg-warn-soft text-warn';

export const ACCENT_ALERT_CLASS = 'border-primary/30 bg-primary/5';

export type BadgeStyle = { variant: 'default' | 'secondary' | 'destructive' | 'outline'; className?: string };

export function capabilityBadge(label: string): BadgeStyle {
  if (label === 'Usage tracking only') return { variant: 'default' };
  if (label === 'Neither yet') return { variant: 'secondary' };
  return { variant: 'outline', className: WARN_BADGE_CLASS };
}
