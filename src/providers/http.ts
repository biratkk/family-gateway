import { AppError } from '../lib/errors.ts';
import type { FetchLike } from './types.ts';

export const MICRO_USD = 1_000_000;

export function toMicroUsd(amount: number): number {
  return Math.round(amount * MICRO_USD);
}

export function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export async function fetchUpstream(
  providerName: string,
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new AppError(
      502,
      'provider_unreachable',
      `Could not reach ${providerName} to verify the key. Check your connection and try again. Nothing was saved.`,
    );
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError(
      502,
      'provider_redirect_rejected',
      `${providerName} returned a redirect, which Family Gateway does not follow. Nothing was saved.`,
    );
  }
  return response;
}

export function assertUpstreamOk(providerName: string, response: Response): void {
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    throw new AppError(
      400,
      'provider_key_rejected',
      `${providerName} rejected that API key. Check the key and try again. Nothing was saved.`,
    );
  }
  throw new AppError(
    502,
    'provider_error',
    `${providerName} returned an error (HTTP ${response.status}) while verifying the key. Try again later. Nothing was saved.`,
  );
}

export function invalidProviderResponse(providerName: string): AppError {
  return new AppError(
    502,
    'provider_error',
    `${providerName} returned an unexpected response while verifying the key. Nothing was saved.`,
  );
}

export function nextResetAt(cadence: string | null, now: Date): string | null {
  if (!cadence) return null;
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  if (cadence === 'daily') {
    return new Date(Date.UTC(year, month, day + 1)).toISOString();
  }
  if (cadence === 'weekly') {
    const dayOfWeek = now.getUTCDay();
    const daysUntilMonday = ((8 - dayOfWeek) % 7) || 7;
    return new Date(Date.UTC(year, month, day + daysUntilMonday)).toISOString();
  }
  if (cadence === 'monthly') {
    return new Date(Date.UTC(year, month + 1, 1)).toISOString();
  }
  return null;
}
