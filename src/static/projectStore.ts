import { strToU8, unzip, zipSync, type Zippable } from 'fflate';
import type {
  PageDoc, Lang, Library, PageEntry, ReadingDirection, VolumeEntry, VolumeOverride, PageKind,
} from '../../shared/types.ts';
import { PAGE_KINDS } from '../../shared/types.ts';
import { CURRENT_SCHEMA_VERSION, prepareExchange, readReadingDirection, validateExchange } from '../../shared/format.ts';
import {
  addWorkspaceImages,
  allImages,
  allPageDocs,
  assertSameWorkspace,
  getPage,
  kvGet,
  kvSet,
  putPage,
  replaceWorkspace,
  WorkspaceChangedError,
  type ImageRecord,
  type ProjectMeta,
} from './db.ts';

const ALL_LANGS: Lang[] = ['ja', 'zh', 'en'];

/** Keys used in the IndexedDB `kv` store. */
const KEY_PROJECT = 'project';
const KEY_LANG_ORDER = 'langOrder';
const KEY_LIBRARY = 'library-cache';
const KEY_DESKTOP_FILES = 'desktop-files';

export type LibraryConfig = {
  volumes?: Record<string, VolumeOverride>;
  langOrder?: Lang[];
  noteTypes?: Library['noteTypes'];
};

type ManifestImage = {
  volume: string;
  chapter: string;
  pageIndex: number;
  lang: string;
  name: string;
  sha1?: string;
  size?: number;
  path?: string;
  asset?: string;
};

type ManifestInventoryVolume = {
  volume: string;
  languages?: string[];
  langDirs?: Record<string, string>;
  chapters?: { chapter: string; pages?: number; images?: number }[];
};

export type ProjectManifest = {
  schemaVersion: number;
  storageMode: 'reference' | 'packaged';
  name?: string;
  createdAt?: string;
  updatedAt?: string;
  appVersion?: string;
  language?: { volumes?: Record<string, Record<string, string>>; resolved?: Record<string, Record<string, string>> };
  inventory: { volumes: ManifestInventoryVolume[]; images: ManifestImage[]; pageCount?: number };
  notes?: { pages?: number; noteCount?: number; annotationCount?: number; text?: string };
};

/** Older workspaces contain only a library. Keep the original manifest even for unattached files. */
type StoredLibrary = {
  library: Library;
  manifest?: ProjectManifest;
  config?: Record<string, unknown>;
};

export type ImportProgress = (phase: 'read' | 'pages' | 'images', done: number, total: number) => void;

export type ImportResult = {
  meta: ProjectMeta;
  library: Library;
  warnings: string[];
  pages: number;
  images: number;
  missingImages: number;
};

export type ImportOptions = {
  /** Extra image files picked from disk, used to fill in reference-mode projects. */
  imageFiles?: File[];
  onProgress?: ImportProgress;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizePath = (value: string) => value.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();

const extOf = (name: string) => {
  const match = name.match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toLowerCase() : 'bin';
};

const mimeOf = (name: string) => {
  switch (extOf(name)) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
};

export function naturalCompare(a: string, b: string): number {
  const re = /(\d+)|(\D+)/g;
  const ax = a.match(re) ?? [];
  const bx = b.match(re) ?? [];
  const len = Math.min(ax.length, bx.length);
  for (let i = 0; i < len; i += 1) {
    const av = ax[i];
    const bv = bx[i];
    const an = /^\d+$/.test(av);
    const bn = /^\d+$/.test(bv);
    if (an && bn) {
      const d = parseInt(av, 10) - parseInt(bv, 10);
      if (d !== 0) return d;
    } else if (av !== bv) {
      return av.localeCompare(bv, 'zh-Hans-CN');
    }
  }
  return ax.length - bx.length;
}

export function normalizeLangOrder(value: Lang[] | undefined, discovered: readonly Lang[] = ALL_LANGS): Lang[] {
  const known = new Set(discovered);
  const out: Lang[] = [];
  for (const lang of value ?? []) {
    if (typeof lang === 'string' && known.has(lang) && !out.includes(lang)) out.push(lang);
  }
  for (const lang of discovered) if (!out.includes(lang)) out.push(lang);
  return out;
}

export type PageKeyParts = { volume: string; chapter: string; pageIndex: number };

export function parsePageKey(key: string): PageKeyParts | null {
  const parts = key.split('/');
  if (parts.length < 3) return null;
  const pageIndex = Number(parts[parts.length - 1]);
  if (!Number.isFinite(pageIndex)) return null;
  return {
    volume: parts.slice(0, -2).join('/'),
    chapter: parts[parts.length - 2],
    pageIndex,
  };
}

export function pageKey(volume: string, chapter: string, pageIndex: number): string {
  return `${volume}/${chapter}/${pageIndex}`;
}

/* ------------------------------------------------------------------ */
/* Object URLs                                                          */
/* ------------------------------------------------------------------ */

let urlCache = new Map<string, string>();

function imageKey(entry: { volume: string; chapter: string; pageIndex: number; lang: string }): string {
  return `${entry.volume}/${entry.chapter}/${entry.pageIndex}/${entry.lang}`;
}

function revokeUrls(urls: Map<string, string>): void {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}

export function releaseImageUrls(): void {
  cachedLibrary = null;
  revokeUrls(urlCache);
}

/* ------------------------------------------------------------------ */
/* Workspace state                                                      */
/* ------------------------------------------------------------------ */

let cachedMeta: ProjectMeta | null | undefined;
let cachedLibrary: Library | null = null;

export async function readMeta(): Promise<ProjectMeta | null> {
  if (cachedMeta !== undefined) return cachedMeta;
  const meta = await kvGet<ProjectMeta>(KEY_PROJECT);
  if (cachedMeta === undefined) cachedMeta = meta ?? null;
  return cachedMeta;
}

/** Only the inventory is persisted. Resolve URLs and annotation badges identically on import and reload. */
function hydrateLibrary(
  inventory: Library,
  records: ImageRecord[],
  docs: Iterable<PageDoc>,
  urls: Map<string, string>,
): Library {
  const panels = new Map<string, number>();
  for (const doc of docs) panels.set(pageKey(doc.volume, doc.chapter, doc.pageIndex), doc.panels?.length ?? 0);
  const byKey = new Map(records.map((record) => [record.key, record]));
  const volumes = inventory.volumes.map((volume) => ({
    ...volume,
    chapters: volume.chapters.map((chapter) => ({
      ...chapter,
      pages: chapter.pages.map((page) => {
        const key = pageKey(volume.id, chapter.chapter, page.index);
        const files: PageEntry['files'] = {};
        const filenames = { ...page.filenames };
        const warnings: string[] = [];
        for (const lang of volume.languages) {
          const record = byKey.get(`${key}/${lang}`);
          if (!record) {
            if (filenames[lang]) warnings.push(`Page ${page.index + 1} has no image for language "${lang}".`);
            continue;
          }
          const url = urls.get(record.key) ?? URL.createObjectURL(record.blob);
          urls.set(record.key, url);
          files[lang] = url;
          filenames[lang] = record.name;
        }
        return {
          ...page, files, filenames, warnings,
          missing: Object.keys(filenames).filter((lang) => !files[lang]),
          annotated: panels.has(key), panelCount: panels.get(key) ?? 0,
        };
      }),
    })),
  }));
  return { ...inventory, volumes };
}

export async function loadLibrary(): Promise<Library | null> {
  if (cachedLibrary) return cachedLibrary;
  const meta = await readMeta();
  if (!meta) return null;
  const [raw, records, docs, preferred] = await Promise.all([
    kvGet<StoredLibrary>(KEY_LIBRARY),
    allImages(),
    allPageDocs<PageDoc>(meta),
    kvGet<Lang[]>(KEY_LANG_ORDER),
  ]);
  if (meta !== cachedMeta) return loadLibrary();
  if (!raw) return null;
  const langOrder = normalizeLangOrder(preferred ?? raw.library.langOrder, raw.library.languages);
  const config = configData(raw.config ?? {});
  const volumes = raw.library.volumes.map((volume) => ({
    ...volume,
    hiddenChapters: hiddenChapters(config.volumes?.[volume.id]),
  }));
  cachedLibrary = hydrateLibrary({ ...raw.library, volumes, root: meta.projectName, langOrder }, records, docs, urlCache);
  return cachedLibrary;
}

export function invalidateWorkspace(): void {
  cachedMeta = undefined;
  releaseImageUrls();
}

export async function getWorkspaceSummary(): Promise<{
  meta: ProjectMeta;
  volumes: number;
  chapters: number;
  pages: number;
  images: number;
  missingImages: number;
  annotated: number;
} | null> {
  const meta = await readMeta();
  if (!meta) return null;
  const library = await loadLibrary();
  if (!library) return null;
  const chapters = library.volumes.flatMap((volume) => volume.chapters);
  const pages = chapters.flatMap((chapter) => chapter.pages);
  let images = 0;
  let missingImages = 0;
  for (const page of pages) {
    images += Object.keys(page.files).length;
    missingImages += Object.keys(page.filenames).filter((lang) => !page.files[lang]).length;
  }
  return {
    meta,
    volumes: library.volumes.length,
    chapters: chapters.length,
    pages: pages.length,
    images,
    missingImages,
    annotated: pages.filter((page) => page.annotated).length,
  };
}

/* ------------------------------------------------------------------ */
/* Library configuration                                                */
/* ------------------------------------------------------------------ */

export async function saveLangOrder(langOrder: Lang[]): Promise<void> {
  await kvSet(KEY_LANG_ORDER, langOrder, await readMeta());
  if (cachedLibrary) cachedLibrary = { ...cachedLibrary, langOrder };
}

/* ------------------------------------------------------------------ */
/* Page documents                                                       */
/* ------------------------------------------------------------------ */

export function createDefaultDoc(
  volume: string,
  chapter: string,
  pageIndex: number,
  direction: ReadingDirection = 'rtl',
): PageDoc {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION.page,
    volume,
    chapter,
    pageIndex,
    panels: [],
    notes: [],
    offsets: {},
    alignMode: 'page',
    panelOffsets: {},
    readingDirection: direction,
    updatedAt: new Date().toISOString(),
  };
}

export async function readPageDoc(parts: PageKeyParts): Promise<PageDoc | undefined> {
  const expected = await readMeta();
  const doc = await getPage<PageDoc>(pageKey(parts.volume, parts.chapter, parts.pageIndex));
  assertSameWorkspace(expected, await kvGet<ProjectMeta>(KEY_PROJECT));
  return doc;
}

export async function writePageDoc(doc: PageDoc): Promise<void> {
  const meta = await readMeta();
  if (!meta) throw new WorkspaceChangedError();
  await putPage(pageKey(doc.volume, doc.chapter, doc.pageIndex), doc, meta);
  if (cachedLibrary) {
    for (const volume of cachedLibrary.volumes) {
      if (volume.id !== doc.volume) continue;
      for (const chapter of volume.chapters) {
        if (chapter.chapter !== doc.chapter) continue;
        for (const page of chapter.pages) {
          if (page.index === doc.pageIndex) {
            page.annotated = true;
            page.panelCount = doc.panels.length;
          }
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Import                                                               */
/* ------------------------------------------------------------------ */

function normalizeManifest(raw: unknown): ProjectManifest {
  if (!isRecord(raw)) throw new Error('manifest.json is missing or not a JSON object.');
  const inventory = isRecord(raw.inventory) ? raw.inventory : {};
  if (![raw.images, inventory.volumes, inventory.images].some(Array.isArray)) {
    throw new Error('manifest.json has no inventory. This is not a KomaYomi project.');
  }
  const manifest = prepareExchange('mnproj', raw, { strict: false }).value as unknown as ProjectManifest;
  manifest.language = { volumes: {}, resolved: {}, ...manifest.language };
  manifest.inventory.volumes ??= [];
  manifest.inventory.images ??= [];
  for (const volume of manifest.inventory.volumes) volume.chapters ??= [];
  const check = validateExchange('mnproj', manifest);
  if (!check.ok) throw new Error(`Invalid manifest.json: ${check.errors.slice(0, 5).join(', ')}`);
  const keys = new Set<string>();
  for (const image of manifest.inventory.images) {
    const key = imageKey(image);
    if (keys.has(key)) throw new Error(`Duplicate project image: ${key}`);
    keys.add(key);
  }
  return manifest;
}

function readConfig(files: Record<string, Uint8Array>): Record<string, unknown> {
  const entry = files['config/library.json'];
  if (!entry) return {};
  const parsed: unknown = JSON.parse(new TextDecoder().decode(entry));
  if (!isRecord(parsed)) throw new Error('config/library.json is not a JSON object.');
  return parsed;
}

function configData(config: Record<string, unknown>): LibraryConfig {
  return (isRecord(config.data) ? config.data : config) as LibraryConfig;
}

/** The online edition does not edit desktop templates, presets or page history. */
function desktopFiles(files: Record<string, Uint8Array>, warnings: string[]): Record<string, Uint8Array> {
  const preserved: Record<string, Uint8Array> = {};
  for (const [name, bytes] of Object.entries(files)) {
    if (!/^(templates|presets|history)\/.+\.json$/.test(name)) continue;
    if (name.split('/').some((part) => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) continue;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (isRecord(parsed) || Array.isArray(parsed)) preserved[name] = bytes;
    } catch {
      warnings.push(`Skipped invalid JSON: ${name}`);
    }
  }
  return preserved;
}

function referencePath(image: ManifestImage, dir?: string): string {
  return image.path || `raw/${image.volume}/${dir || image.lang}/${image.chapter}/${image.name}`;
}

/** Allow picking a parent or a subfolder, but never select the first of several equally good matches. */
function imagePicker(manifest: ProjectManifest, files: File[]) {
  const groups = new Map<string, { files: File[]; images: ManifestImage[] }>();
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (!groups.has(name)) groups.set(name, { files: [], images: [] });
    groups.get(name)!.files.push(file);
  }
  const groupFor = (image: ManifestImage) => {
    const filename = image.path && normalizePath(image.path).split('/').pop();
    return groups.get(filename || image.name.toLowerCase());
  };
  for (const image of manifest.inventory.images) groupFor(image)?.images.push(image);

  function score(image: ManifestImage, file: File): number {
    if (image.size && image.size !== file.size) return 0;
    const dir = manifest.language?.resolved?.[image.volume]?.[image.lang];
    const wanted = normalizePath(referencePath(image, dir)).split('/');
    const path = normalizePath(file.webkitRelativePath || file.name).split('/');
    let depth = 0;
    while (depth < path.length && depth < wanted.length && path.at(-1 - depth) === wanted.at(-1 - depth)) depth++;
    return depth;
  }

  const hashes = new Map<File, string>();
  return async (image: ManifestImage): Promise<File | undefined> => {
    const group = groupFor(image);
    if (!group) return;
    const candidates = group.files
      .map((file) => ({ file, rank: score(image, file) }))
      .filter(({ rank }) => rank > 0)
      .sort((a, b) => b.rank - a.rank);
    if (image.sha1 && /^[a-f\d]{40}$/i.test(image.sha1) && globalThis.crypto?.subtle) {
      for (const { file } of candidates) {
        if (!hashes.has(file)) {
          const bytes = await crypto.subtle.digest('SHA-1', await file.arrayBuffer());
          hashes.set(file, Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join(''));
        }
        if (hashes.get(file) === image.sha1.toLowerCase()) return file;
      }
      return;
    }
    const match = candidates[0];
    if (!match || candidates[1]?.rank === match.rank) return;
    // A single picked 01.jpg is still ambiguous if multiple pages/languages expect 01.jpg.
    if (group.images.some((other) => other !== image && score(other, match.file) >= match.rank)) return;
    return match.file;
  };
}

function imageRecord(image: ManifestImage, blob: Blob): ImageRecord {
  const { volume, chapter, pageIndex, lang, name } = image;
  const mime = blob.type || mimeOf(name);
  return {
    key: imageKey(image),
    volume,
    chapter,
    pageIndex,
    lang,
    name,
    mime,
    size: blob.size,
    blob: blob.type === mime ? blob : blob.slice(0, blob.size, mime),
  };
}

export async function importProjectFile(file: File, options: ImportOptions = {}): Promise<ImportResult> {
  const previous = await readMeta();
  const progress = options.onProgress ?? (() => undefined);
  progress('read', 0, 1);
  const buffer = new Uint8Array(await file.arrayBuffer());
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(buffer, (error, data) => (error ? reject(new Error(`Could not read the project archive: ${error.message}`)) : resolve(data)));
  });
  const manifestEntry = files['manifest.json'];
  if (!manifestEntry) throw new Error('manifest.json is missing. This file is not a KomaYomi project (.mnproj).');
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(new TextDecoder().decode(manifestEntry));
  } catch {
    throw new Error('manifest.json is not valid JSON.');
  }
  const manifest = normalizeManifest(manifestRaw);
  const config = readConfig(files);
  const warnings: string[] = [];
  const desktop = desktopFiles(files, warnings);

  const pageEntries = Object.keys(files).filter((name) => name.startsWith('pages/') && name.endsWith('.json'));
  const pageDocs = new Map<string, PageDoc>();
  for (const name of pageEntries) {
    const rel = name.slice('pages/'.length, -'.json'.length);
    const parts = rel.split('/');
    const pageIndex = Number(parts[parts.length - 1]);
    if (!Number.isFinite(pageIndex)) {
      warnings.push(`Skipped page JSON with an invalid index: ${name}`);
      continue;
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(files[name])) as Record<string, unknown>;
      // Run the full migration chain (v0 → … → current) so pages written by the desktop
      // app at any version keep their notes, categories, anchors and language lanes.
      const prepared = prepareExchange('page', parsed, { strict: false });
      const doc = prepared.value as unknown as PageDoc;
      doc.volume = doc.volume || parts.slice(0, -2).join('/');
      doc.chapter = doc.chapter || (parts.length >= 2 ? parts[parts.length - 2] : '');
      doc.pageIndex = pageIndex;
      doc.panels = Array.isArray(doc.panels) ? doc.panels : [];
      doc.notes = Array.isArray(doc.notes) ? doc.notes : [];
      pageDocs.set(pageKey(doc.volume, doc.chapter, pageIndex), doc);
    } catch {
      warnings.push(`Skipped invalid page JSON: ${name}`);
    }
  }

  const pick = imagePicker(manifest, options.imageFiles ?? []);
  const records: ImageRecord[] = [];
  const images = manifest.inventory.images;
  for (const [i, image] of images.entries()) {
    let blob: Blob | undefined;
    if (manifest.storageMode === 'packaged' && image.asset) {
      const asset = files[image.asset] ?? files[`assets/${image.asset}`];
      if (asset) blob = new Blob([asset as BlobPart], { type: mimeOf(image.name) });
    }
    blob ??= await pick(image);
    if (blob) records.push(imageRecord(image, blob));
    if ((i + 1) % 8 === 0) progress('images', i + 1, images.length);
  }
  progress('images', images.length, images.length);

  const meta: ProjectMeta = {
    workspaceId: globalThis.crypto?.randomUUID?.(),
    projectName: manifest.name?.trim() || file.name.replace(/\.mnproj$/i, ''),
    storageMode: manifest.storageMode,
    importedAt: new Date().toISOString(),
    sourceFile: file.name,
    note: manifest.createdAt ? `Project created ${manifest.createdAt.slice(0, 10)}` : undefined,
  };

  const inventory = buildLibrary(manifest, configData(config), meta.projectName);
  const urls = new Map<string, string>();
  let library: Library;
  try {
    // Stage even the object URLs before clearing any old data. A failed import leaves the
    // original pages on screen with their URLs intact and the original IndexedDB data on disk.
    library = hydrateLibrary(inventory, records, pageDocs.values(), urls);
    await replaceWorkspace(
      previous,
      { [KEY_PROJECT]: meta, [KEY_LIBRARY]: { library: inventory, manifest, config }, [KEY_DESKTOP_FILES]: desktop },
      pageDocs,
      records,
    );
  } catch (err) {
    revokeUrls(urls);
    throw err;
  }
  releaseImageUrls();
  urlCache = urls;
  cachedMeta = meta;
  cachedLibrary = library;
  return {
    meta,
    library,
    warnings,
    pages: library.volumes.reduce((sum, vol) => sum + vol.chapters.reduce((n, ch) => n + ch.pages.length, 0), 0),
    images: records.length,
    missingImages: images.length - records.length,
  };
}

/** Attach only absent image slots. Existing images, page edits and language preferences stay untouched. */
export async function attachMissingImages(files: File[]): Promise<{
  library: Library;
  added: number;
  missingImages: number;
}> {
  const meta = await readMeta();
  const library = await loadLibrary();
  if (!meta || !library) throw new Error('There is no project opened in this browser yet.');
  const stored = await kvGet<StoredLibrary>(KEY_LIBRARY);
  if (!stored?.manifest) return { library, added: 0, missingImages: 0 };
  const records = await allImages();
  const present = new Set(records.map((record) => record.key));
  const missing = stored.manifest.inventory.images.filter((image) => !present.has(imageKey(image)));
  const pick = imagePicker(stored.manifest, files);
  const added: ImageRecord[] = [];
  for (const image of missing) {
    const file = await pick(image);
    if (file) added.push(imageRecord(image, file));
  }
  if (!added.length) return { library, added: 0, missingImages: missing.length };

  const docs = await allPageDocs<PageDoc>(meta);
  if (cachedMeta !== meta) throw new WorkspaceChangedError();
  const urls = new Map(urlCache);
  try {
    const next = hydrateLibrary(library, [...records, ...added], docs, urls);
    await addWorkspaceImages(meta, added);
    cachedLibrary = next;
    urlCache = urls;
    return { library: next, added: added.length, missingImages: missing.length - added.length };
  } catch (err) {
    for (const record of added) {
      const url = urls.get(record.key);
      if (url) URL.revokeObjectURL(url);
    }
    throw err;
  }
}

function hiddenChapters(config?: VolumeOverride): string[] {
  return Object.keys(config?.chapters ?? {}).filter((id) => config?.chapters?.[id]?.hidden);
}

function buildLibrary(manifest: ProjectManifest, config: LibraryConfig, root: string): Library {
  const imageMap = new Map(manifest.inventory.images.map((image) => [imageKey(image), image]));

  const discovered = new Set<Lang>();
  const manifestVolumes = new Map(manifest.inventory.volumes.map((volume) => [volume.volume, volume]));
  const imagesByVolume = new Map<string, ManifestImage[]>();
  for (const image of manifest.inventory.images) {
    const list = imagesByVolume.get(image.volume) ?? [];
    list.push(image);
    imagesByVolume.set(image.volume, list);
    discovered.add(image.lang as Lang);
  }

  const volumeIds = [...new Set([...manifestVolumes.keys(), ...imagesByVolume.keys()])].sort(naturalCompare);
  const volumes: VolumeEntry[] = [];

  for (const volumeId of volumeIds) {
    const inventoryVolume = manifestVolumes.get(volumeId);
    const override = config.volumes?.[volumeId] ?? {};
    const images = imagesByVolume.get(volumeId) ?? [];
    const langDirs: Partial<Record<Lang, string>> = {
      ...manifest.language?.resolved?.[volumeId],
      ...(inventoryVolume?.langDirs as Partial<Record<Lang, string>> | undefined),
      ...(manifest.language?.volumes?.[volumeId] as Partial<Record<Lang, string>> | undefined),
      ...(override.dirs ?? {}),
    };
    const langs = new Set<Lang>();
    for (const lang of inventoryVolume?.languages ?? []) langs.add(lang as Lang);
    for (const lang of Object.keys(langDirs)) langs.add(lang as Lang);
    for (const image of images) langs.add(image.lang as Lang);
    const languages = [...langs].sort((a, b) => {
      const ia = ALL_LANGS.indexOf(a);
      const ib = ALL_LANGS.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return naturalCompare(a, b);
    });
    for (const lang of languages) discovered.add(lang);

    const chapterIds = new Set<string>();
    for (const chapter of inventoryVolume?.chapters ?? []) chapterIds.add(chapter.chapter);
    for (const image of images) chapterIds.add(image.chapter);

    const chapters = [...chapterIds].sort(naturalCompare).map((chapterId) => {
      const chapterOverride = override.chapters?.[chapterId] ?? {};
      const chapterImages = images.filter((image) => image.chapter === chapterId);
      const declaredPages = inventoryVolume?.chapters?.find((item) => item.chapter === chapterId)?.pages ?? 0;
      const maxPage = Math.max(
        declaredPages - 1,
        chapterImages.reduce((max, image) => Math.max(max, image.pageIndex), -1),
      );
      const pages: PageEntry[] = [];
      for (let index = 0; index <= maxPage; index += 1) {
        const filenames: Partial<Record<Lang, string>> = {};
        for (const lang of languages) {
          const image = imageMap.get(`${volumeId}/${chapterId}/${index}/${lang}`);
          if (image) filenames[lang] = image.name;
        }
        pages.push({ index, files: {}, filenames, warnings: [], annotated: false });
      }
      const excluded = new Set(chapterOverride.excluded ?? []);
      const order = new Set(chapterOverride.order);
      const ordered = order.size
        ? [...Array.from(order, (index) => pages[index]).filter(Boolean), ...pages.filter((page) => !order.has(page.index))]
        : pages;
      return {
        id: `${volumeId}/${chapterId}`,
        volume: volumeId,
        chapter: chapterId,
        title: chapterOverride.title?.trim() || undefined,
        pageOffsets: chapterOverride.pageOffsets,
        pages: ordered.map((page) => {
          const kind = chapterOverride.kinds?.[String(page.index)];
          return {
            ...page,
            excluded: excluded.has(page.index) || undefined,
            kind: kind && (PAGE_KINDS as readonly string[]).includes(kind) ? (kind as PageKind) : undefined,
          };
        }),
        warnings: [],
      };
    });

    volumes.push({
      id: volumeId,
      title: override.title?.trim() || volumeId,
      series: override.series,
      hiddenChapters: hiddenChapters(override),
      chapters,
      warnings: [],
      langDirs,
      languages,
      dirs: [...new Set(Object.values(langDirs).filter((dir): dir is string => Boolean(dir)))],
      defaultDirection: readReadingDirection(override.defaultDirection),
    });
  }

  const langOrder = normalizeLangOrder(config.langOrder, [...discovered]);
  return { root, languages: langOrder, langOrder, volumes, noteTypes: config.noteTypes };
}

/* ------------------------------------------------------------------ */
/* Export                                                               */
/* ------------------------------------------------------------------ */

export type ExportProjectOptions = {
  name?: string;
  storageMode?: 'reference' | 'packaged';
  onProgress?: ImportProgress;
};

export class MissingImagesError extends Error {
  readonly missingImages: number;

  constructor(missingImages: number) {
    super(`Cannot package the project: ${missingImages} missing image(s).`);
    this.name = 'MissingImagesError';
    this.missingImages = missingImages;
  }
}

/** Recover settings available in a pre-manifest workspace, where the source config was not stored. */
function legacyConfig(library: Library): LibraryConfig {
  const volumes: Record<string, VolumeOverride> = {};
  for (const volume of library.volumes) {
    const chapters: NonNullable<VolumeOverride['chapters']> = {};
    for (const chapter of volume.chapters) {
      const kinds: Record<string, PageKind> = {};
      for (const page of chapter.pages) if (page.kind) kinds[page.index] = page.kind;
      chapters[chapter.chapter] = {
        title: chapter.title,
        order: chapter.pages.map((page) => page.index),
        excluded: chapter.pages.filter((page) => page.excluded).map((page) => page.index),
        kinds,
      };
    }
    volumes[volume.id] = {
      title: volume.title,
      dirs: volume.langDirs,
      defaultDirection: volume.defaultDirection,
      chapters,
    };
  }
  return { volumes };
}

export async function buildProjectArchive(options: ExportProjectOptions = {}): Promise<{ blob: Blob; name: string }> {
  const meta = await readMeta();
  const library = await loadLibrary();
  if (!meta || !library) throw new Error('There is no project opened in this browser yet.');
  const [stored, records, docs, desktop, preferred] = await Promise.all([
    kvGet<StoredLibrary>(KEY_LIBRARY),
    allImages(),
    allPageDocs<PageDoc>(meta),
    kvGet<Record<string, Uint8Array>>(KEY_DESKTOP_FILES),
    kvGet<Lang[]>(KEY_LANG_ORDER),
  ]);
  assertSameWorkspace(meta, await kvGet<ProjectMeta>(KEY_PROJECT));
  const source = stored?.manifest;
  const images: ManifestImage[] = source?.inventory.images ?? records.map(
    ({ volume, chapter, pageIndex, lang, name, size }) => ({ volume, chapter, pageIndex, lang, name, size }),
  );
  const byKey = new Map(records.map((record) => [record.key, record]));
  const name = options.name?.trim() || meta.projectName;
  const storageMode = options.storageMode ?? (records.length ? 'packaged' : 'reference');
  if (storageMode === 'packaged') {
    const missing = images.filter((image) => !byKey.has(imageKey(image)));
    if (missing.length) throw new MissingImagesError(missing.length);
  }
  const entries: Zippable = { ...desktop };
  const language: Record<string, Record<string, string>> = {};
  const inventoryVolumes: ManifestInventoryVolume[] = [];
  const inventoryImages: ManifestImage[] = [];
  let pageCount = 0;
  for (const volume of library.volumes) {
    const original = source?.inventory.volumes.find((entry) => entry.volume === volume.id);
    const langDirs = { ...(volume.langDirs as Record<string, string>) };
    for (const lang of volume.languages) {
      if (!langDirs[lang]) langDirs[lang] = lang;
    }
    language[volume.id] = langDirs;
    inventoryVolumes.push({
      ...original,
      volume: volume.id,
      languages: volume.languages,
      langDirs,
      chapters: volume.chapters.map((chapter) => {
        pageCount += chapter.pages.length;
        return {
          ...original?.chapters?.find((entry) => entry.chapter === chapter.chapter),
          chapter: chapter.chapter,
          pages: chapter.pages.length,
          images: chapter.pages.reduce((n, page) => n + Object.keys(page.filenames).length, 0),
        };
      }),
    });
  }

  for (const [i, original] of images.entries()) {
    const image = { ...original };
    const record = byKey.get(imageKey(image));
    if (record) image.size = record.size;
    if (storageMode === 'packaged') {
      // Numeric names are unique even when volume or chapter identifiers contain separators.
      image.asset = `assets/${i}.${extOf(image.name)}`;
      // JPEG, WebP and PNG are already compressed. Only deflate the project JSON.
      entries[image.asset] = [new Uint8Array(await record!.blob.arrayBuffer()), { level: 0 }];
    } else {
      delete image.asset;
      image.path = referencePath(image, language[image.volume]?.[image.lang]);
    }
    inventoryImages.push(image);
    options.onProgress?.('images', i + 1, images.length);
  }

  for (const doc of docs) {
    const key = pageKey(doc.volume, doc.chapter, doc.pageIndex);
    entries[`pages/${key}.json`] = strToU8(JSON.stringify(doc, null, 2));
  }

  const config = stored?.config ?? legacyConfig(library);
  if (preferred || !stored?.config) configData(config).langOrder = library.langOrder;
  entries['config/library.json'] = strToU8(JSON.stringify(config, null, 2));
  const manifest: ProjectManifest = {
    ...source,
    schemaVersion: CURRENT_SCHEMA_VERSION.mnproj,
    appVersion: '0.1.0-online',
    createdAt: source?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    storageMode,
    name,
    language: { ...source?.language, volumes: source?.language?.volumes ?? language, resolved: language },
    inventory: { ...source?.inventory, volumes: inventoryVolumes, images: inventoryImages, pageCount },
    notes: {
      ...source?.notes,
      pages: docs.length,
      noteCount: docs.reduce((n, doc) => n + doc.notes.length, 0),
      annotationCount: docs.reduce((n, doc) => n + (doc.annotations?.length ?? 0), 0),
    },
  };
  entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));

  const zipped = zipSync(entries, { level: 6 });
  return { blob: new Blob([zipped as BlobPart], { type: 'application/zip' }), name: `${name}.mnproj` };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
