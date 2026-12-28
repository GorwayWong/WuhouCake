import { CalendarBlank, Clock, Truck, CheckCircle, XCircle, Circle, Stack, Cake, Storefront, Trash } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Item, Note, OrderStatus } from './types';
import { time } from './dates';
import { exactYuan } from './money';
import { errorText, readQuery } from './api';
import { productTypeLabel } from './productTypes';
import { visibleSpecification } from './specificationText';
import { displayedStatusCode, fulfillmentStatusName, orderStatusTone } from './orderStates';
export { statusNames } from './orderStates';

type StatusDisplay = Pick<OrderStatus, 'status' | 'fulfillment' | 'fulfillmentType' | 'deletion' | 'deleted'>;
export function statusLabel(order: StatusDisplay) {
  return fulfillmentStatusName(displayedStatusCode(order), order.fulfillment?.type ?? order.fulfillmentType);
}
export function orderStatusIcon(status: string, type?: string) {
  return status === 'COMPLETED' ? CheckCircle : status === 'CANCELLED' ? XCircle : status === 'DELETED' ? Trash
    : status === 'WAITING_DELIVERY' ? type === 'DELIVERY' ? Truck : type === 'PICKUP' ? Storefront : Clock : status === 'LAYER' ? Stack
    : ['CAKE_BASE', 'FROSTING', 'DECORATING'].includes(status) ? Cake : Clock;
}
export function Status({ order, label = statusLabel(order) }: { order: StatusDisplay; label?: string }) {
  const status = displayedStatusCode(order);
  const type = order.fulfillment?.type ?? order.fulfillmentType;
  const Icon = orderStatusIcon(status, type);
  return <span className="badge state-badge" data-order-tone={orderStatusTone(status, type)}><Icon size={15} aria-hidden="true" />{label}</span>;
}
export function Payment({ status }: { status: string | null }) {
  if (status == null) return null;
  const paid = status === 'PAID';
  return <span className="badge state-badge" data-order-tone={paid ? 'success' : status === 'UNPAID' ? 'unpaid' : 'unknown'}><Circle size={11} weight={paid ? 'fill' : 'regular'} aria-hidden="true" />{paid ? '已付款' : status === 'UNPAID' ? '未付款' : '付款状态待更新'}</span>;
}
export function Brand() { return <a className="brand" href="#" aria-label="午逅 Story 工作台"><img src="/brand.jpg" alt="午逅 Story" /></a>; }
export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  return <div className="notice error" role="alert">{errorText(error)}{retry && <button type="button" className="text-button" onClick={retry}>重试</button>}</div>;
}
export function Empty({ children }: { children: ReactNode }) { return <div className="empty"><CalendarBlank size={32} /><p>{children}</p></div>; }
export function Loading() { return <div className="loading" role="status">正在读取最新数据…</div>; }
const attributeNames: Record<string, string> = { specification: '规格', size: '尺寸', flavor: '奶油', filling: '夹馅', base: '内胚', cakeBase: '内胚', message: '祝福语', greeting: '祝福语', requirements: '其他要求', otherRequirements: '其他要求' };
export function valueText(value: unknown): string {
  if (value == null) return '未填写';
  if (Array.isArray(value)) return value.map(valueText).join('、');
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${attributeNames[key] || key}：${valueText(item)}`).join('；');
  return String(value);
}
export function money(cents: number | null) { return cents == null ? '未填写' : `¥${exactYuan(cents)}`; }
export function itemSpecification(item: Pick<Item, 'attributes'>) {
  return valueText(visibleSpecification(item.attributes.specification) ?? '').trim();
}
export function ItemPriceFields({ item, itemSum }: { item: Item; itemSum: boolean }) {
  const suffix = itemSum ? '' : '（仅供参考）';
  return <>
    {item.unitPriceCents != null && <div><dt>{itemSum ? '原单价' : '原商品单价'}</dt><dd>{money(item.unitPriceCents)}{suffix}</dd></div>}
    {item.memberPriceCents != null && <div><dt>{itemSum ? '会员单价' : '原会员单价'}</dt><dd>{money(item.memberPriceCents)}{suffix}</dd></div>}
  </>;
}
export function Product({ item, prices = false, itemSum = false, children, actions, completion }: { item: Item; prices?: boolean; itemSum?: boolean; children?: ReactNode; actions?: ReactNode; completion?: ReactNode }) {
  const specification = itemSpecification(item);
  return <section className="product" aria-label={`商品 ${item.name}`}>
    <div className="product-heading-row"><div className="product-heading"><span className="product-mark"><Cake size={24} /></span><div className="product-title"><h3>{item.name}</h3><span className="muted">{productTypeLabel(item.productType || 'CAKE')} · 数量 {item.quantity}</span></div></div>{completion}</div>
    {actions}
    {children || <dl className="attributes">{Object.entries(item.attributes || {}).filter(([key]) => key !== 'specification').map(([key, value]) => <div key={key}><dt>{attributeNames[key] || key}</dt><dd className="product-spec-text">{valueText(value)}</dd></div>)}
      {specification && <div><dt>商品说明</dt><dd className="product-spec-text">{specification}</dd></div>}
      {prices && <ItemPriceFields item={item} itemSum={itemSum} />}
    </dl>}
    <RecentProductNotes item={item} />
  </section>;
}

function LongNote({ orderId, noteId }: { orderId: string; noteId: number }) {
  const full = useQuery({
    queryKey: ['order', orderId, 'note', noteId], gcTime: 0, refetchInterval: false,
    queryFn: ({ signal }) => readQuery<Note>(`/orders/${orderId}/notes/${noteId}`, signal),
  });
  if (full.isError) return <ErrorNotice error={full.error} retry={() => void full.refetch()} />;
  return full.data ? <p>{full.data.content}</p> : <Loading />;
}

function RecentNote({ note }: { note: Note }) {
  const [expanded, setExpanded] = useState(false);
  return <li><div className="note-meta"><strong>{note.actorNameSnapshot}</strong><time dateTime={note.createdAt}>{time(note.createdAt, true)}</time></div>
    {expanded && note.orderId ? <LongNote orderId={note.orderId} noteId={note.id} /> : <p>{note.content}</p>}
    {note.details?.contentTruncated === true && note.orderId &&
      <button type="button" className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起全文' : '查看全文'}
      </button>}
  </li>;
}

export function RecentProductNotes({ item }: { item: Item }) {
  if (item.recentNotes.length === 0) return null;
  return <div className="recent-notes"><h4>{item.name}的最近备注 <span>{item.recentNotes.length}</span></h4>
    <ul>{item.recentNotes.map(note => <RecentNote key={note.id} note={note} />)}</ul>
  </div>;
}
