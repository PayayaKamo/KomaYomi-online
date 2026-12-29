import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { dropOutbox, listOutbox, outboxKeyOf, pendingOutboxCount, subscribeOutbox } from '../lib/outbox';
import type { usePage } from './usePage';

/** How often a queued write is retried while the tab stays open. */
const RETRY_INTERVAL_MS = 30_000;

/**
 * IndexedDB is available offline. Retry on mount, every 30s, or from the pending-count chip.
 * The active editor owns any newer changes and the user's choice of save mode.
 */
export function useOutbox(page: ReturnType<typeof usePage>, readOnly: boolean) {
  const [count, setCount] = useState(pendingOutboxCount);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const current = useRef(page);

  useEffect(() => {
    current.current = page;
  }, [page]);

  useEffect(() => subscribeOutbox(() => setCount(pendingOutboxCount())), []);

  const replay = useCallback(async (manual = false) => {
    if (running.current || readOnly) return;
    if (!pendingOutboxCount()) return;
    running.current = true;
    setSyncing(true);
    setError(null);
    try {
      for (const entry of listOutbox()) {
        try {
          const editor = current.current;
          if (editor.doc && outboxKeyOf(editor.doc) === entry.key && editor.dirty) {
            if (manual) await editor.commit();
            else await editor.flush();
            continue;
          }
          await api.savePage(entry.doc, entry.source);
          dropOutbox(entry.key);
          const latest = current.current;
          if (latest.doc && outboxKeyOf(latest.doc) === entry.key && !latest.dirty) latest.reload();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          break;
        }
      }
    } finally {
      running.current = false;
      setSyncing(false);
      setCount(pendingOutboxCount());
    }
  }, [readOnly]);

  useEffect(() => {
    void replay();
    const timer = window.setInterval(() => {
      if (pendingOutboxCount() > 0) void replay();
    }, RETRY_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [replay]);

  return { count, syncing, error, replay };
}
