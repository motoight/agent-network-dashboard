import { requireDashboardAuth, getV3UserToken } from '@/app/lib/dashboard-auth';
import { HUB_URL } from '@/app/lib/hub';
import { idleRecipients, intervention, object, parseTree, validId } from '@/app/lib/task-progress';

type Context = { params: Promise<{ id: string }> };
const noCache = { 'Cache-Control': 'private, no-store' };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: noCache });

function upstreamError(status: number, data: unknown) {
  if (status === 401 || status === 403) return fail(status, 'forbidden');
  if (status === 404 && object(data) && data.error === 'task_not_found') return fail(404, 'hidden');
  if ([404, 405, 501].includes(status)) return fail(status, 'legacy');
  if (status === 409) return fail(409, 'changed');
  return fail(502, 'unavailable');
}

async function handle(req: Request, context: Context, write: boolean) {
  const denied = await requireDashboardAuth();
  if (denied) return denied;
  const token = await getV3UserToken();
  if (!token) return fail(403, 'forbidden');
  const { id } = await context.params;
  const params = new URL(req.url).searchParams;
  const network = params.get('network_id');
  const picker = !write && params.get('recipients_for');
  if (!validId(id) || !validId(network) || network === 'all') return fail(400, 'invalid_scope');
  if (write && (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      req.headers.get('sec-fetch-site') === 'cross-site')) return fail(400, 'invalid_input');
  const input: unknown = write ? await req.json().catch(() => null) : null;
  if (write && (!object(input) || input.confirm !== true)) return fail(400, 'invalid_input');
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(12000)]);
  const headers: Record<string,string> = { Authorization: 'Bearer ' + token };
  const etag = req.headers.get('if-none-match');
  if (!write && !picker && etag) headers['If-None-Match'] = etag;
  const fetchHub = (path: string, body?: object) => fetch(HUB_URL + path, {
    signal, cache: 'no-store', redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  try {
    // Re-read with the signed-in user's token before any write. A stale child,
    // a completed task or a replaced queue ticket must not trigger another write.
    const res = await fetchHub('/api/tasks/' + encodeURIComponent(id) + '/tree?network_id=' + encodeURIComponent(network));
    const tag = res.headers.get('etag');
    const replyHeaders = tag ? { ...noCache, ETag: tag } : noCache;
    if (!write && res.status === 304 && etag) return new Response(null, { status: 304, headers: replyHeaders });
    const raw: unknown = await res.json().catch(() => null);
    if (!res.ok) return upstreamError(res.status, raw);
    const tree = parseTree(raw, id, network);
    if (!tree) return fail(502, 'invalid_tree');
    const recipients = async (sourceId: unknown) => {
      const source = tree.rows.find(r => r.id === sourceId && r.transfer);
      if (!source) return [];
      const state = await fetchHub('/api/status?light=1&include_node_id=1&network_id=' + encodeURIComponent(network));
      const data: unknown = await state.json().catch(() => null);
      if (!state.ok || !object(data)) throw new Error('status unavailable');
      return idleRecipients(data.sessions, network, source);
    };
    if (picker) return Response.json({ recipients: await recipients(picker) }, { headers: noCache });
    if (!write) return Response.json(tree, { headers: replyHeaders });
    const op = intervention(tree, input);
    if (!op || !object(input)) return fail(409, 'changed');
    if (input.action === 'transfer' && !(await recipients(input.id)).some(r => r.node === input.target)) {
      return fail(409, 'changed');
    }
    const acted = await fetchHub(op.path, op.body);
    const result: unknown = await acted.json().catch(() => null);
    if (!acted.ok) return upstreamError(acted.status, result);
    if (!object(result) || result.ok !== true) return fail(502, 'unverified');
    if (input.action === 'tree') {
      if (result.root_task_id !== id || !Array.isArray(result.recalled) || !Array.isArray(result.already_recalled) ||
          !Array.isArray(result.skipped_terminal)) return fail(502, 'unverified');
      return Response.json({ ok: true, recalled: result.recalled.length, already: result.already_recalled.length,
        skipped: result.skipped_terminal.length, truncated: result.truncated === true }, { headers: noCache });
    }
    if (input.action === 'recall') {
      if (result.task_id !== input.id || !(result.recalled || result.already_recalled)) return fail(502, 'unverified');
      return Response.json({ ok: true, already: result.already_recalled === true }, { headers: noCache });
    }
    if (!validId(result.task_id) || result.task_id === input.id) return fail(502, 'unverified');
    return Response.json({ ok: true, task_id: result.task_id }, { headers: noCache });
  } catch {
    return fail(502, write ? 'unverified' : 'unavailable');
  }
}

export const GET = (req: Request, ctx: Context) => handle(req, ctx, false);
export const POST = (req: Request, ctx: Context) => handle(req, ctx, true);
