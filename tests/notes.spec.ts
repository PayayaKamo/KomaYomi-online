import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strToU8, zipSync } from 'fflate';

const json = (value: unknown) => strToU8(JSON.stringify(value));
const stamp = '2026-01-03T12:00:00Z';

async function openNotes(page: Page, bulkCount = 0) {
  const manifest = {
    schemaVersion: 2,
    name: 'Study',
    storageMode: 'reference',
    inventory: {
      volumes: [{ volume: 'V', languages: ['en'], chapters: [{ chapter: '1', pages: 3 }] }],
      images: [],
    },
  };
  const base = { createdAt: stamp, updatedAt: stamp, scope: 'page', panelId: null, tags: ['daily'] };
  const doc = {
    volume: 'V', chapter: '1', readingDirection: 'rtl', offsets: {}, updatedAt: stamp,
    panels: [
      { id: 'right', rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 } },
      { id: 'bottom', rect: { x: 0, y: 0.5, w: 1, h: 0.5 } },
    ],
    groups: [{ id: 'pair', panelIds: ['bottom', 'right'] }],
  };
  const first = [
    { ...base, id: 'intro', text: 'Introduction', source: { url: 'https://example.com/intro' } },
    {
      ...base, id: 'term', type: 'vocab', scope: 'panel', panelId: 'right', tags: ['daily', 'N3'],
      text: '見上げる\n**look**, "up"\n例文',
      source: { title: '辞書', url: 'https://www.example.com/word', text: 'page 2' },
    },
    {
      ...base, id: 'formula', type: 'vocab', scope: 'panel', panelId: 'bottom', tags: ['@tag'],
      text: '=1+1\r\n  +2', source: { title: '-5', text: '＝text' },
    },
  ];
  const second = [
    { ...base, id: 'other', type: 'custom', text: 'Second page', source: { text: 'Notebook' } },
    ...Array.from({ length: bulkCount }, (_, i) => ({ ...base, id: String(i), type: 'vocab', text: 'Bulk ' + i })),
  ];
  const archive = zipSync({
    'manifest.json': json(manifest),
    'config/library.json': json({ data: { noteTypes: [{ id: 'custom', name: 'Pronunciation', color: '#123456' }] } }),
    'pages/V/1/0.json': json({ ...doc, pageIndex: 0, notes: first }),
    'pages/V/1/1.json': json({ ...doc, pageIndex: 1, notes: second }),
    'pages/V/1/2.json': json({ ...doc, pageIndex: 2, notes: [] }),
  });
  await page.goto('./');
  await page.evaluate(async (bytes) => {
    const { importProjectFile } = await import(`${location.pathname}src/static/projectStore.ts`);
    await importProjectFile(new File([new Uint8Array(bytes)], 'study.mnproj'));
    history.replaceState(null, '', '#/V/1/1/panels');
  }, Array.from(archive));
  await page.reload();
  await expect(page.locator('.notes-sub')).toContainText('Page 1');
}

const overview = (page: Page) => page.getByRole('button', { name: 'Overview / search' }).click();
const status = (page: Page) => page.locator('.notes-search [role="status"]');

async function downloadCsv(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export vocabulary CSV' }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('KomaYomi-vocabulary.csv');
  return readFile(await download.path(), 'utf8');
}

test('a stale tab cannot search, count tags or download vocabulary from a replacement project', async ({ page, context }) => {
  await openNotes(page);
  await overview(page);
  await expect(status(page)).toContainText('Notes (4)');
  const other = await context.newPage();
  await openNotes(other, 1);
  await page.bringToFront();

  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await page.getByRole('button', { name: 'Export vocabulary CSV' }).click();
  await expect(page.getByRole('alert')).toContainText('Another tab replaced');
  await page.locator('.search-input').fill('Bulk');
  await expect(page.locator('.notes-search [role="alert"] button')).toBeVisible();
  await expect(page.locator('.note-hit-text')).toHaveCount(0);
  const tagError = await page.evaluate(async () => {
    const { api } = await import(`${location.pathname}src/api.ts`);
    return api.tags().then(() => null, (error: Error) => error.name);
  });
  expect(tagError).toBe('WorkspaceChangedError');
  expect(downloads).toEqual([]);

  await overview(other);
  await expect(status(other)).toContainText('Notes (5)');
  expect(await downloadCsv(other)).toContain('Bulk 0');
});

test('page filters, grouped panel numbers and recurring tags and sources match the displayed notes', async ({ page }) => {
  await openNotes(page);
  await overview(page);
  await expect(status(page)).toContainText('Notes (4) · Pages (2)');
  await page.getByRole('spinbutton', { name: 'Page' }).fill('1');
  await expect(status(page)).toContainText('Notes (3) · Pages (1)');
  await expect(page.locator('.note-hit-jump')).toHaveText(['Page 1 · whole page', 'Page 1 · Panel 1', 'Page 1 · Panel 2']);
  await expect(page.locator('.note-hit-text').last()).toHaveText('見上げる look, "up" 例文');
  const group = page.getByLabel('Group results by');
  await group.selectOption('tag');
  await expect(page.locator('.note-group-head b, .note-hit-jump')).toHaveText([
    '# daily', 'Page 1 · whole page', 'Page 1 · Panel 2', '# @tag', 'Page 1 · Panel 1',
  ]);
  await group.selectOption('source');
  await expect(page.locator('.note-group-head b, .note-hit-jump')).toHaveText([
    'example.com', 'Page 1 · whole page', 'Page 1 · Panel 2', '＝text', 'Page 1 · Panel 1',
  ]);
  await page.getByRole('spinbutton', { name: 'Page' }).fill('2');
  await expect(page.locator('.note-hit-text')).toHaveText(['Second page']);
  await expect(page.locator('.note-group-head b')).toHaveText('Notebook');
  await page.locator('.search-input').fill('no such entry');
  await expect(status(page)).toContainText('Notes (0) · Pages (0)');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(status(page)).toContainText('Notes (4) · Pages (2)');
  await page.locator('.search-input').fill('pronunciation');
  await expect(page.locator('.note-hit-text')).toHaveText(['Second page']);
});

test('read-only vocabulary preview and filtered CSV agree and protect formula-like fields', async ({ page }) => {
  await openNotes(page);
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await overview(page);
  await page.getByRole('button', { name: /Vocabulary only/ }).click();
  await expect(page.locator('.note-hit-jump')).toHaveText(['Page 1 · Panel 1', 'Page 1 · Panel 2']);
  const header = '\uFEFFTerm,Definition,Tags,Volume,Chapter,Page,Panel,Source title,Source URL,Source text\r\n';
  const term = '"見上げる","**look**, ""up""\r\n例文","daily, N3","V","1","1","2","辞書","https://www.example.com/word","page 2"\r\n';
  const formula = `"'=1+1","'  +2","'@tag","V","1","1","1","'-5","","'＝text"\r\n`;
  expect(await downloadCsv(page)).toBe(header + formula + term);
  await page.getByLabel('All volumes').selectOption('V');
  await page.getByLabel('All chapters').selectOption('1');
  await page.getByRole('spinbutton', { name: 'Page' }).fill('1');
  await page.getByLabel('All tags').selectOption('N3');
  await page.getByLabel('All sources').selectOption('example.com');
  await page.locator('.search-input').fill('#n3');
  await expect(page.locator('.note-hit-jump')).toHaveText(['Page 1 · Panel 2']);
  expect(await downloadCsv(page)).toBe(header + term);
  await page.locator('.search-input').fill('unrelated');
  await expect(status(page)).toContainText('Notes (0) · Pages (0)');
  await expect(page.getByLabel('All sources')).toHaveValue('example.com');
  await expect(page.getByRole('button', { name: 'Export vocabulary CSV' })).toBeDisabled();
});

test('CSV includes matches beyond the 800-note preview', async ({ page }) => {
  await openNotes(page, 2001);
  await overview(page);
  await page.locator('.search-input').fill('bulk');
  await expect(page.getByText(/Showing the first 800/)).toBeVisible();
  const csv = await downloadCsv(page);
  expect(csv.split('\r\n')).toHaveLength(2003);
  expect(csv).toContain('"Bulk 2000"');
  expect(csv).not.toContain('見上げる');
});

test('autosaved vocabulary can be found and downloaded using the current interface language', async ({ page }) => {
  await openNotes(page);
  await page.locator('.note-type-row').getByRole('button', { name: 'Vocabulary' }).click();
  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.fill('言葉\nword');
  await editor.press('Control+Enter');
  await overview(page);
  await page.getByLabel('Interface language').selectOption('ja');
  await page.locator('.search-input').fill('単語');
  await expect(status(page)).toContainText('3 件（1 ページ）');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '単語帳をCSV出力' }).click();
  const csv = await readFile(await (await pending).path(), 'utf8');
  expect(csv).toContain('\uFEFF単語,意味,タグ,巻,話,ページ,コマ');
  expect(csv).toContain('"言葉","word"');
});

test('personal source titles work offline and unconfirmed vocabulary stays out of search and CSV', async ({ page }) => {
  await openNotes(page);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.locator('.note-type-row').getByRole('button', { name: 'Vocabulary' }).click();
  await page.getByPlaceholder(/Capture observations/).fill('Pending word');
  await page.getByRole('button', { name: /Add source/ }).click();
  await page.getByPlaceholder(/https:.*links pasted/).fill('https://example.org');
  await expect(page.getByRole('button', { name: 'Fetch title' })).toHaveCount(0);
  await page.getByPlaceholder('Title (optional)').fill('Manual title');
  await page.getByRole('button', { name: 'Add note' }).click();
  await overview(page);
  await expect(page.getByText(/include saved notes only/)).toBeVisible();
  await expect(status(page)).toContainText('Notes (4) · Pages (2)');
  expect(await downloadCsv(page)).not.toContain('Pending word');
  await page.getByTitle('Save changes (Enter)').click();
  await page.locator('.search-input').fill('manual title');
  await expect(page.locator('.note-hit-text')).toHaveText(['Pending word']);
  expect(await downloadCsv(page)).toContain('"Pending word","","","V","1","1","","Manual title","https://example.org",""');
});
