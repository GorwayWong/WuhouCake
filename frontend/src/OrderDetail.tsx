import { PriceReference } from './PriceReference';
import type { OrderDetailRead } from './api';
import type { ReactNode } from 'react';
import { useEditImageSession } from './editImageSession';
import type { EditImageActions } from './OrderImages';
import { OrderPaymentEditor } from './OrderPaymentEditor';
import { channelLabels, selectedMethods, paymentMethods, paymentMethodLabel } from './orderPayment';
import { pickupInstant, pickupDate, pickupTimeLabel } from './orderTimes';
import { orderHref } from './routes';
import { readCalendarView } from './calendarView';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CaretDown, Check, CheckCircle, Clock, NotePencil, ListBullets, Plus, Trash, XCircle } from '@phosphor-icons/react';
import { ApiError, creationResultUnknown, readOrderDetail, isReadDenied, readQuery, writeRequest } from './api';
import { synchronize } from './realtime';
import { randomUUID } from './uuid';
import { readPendingNotes, savePendingNote, clearPendingNote } from './pendingNote';
import type { PendingNote } from './pendingNote';
import type { Account, Activity, Detail, Page } from './types';
import { CustomerOrderOrigin } from './CustomerSubmissions';
import type { SubmissionOrigin } from './customerSubmission';
import { businessDate, businessTime, time } from './dates';
import { Empty, ErrorNotice, Loading, money, orderStatusIcon, Payment, Product, RecentProductNotes, Status, statusLabel, statusNames, valueText } from './ui';
import { InformationEdit } from './InformationEdit';
import type { InformationEditDraft } from './InformationEdit';
import { EditDraftRecovery, editDraftKey } from './EditDraftRecovery';
import { LockedOrderDrafts } from './LockedOrderDrafts';
import { FrontProductDetails, ProductAdditionalFields } from './FrontProductDetails';
import { checkAddition } from './AdditionChecks';
import { ItemEdit } from './ItemEdit';
import type { ItemEditDraft } from './ItemEdit';
import { canEditItems, canRemoveItem } from './orderForm';
import { OrderImages } from './OrderImages';
import { SingleOrderExport } from './OrderExports';
import { exportActivitySummary } from './exportFiles';
import { uniqueActivities } from './activities';
import { Select } from './Select';
import { hasPermissions, orderAccess } from './access';
import { productionFields } from './productionFields';
import { itemRequirement } from './orderingRequirements';
import { nextProductionAction, previousOrderStep } from './orderTransitions';
import { fulfillmentStatusName, historicalStatusNames, orderStatusTone, productionStatuses } from './orderStates';
import { ItemPageNumber } from './ItemPageNumber';
import { selectItemAfterChange } from './orderItemView';
import { normalizeProductType, productTypeLabel } from './productTypes';

const productionJobRoles = new Set(['PASTRY_SUPERVISOR', 'DECORATOR', 'BAKER', 'PASTRY_CHEF']);
function hasOnlyOtherItems(order: Detail) {
  return order.items.length > 0
    && order.items.every(item => normalizeProductType(item.productType || '') === 'OTHER');
}
function managesOtherOnly(account: Account | undefined | null, order: Detail) {
  return hasPermissions(account ?? undefined, 'ORDER_READ', 'ORDER_OTHER_ONLY_MANAGE') && hasOnlyOtherItems(order);
}
const actionNames: Record<string, string> = {
  COMPLETE_BASE: '完成出胚', COMPLETE_LAYER: '完成夹层', COMPLETE_FROSTING: '完成抹面', COMPLETE_DECORATION: '完成装饰',
  REOPEN_PRODUCTION: '退回装饰', ROLLBACK_PRODUCTION: '退回上一制作节点', ROLLBACK_FULFILLMENT: '退回上一交付节点',
  RESTART_CANCELLED: '恢复已取消订单至出胚', COMPLETE_DELIVERY: '确认送达', CONFIRM_PICKUP: '确认自提',
};
const historicalActionNames: Record<string, string> = {
  START_PRODUCTION: '开始制作', COMPLETE_LAYER: '确认整单夹层', COMPLETE_FROSTING: '确认整单抹面',
  COMPLETE_PRODUCTION: '整单制作完成', COMPLETE_OTHER: '确认“其他”完成', REOPEN_PRODUCTION: '退回其他已确认',
  RESTART_CANCELLED: '恢复已取消订单至待制作', START_DELIVERY: '开始配送', COMPLETE_DELIVERY: '完成配送',
};
const activityNames: Record<string, string> = { CREATED: '创建订单', ITEM_CHANGED: '修改商品', NOTE: '添加备注', PAYMENT_STATUS_CHANGED: '更新付款状态', ORDER_PRODUCTION_CHANGED: '更新整单制作', ORDER_FULFILLMENT_CHANGED: '更新交付状态', ORDER_CANCELLED: '取消订单', ORDER_DELETED: '删除订单', ORDER_RESTORED: '恢复订单', ORDER_INFORMATION_CHANGED: '修改订单信息', ITEM_ADDED: '添加商品', ITEM_REMOVED: '移除商品', IMAGE_ADDED: '添加参考图片', IMAGE_REMOVED: '移除参考图片', ORDER_EXPORTED: '导出订单' };
const fieldNames: Record<string, string> = { orderingMethod: '下单方式', status: '订单状态', currentStageCode: '制作阶段', paymentStatus: '付款状态', paidAt: '付款时间', customer: '客户', fulfillment: '交付', customerName: '客户姓名', phone: '联系电话', memberPhone: '会员手机', buyerName: '下单客户', creditedEmployeeId: '业绩归属员工 ID', creditedEmployeeName: '业绩归属员工', type: '方式', address: '地址', requestedReceiveDate: '取货日期', requestedReceiveAt: '原收货时间', plannedHandoffAt: '取货时间', plannedFinishAt: '出品时间', name: '商品名称', quantity: '数量', attributes: '商品要求', requirements: '下单备注（其他要求）', otherRequirements: '下单备注（其他要求）', totalAmountCents: '成交金额（分）', originalAmountCents: '原价（分）', memberAmountCents: '会员价（分）', paymentMethods: '支付方式', paymentMethod: '支付方式', unitPriceCents: '单价（分）', memberPriceCents: '会员价（分）', productionStatus: '制作状态', productType: '商品类型' };
function changeValue(value: unknown, historical: boolean, field?: string): string {
  if (value === null) return '未填写';
  if (Array.isArray(value) && field === 'paymentMethods') return channelLabels(value) || '无';
  if (Array.isArray(value)) return value.map(item => changeValue(item, historical, field)).join('、');
  if (typeof value === 'string' && field === 'paymentMethod') return paymentMethods[value] || value;
  if (typeof value === 'string') return (historical && (field === 'status' || field === 'currentStageCode') ? historicalStatusNames[value] : undefined) || statusNames[value] || ({ PAID: '已付款', UNPAID: '未付款', DELIVERY: '配送', PICKUP: '自提', IN_PROGRESS: '制作中', NOT_STARTED: '未开始' } as Record<string, string>)[value] || value;
  if (typeof value === 'object' && value) return Object.entries(value).filter(([key]) => key !== 'creditedEmployeeId' || !Object.hasOwn(value, 'creditedEmployeeName')).map(([key, val]) => `${fieldNames[key] || key}：${key === 'paidAt' && typeof val === 'string' ? time(val, true) : changeValue(val, historical, key)}`).join('；');
  return valueText(value);
}
function activityDescription(activity: Activity, historicalEntryOwner?: string) {
  const details = activity.details || {};
  if (activity.type === 'CREATED') {
    const entryOwner = typeof details.entryOwnerName === 'string' ? details.entryOwnerName : historicalEntryOwner;
    return <>{entryOwner ? <p>来源：{entryOwner}的二维码</p> : activity.content && <p>{activity.content}</p>}
      {typeof details.creditedEmployeeName === 'string' && <p>业绩归属员工：{details.creditedEmployeeName}</p>}</>;
  }
  if (activity.type === 'ORDER_EXPORTED') return <div className="export-activity">{exportActivitySummary(details).map(line => <p key={line}>{line}</p>)}</div>;
  const historical = details.workflowVersion !== 2;
  const action = typeof details.action === 'string' ? details.action : '';
  const text = (historical ? historicalActionNames[action] : undefined) || actionNames[action];
  const imageActivity = ['IMAGE_ADDED', 'IMAGE_REMOVED'].includes(activity.type);
  return <>{text && <p>{text}</p>}{activity.content && !imageActivity && <p>{activity.content}</p>}{typeof details.filename === 'string' && <p>{details.filename}</p>}{details.before != null && <p className="muted">原：{changeValue(details.before, historical)}</p>}{details.after != null && <p>现：{changeValue(details.after, historical)}</p>}</>;
}
function useActivities(id: string, type?: string, size = 20) {
  return useInfiniteQuery({
    queryKey: ['order', id, 'activities', type || 'all', size], initialPageParam: 1,
    queryFn: ({ signal, pageParam }) => readQuery<Page<Activity>>(`/orders/${id}/${type === 'NOTE' ? 'notes' : 'activities'}?page=${pageParam}&size=${size}${type && type !== 'NOTE' ? `&type=${type}` : ''}`, signal),
    getNextPageParam: last => last.page * last.size < last.total ? last.page + 1 : undefined,
  });
}
function ActivityFeed({ id, type, items, preview = false }: { id: string; type?: string; items: Detail['items']; preview?: boolean }) {
  const query = useActivities(id, type, preview ? 3 : 20);
  const activities = uniqueActivities(query.data?.pages || []);
  const historicalSource = activities.some(activity => activity.type === 'CREATED'
    && activity.details?.source === 'CUSTOMER_SUBMITTED' && !activity.details.entryOwnerName);
  const origin = useQuery({ queryKey: ['customer-origin', id], enabled: historicalSource,
    queryFn: ({ signal }) => readQuery<SubmissionOrigin | null>(`/orders/${id}/customer-origin`, signal) });
  if (isReadDenied(query.error)) return <ErrorNotice error={query.error} retry={() => void query.refetch()} />;
  return <><ErrorNotice error={query.error} retry={() => void query.refetch()} />{query.isPending ? <Loading /> : <ol className="activity-feed">{activities.map(activity => <li key={activity.id}><span className="activity-dot" /><div><div className="note-meta"><strong>{activity.type === 'CREATED' && '订单创建员工：'}{activity.actorNameSnapshot}</strong><span>{activityNames[activity.type] || activity.type}</span><time dateTime={activity.createdAt}>{time(activity.createdAt, true)}</time></div><span className="scope">{activity.itemId ? items.find(item => item.itemId === activity.itemId)?.name || '历史商品' : '整张订单'}</span>{activityDescription(activity, activity.type === 'CREATED' && activity.details?.source === 'CUSTOMER_SUBMITTED' ? origin.data?.entryOwnerName : undefined)}</div></li>)}</ol>}{query.data?.pages[0].total === 0 && <p className="muted">暂无记录</p>}{!preview && query.hasNextPage && <button className="secondary" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? '读取中…' : '加载更早记录'}</button>}</>;
}

function useOrderDetail(id: string) {
  const { data, error, isPending, isFetching, refetch } = useQuery({
    queryKey: ['order', id, 'detail'], queryFn: ({ signal }) => readOrderDetail(id, signal),
  });
  return data && 'denied' in data
    ? { data: undefined, error: data.denied, isPending, isFetching, refetch }
    : { data, error, isPending, isFetching, refetch };
}

export function OrderHistory({ account, id, initialType, returnToCalendar }: { account?: Account; id: string; initialType?: string; returnToCalendar?: string }) {
  const access = orderAccess(account);
  const [type, setType] = useState(initialType && Object.hasOwn(activityNames, initialType) ? initialType : '');
  const detail = useOrderDetail(id);
  return <div className="history-page"><a className="back-link" href={orderHref(id, returnToCalendar)}><ArrowLeft />返回订单详情</a>
    <div className="page-heading"><div><h1>订单记录</h1>{detail.data && <p className="muted">#{detail.data.orderNo}</p>}</div></div>
    <ErrorNotice error={detail.error} retry={() => void detail.refetch()} />
    {!isReadDenied(detail.error) && <section className="panel">{access.history && <div className="history-toolbar"><label>记录类型<Select label="记录类型" value={type} onChange={setType}><option value="">全部记录</option>{Object.entries(activityNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label></div>}
      <ActivityFeed id={id} type={access.history ? type || undefined : 'NOTE'} items={detail.data?.items || []} />
    </section>}</div>;
}

function OrderProgress({ order }: { order: Detail }) {
  if (order.deletion || order.deleted) return <div className="progress-cancelled" data-order-tone="deleted" role="status"><Trash size={25} aria-hidden="true" />订单已删除，恢复前仅供查询。</div>;
  if (order.status === 'CANCELLED') return <div className="progress-cancelled" data-order-tone="cancelled" role="status"><XCircle size={25} aria-hidden="true" />订单已取消，可恢复至出胚重新开始。</div>;
  const steps = [...productionStatuses, 'WAITING_DELIVERY', 'COMPLETED'];
  const current = steps.indexOf(order.status);
  return <ol className="order-progress" aria-label="整单状态进度">{steps.map((key, index) => {
    const Icon = orderStatusIcon(key, order.fulfillment.type);
    const state = index === current ? 'current' : current >= 0 && index < current ? 'done' : 'pending';
    return <li key={key} className={`progress-step ${state}`} data-order-tone={orderStatusTone(key, order.fulfillment.type)} aria-current={state === 'current' ? 'step' : undefined}>
      <span className="progress-icon">
        <Icon size={22} aria-hidden="true" />
        {state === 'done' && <span className="progress-done-mark" data-order-tone="success" aria-hidden="true"><Check size={9} weight="bold" /></span>}
      </span>
      <span className="progress-label">{fulfillmentStatusName(key, order.fulfillment.type)}</span>
      <small>{state === 'current' ? '当前' : <span className="sr-only">{state === 'done' ? '已通过' : '未到达'}</span>}</small>
    </li>;
  })}</ol>;
}

function ProductionProductFields({ item, completion, compact }: { item: Detail['items'][number]; completion: ReactNode; compact: boolean }) {
  const cake = !item.productType || item.productType.toUpperCase() === 'CAKE';
  const fields = Object.fromEntries(productionFields(item));
  const size = <div className="product-making-field"><dt>尺寸</dt><dd className="product-spec-text">{fields['尺寸'] || '无'}</dd></div>;
  const base = <div className="product-making-field"><dt>{compact ? '内胚' : '蛋糕胚口味'}</dt><dd>{fields['蛋糕胚口味'] || '无'}</dd></div>;
  return <dl className={`production-order-fields production-product-fields${compact && cake ? ' production-cake-fields' : ''}`}>
    {!compact && <div className="wide"><dt>商品名称</dt><dd className="detail-product-name-row"><strong>{item.name}</strong>{completion}</dd></div>}
    {!compact && cake && size}
    <div className={`product-making-field${compact && !cake ? ' wide' : ''}`}><dt>数量</dt><dd>{item.quantity}</dd></div>
    {cake && <>
      {compact && <>{size}{base}</>}
      <div className="product-making-field cake-detail-field"><dt>夹馅</dt><dd>{fields['夹心'] || '无'}</dd></div>
      <div className="product-making-field cake-detail-field"><dt>奶油</dt><dd>{fields['奶油'] || '无'}</dd></div>
      {!compact && fields['蛋糕胚口味'] !== '无' && base}
    </>}
    {fields['规格'] && <div className="wide"><dt>商品备注</dt><dd className="product-spec-text">{fields['规格']}</dd></div>}
  </dl>;
}

function OrderActionConfirmation({ action, order, reason, setReason, disabled, writing, onConfirm, children }: {
  action: 'cancel' | 'delete'; order: Detail; reason: string; setReason: (reason: string) => void;
  disabled: boolean; writing: boolean; onConfirm: (expectedVersion: number, reason: string) => void; children?: ReactNode;
}) {
  const [expectedVersion, setExpectedVersion] = useState<number | null>(null);
  const open = expectedVersion !== null;
  const stale = open && expectedVersion !== order.version;
  const verb = action === 'cancel' ? '取消' : '删除';
  return <section className="cancel-section">
    <button type="button" className="danger-button" disabled={disabled} aria-expanded={open}
      onClick={() => setExpectedVersion(open ? null : order.version)}>{verb}订单</button>
    {open && <form onSubmit={event => {
      event.preventDefault();
      if (disabled || stale || !reason.trim()) return;
      if (action === 'delete' && !window.confirm(`确认删除订单 #${order.orderNo}？将退出工作台和经营统计，恢复前仅可在已删除订单中查询。`)) return;
      onConfirm(expectedVersion, reason.trim());
    }}>
      {children}
      <label>{verb}原因{action === 'cancel'
        ? <input value={reason} onChange={event => setReason(event.target.value)} required disabled={writing} />
        : <textarea value={reason} maxLength={1000} required disabled={writing} onChange={event => setReason(event.target.value)} />}</label>
      {stale && <div className="notice" role="status">
        <p>订单已有更新，请核对当前订单后再确认{verb}。</p>
        <button type="button" className="secondary" disabled={disabled}
          onClick={() => setExpectedVersion(order.version)}>已核对，继续{verb}</button>
      </div>}
      <button className="danger-button" disabled={disabled || stale || !reason.trim()}>确认{verb}订单</button>
    </form>}
  </section>;
}

export function OrderDetail({ account, id, returnToCalendar, returnToOrders = false, onEditDirtyChange, onWritingChange }: { account?: Account; id: string; returnToOrders?: boolean; returnToCalendar?: string; onEditDirtyChange: (dirty: boolean) => void; onWritingChange: (pending: boolean) => void }) {
  const client = useQueryClient();
  const access = orderAccess(account);
  const detail = useOrderDetail(id);
  const isDecorator = account?.jobRoles.includes('DECORATOR') ?? false;
  const isSingleJobDecorator = isDecorator && account?.jobRoles.length === 1;
  const [returnAfterDecoration, setReturnAfterDecoration] = useState(false);
  const [note, setNote] = useState('');
  const [paymentEditorSession, setPaymentEditorSession] = useState(0);
  const [selectedProductId, setSelectedProductId] = useState('');
  const previousProducts = useRef<{ orderId: string; items: { key: string }[] }>({ orderId: id, items: [] });
  const [incompleteDialogOpen, setIncompleteDialogOpen] = useState(false);
  const [highlightedItems, setHighlightedItems] = useState<string[]>([]);
  const [handledGateError, setHandledGateError] = useState<ApiError | null>(null);
  const completionDialog = useRef<HTMLDialogElement>(null);
  const completionInput = useRef<HTMLInputElement>(null);
  const productionButton = useRef<HTMLButtonElement>(null);
  const focusCompletion = useRef(false);
  useEffect(() => {
    setIncompleteDialogOpen(false);
    setHighlightedItems([]);
    setHandledGateError(null);
  }, [id]);
  const incompleteItems = (detail.data?.items ?? [])
    .map((item, index) => ({ item, number: index + 1 }))
    .filter(({ item }) => item.productionStatus !== 'COMPLETED');
  const showIncompleteDialog = incompleteDialogOpen && detail.data?.status === 'DECORATING' && incompleteItems.length > 0;
  useLayoutEffect(() => {
    const dialog = completionDialog.current;
    if (showIncompleteDialog && dialog && !dialog.open) dialog.showModal();
    if (!showIncompleteDialog && focusCompletion.current) {
      focusCompletion.current = false;
      (completionInput.current ?? productionButton.current)?.focus();
    }
  }, [showIncompleteDialog]);
  useEffect(() => {
    if (!showIncompleteDialog && incompleteDialogOpen) setIncompleteDialogOpen(false);
  }, [showIncompleteDialog, incompleteDialogOpen]);
  function showIncompleteItems(order: Detail) {
    const missing = order.items.filter(item => item.productionStatus !== 'COMPLETED');
    if (!missing.length) return false;
    setHighlightedItems(missing.map(item => item.itemId));
    setSelectedProductId(missing[0].itemId);
    setIncompleteDialogOpen(true);
    return true;
  }
  function closeIncompleteDialog(itemId?: string) {
    completionDialog.current?.close();
    if (itemId) {
      setSelectedProductId(itemId);
      focusCompletion.current = true;
    } else {
      productionButton.current?.focus({ preventScroll: true });
    }
    setIncompleteDialogOpen(false);
  }
  useLayoutEffect(() => {
    const items = (detail.data?.items || []).map(item => ({ key: item.itemId }));
    const sameOrder = previousProducts.current.orderId === id;
    const before = sameOrder ? previousProducts.current.items : [];
    setSelectedProductId(current => selectItemAfterChange(before, items, sameOrder ? current : '', false));
    previousProducts.current = { orderId: id, items };
  }, [id, detail.data?.items]);
  const noteKey = account ? `wuhou:pending-note:${account.accountId}:${id}` : '';
  const [storedNotes, setStoredNotes] = useState(() => readPendingNotes(noteKey));
  const [memoryNotes, setMemoryNotes] = useState<PendingNote[]>([]);
  const noteSending = useRef(false);
  const pendingNotes = [...new Map([...storedNotes, ...memoryNotes].map(record => [record.requestId.toLowerCase(), record])).values()];
  const [itemId, setItemId] = useState('');
  useEffect(() => {
    setStoredNotes(readPendingNotes(noteKey)); setMemoryNotes([]); setNote(''); setItemId('');
    if (!noteKey) return;
    const updateNotes = (event: StorageEvent) => {
      if (event.key === null || event.key === noteKey || event.key.startsWith(noteKey + ':')) setStoredNotes(readPendingNotes(noteKey));
    };
    window.addEventListener('storage', updateNotes);
    return () => window.removeEventListener('storage', updateNotes);
  }, [noteKey]);
  const [reason, setReason] = useState('');
  const [deleteReason, setDeleteReason] = useState('');
  const [message, setMessage] = useState('');
  const [readsBeforeUnknownWrite, setReadsBeforeUnknownWrite] = useState<number | 'checked' | null>(null);
  const detailKey = ['order', id, 'detail'] as const;
  const needsFreshDetail = typeof readsBeforeUnknownWrite === 'number';
  const detailReads = client.getQueryState(detailKey)?.dataUpdateCount ?? 0;
  const [editing, setEditing] = useState<{ kind: 'information' | 'item' | 'amount'; order: Detail; itemId?: string; reopened?: Detail; compactPayment?: boolean; compactProducts?: boolean } | null>(null);
  const imageActions = useRef<EditImageActions | null>(null);
  // 文件只供本次保存使用，不能随 mutation 上下文进入查询缓存。
  const preparedImages = useRef<{ request: object; files: Map<string, File> } | null>(null);
  const uploadWarning = '资料已保存，部分图片未上传。请在图片区重试。';
  const { session: imageSession, ready: imageSessionReady } = useEditImageSession(account?.accountId || '', id);
  const [discardingImages, setDiscardingImages] = useState(false);
  const [imageDraft, setImageDraft] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [imageWriting, setImageWriting] = useState(false);
  const [exportWriting, setExportWriting] = useState(false);
  const imageDraftChange = useCallback((dirty: boolean) => setImageDraft(dirty), []);
  const editorDirtyChange = useCallback((dirty: boolean) => setEditorDirty(dirty), []);
  const editDirty = Boolean(note.trim() || memoryNotes.length || deleteReason.trim()) || imageDraft || editorDirty;
  useEffect(() => { onEditDirtyChange(editDirty); return () => onEditDirtyChange(false); }, [editDirty, onEditDirtyChange]);
  const imageWritingChange = useCallback((pending: boolean) => { setImageWriting(pending); }, [onWritingChange]);
  const exportWritingChange = useCallback((pending: boolean) => { setExportWriting(pending); }, [onWritingChange]);
  const page = useRef<object | null>(null);
  const discardUnverifiedDetailOnLeave = useRef(false);
  useEffect(() => {
    page.current = {};
    return () => {
      page.current = null;
      preparedImages.current = null;
      if (discardUnverifiedDetailOnLeave.current) client.removeQueries({ queryKey: ['order', id, 'detail'], exact: true });
      onWritingChange(false);
    };
  }, [client, id, onWritingChange]);
  const removeNoteFromView = (requestId: string) => {
    setStoredNotes(readPendingNotes(noteKey));
    setMemoryNotes(notes => notes.filter(record => record.requestId !== requestId));
  };
  const mutation = useMutation({
    retry: false,
    mutationFn: async ({ path, body, method = 'POST', noteRequest, addition }: { path: string; body: unknown; method?: string; noteRequest?: PendingNote; keepEditing?: boolean; addition?: { key: string; itemId?: string } }) => {
      const signal = new AbortController().signal;
      if (path === 'images-only') return readQuery<Detail>(`/orders/${id}`, signal);
      const key = noteRequest?.requestId ?? addition?.key;
      const result = await writeRequest<Detail | null>(`/orders/${id}${path ? `/${path}` : ''}`, {
        method, body, signal, headers: key ? { 'Idempotency-Key': key } : undefined,
      });
      return noteRequest ? null : result;
    },
    onMutate: async variables => {
      if (!page.current) throw new DOMException('Aborted', 'AbortError');
      setMessage('');
      setReadsBeforeUnknownWrite(null);
      const current = client.getQueryData<OrderDetailRead>(['order', id, 'detail']);
      const owner = page.current;
      const prepared = ['information', '', 'items', 'images-only'].includes(variables.path) ? await imageActions.current?.prepare() : undefined;
      if (owner !== page.current) throw new DOMException('Aborted', 'AbortError');
      if (prepared) preparedImages.current = { request: variables, files: prepared };
      return { page: owner, previous: current && !('denied' in current) ? current : undefined };
    },
    onSuccess: async (updated, variables, context) => {
      const prepared = preparedImages.current?.request === variables ? preparedImages.current.files : undefined;
      if (prepared) preparedImages.current = null;
      if (variables.noteRequest) clearPendingNote(noteKey, variables.noteRequest.requestId);
      if (context?.page !== page.current) return;
      const previous = context.previous;
      if (updated) {
        await client.cancelQueries({ queryKey: ['order', id, 'detail'], exact: true });
        if (context.page !== page.current) return;
        client.setQueryData<OrderDetailRead>(['order', id, 'detail'], current => {
          if (current && ('denied' in current || current.version > updated.version)) return current;
          return current?.deleted && !updated.deletion && variables.path !== 'restore' ? { ...updated, deleted: true } : updated;
        });
        if (variables.path.endsWith('/production-status') && (variables.body as { completed: boolean }).completed) {
          const completedId = variables.path.split('/')[1];
          setHighlightedItems(items => items.filter(itemId => itemId !== completedId));
        }
        if (variables.path === 'items') {
          const added = variables.addition ? updated.items.find(item => item.itemId === variables.addition?.itemId)
            : updated.items.find(item => !previous?.items.some(old => old.itemId === item.itemId));
          if (added) setSelectedProductId(added.itemId);
        }
      }
      const returnedToBase = previous?.version === (variables.body as { expectedVersion?: number }).expectedVersion && previous?.status !== 'CAKE_BASE' && updated?.status === 'CAKE_BASE';
      const action = (variables.body as { action?: string }).action;
      const informationChanges = (variables.body as { changes?: Record<string, unknown> }).changes;
      const amountOnly = variables.path === 'information' && informationChanges && Object.keys(informationChanges).every(key => ['totalAmountCents', 'originalAmountCents', 'memberAmountCents'].includes(key));
      const rollbackMessage = variables.path === 'restart' ? '订单已恢复至出胚，商品制作确认已重置，付款和历史记录保留。'
        : updated && ['ROLLBACK_PRODUCTION', 'REOPEN_PRODUCTION', 'ROLLBACK_FULFILLMENT'].includes(action || '') ? `订单已退回${statusLabel(updated)}。${updated.status === 'CAKE_BASE' ? '商品制作确认已重置。' : '商品制作勾选保留。'}` : '';
      const reopenedForItems = previous?.status === 'WAITING_DELIVERY' && updated?.status === 'DECORATING'
        && (variables.path === '' || variables.path === 'items' || variables.path.endsWith('/remove'));
      setMessage(reopenedForItems ? '商品已更新，已通知制作同事重新核对。' : variables.path === 'images-only' ? '正在上传图片。' : variables.path === '' ? updated?.pricingMode === 'ITEM_SUM' ? '商品已保存，订单金额已更新。' : '商品已保存，请核对整单金额。' : variables.path === 'items' ? `商品已添加。${returnedToBase ? '制作节点已重置，请重新确认。' : ''}` : variables.path.endsWith('/remove') ? '商品已移除' : variables.path.endsWith('/production-status') ? '商品制作状态已保存' : variables.path === 'notes' ? '备注已发布' : variables.path === 'information' ? amountOnly ? '金额已保存' : '订单资料已保存' : variables.path === 'payment-status' ? updated?.paymentStatus === 'UNPAID' ? '已撤销付款登记。现在可以修改金额。' : '付款登记已更新' : variables.path === 'cancel' ? '订单已取消' : rollbackMessage || `${actionNames[action || '']}已确认`);
      if (updated && variables.path === 'production-actions' && (variables.body as { action: string }).action === 'REOPEN_PRODUCTION') {
        setEditing(current => current?.kind === 'item' ? { ...current, reopened: updated } : current);
      }
      if (['information', '', 'items', 'images-only'].includes(variables.path)) {
        if (variables.addition?.itemId && !updated?.items.some(item => item.itemId === variables.addition?.itemId)) {
          setMessage('原追加已保存，商品后来已移除，请核对订单记录。');
          setEditing(null);
          await synchronize(client, id);
          return;
        }
        try { if (updated) await imageActions.current?.commit(updated, prepared); }
        catch {
          setMessage(variables.keepEditing && variables.path === 'images-only' ? '图片未保存，编辑内容已保留。请在图片区核对。' : uploadWarning);
          if (!variables.keepEditing) setEditing(null);
          return;
        }
        if (!variables.keepEditing) setEditing(null);
        if (variables.path === 'images-only') setMessage('');
        else if (variables.keepEditing) setMessage('其他资料已保存，金额输入已保留。');
      }
      if (variables.noteRequest) removeNoteFromView(variables.noteRequest.requestId);
      if (variables.path === 'cancel') setReason('');
      if (variables.path === 'delete') { setDeleteReason(''); setMessage('订单已删除，可在已删除订单中查询。'); }
      if (variables.path === 'restore') setMessage('订单已恢复。');
      await synchronize(client, id);
      if (context.page === page.current && isSingleJobDecorator && variables.path === 'production-actions'
        && action === 'COMPLETE_DECORATION' && updated?.status === 'WAITING_DELIVERY' && !managesOtherOnly(account, updated)) setReturnAfterDecoration(true);
    },
    onError: async (error, variables, context) => {
      if (preparedImages.current?.request === variables) preparedImages.current = null;
      const sessionError = error instanceof ApiError && (error.status === 401 || error.status === 403);
      const failedNote = variables.noteRequest && !creationResultUnknown(error) && !sessionError;
      if (failedNote && variables.noteRequest) clearPendingNote(noteKey, variables.noteRequest.requestId);
      if (context?.page === page.current) {
        setMessage(variables.path === 'images-only' ? '图片保存准备未完成，图片仍暂存，请重试保存。' : '');
        if (error instanceof ApiError && error.status === 403) {
          void client.invalidateQueries({ queryKey: ['me'], exact: true });
        }
        if (failedNote && variables.noteRequest) {
          setNote(variables.noteRequest.content); setItemId(variables.noteRequest.itemId || '');
          removeNoteFromView(variables.noteRequest.requestId);
        }
        if (variables.addition && creationResultUnknown(error)) {
          setEditing(null);
          void synchronize(client, id);
          return;
        }
        if (variables.path !== 'images-only' && creationResultUnknown(error)) {
          discardUnverifiedDetailOnLeave.current = true;
          setReadsBeforeUnknownWrite(client.getQueryState(detailKey)?.dataUpdateCount ?? 0);
          void synchronize(client, id);
          return;
        }
        await synchronize(client, id);
        if (context?.page !== page.current) return;
        if (variables.path === 'production-actions' && (variables.body as { action?: string }).action === 'COMPLETE_DECORATION'
          && error instanceof ApiError && ['OTHER_ITEMS_INCOMPLETE', 'CONCURRENT_MODIFICATION'].includes(error.code)) {
          const refreshed = client.getQueryState<OrderDetailRead>(detailKey);
          if (refreshed?.status === 'success' && refreshed.data && !('denied' in refreshed.data) && refreshed.data.status === 'DECORATING'
            && !refreshed.data.deleted && !refreshed.data.deletion && showIncompleteItems(refreshed.data)) setHandledGateError(error);
        }
      }
    },
    onSettled: (_data, _error, variables) => {
      if (variables.noteRequest) noteSending.current = false;
    },
  });
  const restoreVersion = mutation.variables?.path === 'restore'
    ? (mutation.variables.body as { expectedVersion: number }).expectedVersion : undefined;
  const resetMutation = mutation.reset;
  useEffect(() => {
    if (typeof readsBeforeUnknownWrite !== 'number' || detailReads <= readsBeforeUnknownWrite ||
      detail.isFetching || !detail.data || detail.error) return;
    discardUnverifiedDetailOnLeave.current = false;
    if (restoreVersion !== undefined && access.delete && access.deleted && detail.data.orderId === id &&
      detail.data.version > restoreVersion && !detail.data.deletion && !detail.data.deleted) {
      setMessage('订单已恢复。');
      setReadsBeforeUnknownWrite(null);
      resetMutation();
    } else {
      setReadsBeforeUnknownWrite('checked');
    }
  }, [readsBeforeUnknownWrite, detailReads, detail.isFetching, detail.data, detail.error, restoreVersion,
    id, access.delete, access.deleted, resetMutation]);
  const writing = mutation.isPending || imageWriting || exportWriting || discardingImages;
  useEffect(() => { onWritingChange(writing); }, [writing, onWritingChange]);
  const canReturnAfterDecoration = isSingleJobDecorator && !editDirty && !editing && !reason.trim()
    && detail.data?.status === 'WAITING_DELIVERY' && !detail.data.deleted && !detail.data.deletion;
  useEffect(() => {
    if (!returnAfterDecoration || writing) return;
    setReturnAfterDecoration(false);
    if (canReturnAfterDecoration && returnToCalendar && readCalendarView(returnToCalendar)) {
      window.location.hash = returnToCalendar;
    }
  }, [returnAfterDecoration, writing, canReturnAfterDecoration, returnToCalendar]);
  const fromProduction = returnToCalendar?.startsWith('#/production-query');
  const returnHref = returnToOrders ? '#/admin/orders'
    : fromProduction || returnToCalendar?.startsWith('#/payment-orders?') ? returnToCalendar : null;
  const returnLabel = returnToOrders ? '返回查询结果' : fromProduction ? '返回待制作查询' : '返回付款订单列表';
  if (!account || detail.isPending) return <Loading />;
  if (!detail.data) return <>{returnHref && <a className="back-link" href={returnHref}><ArrowLeft />{returnLabel}</a>}<ErrorNotice error={detail.error} retry={() => void detail.refetch()} /></>;
  const order = detail.data;
  // 编辑中切换商品布局会重建表单。只保留布局，操作权限仍按当前账号校验。
  const compactProduction = editing?.compactProducts ?? account.jobRoles.some(role => productionJobRoles.has(role));
  const titleProductName = order.items[0]?.name.trim();
  const otherOnly = managesOtherOnly(account, order);
  const ordinaryItemEdit = hasPermissions(account, 'ORDER_EDIT') || hasPermissions(account, 'ORDER_ITEM_EDIT');
  const canEditAmount = access.amounts && hasPermissions(account, 'ORDER_EDIT');
  const canEditInformation = (hasPermissions(account, 'ORDER_EDIT') && access.business) || otherOnly;
  const canEditProducts = (ordinaryItemEdit && access.business) || otherOnly;
  const informationEditing = editing?.kind === 'information' || editing?.kind === 'amount';
  const informationEditRevoked = (editing?.kind === 'amount' && !canEditAmount)
    || (editing?.kind === 'information' && !canEditInformation)
    || (editing?.kind === 'item' && !canEditProducts);
  const unknownStatus = !Object.hasOwn(statusNames, order.status);
  const readOnly = unknownStatus || Boolean(order.deletion || order.deleted);
  const removedDraft = editing?.kind === 'item' && editing.itemId && !order.items.some(item => item.itemId === editing.itemId) ? editing.order.items.find(item => item.itemId === editing.itemId) : undefined;
  const visibleItems = removedDraft ? [...order.items, removedDraft] : order.items;
  const displayedProductId = editing?.kind === 'item' && editing.itemId ? editing.itemId : selectedProductId;
  const selectedIndex = Math.max(0, visibleItems.findIndex(item => item.itemId === displayedProductId));
  const stacked = compactProduction && visibleItems.length > 1;
  const switchingProductsBlocked = mutation.isPending || Boolean(editing) || imageDraft || imageWriting || exportWriting;
  const selectProduct = (index: number) => {
    const product = visibleItems[index];
    if (!product || switchingProductsBlocked) return;
    setSelectedProductId(product.itemId);
  };
  const busy = discardingImages || mutation.isPending || Boolean(editing) || imageDraft || imageWriting || exportWriting;
  const blocked = busy || readOnly || needsFreshDetail;
  const publishNote = (retry?: PendingNote) => {
    if (blocked || noteSending.current) return;
    const content = note.trim();
    if (retry && content) return;
    if (!retry && (!content || (itemId && !order.items.some(item => item.itemId === itemId)))) return;
    const request = retry ?? { requestId: randomUUID(), itemId: itemId || null, content };
    noteSending.current = true;
    if (!retry) {
      if (savePendingNote(noteKey, request)) setStoredNotes(readPendingNotes(noteKey));
      else setMemoryNotes(notes => [...notes, request]);
      setNote('');
    }
    mutation.mutate({ path: 'notes', body: { itemId: request.itemId, content: request.content }, noteRequest: request });
  };
  const itemMutation = mutation.variables?.path === '' || mutation.variables?.path === 'items' || mutation.variables?.path.endsWith('/remove');
  const cancelEdit = async () => {
    if (mutation.isPending || imageWriting || discardingImages) return false;
    setDiscardingImages(true);
    try { await imageActions.current?.discard(); setEditing(null); mutation.reset(); return true; }
    catch { setMessage('暂存图片未能清理，编辑内容已保留，请重试取消。'); return false; }
    finally { setDiscardingImages(false); }
  };
  const closeLockedEditor = () => {
    if (editorDirty && !window.confirm('已暂存的草稿和图片会保留。若本机暂存失败，请先复制输入。确定关闭编辑？')) return;
    setEditing(null);
    mutation.reset();
  };
  const saveUnchanged = async (keepEditing = false) => {
    if (imageActions.current?.hasImages()) await mutation.mutateAsync({ path: 'images-only', body: {}, method: 'GET', keepEditing });
    else if (!keepEditing && !await cancelEdit()) throw new Error('Could not close order editor');
  };
  const editorBusy = needsFreshDetail || mutation.isPending || imageWriting || discardingImages || readOnly;
  const draftAccess = [access.customer, access.amounts, access.phone, access.ordering, access.business] as const;
  const draftScope = editing ? editDraftKey(account.accountId, id, editing.kind, editing.itemId, draftAccess) : '';
  const canViewLockedDrafts = !editing && (order.deletion ? access.deleted : !readOnly && (ordinaryItemEdit || otherOnly))
    && (access.business || access.amounts || otherOnly) && hasPermissions(account, 'ORDER_READ');
  const itemEditor = editing?.kind === 'item' && canEditProducts ? (
    <EditDraftRecovery<ItemEditDraft> key={draftScope} scope={draftScope} hideCandidate={draft => Boolean(draft.pending)} onClose={() => setEditing(null)}>
      {(recovered, writer) => <ItemEdit onUncertainAddition={(pending, stored) => checkAddition({ accountId: account.accountId, orderId: id, scope: stored ? draftScope : undefined, pending })}
        otherItemsOnly={!ordinaryItemEdit} defaultOther={!ordinaryItemEdit || (otherOnly && !access.business)} prices={access.amounts && ordinaryItemEdit} initial={editing.order} itemId={editing.itemId}
        latest={order} reopened={editing.reopened} busy={editorBusy} error={mutation.error} onDirtyChange={editorDirtyChange}
        onSave={(request, additionKey) => mutation.mutateAsync({
          path: 'item' in request ? 'items' : '', method: 'item' in request ? 'POST' : 'PATCH', body: request,
          addition: additionKey && 'item' in request && request.item.itemId ? { key: additionKey, itemId: request.item.itemId } : undefined,
        })} onSaveUnchanged={saveUnchanged} onCancel={cancelEdit} recovered={recovered} writer={writer} />}
    </EditDraftRecovery>
  ) : null;
  const informationEditor = informationEditing && !informationEditRevoked ? (
    <EditDraftRecovery<InformationEditDraft> key={draftScope} scope={draftScope} onClose={() => setEditing(null)}>
      {(recovered, writer) => <InformationEdit access={access} amountOnly={editing.kind === 'amount'} canEditAmount={canEditAmount}
        hasStagedImages={imageDraft} initial={editing.order} latest={order} busy={editorBusy}
        error={mutation.variables?.path === 'information' ? mutation.error : null} onDirtyChange={editorDirtyChange}
        onSave={(request, keepEditing) => mutation.mutateAsync({ path: 'information', method: 'PATCH', body: request, keepEditing })}
        onSaveUnchanged={saveUnchanged} onCancel={cancelEdit} recovered={recovered} writer={writer} />}
    </EditDraftRecovery>
  ) : null;
  const production = nextProductionAction[order.status];
  const previous = readOnly ? null : previousOrderStep(order);
  const fulfillment = order.status === 'WAITING_DELIVERY'
    ? order.fulfillment.type === 'PICKUP' ? 'CONFIRM_PICKUP' : 'COMPLETE_DELIVERY'
    : null;
  const mutateAction = (action: string, path: string) => mutation.mutate({ path, body: { expectedVersion: order.version, action } });
  const moveBack = () => {
    if (!previous) return;
    const impact = previous.resetItems ? '全部商品需要重新确认备齐。' : '';
    if (window.confirm(`${previous.label}？${impact}`)) mutation.mutate({ path: previous.path, body: { expectedVersion: order.version, ...(previous.action ? { action: previous.action } : {}) } });
  };
  const frontDeskView = access.customer && access.business;
  const scheduledPickup = pickupInstant(order.fulfillment);
  const orderTimeFields = <>
    <div className="detail-business-time"><dt>{pickupTimeLabel(order.fulfillment.type)}</dt><dd>{scheduledPickup ? <><span>{businessDate(scheduledPickup, undefined, 'chinese')}</span>{' '}<strong className="detail-clock-time">{time(scheduledPickup)}</strong></> : `${businessDate(pickupDate(order.fulfillment), undefined, 'chinese')} · 时刻待定`}</dd></div>
    <div className="detail-business-time"><dt>出品时间</dt><dd>{order.fulfillment.plannedFinishAt ? <><span>{businessDate(order.fulfillment.plannedFinishAt, undefined, 'chinese')}</span>{' '}<strong className="detail-clock-time">{time(order.fulfillment.plannedFinishAt)}</strong></> : '待定'}</dd></div>
  </>;
  const handoffField = <div className="detail-order-meta"><dt>交接方式</dt><dd>{order.fulfillment.type === 'PICKUP' ? '门店自提' : '配送上门'}</dd></div>;
  const orderCreatedField = <div className="detail-order-meta"><dt>下单时间</dt><dd>{order.createdAt ? businessTime(order.createdAt) : '未填写'}</dd></div>;
  const addressField = <div className="wide detail-contact-address"><dt>地址</dt><dd>{order.fulfillment.type === 'PICKUP' ? `门店自提${order.fulfillment.address ? ` · ${order.fulfillment.address}` : ''}` : order.fulfillment.address || '未填写'}</dd></div>;
  const orderContactFields = frontDeskView ? <>
    <div><dt>客户</dt><dd>{order.customer?.customerName || '未填写'}</dd></div>
    <div className="detail-contact-phone"><dt>电话</dt><dd>{order.customer?.phone ? <a href={`tel:${order.customer.phone}`}>{order.customer.phone}</a> : '未填写'}</dd></div>
    {!isDecorator && addressField}
    <div className="detail-order-meta"><dt>下单方式</dt><dd>{order.orderingMethod || '未填写'}</dd></div>
    {!isDecorator && orderCreatedField}
    {handoffField}
    {isDecorator && addressField}
  </> : <>
    {access.ordering && <>
      <div><dt>下单客户</dt><dd>{order.customer?.buyerName || '未填写'}</dd></div>
      <div><dt>下单方式</dt><dd>{order.orderingMethod || '未填写'}</dd></div>
    </>}
    {handoffField}
    {access.phone && <div><dt>客户手机号</dt><dd>{order.customer?.phone ? <a href={`tel:${order.customer.phone}`}>{order.customer.phone}</a> : '未填写'}</dd></div>}
    {access.ordering && orderCreatedField}
  </>;
  const orderCreatedTime = frontDeskView && <dl className="front-order-created">{orderCreatedField}</dl>;
  const structuredProduct = frontDeskView || compactProduction;
  const productionPermission = hasPermissions(account, 'ORDER_PRODUCTION_UPDATE');
  const canUpdateProduction = productionPermission || (hasPermissions(account, 'ORDER_READ') && hasOnlyOtherItems(order));
  const paid = order.paymentStatus === 'PAID';
  const canRecordPayment = hasPermissions(account, 'ORDER_AMOUNT_READ', 'ORDER_PAYMENT_UPDATE');
  const editingManualAmount = order.pricingMode !== 'ITEM_SUM' && canEditAmount && informationEditing;
  const reversalBlocked = editingManualAmount
    ? needsFreshDetail || readOnly || discardingImages || mutation.isPending || imageWriting || exportWriting
    : blocked;
  const deniedPayment = mutation.variables?.path === 'payment-status' && mutation.error instanceof ApiError && mutation.error.status === 403
    ? mutation.variables.body as { expectedVersion: number; paymentMethods: string[] } : undefined;
  const updatePayment = (paymentMethods: string[]) => mutation.mutate({
    path: 'payment-status', method: 'PATCH',
    body: { expectedVersion: order.version, paymentStatus: paymentMethods.length ? 'PAID' : 'UNPAID', paymentMethods },
  });
  const editAmountButton = canEditAmount && order.pricingMode !== 'ITEM_SUM' && !paid && !editing && (
    <button className="secondary compact" disabled={blocked} onClick={() => { mutation.reset(); setMessage(''); setEditing({ kind: 'amount', order, compactPayment: compactProduction }); }}><NotePencil />修改金额</button>
  );
  const amountEditing = editing?.kind === 'amount' && Boolean(informationEditor);
  // Keep the mounted editor in place when a profile refresh changes the layout.
  const compactPayment = editing?.compactPayment ?? compactProduction;
  const originalAmount = order.originalAmountCents ?? (order.memberAmountCents == null ? order.totalAmountCents : null);
  const memberAmount = order.memberAmountCents ?? null;
  const paymentPanel = <section className={`${compactPayment ? '' : 'panel '}payment-panel${frontDeskView ? ' front-payment-panel' : ''}`}>
    {(!compactPayment || editAmountButton) && <div className="section-heading payment-heading">{!compactPayment && <h2>金额与付款</h2>}{editAmountButton}</div>}
    {editing?.kind === 'amount' && <div className="amount-editor">{informationEditor}</div>}
    <div className="order-payment-amounts">
      <dl className="order-quoted-prices">
        <div><dt>原价</dt><dd>{money(originalAmount)}</dd></div>
        <div><dt>会员价</dt><dd>{money(memberAmount)}</dd></div>
        {frontDeskView && <div><dt>成交金额</dt><dd><strong className="order-amount">{money(order.totalAmountCents)}</strong></dd></div>}
      </dl>
      {!frontDeskView && <>
        <p className="muted">成交金额</p><strong className="order-amount">{money(order.totalAmountCents)}</strong>
        {editing?.kind !== 'amount' && <PriceReference items={order.items} original={originalAmount} member={memberAmount} />}
      </>}
      {paid && <p className="form-help">付款时间：{order.paidAt ? businessTime(order.paidAt) : '历史付款时间未记录'}</p>}
    </div>
    {access.amounts && <Payment status={order.paymentStatus} />}<p>支付方式：{channelLabels(selectedMethods(order)) || paymentMethodLabel(order.paymentMethod, order.paymentStatus)}</p>
    {paid && order.status === 'CANCELLED' && <p className="notice payment-lock">此订单取消前已登记付款，请在线下核对款项。</p>}
    {canRecordPayment && <OrderPaymentEditor key={`${order.version}:${paymentEditorSession}`} order={order} disabled={blocked} save={updatePayment}
      retryMethods={deniedPayment?.expectedVersion === order.version ? deniedPayment.paymentMethods : undefined}
      editingAmount={editingManualAmount} reversalBlocked={reversalBlocked} />}
    {editingManualAmount && mutation.variables?.path === 'payment-status' && <ErrorNotice error={mutation.error} />}
  </section>;
  const paymentView = access.amounts && (compactPayment ? (
    <details className="panel payment-disclosure" key={`${account.accountId}:${id}`}>
      <summary aria-disabled={amountEditing || undefined} onClick={event => {
        if (amountEditing) event.preventDefault();
        else if (paid && event.currentTarget.closest('details')?.open) setPaymentEditorSession(session => session + 1);
      }}>
        金额与付款<CaretDown aria-hidden="true" />
      </summary>
      {paymentPanel}
    </details>
  ) : paymentPanel);
  const editInfoButton = !editing && canEditInformation && <button className="secondary compact" disabled={blocked} onClick={() => { mutation.reset(); setMessage(''); setEditing({ kind: 'information', order }); }}><NotePencil />编辑资料</button>;
  const addProduct = canEditProducts && canEditItems(order) && (
    <button type="button" className="secondary compact" disabled={blocked} onClick={() => {
      mutation.reset();
      setMessage('');
      setEditing({ kind: 'item', order, compactProducts: compactProduction });
    }}><Plus />添加商品</button>
  );
  const addingItem = editing?.kind === 'item' && !editing.itemId;
  const renderProduct = (productIndex: number, images: ReactNode) => {
    const currentProduct = visibleItems[productIndex];
    const requirement = currentProduct && itemRequirement(currentProduct.attributes);
    const firstPanel = !stacked || productIndex === 0;
    const addHere = firstPanel && addProduct;
    const suffix = stacked ? `-${currentProduct.itemId}` : '';
    const currentComplete = currentProduct?.productionStatus === 'COMPLETED';
    const currentRemoved = Boolean(removedDraft && currentProduct?.itemId === removedDraft.itemId);
    const currentHighlighted = currentProduct && !currentRemoved && !currentComplete && highlightedItems.includes(currentProduct.itemId);
    const productNavigationView = currentProduct && (
      <div className="panel detail-product-selector" data-item-tone={productIndex % 10} role="group" aria-label={stacked ? `商品 ${productIndex + 1}` : '商品切换'}>
        <div className={`item-card-navigation detail-item-navigation ${compactProduction || visibleItems.length === 1 ? 'single-product' : ''}`}>
          {!compactProduction && visibleItems.length > 1 && (
            <button type="button" className="secondary icon-button" aria-label="上一个商品"
              disabled={switchingProductsBlocked} aria-disabled={productIndex === 0} onClick={() => selectProduct(productIndex - 1)}>
              <ArrowLeft />
            </button>
          )}
          <div className="item-card-caption">
            {stacked && <span>商品 {productIndex + 1} / {visibleItems.length}</span>}
            {!compactProduction && <ItemPageNumber current={productIndex + 1} total={visibleItems.length}
              disabled={switchingProductsBlocked} onJump={selectProduct} />}
            {currentRemoved && <span>已移除</span>}
            <strong title={currentProduct.name}>{currentProduct.name}</strong>
            {compactProduction && !frontDeskView && !access.productionView && <span>{productTypeLabel(currentProduct.productType || 'CAKE')}</span>}
          </div>
          {!compactProduction && visibleItems.length > 1 && (
            <button type="button" className="secondary icon-button" aria-label="下一个商品"
              disabled={switchingProductsBlocked} aria-disabled={productIndex === visibleItems.length - 1} onClick={() => selectProduct(productIndex + 1)}>
              <ArrowRight />
            </button>
          )}
        </div>
      </div>
    );
    const completion = currentProduct && !currentRemoved && (
      <label className={`detail-product-completion${currentHighlighted ? ' is-incomplete' : ''}${currentComplete ? ' is-complete' : ''}`}>
        {canUpdateProduction && (
          <input ref={productIndex === selectedIndex ? completionInput : undefined} type="checkbox" aria-label={`${currentProduct.name}制作完成`}
            aria-invalid={currentHighlighted || undefined} checked={currentComplete}
            disabled={blocked || !productionStatuses.includes(order.status)}
            onChange={event => mutation.mutate({
              path: `items/${currentProduct.itemId}/production-status`,
              method: 'PATCH',
              body: { expectedVersion: order.version, completed: event.target.checked },
            })} />
        )}
        <span>{currentComplete ? '已完成' : '未完成'}</span>
      </label>
    );
    const productActions = currentProduct && canEditProducts && canEditItems(order) && editing?.itemId !== currentProduct.itemId && (
      <div className="product-actions">
        <button type="button" className="text-button" disabled={blocked} onClick={() => {
          mutation.reset();
          setMessage('');
          setEditing({ kind: 'item', order, itemId: currentProduct.itemId, compactProducts: compactProduction });
        }}>编辑</button>
        <button type="button" className="text-button danger" disabled={blocked || !canRemoveItem(order, currentProduct.itemId)}
          title={order.items.length === 1 ? '至少保留一件有效商品' : undefined}
          onClick={() => {
            const notice = order.status === 'WAITING_DELIVERY' ? '移除后将通知制作同事重新核对。' : '';
            if (canRemoveItem(order, currentProduct.itemId) && window.confirm(`移除「${currentProduct.name}」？${notice}`)) {
              mutation.mutate({ path: `items/${currentProduct.itemId}/remove`, body: { expectedVersion: order.version } });
            }
          }}><Trash />移除</button>
      </div>
    );
    return <Fragment key={compactProduction ? currentProduct?.itemId : undefined}>
      {productNavigationView}
      <section className="panel order-products" data-item-tone={currentProduct ? productIndex % 10 : undefined} aria-labelledby={`order-products-title${suffix}`}>
        <div className="section-heading">
          <h2 id={`order-products-title${suffix}`}>商品资料</h2>
          {(compactProduction || frontDeskView) && completion}{!compactProduction && addHere}
        </div>
        {currentProduct && (
          <div className="products detail-products detail-product-card">
            {compactProduction && (addHere || productActions) && <div className="detail-product-management">{productActions}{addHere}</div>}
            {access.productionView ? <ProductionProductFields item={currentProduct} completion={completion} compact={compactProduction} /> : structuredProduct ? (
              <FrontProductDetails itemSum={order.pricingMode === 'ITEM_SUM'}
                item={currentProduct} prices={access.amounts} actions={compactProduction ? undefined : productActions}>
                {editing?.kind === 'item' && editing.itemId === currentProduct.itemId ? itemEditor : null}
              </FrontProductDetails>
            ) : (
              <Product completion={completion} itemSum={order.pricingMode === 'ITEM_SUM'} item={currentProduct} prices={access.amounts} actions={productActions}>
                {editing?.kind === 'item' && editing.itemId === currentProduct.itemId ? itemEditor : null}
              </Product>
            )}
            {access.productionView && editing?.kind === 'item' && editing.itemId === currentProduct.itemId && itemEditor}
            {access.productionView && !compactProduction && productActions}
            {(structuredProduct || access.productionView) && <ProductAdditionalFields item={currentProduct} />}
            {(structuredProduct || access.productionView) && (
              <section className="front-order-requirements" aria-labelledby={`front-requirements-title${suffix}`}>
                <h3 id={`front-requirements-title${suffix}`}>特殊要求</h3>
                <p className={requirement ? 'has-requirement' : undefined}>{requirement || '无'}</p>
              </section>
            )}
          </div>
        )}
        {!currentProduct && compactProduction && addHere}
        {!compactProduction && addingItem && <div className="item-add"><h3>添加商品</h3>{itemEditor}</div>}
        {images}
        {currentProduct && (structuredProduct || access.productionView) && <RecentProductNotes item={currentProduct} />}
      </section>
    </Fragment>;
  };
  return <div className={`detail-page${access.productionView ? ' production-detail' : ''}${compactProduction ? ' compact-production-detail' : ''}`}>
    {returnHref && <a className="back-link" href={returnHref} aria-disabled={mutation.isPending || imageWriting || exportWriting} onClick={event => { if (mutation.isPending || imageWriting || exportWriting) event.preventDefault(); }}><ArrowLeft />{returnLabel}</a>}
    <div className="page-heading">
      <div className="order-detail-title">
        <h1>{titleProductName || `订单 #${order.orderNo}`}{titleProductName && order.items.length > 1 && ` · 另有 ${order.items.length - 1} 项`}</h1>
        {titleProductName && <p className="muted order-detail-number">订单 #{order.orderNo}</p>}
      </div>
      <div className="badges"><Status order={order} />{access.amounts && <Payment status={order.paymentStatus} />}</div>
    </div>
    {access.customer && <CustomerOrderOrigin orderId={id} />}
    {order.deletion && <div className="notice" role="status"><p>已删除 · {time(order.deletion.deletedAt, true)} · {order.deletion.employeeName}</p><p>删除原因：{order.deletion.reason}</p><p>恢复前不参与工作台和经营统计。</p>{access.delete && access.deleted && <button type="button" className="secondary" disabled={needsFreshDetail || mutation.isPending || imageWriting || discardingImages || exportWriting || Boolean(editing)} onClick={() => {
      const payment = order.paymentStatus === 'PAID' ? '已付款' : order.paymentStatus === 'UNPAID' ? '未付款' : '付款状态不可见';
      const status = statusLabel({ ...order, deletion: null, deleted: false });
      if (window.confirm(`确认恢复订单 #${order.orderNo}？将按「${status}」恢复，付款状态为「${payment}」。`))
        mutation.mutate({ path: 'restore', body: { expectedVersion: order.version } });
    }}>恢复订单</button>}{editing && <button type="button" className="secondary" disabled={mutation.isPending || imageWriting || discardingImages} onClick={closeLockedEditor}>关闭编辑草稿</button>}</div>}
    {readOnly && !order.deletion && <div className="notice" role="status">订单已删除，当前页面只保留原有资料和未保存输入，不可继续操作。{editing && <button type="button" className="secondary" disabled={mutation.isPending || imageWriting || discardingImages} onClick={closeLockedEditor}>关闭编辑草稿</button>}</div>}
    {!readOnly && informationEditRevoked && <div className="notice" role="status">
      <p>{editing?.kind === 'amount' ? '当前岗位无法修改订单金额。' : editing?.kind === 'item' ? '当前岗位无法修改商品资料。' : '当前岗位无法修改订单资料。'}已暂存的草稿会保留。</p>
      <button type="button" className="secondary" disabled={mutation.isPending || imageWriting || discardingImages} onClick={closeLockedEditor}>关闭编辑草稿</button>
    </div>}
    <ErrorNotice error={detail.error} retry={() => void detail.refetch()} />
    {readsBeforeUnknownWrite !== null && <div className="notice" role="status">
      {needsFreshDetail ? <>保存结果待核对，请先重新读取订单。你可以离开此页。
        <button type="button" className="text-button" disabled={detail.isFetching} onClick={() => void synchronize(client, id)}>重新读取订单</button>
      </> : <>已重新读取订单，请核对当前资料和操作记录后再操作。</>}
    </div>}
    {canViewLockedDrafts && <LockedOrderDrafts accountId={account.accountId} order={order}
      access={draftAccess} canViewItems={access.business || otherOnly} />}
    <div className="feedback" aria-live="polite">{message && (!itemMutation || canEditItems(order)) && <div className="notice success"><CheckCircle />{message}<button type="button" className="text-button" aria-label="关闭操作提示" onClick={() => setMessage('')}>关闭</button></div>}<ErrorNotice error={mutation.error === handledGateError || editing || (mutation.variables?.addition && creationResultUnknown(mutation.error)) || (mutation.variables?.noteRequest && pendingNotes.some(record => record.requestId === mutation.variables?.noteRequest?.requestId)) ? null : mutation.error} /></div>
    <div className="detail-summary">{unknownStatus && <p className="notice" role="alert">页面暂不识别此订单状态，订单仍可查看。请保存当前内容后刷新页面，更新前暂停业务操作。</p>}
    <section className="panel detail-status production-summary"><div className="section-heading"><h2><Clock />制作摘要</h2><span className="muted">{order.items.length} 项 · {order.items.reduce((sum, item) => sum + item.quantity, 0)} 件</span></div>
      <OrderProgress order={order} />
      <div className="actions">
        {previous && (previous.path === 'production-actions' ? canUpdateProduction : hasPermissions(account, ...previous.permissions)) && <button className="secondary" disabled={needsFreshDetail || mutation.isPending || imageDraft || imageWriting || exportWriting || Boolean(editing && !(previous.action === 'REOPEN_PRODUCTION' && editing.kind === 'item'))} onClick={moveBack}><ArrowLeft />{previous.label}</button>}
        {production && canUpdateProduction && (
          <button ref={productionButton} className="primary" disabled={blocked} onClick={() => {
            if (production === 'COMPLETE_DECORATION' && showIncompleteItems(order)) return;
            mutateAction(production, 'production-actions');
          }}>{actionNames[production]}<ArrowRight /></button>
        )}
        {fulfillment && (otherOnly || (!isSingleJobDecorator && hasPermissions(account, 'ORDER_FULFILLMENT_UPDATE'))) && <button className="primary" disabled={blocked} onClick={() => mutateAction(fulfillment, 'fulfillment-actions')}>{actionNames[fulfillment]}<ArrowRight /></button>}
      </div>
      {production === 'COMPLETE_DECORATION' && canUpdateProduction && incompleteItems.length > 0 && (
        <p className="form-help" role="status">还有 {incompleteItems.length} 项商品未完成</p>
      )}
      {access.history && <a className="text-button" href={orderHref(id, returnToCalendar, 'ORDER_PRODUCTION_CHANGED', true)}>制作记录<ArrowRight /></a>}
    </section>
    </div>
    {showIncompleteDialog && (
      <dialog ref={completionDialog} className="draft-dialog production-incomplete-dialog"
        aria-labelledby="production-incomplete-title" aria-describedby="production-incomplete-description"
        onCancel={event => {
          event.preventDefault();
          closeIncompleteDialog();
        }}>
        <h2 id="production-incomplete-title">还有 {incompleteItems.length} 项商品未完成</h2>
        <p id="production-incomplete-description">选择商品，核对后勾选完成。</p>
        <ul>
          {incompleteItems.map(({ item, number }) => (
            <li key={item.itemId}>
              <button type="button" className="secondary" onClick={() => closeIncompleteDialog(item.itemId)}>
                第 {number} 个商品 · {item.name}
              </button>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button type="button" className="secondary" onClick={() => closeIncompleteDialog()}>关闭</button>
        </div>
      </dialog>
    )}
    {frontDeskView && <section className="panel front-order-information" aria-labelledby="front-order-information-title">
      <div className="section-heading"><h2 id="front-order-information-title">订单信息</h2>{editInfoButton}</div>
      {editing?.kind === 'information' && informationEditor ? <>
        {informationEditor}
        {!isDecorator && orderCreatedTime}
      </> : (
        <dl className="front-order-grid front-order-overview">
          {orderTimeFields}
          {!isDecorator && orderContactFields}
        </dl>
      )}
    </section>}
    {(access.productionView || (otherOnly && !frontDeskView)) && <section className="panel production-order-information" aria-labelledby="production-order-information-title">
      <div className="section-heading"><h2 id="production-order-information-title">订单信息</h2>{otherOnly && editInfoButton}</div>
      {otherOnly && editing?.kind === 'information' && informationEditor ? informationEditor : <dl className="production-order-fields production-order-contact">
        {orderTimeFields}
        {!isDecorator && orderContactFields}
      </dl>}
    </section>}
    {compactProduction && addingItem && <div className="panel item-add"><h3>添加商品</h3>{itemEditor}</div>}
    <OrderImages key={id} onUploadsComplete={() => setMessage(current => current === uploadWarning ? '' : current)} order={order} stacked={stacked} editingItemId={editing?.itemId} accountId={account?.accountId || ''} canUpload={hasPermissions(account, 'ORDER_IMAGE_UPLOAD')} canDelete={hasPermissions(account, 'ORDER_IMAGE_DELETE')} productionView={access.productionView} hideImageManagement={isSingleJobDecorator} compact ownerSession={imageSessionReady ? imageSession.current : undefined} editSession={editing ? imageSession.current : undefined} editActions={imageActions} recover={!readOnly && canEditInformation ? session => { imageSession.current = session; setEditing({ kind: 'information', order }); mutation.reset(); } : undefined} blocked={needsFreshDetail || mutation.isPending || discardingImages || Boolean(editing?.kind === 'item' && !editing.itemId) || exportWriting || readOnly || informationEditRevoked} onDraftChange={imageDraftChange} onWritingChange={imageWritingChange}>
      {imagesFor => stacked
        ? visibleItems.map((item, index) => renderProduct(index, imagesFor(item.itemId)))
        : renderProduct(selectedIndex, imagesFor(visibleItems[selectedIndex]?.itemId))}
    </OrderImages>
    {frontDeskView && paymentView}
    <details className="panel note-panel" aria-label="工作沟通备注"><summary>工作备注与沟通</summary><div className="section-heading"><h2><NotePencil />工作备注与沟通</h2><a className="text-button" href={orderHref(id, returnToCalendar, 'NOTE', true)}>全部备注<ArrowRight /></a></div>
    {pendingNotes.length > 0 && hasPermissions(account, 'ORDER_NOTE_CREATE') && <div>
      <p className="form-help" role="status">{memoryNotes.length ? '部分备注未能保存在本机，请在关闭页面前重试。' : '发布结果待确认。'}</p>
      <ul>{pendingNotes.map(record => <li key={record.requestId}>
        <span>{record.itemId ? order.items.find(item => item.itemId === record.itemId)?.name || '已移除的商品' : '整张订单'}</span>
        <p className="product-spec-text">{record.content}</p>
        <button type="button" className="secondary compact" disabled={blocked || Boolean(note.trim())} onClick={() => publishNote(record)}>重试发布</button>
      </li>)}</ul>
    </div>}
    {hasPermissions(account, 'ORDER_NOTE_CREATE') && <form className="note-form" onSubmit={event => {
      event.preventDefault();
      publishNote();
    }}>
      <label>备注对象<Select label="备注对象" value={itemId} onChange={setItemId}
        disabled={mutation.isPending || readOnly}><option value="">整张订单</option>{order.items.map(item => <option key={item.itemId} value={item.itemId}>{item.name}</option>)}
        {itemId && !order.items.some(item => item.itemId === itemId) && <option value={itemId}>已移除的商品</option>}</Select></label>
      <label className="note-content">备注内容<textarea placeholder="记录制作、交接过程中的沟通信息" value={note}
        onChange={event => setNote(event.target.value)} required disabled={mutation.isPending || readOnly} rows={3} /></label>
      <button className="primary" disabled={blocked || !note.trim() || Boolean(itemId && !order.items.some(item => item.itemId === itemId))}>
        {mutation.isPending && mutation.variables?.path === 'notes' ? '正在发布…' : '发布备注'}<ArrowRight />
      </button>
    </form>}
      <ActivityFeed id={id} type="NOTE" items={order.items} preview />
    </details>
    {frontDeskView && <details className="panel order-supplement"><summary>补充资料</summary><dl className="info-grid supplementary-contact">
      <div><dt>业绩归属员工</dt><dd>{order.creditedEmployee ? `${order.creditedEmployee.nickname} · ${order.creditedEmployee.employeeNumber}` : '未归属'}</dd></div>
      <div><dt>会员手机</dt><dd>{order.customer?.memberPhone || '未填写'}</dd></div>
      <div><dt>下单客户</dt><dd>{order.customer?.buyerName || '未填写'}</dd></div>
    </dl></details>}
    {access.export && account.jobRoles.includes('STORE_MANAGER') && <SingleOrderExport orderId={id} orderNo={order.orderNo} blocked={busy} onPendingChange={exportWritingChange} />}
    {order.status === 'CANCELLED' && <Empty>{access.history ? '订单已取消，历史记录保留。' : '订单已取消，制作资料保留。'}</Empty>}
    {!frontDeskView && paymentView}
    {access.history && <details className="panel operation-history" aria-label="操作记录"><summary>操作记录</summary><div className="section-heading"><h2><ListBullets />最近操作记录</h2><a className="text-button" href={orderHref(id, returnToCalendar, undefined, true)}>全部操作记录<ArrowRight /></a></div><ActivityFeed id={id} items={order.items} preview /></details>}
    {!isSingleJobDecorator && hasPermissions(account, 'ORDER_CANCEL') && !readOnly && !['COMPLETED', 'CANCELLED'].includes(order.status) &&
      <OrderActionConfirmation key="cancel" action="cancel" order={order} reason={reason} setReason={setReason} disabled={blocked} writing={mutation.isPending}
        onConfirm={(expectedVersion, reason) => mutation.mutate({ path: 'cancel', body: { expectedVersion, reason } })}>
        {access.amounts && paid && <p className="form-help">此订单已登记付款，取消后请在线下核对款项。</p>}
      </OrderActionConfirmation>}
    {access.delete && !readOnly &&
      <OrderActionConfirmation key="delete" action="delete" order={order} reason={deleteReason} setReason={setDeleteReason} disabled={blocked} writing={mutation.isPending}
        onConfirm={(expectedVersion, reason) => mutation.mutate({ path: 'delete', body: { expectedVersion, reason } })} />}
    {isDecorator && (frontDeskView || access.productionView) && <section className="panel" aria-labelledby="order-contact-title">
      <div className="section-heading"><h2 id="order-contact-title">客户与交接</h2></div>
      <dl className={frontDeskView ? 'front-order-grid' : 'production-order-fields production-order-contact'}>{orderContactFields}</dl>
      {orderCreatedTime}
    </section>}
  </div>;
}
