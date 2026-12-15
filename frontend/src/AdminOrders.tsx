import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, authenticatedFetch, readQueryWithDenial } from './api';
import { orderAccess } from './access';
import { businessDate, today, shiftDate } from './dates';
import { calendarStatusOptions, calendarStatusCriteria } from './calendarFilters';
import { OrderingMethodInput } from './OrderingMethodInput';
import { paymentMethods, paymentMethodLabel } from './orderPayment';
import { exportOptions, saveExportFile, exportFilename } from './exportFiles';
import { defaultManagementDraft, exactYuan, managementQuery, orderPageSize, orderPagination } from './management';
import { DateInput } from './DateInput';
import { Select } from './Select';
import { productTypeLabel } from './productTypes';
import type { ManagementDraft, ManagementView } from './management';
import type { Account } from './types';
import { Empty, ErrorNotice, Loading, Payment, Status } from './ui';

interface ReportRow { orderId: string; orderNo: string; receiveDate: string; status: string; paymentStatus: string; fulfillmentType?: string; deleted: boolean; deletion?: unknown;
  customerName: string | null; phone: string; employeeNumber: string | null; employeeName: string | null;
  totalAmountCents: string | null; matchingQuantity: number; cakeQuantity: number; products: string; productTypes: string[] }
interface SizeSummary { size: string | null; orderCount: number; cakeQuantity: number }
interface EmployeeSummary { employeeId: string | null; employeeNumber: string | null; employeeName: string | null; orderCount: number;
  matchingQuantity: number; cakeQuantity: number; totalAmountCents: string; paidAmountCents: string; unpaidAmountCents: string; missingAmountOrders: number }
interface Report { items: ReportRow[]; totals: { orderCount: number; matchingQuantity: number; cakeQuantity: number; unclassifiedCakeQuantity: number; totalAmountCents: string;
  paidAmountCents: string; unpaidAmountCents: string; missingAmountOrders: number }; sizes: SizeSummary[]; employees: EmployeeSummary[]; page: number; size: number }
function isDeletedOnlyDenial(deleted: boolean, error: ApiError) {
  return deleted && error.code === 'ORDER_DELETED_FORBIDDEN';
}
function OrderPagination({ total, page, busy, onPage, bottom = false }: {
  total: number; page: number; busy: boolean; onPage: (page: number) => void; bottom?: boolean;
}) {
  const state = orderPagination(total, page);
  return <nav className="order-pagination" aria-label={bottom ? '订单明细分页（下方）' : '订单明细分页（上方）'}>
    <span className="page-range" aria-live="polite">共 {state.total} 单{state.total > 0 && ` · 第 ${state.from}–${state.through} 单`}</span>
    {!bottom && <span className="page-size">每页 {orderPageSize} 条</span>}
    <div className="page-buttons"><button type="button" className="secondary" disabled={busy || state.current === 1} onClick={() => onPage(state.current - 1)}>上一页</button>
      {state.pages.map((entry, index) => entry === 'gap' ? <span className="page-gap" aria-hidden="true" key={`gap-${index}`}>…</span> : <button type="button" className="page-button" aria-label={`第 ${entry} 页`} aria-current={entry === state.current ? 'page' : undefined} disabled={busy || entry === state.current} key={entry} onClick={() => onPage(entry)}>{entry}</button>)}
      <button type="button" className="secondary" disabled={busy || state.current === state.last} onClick={() => onPage(state.current + 1)}>下一页</button></div>
    <span className="page-count">第 {state.current} / {state.last} 页</span>
  </nav>;
}
const issues = {
  COMPLETED_UNPAID: '已完成未登记付款', MISSING_AMOUNT: '已完成未填金额',
  CANCELLED_PAID: '已取消仍登记已付', OVERDUE_UNPAID: '已完成且出货超过 7 天未付', EARLY_DATE: '取货日期早于录单日',
};
type Review = { total: number; items: { orderId: string; orderNo: string; receiveDate: string }[] };

function ReviewOrders({ openOrder }: { openOrder: (event: MouseEvent<HTMLAnchorElement>, id: string) => void }) {
  const [issue, setIssue] = useState('COMPLETED_UNPAID');
  const [page, setPage] = useState(1);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['management-orders', false, 'review', issue, page], gcTime: 0,
    queryFn: ({ signal }) => readQueryWithDenial<Review>(`/admin/orders/review?issue=${issue}&page=${page}`, signal),
  });
  const data = query.data && !('denied' in query.data) ? query.data : undefined;
  const error = query.error ?? (query.data && 'denied' in query.data ? query.data.denied : undefined);
  useEffect(() => {
    if (error instanceof ApiError && error.status === 403) void client.invalidateQueries({ queryKey: ['me'], exact: true });
  }, [client, error]);
  useEffect(() => {
    if (data && page > 1 && !data.items.length) setPage(Math.max(1, Math.ceil(data.total / 20)));
  }, [data, page]);
  return <section className="panel" aria-label="经营异常核对">
    <p className="muted">核对全部未删除订单，不受下方筛选影响。登记状态请与实际收款、退款和交付记录核实。</p>
    <label>核对项目<Select label="核对项目" value={issue} onChange={value => { setIssue(value); setPage(1); }}>
      {Object.entries(issues).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </Select></label>
    <ErrorNotice error={error} />
    {query.isPending && <Loading />}
    {!error && data && <>
      <p role="status">{data.items.length ? `共 ${data.total} 单 · 第 ${page} 页` : '本页没有待核对订单'}</p>
      {data.items.map(order => <p key={order.orderId}><a href={`#/orders/${order.orderId}`} onClick={e => openOrder(e, order.orderId)}>
        {order.orderNo} · 取货 {order.receiveDate}</a></p>)}
      <div className="actions">
        {page > 1 && <button className="secondary" onClick={() => setPage(page - 1)}>上一页</button>}
        {data.total > page * 20 && <button className="secondary" onClick={() => setPage(page + 1)}>下一页</button>}
      </div>
    </>}
  </section>;
}

export function AdminOrders({ canReview, canExport, canReadDeleted, profileUpdatedAt, initialView, onViewChange, onOpenOrder, onWritingChange }: {
  canReview: boolean; canExport: boolean; canReadDeleted: boolean; profileUpdatedAt: number;
  initialView?: ManagementView | null; onViewChange: (view: ManagementView) => void; onOpenOrder: (id: string) => void; onWritingChange: (pending: boolean) => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<ManagementDraft>(() => initialView?.draft || defaultManagementDraft(today()));
  const [applied, setApplied] = useState(initialView?.applied || draft);
  const [page, setPage] = useState(initialView?.page || 1);
  const [validation, setValidation] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sizesOpen, setSizesOpen] = useState(true);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const [deletedDenial, setDeletedDenial] = useState<{ error: ApiError; profileUpdatedAt: number }>();
  const pendingDrill = useRef(false);
  const orderResults = useRef<HTMLHeadingElement>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<{ controller: AbortController; deleted: boolean } | null>(null);
  useLayoutEffect(() => () => { active.current?.controller.abort(); onWritingChange(false); }, [onWritingChange]);
  const deleted = Boolean(applied.deleted);
  const deletedError = deletedDenial?.profileUpdatedAt === profileUpdatedAt ? deletedDenial.error : undefined;
  const deletedAvailable = canReadDeleted && !deletedError;
  const resetDeletedView = useCallback(() => {
    const next = defaultManagementDraft(today());
    setDraft(next); setApplied(next); setPage(1); setValidation('');
  }, []);
  useLayoutEffect(() => {
    const running = active.current;
    if (running && (!canExport || (running.deleted && !deletedAvailable))) running.controller.abort();
  }, [canExport, deletedAvailable]);
  if (!deletedAvailable && (draft.deleted || deleted)) {
    resetDeletedView(); setNotice('');
  }
  const params = managementQuery(applied);
  const query = useQuery({ queryKey: ['management-orders', deleted, params, page, orderPageSize], enabled: !deleted || deletedAvailable,
    queryFn: async ({ signal }) => {
      const result = await readQueryWithDenial<Report>(`/admin/orders?${params}&page=${page}&size=${orderPageSize}`, signal);
      if ('denied' in result) {
        const running = active.current;
        // 在发布拒绝结果与刷新权限资料前取消下载，避免迟到的文件继续保存。
        if (result.denied.status === 403 && running && (running.deleted || !isDeletedOnlyDenial(deleted, result.denied))) running.controller.abort();
        return result;
      }
      return { ...result, items: result.items.map(row => ({ ...row, deletion: row.deleted ? {} : null })) };
    } });
  const denied = query.data && 'denied' in query.data ? query.data.denied : undefined;
  const queryError = query.error ?? denied;
  const report = query.data && !('denied' in query.data) ? query.data : undefined;
  useEffect(() => {
    if (denied?.status !== 403) return;
    const deletedOnly = isDeletedOnlyDenial(deleted, denied);
    client.removeQueries({ queryKey: deletedOnly ? ['management-orders', true] : ['management-orders'], type: 'inactive' });
    if (deleted) {
      setDeletedDenial({ error: denied, profileUpdatedAt: client.getQueryState(['me'])?.dataUpdatedAt ?? 0 });
      resetDeletedView(); setNotice('');
    }
    void client.invalidateQueries({ queryKey: ['me'], exact: true });
  }, [client, deleted, denied, resetDeletedView]);
  useEffect(() => {
    if (deleted || !deletedDenial) return;
    // 退出已删除模式后移除旧拒绝记录，重新获权时从服务端读取。
    client.removeQueries({ queryKey: ['management-orders', true], type: 'inactive' });
    if (!deletedError) setDeletedDenial(undefined);
  }, [client, deleted, deletedDenial, deletedError]);
  const pagination = orderPagination(report?.totals.orderCount || 0, page);
  const outsidePage = Boolean(report && page > pagination.last);
  useEffect(() => { if (outsidePage) setPage(pagination.last); }, [outsidePage, pagination.last]);
  useEffect(() => { onViewChange({ draft, applied, page }); }, [draft, applied, page, onViewChange]);
  const openOrder = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (busy) { event.preventDefault(); return; }
    onViewChange({ draft, applied, page }); onOpenOrder(id);
  };
  const statusCriteria = calendarStatusCriteria(draft.status);
  const statusFulfillment = statusCriteria.view ? 'DELIVERY' : statusCriteria.fulfillmentType;
  const change = <K extends keyof ManagementDraft>(key: K, value: ManagementDraft[K]) => { setDraft(current => ({ ...current, [key]: value, allUnpaid: false })); setValidation(''); };
  const modified = JSON.stringify(draft) !== JSON.stringify(applied);
  const employeeOrdersDisabledReason = busy ? '正在导出，完成后可查看该员工订单。'
    : modified ? '筛选条件已修改，请先点击“查询”。'
    : applied.allUnpaid ? '所有历史未付款模式下暂不可用，请展开筛选条件，选择日期范围后查询。' : '';
  const drill = (changes: Partial<ManagementDraft>) => { const next = { ...applied, ...changes, allUnpaid: false }; setDraft(next); setApplied(next); setPage(1); setNotice('已按所选分组筛选明细。'); pendingDrill.current = true; };
  useEffect(() => {
    if (pendingDrill.current && !query.isFetching && report && !outsidePage) {
      pendingDrill.current = false; orderResults.current?.scrollIntoView({ block: 'start' });
    }
  }, [query.isFetching, report, outsidePage, applied, page]);
  const preset = (kind: 'todayCreated' | 'monthWithNotes') => {
    const date = today(), next = defaultManagementDraft(date);
    if (kind === 'monthWithNotes') {
      next.dateBasis = 'RECEIVE';
      next.hasWorkNotes = true;
    } else next.from = date;
    setDraft(next); setApplied(next); setPage(1); setValidation(''); setNotice('');
    if (managementQuery(next) === params && page === 1) void query.refetch();
  };
  const clearFilters = () => {
    const next = { ...defaultManagementDraft(today()), dateBasis: applied.dateBasis, from: applied.from, through: applied.through, deleted: applied.deleted };
    setDraft(next); setApplied(next); setPage(1); setValidation(''); setDownloadError(null);
    setNotice('筛选已清除，保留当前查询的日期范围和口径。');
    if (managementQuery(next) === params && page === 1) void query.refetch();
  };
  async function download(kind: 'summary' | 'zip') {
    if (active.current) return;
    const controller = new AbortController(); active.current = { controller, deleted };
    setBusy(true); onWritingChange(true); setDownloadError(null); setNotice('');
    try {
      const zip = kind === 'zip';
      const filters = Object.fromEntries([...new URLSearchParams(params)].map(([key, value]) => [key, ['unassigned', 'includeCancelled', 'allUnpaid', 'deleted', 'hasWorkNotes'].includes(key) ? value === 'true' : value]));
      const response = await authenticatedFetch(zip ? '/admin/orders/exports/zip' : `/admin/orders/export?${params}`, {
        signal: controller.signal, ...(zip ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(filters) } : {}),
      });
      if (!response.ok) { const body = await response.json().catch(() => null); throw new ApiError(response.status, body?.code || `HTTP_${response.status}`); }
      if (response.headers.get('Content-Type')?.split(';')[0].trim() !== (zip ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
      const blob = await response.blob(); if (!blob.size) throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
      const fallback = zip ? `${applied.deleted ? '已删除' : ''}订单-${applied.from}-${applied.through}.zip` : applied.allUnpaid ? '所有历史未付款订单.xlsx' : `订单经营明细-${applied.from}-${applied.through}.xlsx`;
      const access = orderAccess(client.getQueryData<Account>(['me']));
      if (controller.signal.aborted || !access.managementExport || (deleted && !access.deleted)) return;
      saveExportFile({ blob, filename: exportFilename(response.headers.get('Content-Disposition'), fallback) });
      setNotice('文件已交给浏览器下载，请在下载记录中确认保存。');
    } catch (error) { if (!controller.signal.aborted) setDownloadError(error); }
    finally { if (active.current?.controller === controller) { active.current = null; setBusy(false); onWritingChange(false); } }
  }
  return <div className="management-page"><div className="page-heading"><div><h1>订单查询与统计</h1></div></div>
    {canReview && !deleted && <button type="button" className="secondary" aria-expanded={reviewOpen} onClick={() => setReviewOpen(!reviewOpen)}>经营异常核对</button>}
    {canReview && !deleted && reviewOpen && <ReviewOrders openOrder={openOrder} />}
    <div className="actions" aria-label="快捷查询"><button type="button" className="secondary" disabled={busy} onClick={() => preset('todayCreated')}>今天录入</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => preset('monthWithNotes')}>本月出货有备注</button>{deletedAvailable && <button type="button" className="secondary" disabled={busy} aria-pressed={Boolean(applied.deleted)} onClick={() => { const date = today(), next = { ...defaultManagementDraft(date), from: shiftDate(date, -29), deleted: true, includeCancelled: true }; setDraft(next); setApplied(next); setPage(1); setValidation(''); setNotice(''); }}>已删除订单</button>}{applied.deleted && <button type="button" className="secondary" disabled={busy} onClick={resetDeletedView}>返回正常订单</button>}</div>
    {applied.deleted && <p className="notice" role="status">按删除日期查询已删除订单。恢复前仅可查看，不参与经营统计。</p>}
    <div className="actions history-unpaid-action"><button type="button" className="secondary" aria-pressed={Boolean(applied.allUnpaid)} disabled={busy} onClick={() => { const next = { ...defaultManagementDraft(today()), allUnpaid: true }; setDraft(next); setApplied(next); setPage(1); setValidation(''); setFiltersOpen(false); }}>所有历史未付款</button><button type="button" className="secondary" disabled={busy} onClick={clearFilters}>清除筛选</button><button type="button" className="text-button" aria-expanded={filtersOpen} aria-controls="management-advanced-filters" onClick={() => setFiltersOpen(value => !value)}>{filtersOpen ? '收起筛选' : '展开筛选条件'}</button></div>
    <section className="panel" id="management-advanced-filters" hidden={!filtersOpen}><form onSubmit={event => { event.preventDefault(); try { managementQuery(draft); setApplied({ ...draft }); setPage(1); setValidation(''); setNotice(''); if (!modified) void query.refetch(); } catch (error) { setValidation((error as Error).message); } }}>
      <fieldset className="export-filters management-filters" disabled={busy}>
        {!draft.deleted && <label className="management-filter-wide">日期口径<Select label="日期口径" disabled={busy} value={draft.dateBasis} onChange={value => change('dateBasis', value)}><option value="RECEIVE">取货日期</option><option value="CREATED">录单日期（北京时间）</option></Select></label>}
        <label>开始日期<DateInput label="开始日期" disabled={busy} required value={draft.from} onChange={value => change('from', value)} /></label>
        <label>结束日期（含当天）<DateInput label="结束日期（含当天）" disabled={busy} required value={draft.through} onChange={value => change('through', value)} /></label>
        <label>订单状态<Select label="订单状态" value={draft.status} onChange={value => change('status', value)}>
          <option value="">全部</option>{calendarStatusOptions(draft.from === today() && draft.through === today()).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select></label>
        <label>付款状态<Select label="付款状态" value={draft.paymentStatus} onChange={value => change('paymentStatus', value)}>
          <option value="">全部</option>{Object.entries(exportOptions.paymentStatus).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select></label>
        <label>配送或自提<Select label="配送或自提" disabled={busy || Boolean(statusFulfillment)} value={statusFulfillment || draft.fulfillmentType} onChange={value => change('fulfillmentType', value)}>
          <option value="">全部</option>{Object.entries(exportOptions.fulfillmentType).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select></label>
        <label>蛋糕尺寸<input value={draft.sizeInches} placeholder="例如 6+8寸双层" onChange={e => change('sizeInches', e.target.value)} /></label>
        <label>下单方式<OrderingMethodInput id="management-orderingMethod" disabled={busy} value={draft.orderingMethod || ''} custom={draft.orderingMethodCustom} emptyLabel="全部"
          onChange={method => { setDraft(current => ({ ...current, ...method, allUnpaid: false })); setValidation(''); }} /></label>
        <label>支付方式<Select label="支付方式" id="management-paymentMethod" disabled={busy} value={draft.paymentMethod || ''} onChange={value => change('paymentMethod', value)}>
          <option value="">全部</option>{Object.entries(paymentMethods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          <option value="UNKNOWN">{paymentMethodLabel(null, 'PAID')}</option>
        </Select></label>
        <label>客户／电话<input value={draft.keyword} placeholder="客户姓名、电话或订单号" maxLength={100} onChange={e => change('keyword', e.target.value)} /></label>
        <label>商品名称<input value={draft.productName ?? ''} maxLength={100} onChange={e => change('productName', e.target.value)} /></label>
        <label className="check-label"><input type="checkbox" checked={Boolean(draft.hasWorkNotes)} onChange={e => change('hasWorkNotes', e.target.checked)} />仅有工作备注</label>
        <label className="check-label"><input type="checkbox" checked={draft.unassigned} onChange={e => change('unassigned', e.target.checked)} />仅未归属订单</label>
        <label className="check-label"><input type="checkbox" checked={draft.includeCancelled} onChange={e => change('includeCancelled', e.target.checked)} />包含已取消订单</label>
      </fieldset>
      {validation && <p role="alert" className="field-error">{validation}</p>}
      <div className="actions"><button className="primary" disabled={busy}>查询</button></div>
    </form></section>
    {canExport && <div className="actions management-exports">{!applied.deleted && <button type="button" className="secondary" disabled={busy || query.isFetching || Boolean(queryError) || modified} onClick={() => void download('summary')}>{busy ? '正在生成…' : '导出统计汇总 Excel'}</button>}<button type="button" className="secondary" disabled={busy || query.isFetching || Boolean(queryError) || modified} onClick={() => void download('zip')}>{busy ? '正在生成，请稍候…' : '导出逐单 Excel ZIP'}</button><span className="form-help">逐单导出最多 100 单，每单一份 Excel。</span></div>}
    {modified && <p className="notice" role="status">筛选已修改，查询后生效</p>}
    <ErrorNotice error={queryError} retry={() => void query.refetch()} /><ErrorNotice error={canReadDeleted ? deletedError : undefined} retry={() => void client.invalidateQueries({ queryKey: ['me'], exact: true })} /><ErrorNotice error={downloadError} />{notice && <p className="notice success" role="status">{notice}</p>}
    {query.isPending || outsidePage ? <Loading /> : report && <>{!applied.deleted && <><dl className="report-totals"><div><dt>匹配订单</dt><dd>{report.totals.orderCount} 单</dd></div><div><dt>订单总额</dt><dd>¥{exactYuan(report.totals.totalAmountCents)}</dd></div></dl>
      {applied.paymentMethod && <p className="form-help">金额为匹配订单的整单成交额，各付款方式的查询结果不可相加。</p>}
      <p className="report-range">{applied.allUnpaid ? '所有历史未付款 · 不限日期 · 按下单时间从早到晚（含已取消订单）' : `${businessDate(applied.from)} 至 ${businessDate(applied.through)} · ${applied.dateBasis === 'CREATED' ? '录单日期' : '取货日期'}`}{applied.hasWorkNotes && ' · 仅有工作备注'}</p>
      <div className="report-payment-summary"><span>已付款订单总额 <strong>¥{exactYuan(report.totals.paidAmountCents)}</strong></span><span>未付款订单总额 <strong>¥{exactYuan(report.totals.unpaidAmountCents)}</strong></span>{report.totals.missingAmountOrders > 0 && <span>未报价 {report.totals.missingAmountOrders} 单</span>}</div>
      <details className="help-details"><summary>统计口径</summary><p>尺寸按填写文本精确匹配，商品数量仅统计匹配尺寸、商品名称的商品；金额按整单约定金额统计，不代表实收，不随商品筛选拆分。同一订单可计入多个尺寸组。{applied.allUnpaid ? '分组筛选需先选择日期范围。' : ''}</p></details>
      <section className="panel report-group">
        <div className="page-heading"><h2>蛋糕尺寸统计</h2>
          <button type="button" className="text-button" aria-expanded={sizesOpen} aria-controls="cake-size-report" onClick={() => setSizesOpen(!sizesOpen)}>{sizesOpen ? '收起' : '展开'}</button>
        </div>
        <div id="cake-size-report" hidden={!sizesOpen}><p className="table-scroll-hint">左右滑动查看完整表格</p>{report.totals.unclassifiedCakeQuantity > 0 && <p className="form-help">尺寸未填写 {report.totals.unclassifiedCakeQuantity} 个</p>}
        {!report.sizes.length ? <p className="muted">暂无匹配蛋糕。</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="蛋糕尺寸统计，可左右滚动"><table className="management-table"><thead><tr><th>尺寸</th><th>蛋糕数量</th><th>涉及订单</th><th>查看</th></tr></thead><tbody>{report.sizes.map(r => <tr key={r.size === null ? 'missing' : `size:${r.size}`}><td className="product-spec-text">{r.size ?? '尺寸未填写'}</td><td>{r.cakeQuantity} 个</td><td>{r.orderCount} 单</td><td>{r.size && <button type="button" className="text-button" disabled={busy || modified || applied.allUnpaid} onClick={() => drill({ sizeInches: r.size! })}>查看 {r.size} 明细</button>}</td></tr>)}</tbody></table></div>}
        </div>
      </section>

      </>}<h2 ref={orderResults} className="order-results-heading">{applied.deleted ? '已删除订单明细' : '订单明细'}</h2>
      <OrderPagination total={report.totals.orderCount} page={page} busy={busy || query.isFetching} onPage={setPage} />
      {!report.items.length ? <Empty>暂无匹配订单。</Empty> : <div className="panel table-scroll desktop-order-results" tabIndex={0} role="region" aria-label="订单明细，可左右滚动"><table className="management-table"><thead><tr><th>订单／取货日期</th><th>匹配商品</th><th>状态／付款</th><th>客户／电话</th><th>业绩归属员工</th><th>约定金额</th><th>操作</th></tr></thead><tbody>{report.items.map(r => <tr key={r.orderId}><td><a className="order-result-link" href={`#/orders/${r.orderId}`} aria-disabled={busy} onClick={event => openOrder(event, r.orderId)}>#{r.orderNo}</a><small className="order-result-date">取货日期 {businessDate(r.receiveDate)}</small></td><td><span className="order-category-list">品类：{(r.productTypes?.length ? r.productTypes : [null]).map(productTypeLabel).join('、')}</span>{r.products}<small>匹配 {r.matchingQuantity} 件，其中蛋糕 {r.cakeQuantity} 个</small></td><td><Status order={r} /><Payment status={r.paymentStatus} /></td><td>{r.customerName || '未填写'}<small><a className="order-result-phone" href={`tel:${r.phone}`}>{r.phone}</a></small></td><td>{r.employeeName || '未归属'}<small>{r.employeeNumber}</small></td><td>{r.totalAmountCents == null ? '未填写' : `¥${exactYuan(r.totalAmountCents)}`}</td><td><a className="text-button order-detail-link" href={`#/orders/${r.orderId}`} aria-disabled={busy} onClick={event => openOrder(event, r.orderId)}>查看详情<ArrowRight /></a></td></tr>)}</tbody></table></div>}
      {report.items.length > 0 && <ul className="mobile-order-results">{report.items.map(r => <li className="panel order-result-card" key={r.orderId}>
        <div className="order-card-heading"><a className="order-result-link" href={`#/orders/${r.orderId}`} aria-disabled={busy} onClick={event => openOrder(event, r.orderId)}>#{r.orderNo}</a><div className="badges"><Status order={r} /><Payment status={r.paymentStatus} /></div></div>
        <dl><div><dt>取货日期</dt><dd>{businessDate(r.receiveDate)}</dd></div><div><dt>约定金额</dt><dd>{r.totalAmountCents == null ? '未填写' : `¥${exactYuan(r.totalAmountCents)}`}</dd></div></dl>
        <p><span className="order-category-list">品类：{(r.productTypes?.length ? r.productTypes : [null]).map(productTypeLabel).join('、')}</span>{r.products}<small>匹配 {r.matchingQuantity} 件，其中蛋糕 {r.cakeQuantity} 个</small></p>
        <dl><div><dt>客户／电话</dt><dd>{r.customerName || '未填写'}<a className="order-result-phone" href={`tel:${r.phone}`}>{r.phone}</a></dd></div><div><dt>业绩归属员工</dt><dd>{r.employeeName || '未归属'}<small>{r.employeeNumber}</small></dd></div></dl>
        <a className="text-button order-detail-link" href={`#/orders/${r.orderId}`} aria-disabled={busy} onClick={event => openOrder(event, r.orderId)}>查看详情<ArrowRight /></a>
      </li>)}</ul>}
      {report.items.length > 0 && <OrderPagination total={report.totals.orderCount} page={page} busy={busy || query.isFetching} onPage={setPage} bottom />}
      {!applied.deleted && <>
      <section className="panel report-group"><h2>员工业绩汇总</h2><p className="table-scroll-hint">左右滑动查看完整表格</p>
        {employeeOrdersDisabledReason && report.employees.length > 0 && <p className="form-help" id="employee-orders-disabled-reason" role="status">{employeeOrdersDisabledReason}</p>}
        {!report.employees.length ? <p className="muted">暂无员工业绩。</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="员工业绩汇总，可左右滚动"><table className="management-table"><thead><tr><th>业绩归属员工</th><th>订单／商品</th><th>订单总额</th><th>已付款订单总额</th><th>未付款订单总额</th><th>未报价</th><th>查看</th></tr></thead><tbody>{report.employees.map(r => <tr key={r.employeeId ?? 'unassigned'}><td>{r.employeeName ?? '未归属'}<small>{r.employeeNumber}</small></td><td>{r.orderCount} 单 · {r.matchingQuantity} 件<small>其中蛋糕 {r.cakeQuantity} 个</small></td><td>¥{exactYuan(r.totalAmountCents)}</td><td>¥{exactYuan(r.paidAmountCents)}</td><td>¥{exactYuan(r.unpaidAmountCents)}</td><td>{r.missingAmountOrders} 单</td><td><button type="button" className="text-button" disabled={Boolean(employeeOrdersDisabledReason)} aria-describedby={employeeOrdersDisabledReason ? 'employee-orders-disabled-reason' : undefined} onClick={() => drill({ creditedEmployeeId: r.employeeId ?? '', unassigned: r.employeeId === null })}>查看该员工订单</button></td></tr>)}</tbody></table></div>}
      </section>
      </>}
    </>}
  </div>;
}
