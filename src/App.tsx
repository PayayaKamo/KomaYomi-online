import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { CrumbNav } from './components/CrumbNav';
import { BookmarkDialog, BookmarkIcon } from './components/BookmarkDialog';
import { useBookmarks } from './hooks/useBookmarks';
import { bookmarkKey, createBookmark } from './lib/bookmarks';
import { PanelsTab } from './components/PanelsTab';
import { CompareTab } from './components/CompareTab';
import { OriginalTab } from './components/OriginalTab';
import { NotesPanel } from './components/NotesPanel';
import { ExportDialog } from './components/ExportDialog';
import { FileMenu } from './components/FileMenu';
import { AboutDialog } from './components/AboutDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { ProjectDialog } from './components/ProjectDialog';
import { PaneSplitter, clampPaneWidth, loadPaneWidth, savePaneWidth } from './components/PaneSplitter';
import { usePage } from './hooks/usePage';
import type { Selection } from './hooks/usePage';
import { useOutbox } from './hooks/useOutbox';
import { usePwaStatus } from './hooks/usePwaStatus';
import { api, openProject } from './api';
import { DemoProjectError, fetchDemoProject, isDemoProjectSource } from './static/demoProject';
import type { DemoFailureCode } from './static/demoProject';
import { readMeta } from './static/projectStore';
import type { ProjectMeta } from './static/db';
import { readRecent, rememberPage, resolveRecent, writeRecent, type RecentPage } from './lib/recent';
import { firstReadablePage, readingLibrary, readingSequence, selectionKey } from './lib/reading';
import { pendingOutboxCount } from './lib/outbox';
import { DEFAULT_LANGUAGES, READING_DIRECTIONS, SINGLE_CHAPTER, isRightToLeft, isVerticalReading } from './types';
import type { Lang, Library, ReadingDirection } from './types';
import { langLabel, readingLabel, useI18n } from './i18n';
import type { Locale, MessageKey } from './i18n';
import type { CSSProperties } from 'react';
import { applyGroupOrder, sortPanels } from './lib/geometry';
import { applyTheme, readThemeMode, saveThemeMode, watchSystemTheme } from './theme';
import type { ThemeMode } from './theme';
import { buildHash, parseDeepLink } from './lib/deepLink';
import type { AppView } from './lib/deepLink';
import { getAppMode, setAppMode } from './lib/appMode';
import type { AppMode } from './lib/appMode';

/** Localized, actionable message for each demo download failure. */
const DEMO_ERROR_KEYS: Record<DemoFailureCode, MessageKey> = {
  offline: 'online.demoErrorOffline',
  network: 'online.demoErrorNetwork',
  http: 'online.demoErrorHttp',
  integrity: 'online.demoErrorIntegrity',
  storage: 'online.demoErrorStorage',
};

/** Page delta for an arrow key under a reading direction (0 when the key does not apply). */
function arrowPageStep(dir: ReadingDirection, key: string): number {
  if (isVerticalReading(dir)) return key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
  if (isRightToLeft(dir)) return key === 'ArrowLeft' ? 1 : key === 'ArrowRight' ? -1 : 0;
  return key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
}

/** Drag-resizable panes: storage key and the range that keeps both usable. */
const SIDEBAR_PANE = { key: 'manga-memo.sidebar-width', min: 200, max: 420 };
const NOTES_PANE = { key: 'manga-memo.notes-width', min: 260, max: 560 };

export default function App() {
  const { t, locale, setLocale, formatNumber } = useI18n();
  const [library, setLibrary] = useState<Library | null>(null);
  const [project, setProject] = useState<ProjectMeta | null>(null);
  const workspace = project?.workspaceId ?? project?.importedAt;
  const { marks, ready: marksReady, open: marksOpen, setOpen: setMarksOpen, temporary, notice, notify, toggle, update } =
    useBookmarks(workspace);
  const [noteDraft, setNoteDraft] = useState(false);
  const [inlineDraft, setInlineDraft] = useState(false);
  const [scratchDraft, setScratchDraft] = useState(false);
  const [recent, setRecent] = useState<RecentPage[]>([]);
  const [focusLang, setFocusLang] = useState<Lang>();
  const sequence = useMemo(() => readingSequence(library), [library]);
  const [rootPath, setRootPath] = useState('');
  const [libError, setLibError] = useState<string | null>(null);
  /** Demo download/import progress; null when idle. */
  const [demoState, setDemoState] = useState<{ phase: 'download' | 'import'; done: number; total: number } | null>(null);
  const [demoError, setDemoError] = useState<string | null>(null);
  const demoRequest = useRef<AbortController | null>(null);
  const [sel, setSel] = useState<Selection | null>(null);
  const [view, setView] = useState<AppView>('panels');
  const [langs, setLangsState] = useState<Lang[]>([...DEFAULT_LANGUAGES]);
  const [overlay, setOverlay] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [tagStats, setTagStats] = useState<{ tag: string; count: number }[]>([]);
  const [appMode, setAppModeState] = useState<AppMode>(getAppMode);
  const readOnly = appMode === 'read';
  /** Panel opened in the detail view; its id is also the `panel/<id>` URL segment. */
  const [detailPanel, setDetailPanel] = useState<string | null>(null);
  /** Set while a cross-page panel step loads the neighbouring page's first/last panel. */
  const [pendingEdge, setPendingEdge] = useState<{ sel: Selection; edge: 'first' | 'last' } | null>(null);
  const detailPushed = useRef(false);
  const detailPageKey = useRef('');
  const [notesOpen, setNotesOpen] = useState(() => window.innerWidth > 1180);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 1024);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() =>
    loadPaneWidth(SIDEBAR_PANE.key, SIDEBAR_PANE.min, SIDEBAR_PANE.max),
  );
  const [notesWidth, setNotesWidth] = useState<number | null>(() =>
    loadPaneWidth(NOTES_PANE.key, NOTES_PANE.min, NOTES_PANE.max),
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [projectTab, setProjectTab] = useState<'open' | 'save' | null>(null);
  const [pendingPanel, setPendingPanel] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(readThemeMode);
  /** Latest page state, read by the navigation guards declared below. */
  const pageRef = useRef<ReturnType<typeof usePage> | null>(null);

  // Finish even a debounced or in-flight write before changing the page or reading it for export.
  const confirmLeave = useCallback(async (): Promise<boolean> => {
    const cur = pageRef.current;
    if (!cur) return true;
    if (cur.saveMode === 'auto' || !cur.dirty) return cur.flush();
    if (!window.confirm(t('app.leaveUnsaved'))) return false;
    return cur.commit();
  }, [t]);
  const prepareProject = useCallback(async () => {
    if (!(await confirmLeave())) return false;
    // A queued write belongs to the existing project. Never replay it into its replacement.
    if (pendingOutboxCount()) throw new Error(t('online.pendingWrites'));
    return true;
  }, [confirmLeave, t]);
  const showProject = (tab: 'open' | 'save' = 'open') => {
    if (!demoRequest.current && !(readOnly && tab === 'save')) setProjectTab(tab);
  };
  const showExport = useCallback(() => {
    void confirmLeave().then((ok) => ok && setExportOpen(true));
  }, [confirmLeave]);
  const confirmLeaveRef = useRef(confirmLeave);
  /** The hash that matches what is on screen, used to undo a refused deep-link jump. */
  const hashRef = useRef(location.hash);

  /** On phones/tablets the library is a drawer: picking a page should reveal the stage. */
  const openSelection = useCallback(
    (next: Selection, fromStart = false) => {
      if (demoRequest.current) return;
      void confirmLeave().then((ok) => {
        if (!ok) return;
        if (fromStart) {
          setView('compare');
          setOverlay(false);
        }
        detailPushed.current = false;
        setLibError(null);
        setPendingEdge(null);
        setPendingPanel(null);
        setSelected([]);
        setDetailPanel(null);
        setSel(next);
        if (window.matchMedia('(max-width: 1024px)').matches) setSidebarOpen(false);
      });
    },
    [confirmLeave],
  );

  /** The topbar logo goes back to the library landing view. */
  const goHome = useCallback(() => {
    void confirmLeave().then((ok) => {
      if (!ok) return;
      setSel(null);
      setSelected([]);
      setPendingEdge(null);
      setPendingPanel(null);
      setView('panels');
      detailPushed.current = false;
      setDetailPanel(null);
      setSidebarOpen(!window.matchMedia('(max-width: 1024px)').matches);
      if (window.matchMedia('(max-width: 1180px)').matches) setNotesOpen(false);
      hashRef.current = '';
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    });
  }, [confirmLeave]);

  // Keep the palette in sync with the stored preference and with OS changes when the
  // user picked "system". index.html already applied it before paint, so this only
  // matters for in-app switches and OS flips.
  useEffect(() => {
    applyTheme(theme);
    return watchSystemTheme(theme);
  }, [theme]);

  // Keep customized pane widths usable when the window shrinks; never invent one.
  useEffect(() => {
    const onResize = () => {
      setSidebarWidth((w) => (w === null ? w : clampPaneWidth(w, SIDEBAR_PANE.min, SIDEBAR_PANE.max)));
      setNotesWidth((w) => (w === null ? w : clampPaneWidth(w, NOTES_PANE.min, NOTES_PANE.max)));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Validate against the visible inventory before reading a page from a deep link.
  const page = sel ? sequence.current(sel) : null;
  const pageState = usePage(page ? sel : null, readOnly);
  const outbox = useOutbox(pageState, readOnly);
  const updateBlocked = !!(pageState.dirty || pageState.saving || noteDraft || inlineDraft || scratchDraft ||
    demoState || projectTab || exportOpen || marksOpen || outbox.count || outbox.syncing);
  const pwa = usePwaStatus(updateBlocked);
  const doc = sel && pageState.doc && selectionKey(pageState.doc) === selectionKey(sel) ? pageState.doc : null;
  useEffect(() => {
    if (!sel || !library || page) return;
    setSel(null);
    setPendingEdge(null);
    setPendingPanel(null);
    setDetailPanel(null);
    setLibError(t('online.pageUnavailable'));
    hashRef.current = '';
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }, [sel, library, page, t]);

  // Hash deep link: #/<volume>/<chapter>/<page (1-based)>[/<view>[/panel/<panelId>]],
  // for direct opening and sharing. The panel segment restores the detail view.
  useEffect(() => {
    const readHash = () => {
      if (demoRequest.current || document.querySelector('.project-modal')) {
        history.replaceState(null, '', hashRef.current || `${location.pathname}${location.search}`);
        return;
      }
      const link = parseDeepLink(location.hash);
      if (!link) return;
      const { volume, chapter, pageIndex } = link;
      void confirmLeaveRef.current().then((ok) => {
        if (!ok) {
          // Refused: put the URL back so it keeps matching the page still on screen.
          history.replaceState(null, '', hashRef.current || `${location.pathname}${location.search}`);
          return;
        }
        setLibError(null);
        setPendingEdge(null);
        setPendingPanel(null);
        if (link.view) setView(link.view);
        if (!link.panelId) detailPushed.current = false;
        detailPageKey.current = link.panelId ? selectionKey(link) : '';
        setDetailPanel(link.panelId);
        setSel((prev) =>
          prev && prev.volume === volume && prev.chapter === chapter && prev.pageIndex === pageIndex ? prev : link,
        );
      });
    };
    readHash();
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, []);

  useEffect(() => {
    if (!sel) return;
    const next = buildHash(sel.volume, sel.chapter, sel.pageIndex, view, detailPanel);
    hashRef.current = next;
    if (location.hash !== next) history.replaceState(null, '', next);
  }, [sel, view, detailPanel]);

  const loadLibrary = useCallback(() => {
    Promise.all([api.library(), readMeta()])
      .then(([res, meta]) => {
        const visible = readingLibrary(res.library);
        setLibrary(visible);
        setProject(meta);
        setRootPath(res.root);
        const rows = meta ? readRecent(meta.workspaceId ?? meta.importedAt) : [];
        setRecent(rows);
        const link = parseDeepLink(location.hash);
        const saved = link && rows.find((row) => selectionKey(row) === selectionKey(link));
        const display = saved && resolveRecent(visible, saved);
        if (display && saved) {
          setLangsState(display.languages);
          setOverlay(saved.overlay === true);
          setFocusLang(display.focusLang);
          if (link?.view === 'compare' && !link.panelId) setPendingPanel(display.panelId);
        } else if (visible.langOrder?.length) setLangsState(visible.langOrder);
        setLibError(null);
      })
      .catch((err: unknown) => setLibError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Keep the persisted order in sync whenever the compare bar changes it.
  const setLangs = useCallback(
    (next: Lang[]) => {
      setLangsState(next);
      if (readOnly) return;
      api.saveLangOrder(next).catch(() => undefined);
    },
    [readOnly],
  );

  const loadTags = useCallback(() => {
    api
      .tags()
      .then((res) => setTagStats(res.tags))
      .catch(() => setTagStats([]));
  }, []);

  useEffect(() => {
    loadLibrary();
    loadTags();
  }, [loadLibrary, loadTags]);

  const activateProject = useCallback((raw: Library, meta: ProjectMeta) => {
    const next = readingLibrary(raw);
    const first = firstReadablePage(next);
    setLibrary(next);
    setProject(meta);
    setRecent(readRecent(meta.workspaceId ?? meta.importedAt));
    setRootPath(next.root);
    setOverlay(false);
    setFocusLang(undefined);
    setLangsState(next.langOrder?.length ? next.langOrder : [...DEFAULT_LANGUAGES]);
    setLibError(null);
    setDemoError(null);
    setSelected([]);
    setPendingEdge(null);
    setPendingPanel(null);
    detailPushed.current = false;
    setDetailPanel(null);
    setSel(first);
    setView('compare');
    if (first && window.matchMedia('(max-width: 1024px)').matches) setSidebarOpen(false);
    if (!first) {
      hashRef.current = '';
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }
    loadTags();
  }, [loadTags]);

  const loadDemo = useCallback(async () => {
    if (demoRequest.current) return;
    const request = new AbortController();
    demoRequest.current = request;
    setDemoError(null);
    setDemoState({ phase: 'download', done: 0, total: 0 });
    try {
      const meta = await readMeta();
      if (request.signal.aborted) return;
      if (meta && isDemoProjectSource(meta.sourceFile)) {
        const loaded = await api.library();
        if (!request.signal.aborted) activateProject(loaded.library, meta);
        return;
      }
      if (readOnly) return;
      if (meta && !window.confirm(t('online.replaceWarning'))) return;
      if (!(await prepareProject()) || request.signal.aborted) return;
      const file = await fetchDemoProject((done, total) => {
        if (!request.signal.aborted) setDemoState({ phase: 'download', done, total });
      }, request.signal);
      if (request.signal.aborted) return;
      setDemoState({ phase: 'import', done: 0, total: 0 });
      const result = await openProject(file, {
        onProgress: (_phase, done, total) => setDemoState({ phase: 'import', done, total }),
      });
      activateProject(result.library, result.meta);
    } catch (err) {
      if (!request.signal.aborted) {
        setDemoError(err instanceof DemoProjectError
          ? t(DEMO_ERROR_KEYS[err.code])
          : err instanceof Error ? err.message : String(err));
      }
    } finally {
      demoRequest.current = null;
      setDemoState(null);
    }
  }, [activateProject, prepareProject, readOnly, t]);

  useEffect(() => {
    if (!doc) return;
    setSelected((prev) => prev.filter((id) => doc.panels.some((p) => p.id === id)));
  }, [doc?.panels, doc]);

  // Navigation guards read the freshest page state without re-creating the callbacks.
  useLayoutEffect(() => {
    pageRef.current = pageState;
    confirmLeaveRef.current = confirmLeave;
  }, [pageState, confirmLeave]);

  // Autosave can also leave unsaved changes when storage fails or another tab imports a new project.
  useEffect(() => {
    if (!pageState.dirty || (pageState.saveMode === 'auto' && !pageState.error)) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [pageState.dirty, pageState.saveMode, pageState.error]);

  const ordered = useMemo(
    () => (doc ? applyGroupOrder(sortPanels(doc.panels, doc.readingDirection), doc.groups) : []),
    [doc],
  );
  const primaryId = selected[selected.length - 1];
  const primaryPanel = doc?.panels.find((p) => p.id === primaryId) ?? null;
  const primaryIndex = primaryPanel ? ordered.findIndex((p) => p.id === primaryPanel.id) : -1;
  const pageMark = useMemo(() => (doc && sel ? createBookmark(sel) : null), [doc, sel]);
  const panelMark = useMemo(() => {
    if (!pageMark || view === 'original') return null;
    const index = detailPanel ? ordered.findIndex((p) => p.id === detailPanel) : primaryIndex;
    return index < 0 ? null : createBookmark(pageMark, ordered[index].id, index + 1);
  }, [pageMark, view, detailPanel, ordered, primaryIndex]);
  const activeMark = panelMark ?? pageMark;
  const marked = activeMark && marks.some((mark) => bookmarkKey(mark) === bookmarkKey(activeMark));
  const panelLabel =
    primaryIndex >= 0 ? t('format.panel', { number: formatNumber(primaryIndex + 1) }) : t('notes.thisPanel');

  const resumeReading = useCallback((entry: RecentPage) => {
    const saved = resolveRecent(library, entry);
    if (!saved || demoRequest.current) return;
    void confirmLeave().then((ok) => {
      if (!ok) return;
      const next = { volume: entry.volume, chapter: entry.chapter, pageIndex: entry.pageIndex };
      const detail = entry.detail === true ? saved.panelId : null;
      setLibError(null);
      setPendingEdge(null);
      detailPushed.current = false;
      detailPageKey.current = detail ? selectionKey(next) : '';
      setSel(next);
      setView(saved.view);
      setOverlay(entry.overlay === true);
      setLangsState(saved.languages);
      setFocusLang(saved.focusLang);
      setSelected([]);
      setPendingPanel(saved.panelId);
      setDetailPanel(detail);
      if (window.matchMedia('(max-width: 1024px)').matches) setSidebarOpen(false);
      if (window.matchMedia('(max-width: 1180px)').matches) setNotesOpen(false);
    });
  }, [library, confirmLeave]);

  // Wait for the page and pending navigation to settle. Never record a failed or cancelled jump.
  const loaded = !!doc;
  const savedPanel = view === 'compare' ? detailPanel ?? primaryPanel?.id : undefined;
  const panelNumber = savedPanel ? ordered.findIndex((panel) => panel.id === savedPanel) + 1 : 0;
  useEffect(() => {
    if (!sel || !workspace || !loaded || pendingEdge || pendingPanel || (savedPanel && !panelNumber)) return;
    setRecent(rememberPage({
      workspace, volume: sel.volume, chapter: sel.chapter, pageIndex: sel.pageIndex,
      view, panelId: savedPanel, panelNumber: panelNumber || undefined,
      detail: !!detailPanel, overlay, langs, focusLang,
    }));
  }, [workspace, sel, loaded, pendingEdge, pendingPanel, savedPanel, panelNumber, view, detailPanel, overlay, langs, focusLang]);

  // Resume or notes jump: switch page first, then select the target panel once panels load,
  // so the "prune invalid selection" effect cannot swallow the selection.
  useEffect(() => {
    if (!doc || !pendingPanel) return;
    if (doc.panels.some((p) => p.id === pendingPanel)) {
      setSelected([pendingPanel]);
      requestAnimationFrame(() => document.getElementById(`panel-${pendingPanel}`)?.scrollIntoView({ block: 'center' }));
    } else notify(t('marks.panelGone'));
    setPendingPanel(null);
  }, [doc, pendingPanel, notify, t]);

  const jumpTo = useCallback(
    (target: Selection, panelId: string | null, fromBookmark = false) => {
      if (demoRequest.current) return;
      if (fromBookmark && (noteDraft || inlineDraft) && !window.confirm(t('marks.leaveDraft'))) return;
      void confirmLeave().then((ok) => {
        if (!ok) return;
        const { volume, chapter, pageIndex } = target;
        detailPushed.current = false;
        setPendingEdge(null);
        setSelected([]);
        setDetailPanel(null);
        setSel((prev) => prev && selectionKey(prev) === selectionKey(target) ? prev : { volume, chapter, pageIndex });
        setPendingPanel(panelId);
        if (panelId) setView('compare');
        if (fromBookmark) {
          setMarksOpen(false);
          if (!panelId) setView('original');
          if (window.matchMedia('(max-width: 1024px)').matches) setSidebarOpen(false);
        }
        if (window.matchMedia('(max-width: 1180px)').matches) setNotesOpen(false);
      });
    },
    [confirmLeave, noteDraft, inlineDraft, setMarksOpen, t],
  );

  const changeDirection = (dir: ReadingDirection) => {
    if (readOnly) return;
    pageState.mutate((d) => ({ ...d, readingDirection: dir }));
  };

  // The toolbar, keyboard, full pages and detail view share one ordered sequence.
  // Only explicit panel steps skip pages that have no panels.
  const goPage = useCallback((delta: number) => {
    const next = sequence.adjacent(sel, delta);
    if (next) openSelection(next);
  }, [sequence, sel, openSelection]);

  const goPanelEdge = useCallback((dir: -1 | 1, panelsOnly = true) => {
    const next = sequence.adjacent(sel, dir, panelsOnly);
    if (!next) return;
    void confirmLeave().then((ok) => {
      if (!ok) return;
      // Back now points to a different page. Closing the detail should stay on this one.
      detailPushed.current = false;
      if (detailPanel) detailPageKey.current = selectionKey(next);
      setPendingEdge({ sel: next, edge: dir > 0 ? 'first' : 'last' });
      setSel(next);
    });
  }, [sequence, sel, confirmLeave, detailPanel]);

  // Apply the pending edge as soon as the target page's panels are on screen.
  // Layout effect: the detail view must swap to the new panel before paint, without
  // a frame of the compare view flashing in between.
  useLayoutEffect(() => {
    if (!doc || !pendingEdge) return;
    if (
      doc.volume !== pendingEdge.sel.volume ||
      doc.chapter !== pendingEdge.sel.chapter ||
      doc.pageIndex !== pendingEdge.sel.pageIndex
    ) {
      return;
    }
    const target = pendingEdge.edge === 'first' ? ordered[0] : ordered[ordered.length - 1];
    if (target) {
      setPendingEdge(null);
      setSelected([target.id]);
      // Cross-page panel steps inside the detail view land on the edge panel of the new page.
      if (detailPanel) setDetailPanel(target.id);
      requestAnimationFrame(() => {
        document.getElementById(`panel-${target.id}`)?.scrollIntoView({ block: 'center' });
      });
      return;
    }
    // The browser edition does not run a background panel detector.
    setPendingEdge(null);
    setDetailPanel(null);
  }, [doc, ordered, pendingEdge, detailPanel]);

  // Panel ids only exist on one page: switching pages closes the detail view.
  const pageKey = sel ? selectionKey(sel) : '';
  useEffect(() => {
    if (!detailPanel) return;
    if (detailPageKey.current && detailPageKey.current !== pageKey) {
      detailPushed.current = false;
      setDetailPanel(null);
    }
  }, [pageKey, detailPanel]);

  // A stale link (deleted or re-detected panel) must not leave an empty detail screen open.
  // A cross-page step is exempt: its target panel is picked once the new page loads.
  useEffect(() => {
    if (pendingEdge) return;
    if (doc && detailPanel && !doc.panels.some((p) => p.id === detailPanel)) setDetailPanel(null);
  }, [doc, detailPanel, pendingEdge]);

  // Keep the compare view behind the detail on the same panel, including after a refresh.
  useEffect(() => {
    if (doc && detailPanel && doc.panels.some((p) => p.id === detailPanel)) setSelected([detailPanel]);
  }, [doc, detailPanel]);

  /** Open the panel detail view; the URL gains a `panel/<id>` segment so it can be shared. */
  const openDetail = useCallback(
    (panelId: string) => {
      if (!sel) return;
      // Switching panels inside the detail replaces the URL of the same history entry,
      // so Back still exits the view instead of walking through the panels.
      if (detailPanel) {
        setDetailPanel(panelId);
        return;
      }
      const next = buildHash(sel.volume, sel.chapter, sel.pageIndex, 'compare', panelId);
      if (location.hash !== next) {
        history.pushState(null, '', next);
        detailPushed.current = true;
      }
      hashRef.current = next;
      detailPageKey.current = selectionKey(sel);
      setView('compare');
      setDetailPanel(panelId);
    },
    [sel, detailPanel],
  );

  /** Leave the detail view; Back pops the entry we pushed, a shared link just rewrites the URL. */
  const closeDetail = useCallback(() => {
    if (detailPushed.current) {
      detailPushed.current = false;
      history.back();
      return;
    }
    setDetailPanel(null);
  }, []);

  // Detail-view navigation: step through this page first, then onto the neighbouring
  // page's last/first panel. The callbacks are undefined only at the very start/end.
  const detailIndex = detailPanel ? ordered.findIndex((p) => p.id === detailPanel) : -1;
  const hasPrevPage = Boolean(sequence.adjacent(sel, -1));
  const hasNextPage = Boolean(sequence.adjacent(sel, 1));
  const stepDetailPanel = useCallback(
    (dir: -1 | 1) => {
      if (detailIndex < 0) return;
      const target = ordered[detailIndex + dir];
      if (target) {
        setDetailPanel(target.id);
        return;
      }
      goPanelEdge(dir);
    },
    [detailIndex, ordered, goPanelEdge],
  );
  const detailPrevPanel = detailIndex >= 0 && (detailIndex > 0 || sequence.adjacent(sel, -1, true))
    ? () => stepDetailPanel(-1) : undefined;
  const detailNextPanel =
    detailIndex >= 0 && (detailIndex < ordered.length - 1 || sequence.adjacent(sel, 1, true))
      ? () => stepDetailPanel(1) : undefined;
  const detailPrevPage = hasPrevPage ? () => goPanelEdge(-1, false) : undefined;
  const detailNextPage = hasNextPage ? () => goPanelEdge(1, false) : undefined;

  /** Switching to read mode saves what was already edited, then turns the workspace into a viewer. */
  const switchAppMode = useCallback(
    async (next: AppMode) => {
      if (next === appMode || demoRequest.current) return;
      if (next === 'read') {
        if (!(await confirmLeave())) return;
        setSelected([]);
        setSettingsOpen(false);
      }
      setAppMode(next);
      setAppModeState(next);
    },
    [appMode, confirmLeave],
  );

  // Destructured so the shortcut effect depends on the callbacks themselves
  // instead of the whole pageState object (which changes on every keystroke of a note).
  const undoPage = pageState.undo;
  const redoPage = pageState.redo;

  // Keyboard shortcuts (ignored while an input has focus): [ ] page, P panels, C compare,
  // O original, S sidebar, N notes, E export.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
      if (e.defaultPrevented || e.isComposing || document.querySelector('.modal-backdrop')) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'b') {
        if (e.repeat || !marksReady || demoRequest.current) return;
        if (e.shiftKey) setMarksOpen(true);
        else if (activeMark) toggle(activeMark);
        return;
      }
      // The detail view owns keyboard navigation while it is open; page turns stay off.
      if (detailPanel) return;
      if (e.ctrlKey || e.metaKey) {
        // Undo/redo only exist for authoring; a read-only viewer has nothing to revert.
        if (readOnly) return;
        const mod = e.key.toLowerCase();
        if (mod === 'z') {
          e.preventDefault();
          if (e.shiftKey) redoPage();
          else undoPage();
        } else if (mod === 'y') {
          e.preventDefault();
          redoPage();
        }
        return;
      }
      if (e.altKey) return;
      // Arrows turn pages along the page's reading direction: RTL reads leftward,
      // TTB reads downward. Modals keep their own keyboard handling.
      if (e.key.startsWith('Arrow') && doc) {
        const step = arrowPageStep(doc.readingDirection, e.key);
        if (step) {
          e.preventDefault();
          goPage(step);
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === '[') {
        e.preventDefault();
        goPage(-1);
      } else if (key === ']') {
        e.preventDefault();
        goPage(1);
      } else if (key === 'p') setView('panels');
      else if (key === 'c') setView('compare');
      else if (key === 'o') setView('original');
      else if (key === 's') setSidebarOpen((v) => !v);
      else if (key === 'n') setNotesOpen((v) => !v);
      else if (key === 'e' && doc) showExport();
      else if (e.key === '?') setHelpOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc, goPage, undoPage, redoPage, detailPanel, readOnly, showExport, marksReady, activeMark, toggle, setMarksOpen]);

  // Library-wide language order; the runtime list grows with whatever the scan finds.
  const allLangs = useMemo<Lang[]>(
    () => (library?.langOrder?.length ? library.langOrder : [...DEFAULT_LANGUAGES]),
    [library],
  );
  const pageLangs = useMemo(() => (page ? Object.keys(page.files) : []), [page]);
  const availableLangs = useMemo(
    () => [...allLangs.filter((l) => pageLangs.includes(l)), ...pageLangs.filter((l) => !allLangs.includes(l))],
    [allLangs, pageLangs],
  );
  const expectedLangs = useMemo(() => {
    const volume = sel && library ? library.volumes.find((v) => v.id === sel.volume) : null;
    return volume?.languages?.length ? volume.languages : allLangs;
  }, [allLangs, library, sel]);
  const missingLangs = expectedLangs.filter((l) => !pageLangs.includes(l));

  const saveLabel = !doc
    ? ''
    : pageState.saving
      ? t('app.saveSaving')
      : pageState.dirty
        ? pageState.saveMode === 'confirm'
          ? t('app.saveUnsaved')
          : t('app.savePending')
        : t('app.saveSaved');

  return (
    <div className={`app ${notesOpen ? 'show-notes' : ''} ${sidebarOpen ? '' : 'sidebar-closed'}`}>
      <header className="topbar">
        <div className="tb-left">
          <button
            type="button"
            className="brand-mark"
            onClick={goHome}
            title={t('app.brandHome')}
            aria-label={t('app.brandHome')}
          >
            <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={22} height={22} />
          </button>
          <FileMenu
            library={library}
            recent={recent}
            onChangeRecent={(rows) => {
              setRecent(rows);
              if (workspace) writeRecent(workspace, rows);
            }}
            hasDoc={Boolean(doc)}
            onOpenSelection={resumeReading}
            onOpenProject={showProject}
            onExport={showExport}
            onSave={() => void pageState.commit()}
            readOnly={readOnly}
          />
          <button
            type="button"
            className={`btn icon ${sidebarOpen ? 'on' : ''}`}
            onClick={() => setSidebarOpen((v) => !v)}
            title={t('app.toggleSidebarTitle')}
          >
            ☰
          </button>
          <button
            type="button"
            className="btn icon help-btn"
            onClick={() => setHelpOpen(true)}
            title={t('app.helpTitle')}
          >
            ?
          </button>
          {!readOnly && (
            <button
              type="button"
              className="btn icon settings-btn"
              onClick={() => setSettingsOpen(true)}
              title={t('settings.openTitle')}
              aria-label={t('settings.title')}
            >
              ⚙
            </button>
          )}
          <button
            type="button"
            className="btn icon"
            onClick={() => setAboutOpen(true)}
            title={t('about.openTitle')}
            aria-label={t('about.title')}
          >
            ⓘ
          </button>
          {sel && (
            <CrumbNav
              library={library}
              selection={sel}
              direction={doc?.readingDirection}
              onOpen={openSelection}
              onStep={goPage}
              hasPrevPage={hasPrevPage}
              hasNextPage={hasNextPage}
            />
          )}
          {doc && (
            <span
              className={`save-state ${pageState.dirty ? 'dirty' : ''}`}
              title={`${saveLabel} · ${t('online.dataNote')}`}
            >
              {saveLabel}
            </span>
          )}
          {readOnly && (
            <span className="ro-chip" title={t('mode.readOnlyHint')}>
              {t('mode.readBadge')}
            </span>
          )}
          {outbox.count > 0 && (
            <button
              type="button"
              className="outbox-chip"
              disabled={readOnly || outbox.syncing}
              onClick={() => void outbox.replay(true)}
              title={outbox.error ?? t('outbox.retryTitle')}
            >
              {outbox.syncing ? t('outbox.syncing') : t('outbox.pending', { count: formatNumber(outbox.count) })}
            </button>
          )}
        </div>

        <div className="tb-center">
          <div className="seg mode-seg" role="group" aria-label={t('mode.label')}>
            <button
              type="button"
              className={!readOnly ? 'on' : ''}
              disabled={!!demoState}
              title={t('mode.editHint')}
              onClick={() => void switchAppMode('edit')}
            >
              {t('mode.editShort')}
            </button>
            <button
              type="button"
              className={readOnly ? 'on' : ''}
              disabled={!!demoState}
              title={t('mode.readHint')}
              onClick={() => void switchAppMode('read')}
            >
              {t('mode.readShort')}
            </button>
          </div>
          <div className="seg big">
            <button type="button" className={view === 'panels' ? 'on' : ''} onClick={() => setView('panels')}>
              {t('app.tabPanels')}
            </button>
            <button type="button" className={view === 'compare' ? 'on' : ''} onClick={() => setView('compare')}>
              {t('app.tabCompare')}
            </button>
            <button type="button" className={view === 'original' ? 'on' : ''} onClick={() => setView('original')}>
              {t('app.tabOriginal')}
            </button>
          </div>
        </div>

        <div className="tb-right">
          {!pwa.online && (
            <span className="pwa-chip" role="status" aria-label={t('pwa.offline')} title={t('pwa.offline')}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M2 2l20 20M2 9a16 16 0 0 1 3-2m4-1.5A16 16 0 0 1 22 9M5 13a11 11 0 0 1 5-2.5m5 .5a11 11 0 0 1 4 2M8 17a6 6 0 0 1 8 0M12 21h.01" />
              </svg>
              <span>{t('pwa.offline')}</span>
            </span>
          )}
          {marksReady && (
            <button
              type="button"
              className={`btn icon marks-trigger${marked ? ' on' : ''}`}
              disabled={!!demoState}
              title={t('marks.open')}
              aria-label={t('marks.open')}
              aria-keyshortcuts="Shift+B"
              aria-haspopup="dialog"
              onClick={() => setMarksOpen(true)}
            >
              <BookmarkIcon filled={!!marked} />
            </button>
          )}
          {doc && (
            <select
              className="tb-select wide"
              value={doc.readingDirection}
              onChange={(e) => changeDirection(e.target.value as ReadingDirection)}
              title={readOnly ? t('mode.readOnlyHint') : t('app.readingOrderTitle')}
              disabled={readOnly}
            >
              {READING_DIRECTIONS.map((d) => (
                <option key={d} value={d}>
                  {readingLabel(d)}
                </option>
              ))}
            </select>
          )}
          <select
            className="tb-select"
            value={theme}
            onChange={(e) => {
              const next = e.target.value as ThemeMode;
              setTheme(next);
              saveThemeMode(next);
            }}
            title={t('app.themeTitle')}
            aria-label={t('app.themeAria')}
          >
            <option value="system">{t('app.themeSystem')}</option>
            <option value="light">{t('app.themeLight')}</option>
            <option value="dark">{t('app.themeDark')}</option>
          </select>
          <select
            className="tb-select"
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
            title={t('app.languageTitle')}
            aria-label={t('app.languageAria')}
          >
            <option value="en">{t('locale.en')}</option>
            <option value="zh">{t('locale.zh')}</option>
            <option value="ja">{t('locale.ja')}</option>
          </select>
          <button type="button" className={`btn ${notesOpen ? 'on' : ''}`} onClick={() => setNotesOpen((v) => !v)}>
            {t('app.notesButton')}
          </button>
        </div>
      </header>

      <div
        className="body-area"
        style={
          {
            '--sidebar-w': sidebarWidth === null ? undefined : `${sidebarWidth}px`,
            '--notes-w': notesWidth === null ? undefined : `${notesWidth}px`,
          } as CSSProperties
        }
      >
        <Sidebar
          library={library}
          readOnly={readOnly}
          rootPath={rootPath}
          selection={sel}
          onOpen={openSelection}
          onOpenProject={() => showProject()}
        />
        {sidebarOpen && (
          <div
            className="scrim"
            onPointerDown={() => {
              // The scrim only exists below 1024px; tapping it dismisses the drawer.
              if (window.matchMedia('(max-width: 1024px)').matches) setSidebarOpen(false);
            }}
          />
        )}

        <main className="stage">
          {sidebarOpen && (
            <PaneSplitter
              edge="left"
              target=".sidebar"
              cssVar="--sidebar-w"
              min={SIDEBAR_PANE.min}
              max={SIDEBAR_PANE.max}
              label={t('pane.libraryHandle')}
              onCommit={(w) => {
                setSidebarWidth(w);
                savePaneWidth(SIDEBAR_PANE.key, w);
              }}
              onReset={() => {
                setSidebarWidth(null);
                savePaneWidth(SIDEBAR_PANE.key, null);
              }}
            />
          )}
          {notesOpen && (
            <PaneSplitter
              edge="right"
              target=".notes-col"
              cssVar="--notes-w"
              min={NOTES_PANE.min}
              max={NOTES_PANE.max}
              label={t('pane.notesHandle')}
              onCommit={(w) => {
                setNotesWidth(w);
                savePaneWidth(NOTES_PANE.key, w);
              }}
              onReset={() => {
                setNotesWidth(null);
                savePaneWidth(NOTES_PANE.key, null);
              }}
            />
          )}
          {libError && (
            <div className="banner error">
              <span>{t('app.libraryError', { error: libError })}</span>
              <button
                type="button"
                className="banner-close"
                title={t('online.dismiss')}
                aria-label={t('online.dismiss')}
                onClick={() => setLibError(null)}
              >
                ×
              </button>
            </div>
          )}
          {pageState.error && <div className="banner error">{pageState.error}</div>}

          {!sel ? (
            <Welcome
              library={library}
              cached={pwa.cached}
              readOnly={readOnly}
              demoOpen={isDemoProjectSource(project?.sourceFile)}
              recent={recent}
              onResume={resumeReading}
              onOpen={(first) => openSelection(first, true)}
              onOpenProject={() => showProject()}
              demoState={demoState}
              demoError={demoError}
              onLoadDemo={() => void loadDemo()}
              onCancelDemo={() => demoRequest.current?.abort()}
              onDismissDemoError={() => setDemoError(null)}
            />
          ) : pageState.loading ? (
            <div className="stage-loading">{t('app.loadingPage', { page: formatNumber(sel.pageIndex + 1) })}</div>
          ) : doc && page ? (
            view === 'panels' ? (
              <PanelsTab
                doc={doc}
                page={page}
                mutate={pageState.mutate}
                detecting={pageState.detecting}
                onDetect={(lang) => pageState.detect(lang)}
                selected={selected}
                setSelected={setSelected}
                onReload={pageState.reload}
                onBeforeApply={confirmLeave}
                saveMode={pageState.saveMode}
                setSaveMode={pageState.setSaveMode}
                dirty={pageState.dirty}
                saving={pageState.saving}
                onCommit={() => void pageState.commit()}
                onDiscard={pageState.discard}
                canUndo={pageState.canUndo}
                canRedo={pageState.canRedo}
                onUndo={pageState.undo}
                onRedo={pageState.redo}
                allLangs={allLangs}
                readOnly={readOnly}
              />
            ) : view === 'compare' && doc.panels.length > 0 ? (
              <CompareTab
                preferredLang={focusLang}
                onFocusLang={setFocusLang}
                doc={doc}
                page={page}
                mutate={pageState.mutate}
                reload={pageState.reload}
                onBeforeApply={confirmLeave}
                selected={selected}
                setSelected={setSelected}
                langs={langs}
                setLangs={setLangs}
                allLangs={allLangs}
                overlay={overlay}
                setOverlay={setOverlay}
                canUndo={pageState.canUndo}
                canRedo={pageState.canRedo}
                onUndo={pageState.undo}
                onRedo={pageState.redo}
                detailPanel={detailPanel}
                onDraftChange={setInlineDraft}
                detailBookmark={
                  panelMark && (
                    <button
                      type="button"
                      className={`btn icon${marked ? ' on' : ''}`}
                      aria-pressed={!!marked}
                      aria-keyshortcuts="B"
                      disabled={!marksReady}
                      title={t('marks.toggle')}
                      aria-label={t('marks.toggle')}
                      onClick={() => toggle(panelMark)}
                    >
                      <BookmarkIcon filled={!!marked} />
                    </button>
                  )
                }
                onOpenDetail={openDetail}
                onCloseDetail={closeDetail}
                onStepPage={goPanelEdge}
                onDetailPrevPanel={detailPrevPanel}
                onDetailNextPanel={detailNextPanel}
                onDetailPrevPage={detailPrevPage}
                onDetailNextPage={detailNextPage}
                noteTypes={library?.noteTypes}
                readOnly={readOnly}
              />
            ) : (
              <OriginalTab
                preferredLang={focusLang}
                onFocusLang={setFocusLang}
                comparingWholePage={view === 'compare'}
                doc={doc}
                page={page}
                langs={langs}
                allLangs={allLangs}
                onStepPage={goPage}
                hasPrevPage={hasPrevPage}
                hasNextPage={hasNextPage}
              />
            )
          ) : (
            !pageState.error && <div className="stage-loading">{t('app.noContent')}</div>
          )}
        </main>

        <NotesPanel
          onDraftChange={setNoteDraft}
          onScratchDraftChange={setScratchDraft}
          unsaved={pageState.dirty}
          onFlush={pageState.saveMode === 'auto' ? pageState.flush : undefined}
          doc={doc}
          panel={primaryPanel}
          panelLabel={panelLabel}
          mutate={pageState.mutate}
          tagStats={tagStats}
          library={library}
          languages={langs}
          canJump={(target) => !!sequence.current(target)}
          onJump={jumpTo}
          onClose={() => setNotesOpen(false)}
          readOnly={readOnly}
        />
      </div>

      {marksOpen && marksReady && library && (
        <BookmarkDialog
          library={library}
          marks={marks}
          temporary={temporary}
          pageMark={pageMark}
          panelMark={panelMark}
          doc={doc}
          page={page}
          preferredLang={focusLang ?? langs[0] ?? 'ja'}
          onToggle={(mark) => toggle(mark, false)}
          onUpdate={update}
          onJump={(mark) => jumpTo(mark, mark.panelId, true)}
          onClose={() => setMarksOpen(false)}
        />
      )}
      {notice && !marksOpen && (
        <div className="marks-toast" role="status">{notice}</div>
      )}

      <ExportDialog
        open={exportOpen}
        onClose={() => {
          setExportOpen(false);
          loadTags();
        }}
        doc={doc}
        page={page}
        panel={primaryPanel}
        library={library}
        sel={sel}
        langs={langs}
        allLangs={allLangs}
        tagStats={tagStats}
        rootPath={rootPath}
      />

      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {projectTab && (
        <ProjectDialog
          initialTab={projectTab}
          onClose={() => setProjectTab(null)}
          onImported={activateProject}
          onRelinked={(next) => setLibrary(readingLibrary(next))}
          onBeforeTransfer={prepareProject}
          pageError={pageState.dirty ? pageState.error : null}
          readOnly={readOnly}
        />
      )}

      {pwa.updateReady && (
        <div className="banner info floating pwa-update" role="status">
          <span>{t(updateBlocked ? 'pwa.saveFirst' : 'pwa.updateReady')}</span>
          <button type="button" className="btn tiny" disabled={updateBlocked} onClick={pwa.applyUpdate}>
            {t('pwa.reload')}
          </button>
          <button type="button" className="banner-close" aria-label={t('online.dismiss')} onClick={pwa.dismiss}>
            ×
          </button>
        </div>
      )}

      {page && availableLangs.length === 0 && (
        <div className="banner error floating">
          {t('app.noImages')}
          <button type="button" className="btn tiny" onClick={() => showProject()}>
            {t('sidebar.projectFile')}
          </button>
        </div>
      )}

      {availableLangs.length > 0 && missingLangs.length > 0 && sel && (
        <div className="banner info floating">
          {t('app.missingLangs', {
            langs: missingLangs.map((l) => langLabel(l)).join(' / '),
          })}
        </div>
      )}
    </div>
  );
}

function Kbd({ children }: { children: string }) {
  return <kbd>{children}</kbd>;
}

function HelpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal help-modal">
        <header className="modal-head">
          <div>
            <h2>{t('app.help.heading')}</h2>
            <p>{t('app.help.subtitle')}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="help-body">
          <section>
            <h3>{t('app.help.global')}</h3>
            <dl>
              <dt>
                <Kbd>[</Kbd> <Kbd>]</Kbd>
              </dt>
              <dd>{t('app.help.prevNext')}</dd>
              <dt>
                <Kbd>←</Kbd> <Kbd>→</Kbd> / <Kbd>↑</Kbd> <Kbd>↓</Kbd>
              </dt>
              <dd>{t('app.help.arrowNav')}</dd>
              <dt>
                <Kbd>P</Kbd> <Kbd>C</Kbd>
              </dt>
              <dd>{t('app.help.switchViews')}</dd>
              <dt>
                <Kbd>S</Kbd>
              </dt>
              <dd>{t('app.help.toggleSidebar')}</dd>
              <dt>
                <Kbd>N</Kbd>
              </dt>
              <dd>{t('app.help.toggleNotes')}</dd>
              <dt>
                <Kbd>B</Kbd>
              </dt>
              <dd>{t('marks.shortcut')}</dd>
              <dt>
                <Kbd>Shift</Kbd> + <Kbd>B</Kbd>
              </dt>
              <dd>{t('marks.title')}</dd>
              <dt>
                <Kbd>E</Kbd>
              </dt>
              <dd>{t('app.help.openExport')}</dd>
              <dt>
                <Kbd>?</Kbd>
              </dt>
              <dd>{t('app.help.openHelp')}</dd>
            </dl>
          </section>

          <section>
            <h3>{t('app.help.panels')}</h3>
            <dl>
              <dt>{t('app.help.dragTitle')}</dt>
              <dd>{t('app.help.dragDesc')}</dd>
              <dt>{t('app.help.dblclickTitle')}</dt>
              <dd>{t('app.help.dblclickDesc')}</dd>
              <dt>
                <Kbd>Ctrl</Kbd>/<Kbd>Shift</Kbd> {t('app.help.multiSelect')}
              </dt>
              <dd>
                {t('app.help.mergePrefix')}
                <Kbd>Delete</Kbd>
                {t('app.help.mergeSuffix')}
              </dd>
              <dt>{t('app.help.numericTitle')}</dt>
              <dd>{t('app.help.numericDesc')}</dd>
            </dl>
          </section>

          <section>
            <h3>{t('app.help.compare')}</h3>
            <dl>
              <dt>{t('app.help.panTitle')}</dt>
              <dd>{t('app.help.panDesc')}</dd>
              <dt>{t('app.help.alignTitle')}</dt>
              <dd>{t('app.help.alignDesc')}</dd>
              <dt>{t('app.help.anchorTitle')}</dt>
              <dd>{t('app.help.anchorDesc')}</dd>
            </dl>
          </section>

          <section>
            <h3>{t('app.help.export')}</h3>
            <dl>
              <dt>{t('app.help.exportDefaultTitle')}</dt>
              <dd>{t('app.help.exportDefaultDesc')}</dd>
              <dt>{t('app.help.exportSingleTitle')}</dt>
              <dd>{t('app.help.exportSingleDesc')}</dd>
              <dt>{t('app.help.exportPngTitle')}</dt>
              <dd>{t('app.help.exportPngDesc')}</dd>
            </dl>
          </section>
        </div>
        <footer className="modal-foot">
          <span className="muted tiny">{t('app.help.footer')}</span>
          <button type="button" className="btn primary" onClick={onClose}>
            {t('app.help.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}

function Welcome({
  library,
  cached,
  readOnly,
  demoOpen,
  recent,
  onResume,
  onOpen,
  onOpenProject,
  demoState,
  demoError,
  onLoadDemo,
  onCancelDemo,
  onDismissDemoError,
}: {
  library: Library | null;
  cached: boolean;
  readOnly: boolean;
  demoOpen: boolean;
  recent: RecentPage[];
  onResume: (entry: RecentPage) => void;
  onOpen: (sel: Selection) => void;
  onOpenProject: () => void;
  demoState: { phase: 'download' | 'import'; done: number; total: number } | null;
  demoError: string | null;
  onLoadDemo: () => void;
  onCancelDemo: () => void;
  onDismissDemoError: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const first = firstReadablePage(library);
  const last = recent.find((entry) => resolveRecent(library, entry));
  const resume = last && resolveRecent(library, last);
  const demoBusy = demoState !== null;
  const demoPercent =
    demoState?.phase === 'download' && demoState.total > 0
      ? Math.min(100, Math.round((demoState.done / demoState.total) * 100))
      : null;
  return (
    <div className="welcome">
      <div className="welcome-hero">
        <h1>{t('online.welcomeTitle')}</h1>
        <p>{t('online.welcomeDesc')}</p>
        {last && resume && (
          <button type="button" className="resume-reading" onClick={() => onResume(last)} disabled={demoBusy}>
            {resume.thumbnail && <img src={resume.thumbnail} alt="" />}
            <span className="resume-info">
              <strong>{t('online.resume')}</strong>
              <span className="resume-title">
                {resume.volume.title} · {resume.chapter.title || (last.chapter === SINGLE_CHAPTER
                  ? t('sidebar.singleChapter') : t('format.chapter', { chapter: last.chapter }))}
              </span>
              <span className="muted">
                {t('online.resumePage', { page: formatNumber(resume.position), total: formatNumber(resume.total) })}
                {resume.panelId && last.panelNumber ? ` · ${t('format.panel', { number: formatNumber(last.panelNumber) })}` : ''}
                {' · '}{resume.view === 'compare'
                  ? t(resume.panelId && last.detail ? 'detail.title' : 'app.tabCompare')
                  : t(resume.view === 'original' ? 'app.tabOriginal' : 'app.tabPanels')}
              </span>
              <progress value={resume.position} max={resume.total} />
            </span>
            <span className="resume-arrow" aria-hidden="true">›</span>
          </button>
        )}
        <div className="welcome-actions">
          {first && (
            <button
              type="button"
              className={resume ? 'btn large' : 'btn primary large'}
              disabled={demoBusy}
              onClick={() => onOpen(first)}
            >
              {resume ? t('online.startOver') : t('app.welcome.start', {
                volume: first.volume,
                chapter: t('format.chapter', { chapter: first.chapter }),
              })}
            </button>
          )}
          <button
            type="button"
            className={`btn large ${first ? '' : 'primary'}`}
            onClick={onLoadDemo}
            disabled={demoBusy || (readOnly && !demoOpen)}
          >
            {demoBusy ? t('online.demoBusy') : t('online.demoButton')}
          </button>
          <button type="button" className="btn large" onClick={onOpenProject} disabled={demoBusy || readOnly}>
            {t('online.openProjectButton')}
          </button>
        </div>
        {demoBusy && (
          <div className="demo-progress" role="status" aria-live="polite">
            <span>
              {demoState.phase === 'download'
                ? demoPercent === null
                  ? t('online.demoDownloadingUnknown')
                  : t('online.demoDownloading', { percent: demoPercent })
                : t('online.demoImporting')}
            </span>
            {demoPercent !== null && <progress value={demoPercent} max={100} />}
            {demoState.phase === 'download' && demoPercent === null && <progress />}
            {demoState.phase === 'download' && (
              <button type="button" className="btn tiny" onClick={onCancelDemo}>
                {t('common.cancel')}
              </button>
            )}
            {demoState.phase === 'import' && demoState.total > 0 && (
              <span className="muted">
                {t('online.demoImportProgress', {
                  done: formatNumber(demoState.done),
                  total: formatNumber(demoState.total),
                })}
              </span>
            )}
          </div>
        )}
        <p className="welcome-demo-hint muted">{t(readOnly ? 'online.readOnlyOpen' : 'online.demoHint')}</p>
        {cached && <p role="status" className="pwa-ready">{t('pwa.cached')}</p>}
        {demoError && (
          <div className="banner error welcome-demo-error">
            <span>{t('online.demoFailed', { error: demoError })}</span>
            <button type="button" className="btn small" onClick={onLoadDemo} disabled={demoBusy || readOnly}>
              {t('online.demoRetry')}
            </button>
            <button
              type="button"
              className="banner-close"
              title={t('online.dismiss')}
              aria-label={t('online.dismiss')}
              onClick={onDismissDemoError}
            >
              ×
            </button>
          </div>
        )}
      </div>
      <div className="welcome-steps">
        <div>
          <b>1</b>
          <h3>{t('online.step1Title')}</h3>
          <p>{t('online.step1Desc')}</p>
        </div>
        <div>
          <b>2</b>
          <h3>{t('online.step2Title')}</h3>
          <p>{t('online.step2Desc')}</p>
        </div>
        <div>
          <b>3</b>
          <h3>{t('online.step3Title')}</h3>
          <p>{t('online.step3Desc')}</p>
        </div>
        <div>
          <b>4</b>
          <h3>{t('online.step4Title')}</h3>
          <p>{t('online.step4Desc')}</p>
        </div>
      </div>
      <p className="welcome-foot muted">{t('online.limitsBody')}</p>
    </div>
  );
}
