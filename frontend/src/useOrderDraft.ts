import { useCallback, useRef, useState } from 'react';
import { DraftConflict, OrderSubmissionSlot, decodeOrderDraft, forOrderDraftStorage, freshOrderDraft, hasDraftContent, hasSubmissionReview } from './orderDraftStorage';
import type { DraftCandidate, DraftEditor, DuplicateOrderMatch, OrderDraftRecord } from './orderDraftStorage';
import type { OrderDraft } from './orderForm';
import type { CreateOrderRequest } from './types';
import { localImageError, releaseWorkingDraftImages, removeDraftImage, removeDraftImages, restoreWorkingDraftImages, snapshotDraftImages, persistDraftImages } from './draftImages';
import type { StoredImage } from './draftImages';
import { CreationDraftConflict, readCreationDraft, removeCreationDraft, updateCreationDraft, DraftUpgradeBlocked } from './creationDraftStorage';
import type { SavedCreationDraft } from './creationDraftStorage';
import { randomUUID } from './uuid';

type SavedOrder = SavedCreationDraft<{ record: OrderDraftRecord; images: StoredImage[] }>;
const unreadableMessage = '当前页面无法读取已有草稿或图片。原记录已保留。请从“继续填写”恢复并重选异常图片。若草稿版本较新，请刷新页面。';
class UnreadableSavedOrder extends Error {}
function decodeSavedBody(record: unknown, accountId: string) {
  try {
    return decodeOrderDraft(JSON.stringify(record), accountId);
  } catch {
    return null;
  }
}
function hasDamagedBody(saved: SavedOrder, owner: string) {
  const record = saved.value?.record;
  return typeof saved.revision === 'string' && Boolean(saved.revision) && record?.accountId === owner
    && [1, 2, 3, 4, 5].includes(record.version) && !decodeSavedBody(record, owner);
}
function readableRecord(value: SavedOrder['value'] | undefined, accountId: string, allowImageRepair = false) {
  const record = decodeSavedBody(value?.record, accountId);
  if (!record) return null;
  if (!Array.isArray(value?.images)) return allowImageRepair ? { record, images: [] } : null;
  const expected = new Map(record.value.items.flatMap(item => (item.images ?? []).map(image =>
    [JSON.stringify([item.key, image.id]), image] as const)));
  const images: StoredImage[] = [];
  for (const row of value.images) {
    const key = JSON.stringify([row?.itemId, row?.id]);
    const image = expected.get(key);
    if (!image || !(row.file instanceof Blob) || row.accountId !== accountId || image.name !== row.name || image.type !== row.type
      || image.size !== row.size || row.file.size !== image.size || row.file.type !== image.type) {
      if (allowImageRepair) continue;
      return null;
    }
    expected.delete(key);
    images.push(row);
  }
  if (expected.size && !allowImageRepair) return null;
  return { record, images };
}
async function saveOrderSnapshot(accountId: string, revision: string | null, value: SavedOrder['value'], restoredRevision?: string) {
  await updateCreationDraft<SavedOrder['value']>(key(accountId), current => {
    if (current && !readableRecord(current.value, accountId, current.revision === restoredRevision)) throw new UnreadableSavedOrder();
    if ((current?.revision ?? null) !== revision) throw new CreationDraftConflict();
    return { revision: randomUUID(), value: { ...value, record: forOrderDraftStorage(value.record) } };
  });
}
const key = (accountId: string) => `order:${accountId}`;
const content = (record: OrderDraftRecord) => JSON.stringify([record.value, record.editor.text]);
const imageRefs = (draft: OrderDraft) => new Map(draft.items.flatMap(item =>
  (item.images ?? []).map(image => [image.id, item.key] as const)));
const conflictMessage = '其他标签页已更新草稿。再次保存将使用当前内容。';
const storageMessage = '草稿保存失败。请保留当前页面，检查浏览器存储空间后重试。';

export function useOrderDraft() {
  const [readBlocked, setReadBlocked] = useState(false);
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const [draft, setDraft] = useState<OrderDraftRecord | null>(null);
  const draftRef = useRef<OrderDraftRecord | null>(null);
  const [candidate, setCandidate] = useState<DraftCandidate | null>(null);
  const [saved, setSaved] = useState<SavedOrder | null>(null);
  const [damagedDraft, setDamagedDraft] = useState<SavedOrder | null>(null);
  const [error, setError] = useState('');
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const slot = useRef<OrderSubmissionSlot | null>(null);
  const entered = useRef(false);
  const generation = useRef(0);
  const active = useRef(false);
  const date = useRef('');
  const keyRevision = useRef<string | null>(null);
  const baseline = useRef('');
  const savedReviewImages = useRef(new Map<string, string>());
  const accountId = useRef('');
  const setLocal = useCallback((record: OrderDraftRecord | null) => { draftRef.current = record; setDraft(record); }, []);
  const deleteWorkingImages = useCallback((record: OrderDraftRecord) => {
    if (record.imageStorageUsed || record.value.items.some(item => item.images?.length)) {
      void removeDraftImages(record).catch(() => {
        if (accountId.current === record.accountId) setCleanupFailed(true);
      });
    }
  }, []);
  const leave = useCallback(() => {
    generation.current++;
    entered.current = false;
    setDamagedDraft(null); setSaved(null); setCandidate(null); setRestored(false);
    const current = draftRef.current;
    setLocal(null);
    if (current && hasSubmissionReview(current)) {
      for (const [id, itemId] of imageRefs(current.value)) {
        if (!savedReviewImages.current.has(id)) void removeDraftImage(current, itemId, id).catch(() => {});
      }
      releaseWorkingDraftImages(current);
    } else if (current?.pending || current?.createdOrderId) releaseWorkingDraftImages(current);
    else if (current) deleteWorkingImages(current);
    savedReviewImages.current.clear();
  }, [setLocal, deleteWorkingImages]);
  const suspend = useCallback(() => { entered.current = false; generation.current++; setDamagedDraft(null); setSaved(null); setCandidate(null); }, []);
  const start = useCallback(() => {
    const value = freshOrderDraft(accountId.current, date.current);
    baseline.current = content(value);
    setDamagedDraft(null); setSaved(null); setCandidate(null); setRestored(false); setLocal(value);
  }, [setLocal]);

  const open = useCallback((id: string, canEnter: boolean, selectedDate?: string) => {
    if (accountId.current !== id || canEnter !== Boolean(slot.current)) {
      leave();
      accountId.current = id; slot.current = canEnter ? new OrderSubmissionSlot(id) : null;
      setError(''); setCleanupFailed(false);
    }
    if (!canEnter || selectedDate === undefined || entered.current) return;
    setReadBlocked(false);
    entered.current = true; date.current = selectedDate;
    const run = ++generation.current;
    if (draftRef.current) return; // 同账号登录恢复时保留当前页的输入。
    setError('');
    const pendingSlot = slot.current!;
    void (async () => {
      let legacy: DraftCandidate | undefined;
      try {
        try { legacy = await pendingSlot.read(); }
        catch (failure) {
          if (failure instanceof DraftUpgradeBlocked) throw failure;
          if (generation.current !== run) return;
          setError('本机提交恢复记录无法读取，提交前请检查浏览器存储权限。');
        }
        if (generation.current !== run) return;
        if (legacy?.invalid) { setCandidate(legacy); return; }
        if (legacy?.record && (legacy.record.pending || legacy.record.createdOrderId || hasSubmissionReview(legacy.record))) {
          if (hasSubmissionReview(legacy.record)) {
            baseline.current = content(legacy.record);
            savedReviewImages.current = imageRefs(legacy.record.value);
          }
          setLocal(legacy.record); setRestored(true);
          setError(legacy.migrationDeferred ? '旧待确认记录暂未迁移，原单已保留。请用页面上的重试按钮继续。' : '');
          return;
        }
        let found = await readCreationDraft<SavedOrder['value']>(key(id));
        if (generation.current !== run) return;
        const record = legacy?.record;
        if (record && hasDraftContent(record) && !found) {
          // 旧版本的本机自动草稿迁移到同账号的新建槽。
          const images = await snapshotDraftImages(record);
          if (generation.current !== run) return;
          try { await saveOrderSnapshot(id, null, { record, images }); }
          catch (failure) { if (!(failure instanceof CreationDraftConflict)) throw failure; }
          found = await readCreationDraft<SavedOrder['value']>(key(id));
          if (found?.value.record.requestId === record.requestId) {
            try { pendingSlot.legacy.remove(); deleteWorkingImages(record); }
            catch { /* 新草稿已经保存，旧记录留待下次核对。 */ }
          }
        }
        if (generation.current !== run) return;
        keyRevision.current = found?.revision ?? null;
        if (found) setSaved(found);
        else start();
      } catch (failure) {
        if (generation.current !== run) return;
        if (failure instanceof DraftUpgradeBlocked) setReadBlocked(true);
        else if (legacy?.record) setCandidate(legacy);
        else start();
        setError(failure instanceof DraftUpgradeBlocked ? failure.message : '本机草稿无法读取，请检查浏览器存储权限。');
      }
    })();
  }, [leave, start, setLocal, deleteWorkingImages]);

  const accept = useCallback(() => {
    if (active.current || !saved) return;
    const validated = readableRecord(saved.value, accountId.current, true);
    if (!validated) {
      if (hasDamagedBody(saved, accountId.current)) {
        setDamagedDraft(saved);
        setError('这份草稿的表单内容已损坏，无法恢复。');
      } else setError(unreadableMessage);
      return;
    }
    const { record, images } = validated;
    const copy = { ...record, requestId: randomUUID(), idempotencyKey: record.idempotencyKey || record.requestId, savedRevision: saved.revision };
    restoreWorkingDraftImages(copy, images);
    baseline.current = content(copy);
    setLocal(copy); setSaved(null); setRestored(true); setError('');
  }, [saved, setLocal]);
  const discardDamaged = async () => {
    if (!saved || damagedDraft !== saved || active.current) return;
    if (!window.confirm('确定放弃这份损坏的草稿及其参考图片，重新填写订单？')) return;
    const owner = accountId.current;
    const run = generation.current;
    active.current = true; setBusy(true);
    try {
      const latest = await updateCreationDraft<SavedOrder['value']>(key(owner), current => {
        if (current && current.revision === saved.revision && hasDamagedBody(current, owner)) return null;
        return current;
      });
      if (generation.current !== run) return;
      setDamagedDraft(null);
      keyRevision.current = latest?.revision ?? null;
      if (latest) {
        setSaved(latest);
        setError('其他标签页已更新草稿，请重新核对。');
      } else {
        setError('');
        start();
      }
    } catch {
      if (generation.current === run) setError('未能清除损坏的草稿，请重试。');
    } finally { active.current = false; setBusy(false); }
  };

  const acceptLegacy = useCallback(() => {
    const record = candidate?.record;
    if (!record) return;
    // 旧图片缺失时仍可恢复原表单，移除缺失图片后手动保存。
    setLocal(record); setCandidate(null); setRestored(true);
  }, [candidate, setLocal]);

  const needsSave = useCallback(() => {
    const record = draftRef.current;
    return Boolean(record && !record.pending && !record.createdOrderId && content(record) !== baseline.current);
  }, []);

  const persist = useCallback(async (record: OrderDraftRecord, expectedRevision?: string, clean = false) => {
    const storage = slot.current;
    try {
      if (!storage || storage.accountId !== record.accountId) return false;
      const next = await storage.write(record, expectedRevision);
      if (storage !== slot.current) return false;
      if (expectedRevision !== undefined) {
        const nextImages = imageRefs(next.value);
        for (const [id, itemId] of savedReviewImages.current) {
          if (!nextImages.has(id)) void removeDraftImage(next, itemId, id).catch(() => {});
        }
        savedReviewImages.current = clean ? nextImages : new Map();
      }
      if (clean) baseline.current = content(next);
      setLocal(next); setError('');
      return true;
    } catch (failure) {
      setError(failure instanceof DraftUpgradeBlocked ? failure.message : failure instanceof DraftConflict ? '此账号另有订单结果待确认，请回到原标签页核对。' : '本机提交记录保存失败，请检查浏览器存储后重试。');
      return false;
    }
  }, [setLocal]);

  const save = useCallback(async () => {
    const current = draftRef.current;
    if (active.current || !current || current.pending || current.createdOrderId) return false;
    const run = generation.current, revision = keyRevision.current;
    active.current = true; setBusy(true); setError('');
    try {
      if (hasSubmissionReview(current)) {
        await persistDraftImages(current);
        if (run !== generation.current) return false;
        return await persist({ ...current, editor: { ...current.editor, scrollY: window.scrollY } }, current.revision, true);
      }
      const images = await snapshotDraftImages(current);
      if (run !== generation.current) return false;
      const record = { ...current, revision: randomUUID(), updatedAt: new Date().toISOString(), idempotencyKey: randomUUID(), savedRevision: undefined,
        editor: { ...current.editor, scrollY: window.scrollY } };
      await saveOrderSnapshot(current.accountId, revision, { record, images }, current.savedRevision);
      return run === generation.current;
    } catch (failure) {
      if (run !== generation.current) return false;
      if (failure instanceof CreationDraftConflict) {
        try {
          const latest = await readCreationDraft(key(current.accountId));
          if (run !== generation.current) return false;
          if (latest && !readableRecord(latest.value as SavedOrder['value'], current.accountId)) {
            setError('其他标签页保存了当前页面无法读取的草稿，请更新页面。');
            return false;
          }
          keyRevision.current = latest?.revision ?? null;
          setError(conflictMessage);
          return false;
        } catch { /* 输入仍保留在页面。 */ }
      }
      setError(failure instanceof UnreadableSavedOrder ? unreadableMessage : failure instanceof DraftUpgradeBlocked ? failure.message
        : failure instanceof DOMException ? storageMessage : localImageError(failure));
      return false;
    } finally { active.current = false; setBusy(false); }
  }, [persist]);

  const change = useCallback((value: OrderDraft, editor?: Partial<DraftEditor>, retainRemovedImages = false) => {
    const before = draftRef.current;
    if (!before || active.current || before.pending || before.createdOrderId) return false;
    const duplicateReview = before.duplicateReview?.state === 'REQUIRED' && value !== before.value
      ? { state: 'EDITING' } as const : before.duplicateReview;
    let packageImageReview = before.packageImageReview;
    if (packageImageReview?.itemId && !value.items.some(item => item.key === packageImageReview?.itemId && item.packageImage))
      packageImageReview = {};
    setLocal({ ...before, value, duplicateReview, packageImageReview, imageStorageUsed: before.imageStorageUsed || value.items.some(item => item.images?.length), editor: { ...before.editor, ...editor } });
    if (!retainRemovedImages) for (const item of before.value.items) for (const image of item.images ?? []) {
      if (!savedReviewImages.current.has(image.id)
        && !value.items.some(next => next.key === item.key && next.images?.some(nextImage => nextImage.id === image.id))) {
        void removeDraftImage(before, item.key, image.id).catch(() => {});
      }
    }
    return true;
  }, [setLocal]);
  const changeEditor = useCallback((editor: Partial<DraftEditor>) => {
    if (draftRef.current) change(draftRef.current.value, editor);
  }, [change]);

  const prepare = useCallback(async (request: CreateOrderRequest) => {
    const current = draftRef.current;
    if (!current) return false;
    if (!current.pending && !current.createdOrderId) {
      try { await persistDraftImages(current); }
      catch (failure) { setError(localImageError(failure)); return false; }
      if (draftRef.current !== current) return false;
    }
    const review = current.duplicateReview?.state === 'REQUIRED' ? current.duplicateReview : undefined;
    return persist({ ...current, duplicateReview: undefined, packageImageReview: undefined, pending: current.pending ?? review?.request ?? request,
      pendingDuplicateCheck: current.pending ? current.pendingDuplicateCheck : review?.match.token },
    hasSubmissionReview(current) ? current.revision : undefined);
  }, [persist]);
  const requireDuplicateReview = useCallback(async (attempt: OrderDraftRecord, match: DuplicateOrderMatch | undefined) => {
    if (draftRef.current !== attempt || !attempt.pending || attempt.createdOrderId) return false;
    return persist({ ...attempt, pending: undefined, pendingDuplicateCheck: undefined,
      duplicateReview: match ? { state: 'REQUIRED', request: attempt.pending, match } : { state: 'EDITING' } },
    attempt.revision, true);
  }, [persist]);
  const requirePackageImageReview = useCallback(async (attempt: OrderDraftRecord, data: unknown) => {
    if (draftRef.current !== attempt || !attempt.pending || attempt.createdOrderId) return false;
    const itemId = data && typeof data === 'object' && 'itemId' in data ? data.itemId : undefined;
    const review = typeof itemId === 'string' && Object.hasOwn(attempt.pending.packageImages ?? {}, itemId) ? { itemId } : {};
    return persist({ ...attempt, pending: undefined, pendingDuplicateCheck: undefined, packageImageReview: review },
      attempt.revision, true);
  }, [persist]);
  const created = useCallback(async (attempt: OrderDraftRecord, orderId: string) => {
    return draftRef.current === attempt ? persist({ ...attempt, createdOrderId: orderId }) : false;
  }, [persist]);
  const removePending = useCallback(async (current: OrderDraftRecord | null, discard = false) => {
    const storage = slot.current;
    if (!storage) return false;
    try {
      await storage.remove(current, discard);
      return true;
    } catch { setError('本机提交记录未能清理，请核对原订单后重试。'); return false; }
  }, []);
  const rejected = useCallback(async (attempt: OrderDraftRecord) => {
    if (draftRef.current === attempt && await removePending(attempt, true) && draftRef.current === attempt)
      setLocal({ ...attempt, pending: undefined, pendingDuplicateCheck: undefined });
  }, [setLocal, removePending]);
  const clear = useCallback(async () => {
    const current = draftRef.current;
    if (!current) return false;
    try {
      if (current.savedRevision) await removeCreationDraft(key(current.accountId), current.savedRevision);
    } catch { setError('订单已创建，本机草稿清理失败，请重试确认。'); return false; }
    if (!await removePending(current)) return false;
    if (draftRef.current === current) setLocal(null);
    deleteWorkingImages(current);
    return true;
  }, [setLocal, deleteWorkingImages, removePending]);
  const discard = useCallback(async () => {
    const current = draftRef.current || candidate?.record || null;
    const owner = slot.current;
    if (!await removePending(current, true) || slot.current !== owner) return false;
    if (current) deleteWorkingImages(current);
    savedReviewImages.current.clear();
    setLocal(null);
    entered.current = false;
    open(accountId.current, true, date.current);
    return true;
  }, [candidate, deleteWorkingImages, removePending, open, setLocal]);

  const retryRead = () => { entered.current = false; open(accountId.current, true, date.current); };
  return { discardDamaged: saved && saved === damagedDraft ? discardDamaged : undefined, readBlocked, retryRead, restored, draft, draftRef, candidate, saved, error, cleanupFailed, busy, open, leave, suspend, start, accept, acceptLegacy,
    save, needsSave, change, changeEditor, prepare, requireDuplicateReview, requirePackageImageReview, created, clear, rejected, discard, hasSaved: keyRevision.current !== null };
}
