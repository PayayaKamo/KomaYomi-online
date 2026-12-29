import { useState } from 'react';
import { langLabel, useI18n } from '../i18n';
import { DEFAULT_OFFSET, langShort, type Lang, type PageDoc, type PageEntry, type Panel } from '../types';
import { CropLayer } from './CropLayer';
import './ReviewArtwork.css';

const fullPage = { x: 0, y: 0, w: 1, h: 1 };

function Edition({ doc, panel, lang, url }: { doc: PageDoc; panel?: Panel; lang: Lang; url: string }) {
  const { t, formatNumber } = useI18n();
  const [imageRatio, setImageRatio] = useState<number | null>(null);
  const rect = panel?.rect ?? fullPage;
  const aspect = ((imageRatio || 1) * rect.w) / rect.h;
  // Match CompareTab's stacked offsets. Whole-page bookmarks keep the entire original visible.
  const base = (panel && doc.offsets[lang]) ?? DEFAULT_OFFSET;
  const extra = (panel && doc.panelOffsets?.[panel.id]?.[lang]) ?? DEFAULT_OFFSET;
  const page = formatNumber(doc.pageIndex + 1);

  return (
    <div className="review-artwork-stage">
      {imageRatio === null && <span className="muted">{t('app.loadingPage', { page })}</span>}
      {imageRatio === 0 ? (
        <span className="muted">{t('compare.missingLangImage', { lang: langLabel(lang) })}</span>
      ) : (
        <div
          className="review-artwork-crop"
          role="img"
          aria-label={`${langLabel(lang)} · ${t('format.page', { page })}`}
          style={{
            width: `min(100%, ${aspect * 100}cqh)`,
            aspectRatio: aspect,
            visibility: imageRatio ? 'visible' : 'hidden',
          }}
          onLoadCapture={({ target }) => {
            if (target instanceof HTMLImageElement) setImageRatio(target.naturalWidth / target.naturalHeight);
          }}
          onErrorCapture={() => setImageRatio(0)}
        >
          <CropLayer
            url={url}
            rect={rect}
            offset={{ x: base.x + extra.x, y: base.y + extra.y, scale: base.scale * extra.scale }}
            opacity={1}
            blend={false}
          />
        </div>
      )}
    </div>
  );
}

export function ReviewArtwork({
  doc,
  page,
  panelId,
  preferredLang,
  onLangChange,
  revealed,
}: {
  doc: PageDoc;
  page: PageEntry;
  panelId: string | null;
  preferredLang: Lang;
  onLangChange: (lang: Lang) => void;
  revealed: boolean;
}) {
  const { t } = useI18n();
  const [sideBySide, setSideBySide] = useState(false);
  const panel = doc.panels.find((item) => item.id === panelId);
  const languages = Object.keys(page.files).filter((lang) => page.files[lang]);
  const selected = languages.includes(preferredLang) ? preferredLang : languages[0];
  const comparing = revealed && sideBySide && languages.length > 1;

  if (!selected || (panelId !== null && !panel)) {
    return <div className="review-artwork muted">{t('export.noImage')}</div>;
  }

  return (
    <div className="review-artwork">
      <div className="review-artwork-editions">
        {(comparing ? languages : [selected]).map((lang) => (
          <figure key={lang}>
            <Edition key={page.files[lang]} doc={doc} panel={panel} lang={lang} url={page.files[lang]!} />
            {comparing && <figcaption>{langLabel(lang)}</figcaption>}
          </figure>
        ))}
      </div>
      <div className="review-artwork-controls" role="group" aria-label={t('compare.language')}>
        {languages.map((lang) => (
          <button
            key={lang}
            type="button"
            className={`btn tiny${!comparing && selected === lang ? ' on' : ''}`}
            title={langLabel(lang)}
            aria-label={langLabel(lang)}
            aria-pressed={!comparing && selected === lang}
            onClick={() => {
              setSideBySide(false);
              onLangChange(lang);
            }}
          >
            {langShort(lang)}
          </button>
        ))}
        {revealed && languages.length > 1 && (
          <button
            type="button"
            className={`btn tiny${comparing ? ' on' : ''}`}
            aria-pressed={comparing}
            onClick={() => setSideBySide(!sideBySide)}
          >
            {t('compare.sideBySide')}
          </button>
        )}
      </div>
    </div>
  );
}
