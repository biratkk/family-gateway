export const WARN_BADGE_CLASS = 'badge--warn';

export const WARN_ALERT_CLASS = 'alert--warn';

export const ACCENT_ALERT_CLASS = 'alert--accent';

export type BadgeStyle = { variant: 'default' | 'secondary' | 'destructive' | 'outline'; className?: string };

type CapabilityState = 'supported' | 'unsupported' | 'unavailable';

export interface CapabilityPair {
  sharing: { capability: CapabilityState };
  tracking: { capability: CapabilityState };
}

export function capabilityBadge(capability: CapabilityPair): BadgeStyle {
  const hasSupportedCapability =
    capability.sharing.capability === 'supported' || capability.tracking.capability === 'supported';
  return hasSupportedCapability ? { variant: 'default' } : { variant: 'secondary' };
}

export function sharingCapabilityBadge(capability: Pick<CapabilityPair, 'sharing'>): BadgeStyle {
  if (capability.sharing.capability === 'supported') return { variant: 'default' };
  return { variant: 'outline', className: WARN_BADGE_CLASS };
}
