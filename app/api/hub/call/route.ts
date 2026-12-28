import { asOperator, fail, failure, reply } from '@/app/lib/operator-hub';
import { object, preview, unfinished, validId } from '@/app/lib/task-progress';

const requestId = (v: unknown): v is string => typeof v === 'string' && /^dreq_[a-f0-9]{32}$/.test(v);
const label = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 200 && !/[\r\n]/.test(v);
// Text-to-speech is audible to bystanders. Omit sensitive lines and opaque payloads before truncation.
function speakable(raw: string) {
  if (/(?:验证码|凭据|口令|私钥|身份证|银行卡|确认发送|确认发出|confirm\s+send|cookie|passwd|session[_ -]?id|api key|private[_-]key|[a-z0-9_+/=]{28}|\d{15}|\x60|[<>]|www\.|\/api\/)/i.test(raw)) return '';
  const text = preview(raw);
  return text === '•••' ? '' : text;
}
function voiceMeta(raw: unknown, request: string, node: string) {
  if (typeof raw !== 'string') return false;
  try {
    const meta = JSON.parse(raw);
    return meta?.auth_origin === 'user' && meta.voice_call === true &&
      meta.client_request_id === request && meta.voice_target_id === node;
  } catch { return false; }
}

// The browser handles speech. Only confirmed text goes to Hub, never raw audio or provider credentials.
export async function POST(req: Request) {
  return asOperator(req, async ({ network, input, call }) => {
    const { op, alias, node, sender, request, text, task, turn, thread } = input;
    const net = encodeURIComponent(network);
    if (!label(alias) || !validId(node)) return fail(400, 'invalid_input');
    if (op === 'connect') {
      const [me, config, live] = await Promise.all([
        call('/api/auth/me'), call('/api/voice/config?network_id=' + net),
        call('/api/status?light=1&include_node_id=1&network_id=' + net + '&node_id=' + encodeURIComponent(node)),
      ]);
      if (config.status !== 200) return failure(config);
      if (config.data.voice_tasks_v1 !== true) return fail(501, 'legacy');
      if (me.status !== 200 || !object(me.data.user) || !label(me.data.user.username)) return failure(me);
      if (live.status !== 200 || !Array.isArray(live.data.sessions)) return failure(live);
      const match = live.data.sessions.find(s => object(s) && s.network_id === network &&
        s.node_id === node && s.alias === alias);
      return match ? reply({ sender: me.data.user.username, offline: match.status === 'offline' }) : fail(409, 'changed');
    }
    if (!requestId(request) || !label(sender)) return fail(400, 'invalid_input');
    if (op === 'send') {
      if (input.confirm !== true || !labelText(text, 4000)) return fail(400, 'invalid_input');
      const result = await call('/api/voice/tasks', {
        network_id: network, alias, from: sender, task: text.trim(), priority: 'high',
        meta: { source: 'dashboard-chat', client_request_id: request, voice_target_id: node },
      });
      const { data, status } = result;
      if (!((status === 200 && data.ok === true) || (status === 202 && data.queued === true))) return failure(result);
      const to = data.actual_to;
      if (!validId(data.task_id) || !object(to) || to.network_id !== network ||
          to.alias !== alias || to.to_node_id !== node) return fail(502, 'unverified');
      return reply({ task: data.task_id, queued: status === 202,
        control: data.voice_control_v1 === true && data.idempotent_replay !== true }, status);
    }
    if (!validId(task)) return fail(400, 'invalid_input');
    if (op === 'receipt') {
      const res = await call('/api/tasks?network_id=' + net + '&task_id=' + encodeURIComponent(task) + '&limit=1&skip_stats=1');
      if (res.status !== 200 || res.data.ok !== true || !Array.isArray(res.data.tasks)) return failure(res);
      const row = res.data.tasks[0];
      // A reply from the same chat is not enough: match the exact delivery and original human.
      if (!object(row) || row.network_id !== network || row.task_id !== task || row.to_name !== alias ||
          row.to_node_id !== node || row.from_node_id || row.from_name !== sender ||
          !voiceMeta(row.meta_json, request, node)) return fail(409, 'changed');
      if (typeof row.status !== 'string' || !(unfinished(row.status) ||
          ['replied', 'failed', 'expired', 'cancelled'].includes(row.status))) return fail(502, 'unverified');
      const active = unfinished(row.status) && row.consumed_at && validId(row.turn_id) && validId(row.thread_id);
      const result = row.status === 'replied' && typeof row.result === 'string' ? row.result : '';
      const start = '[' + alias + '] ';
      const summary = speakable(result.startsWith(start) ? result.slice(start.length) : result);
      return reply({ status: row.status, summary,
        ...(active ? { turn: row.turn_id, thread: row.thread_id } : {}) });
    }
    // Never reinterpret an unconfirmed steer as a second task. Hub checks the exact owner,
    // credential, agent, task and consumed turn again before relaying the operation.
    if ((op !== 'steer' && op !== 'interrupt') || input.confirm !== true || !validId(thread) || !validId(turn) ||
        !requestId(input.controlRequest) || (op === 'steer' ? !labelText(text, 1200) : text !== '')) {
      return fail(400, 'invalid_input');
    }
    const control = await call('/api/voice/control', {
      network_id: network, task_id: task, node_id: node, thread_id: thread, turn_id: turn,
      operation: op, request_id: input.controlRequest, text,
    });
    if (control.status === 200 && control.data.ok === true && control.data.result === 'applied') return reply({ applied: true });
    if (control.status === 409 && control.data.result !== 'changed') return fail(409, 'unverified');
    return failure(control);
  });
}

function labelText(v: unknown, max: number): v is string {
  return typeof v === 'string' && !!v.trim() && v.length <= max;
}
