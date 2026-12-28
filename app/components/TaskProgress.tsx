'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCurrentUserId } from '../lib/current-user';
import { useT } from '../lib/ui-lang';
import { STATUS_LABEL } from '../lib/status';
import { running, unfinished, validId, type Intervention, type Recipient, type TaskTree, type TreeAction, type TreeRow } from '../lib/task-progress';
import { AliasAvatar } from './AliasAvatar';
import styles from './TaskProgress.module.css';

type Props = { network: string; taskId: string; onChange?: () => void };
type Snapshot = TaskTree | 'legacy' | 'hidden' | 'unavailable';
type Choice = Intervention & { recipients?: Recipient[] };
type Translate = ReturnType<typeof useT>;

export function TaskProgress(props: Props) {
  const user = useCurrentUserId();
  if (!validId(props.taskId) || !validId(props.network) || props.network === 'all') return null;
  return <Progress key={JSON.stringify([user, props.network, props.taskId])} {...props} />;
}

function useProgress(url: string) {
  const [view, setView] = useState<Snapshot>();
  const refresh = useRef<() => Promise<void>>(() => Promise.resolve());
  useEffect(() => {
    let poll: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    let etag = '';
    let stopped = false;
    async function read(force: boolean) {
      clearTimeout(poll);
      if (force) { request?.abort(); etag = ''; stopped = false; }
      else if (request || stopped || document.hidden) return;
      const ticket = request = new AbortController();
      try {
        const response = await fetch(url, { cache: 'no-store', headers: etag ? { 'If-None-Match': etag } : {},
          signal: AbortSignal.any([ticket.signal, AbortSignal.timeout(14000)]) });
        if (ticket.signal.aborted || (response.status === 304 && etag)) return;
        const data = await response.json().catch(() => null);
        if (ticket.signal.aborted) return;
        etag = '';
        if (response.status === 200 && Array.isArray(data?.rows) && data.rows.length) {
          etag = response.headers.get('etag') || '';
          setView(data);
        } else if (response.status === 401 || response.status === 403 || data?.error === 'hidden') {
          stopped = true;
          setView('hidden');
        } else if ([404, 405, 501].includes(response.status)) {
          stopped = true;
          setView('legacy');
        } else setView('unavailable');
      } catch {
        if (!ticket.signal.aborted) { etag = ''; setView('unavailable'); }
      } finally {
        if (ticket === request) {
          request = undefined;
          if (!stopped && !document.hidden) poll = setTimeout(() => void read(false), 6000);
        }
      }
    }
    const onVisible = () => { if (!document.hidden) void read(false); };
    refresh.current = () => read(true);
    document.addEventListener('visibilitychange', onVisible);
    void read(false);
    return () => {
      request?.abort();
      request = undefined;
      clearTimeout(poll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [url]);
  return { view, refresh: useCallback(() => refresh.current(), []) };
}

export function TaskState({ status, queueState }: Pick<TreeRow, 'status' | 'queueState'>) {
  const t = useT();
  if (queueState) {
    const label = { transferred: t('已转交', 'Transferred'), requeued: t('已重新排队', 'Requeued'),
      not_started: t('未开工', 'Not started'), waiting: t('排队中', 'Waiting') }[queueState];
    return <span className={styles.status}
      data-state={queueState === 'not_started' || queueState === 'waiting' ? 'waiting' : 'ended'}>{label}</span>;
  }
  const state = running(status) ? 'active' : unfinished(status) ? 'waiting' : status === 'failed' ? 'failed' : 'ended';
  const label = STATUS_LABEL[status] ?? ({ started: '运行中', pending: '等待中' } as Record<string, string>)[status];
  return <span className={styles.status} data-state={state}>{label ? t(label, status) : t('状态未知', 'Unknown')}</span>;
}

function outcome(status: number, data: Record<string, unknown> | null, action: TreeAction, t: Translate) {
  if (status === 401 || status === 403) return t('无权操作这项任务', 'Permission denied');
  if (status === 409 || data?.error === 'hidden') return t('任务状态已变化，请查看最新进度', 'Task changed. Check the latest progress.');
  if ([404, 405, 501].includes(status)) return t('当前 Hub 不支持此操作', 'This Hub does not support that action.');
  if (status !== 200 || data?.ok !== true) return t('结果待核实，请勿重复提交', 'Outcome unknown. Verify before repeating.');
  if (action === 'tree') return t(
    '本次撤回 ' + data.recalled + ' 项，已撤回 ' + data.already + ' 项，保留已结束 ' + data.skipped + ' 项',
    'Recalled ' + data.recalled + ' · Previously recalled ' + data.already + ' · Kept ' + data.skipped,
  ) + (data.truncated ? t('（部分任务）', ' (partial)') : '');
  if (action === 'transfer') return t('已转交，查看新任务', 'Transferred. View new task');
  if (action === 'retry') return t('已重新排队，查看新任务', 'Requeued. View new task');
  return data.already ? t('此前已撤回', 'Already recalled') : t('已撤回', 'Recalled');
}

function Progress({ network, taskId, onChange }: Props) {
  const t = useT();
  const url = '/api/hub/tasks/' + encodeURIComponent(taskId) + '/tree?network_id=' + encodeURIComponent(network);
  const { view, refresh } = useProgress(url);
  const [open, setOpen] = useState(true);
  const [choice, select] = useState<Choice>();
  const [notice, notify] = useState<{ text: string; next?: string }>();
  const [busy, setBusy] = useState(false);
  const busyRequest = useRef<AbortController | null>(null);
  const [used, setUsed] = useState<string[]>([]);
  useEffect(() => () => busyRequest.current?.abort(), []);
  const label = { recall: t('撤回', 'Recall'), tree: t('撤回未结束任务', 'Recall unfinished'),
    retry: t('重试', 'Retry'), transfer: t('转交', 'Transfer') };

  async function act(pick: Choice, submit: boolean) {
    if (busyRequest.current) return;
    notify(undefined);
    if (!submit && pick.action !== 'transfer') { select(pick); return; }
    const req = busyRequest.current = new AbortController();
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(14500)]);
    setBusy(true);
    select(undefined);
    try {
      if (!submit) {
        const r = await fetch(url + '&recipients_for=' + encodeURIComponent(pick.id), { cache: 'no-store', signal });
        const { recipients } = await r.json();
        if (req.signal.aborted) return;
        if (!r.ok || !Array.isArray(recipients)) throw new Error();
        if (recipients.length) select({ ...pick, recipients });
        else notify({ text: t('当前网络暂无可转交的空闲员工', 'No idle recipients on this network.') });
        return;
      }
      const { action, id, node, target, revision } = pick;
      if (revision) setUsed(prev => [...prev, revision]);
      const r = await fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, node, revision, target, confirm: true }) });
      const result = await r.json().catch(() => null);
      if (!req.signal.aborted) notify({ text: outcome(r.status, result, action, t),
        next: r.ok && result?.ok === true && validId(result.task_id) ? result.task_id : undefined });
    } catch {
      if (!req.signal.aborted) notify({ text: submit ? outcome(0, null, pick.action, t)
        : t('暂时无法读取可转交的员工', 'Cannot load available recipients.') });
    } finally {
      if (!req.signal.aborted) {
        if (submit) {
          // The write receipt can arrive before the updated tree. Keep actions
          // disabled until the old snapshot is replaced or marked unavailable.
          onChange?.();
          await refresh();
        }
        if (!req.signal.aborted) {
          busyRequest.current = null;
          setBusy(false);
        }
      }
    }
  }

  const receipt = notice?.next
    ? <a href={'/tasks/' + encodeURIComponent(notice.next)}>{notice.text} →</a> : notice?.text;

  if (!view || typeof view === 'string') return (
    <div className={styles.note} role="status" data-testid="tree-state">
      {view === 'unavailable' && receipt && <div>{receipt}</div>}
      {!view ? t('正在读取任务进度…', 'Loading progress…')
        : view === 'legacy' ? t('当前 Hub 只支持查看主任务', 'This Hub only shows the main task.')
        : view === 'hidden' ? t('任务不存在或不可见', 'Task not found or unavailable.')
        : t('暂时无法更新进度', 'Progress unavailable.')}
      {view === 'unavailable' && <button type="button" onClick={refresh}>{t('重新加载', 'Retry')}</button>}
    </div>
  );
  const root = view.rows[0];
  const active = view.rows.filter(r => unfinished(r.status));
  function controls(row: TreeRow) {
    const actions: TreeAction[] = [];
    if (!row.depth && active.length) actions.push('tree');
    if (row.recall) actions.push('recall');
    if (row.revision && !used.includes(row.revision)) {
      if (row.retry) actions.push('retry');
      if (row.transfer) actions.push('transfer');
    }
    if (!actions.length) return null;
    if (choice?.id !== row.id || choice.node !== row.node || !actions.includes(choice.action) || choice.revision !== row.revision) return (
      <div className={styles.actions}>{actions.map(action => <button type="button" key={action}
        disabled={busy} data-testid={'tree-' + action + '-' + row.id}
        onClick={() => void act({ id: row.id, node: row.node, action, revision: row.revision }, false)}>{label[action]}</button>)}</div>
    );
    const { action, recipients, target } = choice;
    return <div className={styles.confirm}>
      {action === 'tree' ? t('撤回主任务及分工中尚未结束的任务，已回复的内容保留。', 'Recall unfinished work only. Existing replies are kept.')
        : <p>{label[action]} · {row.alias} <small>{row.id}</small></p>}
      {recipients && <select aria-label={t('转交给', 'Transfer to')} value={target || ''}
        onChange={e => select({ ...choice, target: e.target.value })}>
        <option value="">{t('选择空闲员工', 'Choose an idle recipient')}</option>
        {recipients.map(r => <option key={r.node} value={r.node}>{r.alias} · {r.node}</option>)}
      </select>}
      <div className={styles.actions}>
        <button type="button" onClick={() => select(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" data-testid="tree-confirm" disabled={busy || (!!recipients && !target)}
          onClick={() => void act(choice, true)}>{t('确认', 'Confirm ') + label[action]}</button>
      </div>
    </div>;
  }
  return <section className={styles.tree} data-testid="task-tree">
    <div className={styles.title}>
      <h2>{t('任务进度', 'Task progress')}</h2>
      {!!view.total && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? t('收起分工', 'Hide subtasks') : t('展开分工', 'Show subtasks')}
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d={open ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'}/></svg>
      </button>}
    </div>
    <div className={styles.person}>
      <AliasAvatar alias={root.alias} size={30} />
      <strong>{root.alias || '—'}</strong>
      <TaskState status={root.status} />
    </div>
    {root.preview && <p className={styles.summary}>{root.preview}</p>}
    {view.total > 0 ? <>
      <div className={styles.count}>
        <span>{t('子任务已结束', 'Subtasks ended')} <b>{view.terminal} / {view.total}</b></span>
        <span>{t('执行中 ', 'Running ')}{view.rows.slice(1).filter(r => running(r.status)).length}</span>
      </div>
      <progress aria-label={t('已结束的子任务', 'Subtasks ended')} value={view.terminal} max={view.total}/>
    </> : <p className={styles.note}>{t('暂无子任务', 'No subtasks yet.')}</p>}
    {view.truncated && <p className={styles.note}>{t('仅显示部分任务，统计限于当前结果', 'Counts cover the visible part of the tree.')}</p>}
    {open && view.rows.slice(1).map(row =>
      <div key={row.id} data-depth={row.depth} data-testid={'subtask-' + row.id} className={styles.row}>
        <div className={styles.person}>
          <AliasAvatar alias={row.alias} size={26} />
          <strong>{row.alias || '—'}</strong>
          <TaskState status={row.status} queueState={row.queueState} />
        </div>
        {!!row.preview && <p>{row.preview}</p>}
        {controls(row)}
      </div>
    )}
    {controls(root)}
    <div className={styles.feedback} role="status" aria-live="polite">
      {receipt}
      {busy && (receipt ? t(' · 正在更新进度…', ' · Updating progress…') : t('正在核实…', 'Checking…'))}
    </div>
  </section>;
}
