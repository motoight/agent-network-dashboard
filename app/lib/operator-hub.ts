import { requireDashboardAuth, getV3UserToken } from './dashboard-auth';
import { HUB_URL } from './hub';
import { object, validId } from './task-progress';

export function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
export const fail = (status: number, error: string) => reply({ error }, status);
export type OperatorReply = { status: number; data: Record<string, unknown> };
type Operator = {
  network: string; query: URLSearchParams; input: Record<string, unknown>;
  updateConfig: (args: Record<string, unknown>) => Promise<unknown>;
  call: (path: string, payload?: object, method?: 'POST' | 'PUT') => Promise<OperatorReply>;
};

// A command or a call is a human action. Never substitute the server's credentials.
export async function asOperator(req: Request, action: (op: Operator) => Promise<Response>) {
  const denied = await requireDashboardAuth();
  if (denied) return denied;
  const token = await getV3UserToken();
  if (!token?.startsWith('utok_')) return fail(403, 'forbidden');
  const query = new URL(req.url).searchParams;
  const network = query.get('network_id');
  if (!validId(network) || network === 'all' || query.getAll('network_id').length !== 1) return fail(400, 'network');
  const write = req.method !== 'GET';
  if (write && (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
    req.headers.get('sec-fetch-site') === 'cross-site')) return fail(400, 'invalid_input');
  const input: unknown = write ? await req.json().catch(() => null) : {};
  if (!object(input) || ('network_id' in input && input.network_id !== network)) return fail(400, 'invalid_input');
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(15000)]);
  const call: Operator['call'] = async (path, payload, method = 'POST') => {
    const res = await fetch(HUB_URL + path, {
      signal, redirect: 'error', cache: 'no-store', method: payload ? method : 'GET',
      headers: { Authorization: 'Bearer ' + token, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const data: unknown = await res.json().catch(() => null);
    return { status: res.status, data: object(data) ? data : {} };
  };
  async function updateConfig(args: Record<string, unknown>) {
    const { HUB_MCP_PATH, MCP_PROTOCOL_VERSION, mcpEnvelope, parseMcpEnvelope } = await import('./hub-mcp');
    const res = await fetch(HUB_URL + HUB_MCP_PATH, {
      signal, redirect: 'error', cache: 'no-store', method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': MCP_PROTOCOL_VERSION },
      body: JSON.stringify(mcpEnvelope('update_node_config', { ...args, network_id: network })),
    });
    if (!res.ok) throw new Error('config update unavailable');
    return parseMcpEnvelope(res);
  }
  try {
    return await action({ network, query, input, call, updateConfig });
  } catch {
    return fail(502, 'unavailable');
  }
}

export function failure({ status, data }: OperatorReply) {
  if ([401, 403].includes(status)) return fail(status, 'forbidden');
  if (status === 404 && typeof data.error === 'string' && !/^(not[ _]found|route_not_found)$/i.test(data.error)) {
    return fail(404, 'missing');
  }
  if ([404, 405, 501].includes(status)) return fail(status, 'legacy');
  if (status === 429) return fail(429, 'busy');
  if (status === 409) return fail(409, 'changed');
  if (status === 400) return fail(400, 'invalid_input');
  return fail(502, 'unavailable');
}
