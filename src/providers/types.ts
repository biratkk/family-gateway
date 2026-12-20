import type { Config } from '../config.ts';
import type { Clock } from '../lib/time.ts';

export type FetchLike = typeof fetch;

export interface VerificationSnapshot {
  providerLimitUnits: number | null;
  providerUsedUnits: number | null;
  providerRemainingUnits: number | null;
  providerResetAt: string | null;
  providerLimitSource: 'reported' | 'unknown';
  meta: Record<string, unknown>;
}

export interface VerifyInput {
  apiKey: string;
  config: Config;
  fetchImpl: FetchLike;
  clock: Clock;
}

export type ProviderVerifier = (input: VerifyInput) => Promise<VerificationSnapshot>;
