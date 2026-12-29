'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ChatCapacity } from '../lib/chat-sessions';

type Reading = { key: string; data?: ChatCapacity; error?: boolean; at: number };

export function useChatSessions(scope: string, network: string, alias: string, node: string, watching: boolean) {
  const url = '/api/hub/nodes/' + encodeURIComponent(node) + '/parallel?' + new URLSearchParams({ network_id: network, alias });
  const [reading, setReading] = useState<Reading>();
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce(n => n + 1), []);
  useEffect(() => {
    if (!scope) return;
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
        const data: ChatCapacity | null = (await res.json()).capacity;
        if (stopped || controller.signal.aborted) return;
        setReading({ key: scope, data: data ?? undefined, at: Date.now() });
        if (data) delay = watching || data.slots.length || data.waiting ? 5000 : 30000;
      } catch {
        if (!stopped && !controller.signal.aborted) {
          setReading({ key: scope, error: true, at: Date.now() });
          if (watching) delay = 15000;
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
  }, [scope, url, nonce, watching]);
  const current = scope && reading?.key === scope ? reading : undefined;
  return { data: current?.data, error: current?.error, at: current?.at ?? 0, refresh };
}

export type SessionFeed = ReturnType<typeof useChatSessions>;
