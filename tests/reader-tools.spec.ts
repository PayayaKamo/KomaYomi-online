import { expect, test, type Locator } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

test.beforeEach(async ({ page }) => {
  const languages = ['ja', 'en'];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const manifest = {
    schemaVersion: 2, name: 'Two languages', storageMode: 'packaged',
    inventory: {
      volumes: [{ volume: 'V', languages, chapters: [{ chapter: 'C', pages: 1 }] }],
      images: languages.map((lang) => ({
        volume: 'V', chapter: 'C', pageIndex: 0, lang, name: '1.png', asset: 'assets/1.png',
      })),
    },
  };
  const archive = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'assets/1.png': png });
  await page.goto('./');
  await page.evaluate(async (bytes) => {
    localStorage.setItem('komayomi.ann-surface', 'both');
    const store = await import(`${location.pathname}src/static/projectStore.ts`);
    await store.importProjectFile(new File([new Uint8Array(bytes)], 'reader.mnproj'));
    const doc = store.createDefaultDoc('V', 'C', 0);
    const mark = { kind: 'text', scope: 'panel', panelId: 'p', points: [{ x: 0.4, y: 0.4 }] };
    await store.writePageDoc({
      ...doc,
      panels: [{ id: 'p', rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }],
      offsets: { ja: { x: 0.05, y: 0, scale: 1.25 } },
      panelOffsets: { p: { ja: { x: 0, y: 0.025, scale: 1.2 } } },
      annotations: [
        { ...mark, id: 'j', text: 'Japanese', lang: 'ja', anchor: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } },
        { ...mark, id: 'e', text: 'English', lang: 'en' },
      ],
    });
    history.replaceState(null, '', '#/V/C/1/compare');
  }, Array.from(archive));
  await page.reload();
  await expect(page.locator('.lang-pane')).toHaveCount(2);
});

async function expectAligned(pane: Locator) {
  const text = pane.locator('svg text');
  await expect(text).toHaveText('Japanese');
  // The annotation is at 40% of the panel, whose crop has both page and panel alignment.
  await expect.poll(() => text.evaluate((el) => {
    const crop = el.closest('.lang-pane')!.querySelector('.crop-inner')!.getBoundingClientRect();
    const svg = el as SVGTextElement;
    const point = svg.getStartPositionOfChar(0).matrixTransform(svg.getScreenCTM()!);
    return Math.hypot(point.x - crop.left - crop.width * 0.4, point.y - crop.top - crop.height * 0.4);
  })).toBeLessThan(1);
  await expect(pane.locator('.ann-guides rect')).toBeVisible();
}

test('annotations follow alignment and stay in their language in read mode', async ({ page }) => {
  const ja = page.locator('.lang-pane[data-lang="ja"]');
  await expectAligned(ja);
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await expectAligned(ja);
  await expect(page.locator('.pane-offset, .ann-tool')).toHaveCount(0);
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await expect(page.locator('.shot svg text')).toHaveText('Japanese');
  await page.locator('.tb-base select').selectOption('en');
  await expect(page.locator('.shot svg text')).toHaveText('English');
  await page.locator('.pbox').click();
  await expect(page.locator('.handle, .groups-panel')).toHaveCount(0);
});

test('drawing targets the clicked language and clearing it preserves marks unique to other languages', async ({ page }) => {
  await page.getByRole('button', { name: 'Rectangle', exact: true }).click();
  const ja = page.locator('.lang-pane[data-lang="ja"]');
  const en = page.locator('.lang-pane[data-lang="en"]');
  const draw = async (pane: Locator) => {
    const svg = pane.locator('svg.ann-svg');
    await svg.dragTo(svg, { sourcePosition: { x: 140, y: 140 }, targetPosition: { x: 180, y: 180 } });
  };
  await draw(en);
  await expect(ja.locator('rect.ann-shape')).toHaveCount(0);
  await expect(en.locator('rect.ann-shape')).toHaveCount(1);
  await page.getByRole('button', { name: 'All languages', exact: true }).click();
  await draw(ja);
  await expect(ja.locator('rect.ann-shape')).toHaveCount(1);
  await expect(en.locator('rect.ann-shape')).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Clear this language' }).click();
  await expect(ja.locator('rect.ann-shape')).toHaveCount(0);
  await expect(en.locator('rect.ann-shape')).toHaveCount(1);
  await expect(page.locator('.lang-pane svg text')).toHaveText(['English']);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.save-state')).toHaveText('Saved');
  await page.reload();
  await expect(page.locator('.lang-pane svg text')).toHaveText(['English']);
  await expect(ja.locator('rect.ann-shape')).toHaveCount(0);
  await expect(en.locator('rect.ann-shape')).toHaveCount(1);
});
