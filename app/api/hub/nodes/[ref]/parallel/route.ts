import { asOperator, fail, failure, reply } from '@/app/lib/operator-hub';
import { validId } from '@/app/lib/task-progress';
import { capacity } from '@/app/lib/chat-sessions';

type Context = { params: Promise<{ ref: string }> };

export async function GET(req: Request, ctx: Context) {
  return asOperator(req, async ({ network, query, call }) => {
    const { ref } = await ctx.params;
    const alias = query.get('alias');
    if (!validId(ref) || !alias || query.getAll('alias').length !== 1) return fail(400, 'invalid_input');
    const res = await call('/api/nodes/' + encodeURIComponent(ref) + '/config?network_id=' + encodeURIComponent(network));
    if (res.status !== 200) return failure(res);
    const d = res.data;
    if (d.ok !== true || d.node_id !== ref || d.network_id !== network || d.alias !== alias) return fail(409, 'changed');
    // Never expose the node configuration, model, account or worktree.
    return reply({ capacity: capacity(d.multi_session) });
  });
}
