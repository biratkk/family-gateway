import { Readable, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import type { OpenCodeCaller } from '../domain/opencode-credentials.ts';
import { assertOpenCodeCallerStillActive } from '../domain/opencode-credentials.ts';
import { recordUsageEvent } from '../domain/usage.ts';
import { AppError } from '../lib/errors.ts';
import { registerOpenCodeCall, type OpenCodeCancelReason } from './active-calls.ts';
import type { SanitizedChatRequest } from './chat-request.ts';
import { isDownstreamClosed } from './downstream.ts';
import { OPENCODE_TOKEN_WINDOW_MS, opencodeTokenBudgetKey } from './token-budget.ts';

interface ProviderUsage {
  promptTokens: number | null;
  completionTokens: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_REPORTED_TOKENS = 1_000_000_000;

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_REPORTED_TOKENS
    ? value
    : null;
}

function extractUsage(value: unknown): ProviderUsage | null {
  if (!isRecord(value) || !isRecord(value.usage)) return null;
  const promptTokens = tokenCount(value.usage.prompt_tokens);
  const completionTokens = tokenCount(value.usage.completion_tokens);
  if (promptTokens === null && completionTokens === null) return null;
  return { promptTokens, completionTokens };
}

function mergeUsage(current: ProviderUsage, next: ProviderUsage): ProviderUsage {
  return {
    promptTokens: next.promptTokens ?? current.promptTokens,
    completionTokens: next.completionTokens ?? current.completionTokens,
  };
}

function parseJsonUsage(text: string): ProviderUsage {
  try {
    return extractUsage(JSON.parse(text)) ?? { promptTokens: null, completionTokens: null };
  } catch {
    return { promptTokens: null, completionTokens: null };
  }
}

class SseUsageCollector {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';
  private usage: ProviderUsage = { promptTokens: null, completionTokens: null };

  push(chunk: Buffer): void {
    this.buffer += this.decoder.write(chunk);
    if (this.buffer.length > 1_000_000) this.buffer = '';
    this.drainLines();
  }

  end(): ProviderUsage {
    this.buffer += this.decoder.end();
    if (this.buffer.length <= 1_000_000) this.handleLine(this.buffer);
    this.buffer = '';
    return this.usage;
  }

  private drainLines(): void {
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      this.handleLine(this.buffer.slice(0, newline));
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const extracted = extractUsage(JSON.parse(data));
      if (extracted) this.usage = mergeUsage(this.usage, extracted);
    } catch {
      return;
    }
  }
}

function upstreamErrorFor(status: number, retryAfterHeader: string | null): AppError {
  if (status === 429) {
    const parsed = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    const retryAfterSeconds =
      Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    return new AppError(
      429,
      'provider_rate_limited',
      'OpenRouter rate-limited this call. Wait a moment and try again. No fallback was attempted.',
      retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined,
    );
  }
  if (status === 401 || status === 403) {
    return new AppError(
      502,
      'provider_error',
      `OpenRouter rejected the connected API key for this call (HTTP ${status}). Check your OpenRouter connection and try again. No fallback was attempted.`,
    );
  }
  return new AppError(
    502,
    'provider_error',
    `OpenRouter returned an error (HTTP ${status}). No fallback was attempted.`,
  );
}

async function recordCompleted(
  ctx: AppContext,
  caller: OpenCodeCaller,
  usage: ProviderUsage,
  startedAt: number,
): Promise<void> {
  await recordUsageEvent(ctx.db, {
    userId: caller.userId,
    credentialId: caller.credentialId,
    provider: 'openrouter',
    model: caller.modelSlug,
    tier: caller.tierAlias,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    status: 'completed',
    errorCode: null,
    latencyMs: Date.now() - startedAt,
    at: ctx.clock.now().toISOString(),
  });
}

async function recordFailed(
  ctx: AppContext,
  caller: OpenCodeCaller,
  errorCode: string,
  startedAt: number,
): Promise<void> {
  await recordUsageEvent(ctx.db, {
    userId: caller.userId,
    credentialId: caller.credentialId,
    provider: 'openrouter',
    model: caller.modelSlug,
    tier: caller.tierAlias,
    promptTokens: null,
    completionTokens: null,
    status: 'failed',
    errorCode,
    latencyMs: Date.now() - startedAt,
    at: ctx.clock.now().toISOString(),
  });
}

function abortedError(reason: string | null): AppError {
  const chargesNote = 'Cancellation was best effort; tokens or charges already incurred cannot be undone.';
  if (reason === 'credential_revoked') {
    return new AppError(
      403,
      'credential_revoked',
      `This gateway credential was revoked while the call was in progress. ${chargesNote}`,
    );
  }
  if (reason === 'connection_disconnected') {
    return new AppError(
      403,
      'connection_disconnected',
      `The OpenRouter connection was disconnected while the call was in progress. ${chargesNote}`,
    );
  }
  if (reason === 'provider_timeout') {
    return new AppError(
      504,
      'provider_timeout',
      `OpenRouter did not finish the call within the configured timeout. ${chargesNote}`,
    );
  }
  return new AppError(502, 'request_aborted', `The call was aborted before completion. ${chargesNote}`);
}

export async function proxyOpenCodeChatCompletion(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  caller: OpenCodeCaller,
  sanitized: SanitizedChatRequest,
  tokenReservationId: number | null,
): Promise<void> {
  const startedAt = Date.now();
  const controller = new AbortController();
  let abortReason: string | null = null;
  let finalized = false;
  let cancelUpstreamBody: ((reason: string) => void) | null = null;
  let transform: Transform | null = null;

  const abortWith = (reason: OpenCodeCancelReason | string) => {
    if (finalized) return;
    if (!abortReason) abortReason = reason;
    controller.abort(reason);
    cancelUpstreamBody?.(reason);
    if (transform && !transform.destroyed) transform.destroy(new Error(`aborted:${reason}`));
  };
  const onDownstreamClosed = () => abortWith('downstream_closed');
  const activeCall = registerOpenCodeCall(ctx.db, {
    credentialId: caller.credentialId,
    connectionId: caller.connectionId,
    onCancel: (reason) => abortWith(reason),
  });
  const timeout = setTimeout(() => abortWith('provider_timeout'), ctx.config.upstream.requestTimeoutMs);
  timeout.unref?.();
  request.raw.once('aborted', onDownstreamClosed);
  reply.raw.once('close', onDownstreamClosed);

  let finalizePromise: Promise<void> | null = null;
  const finalize = (failed: boolean, errorCode: string | null, usage?: ProviderUsage): Promise<void> => {
    if (finalized) return finalizePromise ?? Promise.resolve();
    finalized = true;
    clearTimeout(timeout);
    request.raw.off('aborted', onDownstreamClosed);
    reply.raw.off('close', onDownstreamClosed);
    activeCall.unregister();
    if (failed) {
      finalizePromise = recordFailed(ctx, caller, errorCode ?? abortReason ?? 'provider_stream_error', startedAt);
    } else {
      const reportedUsage = usage ?? { promptTokens: null, completionTokens: null };
      finalizePromise = recordCompleted(ctx, caller, reportedUsage, startedAt);
      if (
        tokenReservationId !== null &&
        reportedUsage.promptTokens !== null &&
        reportedUsage.completionTokens !== null
      ) {
        const actualTokens = reportedUsage.promptTokens + reportedUsage.completionTokens;
        if (Number.isSafeInteger(actualTokens)) {
          ctx.rateLimiter.reconcile(
            opencodeTokenBudgetKey(caller.userId),
            tokenReservationId,
            actualTokens,
            OPENCODE_TOKEN_WINDOW_MS,
          );
        }
      }
    }
    return finalizePromise;
  };

  if (isDownstreamClosed(request.raw, reply.raw)) {
    const error = abortedError('downstream_closed');
    await finalize(true, error.code);
    throw error;
  }
  if (abortReason || controller.signal.aborted) {
    const error = abortedError(abortReason);
    await finalize(true, error.code);
    throw error;
  }
  let dispatchProviderKey: string;
  try {
    dispatchProviderKey = await assertOpenCodeCallerStillActive(ctx, caller);
  } catch (error) {
    await finalize(true, error instanceof AppError ? error.code : 'credential_revoked');
    throw error;
  }
  if (abortReason || controller.signal.aborted) {
    const error = abortedError(abortReason);
    await finalize(true, error.code);
    throw error;
  }

  let upstream: Response;
  try {
    upstream = await ctx.fetchImpl(`${ctx.config.upstream.openrouterBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${dispatchProviderKey}`,
        'content-type': 'application/json',
        accept: sanitized.stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify(sanitized.upstreamBody),
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch {
    if (abortReason) {
      const error = abortedError(abortReason);
      await finalize(true, error.code);
      throw error;
    }
    await finalize(true, 'provider_unreachable');
    throw new AppError(
      502,
      'provider_unreachable',
      'Could not reach OpenRouter for this call. Check your connection and try again. No fallback was attempted.',
    );
  }

  cancelUpstreamBody = (reason) => {
    upstream.body?.cancel(reason).catch(() => undefined);
  };

  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => undefined);
    await finalize(true, 'provider_redirect_rejected');
    throw new AppError(
      502,
      'provider_redirect_rejected',
      'OpenRouter returned a redirect, which Family Gateway does not follow. No fallback was attempted.',
    );
  }

  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    const error = upstreamErrorFor(upstream.status, upstream.headers.get('retry-after'));
    await finalize(true, error.code);
    throw error;
  }

  if (!sanitized.stream) {
    let text: string;
    try {
      text = await upstream.text();
    } catch {
      if (abortReason) {
        const error = abortedError(abortReason);
        await finalize(true, error.code);
        throw error;
      }
      await finalize(true, 'provider_unreachable');
      throw new AppError(502, 'provider_unreachable', 'OpenRouter interrupted the response. Try again.');
    }
    await finalize(false, null, parseJsonUsage(text));
    reply.header('Cache-Control', 'no-store');
    reply.type('application/json; charset=utf-8');
    return reply.send(text);
  }

  if (!upstream.body) {
    await finalize(true, 'provider_empty_response');
    throw new AppError(502, 'provider_error', 'OpenRouter returned an empty stream. Try again.');
  }

  const collector = new SseUsageCollector();
  const streamTransform = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      collector.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback(null, chunk);
    },
    flush(callback) {
      const usage = collector.end();
      void finalize(false, null, usage).then(
        () => callback(),
        () => callback(),
      );
    },
    destroy(error, callback) {
      if (error) {
        void finalize(true, abortReason ?? 'provider_stream_error').then(
          () => callback(error),
          () => callback(error),
        );
        return;
      }
      callback(error);
    },
  });
  transform = streamTransform;
  const source = Readable.fromWeb(upstream.body as never);
  cancelUpstreamBody = (reason) => {
    upstream.body?.cancel(reason).catch(() => undefined);
    if (!source.destroyed) source.destroy(new Error(`aborted:${reason}`));
    if (!streamTransform.destroyed) streamTransform.destroy(new Error(`aborted:${reason}`));
  };
  source.on('error', () => {
    if (!streamTransform.destroyed) streamTransform.destroy(new Error('Upstream stream failed.'));
  });
  streamTransform.once('close', () => {
    void finalize(true, abortReason ?? 'stream_closed').catch(() => undefined);
  });

  reply.header('Content-Type', 'text/event-stream; charset=utf-8');
  reply.header('Cache-Control', 'no-cache, no-store');
  reply.header('X-Accel-Buffering', 'no');
  return reply.send(source.pipe(streamTransform));
}
