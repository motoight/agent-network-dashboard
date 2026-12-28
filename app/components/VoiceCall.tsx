'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { newDashboardRequestId } from '../lib/chat-send-state';
import { unfinished } from '../lib/task-progress';
import { t } from '../lib/ui-lang';
import { useCallSpeech } from './useCallSpeech';
import s from './VoiceCall.module.css';

type Task = { task: string; request: string; queued: boolean; control: boolean };
type Receipt = { status: string; summary?: string; thread?: string; turn?: string };
type Props = { network: string; node: string; alias: string; close(): void; refresh(): void; show(id: string): void };
type Intent = { thread: string; turn: string; stop: boolean };

function notice(reason: string) {
  switch (reason) {
    case 'legacy': return t('此 Hub 暂不支持语音指挥，可在下方聊天。','Voice tasks unavailable. Use chat below.');
    case 'forbidden': return t('请使用有权限的个人账号。','Sign in with an authorized personal account.');
    case 'changed': return t('员工或任务已变化，请回聊天核对。','Agent or task changed. Check the chat.');
    case 'unavailable': return t('无法连接，请重新打开通话。','Unavailable. Reopen the call to reconnect.');
    case 'poll': return t('进度更新较慢，正在重试…','Retrying status update…');
    case 'applied': return t('已追加到当前任务。','Added to the current task.');
    case 'stopped': return t('已确认停止指令。','Stop acknowledged.');
    case 'busy': return t('请求频繁，请稍后再试。','Try again shortly.');
    default: return t('结果待核实，请查看原聊天。','Outcome unknown. Check the original chat.');
  }
}

function stateOf(task: Task, row?: Receipt) {
  if (row?.status === 'replied') return t('已回复','Replied');
  if (row?.status === 'cancelled') return t('已取消','Cancelled');
  if (row?.status === 'expired') return t('已过期','Expired');
  if (row?.status === 'failed') return t('执行失败','Failed');
  if (row?.turn || row?.status === 'running') return t('执行中','Running');
  if (row?.status === 'queued' || task.queued) return t('已排队','Queued');
  return t('等待执行','Waiting');
}

export default function VoiceCall({ network, node, alias, close, refresh, show }: Props) {
  const speech = useCallSpeech();
  const [sender, setSender] = useState('');
  const [offline, setOffline] = useState(false);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [job, setJob] = useState<Task>();
  const [row, setRow] = useState<Receipt>();
  const [intent, setIntent] = useState<Intent>();
  const request = useRef('');
  const active = useRef<AbortController | null>(null);
  const url = '/api/hub/call?network_id=' + encodeURIComponent(network);
  const post = useCallback(async (body: object, signal: AbortSignal) => {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      signal, body: JSON.stringify({ alias, node, ...body }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'unverified');
    return data;
  }, [url, alias, node]);

  useEffect(() => {
    const ac = new AbortController();
    void post({ op: 'connect' }, ac.signal).then(data => {
      if (ac.signal.aborted) return;
      setSender(data.sender);
      setOffline(data.offline);
    }).catch(e => { if (!ac.signal.aborted) setMessage(['forbidden','changed','legacy'].includes(e.message) ? e.message : 'unavailable'); });
    return () => { ac.abort(); active.current?.abort(); };
  }, [post]);

  const arrived = useEffectEvent((receipt: Receipt) => {
    refresh();
    if (speech.audio && receipt.summary) speech.play(receipt.summary);
  });
  const [sync, setSync] = useState('');
  useEffect(() => {
    if (!job) return;
    const { task, request } = job;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout>, fetching = false, ended = false, checks = 0;
    async function poll() {
      if (fetching || ended || ac.signal.aborted || document.hidden) return;
      clearTimeout(timer);
      fetching = true;
      try {
        const info: Receipt = await post({ op: 'receipt', task, request, sender }, ac.signal);
        if (ac.signal.aborted) return;
        setSync('');
        setRow(info);
        ended = !unfinished(info.status);
        if (ended) arrived(info);
      } catch (e) {
        if (ac.signal.aborted) return;
        const error = e instanceof Error ? e.message : '';
        ended = ['forbidden','changed','legacy'].includes(error);
        setSync(ended ? error : 'poll');
      } finally {
        fetching = false;
        if (!ac.signal.aborted && !ended) timer = setTimeout(poll, ++checks < 8 ? 1800 : 5000);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => { ac.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', poll); };
  }, [job, post, sender]);

  const ended = !!row && !unfinished(row.status);
  const locked = !!job && !ended;
  const canSteer = !!(job?.control && row?.thread && row.turn && !sync);
  const stale = !!intent && (!canSteer || row?.thread !== intent.thread || row.turn !== intent.turn);
  const disabled = !sender || pending || stale || speech.listening;
  const limit = intent ? 1200 : 4000;

  async function commit() {
    if (disabled || active.current || (locked && !intent) || (!intent?.stop && !draft.trim())) return;
    const ac = active.current = new AbortController();
    setPending(true);
    setMessage('');
    speech.quiet();
    try {
      const text = draft.trim();
      if (job && intent) {
        const applied = await post({ op: intent.stop ? 'interrupt' : 'steer', sender,
          task: job.task, request: job.request, thread: intent.thread, turn: intent.turn,
          text: intent.stop ? '' : text, controlRequest: newDashboardRequestId(), confirm: true }, ac.signal);
        if (ac.signal.aborted) return;
        if (!applied.applied) throw new Error('unverified');
        setMessage(intent.stop ? 'stopped' : 'applied');
        setIntent(undefined);
      } else {
        request.current ||= newDashboardRequestId();
        const ack = await post({ op: 'send', sender, text, request: request.current, confirm: true }, ac.signal);
        if (ac.signal.aborted) return;
        if (!ack.task) throw new Error('unverified');
        setRow(undefined);
        setSync('');
        setJob({ task: ack.task, request: request.current, queued: ack.queued, control: ack.control });
        request.current = '';
      }
      setDraft('');
    } catch (e) {
      if (ac.signal.aborted) return;
      const code = e instanceof Error ? e.message : '';
      setMessage(['legacy','forbidden','changed','busy'].includes(code) ? code : 'unverified');
      // A missing acknowledgement must not offer a one-tap repeat of a non-idempotent control.
      if (intent) { setIntent(undefined); setJob(old => old && { ...old, control: false }); }
    } finally {
      active.current = null;
      if (!ac.signal.aborted) { refresh(); setPending(false); }
    }
  }

  const issue = speech.issue === 'playback' ? t('朗读不可用，请看文字。','Audio unavailable. Read the text below.')
    : speech.issue === 'not-allowed' ? t('麦克风未授权，可直接输入。','Microphone denied. You can type instead.')
    : t('未听清，请重试或输入。','Try speaking again or type instead.');
  const state = speech.listening ? t('正在聆听','Listening') : speech.speaking ? t('正在朗读','Speaking')
    : !sender ? message ? t('暂不可用','Unavailable') : t('正在连接…','Connecting…')
    : offline ? t('员工离线，任务会排队','Offline · tasks will queue') : t('语音通话','Voice call');

  return <section className={s.call} aria-label={t('语音通话','Voice call')} data-testid="voice-call">
    <div className={s.head}>
      <strong><span aria-hidden="true" data-live={speech.listening || speech.speaking} />{state}</strong>
      {sender && speech.voice && <button type="button" aria-pressed={speech.audio} onClick={speech.toggle}>
        {speech.audio ? t('已开启朗读','Audio on') : t('开启朗读','Enable audio')}
      </button>}
      <button type="button" data-testid="call-end" className={s.end} onClick={close}>{t('挂断','Hang up')}</button>
    </div>
    {job && <div className={s.receipt}>
      <button type="button" onClick={() => show(job.task)}>{stateOf(job, row)} · {t('查看任务','View task')} ›</button>
      {row?.summary && <p>{row.summary}</p>}
      {!!row?.summary && speech.voice && <button type="button" disabled={speech.listening}
        onClick={() => speech.speaking ? speech.quiet() : speech.play(row.summary!)}>
        {speech.speaking ? t('停止朗读','Stop audio') : t('朗读','Play')}
      </button>}
      {canSteer && !intent && <>
        <button type="button" disabled={pending} onClick={() => setIntent({ thread: row!.thread!, turn: row!.turn!, stop: false })}>{t('追加要求','Follow up')}</button>
        <button type="button" disabled={pending} onClick={() => setIntent({ thread: row!.thread!, turn: row!.turn!, stop: true })}>{t('停止任务','Stop task')}</button>
      </>}
    </div>}
    {sender && (!locked || intent) && <div className={s.controls}>
      {intent?.stop ? <strong>{t('确定停止这项任务？','Stop this task?')}</strong> : <>
        <textarea maxLength={limit} rows={2} value={speech.interim || draft} disabled={pending || speech.listening || stale}
          aria-label={t('通话文字','Call text')} placeholder={intent ? t('补充到当前任务…','Add to current task…') :
            t('说话或输入，核对后再发送…','Speak or type, then review…')}
          onChange={e => { setDraft(e.target.value); request.current = ''; }} />
        {speech.supported && <button type="button" disabled={pending || stale || !sender}
          data-testid="call-mic" aria-pressed={speech.listening} onClick={() => speech.listen(text => {
            setDraft(old => (old + (old ? ' ' : '') + text).slice(0,limit)); request.current = '';
          })}>{speech.listening ? t('结束说话','Finish') : t('说话','Speak')}</button>}
      </>}
      {intent && <button type="button" disabled={pending || speech.listening} onClick={() => { setIntent(undefined); setDraft(''); }}>
        {t('取消','Cancel')}</button>}
      <button type="button" className={s.send} disabled={disabled || (!intent?.stop && !draft.trim())}
        data-testid="call-submit" onClick={() => void commit()}>
        {pending ? t('确认中…','Sending…') : intent?.stop ? t('确认停止','Confirm stop') : intent ? t('确认追加','Add') : t('确认派单','Send task')}
      </button>
    </div>}
    <small role="status">{stale ? notice('changed') : sync ? notice(sync) : message ? notice(message)
      : speech.issue ? issue : !sender ? null : locked ? t('挂断不停止任务，结果仍回到这里。','Results stay in chat after hang-up.')
      : speech.supported ? t('语音由浏览器识别，可能使用云服务。仅确认后的文字会派单。','Browser recognition may use a cloud service. Only confirmed text is sent as a task.')
      : t('当前浏览器无法识别语音，可直接输入。','Voice recognition unavailable. You can type instead.')}</small>
  </section>;
}
