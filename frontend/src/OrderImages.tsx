import { readEditManifest, writeEditManifest } from './editImageSession';
import { createRef, type ReactNode, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Images, Plus, Trash, X } from '@phosphor-icons/react';
import { ApiError, errorText, uploadOrderImage, readQuery, writeRequest } from './api';
import { time } from './dates';
import { loadImagePreview, whenImageVisible } from './imagePreview';
import { readQueuedUpload, replaceQueuedImage, UnreadableQueuedImage, editImageQueue, validateEditImages, commitEditImages, removeDraftImages, removeEditImage, imageQueue, imageQueueMetadata, localImageError, readDraftImage, removeQueuedImage, saveDraftImages, pauseDeniedUploads, updateQueuedImage } from './draftImages';
import type { ImageScope, QueuedImage } from './draftImages';
import { synchronize } from './realtime';
import type { Detail, OrderImage } from './types';
import { ErrorNotice } from './ui';

function ImageTile({ image, scope, blocked, remove, productionView, recycle, caption = 'full' }: {
  recycle: boolean; image: OrderImage; scope: string; blocked: boolean; remove?: () => void; productionView?: boolean; caption?: 'full' | 'scope' | 'none' }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const sized = Number.isInteger(image.width) && image.width > 0 && Number.isInteger(image.height) && image.height > 0;
  const tile = useRef<HTMLLIElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [nearby, setNearby] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [measuredRatio, setMeasuredRatio] = useState<string>();
  const ratio = sized ? `${image.width} / ${image.height}` : measuredRatio;
  const watchDistance = recycle && typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!watchDistance || !tile.current) return;
    const observer = new IntersectionObserver(entries => setNearby(entries[entries.length - 1].isIntersecting),
      { rootMargin: '400px' });
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [watchDistance]);
  const keepPreview = !watchDistance || nearby || previewOpen;
  useEffect(() => {
    setUrl(''); setError(null);
    if (!keepPreview) return;
    const load = () => loadImagePreview(image.orderId, image.imageId, setUrl, setError);
    return watchDistance ? load() : whenImageVisible(tile.current, load);
  }, [image.orderId, image.imageId, attempt, keepPreview, watchDistance]);
  return <li className="reference-image" ref={tile}>
    {url ? (
      <button className="image-thumbnail" aria-label={`查看大图：${image.filename}`} onClick={() => { dialog.current?.showModal(); setPreviewOpen(true); }}>
        <img src={url} alt={image.filename} width={sized ? image.width : undefined} height={sized ? image.height : undefined}
          onLoad={event => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (recycle && !sized && naturalHeight) setMeasuredRatio(`${naturalWidth} / ${naturalHeight}`);
          }} />
      </button>
    ) : (
      <div className={ratio && !error ? 'image-placeholder sized-placeholder' : 'image-placeholder'}
        style={ratio && !error ? { aspectRatio: ratio } : undefined}>
        {error ? <><span>{errorText(error)}</span><button className="text-button" onClick={() => setAttempt(value => value + 1)}>重试读取</button></> : '正在读取图片…'}
      </div>
    )}
    {(caption !== 'none' || remove) && <div className="image-caption">
      {caption !== 'none' && <strong className="image-scope">{scope}</strong>}
      {caption === 'full' && <><span className="image-filename" title={image.filename}>{image.filename}</span>{!productionView && <span>{image.uploaderNameSnapshot} · <time dateTime={image.uploadedAt}>{time(image.uploadedAt, true)}</time></span>}</>}
      {remove && <button className="text-button danger" disabled={blocked} aria-label={`移除图片：${image.filename}`} onClick={remove}><Trash />移除</button>}
    </div>}
    <dialog ref={dialog} onClose={() => setPreviewOpen(false)} className="order-image-dialog" aria-label={`参考图片：${image.filename}`} onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
      <button className="icon-button" aria-label="关闭大图" onClick={() => dialog.current?.close()}><X size={24} /></button>
      {url && <img src={url} alt={image.filename} />}
    </dialog>
  </li>;
}

function needsNewFile(image: QueuedImage) {
  // 旧版队列只保存了用户看到的错误文案。
  return image.needsNewFile ?? (image.error === '图片为空或已损坏，请重新选择。');
}

function QueuedImageTile({ image, busy, retry, retrying, replace, remove }: {
  image: QueuedImage; busy: boolean; retry?: () => void; retrying?: boolean;
  replace?: (file: File) => void; remove: () => void;
}) {
  const [url, setUrl] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let cancelled = false, url = '';
    void readDraftImage(image, image.itemId, image.id).then(row => {
      if (!cancelled && row) { url = URL.createObjectURL(row.file); setUrl(url); }
    }).catch(() => {});
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [image.key]);
  return <li className="reference-image">
    {url && <img className="draft-image-thumbnail" src={url} alt={image.name} />}
    <div className="image-caption">
      <span className="image-filename">{image.name}</span>
      <span role="status">{retrying ? '正在重试…' : image.error || '等待上传'}</span>
      {replace && <span>请从相册或文件中选择 JPG 或 PNG 图片，每张不超过 5 MiB。</span>}
      <div className="actions">
        {replace ? <>
          <button type="button" className="text-button" disabled={busy} onClick={() => picker.current?.click()}>重新选择图片</button>
          <input ref={picker} type="file" className="sr-only" tabIndex={-1} aria-label={`替换图片：${image.name}`}
            accept="image/jpeg,image/png,.jpg,.jpeg,.png" onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) replace(file);
            }} />
        </> : retry && <button type="button" className="text-button" disabled={busy} onClick={retry}>重试上传</button>}
        <button type="button" className="text-button danger" disabled={busy} onClick={remove}>{image.orderId ? '移除待上传图片' : '移除暂存图片'}</button>
      </div>
    </div>
  </li>;
}

export interface EditImageActions { hasImages: () => boolean; validate: () => Promise<void>; commit: (order: Detail) => Promise<void>; discard: () => Promise<void> }
export function OrderImages({ order, children, stacked, editingItemId, accountId, canUpload, canDelete, blocked, onDraftChange, onWritingChange, productionView = false, hideImageManagement = false, compact = false, ownerSession, editSession, editActions, recover }: {
  ownerSession?: string; recover?: (session: string) => void; editSession?: string; editActions?: { current: EditImageActions | null };
  compact?: boolean; productionView?: boolean; hideImageManagement?: boolean; order: Detail;
  stacked: boolean; editingItemId?: string;
  children: (imagesFor: (itemId?: string) => ReactNode) => ReactNode; accountId: string; canUpload: boolean; canDelete: boolean;
  blocked: boolean; onDraftChange: (dirty: boolean) => void; onWritingChange: (pending: boolean) => void;
}) {
  const client = useQueryClient(), id = order.orderId;
  const imageKey = ['order', id, 'images'];
  const query = useQuery({ queryKey: imageKey, queryFn: ({ signal }) => readQuery<OrderImage[]>(`/orders/${id}/images`, signal) });
  const localKey = ['local-order-images', accountId, id];
  const local = useQuery({ queryKey: localKey, queryFn: () => imageQueueMetadata(accountId, id), enabled: Boolean(accountId), staleTime: 0, networkMode: 'always' });
  const stagedKey = ['edit-order-images', accountId, id];
  const staged = useQuery({ queryKey: stagedKey, queryFn: () => editImageQueue(accountId, id), enabled: Boolean(accountId), staleTime: 0 });
  const scope: ImageScope | undefined = ownerSession ? { accountId, requestId: `edit:${id}:${ownerSession}` } : undefined;
  const [expected, setExpected] = useState<QueuedImage[]>([]);
  const [manifestError, setManifestError] = useState('');
  useEffect(() => {
    try { setExpected(scope ? readEditManifest(scope) : []); setManifestError(''); }
    catch { setManifestError('未能读取待上传的图片，请重新选择。'); }
  }, [accountId, id, ownerSession]);
  const remember = (rows: QueuedImage[]) => {
    setExpected(rows);
    if (scope) writeEditManifest(scope, rows);
  };
  const selected = expected;
  if (editActions) editActions.current = {
    hasImages: () => selected.length > 0,
    validate: async () => {
      if (selected.length || manifestError) resetImageFeedback(selected[0]?.itemId);
      try {
        if (manifestError) throw new Error(manifestError);
        if (scope) await validateEditImages(scope, order, selected);
      } catch (failure) { setError(manifestError || localImageError(failure)); throw failure; }
    },
    commit: async latest => {
      if (!scope || !selected.length) return;
      await commitEditImages(scope, latest, selected);
      remember([]);
      await client.invalidateQueries({ queryKey: stagedKey });
      await client.invalidateQueries({ queryKey: localKey });
      const uploaded = await upload((await imageQueue(accountId, id)).filter(row => row.requestId === scope.requestId), true);
      if (!uploaded) throw new Error('部分图片未上传');
    },
    discard: async () => {
      if (!selected.length && !manifestError) return;
      resetImageFeedback(selected[0]?.itemId);
      try {
        if (manifestError) throw new Error(manifestError);
        if (scope) await removeDraftImages(scope);
        remember([]); await client.invalidateQueries({ queryKey: stagedKey });
      } catch (failure) { setError('暂存图片未能清理，编辑内容已保留，请重试取消。'); throw failure; }
    },
  };
  const [saving, setSaving] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const active = useRef<AbortController | null>(null), alive = useRef(true);
  const [feedbackItemId, setFeedbackItemId] = useState<string | null>();
  const [retryingKey, setRetryingKey] = useState('');
  const attempted = useRef(new Set<string>());
  const history = (query.data || []).filter(image => !image.itemId || !order.items.some(item => item.itemId === image.itemId));
  const orphanQueue = (local.data || []).filter(image => !order.items.some(item => item.itemId === image.itemId));
  const orderBusy = blocked || saving;
  function resetImageFeedback(itemId?: string | null) {
    setFeedbackItemId(itemId);
    setNotice('');
    setError('');
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; active.current?.abort(); onWritingChange(false); }; }, [onWritingChange]);
  useEffect(() => { onDraftChange(Boolean(expected.length)); }, [expected, onDraftChange]);
  async function refresh() {
    await Promise.all([client.invalidateQueries({ queryKey: localKey }), synchronize(client, id)]);
  }
  async function upload(rows: QueuedImage[], savingEdit = false, retryingKey = '') {
    if (!rows.length) return true;
    if (active.current || !savingEdit && (blocked || editSession) || !canUpload) return false;
    resetImageFeedback(rows[0].itemId);
    const controller = new AbortController(); active.current = controller; setSaving(true); onWritingChange(true);
    setRetryingKey(retryingKey);
    const uploaded: OrderImage[] = [];
    let failed = false;
    const run = async () => {
      for (const [index, row] of rows.entries()) {
        if (controller.signal.aborted) return;
        attempted.current.add(row.key);
        const existing = (await imageQueue(accountId, id)).find(image => image.key === row.key);
        // 另一标签页可能在本页等待上传锁时暂停了该图片。
        if (!existing || (existing.error && !retryingKey && !savingEdit)) continue;
        try {
          if (!order.items.some(item => item.itemId === existing.itemId)) throw new Error('对应商品已移除，请移除此待上传图片。');
          const image = await uploadOrderImage(id, await readQueuedUpload(existing), existing.itemId, controller.signal, existing.id);
          await removeQueuedImage(existing);
          uploaded.push(image);
        } catch (failure) {
          if (controller.signal.aborted) return;
          failed = true;
          const unreadable = failure instanceof UnreadableQueuedImage;
          const chooseAgain = unreadable || failure instanceof ApiError &&
            ['INVALID_IMAGE', 'UNSUPPORTED_IMAGE_FORMAT', 'IMAGE_TOO_LARGE', 'IMAGE_DIMENSIONS_EXCEEDED'].includes(failure.code);
          const message = unreadable || failure instanceof Error && failure.message.startsWith('对应商品') ? failure.message : errorText(failure);
          if (failure instanceof ApiError && failure.status === 403) {
            const remaining = rows.slice(index);
            for (const image of remaining) attempted.current.add(image.key);
            // 刷新权限可能立即卸载详情页，必须先提交整批状态。
            try { await pauseDeniedUploads(remaining, message); }
            finally { void client.invalidateQueries({ queryKey: ['me'], exact: true }); }
            return;
          }
          await updateQueuedImage(existing, message, chooseAgain);
        }
      }
    };
    try {
      if (navigator.locks) await navigator.locks.request(`wuhou:images:${accountId}:${id}`, { signal: controller.signal }, run);
      else await run();
      if (alive.current && !controller.signal.aborted) setNotice(failed ? '' : '图片已上传。');
    } catch (failure) { failed = true; if (alive.current && !controller.signal.aborted) setError(localImageError(failure)); }
    finally {
      try {
        if (alive.current && !controller.signal.aborted) await client.invalidateQueries({ queryKey: localKey });
        if (uploaded.length && !controller.signal.aborted) {
          await client.cancelQueries({ queryKey: imageKey, exact: true });
          if (!controller.signal.aborted) client.setQueryData<OrderImage[]>(imageKey, images => {
            const byId = new Map([...(images ?? []), ...uploaded].map(image => [image.imageId, image]));
            // 接口按 UTC 上传时间和 ID 排序，去掉末尾 Z 后保留小数秒精度。
            return [...byId.values()].sort((a, b) => a.uploadedAt.replace(/Z$/, '').localeCompare(b.uploadedAt.replace(/Z$/, ''))
              || a.imageId.localeCompare(b.imageId));
          });
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          if (alive.current) {
            setRetryingKey(''); setSaving(false); onWritingChange(false);
            // 远端补读在离线时可能暂停，本机队列结算后即可离开工作台。
            void synchronize(client, id);
          }
        }
      }
    }
    return !failed && !controller.signal.aborted;
  }
  useEffect(() => {
    const pending = (local.data || []).filter(image => !image.error && !attempted.current.has(image.key));
    if (pending.length && !orderBusy && !editSession && canUpload) void upload(pending);
  }, [local.data, orderBusy, canUpload, editSession]);
  async function replaceFile(image: QueuedImage, file: File, sameEdit: boolean) {
    if (orderBusy || active.current || !canUpload || (editSession && !sameEdit)) return;
    resetImageFeedback(image.itemId);
    setSaving(true); onWritingChange(true);
    try {
      const replacement = await replaceQueuedImage(image, file);
      await client.invalidateQueries({ queryKey: localKey });
      if (alive.current) await upload([replacement], sameEdit);
    } catch (failure) { if (alive.current) setError(localImageError(failure)); }
    finally { if (alive.current) { setSaving(false); onWritingChange(false); } }
  }
  async function remove(image: OrderImage) {
    if (orderBusy || active.current || editSession || !canDelete || !window.confirm(`移除参考图片「${image.filename}」？历史记录会保留。`)) return;
    resetImageFeedback(image.itemId);
    const controller = new AbortController(); active.current = controller; setSaving(true); onWritingChange(true);
    try {
      await writeRequest(`/orders/${id}/images/${image.imageId}`, { method: 'DELETE', signal: controller.signal });
      await client.cancelQueries({ queryKey: imageKey, exact: true });
      client.setQueryData<OrderImage[]>(imageKey, images => images?.filter(row => row.imageId !== image.imageId));
      if (alive.current) setNotice('参考图片已移除。');
    } catch (failure) { if (alive.current && !controller.signal.aborted) setError(errorText(failure)); }
    finally {
      active.current = null;
      if (alive.current) {
        // 补读可能在离线时暂停，删除操作结束后释放写入状态。
        void refresh();
        setSaving(false); onWritingChange(false);
      }
    }
  }
  async function resumeUpload(row: QueuedImage) {
    if (orderBusy || active.current || editSession || !canUpload) return;
    resetImageFeedback(row.itemId);
    const controller = new AbortController(); active.current = controller; setSaving(true); onWritingChange(true);
    try {
      let latest: Detail;
      try { latest = await readQuery<Detail>(`/orders/${id}`, controller.signal); }
      catch (failure) {
        if (alive.current && !controller.signal.aborted) setError(errorText(failure));
        return;
      }
      controller.signal.throwIfAborted();
      await commitEditImages(row, latest, selected);
      remember([]);
      void client.invalidateQueries({ queryKey: stagedKey });
      void client.invalidateQueries({ queryKey: localKey });
    } catch (failure) { if (alive.current && !controller.signal.aborted) setError(localImageError(failure)); }
    finally {
      active.current = null;
      if (alive.current) { setSaving(false); onWritingChange(false); }
    }
  }
  async function removeLocal(image: QueuedImage) {
    if (saving || active.current || image.accountId !== accountId || (!image.orderId && image.requestId.startsWith(`edit:${id}:`) && image.requestId !== scope?.requestId) || (editSession && image.orderId && image.requestId !== scope?.requestId)) return;
    resetImageFeedback(image.itemId);
    try { if (!image.orderId && scope) await removeEditImage(scope, image); else await removeQueuedImage(image); if (!image.orderId) remember(expected.filter(row => row.key !== image.key)); await client.invalidateQueries({ queryKey: localKey }); await client.invalidateQueries({ queryKey: stagedKey }); }
    catch { setError('本机待上传图片未能移除，请重试。'); }
  }
  // 图片队列、暂存和上传只维护一份，按商品分别显示。
  return children(itemId => {
    const input = createRef<HTMLInputElement>();
    const suffix = stacked ? `-${itemId}` : '';
    const showHistory = !stacked || itemId === order.items.at(-1)?.itemId;
    const showFeedback = !stacked || (feedbackItemId && order.items.some(item => item.itemId === feedbackItemId)
      ? itemId === feedbackItemId : showHistory);
    const busy = orderBusy || Boolean(editingItemId && editingItemId !== itemId);
    const product = itemId ? order.items.find(item => item.itemId === itemId) : order.items[0];
    const currentImages = (query.data || []).filter(image => image.itemId === product?.itemId);
    const currentQueue = (local.data || []).filter(image => image.itemId === product?.itemId);
    const currentStaged = selected.filter(row => row.itemId === product?.itemId);
    const count = currentImages.length + currentQueue.length + currentStaged.length;
    async function select(files: File[]) {
      if (!ownerSession || manifestError || !product || busy || !canUpload || !files.length || !query.data || !local.data || !staged.data) return;
      resetImageFeedback(itemId);
      if (count + files.length > 5) { setError(`每个商品最多 5 张图片，还可添加 ${Math.max(0, 5 - count)} 张。`); return; }
      setSaving(true); onWritingChange(true);
      try {
        const saved = await saveDraftImages((editSession ? scope : undefined) || { accountId, requestId: `order:${id}` }, product.itemId, files, editSession ? undefined : id);
        if (editSession && scope) remember([...expected, ...saved.map(image => ({ ...image, ...scope, itemId: product.itemId, key: JSON.stringify([scope.accountId, scope.requestId, product.itemId, image.id]) }))]);
        await client.invalidateQueries({ queryKey: stagedKey });
        await client.invalidateQueries({ queryKey: localKey });
      } catch (failure) { setError(localImageError(failure)); }
      finally { if (alive.current) { setSaving(false); onWritingChange(false); } }
    }
    return <section id={`order-reference-images${suffix}`} tabIndex={-1} className={`${compact ? '' : 'panel '}reference-images${hideImageManagement ? ' reference-image-gallery' : ''}`} aria-labelledby={`reference-images-title${suffix}`}>
      {hideImageManagement ? <h2 id={`reference-images-title${suffix}`} className="sr-only">图片</h2> : (
        <div className="section-heading"><h2 id={`reference-images-title${suffix}`}><Images />{compact ? '图片' : productionView ? '款式图片' : '参考图片'}</h2><div className="item-heading-actions"><span className="muted">{currentImages.length} / 5 张{currentQueue.length > 0 && ` · ${currentQueue.length} 张待上传`}{currentStaged.length > 0 && ` · ${currentStaged.length} 张待保存`}</span>{canUpload && <button type="button" className="secondary compact" disabled={busy || !ownerSession || Boolean(manifestError) || !product || count >= 5 || !query.data || !local.data || !staged.data} onClick={() => input.current?.click()}><Plus />添加图片</button>}</div></div>
      )}
      {!hideImageManagement && <input className="sr-only" tabIndex={-1} aria-label="选择当前商品图片" ref={input} type="file" multiple accept="image/jpeg,image/png,.jpg,.jpeg,.png" disabled={busy || !canUpload} onChange={event => {
        void select(Array.from(event.target.files || []));
        event.target.value = '';
      }} />}
      <ErrorNotice error={query.error} retry={() => void query.refetch()} />
      {local.error && <p className="notice error" role="alert">本机待上传图片无法读取。<button type="button" className="text-button" onClick={() => void local.refetch()}>重试读取</button></p>}
      {editSession && currentStaged.length > 0 && <p className="form-help">保存修改后上传图片。</p>}
      {manifestError && <p className="notice error" role="alert">{manifestError}</p>}
      {staged.error && <p className="notice error" role="alert">编辑图片暂存无法读取，请重试。<button type="button" onClick={() => void staged.refetch()}>重试读取</button></p>}
      {selected.filter(row => order.items.some(item => item.itemId === row.itemId) && ((!stacked && !editSession) || row.itemId === product?.itemId)).map(row => <div key={row.key} className="staged-edit-image">
        <ul className="staged-image-list"><QueuedImageTile image={{ ...row, error: row.requestId === scope?.requestId ? '待保存：保存修改后上传' : '发现上次编辑暂存的图片，请先核对订单资料' }} busy={busy} remove={() => void removeLocal(row)} /></ul>
        {!editSession && recover && <button type="button" className="secondary" disabled={busy} onClick={() => recover(row.requestId.slice(`edit:${id}:`.length))}>继续编辑并恢复图片</button>}
        {(!editSession || row.requestId !== scope?.requestId) && <button type="button" className="secondary" disabled={busy || Boolean(editSession) || !canUpload} onClick={() => void resumeUpload(row)}>继续上传图片</button>}
      </div>)}
      {query.isPending || currentImages.length + currentQueue.length === 0 ? (
        <div className="image-preview-empty">
          <p className="image-placeholder" role={query.isPending ? 'status' : undefined}>
            {query.isPending ? '正在读取图片…' : currentStaged.length ? '以上图片尚未保存。' : '该商品暂无款式图片。'}
          </p>
        </div>
      ) : <ul className="image-grid">{currentImages.map(image => <ImageTile key={image.imageId} recycle={stacked} image={image} scope={product?.name || '商品图片'} blocked={busy || Boolean(editSession) || !canDelete} productionView={productionView} caption="none" remove={hideImageManagement || !canDelete ? undefined : () => void remove(image)} />)}{currentQueue.map(image => {
        const sameEdit = Boolean(editSession && image.requestId === scope?.requestId);
        return <QueuedImageTile key={image.key} image={image} busy={busy || Boolean(editSession && !sameEdit) || !canUpload}
          retrying={retryingKey === image.key} replace={needsNewFile(image) ? file => void replaceFile(image, file, sameEdit) : undefined}
          retry={() => void upload([image], sameEdit, image.key)} remove={() => void removeLocal(image)} />;
      })}</ul>}
      {!hideImageManagement && currentImages.length >= 5 && <p className="form-help">该商品已达上限，移除到 5 张以下可继续添加。历史图片保留。</p>}
      {showHistory && <>
        {history.length > 0 && <div className="historical-images"><h3>历史图片</h3>{!hideImageManagement && <p className="form-help">未关联商品或原商品已移除的图片。</p>}<ul className="image-grid">{history.map(image => <ImageTile key={image.imageId} recycle={stacked} image={image} scope={image.itemId ? '已移除商品' : '整单历史图片'} blocked={busy || Boolean(editSession) || !canDelete} productionView={productionView} caption={hideImageManagement ? 'scope' : 'full'} remove={hideImageManagement || !canDelete ? undefined : () => void remove(image)} />)}</ul></div>}
        {orphanQueue.length > 0 && <div className="notice error"><p>以下待上传图片的商品已移除，请核对后移除本机图片。</p><ul className="image-grid">{orphanQueue.map(image => <QueuedImageTile key={image.key} image={image} busy={busy} remove={() => void removeLocal(image)} />)}</ul></div>}
        {selected.filter(row => !order.items.some(item => item.itemId === row.itemId)).map(row => <div key={row.key} className="notice error"><p>暂存图片对应的商品已移除，请移除这张本机图片。</p><QueuedImageTile image={row} busy={orderBusy} remove={() => void removeLocal(row)} /></div>)}
      </>}
      {showFeedback && saving && !retryingKey && <p className="form-help" role="status">正在保存图片，请稍候…</p>}
      {showFeedback && error && <p className="notice error" role="alert">{error}</p>}
      {!saving && currentQueue.some(row => row.error) && <p className="notice error" role="alert">{!editSession && '资料已保存，'}仍有图片上传未完成。{currentQueue.some(needsNewFile) ? '请在对应图片下重新选择文件。' : '请点击图片下方的“重试上传”。'}</p>}
      <div aria-live="polite">{showFeedback && notice && <p className="form-help">{notice}</p>}</div>
    </section>;
  });
}
