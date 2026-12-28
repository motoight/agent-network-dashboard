/** Dashboard projection of the same /tree contract used by the client.
 * Only forward bounded previews and explicitly actionable, unused queue receipts. */
export type TreeAction = 'recall' | 'tree' | 'retry' | 'transfer';
export type TreeRow = {
  id: string;
  depth: number;
  alias: string;
  node: string;
  status: string;
  preview: string;
  recall?: boolean;
  revision?: string;
  queueState?: 'not_started' | 'transferred' | 'requeued' | 'waiting';
  retry?: boolean;
  transfer?: boolean;
};
export type TaskTree = {
  rows: TreeRow[];
  total: number;
  terminal: number;
  truncated: boolean;
};
export type Recipient = { node: string; alias: string };
export type Intervention = { action: TreeAction; id: string; node: string; revision?: string; target?: string };

export const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_:-][A-Za-z0-9._:-]{0,199}$/.test(v);
const terminal = new Set(['replied', 'failed', 'cancelled', 'expired']);
const pending = new Set(['created', 'delivered', 'acked', 'queued', 'pending']);
export const unfinished = (s: string) => pending.has(s) || s === 'running' || s === 'started';
export const running = (s: string) => s === 'running' || s === 'started';
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function clean(v: unknown, length: number) {
  if (typeof v !== 'string') return '';
  return Array.from(v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim()).slice(0, length).join('');
}
export function preview(v: unknown) {
  if (typeof v !== 'string') return '';
  if (/authorization|bearer\s|password|secret|token|api[_-]?key|private key|(?:sk|ghp|utok|ntok|atok)[_-]|\/api\/files\/|https?:\/\/|密码|密钥|令牌/i.test(v)) return '•••';
  return clean(v, 140);
}

function queueInfo(n: Record<string, unknown>, status: string):
    Pick<TreeRow, 'recall' | 'revision' | 'queueState' | 'retry' | 'transfer'> {
  const q = object(n.queue) ? n.queue : null;
  if (n.started_at || n.recalled_at || n.uncertain || n.late || n.runtime_submitted_at || n.consumed_at ||
      n.turn_id || n.thread_id || q?.uncertain || n.execution_state === 'uncertain' ||
      (object(n.diagnostic) && n.diagnostic.state === 'uncertain') ||
      ['thinking', 'tool', 'responding', 'uncertain'].includes(String(n.stage))) return {};
  if (n.queue != null) {
    if (!q || q.version !== 1 || !['waiting', 'delayed', 'attention', 'not_started'].includes(String(q.phase))) return {};
    const [queued, reported, deadline] = [q.queued_at, q.reported_at, q.deadline_at]
      .map(s => typeof s === 'string' ? Date.parse(s) : NaN);
    if (!(reported >= queued && deadline >= queued) || (q.waiting_ahead != null &&
      (!Number.isSafeInteger(q.waiting_ahead) || Number(q.waiting_ahead) < 0))) return {};
    const revision = q.guarded === true && typeof q.receipt_id === 'string' &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(q.receipt_id) ? q.receipt_id : undefined;
    const allowed = Array.isArray(q.actions) ? q.actions : [];
    const transfer = allowed.includes('transfer') && validId(n.to_node_id);
    if (q.outcome) {
      // A successful replacement closes the original as failed. Keep the
      // status for totals, but show what happened on this row.
      if (status === 'failed' && q.phase === 'not_started' && revision &&
          (q.outcome === 'transferred' || q.outcome === 'requeued')) return { queueState: q.outcome };
      return {};
    }
    if (q.phase === 'not_started') {
      if (status !== 'failed' || !revision) return {};
      return allowed.includes('retry')
        ? { queueState: 'not_started', revision, retry: true, transfer } : { queueState: 'not_started' };
    }
    // The Hub rechecks the deadline and the pending delivery. A waiting
    // handoff must never grant a retry, even when a new recipient is available.
    if (q.phase === 'attention' && revision && transfer && deadline > reported &&
        ['created', 'delivered', 'queued', 'pending'].includes(status) && !n.result_preview) {
      return { queueState: 'waiting', recall: true, revision, transfer: true };
    }
  }
  return pending.has(status) && !n.result_preview ? { recall: true } : {};
}

export function parseTree(payload: unknown, taskId: string, network: string): TaskTree | null {
  if (!object(payload) || payload.ok !== true || !object(payload.root) || !object(payload.summary) ||
      !Array.isArray(payload.children) || !validId(taskId) || !network || network === 'all') return null;
  const { root, children, summary } = payload;
  if (root.task_id !== taskId || root.depth !== 0 || root.network_id !== network ||
      children.length > 64 || summary.total !== children.length || typeof summary.truncated !== 'boolean') return null;
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  function add(n: unknown, depth: number) {
    if (!object(n) || depth > 3 || n.depth !== depth || n.network_id !== network ||
        !validId(n.task_id) || seen.has(n.task_id) || typeof n.status !== 'string' || !/^[a-z_]{1,32}$/.test(n.status)) return;
    seen.add(n.task_id);
    const info = depth ? queueInfo(n, n.status) : {};
    rows.push({
      id: n.task_id, depth, alias: clean(n.to_name, 100), node: validId(n.to_node_id) ? n.to_node_id : '',
      status: n.status, preview: info.queueState ? preview(n.content_preview) || preview(n.result_preview)
        : preview(n.result_preview) || preview(n.content_preview),
      ...info,
    });
    for (const child of children) if (object(child) && child.parent_task_id === n.task_id) add(child, depth + 1);
  }
  add(root, 0);
  const ended = rows.slice(1).filter(r => terminal.has(r.status)).length;
  if (rows.length !== children.length + 1 || summary.terminal !== ended) return null;
  return { rows, total: children.length, terminal: ended, truncated: summary.truncated };
}

export function idleRecipients(sessions: unknown, network: string, row: TreeRow): Recipient[] {
  if (!network || !row.node || !Array.isArray(sessions)) return [];
  const found = new Map<string, Recipient>();
  for (const s of sessions) {
    if (!object(s) || s.network_id !== network || s.status !== 'idle' || !validId(s.node_id) ||
        s.node_id === row.node || !clean(s.alias, 100) || s.alias === row.alias) continue;
    found.set(s.node_id, { node: s.node_id, alias: clean(s.alias, 100) });
  }
  return [...found.values()].sort((a, b) => a.alias.localeCompare(b.alias));
}

// Derive the URL and body from a fresh authorized tree, never from a free-form endpoint.
export function intervention(tree: TaskTree, input: unknown) {
  if (!object(input) || input.confirm !== true || !validId(input.id)) return null;
  const row = tree.rows.find(r => r.id === input.id);
  if (!row || input.node !== row.node) return null;
  const path = '/api/tasks/' + encodeURIComponent(row.id);
  if (input.action === 'tree' && row.depth === 0 && tree.rows.some(r => unfinished(r.status))) {
    return { path: path + '/tree/recall', body: {} };
  }
  if (!row.depth) return null;
  if (input.action === 'recall' && row.recall) return { path: path + '/recall', body: {} };
  if (!row.revision || input.revision !== row.revision) return null;
  const body = { receipt_id: row.revision, confirm: true };
  if (input.action === 'retry' && row.retry) return { path: path + '/queue/retry', body };
  if (input.action === 'transfer' && row.transfer && validId(input.target) && input.target !== row.node) {
    return { path: path + '/queue/transfer', body: { ...body, target_node_id: input.target } };
  }
  return null;
}
