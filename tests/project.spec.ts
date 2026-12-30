import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const image = {
  volume: 'Vol', chapter: 'Ch', pageIndex: 1, lang: 'fr', name: 'Planche.PNG',
  path: 'Raw/Vol/FR/Ch/Planche.PNG', size: png.length, sha1: createHash('sha1').update(png).digest('hex'),
};
const config = {
  schemaVersion: 1,
  data: {
    langOrder: ['fr', 'en'],
    volumes: { Vol: {
      title: 'Volume A', defaultDirection: 'ltr', dirs: { fr: 'FR' },
      chapters: { Ch: { title: 'Chapter A', order: [0, 1], excluded: [0], kinds: { 0: 'cover' } } },
    } },
  },
};
const json = (value: unknown) => strToU8(JSON.stringify(value));

function project(packaged = false) {
  const manifest = {
    schemaVersion: 2, name: packaged ? 'Packaged' : 'Reference', storageMode: packaged ? 'packaged' : 'reference',
    inventory: {
      volumes: [{ volume: 'Vol', languages: ['en', 'fr'], chapters: [{ chapter: 'Ch', pages: 2 }] }],
      images: [packaged ? { ...image, asset: 'assets/1.png' } : image],
    },
  };
  return Buffer.from(zipSync({
    'manifest.json': json(manifest),
    'config/library.json': json(config),
    'templates/panels/example.json': json({ name: 'My template' }),
    ...(packaged ? { 'assets/1.png': png } : {}),
  }));
}

async function chooseProject(page: Page, buffer: Buffer) {
  await expect(page.locator('.brand-mark')).toBeVisible();
  await page.keyboard.press('Control+o');
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[accept*=".mnproj"]').setInputFiles({ name: 'test.mnproj', mimeType: 'application/zip', buffer });
  await dialog.getByRole('button', { name: 'Open in this browser' }).click();
  return dialog;
}

async function download(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .mnproj' }).click();
  // Browser download events can arrive before React clears the busy state.
  // During a transfer Escape correctly leaves the dialog open.
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('Downloaded');
  await expect(page.locator('.project-modal')).toHaveAttribute('aria-busy', 'false');
  return readFile(await (await pending).path());
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('.welcome-actions')).toBeVisible();
});

test('a reference project keeps paths, notes and config across download, relink, and packaged import', async ({ page }, info) => {
  const dialog = await chooseProject(page, project());
  await expect(dialog.getByText(/1 missing image/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/Vol\/Ch\/2\/compare$/);
  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.fill('Keep this note');
  await editor.press('Control+Enter');

  await page.keyboard.press('Control+Shift+s');
  const include = dialog.getByRole('checkbox');
  await expect(include).toBeDisabled();
  await expect(include).not.toBeChecked();
  const reference = await download(page);
  const archive = unzipSync(reference);
  expect(JSON.parse(strFromU8(archive['manifest.json'])).inventory.images).toEqual([image]);
  expect(JSON.parse(strFromU8(archive['config/library.json']))).toEqual(config);
  expect(strFromU8(archive['templates/panels/example.json'])).toContain('My template');
  expect(strFromU8(archive['pages/Vol/Ch/1.json'])).toContain('Keep this note');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  page.on('dialog', (d) => d.accept());
  await chooseProject(page, reference);
  await expect(dialog.getByText(/1 missing image/)).toBeVisible();
  await page.reload();
  await expect(page.locator('.note-text')).toHaveText('Keep this note');
  await page.keyboard.press('Control+Shift+s');
  const root = info.outputPath('Raw');
  await mkdir(join(root, 'Vol', 'FR', 'Ch'), { recursive: true });
  const candidate = join(root, 'Vol', 'FR', 'Ch', image.name);
  await writeFile(candidate, Buffer.alloc(image.size));
  const folder = dialog.locator('.project-missing input[type="file"]');
  await folder.setInputFiles(root);
  await expect(dialog.getByRole('alert')).toContainText('No missing images matched');
  await writeFile(candidate, png);
  await folder.setInputFiles(root);
  await expect(dialog.getByRole('status')).toContainText('Linked 1');
  await expect(include).toBeChecked();
  const packaged = await download(page);
  const files = unzipSync(packaged);
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  expect(manifest.storageMode).toBe('packaged');
  expect(Buffer.from(files[manifest.inventory.images[0].asset])).toEqual(png);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.sidebar img[src^="blob:"]').first()).toHaveJSProperty('naturalWidth', 1);
  await expect(page.locator('.original-img').first()).toHaveJSProperty('naturalWidth', 1);
  await expect(page.locator('.note-text')).toHaveText('Keep this note');
  await chooseProject(page, packaged);
  await expect(dialog).toBeHidden();
  await expect(page.locator('.note-text')).toHaveText('Keep this note');
  await expect(page.locator('.sidebar img[src^="blob:"]').first()).toHaveJSProperty('naturalWidth', 1);
});

test('relinking does not commit a draft and Save As respects the confirmation', async ({ page }, info) => {
  await page.evaluate(() => localStorage.setItem('manga-memo.save-mode', 'confirm'));
  await page.reload();
  const dialog = await chooseProject(page, project());
  await expect(dialog.locator('.project-missing')).toBeVisible();
  await page.keyboard.press('Escape');
  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.fill('Confirm this note');
  await editor.press('Control+Enter');
  await page.keyboard.press('Control+Shift+s');
  const root = info.outputPath('FR');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, image.name), png);
  await dialog.locator('.project-missing input').setInputFiles(root);
  await expect(dialog.getByRole('status')).toContainText('Linked 1');
  await expect(page.locator('.save-state')).toHaveText('Unsaved');
  page.once('dialog', (d) => d.dismiss());
  await dialog.getByRole('button', { name: 'Download .mnproj' }).click();
  await expect(page.locator('.save-state')).toHaveText('Unsaved');
  page.once('dialog', (d) => d.accept());
  const saved = unzipSync(await download(page));
  expect(strFromU8(saved['pages/Vol/Ch/1.json'])).toContain('Confirm this note');
  await expect(page.locator('.save-state')).toHaveText('Saved');
});

test('buffer-backed images retain their MIME and bytes and failed preparation preserves the project', async ({ page }) => {
  // Exercise WebKit's storage format on every engine, including after a reload in
  // a browser that normally persists Blobs. The override only lives in this page.
  await page.evaluate(() => Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }));
  const dialog = await chooseProject(page, project(true));
  await expect(dialog).toBeHidden();
  const img = page.locator('.sidebar img[src^="blob:"]').first();
  await expect(img).toHaveJSProperty('naturalWidth', 1);
  const previous = await img.getAttribute('src');
  const stored = await page.evaluate(async () => {
    const db = await import(location.pathname + 'src/static/db.ts');
    const [image] = await db.allImages();
    const single = await db.getImage(image.key);
    const database = await db.openDb();
    const raw = await new Promise<{ blob: unknown }>((resolve, reject) => {
      const request = database.transaction('images').objectStore('images').get(image.key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return {
      buffer: raw.blob instanceof ArrayBuffer,
      single: [single.blob.type, single.blob.size],
      all: [image.blob.type, image.blob.size],
    };
  });
  expect(stored).toEqual({ buffer: true, single: ['image/png', png.length], all: ['image/png', png.length] });
  await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      if (this.type !== 'image/png') return original.call(this);
      Blob.prototype.arrayBuffer = original;
      return Promise.reject(new Error('Image preparation failed'));
    };
  });
  page.once('dialog', d => d.accept());
  await chooseProject(page, project(true));
  await expect(dialog.getByRole('alert')).toContainText('Image preparation failed');
  expect(await page.evaluate(async url => (await fetch(url!)).ok, previous)).toBe(true);
  await page.reload();
  await expect(img).toHaveJSProperty('naturalWidth', 1);
  await page.keyboard.press('Control+Shift+s');
  const files = unzipSync(await download(page));
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  expect(Buffer.from(files[manifest.inventory.images[0].asset])).toEqual(png);
});

test('aborting an import transaction leaves the old project usable before and after reload', async ({ page }) => {
  const dialog = await chooseProject(page, project(true));
  await expect(dialog).toBeHidden();
  const img = page.locator('.sidebar img[src^="blob:"]').first();
  await expect(img).toHaveJSProperty('naturalWidth', 1);
  const previous = await img.getAttribute('src');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.clear;
    IDBObjectStore.prototype.clear = function () {
      const request = original.call(this);
      IDBObjectStore.prototype.clear = original;
      request.addEventListener('success', () => this.transaction.abort());
      return request;
    };
  });
  page.once('dialog', (d) => d.accept());
  await chooseProject(page, project());
  await expect(dialog.getByRole('alert')).toContainText('Import failed');
  expect(await page.evaluate(async (url) => (await fetch(url!)).ok, previous)).toBe(true);
  await page.reload();
  await expect(img).toHaveJSProperty('naturalWidth', 1);
  await page.keyboard.press('Control+Shift+s');
  await expect(dialog.getByRole('textbox')).toHaveValue('Packaged');
});

test('ambiguous filenames never fill another language and packaged export needs every image', async ({ page }) => {
  const manifest = {
    schemaVersion: 2, storageMode: 'reference',
    inventory: {
      volumes: [],
      images: ['en', 'ja'].map((lang) => ({
        volume: 'V', chapter: 'C', lang, pageIndex: 0, name: '01.png', path: `V/${lang}/C/01.png`,
      })),
    },
  };
  const dialog = await chooseProject(page, Buffer.from(zipSync({ 'manifest.json': json(manifest) })));
  await expect(dialog.getByText(/2 missing images/)).toBeVisible();
  const counts = await page.evaluate(async () => {
    const store = await import(`${location.pathname}src/static/projectStore.ts`);
    const file = new File(['page'], '01.png');
    const ambiguous = await store.attachMissingImages([file]);
    Object.defineProperty(file, 'webkitRelativePath', { value: 'V/ja/C/01.png' });
    const partial = await store.attachMissingImages([file]);
    const repeat = await store.attachMissingImages([file]);
    const missing = await store.buildProjectArchive({ storageMode: 'packaged' })
      .then(() => 0, (error: { missingImages: number }) => error instanceof store.MissingImagesError && error.missingImages);
    return [ambiguous.added, partial.added, repeat.added, missing];
  });
  expect(counts).toEqual([0, 1, 0, 1]);
});

test('an older tab cannot overwrite the next project at the same page key', async ({ page, context }) => {
  const dialog = await chooseProject(page, project(true));
  await expect(dialog).toBeHidden();
  const other = await context.newPage();
  await other.goto('./');
  await expect(other.locator('.welcome-actions')).toBeVisible();
  other.once('dialog', (d) => d.accept());
  const replacement = await chooseProject(other, project());
  await expect(replacement.locator('.project-missing')).toBeVisible();
  await other.keyboard.press('Escape');

  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.fill('Belongs to the old tab');
  await editor.press('Control+Enter');
  await page.keyboard.press('Control+s');
  await expect(page.getByText(/Another tab replaced/)).toBeVisible();
  await expect(page.locator('.note-text')).toHaveText('Belongs to the old tab');
  await expect(page.locator('.outbox-chip')).toHaveCount(0);
  await other.reload();
  await expect(other.locator('.notes-sub')).toContainText('Page 2');
  await expect(other.locator('.note-text')).toHaveCount(0);
  await other.keyboard.press('Control+Shift+s');
  const saved = unzipSync(await download(other));
  expect(saved['pages/Vol/Ch/1.json']).toBeUndefined();
});

test('cancelling a demo download unblocks local import without replacing the workspace', async ({ page }) => {
  const requested = page.waitForRequest('**/demo-project.mnproj');
  await page.route('**/demo-project.mnproj', () => {});
  await page.getByRole('button', { name: 'Open the demo project' }).click();
  await requested;
  await expect(page.locator('.welcome-actions').getByText('Open a project')).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.welcome-actions').getByText('Open a project')).toBeEnabled();
  await expect(page.locator('.welcome-demo-error')).toHaveCount(0);
  const dialog = await chooseProject(page, project(true));
  await expect(dialog).toBeHidden();
});
