'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { outcome, type Change, type Receipt, type Report } from '../lib/session-control';
import { validId } from '../lib/task-progress';

type Reading = { key: string; data?: Report; error?: boolean; at: number };
type Attempt = { key: string; result: 'sending' | 'changed' | 'unknown' | 'rejected' | 'forbidden' | Receipt };

export function useChatSessions(scope: string, network: string, alias: string, node: string, watching: boolean, online: boolean) {
  const url = '/api/hub/nodes/' + encodeURIComponent(node) + '/parallel?' + new URLSearchParams({ network_id: network, alias });
  const [reading, setReading] = useState<Reading>();
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce(n => n + 1), []);
  const [attempt, setAttempt] = useState<Attempt>();
  const sending = useRef(false);
  const current = online && scope && reading?.key === scope ? reading : undefined;
  const result = attempt?.key === scope ? attempt.result : undefined;
  const receipt = typeof result === 'object' ? result : undefined;
  const [expired, setExpired] = useState<Receipt>();
  const status: Exclude<Attempt['result'], Receipt> | ReturnType<typeof outcome> | undefined = typeof result === 'string' ? result : receipt
    ? outcome(current?.data, receipt, expired === receipt ? Infinity : current?.at ?? receipt.at) : undefined;
  const pending = status === 'waiting';
  useEffect(() => {
    if (!pending || !receipt) return;
    const timer = setTimeout(() => setExpired(receipt), Math.max(0, receipt.at + 90000 - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, receipt]);
  async function save(choice: Change) {
    if (!scope || !current?.data || sending.current || pending) return;
    sending.current = true;
    setAttempt({ key: scope, result: 'sending' });
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(16000), body: JSON.stringify(choice) });
      const id: unknown = (await res.json()).id;
      setAttempt({ key: scope, result: res.status === 202 && validId(id) ? { id, choice, at: Date.now() }
        : res.status === 409 ? 'changed' : res.status === 403 ? 'forbidden' : res.status === 400 ? 'rejected' : 'unknown' });
    } catch {
      // A lost reply could mean Hub already accepted the change. Read back; never resend.
      setAttempt({ key: scope, result: 'unknown' });
    } finally {
      sending.current = false;
      refresh();
    }
  }
  useEffect(() => {
    if (!scope || !online) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    async function read() {
      if (stopped || request || document.hidden) return;
      const controller = request = new AbortController();
      let delay = 0;
      try {
        const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if ([401, 403, 404, 405].includes(res.status)) {
          if (!stopped && !controller.signal.aborted) setReading({ key: scope, at: Date.now() });
          return;
        }
        if (!res.ok) throw new Error();
        const data: Report | null = (await res.json()).capacity;
        if (stopped || controller.signal.aborted) return;
        setReading({ key: scope, data: data ?? undefined, at: Date.now() });
        if (pending) delay = 2500;
        else if (data) delay = watching || data.slots.length || data.waiting ? 5000 : 30000;
      } catch {
        if (!stopped && !controller.signal.aborted) {
          setReading({ key: scope, error: true, at: Date.now() });
          if (watching || pending) delay = 15000;
        }
      } finally {
        if (request === controller) request = undefined;
        if (!stopped && !controller.signal.aborted && delay) timer = setTimeout(read, delay);
      }
    }
    function pause() {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    function visibility() {
      pause();
      if (!document.hidden) void read();
    }
    document.addEventListener('visibilitychange', visibility);
    void read();
    return () => { stopped = true; pause(); document.removeEventListener('visibilitychange', visibility); };
  }, [scope, url, nonce, watching, online, pending]);
  return { data: current?.data, error: current?.error, at: current?.at ?? 0, refresh, status, save, scope };
}

export type SessionFeed = ReturnType<typeof useChatSessions>;
