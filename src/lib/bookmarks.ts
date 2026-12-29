import type { Selection } from '../hooks/usePage';
import type { Library } from '../types';

/** The panel number is only a display hint. Always reopen by stable id. */
export type Bookmark = Selection & {
  panelId: string | null;
  panelNo: number | null;
  label: string;
  step: number;
  due: number;
};

export const DAY_MS = 86_400_000;
const intervals = [1, 3, 7, 14, 30];

/** Calendar-day arithmetic keeps tomorrow due tomorrow, even over DST changes. */
export function reviewDay(date = new Date()): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

export function bookmarkKey(mark: Selection & { panelId: string | null }): string {
  return JSON.stringify([mark.volume, mark.chapter, mark.pageIndex, mark.panelId]);
}

export function createBookmark(
  page: Selection,
  panelId: string | null = null,
  panelNo: number | null = null,
): Bookmark {
  // Selection may be a full page document at runtime. Never persist its notes or images.
  const { volume, chapter, pageIndex } = page;
  return { volume, chapter, pageIndex, panelId, panelNo, label: '', step: 0, due: 0 };
}

export function rateBookmark(mark: Bookmark, remembered: boolean, today = reviewDay()): Bookmark {
  if (!remembered) return { ...mark, step: 0, due: today };
  // Extra practice before a due date must not fast-forward the schedule.
  if (mark.due > today) return mark;
  const step = Math.min(mark.step + 1, intervals.length);
  return { ...mark, step, due: today + intervals[step - 1] };
}

/** A bookmark follows the original page id through a chapter reorder. */
export function resolveBookmark(library: Library, mark: Bookmark) {
  const volume = library.volumes.find((v) => v.id === mark.volume);
  const chapter = volume?.chapters.find((c) => c.chapter === mark.chapter);
  const body = chapter?.pages.filter((p) => !p.excluded) ?? [];
  const position = body.findIndex((p) => p.index === mark.pageIndex);
  return { volume, chapter, page: body[position], pageNumber: position < 0 ? mark.pageIndex + 1 : position + 1 };
}

function isBookmark(value: unknown): value is Bookmark {
  if (!value || typeof value !== 'object') return false;
  const mark = value as Bookmark;
  return (
    typeof mark.volume === 'string' &&
    !!mark.volume &&
    typeof mark.chapter === 'string' &&
    !!mark.chapter &&
    Number.isSafeInteger(mark.pageIndex) &&
    mark.pageIndex >= 0 &&
    ((mark.panelId === null && mark.panelNo === null) ||
      (typeof mark.panelId === 'string' &&
        !!mark.panelId &&
        mark.panelNo !== null &&
        Number.isSafeInteger(mark.panelNo) &&
        mark.panelNo > 0)) &&
    typeof mark.label === 'string' &&
    Number.isInteger(mark.step) &&
    mark.step >= 0 &&
    mark.step <= intervals.length &&
    Number.isInteger(mark.due) &&
    mark.due >= 0 &&
    mark.due <= 100_000_000
  );
}

export function bookmarkStorageKey(workspace: string): string {
  return 'komayomi.online.bookmarks.v1:' + workspace;
}

export function parseBookmarks(json: string | null): Bookmark[] {
  const data: unknown = JSON.parse(json ?? '[]');
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  return data.filter(isBookmark).filter((mark) => {
    const key = bookmarkKey(mark);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function readBookmarks(workspace: string): Bookmark[] {
  try {
    return parseBookmarks(localStorage.getItem(bookmarkStorageKey(workspace)));
  } catch {
    return [];
  }
}

export function writeBookmarks(workspace: string, marks: Bookmark[]): boolean {
  try {
    localStorage.setItem(bookmarkStorageKey(workspace), JSON.stringify(marks));
    return true;
  } catch {
    return false;
  }
}
