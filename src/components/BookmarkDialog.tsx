import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { bookmarkKey, DAY_MS, resolveBookmark, reviewDay, type Bookmark } from '../lib/bookmarks';
import { SINGLE_CHAPTER, type Lang, type Library, type PageDoc, type PageEntry } from '../types';
import { BookmarkReview } from './BookmarkReview';
import './BookmarkDialog.css';

export function BookmarkIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinejoin="round"
    >
      <path d="M5 4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-7-5-7 5z" />
    </svg>
  );
}

function describe(library: Library, mark: Bookmark, { t, formatNumber }: ReturnType<typeof useI18n>) {
  const { volume, chapter, page, pageNumber } = resolveBookmark(library, mark);
  const title = volume?.title || mark.volume;
  const chapterName =
    chapter?.title || (mark.chapter === SINGLE_CHAPTER ? '' : t('format.chapter', { chapter: mark.chapter }));
  const where = mark.panelNo
    ? t('notes.jumpWithPanel', { page: formatNumber(pageNumber), panel: formatNumber(mark.panelNo) })
    : t('notes.jumpWholePage', { page: formatNumber(pageNumber) });
  const location = [title, chapterName, where].filter(Boolean).join(' · ');
  return { mark, page, location, key: bookmarkKey(mark) };
}

type Props = {
  library: Library;
  marks: Bookmark[];
  pageMark: Bookmark | null;
  panelMark: Bookmark | null;
  doc: PageDoc | null;
  page: PageEntry | null;
  preferredLang: Lang;
  temporary: boolean;
  onToggle: (mark: Bookmark) => void;
  onUpdate: (mark: Bookmark) => void;
  onJump: (mark: Bookmark) => void;
  onClose: () => void;
};

export function BookmarkDialog({
  library,
  marks,
  pageMark,
  panelMark,
  doc,
  page,
  preferredLang,
  temporary,
  onToggle,
  onUpdate,
  onJump,
  onClose,
}: Props) {
  const i18n = useI18n();
  const { locale, t, formatNumber } = i18n;
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  // Freeze the matching set for a round. Grading changes the due filter as we go.
  const [round, setRound] = useState<Bookmark[] | null>(null);
  const today = reviewDay();
  const dueDate = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }), [locale]);
  const rows = useMemo(() => marks.map((mark) => describe(library, mark, i18n)), [marks, library, i18n]);
  const term = marks.length ? query.trim().toLowerCase() : '';
  const results = rows.filter(({ mark, location }) =>
    [mark.label, location, mark.volume, mark.chapter].some((value) => value.toLowerCase().includes(term)),
  );
  const available = results.filter((row) => row.page).map((row) => row.mark);
  const due = available.filter((m) => m.due <= today);

  // The reader and panel detail register their own shortcuts. Keep focus in this dialog.
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function dismiss() {
    if (round) setRound(null);
    else if (editing) setEditing(null);
    else onClose();
  }

  function addButton(mark: Bookmark) {
    const saved = rows.some((row) => row.key === bookmarkKey(mark));
    return (
      <button type="button" className="btn" disabled={saved} onClick={() => onToggle(mark)}>
        <BookmarkIcon filled={saved} />
        {mark.panelNo
          ? saved
            ? t('marks.panelSaved')
            : t('marks.addPanel', { n: formatNumber(mark.panelNo) })
          : t(saved ? 'marks.pageSaved' : 'marks.addPage')}
      </button>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="modal-backdrop marks-backdrop"
      aria-labelledby="marks-heading"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        // A focused search field would otherwise consume Escape before the native cancel event.
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          dismiss();
        }
      }}
    >
      <section className={`modal marks-modal${round ? ' reviewing' : ''}`}>
        <header className="modal-head">
          <div>
            <h2 id="marks-heading">
              <BookmarkIcon filled />
              {t(round ? 'marks.review' : 'marks.title')}
            </h2>
            {(!round || temporary) && (
              <p role="status" className={temporary ? 'marks-warning' : ''}>
                {t(temporary ? 'marks.temporary' : 'marks.local')}
              </p>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        {round ? (
          <BookmarkReview
            queue={round}
            doc={doc}
            page={page}
            preferredLang={preferredLang}
            locationOf={(mark) => describe(library, mark, i18n).location}
            onGrade={onUpdate}
            onJump={onJump}
            onBack={() => setRound(null)}
          />
        ) : (
          <>
            <div className="marks-tools">
              {pageMark && (
                <div className="marks-actions">
                  {addButton(pageMark)}
                  {panelMark && addButton(panelMark)}
                </div>
              )}
              {marks.length > 0 && (
                <input
                  type="search"
                  value={query}
                  placeholder={t('marks.search')}
                  aria-label={t('marks.search')}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setEditing(null);
                  }}
                />
              )}
            </div>
            <div className="modal-body marks-list">
              {!results.length && (
                <div className="marks-empty">
                  <BookmarkIcon />
                  {t(marks.length ? 'marks.noResults' : 'marks.empty')}
                </div>
              )}
              {results.map(({ mark, key, location, page: source }) => {
                const raw = source && (source.files[preferredLang] || Object.values(source.files).find(Boolean));
                const name = mark.label || location;
                if (editing === key)
                  return (
                    <form
                      className="marks-row"
                      key={key}
                      onSubmit={(event) => {
                        event.preventDefault();
                        const label = String(new FormData(event.currentTarget).get('label') ?? '').trim();
                        onUpdate({ ...mark, label });
                        setEditing(null);
                      }}
                    >
                      <input
                        autoFocus
                        type="text"
                        name="label"
                        aria-label={t('marks.name')}
                        maxLength={100}
                        defaultValue={mark.label}
                        placeholder={location}
                      />
                      <button type="submit" className="btn primary tiny">
                        {t('common.save')}
                      </button>
                      <button type="button" className="btn tiny" onClick={() => setEditing(null)}>
                        {t('common.cancel')}
                      </button>
                    </form>
                  );
                return (
                  <div className="marks-row" key={key}>
                    <button
                      type="button"
                      className="marks-target"
                      disabled={!source}
                      onClick={() => onJump(mark)}
                      title={source ? location : t('marks.unavailable')}
                    >
                      {raw && <img src={raw} loading="lazy" decoding="async" alt="" />}
                      <span>
                        <strong>{name}</strong>
                        {mark.label && <span>{location}</span>}
                        {!source ? (
                          <small className="marks-warning">{t('marks.unavailable')}</small>
                        ) : (
                          <small className={mark.due <= today ? 'marks-due' : ''}>
                            {mark.due > today
                              ? dueDate.format(mark.due * DAY_MS)
                              : t(mark.due ? 'marks.due' : 'marks.new')}
                          </small>
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => setEditing(key)}
                      aria-label={t('common.edit') + ' · ' + name}
                    >
                      {t('common.edit')}
                    </button>
                    <button
                      type="button"
                      className="btn tiny"
                      onClick={() => {
                        if (marks.length === 1) setQuery('');
                        onToggle(mark);
                      }}
                      aria-label={t('common.delete') + ' · ' + name}
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                );
              })}
            </div>
            {marks.length > 0 && (
              <footer className="modal-foot">
                <button type="button" className="btn" disabled={!available.length} onClick={() => setRound(available)}>
                  {t('marks.reviewAll', { n: formatNumber(available.length) })}
                </button>
                <button type="button" className="btn primary" disabled={!due.length} onClick={() => setRound(due)}>
                  {t('marks.reviewDue', { n: formatNumber(due.length) })}
                </button>
              </footer>
            )}
          </>
        )}
      </section>
    </dialog>
  );
}
