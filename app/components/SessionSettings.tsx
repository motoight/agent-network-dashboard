'use client';

import { useState, type ReactNode } from 'react';
import { change, type Choice, type Report } from '../lib/session-control';
import { useT } from '../lib/ui-lang';
import type { SessionFeed } from './useChatSessions';
import styles from './SessionSettings.module.css';

export function SessionSettings({ feed, count, children }: { feed: SessionFeed; count: number; children: ReactNode }) {
  const s = feed.data;
  return <Editor key={JSON.stringify([feed.scope, s?.revision, s?.enabled, s?.saved, s?.live, s?.blocked, feed.status])}
    feed={feed} count={count} state={s} filter={children}/>;
}

function Editor({ state, feed, count, filter }: { state?: Report; feed: SessionFeed; count: number; filter: ReactNode }) {
  const t = useT();
  const status = feed.status;
  const [draft, setDraft] = useState<Choice>();
  const [confirm, setConfirm] = useState(false);
  const messages = {
    sending: t('正在提交…', 'Submitting…'),
    waiting: t('已提交，等待确认。', 'Sent. Waiting for confirmation.'),
    applied: t('已确认，设置已生效。', 'Confirmed and applied.'),
    changed: t('状态已变化，请按最新设置重新选择。', 'State changed. Review the current setting.'),
    unknown: t('暂时无法确认，请先刷新核对。', 'Unconfirmed. Refresh before trying again.'),
    rejected: t('未能应用，请检查运行状态。', 'Not applied. Check the agent status.'),
    forbidden: t('当前账号没有调整权限。', 'You cannot change this setting.'),
  };
  const header = <>
    <div className={styles.top}>
      {state && status !== 'sending' && status !== 'waiting' ?
        <button type="button" className={styles.toggle} aria-expanded={!!draft}
          onClick={() => { setConfirm(false); setDraft(draft ? undefined : { enabled: state.enabled, limit: state.saved }); }}>
          {t('并行设置', 'Parallel settings')}{!state.enabled && t(' · 已关闭', ' · Off')}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <path d={draft ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'}/>
          </svg>
        </button> : <h2>{t('已载入的任务', 'Loaded tasks')} · {count}</h2>}
      {filter}
    </div>
    {status && <div className={styles.feedback} role="status">
      <span>{messages[status]}</span>
      {status !== 'sending' && status !== 'applied' &&
        <button type="button" onClick={feed.refresh}>{t('刷新', 'Refresh')}</button>}
    </div>}
  </>;
  if (!state) return header;
  const hints = {
    admin: t('仅网络管理员或所有者可调整。', 'Only a network owner or admin can make changes.'),
    runtime: t('当前运行环境不支持并行。', 'This runtime does not support parallel work.'),
    workspace: t('请先使用支持并行的工作区。', 'Choose a workspace that supports parallel work.'),
    pending: t('有设置等待确认，请稍候。', 'A change is pending.'),
    supervision: t('需使用支持自动重启的托管方式。', 'Managed restart support is required.'),
    unknown: t('未读到完整配置，请刷新。', 'Incomplete configuration. Refresh to check.'),
  };
  const busy = state.slots.length > 0 || state.waiting > 0;
  const plan = draft && change(state, draft);
  const title = (n: number) => t('上限 ', 'Limit ') + n;
  const blocked = state.blocked ? hints[state.blocked]
    : busy && !state.live ? t('此版本需等任务清空后调整。', 'Wait for tasks to finish on this version.') : '';
  return <section className={styles.control} data-testid="session-control">
    {header}
    {draft && (blocked ? <p>{blocked}</p> : <div className={styles.form}>
      <label>
        <input type="checkbox" role="switch" checked={draft.enabled} disabled={busy || confirm}
          onChange={e => setDraft({ enabled: e.target.checked, limit: state.saved })}/>
        {t('开启并行任务（实验性）', 'Parallel tasks (experimental)')}
      </label>
      {draft.enabled && <>
        <p>{t('上限包含主会话。并行执行会消耗更多额度。', 'Includes the primary session. Parallel work may use more quota.')}</p>
        <div className={styles.numbers} role="group" aria-label={t('同时执行上限', 'Concurrent tasks')}>
          {Array.from({ length: state.live ? 7 : 3 }, (_, i) => i + 2).map(n => (
            <button type="button" aria-pressed={n === draft.limit} key={n} disabled={confirm}
              onClick={() => setDraft({ enabled: true, limit: n })}>{n}</button>
          ))}
        </div>
      </>}
      {busy && !confirm && <p>{t('可在线调整上限。等任务清空后才能关闭。', 'Resize now. To turn off, wait until idle.')}</p>}
      {plan && confirm && <div role="alert">
        <strong>{state.enabled ? title(state.limit) : t('关闭', 'Off')} → {plan.enabled ? title(plan.limit) : t('关闭', 'Off')}</strong>
        <p>{plan.mode === 'restart' ? t('保存会重启这个数字员工，期间会短暂离线。', 'This agent will restart and briefly disconnect.')
          : t('现有任务会继续执行，无需重启。', 'Running tasks will finish. No restart needed.')}</p>
      </div>}
      <div className={styles.actions}>
        <button type="button" onClick={() => { setConfirm(false); setDraft(undefined); }}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={!plan} onClick={() => {
          if (!plan) return;
          if (!confirm) setConfirm(true);
          else void feed.save(plan);
        }}>{confirm && plan ? plan.mode === 'hot' ? t('确认应用', 'Apply now') : t('确认重启', 'Confirm restart')
          : t('检查更改', 'Review change')}</button>
      </div>
    </div>)}
  </section>;
}
