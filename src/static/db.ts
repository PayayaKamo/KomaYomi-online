/**
 * Minimal IndexedDB layer for the static edition.
 *
 * The server edition keeps everything on disk; the online edition mirrors the same
 * shape (library metadata, page documents, page images) inside the browser so the
 * rest of the UI keeps working unchanged.
 */

import { t } from '../i18n';

const DB_NAME = 'komayomi-online';
const DB_VERSION = 1;

export const STORE_KV = 'kv';
export const STORE_PAGES = 'pages';
export const STORE_IMAGES = 'images';

export type ImageRecord = {
  /** `${volume}/${chapter}/${pageIndex}/${lang}` */
  key: string;
  volume: string;
  chapter: string;
  pageIndex: number;
  lang: string;
  name: string;
  mime: string;
  size: number;
  blob: Blob;
};

export type ImageIndexEntry = Omit<ImageRecord, 'blob'>;

// Some WebKit builds never finish an IndexedDB transaction containing a Blob,
// or fail to read it back. Use the same representation for the demo cache.
export const useBufferStorage = () => navigator.vendor === 'Apple Computer, Inc.';
type StoredImage = ImageIndexEntry & { blob: Blob | ArrayBuffer };

async function forStorage(records: ImageRecord[]): Promise<StoredImage[]> {
  // Convert before starting the transaction so failure cannot clear an existing project.
  // Other browsers can store the Blob directly without allocating another copy of each image.
  if (!useBufferStorage()) return records;
  const prepared: StoredImage[] = [];
  for (const record of records) prepared.push({ ...record, blob: await record.blob.arrayBuffer() });
  return prepared;
}

function restoreImage(record: StoredImage): ImageRecord {
  const { blob } = record;
  return { ...record, blob: blob instanceof Blob ? blob : new Blob([blob], { type: record.mime }) };
}

export type ProjectMeta = {
  /** Generated for each import. Older workspaces use their import timestamp. */
  workspaceId?: string;
  projectName: string;
  storageMode: 'reference' | 'packaged';
  importedAt: string;
  sourceFile?: string;
  note?: string;
};

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      if (!db.objectStoreNames.contains(STORE_PAGES)) db.createObjectStore(STORE_PAGES);
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        const store = db.createObjectStore(STORE_IMAGES, { keyPath: 'key' });
        store.createIndex('byPage', ['volume', 'chapter', 'pageIndex']);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB is not available in this browser.'));
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    // A request error bubbles before rollback and may not yet expose the transaction's cause.
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return wrap(db.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get(key) as IDBRequest<T | undefined>);
}

export class WorkspaceChangedError extends Error {
  constructor() {
    super(t('online.workspaceChanged'));
    this.name = 'WorkspaceChangedError';
  }
}

export function assertSameWorkspace(expected: ProjectMeta | null, current: ProjectMeta | undefined): void {
  if ((expected?.workspaceId ?? expected?.importedAt) !== (current?.workspaceId ?? current?.importedAt)) {
    throw new WorkspaceChangedError();
  }
}

/** Another tab can import a different project with exactly the same page keys.
 * Check ownership inside the write transaction, so a replacement cannot slip in between. */
async function writeWorkspace(
  expected: ProjectMeta | null,
  stores: string[],
  write: (tx: IDBTransaction) => void,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_KV, ...stores], 'readwrite');
  const current = tx.objectStore(STORE_KV).get('project') as IDBRequest<ProjectMeta | undefined>;
  let cause: unknown;
  current.onsuccess = () => {
    try {
      assertSameWorkspace(expected, current.result);
      write(tx);
    } catch (error) {
      // Synchronous failures while queuing requests must also roll back earlier clears.
      cause = error;
      tx.abort();
    }
  };
  try {
    await done(tx);
  } catch (err) {
    throw cause ?? err;
  }
}

export function kvSet<T>(key: string, value: T, expected: ProjectMeta | null): Promise<void> {
  return writeWorkspace(expected, [], (tx) => tx.objectStore(STORE_KV).put(value, key));
}

export async function kvDel(key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_KV, 'readwrite');
  tx.objectStore(STORE_KV).delete(key);
  await done(tx);
}

export async function getPage<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return wrap(db.transaction(STORE_PAGES, 'readonly').objectStore(STORE_PAGES).get(key) as IDBRequest<T | undefined>);
}

export function putPage<T>(key: string, doc: T, expected: ProjectMeta): Promise<void> {
  return writeWorkspace(expected, [STORE_PAGES], (tx) => tx.objectStore(STORE_PAGES).put(doc, key));
}

export async function deletePage(key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_PAGES, 'readwrite');
  tx.objectStore(STORE_PAGES).delete(key);
  await done(tx);
}

export async function allPageKeys(): Promise<string[]> {
  const db = await openDb();
  return (await wrap(db.transaction(STORE_PAGES, 'readonly').objectStore(STORE_PAGES).getAllKeys())) as string[];
}

/** Read ownership and pages in one snapshot, even if another tab imports the same page keys. */
export async function allPageDocs<T>(expected: ProjectMeta | null): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction([STORE_KV, STORE_PAGES], 'readonly');
  const [current, pages] = await Promise.all([
    wrap(tx.objectStore(STORE_KV).get('project') as IDBRequest<ProjectMeta | undefined>),
    wrap(tx.objectStore(STORE_PAGES).getAll() as IDBRequest<T[]>),
  ]);
  assertSameWorkspace(expected, current);
  return pages;
}

export async function putImage(record: ImageRecord): Promise<void> {
  return putImages([record]);
}

export async function putImages(records: ImageRecord[]): Promise<void> {
  if (!records.length) return;
  const stored = await forStorage(records);
  const db = await openDb();
  const tx = db.transaction(STORE_IMAGES, 'readwrite');
  const store = tx.objectStore(STORE_IMAGES);
  for (const record of stored) store.put(record);
  await done(tx);
}

/** The existing workspace must survive even a late quota error or a synchronous clone error. */
export async function replaceWorkspace(
  expected: ProjectMeta | null,
  values: Record<string, unknown>,
  pages: Map<string, unknown>,
  images: ImageRecord[],
): Promise<void> {
  const stored = await forStorage(images);
  return writeWorkspace(expected, [STORE_PAGES, STORE_IMAGES], (tx) => {
    const kv = tx.objectStore(STORE_KV);
    const docs = tx.objectStore(STORE_PAGES);
    const assets = tx.objectStore(STORE_IMAGES);
    kv.clear();
    docs.clear();
    assets.clear();
    for (const [key, value] of Object.entries(values)) kv.put(value, key);
    for (const [key, doc] of pages) docs.put(doc, key);
    for (const record of stored) assets.add(record);
  });
}

/** Match against the same workspace that was open before reading and checking the files. */
export async function addWorkspaceImages(expected: ProjectMeta, records: ImageRecord[]): Promise<void> {
  const stored = await forStorage(records);
  return writeWorkspace(expected, [STORE_IMAGES], (tx) => {
    const store = tx.objectStore(STORE_IMAGES);
    for (const record of stored) store.add(record);
  });
}

export async function getImage(key: string): Promise<ImageRecord | undefined> {
  const db = await openDb();
  const record = await wrap(db.transaction(STORE_IMAGES, 'readonly').objectStore(STORE_IMAGES).get(key) as IDBRequest<
    StoredImage | undefined
  >);
  return record && restoreImage(record);
}

export async function allImages(): Promise<ImageRecord[]> {
  const db = await openDb();
  const records = await wrap(db.transaction(STORE_IMAGES, 'readonly').objectStore(STORE_IMAGES).getAll() as IDBRequest<StoredImage[]>);
  return records.map(restoreImage);
}

export async function allImageIndex(): Promise<ImageIndexEntry[]> {
  const db = await openDb();
  const records = await wrap(
    db.transaction(STORE_IMAGES, 'readonly').objectStore(STORE_IMAGES).getAll() as IDBRequest<StoredImage[]>,
  );
  return records.map(({ blob: _blob, ...rest }) => rest);
}

export async function clearAll(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_KV, STORE_PAGES, STORE_IMAGES], 'readwrite');
  tx.objectStore(STORE_KV).clear();
  tx.objectStore(STORE_PAGES).clear();
  tx.objectStore(STORE_IMAGES).clear();
  await done(tx);
}

export async function hasWorkspace(): Promise<boolean> {
  return Boolean(await kvGet<ProjectMeta>('project'));
}
