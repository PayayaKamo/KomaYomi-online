import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { registerServiceWorker } from '../pwa';

/** Only the tab which requested an upgrade may reload, and only while its editor is clean. */
export function usePwaStatus(busy: boolean) {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [cached, setCached] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);
  const registration = useRef<ServiceWorkerRegistration>();
  const reloading = useRef(false);
  const blocked = useRef(busy);

  useLayoutEffect(() => {
    blocked.current = busy;
  }, [busy]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      void registration.current?.update().catch(() => undefined);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const container = navigator.serviceWorker;
    let controlled = false;

    void registerServiceWorker().then((reg) => {
      if (signal.aborted) return;
      registration.current = reg;
      controlled = !!reg.active && reg.active === container.controller;
      setCached(controlled);
      if (reg.waiting && controlled) setUpdateReady(true);
      const watchInstall = () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && controlled) setUpdateReady(true);
        }, { signal });
      };
      watchInstall();
      reg.addEventListener('updatefound', watchInstall, { signal });
      container.addEventListener('controllerchange', () => {
        if (!container.controller) return;
        if (controlled) {
          if (reloading.current && !blocked.current) location.reload();
          else setUpdateReady(true);
        }
        controlled = true;
        setCached(true);
      }, { signal });
    }).catch(() => {
      // Registration may be disabled or the network unavailable. The current app still works.
    });
    return () => {
      controller.abort();
      registration.current = undefined;
    };
  }, []);

  const applyUpdate = useCallback(() => {
    if (blocked.current) return;
    const waiting = registration.current?.waiting;
    if (!waiting) location.reload();
    else {
      reloading.current = true;
      waiting.postMessage('SKIP_WAITING');
    }
  }, []);

  return { online, cached, updateReady, applyUpdate, dismiss: () => setUpdateReady(false) };
}
