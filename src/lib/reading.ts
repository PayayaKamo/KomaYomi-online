import type { Selection } from '../hooks/usePage';
import type { Library, PageEntry } from '../types';

export const selectionKey = (s: Selection) => JSON.stringify([s.volume, s.chapter, s.pageIndex]);

/** Apply display settings to the reader only. Keep every page and chapter in the archive. */
export function readingLibrary(library: Library): Library {
  const volumes = library.volumes.map((volume) => {
    const hidden = new Set(volume.hiddenChapters);
    const chapters = volume.chapters
      .filter((chapter) => !hidden.has(chapter.chapter))
      .map((chapter) => ({ ...chapter, pages: chapter.pages.filter((page) => !page.excluded) }))
      .filter((chapter) => chapter.pages.length > 0);
    return { ...volume, chapters };
  });
  return { ...library, volumes: volumes.filter((volume) => volume.chapters.length > 0) };
}

export function firstReadablePage(library: Library | null): Selection | null {
  const chapter = library?.volumes[0]?.chapters[0];
  if (!chapter?.pages.length) return null;
  return { volume: chapter.volume, chapter: chapter.chapter, pageIndex: chapter.pages[0].index };
}

type ReadingPage = { selection: Selection; page: PageEntry };

/** Reference the live page entry so newly drawn or deleted panels take effect after saving. */
export function readingSequence(library: Library | null) {
  const pages: ReadingPage[] = [];
  const positions = new Map<string, number>();
  for (const volume of library?.volumes ?? []) {
    for (const chapter of volume.chapters) {
      for (const page of chapter.pages) {
        const selection = { volume: volume.id, chapter: chapter.chapter, pageIndex: page.index };
        positions.set(selectionKey(selection), pages.length);
        pages.push({ selection, page });
      }
    }
  }
  return {
    current(sel: Selection) {
      const index = positions.get(selectionKey(sel));
      return index === undefined ? null : pages[index].page;
    },
    adjacent(sel: Selection | null, dir: number, panelsOnly = false): Selection | null {
      if (!sel || (dir !== 1 && dir !== -1)) return null;
      const index = positions.get(selectionKey(sel));
      if (index === undefined) return null;
      for (let i = index + dir; pages[i]; i += dir) {
        if (!panelsOnly || pages[i].page.panelCount) return pages[i].selection;
      }
      return null;
    },
  };
}
