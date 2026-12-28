import { asOperator, fail, failure, reply, type OperatorReply } from '@/app/lib/operator-hub';
import { object, validId } from '@/app/lib/task-progress';

const isToken = (v: unknown) => typeof v === 'string' && /^cmdc_[a-f0-9]{48}$/.test(v);
const name = (s: unknown) => typeof s === 'string' ? s.trim().slice(0, 150) : '';
function configuration(result: OperatorReply, network: string) {
  const { status, data } = result;
  if (status !== 200 || data.ok !== true || data.network_id !== network) return failure(result);
  if (data.default_commander_node_id === null) return reply({ commander: null });
  const node = data.commander;
  if (!object(node) || !validId(node.node_id) || node.node_id !== data.default_commander_node_id || !name(node.alias)) {
    return fail(409, 'changed');
  }
  return reply({ commander: name(node.alias) });
}

function receipt(result: OperatorReply) {
  const { status, data } = result;
  const commander = object(data.commander) ? name(data.commander.alias) : '';
  if (validId(data.task_id) && ((status === 200 && data.ok === true) || (status === 202 && data.queued === true))) {
    return reply({ commander, task_id: data.task_id, queued: status === 202 }, status);
  }
  if (status === 409 && data.error === 'commander_not_configured') return fail(409, 'no_commander');
  if (status === 409 && data.error === 'idempotency_conflict') return fail(409, 'conflict');
  if (status === 428 && data.error === 'confirmation_required') {
    const now = Date.now();
    const until = typeof data.expires_at === 'string' ? Math.min(Date.parse(data.expires_at), now + 120000) : 0;
    // Hubs can send either a list of categories or structured {category, label} reasons.
    const reasons = Array.isArray(data.risk_reasons) ? data.risk_reasons.map(r => object(r) ? r.category : r) : [];
    if (!(until > now) || !isToken(data.confirm_token) || !commander || !reasons.length ||
      !reasons.every(r => typeof r === 'string' && /^[a-z_]{1,64}$/.test(r))) return fail(502, 'invalid_confirmation');
    return reply({ commander, risk_reasons: reasons, confirm_token: data.confirm_token, expires_at: until }, 428);
  }
  return failure(result);
}

async function command(req: Request) {
  return asOperator(req, async ({ network, query, input, call }) => {
    const net = encodeURIComponent(network);
    const config = '/api/networks/' + net + '/commander';
    const list = query.get('list');
    if (req.method === 'POST') {
      const { client_request_id: id, text, confirm_token: token, scope = {} } = input;
      if (typeof id !== 'string' || !/^dreq_[a-zA-Z0-9_-]{16,96}$/.test(id) || !object(scope) ||
        typeof text !== 'string' || !text.trim() || text.trim().length > 10000 ||
        ('team_id' in scope && !validId(scope.team_id)) || ('project_id' in scope && !validId(scope.project_id)) ||
        (token !== undefined && !isToken(token))) return fail(400, 'invalid_input');
      return receipt(await call('/api/command', {
        network_id: network, text: text.trim(), client_request_id: id,
        scope: { team_id: scope.team_id, project_id: scope.project_id }, confirm_token: token,
      }));
    }
    if (req.method === 'PUT' || list === 'recipients') {
      const me = await call('/api/auth/me');
      const { user, credential, networks } = me.data;
      if (me.status !== 200 || !object(user) || (object(credential) && credential.kind === 'node') ||
          (user.role !== 'admin' && !(Array.isArray(networks) && networks.some(n => object(n) &&
            n.network_id === network && (n.member_role === 'owner' || n.member_role === 'admin'))))) {
        return fail(403, 'admin_only');
      }
      const state = await call('/api/status?light=1&include_node_id=1&network_id=' + net);
      if (state.status !== 200 || !Array.isArray(state.data.sessions)) return failure(state);
      const items = state.data.sessions.flatMap(s => object(s) && s.network_id === network &&
        validId(s.node_id) && name(s.alias) ? [{ id: s.node_id, name: name(s.alias) }] : []);
      if (req.method === 'GET') return reply({ items });
      const id = input.default_commander_node_id;
      if (!validId(id) || !items.some(item => item.id === id)) return fail(400, 'invalid_input');
      const current = await call(config);
      if (current.status !== 200 || current.data.ok !== true || current.data.network_id !== network ||
          current.data.default_commander_node_id !== null) return fail(409, 'changed');
      return configuration(await call(config, { default_commander_node_id: id }, 'PUT'), network);
    }
    if (!list) return configuration(await call(config), network);
    if (list !== 'teams' && list !== 'projects') return fail(400, 'invalid_input');
    const result = await call(list === 'teams' ? '/api/networks/' + net + '/agent-teams'
      : '/api/requirements/projects?network_id=' + net);
    const rows = result.data[list];
    if (result.status !== 200 || result.data.ok !== true || result.data.network_id !== network ||
        !Array.isArray(rows)) return failure(result);
    return reply({ items: rows.flatMap(r => object(r) && validId(r.id) && name(r.name) && !r.archived
      ? [{ id: r.id, name: name(r.name), lead: list === 'teams' && object(r.lead) ? name(r.lead.alias) : '' }] : []) });
  });
}
export { command as GET, command as PUT, command as POST };
