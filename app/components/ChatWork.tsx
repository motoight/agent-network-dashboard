'use client';

import { useEffect, useRef, useState } from 'react';
import { currentUserAlias } from '../lib/chat-unread-feed';
import { preview, running, unfinished } from '../lib/task-progress';
import { useT } from '../lib/ui-lang';
import { TaskProgress, TaskState } from './TaskProgress';
import { SessionOverview } from './SessionOverview';
import type { SessionFeed } from './useChatSessions';
import type { SessionTask as Recent } from '../lib/chat-sessions';
import styles from './TaskProgress.module.css';

export default function ChatWork({ tasks, alias, network, selected, onSelect, onClose, onChange, node, feed }: {
  node: string;
  feed: SessionFeed;
  tasks: Recent[];
  alias: string;
  network: string;
  selected: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  onChange: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mine, setMine] = useState(false);
  const user = currentUserAlias();
  const shown = mine ? tasks.filter(m => !m.from_node_id && m.from_name === user) : tasks;
  const active = shown.filter(m => unfinished(m.status));
  const ended = shown.filter(m => !unfinished(m.status));
  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    // Measure the chat column, not the viewport. A compact popover on a wide
    // desktop still needs a modal. Resizing never remounts the running task.
    const parent = element.parentElement!;
    const fit = () => {
      const docked = parent.clientWidth >= 800;
      if (element.open && (element.dataset.docked === 'true') === docked) return;
      element.close();
      element.dataset.docked = String(docked);
      if (docked) element.show();
      else element.showModal();
    };
    const observer = new ResizeObserver(fit);
    observer.observe(parent);
    fit();
    return () => {
      observer.disconnect();
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  const list = (items: Recent[]) => items.map(m => (
    <button key={m.task_id} type="button" className={styles.item} onClick={() => onSelect(m.task_id)}>
      <span>{preview(m.content) || t('查看任务', 'View task')}</span>
      <TaskState status={m.status} />
    </button>
  ));
  return <dialog ref={dialog} role="dialog" className={styles.dialog} data-testid="chat-work"
    aria-label={t('对话中的任务', 'Conversation tasks')}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && e.currentTarget.dataset.docked === 'true') {
        e.preventDefault();
        onClose();
      }
    }}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === dialog.current) onClose(); }}>
    <div className={styles.sheet}>
      <header className={styles.bar}>
        {selected && <button type="button" onClick={() => onSelect('')} aria-label={t('返回任务列表', 'Back to tasks')}>
          <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden><path d="M15 5l-7 7 7 7"/></svg>
        </button>}
        <strong>{alias} · {t('对话任务', 'Tasks')}</strong>
        {selected && <a href={'/tasks/' + encodeURIComponent(selected)}>{t('完整详情', 'Full details')}</a>}
        <button type="button" onClick={onClose} aria-label={t('返回聊天', 'Return to chat')}>
          <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M5 5l14 14M19 5L5 19"/></svg>
        </button>
      </header>
      <div className={styles.scroll} key={selected}>
        {selected ? <TaskProgress network={network} taskId={selected} onChange={onChange} /> : <>
          <div className={styles.title}>
            <h2>{feed.data?.enabled ? t('在办任务', 'Open tasks') : t('已载入的任务', 'Loaded tasks') + ' · ' + shown.length}</h2>
            {user && <button type="button" aria-pressed={mine} onClick={() => setMine(!mine)}>
              {mine ? '✓ ' : ''}{t('只看我发的', 'Sent by me')}
            </button>}
          </div>
          {feed.error && <p className={styles.note}>{t('会话占用暂不可用', 'Session status unavailable')}
            <button type="button" onClick={feed.refresh}>{t('刷新', 'Refresh')}</button>
          </p>}
          {feed.data?.enabled ? <SessionOverview feed={feed} tasks={shown} network={network}
            user={user || ''} node={node} alias={alias} onSelect={onSelect} /> : <>
          <div className={styles.count}>
            <span>{t('执行中 ', 'Running ')}<b>{active.filter(m => running(m.status)).length}</b></span>
            <span>{t('待执行 ', 'Waiting ')}<b>{active.filter(m => !running(m.status)).length}</b></span>
          </div>
          {active.length ? list(active) : <p className={styles.note}>{t('当前没有在办任务', 'No active tasks here.')}</p>}
          </>}
          {ended.length > 0 && <details open={!active.length} className={styles.recent}>
            <summary>{t('最近结束', 'Recently ended')} · {ended.length}</summary>
            {list(ended)}
          </details>}
          <a className={styles.more} href={'/tasks?to_name=' + encodeURIComponent(alias)}>{t('查看全部任务', 'All tasks')} →</a>
        </>}
      </div>
    </div>
  </dialog>;
}
