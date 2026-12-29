import { useCallback, useEffect, useRef, useState } from 'react';
import { bookmarkKey, bookmarkStorageKey, readBookmarks, writeBookmarks, type Bookmark } from '../lib/bookmarks';
import { t } from '../i18n';

/** Personal progress belongs to this import, independent of project saves and read-only mode. */
export function useBookmarks(workspace?: string) {
  const [marks, setMarks] = useState<Bookmark[]>([]);
  const [loaded, setLoaded] = useState<string>();
  const ready = !!workspace && workspace === loaded;
  const [open, setOpen] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [notice, setNotice] = useState('');
  const timer = useRef<number>();

  useEffect(() => {
    setOpen(false);
    setTemporary(false);
    setNotice('');
    setMarks(workspace ? readBookmarks(workspace) : []);
    setLoaded(workspace);
    if (!workspace) return;
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === bookmarkStorageKey(workspace)) setMarks(readBookmarks(workspace));
    };
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.clearTimeout(timer.current);
    };
  }, [workspace]);

  const notify = useCallback((message: string) => {
    setNotice(message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(''), 2600);
  }, []);

  const save = useCallback(
    (next: Bookmark[], message?: string) => {
      if (!ready) return;
      setMarks(next);
      const saved = writeBookmarks(workspace, next);
      setTemporary(!saved);
      if (!saved) notify(t('marks.temporary'));
      else if (message) notify(message);
    },
    [notify, workspace, ready],
  );

  const toggle = useCallback(
    (mark: Bookmark, showNotice = true) => {
      const key = bookmarkKey(mark);
      const existing = marks.find((item) => bookmarkKey(item) === key);
      if (existing && (existing.label || existing.due) && !window.confirm(t('marks.confirmRemove'))) return;
      const next = existing ? marks.filter((item) => item !== existing) : [mark, ...marks];
      save(
        next,
        showNotice ? t(existing ? 'marks.removed' : mark.panelId ? 'marks.panelSaved' : 'marks.pageSaved') : undefined,
      );
    },
    [marks, save],
  );

  const update = useCallback(
    (mark: Bookmark) => {
      const key = bookmarkKey(mark);
      save(marks.map((item) => (bookmarkKey(item) === key ? mark : item)));
    },
    [marks, save],
  );

  return { marks, ready, open, setOpen, temporary, notice, notify, toggle, update };
}
