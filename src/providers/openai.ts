import { assertUpstreamOk, fetchUpstream, invalidProviderResponse } from './http.ts';
import type { ProviderVerifier } from './types.ts';

interface ModelsResponse {
  data?: unknown;
}

export const verifyOpenAi: ProviderVerifier = async ({ apiKey, config, fetchImpl, clock }) => {
  const response = await fetchUpstream(
    'OpenAI',
    `${config.upstream.openaiBaseUrl}/v1/models`,
    { method: 'GET', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } },
    fetchImpl,
    Math.min(config.upstream.requestTimeoutMs, 15_000),
  );
  assertUpstreamOk('OpenAI', response);
  const body = (await response.json().catch(() => null)) as ModelsResponse | null;
  if (!body || !Array.isArray(body.data)) throw invalidProviderResponse('OpenAI');
  return {
    providerLimitUnits: null,
    providerUsedUnits: null,
    providerRemainingUnits: null,
    providerResetAt: null,
    providerLimitSource: 'unknown',
    meta: { verifiedAt: clock.now().toISOString() },
  };
};
