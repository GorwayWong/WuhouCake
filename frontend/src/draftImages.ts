import { randomUUID } from './uuid.ts';
import { imageFileError } from './imagePreview.ts';
import type { OrderDraftRecord } from './orderDraftStorage.ts';
import type { Detail } from './types.ts';

export interface DraftImage { id: string; name: string; type: string; size: number }
export interface ImageScope { accountId: string; requestId: string }
export interface StoredImage extends DraftImage {
  key: string; accountId: string; requestId: string; itemId: string; file: Blob; orderId?: string; error?: string; needsNewFile?: boolean;
}
export type QueuedImage = Omit<StoredImage, 'file'>;
class LocalImageError extends Error {}
export class DraftImageReceiptError extends LocalImageError {}
export function localImageError(error: unknown): string {
  if (error instanceof LocalImageError) return error.message;
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return '本机存储空间不足，图片尚未保存。请释放空间后重试。';
  return '本机图片无法保存或读取，请检查浏览器存储权限后重试。';
}
// The old client skips files with an orderId. This reservation is outside the UUID order namespace.
const migratedPendingOrderId = 'migrated-pending';
const isDraftFile = (row: StoredImage) => !row.orderId || row.orderId === migratedPendingOrderId;
const workingFiles = new Map<string, StoredImage>();
const key = (scope: ImageScope, itemId: string, id: string) => JSON.stringify([scope.accountId, scope.requestId, itemId, id]);
let database: Promise<IDBDatabase> | undefined;
function open() {
  if (!database) database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wuhou-order-images', 1);
    request.onupgradeneeded = () => {
      const files = request.result.createObjectStore('files', { keyPath: 'key' });
      files.createIndex('draft', ['accountId', 'requestId']);
      files.createIndex('order', ['accountId', 'orderId']);
      request.result.createObjectStore('transfers', { keyPath: 'key' });
    };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); database = undefined; }; resolve(request.result); };
    request.onerror = () => { database = undefined; reject(request.error); };
    request.onblocked = () => { database = undefined; reject(new LocalImageError('图片存储正在升级，请关闭其他录单标签页后重试。')); };
  });
  return database;
}
async function write(stores: string[], action: (tx: IDBTransaction) => void) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new LocalImageError('图片保存未完成，请重试。'));
    try { action(tx); } catch (error) { tx.abort(); reject(error); }
  });
}
async function read<T>(store: string, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly'), request = action(tx.objectStore(store));
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
export function saveDraftImages(scope: ImageScope, itemId: string, files: File[], orderId?: string) {
  return saveDraftImageBatch(scope, files.map(file => ({ itemId, file })), orderId);
}
export function saveWorkingDraftImages(scope: ImageScope, itemId: string, files: File[]) {
  return saveDraftImageBatch(scope, files.map(file => ({ itemId, file })), undefined, true);
}
async function prepareImage(scope: ImageScope, itemId: string, file: File, orderId?: string): Promise<StoredImage> {
  const problem = imageFileError(file); if (problem) throw new LocalImageError(`${file.name}：${problem}`);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new LocalImageError(`${file.name}：图片内容损坏或无法读取。`); }
  const tooLarge = bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 24_000_000;
  bitmap.close(); if (tooLarge) throw new LocalImageError(`${file.name}：图片边长不得超过 8192 像素，总像素不得超过 2400 万。`);
  const id = randomUUID();
  return { accountId: scope.accountId, requestId: scope.requestId, itemId, id, file, orderId,
    key: key(scope, itemId, id), name: file.name, type: file.type, size: file.size };
}

export async function replaceQueuedImage(previous: QueuedImage, file: File) {
  const replacement = await prepareImage(previous, previous.itemId, file, previous.orderId);
  replacement.file = await readQueuedUpload(replacement);
  await write(['files'], tx => {
    const store = tx.objectStore('files');
    const request = store.get(previous.key);
    request.onsuccess = () => {
      if (!request.result || request.result.orderId !== previous.orderId) { tx.abort(); return; }
      store.add(replacement);
      store.delete(previous.key);
    };
  });
  return replacement;
}

export class UnreadableQueuedImage extends LocalImageError {
  constructor() { super('本机暂存图片无法读取，请重新选择。'); }
}

export async function readQueuedUpload(image: StoredImage) {
  try {
    if (!image.size || image.file.size !== image.size) throw new UnreadableQueuedImage();
    const bytes = await image.file.arrayBuffer();
    if (bytes.byteLength !== image.size) throw new UnreadableQueuedImage();
    return new File([bytes], image.name, { type: image.type });
  } catch { throw new UnreadableQueuedImage(); }
}

async function saveDraftImageBatch(scope: ImageScope, entries: { itemId: string; file: File }[], orderId?: string, working = false): Promise<DraftImage[]> {
  const records: StoredImage[] = [];
  for (const { itemId, file } of entries) {
    records.push(await prepareImage(scope, itemId, file, orderId));
  }
  if (working) for (const record of records) workingFiles.set(record.key, record);
  else if (records.length) await write(['files'], tx => { for (const record of records) tx.objectStore('files').add(record); });
  return records.map(({ id, name, type, size }) => ({ id, name, type, size }));
}
export async function readDraftImage(scope: ImageScope, itemId: string, id: string) {
  const imageKey = key(scope, itemId, id);
  return workingFiles.get(imageKey) ?? await read<StoredImage | undefined>('files', store => store.get(imageKey));
}
export async function removeDraftImage(scope: ImageScope, itemId: string, id: string) {
  workingFiles.delete(key(scope, itemId, id));
  await write(['files'], tx => {
    const store = tx.objectStore('files'), request = store.get(key(scope, itemId, id));
    request.onsuccess = () => { if (request.result && isDraftFile(request.result)) store.delete(request.result.key); };
  });
}
export async function protectMigratedDraftImages(record: OrderDraftRecord) {
  const referenced = new Set(record.value.items.flatMap(item =>
    (item.images ?? []).map(image => key(record, item.key, image.id))));
  if (!referenced.size) return;
  await write(['files'], tx => {
    const store = tx.objectStore('files');
    const request = store.index('draft').getAll([record.accountId, record.requestId]);
    request.onsuccess = () => {
      for (const row of request.result as StoredImage[]) {
        if (!row.orderId && referenced.has(row.key)) store.put({ ...row, orderId: migratedPendingOrderId });
      }
    };
  });
}
/** 释放当前录单会话的内存引用，待确认记录仍从 IndexedDB 恢复。 */
export function releaseWorkingDraftImages(scope: ImageScope) {
  for (const [id, image] of workingFiles) {
    if (image.accountId === scope.accountId && image.requestId === scope.requestId) workingFiles.delete(id);
  }
}
export async function removeDraftImages(scope: ImageScope) {
  releaseWorkingDraftImages(scope);
  await write(['files'], tx => {
    const store = tx.objectStore('files'), request = store.index('draft').getAll([scope.accountId, scope.requestId]);
    request.onsuccess = () => {
      for (const row of request.result as StoredImage[]) {
        if (isDraftFile(row)) store.delete(row.key);
      }
    };
  });
}
export async function snapshotDraftImages(record: OrderDraftRecord) {
  const rows: StoredImage[] = [];
  for (const item of record.value.items) for (const image of item.images ?? []) {
    const row = await readDraftImage(record, item.key, image.id);
    if (!row) throw new LocalImageError(`商品「${item.name || '未命名商品'}」的图片「${image.name}」在本机缺失，请重新选择。`);
    rows.push(row);
  }
  return rows;
}
export function restoreWorkingDraftImages(scope: ImageScope, images: StoredImage[]) {
  for (const image of images) {
    if (!image || !(image.file instanceof Blob) || typeof image.itemId !== 'string' || typeof image.id !== 'string') continue;
    const { itemId, id, name, type, size, file } = image;
    const imageKey = key(scope, itemId, id);
    workingFiles.set(imageKey, { ...scope, itemId, id, name, type, size, file, key: imageKey });
  }
}
export async function persistDraftImages(record: OrderDraftRecord) {
  const images = await snapshotDraftImages(record);
  if (images.length) await write(['files'], tx => {
    const store = tx.objectStore('files');
    for (const image of images) store.put(image);
  });
}
export async function requireDraftImages(record: ImageScope & Pick<OrderDraftRecord, 'value'>) {
  for (const item of record.value.items) for (const image of item.images || []) {
    if (!await readDraftImage(record, item.key, image.id)) throw new LocalImageError(`商品「${item.name || '未命名商品'}」的图片「${image.name}」在本机缺失，请移除后重新选择。`);
  }
}
export async function promoteDraftImages(record: OrderDraftRecord, order: Detail,
  readReceipts: (requestIds: string[]) => Promise<ReadonlyMap<string, string>>) {
  const items = new Set(order.items.map(item => item.itemId));
  const referenced = record.value.items.flatMap(item => (item.images || []).map(image => ({
    itemId: item.key, id: image.id, key: key(record, item.key, image.id),
  })));
  if (referenced.some(row => !items.has(row.itemId))) throw new LocalImageError('订单商品标识与图片草稿不一致，草稿已保留，请核对订单。');
  async function promote(receipts: ReadonlyMap<string, string>) {
    let missing: typeof referenced = [];
    await write(['files', 'transfers'], tx => {
      const store = tx.objectStore('files');
      const request = store.index('draft').getAll([record.accountId, record.requestId]);
      request.onsuccess = () => {
        const files = new Map((request.result as StoredImage[]).map(row => [row.key, row]));
        missing = referenced.filter(row => !files.has(row.key) && receipts.get(row.id) !== row.itemId);
        if (missing.length) return;
        try {
          for (const row of referenced) {
            const file = files.get(row.key);
            if (file) store.put({ ...file, orderId: order.orderId });
          }
          tx.objectStore('transfers').put({ key: JSON.stringify([record.accountId, record.requestId]), orderId: order.orderId });
        } catch { tx.abort(); }
      };
    });
    if (!missing.length) releaseWorkingDraftImages(record);
    return missing;
  }
  const missing = await promote(new Map());
  if (!missing.length) return;
  let receipts: ReadonlyMap<string, string>;
  try { receipts = await readReceipts([...new Set(missing.map(row => row.id))]); }
  catch { throw new DraftImageReceiptError('暂时无法核对图片上传结果，待确认记录已保留。请重试或查看原订单。'); }
  if ((await promote(receipts)).length)
    throw new DraftImageReceiptError('有图片在本机缺失且无法确认已上传，待确认记录已保留。请查看原订单核对图片。');
}
export async function transferredOrder(scope: ImageScope): Promise<string | undefined> {
  return (await read<{ orderId: string } | undefined>('transfers', store => store.get(JSON.stringify([scope.accountId, scope.requestId]))))?.orderId;
}
export async function imageQueue(accountId: string, orderId: string): Promise<StoredImage[]> {
  return read<StoredImage[]>('files', store => store.index('order').getAll([accountId, orderId]));
}
export async function queuedImage(accountId: string, orderId: string, image: QueuedImage) {
  const row = await read<StoredImage | undefined>('files', store => store.get(image.key));
  return row?.accountId === accountId && row.orderId === orderId ? row : undefined;
}
export async function imageQueueMetadata(accountId: string, orderId: string): Promise<QueuedImage[]> {
  return (await imageQueue(accountId, orderId)).map(({ file: _file, ...metadata }) => metadata);
}

/** 记录本次上传失败。权限变更时在同一事务暂停剩余文件，保留其他标签页已处理的状态。 */
export async function markUploadFailure(image: StoredImage, file: File | undefined, message: string,
  needsNewFile: boolean, remaining: QueuedImage[] = []) {
  if (!image.orderId) throw new LocalImageError('图片尚未转入订单上传队列。');
  // 更新记录不能依赖原记录的 Blob 存储位置。已发送的文件可以直接复用，只有失权才需要准备后续文件。
  const updates = [{ image, file, error: message, needsNewFile }];
  for (const pending of remaining) {
    const stored = await queuedImage(image.accountId, image.orderId, pending);
    if (!stored || stored.error) continue;
    try {
      updates.push({ image: stored, file: await readQueuedUpload(stored), error: '上传权限已变更，请恢复权限后重试。', needsNewFile: false });
    } catch (failure) {
      if (!(failure instanceof UnreadableQueuedImage)) throw failure;
      updates.push({ image: stored, file: undefined, error: failure.message, needsNewFile: true });
    }
  }
  await write(['files'], tx => {
    const store = tx.objectStore('files');
    for (const update of updates) {
      const request = store.get(update.image.key);
      request.onsuccess = () => {
        const current: StoredImage | undefined = request.result;
        if (!current || current.accountId !== image.accountId || current.orderId !== image.orderId
          || current.id !== update.image.id || (current.error && current.key !== image.key)) return;
        if (current.error === update.error && current.needsNewFile === update.needsNewFile) return;
        store.put({ ...current, file: update.file ?? current.file, error: update.error, needsNewFile: update.needsNewFile });
      };
    }
  });
}
export async function removeQueuedImage(image: Pick<StoredImage, 'key'>) { await write(['files'], tx => { tx.objectStore('files').delete(image.key); }); }
export async function forgetImageTransfer(scope: ImageScope) {
  await write(['transfers'], tx => { tx.objectStore('transfers').delete(JSON.stringify([scope.accountId, scope.requestId])); });
}

export async function editImageQueue(accountId: string, orderId: string): Promise<QueuedImage[]> {
  // 索引按账号和请求 ID 排序，分号紧跟在冒号之后。排除分号上界即可匹配当前订单的编辑前缀。
  const range = IDBKeyRange.bound([accountId, `edit:${orderId}:`], [accountId, `edit:${orderId};`], false, true);
  const rows = await read<StoredImage[]>('files', store => store.index('draft').getAll(range));
  return rows.filter(row => !row.orderId)
    .map(({ file: _file, ...row }) => row);
}
export async function prepareEditImages(scope: ImageScope, order: Detail, expected: QueuedImage[]) {
  if (expected.some(image => !order.items.some(item => item.itemId === image.itemId)))
    throw new LocalImageError('图片对应商品已移除，请移除这张暂存图片。');
  const copies = new Map<string, File>();
  for (const image of expected) copies.set(image.key, await copyEditFile(scope, image));
  return copies;
}

async function copyEditFile(scope: ImageScope, image: QueuedImage) {
  const row = await readDraftImage(scope, image.itemId, image.id);
  if (!row?.file || row.file.size !== image.size || row.key !== image.key || row.orderId)
    throw new LocalImageError('暂存图片缺失，请重新选择或移除缺失图片后保存。');
  try {
    return await readQueuedUpload(row);
  } catch {
    throw new LocalImageError(`${image.name}：暂存图片无法读取，请移除后重新选择。`);
  }
}

export async function commitEditImages(scope: ImageScope, order: Detail, expected: QueuedImage[], prepared?: Map<string, File>) {
  if (!expected.length) return;
  // 保存资料时复用本次校验生成的独立文件，恢复上传时才需要重新准备。
  const copies = prepared ?? await prepareEditImages(scope, order, expected);
  if (copies.size !== expected.length || expected.some(image => copies.get(image.key)?.size !== image.size))
    throw new LocalImageError('暂存图片已变化，请重新核对后保存。');
  await write(['files'], tx => {
    const store = tx.objectStore('files');
    for (const image of expected) {
      const request = store.get(image.key);
      request.onsuccess = () => {
        const row: StoredImage | undefined = request.result;
        if (!row || row.orderId || row.file?.size !== image.size || row.id !== image.id || row.itemId !== image.itemId
          || row.accountId !== scope.accountId || row.requestId !== scope.requestId
          || !order.items.some(item => item.itemId === image.itemId) || order.deletion || order.deleted) {
          tx.abort();
          return;
        }
        store.put({ ...row, file: copies.get(image.key)!, orderId: order.orderId });
        copies.delete(image.key);
      };
    }
  });
}

export async function removeEditImage(scope: ImageScope, image: QueuedImage) {
  if (image.accountId !== scope.accountId || image.requestId !== scope.requestId || image.orderId)
    throw new LocalImageError('只能移除本次编辑的暂存图片。');
  await write(['files'], tx => {
    const store = tx.objectStore('files'), request = store.get(key(scope, image.itemId, image.id));
    request.onsuccess = () => {
      const row = request.result as StoredImage | undefined;
      if (row && !row.orderId && row.accountId === scope.accountId && row.requestId === scope.requestId) store.delete(row.key);
    };
  });
}
