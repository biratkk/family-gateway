import type { Db } from '../db/app-db.ts';
import { newId } from '../lib/crypto.ts';

export interface UsageEventInput {
  userId: string;
  credentialId: string | null;
  provider: string | null;
  model: string | null;
  tier: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  status: 'completed' | 'failed' | 'rejected';
  errorCode: string | null;
  latencyMs: number | null;
  at: string;
}

export async function recordUsageEvent(db: Db, input: UsageEventInput): Promise<void> {
  const providerReported = input.promptTokens !== null || input.completionTokens !== null;
  await db.run(
    `INSERT INTO usage_events (
      id, user_id, credential_id, share_id, provider, model, tier, prompt_tokens, completion_tokens,
      reserved_units, actual_units, cost_source, status, error_code, latency_ms, created_at
    ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
    [
      newId('use'),
      input.userId,
      input.credentialId,
      input.provider,
      input.model,
      input.tier,
      input.promptTokens,
      input.completionTokens,
      providerReported ? 'provider_reported' : 'gateway_estimate',
      input.status,
      input.errorCode,
      input.latencyMs,
      input.at,
    ],
  );
}
