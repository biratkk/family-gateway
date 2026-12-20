export type ProviderId = 'anthropic' | 'openai' | 'openrouter';
export type SharingCapability = 'supported' | 'unsupported';
export type TrackingCapability = 'supported' | 'unavailable';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  credentialLabel: string;
  credentialPlaceholder: string;
  docsUrl: string;
  sharing: {
    capability: SharingCapability;
    summary: string;
    reason: string;
  };
  tracking: {
    capability: TrackingCapability;
    summary: string;
    reason: string;
  };
  capabilityLabel: 'Sharing and usage tracking' | 'Usage tracking only' | 'Neither yet';
  note: string;
}

export interface ConnectionUsage {
  providerLimitKnown: boolean;
  limitUnits: number | null;
  usedUnits: number | null;
  remainingUnits: number | null;
  remainingCalculated: boolean;
  needsRefresh: boolean;
  resetsAt: string | null;
  resetCadence: string | null;
  resetTimeEstimated: boolean;
  source: 'provider_reported' | 'unknown';
  note: string;
}

export const PROVIDER_IDS: ProviderId[] = ['anthropic', 'openai', 'openrouter'];

export const PROVIDER_CATALOG: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    credentialLabel: 'Anthropic API key',
    credentialPlaceholder: 'sk-ant-…',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
    sharing: {
      capability: 'unsupported',
      summary: 'Sharing not supported',
      reason:
        'Family Gateway does not support allowance sharing for Anthropic and never pools subscription logins. It has not verified or implemented a provider-delegated usage mechanism for member sharing.',
    },
    tracking: {
      capability: 'unavailable',
      summary: 'Usage tracking not available yet',
      reason:
        'Family Gateway verifies the API key but does not read Anthropic usage or limits yet. Nothing is shown as a balance.',
    },
    capabilityLabel: 'Neither yet',
    note: 'API keys are metered per Anthropic account. Connecting one here only proves the key works.',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    credentialLabel: 'OpenAI API key',
    credentialPlaceholder: 'sk-…',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
    sharing: {
      capability: 'unsupported',
      summary: 'Sharing not supported',
      reason:
        'Family Gateway does not support allowance sharing for OpenAI and never pools subscription logins. It has not verified or implemented a provider-delegated usage mechanism for member sharing.',
    },
    tracking: {
      capability: 'unavailable',
      summary: 'Usage tracking not available yet',
      reason:
        'Family Gateway verifies the API key but does not read OpenAI usage or limits yet. Nothing is shown as a balance.',
    },
    capabilityLabel: 'Neither yet',
    note: 'API keys are metered per OpenAI account. Connecting one here only proves the key works.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    credentialLabel: 'OpenRouter API key',
    credentialPlaceholder: 'sk-or-v1-…',
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
    sharing: {
      capability: 'unsupported',
      summary: 'Sharing not verified',
      reason:
        'Family Gateway has no verified provider-supported member-to-member allowance-sharing mechanism for OpenRouter, so sharing stays off. Family Gateway will not spend from a connected key on anyone else’s behalf.',
    },
    tracking: {
      capability: 'supported',
      summary: 'Usage tracking only',
      reason:
        'Family Gateway reads spend and any key limit from OpenRouter. A key limit is a provider limit; when OpenRouter reports no limit, the balance is unknown rather than confirmed.',
    },
    capabilityLabel: 'Usage tracking only',
    note: 'Spend shown comes from OpenRouter’s key endpoint. You can disconnect at any time.',
  },
};

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as string[]).includes(value);
}

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDER_CATALOG[id];
}

export function providerList(): ProviderInfo[] {
  return PROVIDER_IDS.map((id) => PROVIDER_CATALOG[id]);
}
