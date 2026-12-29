import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { HistorySource } from '../api';
import { t } from '../i18n';
import { WorkspaceChangedError } from '../static/db';
import { dropOutbox, enqueueOutbox, outboxKeyOf } from '../lib/outbox';
import type { PageDoc, PageEntry } from '../types';

export type Selection = { volume: string; chapter: string; pageIndex: number };

/** Save mode: auto = debounced autosave; confirm = only saves when ✓ is clicked. */
export type SaveMode = 'auto' | 'confirm';

const SAVE_MODE_KEY = 'manga-memo.save-mode';
const HISTORY_LIMIT = 60;
const HISTORY_COALESCE_MS = 600;

function readSaveMode(): SaveMode {
  try {
    return localStorage.getItem(SAVE_MODE_KEY) === 'confirm' ? 'confirm' : 'auto';
  } catch {
    return 'auto';
  }
}

const cloneDoc = (doc: PageDoc): PageDoc => JSON.parse(JSON.stringify(doc)) as PageDoc;

type Edit = { doc: PageDoc; source: HistorySource };

/** Each loaded page owns its timers and writes, including when reloading the same page. */
type PageWrites = {
  pending?: Edit;
  active?: { edit: Edit; result: Promise<boolean> };
  timer?: number;
};

function clearTimer(writes: PageWrites) {
  if (writes.timer !== undefined) {
    window.clearTimeout(writes.timer);
    writes.timer = undefined;
  }
}

type State = {
  doc: PageDoc | null;
  page: PageEntry | null;
  exists: boolean;
  loading: boolean;
  error: string | null;
  detecting: boolean;
  dirty: boolean;
  saving: boolean;
};

const initial: State = {
  doc: null,
  page: null,
  exists: false,
  loading: false,
  error: null,
  detecting: false,
  dirty: false,
  saving: false,
};

/**
 * Auto mode debounces writes by 700ms. Confirm mode writes only on commit().
 * Navigation waits for the active page to finish saving before changing the selection.
 */
export function usePage(sel: Selection | null, readOnly = false) {
  const [state, setState] = useState<State>(initial);
  const [reloadTick, setReloadTick] = useState(0);
  const [saveMode, setSaveModeState] = useState<SaveMode>(readSaveMode);
  const [historyState, setHistoryState] = useState({ undo: 0, redo: 0 });

  const writes = useRef<PageWrites>({});
  const docRef = useRef<PageDoc | null>(null);
  const savedDoc = useRef<PageDoc | null>(null);
  const saveModeRef = useRef<SaveMode>(saveMode);
  const undoStack = useRef<PageDoc[]>([]);
  const redoStack = useRef<PageDoc[]>([]);
  const lastHistoryAt = useRef(0);
  /** Read mode never writes: every save path checks this before touching IndexedDB. */
  const readOnlyRef = useRef(readOnly);

  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  useEffect(() => {
    saveModeRef.current = saveMode;
    try {
      localStorage.setItem(SAVE_MODE_KEY, saveMode);
    } catch {
      /* Ignored in private mode. */
    }
  }, [saveMode]);

  const syncHistoryCounts = () => {
    setHistoryState({ undo: undoStack.current.length, redo: redoStack.current.length });
  };

  /** Reload after a bulk template or preset has been applied. */
  const reload = useCallback(() => {
    clearTimer(writes.current);
    setReloadTick((n) => n + 1);
  }, []);

  const persist = useCallback(async (page: PageWrites, edit: Edit, source: HistorySource): Promise<boolean> => {
    setState((s) => ({ ...s, saving: true }));
    try {
      const { doc } = await api.savePage({ ...edit.doc, updatedAt: new Date().toISOString() }, source);
      if (writes.current !== page) return false;
      savedDoc.current = cloneDoc(doc);
      dropOutbox(outboxKeyOf(edit.doc));
      // A newer edit made during this write must stay dirty and keep its own save timer.
      if (page.pending === edit) {
        page.pending = undefined;
        docRef.current = doc;
      }
      const dirty = Boolean(page.pending);
      setState((s) => ({ ...s, doc: dirty ? s.doc : doc, saving: false, dirty, exists: true, error: null }));
      return !dirty;
    } catch (err) {
      if (writes.current !== page) return false;
      const detail = err instanceof Error ? err.message : String(err);
      // Never queue unconfirmed edits made after the user pressed Save.
      const latest = saveModeRef.current === 'auto' ? page.pending : undefined;
      // Another tab replaced this workspace. Its retry queue must never receive the old page.
      const queued = !(err instanceof WorkspaceChangedError) &&
        enqueueOutbox(latest?.doc ?? edit.doc, latest && latest !== edit ? latest.source : source);
      setState((s) => ({
        ...s,
        saving: false,
        dirty: true,
        error: queued ? t('outbox.queued', { detail }) : detail,
      }));
      return false;
    }
  }, []);

  const save = useCallback(
    async (manual: boolean): Promise<boolean> => {
      const page = writes.current;
      clearTimer(page);
      const edit = page.pending;
      if (!edit) return true;

      // Reuse an in-flight save of this edit. Serialize a different edit behind it.
      while (page.active) {
        const active = page.active;
        const ok = await active.result;
        if (writes.current !== page) return false;
        if (active.edit === edit) return ok && !page.pending;
        if (page.pending !== edit) return false;
      }
      if (readOnlyRef.current || (!manual && saveModeRef.current === 'confirm')) return false;

      const result = persist(page, edit, manual ? 'manual' : edit.source);
      page.active = { edit, result };
      try {
        const ok = await result;
        return ok && writes.current === page && !page.pending;
      } finally {
        page.active = undefined;
      }
    },
    [persist],
  );

  const flush = useCallback(() => save(false), [save]);
  const commit = useCallback(() => save(true), [save]);

  const scheduleSave = useCallback(() => {
    const page = writes.current;
    clearTimer(page);
    page.timer = window.setTimeout(() => {
      if (writes.current === page) void flush();
    }, 700);
  }, [flush]);

  const stageEdit = useCallback(
    (doc: PageDoc, source: HistorySource = 'auto') => {
      docRef.current = doc;
      writes.current.pending = { doc, source };
      setState((s) => ({ ...s, doc, dirty: true }));
      if (saveModeRef.current === 'auto') scheduleSave();
    },
    [scheduleSave],
  );

  const pushHistory = useCallback((doc: PageDoc) => {
    const now = Date.now();
    // Dragging fires mutate continuously; coalesce by time window so one undo doesn't move it 1px at a time.
    if (now - lastHistoryAt.current < HISTORY_COALESCE_MS && undoStack.current.length) return;
    undoStack.current.push(cloneDoc(doc));
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    lastHistoryAt.current = now;
    syncHistoryCounts();
  }, []);

  const mutate = useCallback(
    (fn: (doc: PageDoc) => PageDoc, opts?: { history?: boolean; source?: HistorySource }) => {
      const cur = docRef.current;
      if (!cur || readOnlyRef.current) return;
      const next = fn(cur);
      if (next === cur) return;
      if (opts?.history !== false) pushHistory(cur);
      stageEdit(next, opts?.source);
    },
    [pushHistory, stageEdit],
  );

  /** × discard also cancels retries of the failed save. */
  const discard = useCallback(() => {
    const base = savedDoc.current;
    const page = writes.current;
    if (!base || readOnlyRef.current || page.active || !page.pending) return;
    clearTimer(page);
    page.pending = undefined;
    dropOutbox(outboxKeyOf(base));
    const restored = cloneDoc(base);
    docRef.current = restored;
    setState((s) => ({ ...s, doc: restored, dirty: false, error: null }));
    undoStack.current = [];
    redoStack.current = [];
    syncHistoryCounts();
  }, []);

  const undo = useCallback(() => {
    if (readOnlyRef.current) return;
    const cur = docRef.current;
    const prev = undoStack.current.pop();
    if (!cur || !prev) return;
    redoStack.current.push(cloneDoc(cur));
    stageEdit(prev);
    syncHistoryCounts();
  }, [stageEdit]);

  const redo = useCallback(() => {
    if (readOnlyRef.current) return;
    const cur = docRef.current;
    const next = redoStack.current.pop();
    if (!cur || !next) return;
    undoStack.current.push(cloneDoc(cur));
    stageEdit(next);
    syncHistoryCounts();
  }, [stageEdit]);

  const setSaveMode = useCallback(
    (mode: SaveMode) => {
      if (readOnlyRef.current || mode === saveModeRef.current) return;
      saveModeRef.current = mode;
      setSaveModeState(mode);
      if (mode === 'confirm') clearTimer(writes.current);
      else if (writes.current.pending) scheduleSave();
    },
    [scheduleSave],
  );

  const detect = useCallback(
    async (lang?: string) => {
      if (!sel || readOnlyRef.current) return;
      const page = writes.current;
      setState((s) => ({ ...s, detecting: true, error: null }));
      try {
        const res = await api.detect(sel.volume, sel.chapter, sel.pageIndex, lang);
        if (writes.current !== page) return;
        const panels = res.panels.map((rect, i) => ({ id: `p${i + 1}`, rect, source: 'auto' as const }));
        mutate(
          (doc) => ({
            ...doc,
            panels,
            detectorVersion: res.version,
            detectedAt: new Date().toISOString(),
            detectSource: res.source === 'template' || res.source === 'plugin' ? res.source : 'auto',
          }),
          { source: 'detect' },
        );
        // Detector warnings come from the server in their own language; join them for display.
        setState((s) => ({
          ...s,
          detecting: false,
          error: res.warnings?.length ? res.warnings.join(t('common.listSeparator')) : null,
        }));
      } catch (err) {
        if (writes.current !== page) return;
        setState((s) => ({
          ...s,
          detecting: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    [mutate, sel],
  );

  // Load the page.
  useEffect(() => {
    docRef.current = null;
    savedDoc.current = null;
    undoStack.current = [];
    redoStack.current = [];
    syncHistoryCounts();
    if (!sel) {
      setState(initial);
      return;
    }
    const page = writes.current;
    setState({ ...initial, loading: true });

    api
      .page(sel.volume, sel.chapter, sel.pageIndex)
      .then((res) => {
        if (writes.current !== page) return;
        docRef.current = res.doc;
        savedDoc.current = cloneDoc(res.doc);
        setState({
          ...initial,
          doc: res.doc,
          page: res.page,
          exists: res.exists,
        });
      })
      .catch((err: unknown) => {
        if (writes.current !== page) return;
        setState({ ...initial, error: err instanceof Error ? err.message : String(err) });
      });

    return () => {
      clearTimer(page);
      writes.current = {};
    };
  }, [sel, reloadTick]);

  // Start autosaving before unload. Hidden tabs still respect explicit confirmation.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden' && saveModeRef.current === 'auto') void flush();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [flush]);

  return {
    ...state,
    mutate,
    detect,
    flush,
    reload,
    saveMode,
    setSaveMode,
    commit,
    discard,
    undo,
    redo,
    canUndo: historyState.undo > 0,
    canRedo: historyState.redo > 0,
  };
}
