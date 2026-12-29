import { markdownExcerpt } from '../../shared/markdown';
import type { NoteHit, NotesFilter, NotesIndex, VocabularyExport } from '../../shared/notes';
import { DEFAULT_NOTE_TYPE, type PageDoc } from '../types';
import { t } from '../i18n';
import { allPageDocs } from '../static/db';
import { loadLibrary, readMeta } from '../static/projectStore';
import { applyGroupOrder, sortPanels, sourceDomain } from './geometry';
import { noteTypeLabel } from './noteTypeLabel';

const readingOrder = new Intl.Collator('zh-Hans-CN', { numeric: true });

/** Search saved documents once per request. Only the preview applies a display limit. */
async function scanNotes(filter: NotesFilter): Promise<NotesIndex> {
  const meta = await readMeta();
  const [docs, library] = await Promise.all([allPageDocs<PageDoc>(meta), loadLibrary()]);
  const query = filter.q?.trim().toLowerCase();
  const notes: NoteHit[] = [];
  const chapters = new Map<string, NotesIndex['chapters'][number]>();
  const tags = new Map<string, number>();
  const sources = new Map<string, number>();
  const warnings: string[] = [];
  let pages = 0;
  let vocabularyCount = 0;
  for (const doc of docs) {
    if (filter.volume && doc.volume !== filter.volume) continue;
    if (filter.chapter && doc.chapter !== filter.chapter) continue;
    if (filter.pageIndex !== undefined && doc.pageIndex !== filter.pageIndex) continue;
    if (!doc.notes?.length) continue;
    if (!Array.isArray(doc.notes) || doc.notes.some((n) => typeof n?.text !== 'string')) {
      warnings.push(`${doc.volume} / ${doc.chapter} / ${doc.pageIndex + 1}`);
      continue;
    }
    const before = notes.length;
    const ordered = applyGroupOrder(sortPanels(doc.panels ?? [], doc.readingDirection), doc.groups);
    const numbers = new Map(ordered.map((panel, index) => [panel.id, index + 1]));
    for (const note of doc.notes) {
      if (filter.vocabularyOnly && note.type !== 'vocab') continue;
      const noteTags = note.tags ?? [];
      if (filter.tag && !noteTags.includes(filter.tag)) continue;
      const domain = sourceDomain(note.source);
      if (filter.source && domain !== filter.source) continue;
      if (query) {
        const category = noteTypeLabel(note.type ?? DEFAULT_NOTE_TYPE, t, library?.noteTypes);
        const fields = [note.text, category, note.source?.title, note.source?.url, note.source?.text, noteTags.join(' ')];
        const tagged = query.startsWith('#') && noteTags.some((tag) => ('#' + tag).toLowerCase().includes(query));
        if (!tagged && !fields.some((value) => value?.toLowerCase().includes(query))) continue;
      }
      const panelNo = note.scope === 'panel' && note.panelId ? numbers.get(note.panelId) ?? null : null;
      notes.push({
        volume: doc.volume,
        chapter: doc.chapter,
        pageIndex: doc.pageIndex,
        id: note.id,
        scope: note.scope,
        panelId: panelNo === null ? null : note.panelId,
        panelNo,
        type: note.type,
        text: note.text,
        excerpt: markdownExcerpt(note.text, 140).replace(/ +([,.;!?])/g, '$1'),
        tags: noteTags,
        source: note.source,
        domain,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      });
      if (note.type === 'vocab') vocabularyCount++;
      for (const tag of noteTags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
      if (domain) sources.set(domain, (sources.get(domain) ?? 0) + 1);
    }
    if (notes.length > before) {
      pages++;
      const { volume, chapter } = doc;
      const key = JSON.stringify([volume, chapter]);
      const group = chapters.get(key) ?? { volume, chapter, count: 0 };
      group.count += notes.length - before;
      chapters.set(key, group);
    }
  }

  notes.sort((a, b) =>
    readingOrder.compare(a.volume, b.volume) ||
    readingOrder.compare(a.chapter, b.chapter) ||
    a.pageIndex - b.pageIndex ||
    (a.panelNo ?? 0) - (b.panelNo ?? 0),
  );
  return {
    total: notes.length,
    vocabularyCount,
    notes,
    chapters: [...chapters.values()],
    tags: [...tags].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    sources: [...sources].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count),
    pages,
    warnings,
  };
}

export async function collectNotes(filter: NotesFilter = {}): Promise<NotesIndex> {
  const index = await scanNotes(filter);
  const limit = Math.min(2000, Math.max(1, filter.limit ?? 500));
  return { ...index, notes: index.notes.slice(0, limit) };
}

/** Quote metadata too. Prefix spreadsheet formulas before escaping CSV delimiters. */
function csvField(value: string): string {
  const text = /^[\s\p{Cc}]*[=+@＝＋＠－-]/u.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function exportVocabulary(filter: NotesFilter = {}): Promise<VocabularyExport> {
  const { notes, warnings } = await scanNotes({ ...filter, vocabularyOnly: true });
  const rows = [t('notes.vocabularyHeader')];
  for (const note of notes) {
    const [term, ...definition] = note.text.trim().split(/\r\n?|\n/);
    rows.push([
      term,
      definition.join('\r\n'),
      note.tags.join(', '),
      note.volume,
      note.chapter,
      String(note.pageIndex + 1),
      note.panelNo === null ? '' : String(note.panelNo),
      note.source?.title ?? '',
      note.source?.url ?? '',
      note.source?.text ?? '',
    ].map(csvField).join(','));
  }
  return { csv: `\uFEFF${rows.join('\r\n')}\r\n`, count: notes.length, warnings };
}
