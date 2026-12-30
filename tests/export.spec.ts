import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import type { ExportConfig } from '../shared/types';

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  const manifest = {
    schemaVersion: 2, storageMode: 'reference',
    inventory: {
      volumes: [{ volume: 'V', chapters: [{ chapter: 'C', pages: 3 }] }],
      images: ['ja', 'en', 'fr'].map((lang) => ({
        volume: 'V', chapter: 'C', lang, pageIndex: lang === 'fr' ? 1 : 0, name: lang + '.png',
      })),
    },
  };
  const archive = zipSync({
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'config/library.json': strToU8(JSON.stringify({ volumes: { V: { chapters: { C: { excluded: [2] } } } } })),
  });
  await page.evaluate(async (bytes) => {
    const store = await import(`${location.pathname}src/static/projectStore.ts`);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 100;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 100, 100);
    const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const imageFiles = ['ja', 'en', 'fr'].map((lang) => new File([png], lang + '.png', { type: 'image/png' }));
    await store.importProjectFile(new File([new Uint8Array(bytes)], 'test.mnproj'), { imageFiles });

    const doc = store.createDefaultDoc('V', 'C', 0);
    doc.panels = [
      { id: 'first', number: 1, rect: { x: 0.1, y: 0.1, w: 0.4, h: 0.5 } },
      { id: 'second', number: 2, rect: { x: 0.5, y: 0, w: 0.5, h: 1 } },
    ];
    doc.offsets = { ja: { x: 0.1, y: 0, scale: 1.25 } };
    doc.panelOffsets = { first: { ja: { x: 0.1, y: 0, scale: 1.6 } } };
    const stamp = new Date().toISOString();
    const base = { scope: 'page', createdAt: stamp, updatedAt: stamp };
    doc.annotations = [
      { ...base, id: 'box', lang: 'ja', kind: 'rect', color: '#ff0000', width: 0.04,
        points: [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }] },
      { ...base, id: 'label', lang: 'ja', kind: 'text', text: 'Japanese only', fontSize: 0.035, points: [{ x: 0.1, y: 0.1 }] },
      { ...base, id: 'legacy', kind: 'text', text: 'Legacy', points: [{ x: 0.1, y: 0.9 }] },
      { ...base, id: 'shared', lang: 'ja', allLangs: true, kind: 'text', text: 'Shared', points: [{ x: 0.8, y: 0.9 }] },
    ];
    doc.notes = [
      { ...base, id: 'n', scope: 'panel', panelId: 'first', text: 'Panel note', tags: ['keep'],
        source: { title: 'Source', url: 'https://example.org/' },
        images: [{ id: 'paste', name: 'paste.png', dataUrl: canvas.toDataURL() }] },
      { ...base, id: 'other', panelId: null, text: 'Other note', tags: ['skip'] },
    ];
    await store.writePageDoc(doc);
    history.replaceState(null, '', '#/V/C/1/compare');
  }, Array.from(archive));
  // Hydrate the workspace through the running application. A direct test import
  // and the app may have distinct Vite module URLs after a dependency changes.
  await page.reload();
  await expect(page.locator('.notes-sub')).toContainText('Page 1');
});

async function renderHtml(page: Page, options: Partial<ExportConfig>) {
  const html = await page.evaluate(async (options) => {
    const { exportHtml } = await import(`${location.pathname}src/static/exportHtml.ts`);
    const { DEFAULT_EXPORT_CONFIG } = await import(`${location.pathname}src/types.ts`);
    const result = await exportHtml({
      ...DEFAULT_EXPORT_CONFIG, volume: 'V', chapter: 'C', pageIndices: [0], languages: ['ja', 'en'], ...options,
    });
    return result.blob.text();
  }, options);
  const output = await page.context().newPage();
  await output.setContent(html);
  return output;
}

test('comparison HTML crops each language, reuses the images and keeps matching note attachments', async ({ page }) => {
  const out = await renderHtml(page, {
    template: 'compare-wide', columns: 2, columnGap: 36, fontScale: 1.25, noteFilterTags: ['keep'],
  });
  await expect(out.locator('.panel-row')).toHaveCount(2);
  await expect(out.locator('.crop')).toHaveCount(4);
  await expect(out.locator('image')).toHaveCount(2);
  await expect(out.locator('.crop').first()).toHaveAttribute('viewBox', '280 225 200 250');
  await expect(out.locator('.crop').nth(1)).toHaveAttribute('viewBox', '100 100 400 500');
  await expect(out.locator('defs [data-lang="ja"]')).toContainText('Japanese only');
  const english = out.locator('defs [data-lang="en"]');
  await expect(english).not.toContainText('Japanese only');
  await expect(english).toContainText('Legacy');
  await expect(english).toContainText('Shared');
  await expect(out.locator('text').first()).toHaveAttribute('font-size', '35');
  await expect(out.locator('.panel-row').first()).toContainText('Panel note');
  await expect(out.locator('body')).not.toContainText('Other note');
  await expect(out.locator('.note img')).toHaveJSProperty('naturalWidth', 100);
  await expect(out.locator('.note a')).toHaveAttribute('href', 'https://example.org/');
  await expect(out.locator('.compare')).toHaveCSS('column-gap', '36px');
  await expect(out.locator('.compare')).toHaveCSS('font-size', '20px');
  await expect(out.locator('.compare')).toHaveCSS('grid-template-columns', /^\S+px \S+px$/);
});

test('single-image HTML uses the first available selected language and draws transparent borders', async ({ page }) => {
  const out = await renderHtml(page, {
    template: 'two-column', languages: ['fr', 'en', 'ja'], showPanelBoxes: true, pageWidthRatio: 60, columnGap: 16,
  });
  await expect(out.locator('figure')).toHaveAttribute('data-lang', 'en');
  await expect(out.locator('.pbox')).toHaveCount(2);
  await expect(out.locator('.pbox').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(out.locator('.pbox').first()).toHaveCSS('border-width', '2px');
  await expect(out.locator('.cols')).toHaveCSS('column-gap', '16px');
  const ratio = await out.locator('.cols').evaluate((el) => el.firstElementChild!.clientWidth / el.clientWidth);
  expect(ratio).toBeCloseTo(0.6);
});

test('the page, panel and collage PNGs paint only the marks belonging to their language', async ({ page }) => {
  const colors = await page.evaluate(async () => {
    const { loadLibrary, readPageDoc } = await import(`${location.pathname}src/static/projectStore.ts`);
    const { exportPng } = await import(`${location.pathname}src/lib/pngExport.ts`);
    const doc = await readPageDoc({ volume: 'V', chapter: 'C', pageIndex: 0 });
    const entry = (await loadLibrary()).volumes[0].chapters[0].pages[0];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    // Capture the PNG that the download link points to while the URL is still alive.
    const click = HTMLAnchorElement.prototype.click;
    let download: Promise<Blob>;
    HTMLAnchorElement.prototype.click = function () { download = fetch(this.href).then((r) => r.blob()); };
    const sample = async (mode: string, lang: string, rect?: object) => {
      await exportPng({
        mode, lang, rect, page: entry, langs: ['ja', 'en'], filenameBase: 'test', annotations: doc.annotations,
      });
      const bitmap = await createImageBitmap(await download);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const rgb = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
      if (mode !== 'collage') return rgb(25, 50);
      // The two square panels have equal side margins and a shared centre gutter.
      return [rgb(canvas.width / 8, canvas.height / 2), rgb(5 * canvas.width / 8, canvas.height / 2)];
    };
    try {
      const leftHalf = { x: 0, y: 0, w: 0.5, h: 1 };
      return [
        await sample('page', 'ja'), await sample('page', 'en'),
        await sample('panel', 'ja', leftHalf), await sample('panel', 'en', leftHalf),
        await sample('collage', 'ja'),
      ];
    } finally {
      HTMLAnchorElement.prototype.click = click;
    }
  });
  const red = [255, 0, 0];
  const white = [255, 255, 255];
  expect(colors).toEqual([red, white, red, white, [red, white]]);
});

test('a language found only on another page never falls back to Japanese in the PNG actions', async ({ page }) => {
  await page.keyboard.press('e');
  const dialog = page.locator('.export-modal');
  await expect(dialog.locator('.lang-chip')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Whole chapter (2 pages)' }).click();
  await expect(dialog.locator('.lang-chip')).toHaveCount(3);
  for (const lang of ['JA', 'EN']) await dialog.locator('.lang-chip').filter({ hasText: new RegExp('^' + lang + ' ') }).click();
  await expect(dialog.locator('.png-row button').first()).toBeDisabled();
  await expect(dialog.locator('.pv-page img')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Generate HTML' })).toBeEnabled();
});
