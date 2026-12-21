import type { AppContext } from '../context.ts';
import { enforceMutationRateLimit, enforceRateLimit, requireMutation, requireSession } from '../auth/guards.ts';
import {
  connectProvider,
  disconnectProvider,
  listConnections,
  refreshConnection,
} from '../domain/connections.ts';
import { providerList } from '../domain/providers.ts';
import type { ApiRequest } from './request.ts';
import { json } from './response.ts';

export async function getProviders(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireSession(request, ctx);
  return json(
    200,
    {
      providers: providerList(),
      connections: await listConnections(ctx, session.user.id),
    },
    { 'cache-control': 'no-store' },
  );
}

export async function postConnection(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  await enforceRateLimit(ctx, `provider-connect:${session.user.id}`, 10, 60_000);
  const connection = await connectProvider(ctx, session.user.id, {
    provider: request.body.provider,
    apiKey: request.body.apiKey,
    label: request.body.label,
  });
  return json(201, { connection });
}

export async function postRefreshConnection(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  const connection = await refreshConnection(ctx, session.user.id, request.params.connectionId!);
  return json(200, { connection });
}

export async function postDisconnectConnection(request: ApiRequest, ctx: AppContext): Promise<Response> {
  const session = await requireMutation(request, ctx);
  await enforceMutationRateLimit(ctx, session.user.id);
  return json(200, await disconnectProvider(ctx, session.user.id, request.params.connectionId!));
}
