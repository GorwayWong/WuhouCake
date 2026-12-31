import { createParser } from 'eventsource-parser';
import { isCancelledError } from '@tanstack/react-query';
import type { InfiniteData, Query, QueryClient, QueryFilters } from '@tanstack/react-query';
import { authenticatedFetch } from './api.ts';
import type { OrderDetailRead } from './api.ts';
import type { CalendarDay, WorkbenchCards } from './types.ts';

function orderFilters(orderId?: string): QueryFilters[] {
  // 日历范围整体失效：通知不带原日期，迁日必须同时清除旧日期投影。
  return [
    { queryKey: ['calendar'] }, { queryKey: ['workbench'] }, { queryKey: ['management-orders'] },
    { queryKey: orderId ? ['order', orderId] : ['order'] },
  ];
}

const followUps = new WeakSet<Query>();
const lifecycleVersions = new WeakMap<QueryClient, Map<string, number>>();

function synchronizeChange(client: QueryClient, filters: QueryFilters[]) {
  const cache = client.getQueryCache();
  const queries = new Set(filters.flatMap(filter => cache.findAll(filter)));
  for (const query of queries) {
    query.invalidate();
    const refetch = () => client.refetchQueries({ type: 'active', predicate: candidate => candidate === query }, { cancelRefetch: false });
    const running = query.state.fetchStatus === 'idle' ? undefined : query.promise;
    if (!running) {
      if (query.isActive()) void refetch();
    } else if (!followUps.has(query)) {
      followUps.add(query);
      const finish = (cancelled: boolean) => {
        followUps.delete(query);
        if (cache.get(query.queryHash) !== query) return;
        // 主动取消的读取由删除、恢复或离页流程接管。
        if (cancelled && query.isActive()) return;
        // 成功响应会清除失效状态，结束后重新标记。
        query.invalidate();
        void refetch();
      };
      void running.then(() => finish(false), error => finish(isCancelledError(error)));
    }
  }
}

export async function synchronize(client: QueryClient, orderId?: string, deleted = false, version?: number) {
  const filters = orderFilters(orderId);
  // 首读没有缓存数据时，失效会复用旧请求；先取消，再维护删除状态与补读。
  await Promise.all(filters.map(filter => client.cancelQueries(filter)));
  if (deleted && orderId && (version === undefined || (lifecycleVersions.get(client)?.get(orderId) ?? version) <= version)) {
    client.setQueryData<OrderDetailRead>(['order', orderId, 'detail'], current => current && !('denied' in current) ? { ...current, deleted: true } : current);
    client.setQueriesData<CalendarDay[]>({ queryKey: ['calendar', 'days'] }, days => {
      if (!days?.some(day => day.firstOrderId === orderId)) return days;
      return days.flatMap(day => {
        if (day.firstOrderId !== orderId) return [day];
        if (day.orderCount === 1) return [];
        return [{ ...day, orderCount: day.orderCount - 1, unfinishedCount: null,
          firstOrderId: null, firstItemName: null, customerPhoneLast4: null }];
      });
    });
    client.setQueriesData<InfiniteData<WorkbenchCards>>({ queryKey: ['workbench', 'cards'] }, current => current && ({
      ...current,
      pages: current.pages.map(page => ({ ...page, orders: page.orders.filter(order => order.orderId !== orderId),
        focusedOrder: page.focusedOrder?.orderId === orderId ? null : page.focusedOrder })),
    }));
    client.setQueriesData({ queryKey: ['workbench'] }, current => {
      if (!current || typeof current !== 'object' || !('pendingOrders' in current) || !Array.isArray(current.pendingOrders)) return current;
      return { ...current, pendingOrders: current.pendingOrders.filter(order => order.orderId !== orderId) };
    });
  }
  return Promise.all([
    ...filters.map(filter => client.invalidateQueries(filter)),
    ...(orderId ? [] : [synchronizePackages(client)]),
  ]);
}
export async function synchronizePackages(client: QueryClient, packageId?: string) {
  const lists: QueryFilters = { queryKey: ['order-packages'], predicate: query => query.queryKey[1] !== 'detail' };
  const imports: QueryFilters = { queryKey: ['order-package-import-changes'],
    predicate: query => !packageId || Array.isArray(query.queryKey[2]) && query.queryKey[2].includes(packageId) };
  // 首次列表读取也必须取消，否则失效操作可能复用通知之前的旧请求。
  await Promise.all([
    client.cancelQueries(lists), client.cancelQueries(imports),
    client.cancelQueries({ queryKey: packageId ? ['order-packages', 'detail', packageId] : ['order-packages', 'detail'] }),
  ]);
  return Promise.all([client.invalidateQueries(lists), client.invalidateQueries(imports)]);
}
export const changeLabels: Record<string, string> = { CREATED: '新订单', ITEM_CHANGED: '商品资料已更新', NOTE: '新增协作备注', PAYMENT_STATUS_CHANGED: '付款状态已更新',
  ORDER_PRODUCTION_CHANGED: '制作进度已更新', ORDER_FULFILLMENT_CHANGED: '交付状态已更新', ORDER_CANCELLED: '订单已取消', ORDER_INFORMATION_CHANGED: '订单资料已更新',
  ITEM_ADDED: '新增商品', ITEM_REMOVED: '商品已移除', IMAGE_ADDED: '新增参考图片', IMAGE_REMOVED: '参考图片已移除', ORDER_DELETED: '订单已删除', ORDER_RESTORED: '订单已恢复' };
export async function refreshInbox(client: QueryClient) {
  const filter = { queryKey: ['order-inbox'] };
  await client.cancelQueries(filter);
  await client.invalidateQueries(filter);
}
export function receiveEvent(client: QueryClient, event: { event?: string; data: string }) {
  if (event.event === 'ready') {
    void refreshInbox(client);
    void synchronize(client);
    return;
  }
  // 突发通知共享在途读取，结束后只补读一次，避免未读列表在连续写入时反复被取消。
  if (event.event === 'inbox.changed' || event.event === 'order.changed')
    synchronizeChange(client, [{ queryKey: ['order-inbox'] }]);
  if (event.event === 'package.changed') {
    let packageId: string | undefined;
    try {
      const change = JSON.parse(event.data);
      if (typeof change?.packageId === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(change.packageId)) packageId = change.packageId;
    } catch { /* 无法识别目标时重新核对全部套餐读取。 */ }
    void synchronizePackages(client, packageId);
    return;
  }
  if (event.event !== 'order.changed') return;
  try {
    const change = JSON.parse(event.data);
    const lifecycle = ['ORDER_DELETED', 'ORDER_RESTORED'].includes(change.changeType);
    if (lifecycle && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(change.orderId)
        && Number.isSafeInteger(change.version) && change.version >= 0) {
      const versions = lifecycleVersions.get(client) ?? new Map<string, number>();
      const current = client.getQueryData<OrderDetailRead>(['order', change.orderId, 'detail']);
      const currentVersion = current && !('denied' in current) ? current.version : -1;
      if (change.version <= (versions.get(change.orderId) ?? -1) || change.version < currentVersion) return;
      versions.delete(change.orderId);
      versions.set(change.orderId, change.version);
      if (versions.size > 256) versions.delete(versions.keys().next().value!);
      lifecycleVersions.set(client, versions);
      void synchronize(client, change.orderId, change.changeType === 'ORDER_DELETED', change.version);
    } else if (typeof change.orderId === 'string' && !lifecycle) {
      // 备注和图片变化不递增订单版本。
      synchronizeChange(client, orderFilters(change.orderId));
    } else void synchronize(client);
  } catch { synchronize(client); }
}
export async function discardOrderReads(client: QueryClient) {
  const keys = ['calendar', 'workbench', 'order', 'customer-origin'];
  const filter: QueryFilters = { predicate: query => keys.includes(String(query.queryKey[0])) };
  await client.cancelQueries(filter);
  client.removeQueries(filter);
}

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'denied';
export function connectOrders(client: QueryClient, status: (value: Connection) => void, onDenied?: () => void): () => void {
  let stopped = false;
  let offline = false;
  let resume = false;
  let active: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let pageHidden = false;
  let retryFloor: ReturnType<typeof setTimeout> | undefined;
  let background: ReturnType<typeof setTimeout> | undefined;
  function cancelRetry() {
    clearTimeout(retry);
    retry = undefined;
  }
  const canConnect = () => !stopped && !pageHidden && !offline && document.visibilityState !== 'hidden';
  async function connect() {
    if (!canConnect() || active || retryFloor !== undefined) return;
    const controller = new AbortController();
    active = controller;
    status(attempts ? 'reconnecting' : 'connecting');
    let openedAt = 0, retryAfter = 0;
    const touch = () => { clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), 45000); };
    touch();
    try {
      const response = await authenticatedFetch('/orders/stream', { signal: controller.signal, headers: { Accept: 'text/event-stream' } });
      if (stopped || controller.signal.aborted) return;
      if (response.status === 429 || response.status === 503) {
        const seconds = Number(response.headers.get('Retry-After'));
        if (Number.isFinite(seconds)) retryAfter = Math.min(60000, Math.max(0, seconds * 1000));
        // 网络恢复和前后台切换可以唤醒普通退避，但不能提前越过服务端等待期限。
        if (retryAfter > 0) retryFloor = setTimeout(() => {
          retryFloor = undefined;
          if (retry === undefined && !active) void connect();
        }, retryAfter);
      }
      if (response.status === 403) {
        close();
        status('denied');
        onDenied?.();
        return;
      }
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Stream unavailable');
      }
      openedAt = Date.now();
      const parser = createParser({ onEvent: event => {
        if (stopped || controller.signal.aborted) return;
        if (event.event === 'ready') status('live');
        receiveEvent(client, event);
      } });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (!stopped && !controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          touch(); parser.feed(decoder.decode(value, { stream: true }));
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } catch { /* 网络恢复后通过 ready 补齐未重放的消息。 */ }
    finally {
      clearTimeout(watchdog);
      active = undefined;
      const reconnectNow = resume;
      resume = false;
      const shouldReconnect = canConnect();
      if (shouldReconnect && reconnectNow) {
        void connect();
      } else if (shouldReconnect) {
        // 短暂 ready 不代表网络稳定，至少跨过两次心跳再重置退避。
        if (openedAt && Date.now() - openedAt >= 30000) attempts = 0;
        status('reconnecting'); attempts++;
        retry = setTimeout(() => {
          retry = undefined;
          void connect();
        }, Math.max(retryAfter, Math.min(30000, 1000 * 2 ** Math.min(attempts - 1, 5))) + Math.random() * 400);
      }
    }
  }
  function onOffline() {
    if (offline) return;
    offline = true;
    resume = false;
    cancelRetry();
    active?.abort();
    status('reconnecting');
  }
  function onOnline() {
    if (!offline && retry === undefined) return;
    offline = false;
    attempts = 1;
    cancelRetry();
    wake();
  }
  function wake() {
    if (!canConnect()) return;
    // 等上一条连接完成清理再重连。
    if (active?.signal.aborted) resume = true;
    else if (retry === undefined) void connect();
  }
  function visibility() {
    clearTimeout(background);
    if (document.visibilityState === 'hidden') {
      cancelRetry();
      // 短暂切应用时保留健康连接，长期后台页让出连接名额。
      background = setTimeout(() => {
        if (stopped) return;
        active?.abort();
        status('reconnecting');
      }, 30000);
      return;
    }
    // 前台补读由 QueryClient 的 refetchOnWindowFocus 负责，避免取消刚发出的读取。
    wake();
  }
  function onPageHide() {
    pageHidden = true;
    resume = false;
    clearTimeout(background);
    cancelRetry();
    // iOS 可能在后台计时器执行前挂起页面。离页时立即中止推送。
    active?.abort();
  }
  function onPageShow() {
    if (!pageHidden) return;
    pageHidden = false;
    wake();
  }
  document.addEventListener?.('visibilitychange', visibility);
  if (document.visibilityState === 'hidden') visibility();
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  void connect();
  return close;

  function close() {
    stopped = true; cancelRetry(); clearTimeout(retryFloor); clearTimeout(watchdog); active?.abort();
    clearTimeout(background);
    document.removeEventListener?.('visibilitychange', visibility);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
  }
}
