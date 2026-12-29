import { object, unfinished, validId } from './task-progress';

export type ChatSlot = {
  slot: number; phase: 'running' | 'verifying' | 'repairing'; task_ref?: string;
};
export type ChatCapacity = {
  enabled: boolean; limit: number; slots: ChatSlot[]; waiting: number; live: boolean;
  images: boolean; attachments: boolean;
};
export type SessionTask = {
  task_id: string; status: string; network_id?: string; to_name: string; to_node_id?: string | null;
  from_name: string; from_node_id?: string | null; content: string; queue?: Record<string, unknown> | null;
  stage?: string; runtime_submitted_at?: string; consumed_at?: string; thread_id?: string;
  turn_id?: string; late?: boolean; result?: string; reply?: string;
  meta_json?: string | null;
};

export const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

// Same v1 contract as the client. The live pool can still be finishing work
// in the previous slots after its limit has been reduced.
export function capacity(input: unknown): ChatCapacity | null {
  if (!object(input) || input.version !== 1 || input.primary_slot !== 1) return null;
  const { enabled, max_slots: limit, slots: raw, waiting, blocked } = input;
  const live = input.live_resize_max === 8;
  if (typeof enabled !== 'boolean' || !integer(limit, 1, live ? 8 : 4) || enabled !== (limit > 1)
    || !integer(waiting, 0, 1000) || !Array.isArray(raw) || raw.length > (live ? 8 : limit)
    || (!enabled && (waiting || raw.length))
    || (blocked !== undefined && (enabled || (blocked !== 'runtime' && blocked !== 'workspace')))) return null;
  const slots: ChatSlot[] = [];
  for (const item of raw) {
    if (!object(item)) return null;
    const { slot, phase, task_ref } = item;
    if (!integer(slot, 1, live ? 8 : limit) || slots.some(s => s.slot === slot)
      || (phase !== 'running' && phase !== 'verifying' && phase !== 'repairing')) return null;
    slots.push({ slot, phase, task_ref: typeof task_ref === 'string' && /^[a-f0-9]{16}$/.test(task_ref) ? task_ref : undefined });
  }
  return { enabled, limit, waiting, slots: slots.sort((a, b) => a.slot - b.slot), live,
    images: live && enabled && input.image_workers === true,
    attachments: live && enabled && input.attachment_workers === true };
}

export function displaySlots({ limit, slots }: ChatCapacity) {
  const numbers = Array.from({ length: limit }, (_, i) => i + 1);
  return numbers.concat(slots.filter(s => s.slot > limit).map(s => s.slot));
}

export function inScope(t: SessionTask, network: string, alias: string, node: string) {
  return t.network_id === network && t.to_name === alias && t.to_node_id === node
    && unfinished(t.status) && validId(t.task_id) && !t.task_id.startsWith('tmp-');
}

// The snapshot contains opaque references. Resolve only against already
// visible work; never look up an unknown task or guess by list position.
export async function resolveRefs(ids: string[]) {
  const refs = new Map<string, string | null>();
  if (!globalThis.crypto?.subtle) return refs;
  const encoder = new TextEncoder();
  await Promise.all(ids.map(async id => {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(id));
    const ref = Array.from(new Uint8Array(digest, 0, 8), b => b.toString(16).padStart(2, '0')).join('');
    refs.set(ref, refs.has(ref) ? null : id);
  }));
  return refs;
}

export const primaryCommand = /^\s*\/(?:main|主会话)\s+(?=\S)/i;

export function queueReceipt(t: SessionTask, now: number) {
  const q = t.queue;
  if (!q || q.version !== 1 || typeof q.phase !== 'string' || !['waiting', 'delayed', 'attention'].includes(q.phase)
    || !unfinished(t.status) || t.status === 'started' || t.reply || t.result || t.stage === 'tool'
    || t.stage === 'thinking' || t.stage === 'responding' || t.consumed_at || t.runtime_submitted_at
    || t.thread_id || t.turn_id || t.late || q.outcome) return;
  const [queued, reported, deadline] = [q.queued_at, q.reported_at, q.deadline_at]
    .map(v => typeof v === 'string' ? Date.parse(v) : NaN);
  if (!(queued <= reported && reported <= deadline && deadline > now)) return;
  return { ahead: integer(q.waiting_ahead, 0, 1000) ? q.waiting_ahead : undefined };
}
