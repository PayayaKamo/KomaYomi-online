import type { AppView } from './deepLink';
import type { Selection } from '../hooks/usePage';
import type { Lang, Library } from '../types';

/** A reader preference, separate from the project document and its undo history. */
const KEY = 'komayomi.recent-pages';
const LIMIT = 50;

export type RecentPage = Selection & {
  workspace?: string;
  at: string;
  view?: AppView;
  panelId?: string;
  detail?: boolean;
  panelNumber?: number;
  overlay?: boolean;
  langs?: Lang[];
  focusLang?: Lang;
};

function isEntry(value: unknown): value is RecentPage {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<RecentPage>;
  return typeof entry.volume === 'string' && typeof entry.chapter === 'string'
    && Number.isSafeInteger(entry.pageIndex) && typeof entry.at === 'string'
    && Number.isFinite(Date.parse(entry.at));
}

function allRecent(): RecentPage[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(rows) ? rows.filter(isEntry).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

export function readRecent(workspace: string): RecentPage[] {
  return allRecent().filter((entry) => entry.workspace === workspace);
}

export function writeRecent(workspace: string, rows: RecentPage[]): void {
  try {
    const others = allRecent().filter((entry) => entry.workspace !== workspace);
    localStorage.setItem(KEY, JSON.stringify([...rows, ...others].slice(0, LIMIT)));
  } catch {
    // In private mode the reader can still use the in-memory list.
  }
}

export function rememberPage(entry: Omit<RecentPage, 'at'> & { workspace: string }): RecentPage[] {
  const rows = readRecent(entry.workspace).filter((row) => row.volume !== entry.volume || row.chapter !== entry.chapter);
  const next = [{ ...entry, at: new Date().toISOString() }, ...rows].slice(0, LIMIT);
  writeRecent(entry.workspace, next);
  return next;
}

/** Resolve the stable page id to its one-based position in the current reading order. */
export function resolveRecent(library: Library | null, entry: RecentPage) {
  if (!library) return null;
  const volume = library.volumes.find((v) => v.id === entry.volume);
  const chapter = volume?.chapters.find((c) => c.chapter === entry.chapter);
  if (!volume || !chapter) return null;
  const index = chapter.pages.findIndex((page) => page.index === entry.pageIndex);
  if (index < 0) return null;
  const page = chapter.pages[index];
  const langs = Array.isArray(entry.langs) ? entry.langs.filter((l) => library.languages.includes(l)) : [];
  const order = langs.length ? langs : library.langOrder ?? library.languages;
  const focusLang = entry.focusLang && order.includes(entry.focusLang) ? entry.focusLang : undefined;
  const thumbnail = (focusLang && page.files[focusLang]) || order.map((lang) => page.files[lang]).find(Boolean)
    || Object.values(page.files).find(Boolean);
  const view: AppView = entry.view === 'original' || entry.view === 'panels' ? entry.view : 'compare';
  const panelId = view === 'compare' && typeof entry.panelId === 'string' && page.panelCount ? entry.panelId : null;
  return {
    volume, chapter, position: index + 1, total: chapter.pages.length, thumbnail, view, panelId,
    languages: order, focusLang,
  };
}
