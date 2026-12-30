import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { createBookmark, rateBookmark, reviewDay } from '../src/lib/bookmarks';

const languages = ['ja', 'en'];
const archive = zipSync({
  'manifest.json': strToU8(JSON.stringify({
    schemaVersion: 2, name: 'Practice', storageMode: 'packaged',
    inventory: {
      volumes: [{ volume: 'V', languages, chapters: [{ chapter: 'C', pages: 2 }] }],
      images: [0, 1].flatMap((pageIndex) => languages.map((lang) => ({
        volume: 'V', chapter: 'C', pageIndex, lang, name: '1.png', asset: 'assets/1.png',
      }))),
    },
  })),
  'config/library.json': strToU8(JSON.stringify({
    data: { langOrder: languages, volumes: { V: { chapters: { C: { order: [1, 0] } } } } },
  })),
  'assets/1.png': Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
});

async function open(page: Page) {
  await page.goto('./');
  await page.evaluate(async (bytes) => {
    const store = await import(location.pathname + 'src/static/projectStore.ts');
    await store.importProjectFile(new File([new Uint8Array(bytes)], 'practice.mnproj'));
    for (const index of [0, 1]) {
      const doc = store.createDefaultDoc('V', 'C', index);
      await store.writePageDoc({
        ...doc,
        panels: [
          { id: 'p1', rect: { x: 0, y: 0, w: 1, h: 0.4 } },
          { id: 'p2', rect: { x: 0, y: 0.5, w: 1, h: 0.4 } },
        ],
        offsets: { ja: { x: 0.05, y: 0, scale: 1.25 } },
        panelOffsets: { p2: { ja: { x: 0, y: 0.025, scale: 1.2 } } },
        notes: [
          { id: 'a', scope: 'panel', panelId: 'p2', text: '**Answer ' + index + '**', tags: ['words'] },
          { id: 'b', scope: 'page', panelId: null, text: 'Page clue', tags: [] },
        ].map((note) => ({ ...note, createdAt: doc.updatedAt, updatedAt: doc.updatedAt })),
      });
    }
    history.replaceState(null, '', '#/V/C/2/compare');
  }, Array.from(archive));
  await page.reload();
  await expect(page.locator('#panel-p2')).toBeVisible();
}

const documents = (page: Page) => page.evaluate(async () => {
  const db = await import(location.pathname + 'src/static/db.ts');
  const { readMeta } = await import(location.pathname + 'src/static/projectStore.ts');
  return db.allPageDocs(await readMeta());
});

test('bookmarks follow stable ids, support search, and stay with one import', async ({ page }) => {
  await open(page);
  await page.keyboard.press('b');
  await expect(page.locator('.marks-toast')).toHaveText('Page bookmarked');
  await page.locator('#panel-p2').click();
  await page.keyboard.press('b');
  await page.keyboard.press('Shift+b');
  const dialog = page.locator('.marks-modal');
  await expect(dialog.locator('.marks-row')).toHaveCount(2);
  await dialog.getByRole('button', { name: /^Edit.*Panel 2/ }).click();
  await dialog.getByLabel('Bookmark name').fill('Bilingual exercise');
  await page.keyboard.press('Enter');
  await dialog.getByRole('searchbox').pressSequentially('bilingual');
  await expect(dialog.locator('.marks-target')).toHaveCount(1);
  await expect(dialog.locator('.marks-target')).toContainText('Page 1 · Panel 2');
  await page.keyboard.press('Escape');
  await page.keyboard.press(']');
  await expect(page).toHaveURL(/#\/V\/C\/1\/compare$/);
  await page.reload();
  await page.locator('.marks-trigger').click();
  await dialog.getByText('Bilingual exercise').click();
  await expect(page).toHaveURL(/#\/V\/C\/2\/compare$/);
  await expect(page.locator('#panel-p2.sel')).toBeVisible();
  await page.keyboard.press('Shift+b');
  await dialog.getByText(/whole page/).click();
  await expect(page.locator('.original-tab')).toBeVisible();
  await open(page);
  await page.locator('.marks-trigger').click();
  await expect(dialog.locator('.marks-empty')).toBeVisible();
});

test('review hides the answer, supports comparison and retries without writing to the project', async ({ page }) => {
  await open(page);
  const before = await documents(page);
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await page.locator('#panel-p2').dblclick();
  await page.locator('.pd-head').getByRole('button', { name: /Toggle bookmark/ }).click();
  await page.keyboard.press('Shift+b');
  const dialog = page.locator('.marks-modal');
  await dialog.getByText('Review due (1)').click();
  await expect(dialog.locator('.review-artwork-crop')).toBeVisible();
  await expect(dialog.locator('.crop-inner')).toHaveCSS('transform', /matrix\(1.5,/);
  await expect(dialog).not.toContainText('Answer');
  await dialog.getByText('Show notes').click();
  await expect(dialog.locator('.marks-answer strong')).toHaveText('Answer 1');
  await expect(dialog).not.toContainText('Page clue');
  await dialog.getByText('Side by side').click();
  await expect(dialog.locator('.review-artwork-crop:visible')).toHaveCount(2);
  await dialog.getByText('Again', { exact: true }).click();
  await dialog.getByText('Repeat missed items (1)').click();
  await expect(dialog).not.toContainText('Answer');
  await dialog.getByText('Show notes').click();
  await dialog.getByText('Remembered', { exact: true }).click();
  await expect(dialog).toContainText('1 remembered');
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Review due (0)')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.reload();
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.keyboard.press('Shift+b');
  await expect(dialog.getByText('Review due (0)')).toBeDisabled();
  expect(await documents(page)).toEqual(before);
});

test('review intervals use calendar days and early practice does not skip a step', () => {
  const today = reviewDay(new Date(2026, 2, 8, 23, 59));
  expect(reviewDay(new Date(2026, 2, 9)) - today).toBe(1);
  let mark = createBookmark({ volume: 'V', chapter: 'C', pageIndex: 1 });
  let day = today;
  for (const interval of [1, 3, 7, 14, 30, 30]) {
    mark = rateBookmark(mark, true, day);
    expect(mark.due).toBe(day + interval);
    expect(rateBookmark(mark, true, day)).toEqual(mark);
    day += interval;
  }
  expect(rateBookmark(mark, false, day)).toMatchObject({ step: 0, due: day });
});

test('a cancelled bookmark jump keeps an unsubmitted note intact', async ({ page }) => {
  await open(page);
  await page.keyboard.press('b');
  await page.keyboard.press(']');
  await expect(page).toHaveURL(/#\/V\/C\/1\/compare$/);
  const editor = page.getByPlaceholder(/Capture observations/);
  await editor.pressSequentially('B');
  await expect(editor).toHaveValue('B');
  await editor.pressSequentially(' is part of this note');
  await page.locator('.marks-trigger').click();
  await expect(page.locator('.marks-row')).toHaveCount(1);
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('.marks-target').click();
  await expect(page.locator('.marks-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/V\/C\/1\/compare$/);
  await expect(editor).toHaveValue('B is part of this note');
});

test.describe('touch review', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test('reviewing a different page keeps the reader in place on phone and tablet', async ({ page }) => {
    await open(page);
    const trigger = page.locator('.marks-trigger');
    const dialog = page.locator('.marks-modal');
    await trigger.tap();
    await dialog.getByText('Bookmark page').tap();
    await dialog.getByRole('button', { name: 'Close' }).tap();
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.locator('.page-nav').getByRole('button', { name: /Next page/ }).tap();
    await expect(page).toHaveURL(/#\/V\/C\/1\/compare$/);
    await trigger.tap();
    await dialog.getByText('Review all (1)').tap();
    await expect(dialog.locator('.review-artwork-crop')).toBeVisible();
    await expect(dialog).not.toContainText('Page clue');
    await page.setViewportSize({ width: 320, height: 680 });
    await dialog.getByText('Show notes').tap();
    await expect(dialog.locator('.marks-answer')).toContainText('Page clue');
    await expect(dialog.locator('.marks-answer')).toContainText('Answer 1');
    await expect(dialog.locator('.marks-answer')).not.toContainText('Answer 0');
    await dialog.getByText('Side by side').tap();
    await expect(dialog.locator('figure')).toHaveCount(2);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByText('Remembered', { exact: true }).tap();
    await dialog.getByRole('button', { name: 'Close' }).tap();
    await expect(page).toHaveURL(/#\/V\/C\/1\/compare$/);
  });
});
