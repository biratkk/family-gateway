import type { ProviderInfo } from './types.ts';

export interface ReadinessNextStep {
  label: string;
  to: string;
  detail: string;
}

export interface ProviderReadiness {
  provider: ProviderInfo;
  nextStep: ReadinessNextStep | null;
}

function nextStepFor(provider: ProviderInfo): ReadinessNextStep | null {
  if (provider.sharing.capability === 'supported') return null;
  if (provider.tracking.capability !== 'supported') return null;
  return {
    to: '/app/providers',
    label: `Track ${provider.name} usage`,
    detail: `Connect or refresh your own ${provider.name} key to see tracked spend and any provider-reported limit. Usage tracking does not enable sharing.`,
  };
}

export function buildSharingReadiness(providers: readonly ProviderInfo[]): ProviderReadiness[] {
  return providers.map((provider) => ({
    provider,
    nextStep: nextStepFor(provider),
  }));
}
