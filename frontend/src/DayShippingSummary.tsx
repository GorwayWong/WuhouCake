import { businessDate } from './dates';
import { paymentListHref } from './paymentListRoute';
import { useQuery } from '@tanstack/react-query';
import { ApiError, readQuery } from './api';
import type { PaymentSummary, PaymentGroup, OperationalCounts } from './types';
import { ErrorNotice, Status } from './ui';
import { paymentSummaryKey, summaryAmount } from './shippingPayment';

export function DayShippingSummary({ date, canReadAmounts, operationalCounts }: { date: string; canReadAmounts: boolean; operationalCounts?: OperationalCounts }) {
  const query = useQuery({ queryKey: paymentSummaryKey(date), enabled: canReadAmounts,
    queryFn: ({ signal }) => readQuery<PaymentSummary>(`/orders/workbench/payment-summary?date=${date}`, signal) });
  const receipts = useQuery({ queryKey: ['workbench', 'receipt-summary', date], enabled: canReadAmounts,
    queryFn: ({ signal }) => readQuery<PaymentGroup>(`/orders/workbench/receipt-summary?date=${date}`, signal) });
  const denied = query.error instanceof ApiError && query.error.status === 403 || receipts.error instanceof ApiError && receipts.error.status === 403;
  const summary = canReadAmounts && !denied ? query.data : undefined;
  const counts = canReadAmounts ? summary : operationalCounts;
  const rows = [
    { label: '当日已付款', kind: 'RECEIPT', group: receipts.data, source: receipts },
    { label: '当日未付款', kind: 'SHIPPING_UNPAID', group: summary?.unpaid, source: query },
  ] as const;
  return <section className="panel shipping-summary" aria-label={`${date} 订单汇总`} aria-busy={canReadAmounts && (query.isFetching || receipts.isFetching)}>
    <div className="section-heading"><h2>订单汇总</h2></div>
    <p className="form-help">{businessDate(date)} · 已付款按付款登记日统计，不含已取消订单。未付款按所选日期出货且当前仍未付的订单统计。</p>
    <dl className="shipping-counts"><div><dt>当日出货</dt><dd>{counts?.totalOrderCount ?? '—'} <span>笔</span></dd></div><div><dt><Status order={{ status: 'WAITING_DELIVERY', fulfillmentType: 'DELIVERY' }} /></dt><dd>{counts?.waitingDeliveryOrderCount ?? '—'} <span>笔</span></dd></div></dl>
    {canReadAmounts && <table className="payment-summary-table"><caption className="sr-only">所选日期的付款和出货未付款汇总</caption>
      <thead><tr><th scope="col">统计口径</th><th scope="col">订单数</th><th scope="col">订单金额</th></tr></thead>
      <tbody>{rows.map(({ label, kind, group, source }) => <tr key={kind}><th scope="row">{label}</th>
        {group && !denied ? <><td>{group.orderCount} 笔</td><td><strong>{summaryAmount(group)}</strong>{' '}
          <a className="text-button" href={paymentListHref(date, kind, window.location.hash)}>查看明细</a>
          {group.missingAmountOrderCount > 0 && <small>{group.missingAmountOrderCount} 笔未报价，未计金额</small>}
          {source.error && <small>刷新失败，当前显示上次数据。</small>}
          <ErrorNotice error={source.error} retry={() => void source.refetch()} /></td></>
          : <td colSpan={2}>{source.error ? <ErrorNotice error={source.error} retry={denied ? undefined : () => void source.refetch()} />
            : denied ? '无权限查看' : '正在读取…'}</td>}
      </tr>)}</tbody>
    </table>}
    {counts?.totalOrderCount === 0 && <p className="form-help">当天暂无出货订单。</p>}
    {summary && summary.paidWithoutDateOrderCount > 0 && <p className="summary-data-warning" role="note"><strong>付款日期待核对</strong>当日出货中有 {summary.paidWithoutDateOrderCount} 笔已付款订单未记录付款时间。</p>}
  </section>;
}
