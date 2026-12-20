import { AppError } from '../lib/errors.ts';
import { assertUpstreamOk, fetchUpstream, finiteNonNegative, invalidProviderResponse, nextResetAt, toMicroUsd } from './http.ts';
import type { ProviderVerifier, VerificationSnapshot } from './types.ts';

export const OPENROUTER_BALANCE_PROVENANCE = 2;

interface KeyResponse {
  data?: {
    label?: unknown;
    limit?: unknown;
    limit_remaining?: unknown;
    usage?: unknown;
    limit_reset?: unknown;
    is_free_tier?: unknown;
  };
}

export const verifyOpenRouter: ProviderVerifier = async ({ apiKey, config, fetchImpl, clock }) => {
  const response = await fetchUpstream(
    'OpenRouter',
    `${config.upstream.openrouterBaseUrl}/key`,
    { method: 'GET', headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } },
    fetchImpl,
    Math.min(config.upstream.requestTimeoutMs, 15_000),
  );
  assertUpstreamOk('OpenRouter', response);
  const body = (await response.json().catch(() => null)) as KeyResponse | null;
  if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') {
    throw invalidProviderResponse('OpenRouter');
  }
  const data = body.data;
  const usage = finiteNonNegative(data.usage);
  const limit = finiteNonNegative(data.limit);
  const reportedRemaining = finiteNonNegative(data.limit_remaining);
  const resetCadence = typeof data.limit_reset === 'string' && data.limit_reset.length <= 20 ? data.limit_reset : null;

  const meta: Record<string, unknown> = {
    resetCadence,
    balanceProvenance: OPENROUTER_BALANCE_PROVENANCE,
  };
  if (typeof data.label === 'string' && data.label.length <= 120) meta.keyLabel = data.label;
  if (typeof data.is_free_tier === 'boolean') meta.isFreeTier = data.is_free_tier;

  if (limit !== null) {
    const remaining = reportedRemaining !== null ? reportedRemaining : usage !== null ? Math.max(0, limit - usage) : null;
    if (reportedRemaining === null && remaining !== null) meta.remainingCalculated = true;
    const resetAt = nextResetAt(resetCadence, clock.now());
    if (resetAt) meta.resetTimeEstimated = true;
    const snapshot: VerificationSnapshot = {
      providerLimitUnits: toMicroUsd(limit),
      providerUsedUnits: usage !== null ? toMicroUsd(usage) : null,
      providerRemainingUnits: remaining !== null ? toMicroUsd(remaining) : null,
      providerResetAt: resetAt,
      providerLimitSource: 'reported',
      meta,
    };
    return snapshot;
  }

  if (usage === null) {
    throw new AppError(
      502,
      'provider_error',
      'OpenRouter did not report usage or a limit for that key. Nothing was saved.',
    );
  }
  return {
    providerLimitUnits: null,
    providerUsedUnits: toMicroUsd(usage),
    providerRemainingUnits: null,
    providerResetAt: null,
    providerLimitSource: 'unknown',
    meta,
  };
};
