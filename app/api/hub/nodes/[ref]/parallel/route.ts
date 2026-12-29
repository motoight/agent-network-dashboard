import { asOperator, fail, failure, reply } from '@/app/lib/operator-hub';
import { object, validId } from '@/app/lib/task-progress';
import { change, report, validChange } from '@/app/lib/session-control';

type Context = { params: Promise<{ ref: string }> };

async function handle(req: Request, ctx: Context) {
  return asOperator(req, async ({ network, query, call, input, updateConfig }) => {
    const { ref } = await ctx.params;
    const alias = query.get('alias');
    if (!validId(ref) || !alias || query.getAll('alias').length !== 1) return fail(400, 'invalid_input');
    if (req.method === 'POST' && !validChange(input)) return fail(400, 'invalid_input');
    const res = await call('/api/nodes/' + encodeURIComponent(ref) + '/config?network_id=' + encodeURIComponent(network));
    if (res.status !== 200) return failure(res);
    const d = res.data;
    if (d.ok !== true || d.node_id !== ref || d.network_id !== network || d.alias !== alias) return fail(409, 'changed');
    // Never expose the node configuration, model, account or worktree.
    const state = report(d);
    if (req.method === 'GET') return reply({ capacity: state });
    if (!validChange(input) || !state || state.revision !== input.revision) return fail(409, 'changed');
    if (state.blocked === 'admin') return fail(403, 'forbidden');
    const plan = change(state, input);
    // Do not turn an online change into a restart if capabilities changed.
    if (!plan || plan.mode !== input.mode) return fail(409, 'changed');
    const result = await updateConfig({
      node_id: ref, base_revision: plan.revision,
      patch: { flags: { experimentalMultiSession: { enabled: plan.enabled, maxWriteWorkers: plan.limit } } },
    });
    if (!object(result)) return fail(502, 'unavailable');
    if (result.ok === true && validId(result.update_id)) return reply({ id: result.update_id }, 202);
    if (result.error === 'permission_denied') return fail(403, 'forbidden');
    if (result.error === 'rejected' || result.error === 'invalid_patch') return fail(400, 'rejected');
    if (result.error === 'revision_conflict' || result.error === 'multi_session_unavailable'
      || result.error === 'update_in_flight') return fail(409, 'changed');
    return fail(502, 'unavailable');
  });
}

export { handle as GET, handle as POST };
