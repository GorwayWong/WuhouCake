import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from '@phosphor-icons/react';
import { readQueryWithDenial } from './api';
import { ErrorNotice, Loading, Payment, Status } from './ui';
import { exactYuan } from './management';
import { businessDate, businessTime } from './dates';
import { orderHref } from './routes';
import { paymentKinds, paymentListHref } from './paymentListRoute';
import type { PaymentListRoute } from './paymentListRoute';
import { useReturnScroll } from './returnScroll';

interface PaymentOrder { orderId: string; orderNo: string; orderName: string | null; createdAt: string | null; calendarDate: string; paidAt: string | null; amountCents: string | null; paymentStatus: string | null; status: string; fulfillmentType?: string }
interface PaymentPage { page: number; total: number; orders: PaymentOrder[] }
export function PaymentOrders({ route }: { route: PaymentListRoute }) {
  const client = useQueryClient();
  const { date, kind, page, from } = route;
  const href = paymentListHref(date, kind, from, page);
  const query = useQuery({ queryKey: ['workbench', 'payment-orders', date, kind, page], gcTime: 0, staleTime: 0,
    queryFn: ({ signal }) => readQueryWithDenial<PaymentPage>(`/orders/workbench/payment-orders?date=${date}&kind=${kind}&page=${page}`, signal) });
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
    {query.isPending || (!result && !query.isError && !denied) ? <Loading /> : result && <>
      <p>共 {result.total} 笔订单</p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="付款订单明细，可左右滚动">
        <table className="management-table"><thead><tr><th>订单号</th><th>订单名称</th><th>下单时间</th><th>客户取货日期</th><th>付款时间</th><th>订单总金额</th><th>付款状态</th><th>订单状态</th></tr></thead>
          <tbody>{result.orders.map(o => {
            const detailHref = orderHref(o.orderId, href);
            const payment = <Payment status={o.paymentStatus} />;
            return <tr key={o.orderId}>
              <td><a href={detailHref}>{o.orderNo}</a></td><td>{o.orderName || '—'}</td>
              <td>{o.createdAt ? businessTime(o.createdAt) : '—'}</td>
              <td>{businessDate(o.calendarDate)}</td>
              <td>{o.paidAt ? businessTime(o.paidAt) : '未记录'}</td>
              <td>{o.amountCents === null ? '未填写金额' : `¥${exactYuan(o.amountCents)}`}</td>
              <td>{o.paymentStatus === 'PAID' || (kind === 'SHIPPING_UNPAID' && o.paymentStatus === 'UNPAID')
                ? <a className="payment-detail-link" href={detailHref} aria-label={`${o.paymentStatus === 'PAID' ? '已付款' : '未付款'}，查看订单 ${o.orderNo}`}>{payment}</a>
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
