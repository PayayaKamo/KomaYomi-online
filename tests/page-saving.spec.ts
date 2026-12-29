import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

test.beforeEach(async ({ page }) => {
  const manifest = {
    schemaVersion: 2,
    name: 'Page saves',
    storageMode: 'reference',
    inventory: {
      volumes: [{ volume: 'V', languages: ['en'], chapters: [{ chapter: 'C', pages: 2 }] }],
      images: [],
    },
  };
  const archive = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) });
  await page.clock.install({ time: new Date('2025-01-01T12:00:00Z') });
  await page.goto('./');
  await page.evaluate(async (bytes) => {
    const { importProjectFile } = await import(`${location.pathname}src/static/projectStore.ts`);
    await importProjectFile(new File([new Uint8Array(bytes)], 'notes.mnproj'));
    history.replaceState(null, '', '#/V/C/1/panels');
  }, Array.from(archive));
  await page.reload();
  await expect(page.locator('.notes-sub')).toContainText('Page 1');
  // Keep both edits within the debounce window, even on slow machines.
  await page.clock.pauseAt(new Date('2025-01-01T12:01:00Z'));
});

async function addNote(page: Page, text: string) {
  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.fill(text);
  await editor.press('Control+Enter');
  await expect(page.locator('.notes-scroll')).toContainText(text);
}

async function savedNotes(page: Page, pageIndex: number) {
  return page.evaluate(async (pageIndex) => {
    const { readPageDoc } = await import(`${location.pathname}src/static/projectStore.ts`);
    const doc = await readPageDoc({ volume: 'V', chapter: 'C', pageIndex });
    return doc?.notes.map((note: { text: string }) => note.text) ?? [];
  }, pageIndex);
}

test('turning the page before autosave preserves edits on both pages', async ({ page }) => {
  await addNote(page, 'First page');
  await page.getByTitle('Page 2', { exact: true }).click();
  await expect(page.locator('.notes-sub')).toContainText('Page 2');
  expect(await savedNotes(page, 0)).toEqual(['First page']);
  await addNote(page, 'Second page');
  expect(await savedNotes(page, 1)).toEqual([]);
  await page.clock.fastForward(700);
  await expect(page.locator('.save-state')).toHaveText('Saved');
  expect(await savedNotes(page, 0)).toEqual(['First page']);
  expect(await savedNotes(page, 1)).toEqual(['Second page']);
});

test('a slow autosave cannot mark newer edits as saved', async ({ page }) => {
  // Hold the first transaction's completion notification until the second edit is on screen.
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args);
      if (tx.mode === 'readwrite' && tx.objectStoreNames.contains('pages')) {
        IDBDatabase.prototype.transaction = transaction;
        tx.addEventListener('complete', (event) => {
          event.stopImmediatePropagation();
          window.addEventListener('release-save', () => tx.dispatchEvent(new Event('complete')), { once: true });
        }, { capture: true, once: true });
      }
      return tx;
    };
  });
  await addNote(page, 'Original');
  await page.clock.fastForward(700);
  await expect(page.locator('.save-state')).toHaveText('Saving…');
  await addNote(page, 'New edit');
  expect(await savedNotes(page, 0)).toEqual(['Original']);
  await page.evaluate(() => window.dispatchEvent(new Event('release-save')));
  await expect(page.locator('.save-state')).toHaveText('Pending');
  await page.clock.fastForward(700);
  await expect(page.locator('.save-state')).toHaveText('Saved');
  expect(await savedNotes(page, 0)).toEqual(['Original', 'New edit']);
});

test('hiding the tab does not commit changes in confirm mode', async ({ page }) => {
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await addNote(page, 'Keep this');
  await page.getByTitle('Save changes (Enter)').click();
  await expect(page.locator('.save-state')).toHaveText('Saved');
  await addNote(page, 'Discard this');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
  });
  await page.clock.fastForward(1000);
  expect(await savedNotes(page, 0)).toEqual(['Keep this']);
  await page.getByTitle('Discard changes (Esc)').click();
  await expect(page.locator('.note-text')).toHaveText(['Keep this']);
  await expect(page.locator('.save-state')).toHaveText('Saved');
});

test('a failed write blocks navigation until the page can be saved', async ({ page }) => {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'pages') return put.apply(this, args);
      IDBObjectStore.prototype.put = put;
      throw new Error('Test write failure');
    };
  });
  await addNote(page, 'Retry me');
  const next = page.getByTitle('Page 2', { exact: true });
  await next.click();
  await expect(page.getByText(/Test write failure/)).toBeVisible();
  await expect(page.locator('.notes-sub')).toContainText('Page 1');
  expect(await savedNotes(page, 0)).toEqual([]);
  await next.click();
  await expect(page.locator('.notes-sub')).toContainText('Page 2');
  expect(await savedNotes(page, 0)).toEqual(['Retry me']);
});
