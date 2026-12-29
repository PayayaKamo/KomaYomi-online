import { useMemo } from 'react';
import { useCompareLayout } from '../hooks/useCompareLayout';
import { langLabel, useI18n } from '../i18n';
import { langShort, type Lang, type PageEntry } from '../types';

/** Preserve the user's order even when the current page has a different set of images. */
export function useLanguagePanes(page: PageEntry, allLangs: Lang[], langs: Lang[], preferredLang?: Lang) {
  const layout = useCompareLayout();
  const availableLangs = useMemo(() => {
    const declared = [...new Set([...Object.keys(page.files), ...(page.missing ?? [])])];
    return [...allLangs.filter((l) => declared.includes(l)), ...declared.filter((l) => !allLangs.includes(l))];
  }, [page, allLangs]);
  const activeLangs = useMemo(() => {
    const kept = langs.filter((l) => availableLangs.includes(l));
    if (kept.length) return kept;
    return availableLangs.length ? availableLangs : langs;
  }, [langs, availableLangs]);

  const focusLang = preferredLang && activeLangs.includes(preferredLang)
    ? preferredLang : activeLangs.find((lang) => page.files[lang]) ?? activeLangs[0];
  const paneLangs = useMemo(() => {
    if (!layout.tabs || activeLangs.length <= layout.columns) return activeLangs;
    const start = Math.max(0, activeLangs.indexOf(focusLang));
    return [...activeLangs.slice(start), ...activeLangs.slice(0, start)].slice(0, layout.columns);
  }, [layout.tabs, layout.columns, activeLangs, focusLang]);
  return { layout, activeLangs, availableLangs, paneLangs, focusLang };
}

export function LanguageTabs({ activeLangs, paneLangs, focusLang, onFocusLang }: {
  activeLangs: Lang[];
  paneLangs: Lang[];
  focusLang: Lang;
  onFocusLang: (lang: Lang) => void;
}) {
  const { t } = useI18n();
  if (activeLangs.length <= paneLangs.length) return null;
  return (
    <div className="compare-lang-tabs" role="tablist" aria-label={t('compare.language')}>
      {activeLangs.map((lang) => (
        <button
          key={lang}
          type="button"
          role="tab"
          aria-selected={paneLangs.includes(lang)}
          className={['lang-tab', paneLangs.includes(lang) && 'on', lang === focusLang && 'focus'].filter(Boolean).join(' ')}
          title={langLabel(lang)}
          onClick={() => onFocusLang(lang)}
        >
          {langShort(lang)}
        </button>
      ))}
    </div>
  );
}
