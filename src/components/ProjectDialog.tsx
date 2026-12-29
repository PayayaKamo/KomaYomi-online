import { useEffect, useRef, useState } from 'react';
import type { Library } from '../types';
import { formatBytes, formatNumber, useI18n } from '../i18n';
import {
  attachMissingImages,
  buildProjectArchive,
  downloadBlob,
  getWorkspaceSummary,
  MissingImagesError,
} from '../static/projectStore';
import { openProject } from '../api';
import type { ProjectMeta } from '../static/db';

type Tab = 'open' | 'save';
type Props = {
  initialTab: Tab;
  onClose: () => void;
  onImported: (library: Library, meta: ProjectMeta) => void;
  onRelinked: (library: Library) => void;
  onBeforeTransfer: () => Promise<boolean>;
  pageError: string | null;
  readOnly: boolean;
};

type Summary = NonNullable<Awaited<ReturnType<typeof getWorkspaceSummary>>>;
type ProjectInfo = Pick<Summary, 'meta' | 'pages' | 'images' | 'missingImages'>;
const directoryProps = { webkitdirectory: '', directory: '' } as Record<string, string>;
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

export function ProjectDialog({
  initialTab, onClose, onImported, onRelinked, onBeforeTransfer, pageError, readOnly,
}: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [file, setFile] = useState<File | null>(null);
  const [folderFiles, setFolderFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<'import' | 'save' | 'relink' | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Undefined means the replacement check hasn't completed yet. Null means an empty browser.
  const [project, setProject] = useState<ProjectInfo | null>();
  const [packaged, setPackaged] = useState(true);
  const [name, setName] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const relinkInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let alive = true;
    void getWorkspaceSummary().then((summary) => {
      if (!alive) return;
      setProject(summary);
      if (summary) {
        setName(summary.meta.projectName);
        setPackaged(!summary.missingImages);
      }
    }).catch((err) => {
      if (alive) setError(message(err));
    });
    return () => {
      alive = false;
      el.close();
    };
  }, []);

  const resetMessages = () => {
    setError(null);
    setNotice(null);
  };

  const runImport = async () => {
    if (!file || busy || project === undefined || readOnly) return;
    if (project && !window.confirm(t('online.replaceWarning'))) return;
    setBusy('import');
    resetMessages();
    try {
      if (!(await onBeforeTransfer())) return;
      const result = await openProject(file, {
        imageFiles: folderFiles,
        onProgress: (_phase, done, total) => setProgress({ done, total }),
      });
      onImported(result.library, result.meta);
      if (!result.missingImages && !result.warnings.length) {
        onClose();
        return;
      }
      const { meta, pages, images, missingImages } = result;
      setProject({ meta, pages, images, missingImages });
      setName(meta.projectName);
      setPackaged(!missingImages);
      setFile(null);
      setFolderFiles([]);
      if (result.warnings.length) setNotice(result.warnings.join('\n'));
    } catch (err) {
      setError(t('online.importFailed', { error: message(err) }));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const relink = async (files: File[]) => {
    if (!files.length || !project?.missingImages || readOnly || busy) return;
    setBusy('relink');
    resetMessages();
    try {
      const { library, added, missingImages } = await attachMissingImages(files);
      setProject({ ...project, images: project.images + added, missingImages });
      setPackaged(!missingImages);
      if (added) {
        onRelinked(library);
        setNotice(t('online.relinked', { count: formatNumber(added) }));
      } else {
        setError(t('online.noMatches'));
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  };

  const runExport = async () => {
    if (busy || !project || readOnly) return;
    setBusy('save');
    resetMessages();
    try {
      if (!(await onBeforeTransfer())) return;
      const archive = await buildProjectArchive({
        name: name.trim() || undefined,
        storageMode: packaged ? 'packaged' : 'reference',
        onProgress: (_phase, done, total) => {
          if (done % 8 === 0 || done === total) setProgress({ done, total });
        },
      });
      downloadBlob(archive.blob, archive.name);
      setNotice(t('online.saved', { name: archive.name }));
    } catch (err) {
      if (err instanceof MissingImagesError) {
        setProject({ ...project, missingImages: err.missingImages });
        setPackaged(false);
      } else {
        setError(t('online.saveFailed', { error: message(err) }));
      }
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const selectTab = (next: Tab) => {
    if (next === tab) return;
    resetMessages();
    setTab(next);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="project-title"
      className="modal-backdrop project-dialog"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && ['s', 'o'].includes(e.key.toLowerCase())) e.preventDefault();
      }}
    >
      <div className="modal project-modal" aria-busy={!!busy}>
        <header className="modal-head">
          <div>
            <h2 id="project-title">{t('project.title')}</h2>
            <p>{t('online.dataNote')}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={!!busy} aria-label={t('common.close')}>
            ×
          </button>
        </header>

        <div className="modal-body">
          {!readOnly && (
            <div className="seg" role="group" aria-label={t('project.title')}>
              <button type="button" className={tab === 'open' ? 'on' : ''} aria-pressed={tab === 'open'}
                disabled={!!busy} onClick={() => selectTab('open')}>
                {t('online.openTitle')}
              </button>
              <button type="button" className={tab === 'save' ? 'on' : ''} aria-pressed={tab === 'save'}
                disabled={!!busy || !project} onClick={() => selectTab('save')}>
                {t('online.saveTitle')}
              </button>
            </div>
          )}

          {project && (
            <section className="project-current" aria-live="polite">
              <strong>{t('online.currentProject', { name: project.meta.projectName })}</strong>
              <span className="muted">{t('online.projectStats', {
                pages: formatNumber(project.pages), images: formatNumber(project.images),
              })}</span>
              {project.missingImages > 0 && (
                <div className="project-missing">
                  <p>{readOnly
                    ? t('online.readOnlyMissing', { count: formatNumber(project.missingImages) })
                    : t('online.missingImages', { count: formatNumber(project.missingImages) })}</p>
                  {!readOnly && (
                    <>
                      <input type="file" multiple hidden {...directoryProps} ref={relinkInput}
                        onChange={(e) => {
                          void relink(Array.from(e.target.files ?? []));
                          e.target.value = '';
                        }} />
                      <button type="button" className="btn" disabled={!!busy} onClick={() => relinkInput.current?.click()}>
                        {busy === 'relink' ? t('online.relinking') : t('online.relink')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </section>
          )}
          {(error || pageError) && <div className="banner error" role="alert">{error || pageError}</div>}
          {notice && <div className="banner info" role="status">{notice}</div>}

          {readOnly ? <p className="muted">{t('online.readOnlyOpen')}</p> : tab === 'open' ? (
            <section className="project-section">
              <p className="muted">{t('online.openHint')}</p>
              <div className="project-actions">
                <input type="file" accept=".mnproj,.zip,application/zip" hidden ref={fileInput}
                  onChange={(e) => {
                    const picked = e.target.files?.[0];
                    if (picked) {
                      setFile(picked);
                      resetMessages();
                    }
                    e.target.value = '';
                  }} />
                <button type="button" className="btn" disabled={!!busy} onClick={() => fileInput.current?.click()}>
                  {t('online.chooseFile')}
                </button>
                <input type="file" multiple hidden {...directoryProps} ref={folderInput}
                  onChange={(e) => {
                    setFolderFiles(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }} />
                <button type="button" className="btn" disabled={!!busy} onClick={() => folderInput.current?.click()}>
                  {t('online.chooseFolder')}
                </button>
              </div>
              {file && <p>{file.name} · {formatBytes(file.size)}</p>}
              {folderFiles.length > 0 && (
                <div className="project-actions">
                  <span className="muted">{t('online.folderChosen', { count: formatNumber(folderFiles.length) })}</span>
                  <button type="button" className="btn tiny" disabled={!!busy} onClick={() => setFolderFiles([])}>
                    {t('online.detachFolder')}
                  </button>
                </div>
              )}
              {progress && <progress aria-label={t('online.importing')} value={progress.done} max={progress.total || 1} />}
            </section>
          ) : project ? (
            <section className="project-section">
              <label className="field">
                <span>{t('online.projectName')}</span>
                <input type="text" value={name} disabled={!!busy} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="check">
                <input type="checkbox" checked={packaged} disabled={!!busy || !!project.missingImages}
                  onChange={(e) => setPackaged(e.target.checked)} />
                {t('online.packaged')}
              </label>
              <p className="muted">{t('online.saveHint')}</p>
              {progress && <progress aria-label={t('online.saving')} value={progress.done} max={progress.total || 1} />}
            </section>
          ) : project === null && <p>{t('online.noProject')}</p>}
        </div>

        <footer className="modal-foot">
          <button type="button" className="btn" disabled={!!busy} onClick={onClose}>{t('common.close')}</button>
          {readOnly ? null : tab === 'open' ? (
            <button type="button" className="btn primary" disabled={!file || !!busy || project === undefined}
              onClick={() => void runImport()}>
              {busy === 'import' ? t('online.importing') : t('online.open')}
            </button>
          ) : (
            <button type="button" className="btn primary" disabled={!!busy || !project} onClick={() => void runExport()}>
              {busy === 'save' ? t('online.saving') : t('online.download')}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}
