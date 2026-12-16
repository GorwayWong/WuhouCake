import { Bell } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { readQuery, writeRequest } from './api';
import { changeLabels, refreshInbox } from './realtime';
import { ErrorNotice } from './ui';

type Category = 'CREATED' | 'STATUS';
interface Entry { orderId: string; orderNo: string; orderName: string | null; size: string | null; changeType: string; version: number; receivedAt: string; deleted: boolean }
interface Inbox { created: number; status: number; snapshot: string; entries: Entry[] }
const labels = { CREATED: '新增订单', STATUS: '状态修改' };

export function OrderUpdates({ accountId, currentOrderId, canReadDeleted, live }: { accountId: string; currentOrderId?: string; canReadDeleted: boolean; live: boolean }) {
  const [category, setCategory] = useState<Category>('CREATED');
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<{ category: Category; entry: Entry }>();
  const chooseOnLoad = useRef(false);
  const panel = useRef<HTMLDetailsElement>(null);
  const client = useQueryClient();
  const query = useQuery<Inbox>({ queryKey: ['order-inbox', accountId, category, page],
    placeholderData: previous => previous,
    refetchInterval: live ? false : 30000,
    queryFn: ({ signal }) => readQuery<Inbox>(`/order-updates?category=${category}&page=${page}`, signal) });
  const { mutate, isPending, error } = useMutation({
    mutationFn: (input: { category: Category; entry?: Entry; snapshot?: string }) => writeRequest(
      input.entry ? '/order-updates/read' : '/order-updates/read-category',
      { method: 'POST', signal: new AbortController().signal, body: input.entry ? { category: input.category, orderId: input.entry.orderId, version: input.entry.version }
        : { category: input.category, snapshot: input.snapshot } }),
    onSuccess: () => refreshInbox(client),
  });
  const data = query.data;
  const total = (data?.created ?? 0) + (data?.status ?? 0);
  const count = (category === 'CREATED' ? data?.created : data?.status) ?? 0;
  useEffect(() => {
    if (chooseOnLoad.current && data && panel.current?.open) {
      chooseOnLoad.current = false;
      setCategory(data.created === 0 && data.status > 0 ? 'STATUS' : 'CREATED');
    }
    if (data && page > 1 && count <= (page - 1) * 20) setPage(Math.max(1, Math.ceil(count / 20)));
  }, [count, page, data]);
  useEffect(() => {
    if (pending && currentOrderId === pending.entry.orderId) {
      setPending(undefined);
      mutate(pending);
      if (panel.current) panel.current.open = false;
    }
  }, [pending, currentOrderId, mutate]);
  function select(next: Category) { chooseOnLoad.current = false; setCategory(next); setPage(1); }
  return <details ref={panel} className="order-updates" onToggle={event => {
    setPending(undefined);
    if (event.currentTarget.open && data) select(data.created === 0 && data.status > 0 ? 'STATUS' : 'CREATED');
    else chooseOnLoad.current = event.currentTarget.open;
  }}>
    <summary className={total ? 'has-unread' : ''} aria-label={`订单更新，${total} 条未读`}>
      <Bell size={20} weight={total ? 'fill' : 'regular'} /><span>订单更新</span>
      {total > 0 && <b className="inbox-count">{total > 99 ? '99+' : total}</b>}
    </summary>
    <div className="updates-popover">
      <p className="muted">未读提醒保留 14 天，历史订单仍可查询。</p>
      <div className="inbox-categories">{(['CREATED', 'STATUS'] as const).map(key =>
        <button key={key} type="button" aria-pressed={category === key} onClick={() => select(key)}>
          {labels[key]} {key === 'CREATED' ? data?.created ?? '…' : data?.status ?? '…'}</button>)}</div>
      <ErrorNotice error={error || query.error} retry={() => void query.refetch()} />
      {(query.isPending || query.isPlaceholderData) && <p role="status">正在读取提醒…</p>}
      {data && !query.isPlaceholderData && (count ? <><button className="text-button" disabled={isPending} onClick={() => mutate({ category, snapshot: data.snapshot })}>本类全部已读</button>
        <ul>{data.entries.map(entry => <li key={entry.orderId}>
          <strong>{entry.orderName || `#${entry.orderNo}`}{entry.size && ` · ${entry.size}`}{category === 'STATUS' && ` · ${changeLabels[entry.changeType]}`}</strong>
          <span><time dateTime={entry.receivedAt}>{new Date(entry.receivedAt).toLocaleString('zh-CN')}</time>
          {entry.deleted && !canReadDeleted ? <button className="text-button" disabled={isPending} onClick={() => mutate({ category, entry })}>标为已读</button>
            : <a href={`#/orders/${entry.orderId}`} onClick={event => {
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) setPending({ category, entry });
            }}>查看订单</a>}</span></li>)}</ul>
        {count > 20 && <div className="pagination"><button disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>第 {page} 页</span><button disabled={page * 20 >= count} onClick={() => setPage(page + 1)}>下一页</button></div>}
      </> : <p className="muted">暂无未读{labels[category]}。</p>)}
    </div>
  </details>;
}
