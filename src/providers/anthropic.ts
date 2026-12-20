import { assertUpstreamOk, fetchUpstream, invalidProviderResponse } from './http.ts';
import type { ProviderVerifier } from './types.ts';

interface ModelsResponse {
  data?: unknown;
}

export const verifyAnthropic: ProviderVerifier = async ({ apiKey, config, fetchImpl, clock }) => {
  const response = await fetchUpstream(
    'Anthropic',
    `${config.upstream.anthropicBaseUrl}/v1/models?limit=1`,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        accept: 'application/json',
      },
    },
    fetchImpl,
    Math.min(config.upstream.requestTimeoutMs, 15_000),
  );
  assertUpstreamOk('Anthropic', response);
  const body = (await response.json().catch(() => null)) as ModelsResponse | null;
  if (!body || !Array.isArray(body.data)) throw invalidProviderResponse('Anthropic');
  return {
    providerLimitUnits: null,
    providerUsedUnits: null,
    providerRemainingUnits: null,
    providerResetAt: null,
    providerLimitSource: 'unknown',
    meta: { verifiedAt: clock.now().toISOString() },
  };
};
