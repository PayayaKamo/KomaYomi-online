import type { Annotation, ExportConfig, Lang, Note, PageDoc, Panel, PanelRect } from '../../shared/types.ts';
import { orderPageIndices } from '../../shared/types.ts';
import { escapeHtml, renderMarkdown } from '../../shared/markdown.ts';
import { applyGroupOrder } from '../../shared/panelOrder.ts';
import { annotationAnchorPoint, annotationLeader, annotationsForLang, annotationScope } from '../../shared/annotations';
import { sortPanels } from '../lib/geometry';
import { mosaicDataUrl, panelCrop } from '../lib/pngExport';
import { t, getLocale, langLabel } from '../i18n';
import { loadLibrary, readPageDoc } from './projectStore';

const round = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function safeName(input: string): string {
  return input.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'export';
}

/** Draw in page coordinates once. Each panel uses a different viewBox onto the same artwork. */
function annotationSvg(marks: Annotation[], panels: Panel[], height: number): string {
  return marks.map((mark) => {
    if (!mark.points?.length || mark.kind === 'mosaic') return '';
    const scope = annotationScope(mark, panels);
    const color = escapeHtml(mark.color || '#e0453a');
    const width = Math.max(0.5, (mark.width ?? 0.0035) * 1000);
    const font = Math.max(3, (mark.fontSize ?? 0.035) * height);
    const opacity = clamp(mark.opacity ?? (mark.kind === 'highlight' ? 0.35 : 1), 0, 1, 1);
    const points = mark.points.map((point) => ({
      x: round((scope.x + point.x * scope.w) * 1000),
      y: round((scope.y + point.y * scope.h) * height),
    }));
    const first = points[0];
    const last = points[points.length - 1];
    const line = `x1="${first.x}" y1="${first.y}" x2="${last.x}" y2="${last.y}"`;
    const parts: string[] = [];
    const leader = annotationLeader(mark, scope);
    if (leader) {
      parts.push(`<line x1="${leader.from.x * 1000}" y1="${leader.from.y * height}" x2="${leader.to.x * 1000}" y2="${leader.to.y * height}" />`);
    }
    const anchor = annotationAnchorPoint(mark);
    if (anchor) {
      parts.push(`<circle cx="${anchor.x * 1000}" cy="${anchor.y * height}" r="${Math.max(3, width * 2.4)}" fill="white"/>`);
      if (mark.anchor?.w && mark.anchor.h) {
        parts.push(`<rect x="${mark.anchor.x * 1000}" y="${mark.anchor.y * height}" width="${mark.anchor.w * 1000}" height="${mark.anchor.h * height}" stroke-dasharray="5 4"/>`);
      }
    }

    switch (mark.kind) {
      case 'arrow': {
        const angle = Math.atan2(last.y - first.y, last.x - first.x);
        const size = Math.max(8, width * 4);
        const tip = (a: number) => `${last.x - size * Math.cos(a)},${last.y - size * Math.sin(a)}`;
        parts.push(`<line ${line}/><polygon points="${last.x},${last.y} ${tip(angle - Math.PI / 7)} ${tip(angle + Math.PI / 7)}" fill="${color}" stroke="none"/>`);
        break;
      }
      case 'pen':
        parts.push(`<polyline points="${points.map((p) => `${p.x},${p.y}`).join(' ')}"/>`);
        break;
      case 'rect':
        parts.push(`<rect x="${Math.min(first.x, last.x)}" y="${Math.min(first.y, last.y)}" width="${Math.abs(first.x - last.x)}" height="${Math.abs(first.y - last.y)}"/>`);
        break;
      case 'highlight':
        parts.push(`<line ${line} stroke-width="${Math.max(6, width * 4)}"/>`);
        break;
      case 'ellipse':
        parts.push(`<ellipse cx="${(first.x + last.x) / 2}" cy="${(first.y + last.y) / 2}" rx="${Math.abs(first.x - last.x) / 2}" ry="${Math.abs(first.y - last.y) / 2}"/>`);
        break;
      case 'text':
        parts.push(`<text x="${first.x}" y="${first.y}" fill="${color}" font-size="${font}" paint-order="stroke" stroke="white" stroke-width="${font / 8}" font-weight="600">${escapeHtml(mark.text ?? '')}</text>`);
        break;
      case 'badge':
        parts.push(`<circle cx="${first.x}" cy="${first.y}" r="${font * 0.62}" fill="${color}" stroke="none"/>
        <text x="${first.x}" y="${first.y}" fill="white" stroke="none" text-anchor="middle" dominant-baseline="central" font-size="${font}" font-weight="700">${escapeHtml(mark.text ?? '1')}</text>`);
        break;
    }
    return `<g stroke="${color}" stroke-width="${width}" fill="none" opacity="${opacity}" stroke-linecap="round" stroke-linejoin="round">${parts.join('')}</g>`;
  }).join('');
}

function noteBlock(note: Note): string {
  const images = (note.images ?? [])
    .filter((img) => /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/]+=*$/i.test(img.dataUrl))
    .map((img) => `<img src="${img.dataUrl}" alt="${escapeHtml(img.name ?? '')}" />`)
    .join('');
  const src = note.source;
  const link = src?.url && /^https?:\/\//i.test(src.url)
    ? `<a href="${escapeHtml(src.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(src.title || src.url)}</a>`
    : escapeHtml(src?.title || src?.url || '');
  const source = [link, escapeHtml(src?.text ?? '')].filter(Boolean).join(' · ');
  const tags = (note.tags ?? []).map((tag) => `<span>#${escapeHtml(tag)}</span>`).join(' ');
  return `<div class="note"><div class="note-body">${renderMarkdown(note.text ?? '')}${images}
    ${source ? `<p class="src">${source}</p>` : ''}${tags ? `<p class="tags">${tags}</p>` : ''}</div></div>`;
}

type RenderImage = { id: string; lang: Lang; height: number; definition: string };

async function embedImage(url: string, id: string, lang: Lang, doc?: PageDoc): Promise<RenderImage> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const height = round((1000 * img.naturalHeight) / img.naturalWidth);
  const marks = doc?.annotationsVisible !== false ? annotationsForLang(doc?.annotations ?? [], lang) : [];
  const panels = doc?.panels ?? [];
  const data = mosaicDataUrl(img, marks, panels) ?? await toDataUrl(url);
  if (!data) throw new Error(t('export.noImage'));
  const definition = `<g id="${id}" data-lang="${escapeHtml(lang)}"><image width="1000" height="${height}" href="${escapeHtml(data)}" />
    ${annotationSvg(marks, panels, height)}</g>`;
  return { id, lang, height, definition };
}

function figure(image: RenderImage, crop?: PanelRect, boxes = ''): string {
  const { lang, id, height } = image;
  const { x, y, w, h } = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const view = [x * 1000, y * height, w * 1000, h * height].map(round).join(' ');
  return `<figure class="shot" data-lang="${escapeHtml(lang)}">
    <div class="shot-frame" style="--aspect:${(w * 1000) / (h * height)}">
      <svg class="${crop ? 'crop' : 'full-page'}" viewBox="${view}"><use href="#${id}"/></svg>${boxes}
    </div>
    <figcaption>${escapeHtml(langLabel(lang))}</figcaption></figure>`;
}

function renderPage(
  index: number,
  images: RenderImage[],
  doc: PageDoc | undefined,
  notes: Note[],
  config: ExportConfig,
): string {
  const ordered = applyGroupOrder(sortPanels(doc?.panels ?? [], doc?.readingDirection ?? 'rtl'), doc?.groups);
  const panelLabel = (panel: Panel, i: number) => escapeHtml(t('format.panel', { number: panel.number ?? i + 1 }));
  const noteGroup = (panel?: Panel, label?: string) => {
    const rows = notes.filter((note) => panel
      ? note.scope === 'panel' && note.panelId === panel.id
      : note.scope === 'page');
    if (!rows.length) return '';
    return `<div class="notes">${label ? `<h3>${label}</h3>` : ''}${rows.map(noteBlock).join('')}</div>`;
  };
  const pageNotes = noteGroup(undefined, escapeHtml(t('export.pageNotes')));
  const missing = `<p class="missing">${escapeHtml(t('export.noImage'))}</p>`;
  let body: string;
  if (config.template === 'compare-wide') {
    const rows = ordered.map((panel, i) => {
      const crops = images.map((image) => figure(image, panelCrop(panel, image.lang, doc, config.offsets))).join('');
      return `<article class="panel-row"><h3>${panelLabel(panel, i)}</h3>
        <div class="shots">${crops || missing}</div>${noteGroup(panel)}</article>`;
    }).join('');
    const fallback = `<div class="shots">${images.map((image) => figure(image)).join('') || missing}</div>`;
    body = `${pageNotes}<div class="compare">${rows || fallback}</div>`;
  } else {
    const boxes = config.showPanelBoxes ? ordered.map(({ rect, number }, i) =>
      `<span class="pbox" style="left:${rect.x * 100}%;top:${rect.y * 100}%;width:${rect.w * 100}%;height:${rect.h * 100}%"><b>${Number(number) || i + 1}</b></span>`,
    ).join('') : '';
    const shot = images.length ? figure(images[0], undefined, boxes) : missing;
    const panelNotes = ordered.map((panel, i) => noteGroup(panel, panelLabel(panel, i))).join('');
    const layout = config.template === 'two-column' ? 'cols' : 'stack';
    body = `<div class="page-body ${layout}">${shot}<div>${pageNotes}${panelNotes}</div></div>`;
  }
  // Reference each embedded image from every crop. This keeps a chapter export proportional
  // to its original images even with dozens of panels per page.
  const assets = images.map((image) => image.definition).join('');
  return `<section class="page"><h2>${escapeHtml(t('format.page', { page: index + 1 }))}</h2>
    <svg class="assets" width="0" height="0" aria-hidden="true"><defs>${assets}</defs></svg>${body}</section>`;
}

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: #fff; color: #24211d; font: 1em/1.6 system-ui, "Segoe UI", sans-serif; }
header.doc, .page, footer.doc { max-width: 1100px; margin: 0 auto 24px; }
header.doc { border-bottom: 2px solid; padding-bottom: 12px; }
header.doc h1 { margin: 0 0 6px; font-size: 1.6em; }
header.doc p, footer.doc { margin-top: 0; color: #555; font-size: .85em; }
.page { padding-top: 8px; border-top: 1px solid #ddd; }
.page h2 { font-size: 1.15em; margin: 0 0 12px; }
.page h3 { font-size: .95em; margin: 0; color: #994623; }
.assets { position: absolute; }
.page-body, .compare { display: grid; gap: var(--gap); align-items: start; }
.page-body.cols { grid-template-columns: var(--left) minmax(0,1fr); }
.compare { grid-template-columns: repeat(var(--columns),minmax(0,1fr)); }
.compare > .shots { grid-column: 1/-1; }
.panel-row { display: grid; gap: 8px; padding: 12px; min-width: 0; border: 1px solid #ddd; border-radius: 8px; }
.shots { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0,1fr); gap: 8px; align-items: start; }
.shot { margin: 0; min-width: 0; }
.shot-frame { position: relative; overflow: hidden; background: #f2f2f2; }
.shot-frame svg { display: block; width: 100%; height: auto; overflow: hidden; }
figcaption { font-size: .8em; color: #666; padding-top: 4px; }
.pbox { position: absolute; border: 2px solid #b0492f; }
.pbox b { vertical-align: top; display: inline-block; font-size: 12px; padding: 1px 4px; background: #b0492f; color: #fff; }
.notes { display: grid; gap: 8px; margin-bottom: 12px; }
.note { min-width: 0; overflow-wrap: anywhere; background: #faf7f2; border: 1px solid #eadfce; border-radius: 8px; padding: 10px 12px; }
.note-body > :first-child { margin-top: 0; }
.note-body > :last-child { margin-bottom: 0; }
.note-body img { max-width: 100%; max-height: 75vh; display: block; margin: 6px 0; }
.note-body p, .note-body ul, .note-body ol, .note-body blockquote { margin: 0 0 6px; }
.note-body code { background: #f0e9df; padding: 1px 4px; border-radius: 4px; font-size: .9em; }
.note-body pre { background: #2b2b2b; color: #f5f5f5; border-radius: 6px; padding: 8px; overflow: auto; }
.note-body pre code { background: transparent; }
.note-body table { border-collapse: collapse; }
.note-body td, .note-body th { border: 1px solid #d8cfc0; padding: 3px 6px; }
.src { font-size: .85em; color: #555; }
.tags { font-size: .8em; color: #915328; display: flex; flex-wrap: wrap; gap: 6px; }
.missing { color: #a33; background: #fdf0ee; border: 1px dashed #d8998c; padding: 10px; border-radius: 6px; }
@media screen and (max-width: 650px) {
  body { padding: 12px; }
  .page-body.cols, .compare { grid-template-columns: minmax(0,1fr); }
}
@page { size: A4; margin: 12mm; }
@media print {
  body { padding: 0; print-color-adjust: exact; }
  .page { break-before: page; }
  .page:first-of-type { break-before: auto; }
  figure, .panel-row, .note { break-inside: avoid; }
  .shot-frame { width: min(100%, calc(225mm * var(--aspect))); margin: auto; }
  .note { background: #fafafa; }
  a { color: inherit; text-decoration: none; }
}
`;

export type HtmlExportResult = { blob: Blob; filename: string; pages: number; warnings: string[] };

export async function exportHtml(config: ExportConfig): Promise<HtmlExportResult> {
  const library = await loadLibrary();
  if (!library) throw new Error(t('online.noProject'));
  const volume = library.volumes.find((item) => item.id === config.volume);
  const chapter = volume?.chapters.find((item) => item.chapter === config.chapter);
  if (!volume || !chapter) throw new Error(t('export.missingChapter'));

  const warnings: string[] = [];
  const available = chapter.pages.filter((page) => !page.excluded);
  const indices = config.pageIndices?.length
    ? orderPageIndices(config.pageIndices, available)
    : available.map((page) => page.index);
  const languages = [...new Set(config.languages ?? volume.languages)];
  const pages: string[] = [];
  for (const index of indices) {
    const entry = available.find((page) => page.index === index);
    if (!entry) continue;
    const doc = await readPageDoc({ volume: volume.id, chapter: chapter.chapter, pageIndex: index });
    const notes = (doc?.notes ?? []).filter((note) =>
      !config.noteFilterTags?.length || note.tags?.some((tag) => config.noteFilterTags.includes(tag)),
    );
    if (config.onlyWithNotes && !notes.length) continue;
    const images: RenderImage[] = [];
    for (const lang of languages) {
      const url = entry.files[lang];
      if (!url) continue;
      try {
        const id = `img-${index}-${images.length}`;
        images.push(await embedImage(url, id, lang, config.includeAnnotations === false ? undefined : doc));
        if (config.template !== 'compare-wide') break;
      } catch {
        warnings.push(t('export.unreadableImage', { page: index + 1, lang: langLabel(lang) }));
      }
    }
    pages.push(renderPage(index, images, doc, config.includeNotes ? notes : [], config));
  }

  if (!pages.length) throw new Error(t('export.noMatchingPages'));

  const title = config.title?.trim() || t('export.defaultTitle', { chapter: chapter.title || chapter.chapter });
  const layout = [
    `--left:${clamp(config.pageWidthRatio, 28, 75, 46)}%`,
    `--gap:${clamp(config.columnGap, 0, 64, 28)}px`,
    `--columns:${Math.round(clamp(config.columns, 1, 4, 1))}`,
    `font-size:${round(16 * clamp(config.fontScale, 0.8, 1.4, 1))}px`,
  ].join(';');
  const stamp = new Date().toISOString().slice(0, 10);
  const printScript = config.print
    ? `<script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 300); });</script>`
    : '';
  const html = `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body style="${layout}">
<header class="doc"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(
    [volume.title, chapter.title || chapter.chapter, stamp].filter(Boolean).join(' · '),
  )}</p></header>
${pages.join('\n')}
<footer class="doc">KomaYomi Online · ${escapeHtml(t('export.imagesEmbedded'))}</footer>
${printScript}
</body>
</html>`;

  const filename = `${safeName(title)}${config.print ? '-print' : ''}.html`;
  return {
    blob: new Blob([html], { type: 'text/html;charset=utf-8' }),
    filename,
    pages: pages.length,
    warnings,
  };
}

