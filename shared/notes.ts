import type { NoteSource } from './types.ts';

export type NoteHit = {
  volume: string;
  chapter: string;
  pageIndex: number;
  id: string;
  scope: 'page' | 'panel';
  panelId: string | null;
  /** 1-based panel number in reading order; null for page notes */
  panelNo: number | null;
  /** Category id (built-in, language or user-defined) so the overview can show a type badge. */
  type?: string;
  text: string;
  excerpt: string;
  tags: string[];
  source?: NoteSource;
  /** Hostname (when a link is present) or a free-form source prefix, used to group notes by source. */
  domain: string;
  createdAt: string;
  updatedAt: string;
};

export type NotesFilter = {
  q?: string;
  tag?: string;
  source?: string;
  volume?: string;
  chapter?: string;
  pageIndex?: number;
  vocabularyOnly?: boolean;
  limit?: number;
};

export type NotesIndex = {
  total: number;
  /** All matching vocabulary notes, before the overview display limit. */
  vocabularyCount: number;
  notes: NoteHit[];
  chapters: { volume: string; chapter: string; count: number }[];
  tags: { tag: string; count: number }[];
  sources: { domain: string; count: number }[];
  pages: number;
  /** Pages that were skipped because their JSON could not be parsed. */
  warnings: string[];
};

export type VocabularyExport = {
  csv: string;
  count: number;
  warnings: string[];
};
