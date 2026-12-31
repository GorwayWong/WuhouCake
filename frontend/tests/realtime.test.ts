import { testJwt } from './testJwt.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isCancelledError, QueryClient, QueryObserver } from '@tanstack/react-query';
import { connectOrders, receiveEvent } from '../src/realtime.ts';
import { api, session, forgetSession, ApiError } from '../src/api.ts';

const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(condition(), 'condition was not reached');
};
test('ready 取消订单首读，迟到快照不能吞掉刷新', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const keys = [['calendar', 'old-date'], ['workbench', 'new-date'], ['management-orders'], ['order', 'a', 'detail']];
  const reads = keys.map(() => 0), signals: AbortSignal[] = [], releases: (() => void)[] = [];
  const stops = keys.map((queryKey, index) => new QueryObserver(client, { queryKey, queryFn: ({ signal }) => {
    if (++reads[index] === 1) { signals[index] = signal; return new Promise<number>(resolve => { releases[index] = () => resolve(7); }); }
    return Promise.resolve(8);
  } }).subscribe(() => {}));
  try {
    receiveEvent(client, { event: 'ready', data: '{}' });
    await waitFor(() => keys.every(key => client.getQueryData(key) === 8));
    assert.ok(signals.every(signal => signal.aborted));
    releases.forEach(release => release()); await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(keys.every(key => client.getQueryData(key) === 8));
  } finally { releases.forEach(release => release()); stops.forEach(stop => stop()); client.clear(); }
});
test('删除通知取消旧读取后保留删除标记，即使补读失败也不能恢复可写订单', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const id = '00000000-0000-4000-8000-000000000001', key = ['order', id, 'detail'];
  client.setQueryData(key, { orderId: id, version: 7 });
  let reads = 0, release: () => void = () => {};
  const stop = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => {
    void signal;
    if (++reads === 1) return new Promise(resolve => { release = () => resolve({ orderId: id, version: 7 }); });
    return Promise.reject(new ApiError(403, 'ORDER_DELETED_FORBIDDEN'));
  } }).subscribe(() => {});
  try {
    receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: id, version: 7, changeType: 'NOTE' }) });
    receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: id, version: 8, changeType: 'ORDER_DELETED' }) });
    await waitFor(() => reads === 2 && client.isFetching() === 0);
    release(); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(client.getQueryData<{ deleted?: boolean }>(key)?.deleted, true);
  } finally { release(); stop(); client.clear(); }
});
test('无人查看的在途读取结束后保留失效标记，不额外请求', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ['workbench', 'day'];
  const data = Promise.withResolvers<number>();
  let reads = 0;
  try {
    const pending = client.fetchQuery({ queryKey: key, queryFn: () => { reads++; return data.promise; } });
    receiveEvent(client, { event: 'order.changed', data: '{"orderId":"a","version":2,"changeType":"NOTE"}' });
    data.resolve(1);
    await pending;
    await waitFor(() => client.getQueryState(key)?.isInvalidated === true && client.isFetching() === 0);
    assert.equal(reads, 1);
  } finally { data.resolve(1); client.clear(); }
});
test('连续通知不取消首读，每轮合并一次补读并刷新跨日订单与同版本备注', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let snapshot = { date: 'old', version: 1, note: '' };
  const keys = [['calendar', 'old'], ['calendar', 'new'], ['order', 'a', 'detail']];
  const pending: { signal: AbortSignal; resolve: () => void; reject: () => void }[] = [];
  const stops = keys.map(queryKey => new QueryObserver(client, { queryKey, queryFn: ({ signal }) => {
    const value = structuredClone(snapshot);
    return new Promise((resolve, reject) => { pending.push({
      signal, resolve: () => resolve(queryKey[0] === 'calendar' ? (value.date === queryKey[1] ? [value] : []) : value),
      reject: () => reject(new Error('读取失败')),
    }); });
  } }).subscribe(() => {}));
  try {
    for (let i = 0; i < 5; i++) {
      snapshot = { date: 'new', version: 2, note: `note-${i}` };
      receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: 'a', version: 2, changeType: i ? 'NOTE' : 'ORDER_INFORMATION_CHANGED' }) });
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(pending.length, 3);
    assert.ok(pending.every(request => !request.signal.aborted));
    pending.slice(0, 3).forEach(request => request.resolve());
    await waitFor(() => pending.length === 6);
    assert.deepEqual(client.getQueryData(keys[2]), { date: 'old', version: 1, note: '' });
    snapshot = { ...snapshot, note: '最后一条备注' };
    for (let i = 0; i < 5; i++)
      receiveEvent(client, { event: 'order.changed', data: '{"orderId":"a","version":2,"changeType":"NOTE"}' });
    assert.ok(pending.every(request => !request.signal.aborted));
    pending.slice(3, 6).forEach(request => request.reject());
    await waitFor(() => pending.length === 9);
    pending.slice(6).forEach(request => request.resolve());
    await waitFor(() => client.isFetching() === 0);
    assert.deepEqual(client.getQueryData(keys[0]), []);
    assert.deepEqual(client.getQueryData(keys[1]), [snapshot]);
    assert.deepEqual(client.getQueryData(keys[2]), snapshot);
    assert.equal(pending.length, 9);
  } finally { pending.forEach(request => request.resolve()); stops.forEach(stop => stop()); client.clear(); }
});
test('离页或清空会话后不补读旧查询，重建的同名查询不受影响', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ['workbench', 'day'];
  let reads = 0, release = () => {};
  const stop = new QueryObserver(client, { queryKey: key, queryFn: () => {
    reads++;
    return new Promise<number>(resolve => { release = () => resolve(1); });
  } }).subscribe(() => {});
  const event = { event: 'order.changed', data: '{"orderId":"a","version":2,"changeType":"NOTE"}' };
  try {
    receiveEvent(client, event);
    stop(); release();
    await waitFor(() => client.getQueryState(key)?.isInvalidated === true && client.isFetching() === 0);
    assert.equal(reads, 1);
    const newStop = new QueryObserver(client, { queryKey: key, queryFn: () => {
      reads++;
      return new Promise<number>(resolve => { release = () => resolve(2); });
    } }).subscribe(() => {});
    try {
      receiveEvent(client, event);
      newStop(); client.clear();
      await client.fetchQuery({ queryKey: key, queryFn: async () => 3 });
      release(); await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(client.getQueryState(key)?.isInvalidated, false);
      assert.equal(client.getQueryData(key), 3);
    } finally { newStop(); }
  } finally { release(); stop(); client.clear(); }
});
test('多个组件共用一次订单补读，禁用查询不发请求', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let reads = 0, disabledReads = 0;
  const options = { queryKey: ['order', 'a', 'detail'], queryFn: async () => ++reads };
  const stops = [new QueryObserver(client, options), new QueryObserver(client, options),
    new QueryObserver(client, { queryKey: ['order', 'a', 'images'], enabled: false, queryFn: async () => ++disabledReads })]
    .map(observer => observer.subscribe(() => {}));
  try {
    await waitFor(() => client.isFetching() === 0);
    assert.equal(reads, 1);
    receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: 'a', version: 2, changeType: 'NOTE' }) });
    await waitFor(() => reads === 2 && client.isFetching() === 0);
    assert.equal(disabledReads, 0);
  } finally { stops.forEach(stop => stop()); client.clear(); }
});
test('套餐通知刷新所有搜索分页，不触碰订单数据或产生订单通知', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } } });
  const target = '00000000-0000-4000-8000-000000000001';
  const keys = [['order-packages', 'keyword=蛋糕&page=1'], ['order-packages', 'page=2'], ['order', 'saved-order', 'detail'], ['order-inbox', 'employee'],
    ['order-package-import-changes', 'draft-a', [target]], ['order-package-import-changes', 'draft-b', ['another']]];
  const reads = keys.map(() => 0);
  const stops = keys.map((queryKey, index) => new QueryObserver(client, { queryKey, queryFn: async () => ++reads[index] }).subscribe(() => {}));
  try {
    await waitFor(() => reads.every(value => value === 1) && client.isFetching() === 0);
    receiveEvent(client, { event: 'package.changed', data: JSON.stringify({ packageId: target, version: 2, deleted: true }) });
    await waitFor(() => reads[0] === 2 && reads[1] === 2 && client.isFetching() === 0);
    assert.equal(reads[4], 2); assert.equal(reads[5], 1);
    assert.equal(reads[2], 1); assert.equal(reads[3], 1);
    receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: 'saved-order', changeType: 'NOTE', version: 1 }) });
    await waitFor(() => reads[2] === 2 && client.isFetching() === 0);
    assert.equal(reads[0], 2); assert.equal(reads[1], 2);
  } finally { stops.forEach(stop => stop()); client.clear(); }
});
test('ready 补读套餐列表，缓存尚未过期也核对断线期间的变化', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } } }); let reads = 0;
  const stop = new QueryObserver(client, { queryKey: ['order-packages', 'page=1'], queryFn: async () => ++reads }).subscribe(() => {});
  try {
    await waitFor(() => reads === 1 && client.isFetching() === 0);
    receiveEvent(client, { event: 'ready', data: '{}' });
    await waitFor(() => reads === 2 && client.isFetching() === 0);
  } finally { stop(); client.clear(); }
});
test('套餐通知取消首次在途列表，迟到的旧响应不能覆盖新列表', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const key = ['order-packages', 'page=1']; let reads = 0, firstSignal: AbortSignal | undefined, release: (value: string) => void = () => {};
  const stop = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => {
    if (++reads === 1) { firstSignal = signal; return new Promise<string>(resolve => { release = resolve; }); }
    return Promise.resolve('新版套餐');
  } }).subscribe(() => {});
  try {
    await waitFor(() => reads === 1);
    receiveEvent(client, { event: 'package.changed', data: '{}' });
    await waitFor(() => client.getQueryData(key) === '新版套餐');
    assert.equal(firstSignal?.aborted, true); release('旧名称');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(client.getQueryData(key), '新版套餐');
  } finally { stop(); client.clear(); }
});
test('变更通知取消目标套餐的在途带入读取，其他套餐读取保持有效', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const id = '00000000-0000-4000-8000-000000000001'; let signalA: AbortSignal | undefined, signalB: AbortSignal | undefined;
  let resolveA: (value: string) => void = () => {}, resolveB: (value: string) => void = () => {};
  const a = client.fetchQuery({ queryKey: ['order-packages', 'detail', id], queryFn: ({ signal }) => { signalA = signal; return new Promise<string>(resolve => { resolveA = resolve; }); } }).then(value => value, failure => { assert.ok(isCancelledError(failure)); return 'cancelled'; });
  const b = client.fetchQuery({ queryKey: ['order-packages', 'detail', 'other'], queryFn: ({ signal }) => { signalB = signal; return new Promise<string>(resolve => { resolveB = resolve; }); } });
  try {
    receiveEvent(client, { event: 'package.changed', data: JSON.stringify({ packageId: id, version: 3, deleted: true }) });
    assert.equal(await a, 'cancelled'); assert.equal(signalA?.aborted, true); assert.equal(signalB?.aborted, false);
    resolveA('迟到的已删除套餐'); resolveB('其他套餐'); assert.equal(await b, '其他套餐');
  } finally { resolveA('cleanup'); resolveB('cleanup'); client.clear(); }
});
test('推送密集到达时未读列表保留在途请求，每轮只补读一次最新数量', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const key = ['order-inbox', 'employee', 'STATUS', 1];
  const pending = Promise.withResolvers<number>();
  const reads: AbortSignal[] = [];
  const stop = new QueryObserver(client, { queryKey: key, queryFn: async ({ signal }) => {
    reads.push(signal);
    return reads.length === 1 ? pending.promise : 40;
  } }).subscribe(() => {});
  try {
    for (let i = 0; i < 40; i++) {
      receiveEvent(client, { event: i % 2 ? 'order.changed' : 'inbox.changed', data: '{"orderId":"a","changeType":"NOTE"}' });
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(reads.length, 1);
    assert.equal(reads[0].aborted, false);
    pending.resolve(0);
    await waitFor(() => client.getQueryData(key) === 40 && client.isFetching() === 0);
    assert.equal(reads.length, 2);
  } finally { pending.resolve(0); stop(); client.clear(); }
});
test('未读变化重新读取服务端数量，独立于订单详情', async () => {
  const client = new QueryClient();
  let reads = 0;
  const observer = new QueryObserver(client, { queryKey: ['order-inbox', 'employee', 'STATUS', 1], queryFn: async () => ++reads });
  const stop = observer.subscribe(() => {});
  try {
    await waitFor(() => reads === 1 && client.isFetching() === 0);
    receiveEvent(client, { event: 'inbox.changed', data: '{}' });
    await waitFor(() => reads === 2 && client.isFetching() === 0);
  } finally { stop(); client.clear(); }
});
test('相同版本 NOTE 仍刷新详情与商品备注，跨日通知重新获取整个可见范围', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const counts: Record<string, number> = {};
  const keys = [['calendar', '2026-10-12', '2026-10-19'], ['workbench', '2026-10-13'], ['order', 'order-a', 'detail'], ['order', 'order-a', 'activities', 'NOTE'], ['order', 'order-a', 'images'], ['order', 'order-b', 'images']];
  const stops = keys.map(key => {
    const observer = new QueryObserver(client, { queryKey: key, queryFn: async () => { const name = key.join('/'); counts[name] = (counts[name] || 0) + 1; return counts[name]; } });
    return observer.subscribe(() => {});
  });
  await waitFor(() => Object.values(counts).length === 6);
  await new Promise(resolve => setTimeout(resolve, 10));
  for (const changeType of ['NOTE', 'NOTE', 'ORDER_INFORMATION_CHANGED', 'IMAGE_ADDED', 'IMAGE_REMOVED']) {
    const before = { ...counts };
    receiveEvent(client, { event: 'order.changed', data: JSON.stringify({ orderId: 'order-a', changeType, version: 1 }) });
    await waitFor(() => Object.keys(counts).filter(key => key !== 'order/order-b/images').every(key => counts[key] > before[key]));
    assert.equal(counts['order/order-b/images'], before['order/order-b/images']);
  }
  stops.forEach(stop => stop()); client.clear();
});

test('并发 401 只刷新一次；SSE 分块 UTF-8、断线重连与清理不留下多条连接', async () => {
  const originalFetch = globalThis.fetch;
  const documentTarget = new EventTarget();
  Object.assign(documentTarget, { cookie: 'XSRF-TOKEN=test-csrf', visibilityState: 'visible' });
  Object.defineProperty(globalThis, 'document', { value: documentTarget, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const initialOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');

  let refreshes = 0, live = 0, maxLive = 0, connections = 0, reads = 0, writes = 0;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let disconnect = () => {};
  const envelope = (data: unknown) => Response.json({ success: true, data });
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path === '/api/auth/csrf') return envelope({ headerName: 'X-XSRF-TOKEN' });
    if (path === '/api/auth/login') return envelope({ accessToken: testJwt('old'), expiresIn: 900, passwordChangeRequired: false });
    if (path === '/api/auth/logout') return envelope(null);
    if (path === '/api/auth/refresh') { refreshes++; await new Promise(resolve => setTimeout(resolve, 20)); return envelope({ accessToken: testJwt('new'), expiresIn: 900, passwordChangeRequired: false }); }
    if (path === '/api/me') return new Headers(init?.headers).get('Authorization') === `Bearer ${testJwt('old')}` ? Response.json({ success: false, code: 'AUTHENTICATION_FAILED' }, { status: 401 }) : envelope({ nickname: '员工' });
    if (path === '/api/orders/conflict') { writes++; return Response.json({ success: false, code: 'CONCURRENT_MODIFICATION' }, { status: 409 }); }
    if (path === '/api/orders/stream') {
      connections++; live++; maxLive = Math.max(maxLive, live);
      let ended = false;
      const end = () => { if (!ended) { ended = true; live--; } };
      const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; init?.signal?.addEventListener('abort', () => { end(); c.error(new DOMException('Aborted', 'AbortError')); }, { once: true }); c.enqueue(new TextEncoder().encode('event: ready\r\ndata: {}\r\n\r\n')); }, cancel() { end(); } });
      disconnect = () => { end(); controller.close(); };
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    throw new Error(`Unexpected request ${path}`);
  };
  const client = new QueryClient();
  const observer = new QueryObserver(client, { queryKey: ['order', 'a', 'detail'], queryFn: async () => ++reads });
  const stopObserver = observer.subscribe(() => {});
  let stop = () => {};
  try {
    await session.login('test', 'test');
    await Promise.all([api('/me'), api('/me')]);
    assert.equal(refreshes, 1);
    await assert.rejects(api('/orders/conflict', { method: 'POST', body: { expectedVersion: 1 } }), error => error instanceof ApiError && error.status === 409 && error.code === 'CONCURRENT_MODIFICATION');
    assert.equal(writes, 1, 'a conflicting write must not be automatically retried');
    // A reachable workbench can load even when the browser's initial status says offline.
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    stop = connectOrders(client, () => {});
    await waitFor(() => connections === 1 && reads >= 2);
    Object.assign(documentTarget, { visibilityState: 'hidden' });
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    Object.assign(documentTarget, { visibilityState: 'visible' });
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    assert.equal(live, 1, 'returning to the workbench keeps the healthy stream open');
    const before = reads;
    const bytes = new TextEncoder().encode('event: order.changed\ndata: {"orderId":"a","changeType":"NOTE","version":1,"text":"备注"}\n\n');
    for (const byte of bytes) controller!.enqueue(new Uint8Array([byte]));
    await waitFor(() => reads > before);
    disconnect();
    await waitFor(() => connections === 2);
    assert.equal(maxLive, 1);
    assert.ok(reads > before + 1);
    const disconnectedAt = Date.now();
    disconnect();
    await waitFor(() => connections === 3);
    assert.ok(Date.now() - disconnectedAt >= 2000, 'a short ready connection must not reset backoff');
    assert.equal(maxLive, 1);
    const beforeNetworkRecovery = reads;
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    await waitFor(() => connections === 4 && reads > beforeNetworkRecovery);
    assert.equal(maxLive, 1);
    assert.equal(live, 1);
    const beforeNote = reads;
    controller!.enqueue(new TextEncoder().encode(`event: order.changed\ndata: {"orderId":"a","changeType":"NOTE","version":2}\n\n`));
    await waitFor(() => reads > beforeNote);

    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => live === 0);
    window.dispatchEvent(new Event('online'));
    assert.equal(connections, 4);
    window.dispatchEvent(new Event('pageshow'));
    await waitFor(() => connections === 5 && live === 1);
    assert.equal(maxLive, 1);

    stop(); await waitFor(() => live === 0);
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    await session.logout();
    assert.equal(connections, 5);
    assert.equal(session.snapshot().token, null);
    await assert.rejects(api('/me'), error => error instanceof ApiError && error.status === 401);
  } finally {
    stop(); stopObserver(); client.clear(); forgetSession(); globalThis.fetch = originalFetch;
    if (initialOnline) Object.defineProperty(navigator, 'onLine', initialOnline);
    else Reflect.deleteProperty(navigator, 'onLine');
  }
});

test('从已离线状态打开，online 唤醒退避中的首连且不重复连接', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalFetch = globalThis.fetch;
  const browserWindow = new EventTarget();
  Object.defineProperty(globalThis, 'window', { value: browserWindow, configurable: true });
  const tab = Object.assign(new EventTarget(), { cookie: 'XSRF-TOKEN=test-csrf', visibilityState: 'visible' });
  Object.defineProperty(globalThis, 'document', { value: tab, configurable: true });
  let reachable = false;
  let requests = 0;
  let state: string | undefined;
  globalThis.fetch = async (input, init) => {
    if (input === '/api/auth/csrf') return Response.json({ success: true, data: { headerName: 'X-XSRF-TOKEN' } });
    if (input === '/api/auth/login') return Response.json({ success: true, data: {
      accessToken: testJwt('test'), expiresIn: 900, passwordChangeRequired: false,
    } });
    assert.equal(input, '/api/orders/stream');
    requests++;
    if (!reachable) throw new TypeError('Failed to fetch');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ready\ndata: {}\n\n'));
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const client = new QueryClient();
  let close = () => {};
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    await session.login('test', 'test');
    close = connectOrders(client, status => { state = status; });
    await tick();
    assert.equal(state, 'reconnecting');
    assert.equal(requests, 1);

    reachable = true;
    browserWindow.dispatchEvent(new Event('online'));
    browserWindow.dispatchEvent(new Event('online'));
    await tick();
    assert.equal(requests, 2);
    assert.equal(state, 'live');
    tab.visibilityState = 'hidden';
    tab.dispatchEvent(new Event('visibilitychange'));
    t.mock.timers.tick(31000);
    await tick();
    assert.equal(requests, 2, 'the cancelled retry must not open another stream');
    assert.equal(state, 'reconnecting');
    tab.visibilityState = 'visible';
    tab.dispatchEvent(new Event('visibilitychange'));
    await tick();
    assert.equal(requests, 3);
    assert.equal(state, 'live');
  } finally {
    close(); client.clear(); forgetSession(); globalThis.fetch = originalFetch;
  }
});

test('账号超限按 Retry-After 等待，不发起密集重连', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.fetch;
  const client = new QueryClient();
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const documentTarget = Object.assign(new EventTarget(), { cookie: 'XSRF-TOKEN=test-csrf', visibilityState: 'hidden' });
  Object.defineProperty(globalThis, 'document', { value: documentTarget, configurable: true });
  const visibility = (value: string) => {
    documentTarget.visibilityState = value;
    documentTarget.dispatchEvent(new Event('visibilitychange'));
  };
  let attempts = 0;
  globalThis.fetch = async input => {
    if (input === '/api/auth/csrf') return Response.json({ success: true, data: { headerName: 'X-XSRF-TOKEN' } });
    if (input === '/api/auth/login') return Response.json({ success: true, data: {
      accessToken: testJwt('test'), expiresIn: 900, passwordChangeRequired: false,
    } });
    attempts++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '15' } });
  };
  let stop = () => {};
  try {
    await session.login('test', 'test');
    stop = connectOrders(client, () => {});
    assert.equal(attempts, 0, '后台标签页打开时不建立推送');
    visibility('visible');
    await new Promise(resolve => setImmediate(resolve));
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    t.mock.timers.tick(14999);
    assert.equal(attempts, 1);
    visibility('hidden');
    t.mock.timers.tick(500);
    assert.equal(attempts, 1, '后台标签页即使退避已结束也不重连');
    visibility('visible');
    assert.equal(attempts, 2);
  } finally {
    stop(); client.clear(); forgetSession(); globalThis.fetch = original;
  }
});
