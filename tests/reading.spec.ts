import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const languages = ['ja', 'en'];
const volumes = [
  { volume: 'V', languages, chapters: [
    { chapter: '1', pages: 3 }, { chapter: '2', pages: 1 }, { chapter: '3', pages: 1 }, { chapter: '4', pages: 0 },
  ] },
  { volume: 'W/2', languages, chapters: [{ chapter: '1', pages: 1 }] },
];
const images = volumes.flatMap(({ volume, chapters }) => chapters.flatMap(({ chapter, pages }) =>
  Array.from({ length: pages }, (_, pageIndex) => languages.map((lang) => ({
    volume, chapter, pageIndex, lang, name: '1.png', asset: 'assets/1.png',
  }))).flat(),
));
const manifest = { name: 'Reading', schemaVersion: 2, storageMode: 'packaged', inventory: { volumes, images } };
const config = { data: { langOrder: languages, volumes: { V: { chapters: {
  1: { order: [2, 0, 1], excluded: [0] }, 2: { hidden: true }, 3: { excluded: [0] },
} } } } };
const archive = zipSync({
  'manifest.json': strToU8(JSON.stringify(manifest)),
  'config/library.json': strToU8(JSON.stringify(config)),
  'assets/1.png': Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
});

async function open(page: Page, hash: string) {
  await page.goto('./');
  await page.evaluate(async ({ bytes, hash }) => {
    const store = await import(location.pathname + 'src/static/projectStore.ts');
    await store.importProjectFile(new File([new Uint8Array(bytes)], 'reading.mnproj'));
    for (const [volume, chapter, index] of [['V', '1', 2], ['V', '2', 0], ['W/2', '1', 0]] as const) {
      const doc = store.createDefaultDoc(volume, chapter, index);
      await store.writePageDoc({
        ...doc, readingDirection: 'rtl',
        notes: chapter === '2' ? [{
          id: 'hidden', scope: 'page', text: 'Hidden chapter', tags: [], createdAt: doc.updatedAt, updatedAt: doc.updatedAt,
        }] : [],
        panels: [
          { id: 'p1', rect: { x: 0, y: 0, w: 1, h: 0.4 } },
          { id: 'p2', rect: { x: 0, y: 0.5, w: 1, h: 0.4 } },
        ],
      });
    }
    history.replaceState(null, '', location.pathname + hash);
  }, { bytes: Array.from(archive), hash });
  await page.reload();
}

test('resume uses visible order, restores detail and distinguishes page and panel steps', async ({ page }) => {
  await open(page, '#/V/1/3/compare/panel/p2');
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.locator('.pd-back').click();
  await page.locator('#panel-p2').dblclick();
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.reload();
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.locator('.pd-back').click();
  await page.locator('.brand-mark').click();
  const resume = page.locator('.resume-reading');
  await expect(resume).toContainText('Page 1 of 2');
  await expect(resume).toContainText('Panel 2');
  await page.reload();
  await resume.click();
  await expect(page.locator('#panel-p2.sel')).toBeVisible();
  await page.reload();
  await expect(page.locator('#panel-p2.sel')).toBeVisible();
  await page.locator('#panel-p2').dblclick();
  await page.locator('.pd-foot-right button:not(.pd-page)').click();
  await expect(page).toHaveURL(/#\/W%2F2\/1\/1\/compare\/panel\/p1$/);
  await expect(page.locator('.pd-foot-right .pd-page')).toBeDisabled();
  await page.locator('.pd-back').click();
  await expect(page).toHaveURL(/#\/W%2F2\/1\/1\/compare$/);
  await page.locator('#panel-p1').dblclick();
  await page.reload();
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.locator('.pd-page').first().click();
  await expect(page).toHaveURL(/#\/V\/1\/2\/compare$/);
  await expect(page.locator('.original-tab')).toBeVisible();
  await page.locator('.page-nav').getByRole('button', { name: /Next page/ }).click();
  await expect(page.locator('.crumb-vol')).toContainText('W/2');
  await page.keyboard.press('[');
  await expect(page.locator('.original-tab')).toBeVisible();
  await page.keyboard.press('[');
  await expect(page.locator('#panel-p1')).toBeVisible();
  await expect(page.locator('.page-nav').getByRole('button', { name: /Previous page/ })).toBeDisabled();
});

test('hidden pages can be searched but cannot interrupt reading or overwrite progress', async ({ page }) => {
  await open(page, '#/W%2F2/1/1/compare');
  await expect(page.locator('#panel-p1')).toBeVisible();
  await page.getByRole('button', { name: 'Overview / search' }).click();
  await expect(page.locator('.note-hit-text')).toHaveText('Hidden chapter');
  await expect(page.locator('.note-hit-jump')).toBeDisabled();
  await page.evaluate(() => { location.hash = '#/V/2/1/compare'; });
  await expect(page.locator('.banner.error')).toContainText('missing or hidden');
  await expect(page.locator('.resume-reading')).toContainText('W/2');
  await page.getByRole('button', { name: 'Read from the start' }).click();
  await expect(page).toHaveURL(/#\/V\/1\/3\/compare$/);
  await expect(page.locator('#panel-p1')).toBeVisible();
  await expect(page.locator('.banner.error')).toHaveCount(0);
});

test('a saved panel link survives a new visit but never crosses into a replacement project', async ({ page }) => {
  await open(page, '#/V/1/3/compare/panel/p2');
  await expect(page.locator('.pd-head')).toBeVisible();
  await page.goto('./');
  await page.reload();
  await page.locator('.resume-reading').click();
  await expect(page).toHaveURL(/#\/V\/1\/3\/compare\/panel\/p2$/);
  await expect(page.locator('.pd-head')).toBeVisible();
  await open(page, '');
  await expect(page.getByRole('button', { name: /Start.*V/ })).toBeVisible();
  await expect(page.locator('.resume-reading')).toHaveCount(0);
});

test('read mode allows resuming and inspecting a project but prevents replacing it', async ({ page }) => {
  await open(page, '#/V/1/3/compare');
  await expect(page.locator('#panel-p1')).toBeVisible();
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await page.locator('.brand-mark').click();
  const actions = page.locator('.welcome-actions');
  await expect(actions.getByText('Open the demo project')).toBeDisabled();
  await expect(actions.getByText('Open a project')).toBeDisabled();
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.sidebar-foot button').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.project-modal input')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.resume-reading').click();
  await expect(page.locator('#panel-p1')).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.keyboard.press('Control+o');
  await expect(page.locator('.project-modal input[accept*=".mnproj"]')).toHaveCount(1);
});

test.describe('touch layouts', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('the phone reader shares the focused language across views and visits', async ({ page }) => {
    await open(page, '#/V/1/3/compare');
    const english = page.getByRole('tab', { name: 'EN', exact: true });
    await expect(page.locator('#panel-p1 .lang-pane')).toHaveCount(1);
    await english.click();
    await expect(page.locator('#panel-p1 .lang-pane[data-lang="en"]')).toBeVisible();
    await page.getByRole('button', { name: 'Original', exact: true }).click();
    await expect(english).toHaveAttribute('aria-selected', 'true');
    await page.locator('.brand-mark').click();
    await expect(page.locator('.resume-reading')).toBeVisible();
    await page.reload();
    await page.locator('.resume-reading').click();
    await expect(english).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#\/V\/1\/3\/original$/);
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.locator('#panel-p1 .lang-pane[data-lang="en"]')).toBeVisible();
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.locator('#panel-p1 .lang-pane')).toHaveCount(2);
    await expect(english).toHaveCount(0);
  });
});
