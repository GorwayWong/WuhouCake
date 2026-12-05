import { randomUUID } from './uuid.ts';

export type SavedCreationDraft<T> = { revision: string; value: T };
export class CreationDraftConflict extends Error {}

export class DraftUpgradeBlocked extends Error {
  constructor() { super('请先保存其他录单页中正在填写的订单，再关闭其他录单标签页，然后重试。'); }
}

let database: Promise<IDBDatabase> | undefined;
let databaseVersion = 2;
function open() {
  if (database) return database;
  const version = databaseVersion;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wuhou-create-drafts', version);
    request.onupgradeneeded = event => { if (event.oldVersion === 0) request.result.createObjectStore('drafts'); };
    request.onsuccess = () => {
      const db = request.result;
      database = Promise.resolve(db);
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => {
      database = undefined;
      if (version === 2 && request.error?.name === 'VersionError') {
        databaseVersion = 3;
        resolve(open());
      } else reject(request.error);
    };
    request.onblocked = () => reject(new DraftUpgradeBlocked());
  });
  database = opening;
  // A blocked request stays queued in IndexedDB. Reuse its rejection until onsuccess.
  void opening.catch(error => { if (!(error instanceof DraftUpgradeBlocked) && database === opening) database = undefined; });
  return opening;
}

/** 升级待提交记录所在的草稿库；经过升级时返回 true，读取方需重新核对记录。 */
export async function protectPendingOrderStorage(): Promise<boolean> {
  const db = await open();
  if (db.version >= 3) return false;
  if (databaseVersion === 2) {
    databaseVersion = 3;
    db.close();
    database = undefined;
  }
  await open();
  return true;
}

export async function readCreationDraft<T>(key: string): Promise<SavedCreationDraft<T> | null> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').get(key);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}

export async function updateCreationDraft<T>(key: string, update: (current: SavedCreationDraft<T> | null) => SavedCreationDraft<T> | null) {
  const db = await open();
  return new Promise<SavedCreationDraft<T> | null>((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite');
    let result: SavedCreationDraft<T> | null = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('草稿保存未完成。'));
    const store = tx.objectStore('drafts');
    const read = store.get(key);
    read.onsuccess = () => {
      try {
        const current = read.result ?? null;
        result = update(current);
        if (result === current) return;
        if (result) store.put(result, key);
        else store.delete(key);
      } catch (failure) { reject(failure); tx.abort(); }
    };
  });
}

async function write<T>(key: string, expected: string | null, value: SavedCreationDraft<T> | null) {
  await updateCreationDraft<T>(key, current => {
    if ((current?.revision ?? null) !== expected) throw new CreationDraftConflict();
    return value;
  });
}

export async function saveCreationDraft<T>(key: string, expected: string | null, value: T) {
  const revision = randomUUID();
  await write(key, expected, { revision, value });
}

export async function removeCreationDraft(key: string, revision: string) {
  try { await write(key, revision, null); }
  catch (failure) { if (!(failure instanceof CreationDraftConflict)) throw failure; }
}
