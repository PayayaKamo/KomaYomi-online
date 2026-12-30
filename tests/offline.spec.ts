import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { build } from 'vite';

const base = '/KomaYomi-online/';
const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
};

/** Serve only the production directory. A second build at the same URL simulates a Pages deployment. */
async function serve(dist: string) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    const file = path.slice(base.length) || 'index.html';
    res.setHeader('Cache-Control', 'no-store');
    if (!path.startsWith(base) || !/^(assets\/)?[\w.-]+$/.test(file)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(join(dist, file));
      res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
      res.end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  return {
    url: 'http://127.0.0.1:' + address.port + base,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

const project = Buffer.from(zipSync({
  'manifest.json': strToU8(JSON.stringify({
    schemaVersion: 2, name: 'Private project', storageMode: 'packaged',
    inventory: {
      volumes: [{ volume: 'V', languages: ['ja'], chapters: [{ chapter: 'C', pages: 1 }] }],
      images: [{ volume: 'V', chapter: 'C', pageIndex: 0, lang: 'ja', name: '1.png', asset: 'assets/1.png' }],
    },
  })),
  'assets/1.png': Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
}));

const deploy = (outDir: string, version: string) => build({
  logLevel: 'error',
  build: { outDir },
  plugins: [{ name: 'test-version', transformIndexHtml: html => html.replace('<title>', '<title>' + version + ' ') }],
});

async function checkUpdate(page: Page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update();
    const worker = reg.installing || reg.waiting;
    if (!worker) throw new Error('No new worker');
    return new Promise<string>(resolve => {
      const inspect = () => {
        if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state);
      };
      worker.addEventListener('statechange', inspect);
      inspect();
    });
  });
}

test('production shell reopens local work offline and waits for a safe update', async ({ page, context }, info) => {
  test.setTimeout(60_000);
  const dist = info.outputPath('dist');
  await deploy(dist, 'First');
  const site = await serve(dist);
  try {
    await page.goto(site.url);
    await expect(page.locator('.pwa-ready')).toBeVisible();
    expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)).toBe(site.url);
    await page.keyboard.press('Control+o');
    await page.locator('input[accept*=".mnproj"]').setInputFiles({
      name: 'private.mnproj', mimeType: 'application/zip', buffer: project,
    });
    await page.getByRole('button', { name: 'Open in this browser' }).click();
    await expect(page.locator('.original-img')).toHaveJSProperty('naturalWidth', 1);
    await page.keyboard.press('b');
    await expect(page.locator('.marks-toast')).toBeVisible();
    const editor = page.getByPlaceholder(/Capture observations/);
    await editor.fill('Saved before going offline');
    await editor.press('Control+Enter');
    await expect(page.locator('.save-state')).toHaveText('Saved');

    // An arbitrary same-origin response under assets/ must not join the shell.
    await writeFile(join(dist, 'assets/private.mnproj'), project);
    const cached = await page.evaluate(async () => {
      if (!(await fetch('./assets/private.mnproj')).ok) throw new Error('Fixture missing');
      const names = await caches.keys();
      const cache = await caches.open(names[0]);
      await caches.open('another-pages-site');
      return { names, urls: (await cache.keys()).map(req => req.url) };
    });
    expect(cached.names).toHaveLength(1);
    for (const url of cached.urls) {
      expect(url.startsWith(site.url)).toBe(true);
      expect(url.slice(site.url.length)).toMatch(/^(index\.html|manifest\.webmanifest|icon[\w-]*\.(png|svg)|assets\/[\w.-]+\.(js|css))$/);
    }

    await page.close();
    await context.setOffline(true);
    const reader = await context.newPage();
    const response = await reader.goto(site.url + '?offline=1#/V/C/1/compare');
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(reader.locator('.original-img')).toHaveJSProperty('naturalWidth', 1);
    await expect(reader.locator('.note-text')).toHaveText('Saved before going offline');
    await reader.locator('.marks-trigger').click();
    await expect(reader.locator('.marks-row')).toHaveCount(1);
    await reader.keyboard.press('Escape');
    await context.setOffline(false);
    const secondTab = await context.newPage();
    await secondTab.goto(site.url + 'index.html#/V/C/1/compare');
    const draft = secondTab.getByPlaceholder(/Capture observations/);
    await draft.fill('Keep this unsubmitted note');
    await expect(draft).toHaveValue('Keep this unsubmitted note');

    await deploy(dist, 'Second');
    const icon = join(dist, 'icon.svg');
    const original = await readFile(icon);
    await writeFile(icon, 'incomplete deployment');
    expect(await checkUpdate(reader)).toBe('redundant');
    await reader.reload();
    await expect(reader).toHaveTitle(/^First /);
    await expect(reader.locator('.note-text')).toHaveText('Saved before going offline');
    await writeFile(icon, original);
    expect(await checkUpdate(reader)).toBe('installed');
    await expect(draft).toHaveValue('Keep this unsubmitted note');
    const upgrade = secondTab.locator('.pwa-update').getByRole('button', { name: 'Reload' });
    await expect(upgrade).toBeDisabled();
    await reader.locator('.pwa-update').getByRole('button', { name: 'Reload' }).click();
    await expect(reader).toHaveTitle(/^Second /);
    await expect(reader.locator('.note-text')).toHaveText('Saved before going offline');
    await expect(secondTab).toHaveTitle(/^First /);
    await expect(draft).toHaveValue('Keep this unsubmitted note');
    await draft.fill('');
    await upgrade.click();
    await expect(secondTab).toHaveTitle(/^Second /);
    const names = await reader.evaluate(() => caches.keys());
    expect(names).toContain('another-pages-site');
    expect(names).not.toContain(cached.names[0]);
    expect(names).toHaveLength(2);
  } finally {
    site.close();
  }
});
