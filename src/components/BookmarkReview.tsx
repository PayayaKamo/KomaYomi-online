import { useEffect, useState } from 'react';
import { renderMarkdown } from '../../shared/markdown';
import { api } from '../api';
import { useI18n } from '../i18n';
import { rateBookmark, type Bookmark } from '../lib/bookmarks';
import { applyGroupOrder, sortPanels } from '../lib/geometry';
import type { Lang, PageDoc, PageEntry } from '../types';
import { ReviewArtwork } from './ReviewArtwork';

type PageData = { doc: PageDoc; page: PageEntry };
type Props = {
  queue: Bookmark[];
  doc: PageDoc | null;
  page: PageEntry | null;
  preferredLang: Lang;
  locationOf: (mark: Bookmark) => string;
  onGrade: (mark: Bookmark) => void;
  onJump: (mark: Bookmark) => void;
  onBack: () => void;
};

export function BookmarkReview({ queue, doc, page, preferredLang, locationOf, onGrade, onJump, onBack }: Props) {
  const { t, formatNumber } = useI18n();
  const [cards, setCards] = useState(queue);
  const [index, setIndex] = useState(0);
  const [missed, setMissed] = useState<Bookmark[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [lang, setLang] = useState(preferredLang);
  const mark = cards[index];

  const advance = (remembered: boolean | null) => {
    if (remembered === null) setSkipped(skipped + 1);
    else {
      const next = rateBookmark(mark, remembered);
      onGrade(next);
      if (!remembered) setMissed([...missed, next]);
    }
    setIndex(index + 1);
  };

  const back = (
    <button type="button" className="btn" onClick={onBack}>
      {t('marks.back')}
    </button>
  );
  if (!mark) {
    return (
      <>
        <div className="modal-body marks-done" role="status">
          <strong>{t('marks.done')}</strong>
          <span>
            {t('marks.score', {
              known: formatNumber(cards.length - missed.length - skipped),
              again: formatNumber(missed.length),
              skipped: formatNumber(skipped),
            })}
          </span>
        </div>
        <footer className="modal-foot">
          {back}
          {!!missed.length && (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setCards(missed);
                setIndex(0);
                setMissed([]);
                setSkipped(0);
              }}
            >
              {t('marks.retry', { n: formatNumber(missed.length) })}
            </button>
          )}
        </footer>
      </>
    );
  }
  const here =
    doc && page && doc.volume === mark.volume && doc.chapter === mark.chapter && doc.pageIndex === mark.pageIndex;
  return (
    <>
      <div className="marks-progress" aria-live="polite">
        <span>{locationOf(mark)}</span>
        <strong>
          {formatNumber(index + 1)} / {formatNumber(cards.length)}
        </strong>
        <progress value={index + 1} max={cards.length} aria-label={t('marks.review')} />
      </div>
      <ReviewCard
        key={index}
        mark={mark}
        current={here ? { doc, page } : null}
        lang={lang}
        onLangChange={setLang}
        onAdvance={advance}
        onJump={onJump}
        onBack={onBack}
      />
    </>
  );
}

/** Remount between cards so the previous answer and artwork cannot flash during a fetch. */
function ReviewCard({
  mark,
  current,
  lang,
  onLangChange,
  onAdvance,
  onJump,
  onBack,
}: {
  mark: Bookmark;
  current: PageData | null;
  lang: Lang;
  onLangChange: (lang: Lang) => void;
  onAdvance: (remembered: boolean | null) => void;
  onJump: Props['onJump'];
  onBack: Props['onBack'];
}) {
  const { t, formatNumber } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const [loaded, setLoaded] = useState<PageData | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const local = !!current;
  useEffect(() => {
    if (local) return;
    let cancelled = false;
    void api
      .page(mark.volume, mark.chapter, mark.pageIndex)
      .then((data) => {
        if (!cancelled) setLoaded(data);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [local, mark, attempt]);

  const data = current ?? loaded;
  const missing = !!data && !!mark.panelId && !data.doc.panels.some((p) => p.id === mark.panelId);
  const notes = data?.doc.notes.filter((note) => !mark.panelId || note.panelId === mark.panelId) ?? [];
  const order =
    data && revealed && !mark.panelId
      ? applyGroupOrder(sortPanels(data.doc.panels, data.doc.readingDirection), data.doc.groups)
      : [];
  const panelNumbers = new Map(order.map((panel, i) => [panel.id, i + 1]));
  return (
    <>
      <div className="modal-body marks-card">
        {mark.label && <strong>{mark.label}</strong>}
        {error || missing ? (
          <div className="marks-empty" role="alert">
            {t(missing ? 'marks.panelGone' : 'marks.readError')}
            {error && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setError(false);
                  setAttempt(attempt + 1);
                }}
              >
                {t('notes.retry')}
              </button>
            )}
          </div>
        ) : data ? (
          <>
            <ReviewArtwork
              doc={data.doc}
              page={data.page}
              panelId={mark.panelId}
              preferredLang={lang}
              onLangChange={onLangChange}
              revealed={revealed}
            />
            {!revealed ? (
              <p className="muted">{t('marks.prompt')}</p>
            ) : (
              <div className="marks-answer" aria-live="polite">
                {!notes.length && <span className="muted">{t('marks.noNotes')}</span>}
                {notes.map((note) => (
                  <article key={note.id}>
                    {!mark.panelId && (
                      <b className="marks-note-location">
                        {note.panelId && panelNumbers.has(note.panelId)
                          ? t('format.panel', { number: formatNumber(panelNumbers.get(note.panelId)!) })
                          : t('notes.pageNotes')}
                      </b>
                    )}
                    <div className="md-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(note.text) }} />
                    {note.images?.map((image) => (
                      <img key={image.id} alt={image.name} src={image.dataUrl} />
                    ))}
                    {!!note.tags?.length && <small>{note.tags.map((tag) => '#' + tag).join(' ')}</small>}
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <span role="status">{t('app.loadingPage', { page: formatNumber(mark.pageIndex + 1) })}</span>
        )}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn tiny" onClick={onBack}>
          {t('marks.back')}
        </button>
        <button
          type="button"
          className="btn tiny"
          onClick={() => onJump(missing ? { ...mark, panelId: null, panelNo: null } : mark)}
        >
          {t('marks.jump')}
        </button>
        <span className="spacer" />
        {error || missing ? (
          <button type="button" className="btn" onClick={() => onAdvance(null)}>
            {t('marks.skip')}
          </button>
        ) : revealed ? (
          <>
            <button type="button" className="btn" onClick={() => onAdvance(false)}>
              {t('marks.again')}
            </button>
            <button type="button" className="btn primary" onClick={() => onAdvance(true)}>
              {t('marks.known')}
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" disabled={!data} onClick={() => setRevealed(true)}>
            {t('marks.reveal')}
          </button>
        )}
      </footer>
    </>
  );
}
