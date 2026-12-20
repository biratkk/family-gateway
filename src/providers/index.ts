import type { ProviderId } from '../domain/providers.ts';
import { verifyAnthropic } from './anthropic.ts';
import { verifyOpenAi } from './openai.ts';
import { verifyOpenRouter } from './openrouter.ts';
import type { ProviderVerifier } from './types.ts';

const VERIFIERS: Record<ProviderId, ProviderVerifier> = {
  anthropic: verifyAnthropic,
  openai: verifyOpenAi,
  openrouter: verifyOpenRouter,
};

export function verifierFor(provider: ProviderId): ProviderVerifier {
  return VERIFIERS[provider];
}

export type { ProviderVerifier, VerificationSnapshot, VerifyInput } from './types.ts';
