/** Keep the worker and its control scope inside the deployed GitHub Pages project. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  const base = new URL(import.meta.env.BASE_URL, location.origin);
  return navigator.serviceWorker.register(new URL('sw.js', base), { scope: base.href, updateViaCache: 'none' });
}
