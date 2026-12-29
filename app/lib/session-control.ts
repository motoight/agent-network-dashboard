import { capacity, integer, type ChatCapacity } from './chat-sessions';
import { object, validId } from './task-progress';

export type Report = ChatCapacity & {
  revision: number;
  saved: number;
  blocked?: 'runtime' | 'workspace' | 'admin' | 'supervision' | 'unknown' | 'pending';
  last?: { id: string; status: string; terminal: boolean };
};
export type Choice = { enabled: boolean; limit: number };
export type Change = Choice & { revision: number; mode: 'hot' | 'restart'; confirm: true };
export type Receipt = { id: string; choice: Change; at: number };

export function report(d: Record<string, unknown>): Report | null {
  const raw = d.multi_session;
  const state = capacity(raw);
  if (!state || !object(raw)) return null;
  const revision = integer(d.config_revision, 0, Number.MAX_SAFE_INTEGER) ? d.config_revision : -1;
  const flag = object(d.flags) ? d.flags.experimentalMultiSession : null;
  const saved = state.enabled ? state.limit
    : object(flag) && integer(flag.maxWriteWorkers, 2, state.live ? 8 : 4) ? flag.maxWriteWorkers : 2;
  const ack = d.last_update;
  const last = object(ack) && validId(ack.update_id) && typeof ack.status === 'string'
    && ['pending', 'restarting', 'applied', 'rejected', 'timeout'].includes(ack.status)
    && ack.terminal === ['applied', 'rejected', 'timeout'].includes(ack.status)
    ? { id: ack.update_id, status: ack.status, terminal: ack.terminal } : undefined;
  const blocked = raw.can_manage !== true ? 'admin'
    : raw.blocked === 'runtime' || raw.blocked === 'workspace' ? raw.blocked
    : raw.supervised !== true || d.config_update_capable !== true ? 'supervision'
    : revision < 0 || (ack !== null && !last) ? 'unknown'
    : last && !last.terminal ? 'pending' : undefined;
  return { ...state, revision, saved, blocked, last };
}

export function change(s: Report, draft: Choice): Change | undefined {
  if (s.blocked || !integer(draft.limit, 2, s.live ? 8 : 4) || typeof draft.enabled !== 'boolean'
    || (!draft.enabled && draft.limit !== s.saved)
    || (draft.enabled === s.enabled && (!s.enabled || s.limit === draft.limit))) return;
  const hot = s.live && s.enabled && draft.enabled;
  if (!hot && (s.slots.length || s.waiting)) return;
  return { revision: s.revision, enabled: draft.enabled, limit: draft.limit, mode: hot ? 'hot' : 'restart', confirm: true };
}

export function validChange(v: Record<string, unknown>): v is Change {
  return Object.keys(v).length === 5 && v.confirm === true && integer(v.revision, 0, Number.MAX_SAFE_INTEGER)
    && integer(v.limit, 2, 8) && typeof v.enabled === 'boolean' && (v.mode === 'restart' || v.mode === 'hot');
}

// An accepted config update is not yet applied. Only the matching terminal
// acknowledgment, a newer revision and the reported setting can confirm it.
export function outcome(s: Report | undefined, receipt: Receipt, now: number):
  'unknown' | 'rejected' | 'applied' | 'changed' | 'waiting' {
  const { id, choice } = receipt;
  const ack = s?.last;
  if (s && ack?.id === id && ack.terminal) {
    if (ack.status !== 'applied') return ack.status === 'timeout' ? 'unknown' : 'rejected';
    if (s.revision > choice.revision) return s.enabled === choice.enabled
      && (!choice.enabled || s.limit === choice.limit) ? 'applied' : 'changed';
  }
  if (s && s.revision > choice.revision && ack?.id !== id) return 'changed';
  return now - receipt.at >= 90000 ? 'unknown' : 'waiting';
}
