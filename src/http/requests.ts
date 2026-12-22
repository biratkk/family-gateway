import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, requireMutation, requireSession } from '../auth/guards.ts';
import {
  cancelRequest,
  createRequest,
  declineRequest,
  listGroupRequests,
  listRequestsForUser,
} from '../domain/requests.ts';
import type { ApiRequest } from './request.ts';
import { json } from './response.ts';

export async function getRequests(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  return json(200, { requests: await listRequestsForUser(ctx, session.user.id) }, { 'cache-control': 'no-store' });
}

export async function getGroupRequests(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  return json(
    200,
    { requests: await listGroupRequests(ctx, request.params.groupId!, session.user.id) },
    { 'cache-control': 'no-store' },
  );
}

export async function postRequest(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const created = await createRequest(ctx, request.params.groupId!, session.user.id, {
    recipientId: request.body.recipientId,
    provider: request.body.provider,
    percent: request.body.percent,
    message: request.body.message,
  });
  return json(201, { request: created });
}

export async function postCancelRequest(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  return json(200, {
    request: await cancelRequest(ctx, request.params.groupId!, request.params.requestId!, session.user.id),
  });
}

export async function postDeclineRequest(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  return json(200, {
    request: await declineRequest(ctx, request.params.groupId!, request.params.requestId!, session.user.id),
  });
}
