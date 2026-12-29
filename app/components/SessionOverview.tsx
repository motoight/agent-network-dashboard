'use client';

import { useEffect, useState } from 'react';
import { displaySlots, inScope, primaryCommand, queueReceipt, resolveRefs, type SessionTask } from '../lib/chat-sessions';
import { preview, unfinished } from '../lib/task-progress';
import { pinnedToPrimary } from '../lib/next-message';
import { useT } from '../lib/ui-lang';
import type { SessionFeed } from './useChatSessions';
import styles from './SessionOverview.module.css';

export function SessionOverview({ feed, tasks, network, alias, node, onSelect, user }: {
  user: string;
  feed: SessionFeed; tasks: SessionTask[]; network: string; alias: string; node: string; onSelect: (id: string) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [matches, setMatches] = useState<{ key: string; refs: Map<string, string | null> }>();
  const state = feed.data;
  const active = tasks.filter(m => unfinished(m.status));
  const visible = active.filter(m => inScope(m, network, alias, node));
  // No repeat digest work on heartbeat, and never join against a previous filter.
  const ids = JSON.stringify(visible.slice(0, 256).map(m => m.task_id));
  useEffect(() => {
    let current = true;
    void resolveRefs(JSON.parse(ids)).then(refs => {
      if (current) setMatches({ key: ids, refs });
    }).catch(() => {});
    return () => { current = false; };
  }, [ids]);
  if (!state?.enabled) return null;
  const rows = displaySlots(state).map(number => {
    const slot = state.slots.find(s => s.slot === number);
    const ref = slot?.task_ref;
    const id = ref && matches?.key === ids ? matches.refs.get(ref) : null;
    const unique = id && state.slots.filter(s => s.task_ref === ref).length === 1;
    const task = unique ? visible.find(m => m.task_id === id) : undefined;
    return { number, slot, task };
  });
  const idle = rows.filter(r => r.number !== 1 && !r.slot).length;
  const other = active.filter(m => !rows.some(r => r.task === m));
  const phase = { running: t('执行中', 'Running'), verifying: t('质检中', 'Checking'), repairing: t('修正中', 'Revising') };
  return <section className={styles.pool} data-testid="chat-sessions">
    <div className={styles.summary}>
      <strong>{t('会话占用', 'Sessions')}</strong>
      <b>{state.slots.length} / {state.limit}</b>
      <span>{state.waiting} {t('排队', 'queued')}</span>
    </div>
    <div className={styles.meter} aria-hidden>
      {rows.map(r => <i key={r.number} data-busy={!!r.slot} data-exit={r.number > state.limit}/>)}
    </div>
    {rows.map(({ number, slot, task }) => {
      if (!slot && number !== 1 && !expanded) return null;
      const status = number > state.limit ? t('收尾中', 'Finishing') : slot ? phase[slot.phase] : t('空闲', 'Free');
      const label = number === 1 ? t('主会话', 'Primary') : t('副会话 ', 'Worker ') + number;
      const content = <>
        <span className={styles.line}><strong>{label}</strong><span data-busy={!!slot}>{status}</span></span>
        {task && <span className={styles.subject}>{preview((task.content ?? '').replace(primaryCommand, '')) || t('查看任务', 'View task')}</span>}
      </>;
      return task ? <button type="button" className={styles.slot} key={number} onClick={() => onSelect(task.task_id)}>
        {content}
      </button> : <div className={styles.slot} key={number}>{content}</div>;
    })}
    {idle > 0 && <button type="button" className={styles.expand} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? t('收起空闲副会话', 'Hide idle workers') : t('展开空闲副会话', 'Show idle workers') + ' · ' + idle}
    </button>}
    {other.length > 0 && <h3>{t('其余在办任务', 'Other open tasks')}</h3>}
    {other.map(m => {
      const q = state.waiting && visible.includes(m) ? queueReceipt(m, feed.at) : undefined;
      const primary = q && user && user === m.from_name && !m.from_node_id && rows[0].slot
        && matches?.key === ids && pinnedToPrimary(m.content, m.meta_json, node);
      const hint = primary ? t('等主会话', 'Primary busy')
        : q ? (q.ahead != null ? t('前面 ', 'Ahead ') + q.ahead + t(' 项', '') : t('排队中', 'Queued'))
        : t('查看进度', 'Progress');
      return <button key={m.task_id} type="button" className={styles.other} onClick={() => onSelect(m.task_id)}>
        <span className={styles.subject}>{preview((m.content ?? '').replace(primaryCommand, '')) || t('查看任务', 'View task')}</span><span>{hint} ›</span>
      </button>;
    })}
  </section>;
}
