import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGatewayProxy, loadGatewayProxyConfig, writeProxyError, type GatewayProxyHandler } from './_proxy.ts';

let proxy: GatewayProxyHandler | null = null;
try {
  proxy = createGatewayProxy(loadGatewayProxyConfig(process.env));
} catch {
  proxy = null;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!proxy) {
    writeProxyError(res, 503, 'proxy_not_configured', 'The gateway proxy is not configured.');
    return;
  }
  await proxy(req, res);
}
