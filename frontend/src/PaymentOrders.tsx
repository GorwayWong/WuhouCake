import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from '@phosphor-icons/react';
import { ApiError, authenticatedFetch, readQueryWithDenial } from './api';
import { hasPermissions, orderAccess } from './access';
import type { Account } from './types';
import { saveExportFile } from './exportFiles';
import { channelLabels, paymentMethodLabel } from './orderPayment';
import { ErrorNotice, Loading, Payment, Status } from './ui';
import { exactYuan } from './management';
import { businessDate, businessTime } from './dates';
import { orderHref } from './routes';
import { paymentKinds, paymentListHref } from './paymentListRoute';
import type { PaymentListRoute } from './paymentListRoute';
import { useReturnScroll } from './returnScroll';

interface PaymentOrder { memberPhone?: string | null; paymentMethods?: string[] | null; orderId: string; orderNo: string; orderName: string | null; createdAt: string | null; calendarDate: string; paidAt: string | null; amountCents: string | null; paymentStatus: string | null; status: string; fulfillmentType?: string }
interface PaymentPage { page: number; total: number; orders: PaymentOrder[] }
function PaymentExport({ date, kind, canStart, active, setError }: Pick<PaymentListRoute, 'date' | 'kind'> & {
  canStart: boolean; active: RefObject<AbortController | null>; setError: (error: unknown) => void;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [active]);
  async function download() {
    if (active.current) return;
    const accountId = client.getQueryData<Account>(['me'])?.accountId;
    if (!accountId) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(null); setSaved(false);
    try {
      const response = await authenticatedFetch(`/orders/workbench/payment-orders/export?date=${date}&kind=${kind}`, { signal: controller.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new ApiError(response.status, body?.code || `HTTP_${response.status}`);
      }
      if (response.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
      const blob = await response.blob();
      if (!blob.size) throw new ApiError(502, 'INVALID_EXPORT_RESPONSE');
      // 查询缓存先于 React 卸载更新，文件交给浏览器前必须按最新账号和权限复核。
      const profile = client.getQueryState<Account>(['me']);
      if (controller.signal.aborted || profile?.data?.accountId !== accountId ||
          !hasPermissions(profile.data, 'ORDER_READ') || !orderAccess(profile.data).managementExport) return;
      if (profile.status !== 'success') throw profile.error;
      saveExportFile({ blob, filename: `${paymentKinds[kind]}-${date}.xlsx` });
      setSaved(true);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure);
      if (failure instanceof ApiError && failure.status === 403) {
        // 导出权限与客户资料权限可能分别被收回，重新查权时不保留旧会员号。
        await Promise.all([
          client.invalidateQueries({ queryKey: ['me'], exact: true }),
          client.resetQueries({ queryKey: ['workbench', 'payment-orders', date, kind] }),
        ]);
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  if (!canStart && !busy) return null;
  return <>
    <button type="button" className="secondary" disabled={busy} onClick={() => void download()}>{busy ? '正在生成…' : '导出全部 Excel'}</button>
    {saved && <p role="status" className="form-help">文件已交给浏览器下载，请在下载记录中确认保存。</p>}
  </>;
}

export function PaymentOrders({ route, canExport, profileReady, canReadCustomer }: {
  route: PaymentListRoute; canExport: boolean; profileReady: boolean; canReadCustomer: boolean;
}) {
  const client = useQueryClient();
  const { date, kind, page, from } = route;
  const receipt = kind === 'RECEIPT';
  const activeExport = useRef<AbortController | null>(null);
  const [exportError, setExportError] = useState<unknown>(null);
  useEffect(() => setExportError(null), [date, kind]);
  const href = paymentListHref(date, kind, from, page);
  const query = useQuery({ queryKey: ['workbench', 'payment-orders', date, kind, page, receipt && canReadCustomer], gcTime: 0, staleTime: 0,
    queryFn: async ({ signal }) => {
      const result = await readQueryWithDenial<PaymentPage>(`/orders/workbench/payment-orders?date=${date}&kind=${kind}&page=${page}`, signal);
      // 先中止下载，再发布拒绝结果，避免等待组件卸载期间保存迟到的文件。
      if (!signal.aborted && 'denied' in result) activeExport.current?.abort();
      return result;
    } });
  const data = query.data && !('denied' in query.data) ? query.data : undefined;
  const denied = query.data && 'denied' in query.data ? query.data.denied : undefined;
  const deniedStatus = denied?.status;
  useEffect(() => {
    if (deniedStatus === 403) void client.invalidateQueries({ queryKey: ['me'], exact: true });
  }, [client, deniedStatus]);
  const canCorrectPage = query.isFetchedAfterMount && query.isSuccess && !query.isFetching;
  const result = data?.page === page ? data : undefined;
  useEffect(() => {
    if (canCorrectPage && data && data.page !== page) window.location.replace(paymentListHref(date, kind, from, data.page));
  }, [data, canCorrectPage, date, kind, page, from]);
  useReturnScroll(href, Boolean(result));
  return <section className="panel">
    <a className="back-link" href={from}><ArrowLeft />返回工作台</a>
    <h1>{businessDate(date)} {paymentKinds[kind]}</h1>
    <p className="form-help">{kind === 'RECEIPT' ? '按付款时间，不限取货日期，含已取消订单。' : '按取货日期，不含已取消订单。'}金额为订单总额。</p>
    <ErrorNotice error={query.error ?? denied} retry={() => void query.refetch()} />
    <div className="actions">
      {result && <p>共 {result.total} 笔订单</p>}
      {canExport && kind !== 'SHIPPING_PAID' && !denied &&
        <PaymentExport key={`${date}:${kind}`} date={date} kind={kind} active={activeExport} canStart={profileReady && !!result?.total && !query.isError} setError={setExportError} />}
    </div>
    <ErrorNotice error={exportError} />
    {query.isPending || (!result && !query.isError && !denied) ? <Loading /> : result && <>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="付款订单明细，可左右滚动">
        <table className="management-table"><thead><tr><th>订单号</th><th>订单名称</th><th>{receipt ? '付款时间' : '下单时间'}</th><th>客户取货日期</th><th>{receipt ? '会员号' : '付款时间'}</th><th>订单总金额</th><th>{receipt ? '付款方式' : '付款状态'}</th><th>订单状态</th></tr></thead>
          <tbody>{result.orders.map(o => {
            const detailHref = orderHref(o.orderId, href);
            const time = receipt ? o.paidAt : o.createdAt;
            const method = channelLabels(o.paymentMethods ?? []) || paymentMethodLabel(null, o.paymentStatus);
            const payment = receipt ? <span className="payment-method">{method}</span> : <Payment status={o.paymentStatus} />;
            return <tr key={o.orderId}>
              <td><a href={detailHref}>{o.orderNo}</a></td><td>{o.orderName || '—'}</td>
              <td>{time ? businessTime(time) : '—'}</td>
              <td>{businessDate(o.calendarDate)}</td>
              <td>{receipt ? (canReadCustomer && o.memberPhone) || '—' : o.paidAt ? businessTime(o.paidAt) : '未记录'}</td>
              <td>{o.amountCents === null ? '未填写金额' : `¥${exactYuan(o.amountCents)}`}</td>
              <td>{o.paymentStatus === 'PAID' || (kind === 'SHIPPING_UNPAID' && o.paymentStatus === 'UNPAID')
                ? <a className="payment-detail-link" href={detailHref} aria-label={`${receipt ? method : o.paymentStatus === 'PAID' ? '已付款' : '未付款'}，查看订单 ${o.orderNo}`}>{payment}</a>
                : payment}</td>
              <td><Status order={o} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!result.total && <p>暂无匹配订单。</p>}
      <nav className="pagination" aria-label="付款订单分页">
        {page > 1 && <a className="text-button" href={paymentListHref(date, kind, from, page - 1)}>上一页</a>}
        <span>第 {result.page} / {Math.max(1, Math.ceil(result.total / 10))} 页</span>
        {page * 10 < result.total && <a className="text-button" href={paymentListHref(date, kind, from, page + 1)}>下一页</a>}
      </nav>
    </>}
  </section>;
}
