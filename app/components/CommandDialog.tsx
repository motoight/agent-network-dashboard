'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import useSWR from 'swr';
import { useT } from '../lib/ui-lang';
import { newDashboardRequestId } from '../lib/chat-send-state';
import { TaskProgress } from './TaskProgress';
import s from './CommandDialog.module.css';

type Item = { id: string; name: string; lead?: string };
type Gate = { confirm_token: string; risk_reasons: string[]; commander: string; expires_at: number };
type Result = { task_id: string; queued: boolean; commander: string };
type T = ReturnType<typeof useT>;

const risk: Record<string, [string, string]> = {
  npm_publish: ['发布或撤回软件包', 'Publish or unpublish packages'],
  production_change: ['更改生产环境', 'Change production'],
  node_destructive_or_mass_upgrade: ['移除或批量升级数字员工', 'Remove or upgrade agents in bulk'],
  destructive_db_or_git: ['删除数据或改写代码历史', 'Delete data or overwrite history'],
  billing_or_secret_mutation: ['付费或更改密钥', 'Spend money or change credentials'],
};

function message(t: T, key: string) {
  switch (key) {
    case 'admin_only': return t('请联系网络管理员设置总控。', 'Ask a network admin to set a coordinator.');
    case 'legacy': return t('此 Hub 暂不支持该操作。', 'This Hub does not support this action.');
    case 'forbidden': return t('请使用有权限的个人账号登录。', 'Sign in with a personal account that has access.');
    case 'missing': return t('找不到接单人，请核对网络和团队。', 'Check the network and team.');
    case 'busy': return t('请求频繁，请稍后再试。', 'Please wait before trying again.');
    case 'conflict': return t('这条请求已被使用，请先查看任务列表。', 'Request already used. Check Tasks first.');
    case 'invalid_confirmation': return t('未取得有效确认信息，指令未发送。', 'Invalid confirmation. Nothing was sent.');
    case 'changed': return t('设置已更改，请重新打开检查。', 'Settings changed. Reopen to check.');
    default: return t('无法确认结果。重试同一条指令前，可先查看任务列表。', 'Result unknown. Check Tasks before retrying.');
  }
}

export default function CommandDialog({ network, close }: { network: string; close: () => void }) {
  const t = useT();
  const { data } = useSWR<{ networks?: { network_id: string; network_name: string }[] }>('/api/hub/networks', null);
  const label = data?.networks?.find(n => n.network_id === network)?.network_name || network;
  const dialog = useRef<HTMLDialogElement>(null);
  const url = '/api/hub/command?network_id=' + encodeURIComponent(network);
  const [text, setText] = useState('');
  const [commander, setCommander] = useState<string | null>();
  const [scope, setScope] = useState(false);
  const [team, setTeam] = useState<Item>();
  const [project, setProject] = useState<Item>();
  const [candidate, setCandidate] = useState<Item>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result>();
  const [gate, setGate] = useState<Gate>();
  const [expired, setExpired] = useState(false);
  const requestId = useRef('');
  const action = useRef<AbortController | null>(null);
  const target = team?.lead || commander;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const abort = new AbortController();
    void fetch(url, { signal: abort.signal, cache: 'no-store' }).then(async res => {
      const data = await res.json();
      if (abort.signal.aborted) return;
      if (res.ok) setCommander(data.commander);
      else setError(data.error || 'unavailable');
    }).catch(() => { if (!abort.signal.aborted) setError('unavailable'); });
    return () => { abort.abort(); action.current?.abort(); el.close(); };
  }, [url]);
  useEffect(() => {
    if (!gate) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, gate.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [gate]);

  function changed() {
    requestId.current = '';
    setError('');
  }
  async function submit(setting: boolean) {
    if (action.current || result || (setting ? !candidate : !text.trim() || !target)) return;
    if (gate && (setting || gate.expires_at <= Date.now())) { setExpired(true); return; }
    const abort = action.current = new AbortController();
    // Network retries and the confirmation step must refer to the same logical command.
    requestId.current ||= newDashboardRequestId();
    const input = setting ? { default_commander_node_id: candidate?.id } : {
      text: text.trim(), client_request_id: requestId.current, confirm_token: gate?.confirm_token,
      scope: { team_id: team?.id, project_id: project?.id },
    };
    setBusy(true);
    setError('');
    try {
      const res = await fetch(url, { method: setting ? 'PUT' : 'POST', signal: abort.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      const data = await res.json();
      if (abort.signal.aborted) return;
      if (res.ok && setting && data.commander) { setCommander(data.commander); return; }
      if (res.ok && !setting && data.task_id) { setResult(data); setGate(undefined); return; }
      if (res.status === 428 && data.confirm_token) { setGate(data); setExpired(false); return; }
      if (data.error === 'no_commander') { setCommander(null); setGate(undefined); return; }
      setError(data.error || 'unavailable');
    } catch {
      if (!abort.signal.aborted) setError('unavailable');
    } finally {
      action.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  return createPortal(<dialog className={s.dialog} ref={dialog} aria-labelledby="command-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className={s.top}>
      <h2 id="command-title">{result ? result.queued ? t('已排队', 'Queued') : t('指令已提交', 'Command accepted')
        : gate ? t('确认高风险指令', 'Review high-risk command') : t('下达指令', 'New command')}</h2>
      <button type="button" onClick={close} disabled={busy} aria-label={t('关闭', 'Close')}>×</button>
    </div>
    <div className={s.body}>
      <div className={s.route}>
        <span title={network}>{label}</span><span aria-hidden="true">→</span>
        <strong>{result?.commander || gate?.commander || target ||
          (commander === null ? t('尚未设置总控', 'No coordinator') : t('网络总控', 'Network coordinator'))}</strong>
      </div>
      {result ? <>
        <TaskProgress network={network} taskId={result.task_id} />
        <Link href={'/tasks/' + encodeURIComponent(result.task_id)}>{t('查看完整任务', 'View full task')} →</Link>
      </> : gate ? <>
        <div role="alert" className={s.warn}>
          {gate.risk_reasons.map(r => <strong key={r}>{Object.hasOwn(risk, r) ? t(...risk[r]) : t('其他高风险操作', 'Other high-risk action')}</strong>)}
          <p>{expired ? t('确认已过期，请返回核对。', 'Confirmation expired. Review again.') :
            t('尚未发送。请核对接单人和下方指令。', 'Not sent. Check the coordinator and command below.')}</p>
        </div>
        {(team || project) && <small>{[team?.name, project?.name].filter(Boolean).join(' · ')}</small>}
        <div className={s.copy}>{text.trim()}</div>
      </> : <>
        <textarea rows={5} maxLength={10000} disabled={busy} value={text}
          aria-label={t('指令内容', 'Instructions')} placeholder={t('描述目标、交付物和截止时间…', 'Describe the outcome and deadline…')}
          onChange={e => { changed(); setText(e.target.value); }} />
        {scope ? <div className={s.choices}>
          <Choice url={url} value={team} type="teams" title={t('团队', 'Team')} disabled={busy} pick={v => { changed(); setTeam(v); }} />
          <Choice url={url} value={project} type="projects" title={t('项目 · 仅作背景', 'Project · context only')} disabled={busy} pick={v => { changed(); setProject(v); }} />
        </div> : <div><button type="button" disabled={busy} onClick={() => setScope(true)}>{t('＋ 指定团队或项目', '＋ Add team or project')}</button></div>}
        {!target && commander === null ? <section className={s.setup}>
          <Choice url={url} value={candidate} type="recipients" title={t('设置当前网络的默认总控', 'Set a network coordinator')} disabled={busy} pick={setCandidate} />
          <button type="button" disabled={!candidate || busy} onClick={() => void submit(true)}>{t('仅保存设置', 'Save setting only')}</button>
        </section> : <small>{team?.lead ? t('由该团队负责人接单。', 'Goes to the team lead.') :
          t('由当前网络的总控接单并分配工作。', 'The network coordinator will assign the work.')}</small>}
      </>}
      {error && <p role="alert">{message(t, error)}</p>}
    </div>
    {!result && <div className={s.footer}>
      <button type="button" disabled={busy} onClick={() => gate ? setGate(undefined) : close()}>{gate ? t('返回修改', 'Edit') : t('取消', 'Cancel')}</button>
      <button type="button" className={s.primary} data-testid="command-send" disabled={busy || !text.trim() || !target || (!!gate && expired)}
        onClick={() => void submit(false)}>{busy ? t('处理中…', 'Sending…') : gate ? t('确认并发送', 'Confirm and send') : t('发送指令', 'Send command')}</button>
    </div>}
  </dialog>, document.body);
}

function Choice({ type, title, url, value, pick, disabled }: {
  type: string; title: string; url: string; value?: Item; pick: (item?: Item) => void; disabled: boolean;
}) {
  const t = useT();
  const [items, setItems] = useState<Item[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void fetch(url + '&list=' + type, { signal: abort.signal, cache: 'no-store' }).then(async res => {
      const data = await res.json();
      if (abort.signal.aborted) return;
      if (res.ok) setItems(data.items);
      else setError(data.error || 'unavailable');
    }).catch(() => { if (!abort.signal.aborted) setError('unavailable'); });
    return () => abort.abort();
  }, [type, url]);
  // While a review is reopened, keep the selected scope visible even if a list refresh is delayed.
  const selection = value && !items?.some(i => i.id === value.id);
  return <label>{title}
    {error ? <small role="alert">{value?.name} {message(t, error)}</small> :
      <select aria-label={title} value={value?.id || ''} disabled={disabled || !items?.length} onChange={e => pick(items?.find(i => i.id === e.target.value))}>
        <option value="">{!items ? t('加载中…', 'Loading…') : items.length ? t('请选择', 'Choose…') : t('暂无选项', 'No options')}</option>
        {selection && <option value={value.id}>{value.name}</option>}
        {items?.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>}
  </label>;
}
