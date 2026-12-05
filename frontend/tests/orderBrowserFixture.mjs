import { openTestContext } from './browserTrace.mjs';
import { testJwt } from './testJwt.mjs';
import assert from 'node:assert/strict';
export const orderId = '10000000-0000-4000-8000-000000000001';
export function workbenchCards(request, rows, { nextCursor = null, counts = rows, focus = null } = {}) {
  const params = new URL(request.url()).searchParams;
  const status = params.get('status'), payment = params.get('paymentStatus'), type = params.get('fulfillmentType');
  const visible = rows.filter(order => !order.deleted && !order.deletion);
  const pending = ['CAKE_BASE', 'LAYER', 'FROSTING', 'DECORATING', 'WAITING_DELIVERY'];
  const matches = order => (params.get('view') !== 'delivery' || order.fulfillmentType === 'DELIVERY'
    && (pending.includes(order.status) || order.status === 'COMPLETED'))
    && (!status || order.status === status) && (!type || order.fulfillmentType === type) && (!payment || order.paymentStatus === payment);
  const counted = counts.filter(order => !order.deleted && !order.deletion);
  const groups = { pending: 0, completed: 0, cancelled: 0, unknown: 0 };
  for (const { status } of counted.filter(matches)) {
    const group = pending.includes(status) ? 'pending' : status === 'COMPLETED' ? 'completed' : status === 'CANCELLED' ? 'cancelled' : 'unknown';
    groups[group]++;
  }
  const card = ({ orderId, orderNo, calendarDate, status, paymentStatus, fulfillmentType, plannedFinishAt, ...order }) => ({
    orderId, orderNo, calendarDate, status, paymentStatus, fulfillmentType, plannedFinishAt,
    plannedHandoffAt: order.plannedHandoffAt ?? order.requestedReceiveAt ?? null,
    itemCount: order.items.length, quantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
    firstItem: order.items[0] ?? null, latestNote: order.latestNote?.content ?? null, customerPhone: order.customer?.phone ?? null,
    deliveryAddressPreview: fulfillmentType === 'DELIVERY' ? (order.address ?? order.fulfillment?.address)?.slice(0, 120) ?? null : null });
  return { date: params.get('date'), orders: visible.filter(matches).map(card),
    focusedOrder: focus && matches(focus) ? card(focus) : null, nextCursor, total: counted.filter(matches).length,
    groupCounts: groups, operationalCounts: { totalOrderCount: counted.filter(row => row.status !== 'CANCELLED').length,
      waitingDeliveryOrderCount: counted.filter(row => row.status === 'WAITING_DELIVERY' && row.fulfillmentType === 'DELIVERY').length } };
}

export const pendingOrderDraft = (page, account = 'alice') => page.evaluate(async account => {
  const { readPendingOrderDraft } = await import('/src/orderDraftStorage.ts');
  return readPendingOrderDraft(account);
}, account);

export async function movePendingOrderDraftToLegacy(page, account = 'alice') {
  await page.evaluate(async account => {
    const key = `order-pending:${account}`;
    const { readCreationDraft, removeCreationDraft } = await import('/src/creationDraftStorage.ts');
    const saved = await readCreationDraft(key);
    localStorage.setItem(`wuhou:order-draft:v1:${account}`, JSON.stringify(saved.value.record));
    await removeCreationDraft(key, saved.revision);
  }, account);
}

export const savedOrderDraft = (page, account = 'alice') => page.evaluate(async account => {
  const { readCreationDraft } = await import('/src/creationDraftStorage.ts');
  return (await readCreationDraft(`order:${account}`))?.value.record ?? null;
}, account);

export async function saveOrderDraftAndExit(page) {
  await page.getByRole('link', { name: '退出下单', exact: true }).click();
  await page.getByRole('button', { name: '保存草稿并退出', exact: true }).click();
  await page.getByRole('link', { name: '新建订单', exact: true }).waitFor();
}

export async function resumeOrderDraft(page) {
  await page.getByRole('button', { name: '继续填写', exact: true }).click();
  await page.getByText('已恢复上次填写', { exact: true }).waitFor();
}

export async function cycleOrderDraft(page) {
  await saveOrderDraftAndExit(page);
  await page.getByRole('link', { name: '新建订单', exact: true }).click();
  await resumeOrderDraft(page);
}

export async function seedLegacyOrderDraft(page) {
  await saveOrderDraftAndExit(page);
  await page.evaluate(async () => {
    const key = 'order:alice';
    const { readCreationDraft, removeCreationDraft } = await import('/src/creationDraftStorage.ts');
    const saved = await readCreationDraft(key);
    localStorage.setItem('wuhou:order-draft:v1:alice', JSON.stringify({ ...saved.value.record, version: 1 }));
    await removeCreationDraft(key, saved.revision);
  });
}

export async function openOrderDraft(page) {
  await page.getByRole('link', { name: '新建订单', exact: true }).click();
  await resumeOrderDraft(page);
}

export const visibleOrderFields = page => page.locator('.create-page form').evaluate(form =>
  Array.from(form.querySelectorAll('input[name], textarea[name]'), input => [input.name, input.value]));

export async function createOrderFixture(browser, base) {
  const context = await openTestContext(browser, { viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  context.setDefaultTimeout(10000);
  const model = { account: 'alice', order: null, orders: new Map(), images: [], createCalls: [], uploads: [], failNames: new Set(), lostNames: new Set(), loseCreate: false,
    permissions: ['ORDER_READ', 'ORDER_CREATE', 'ORDER_EDIT', 'ORDER_CUSTOMER_READ', 'ORDER_AMOUNT_READ', 'ORDER_BUSINESS_DETAILS_READ', 'ORDER_IMAGE_UPLOAD', 'ORDER_IMAGE_DELETE'] };
  let png;
  await context.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const ok = (data, status = 200) => route.fulfill({ status, json: { success: true, data } });
    if (path === '/api/auth/csrf') return route.fulfill({ headers: { 'set-cookie': 'XSRF-TOKEN=test; Path=/' }, json: { success: true, data: { headerName: 'X-XSRF-TOKEN' } } });
    if (path === '/api/auth/refresh' || path === '/api/auth/login') return ok({ accessToken: testJwt('test', { sub: model.account }), expiresIn: 3600, passwordChangeRequired: false });
    if (path === '/api/me') return ok({ accountId: model.account, nickname: model.account, employeeNumber: 'TEST', jobRoles: ['FRONT_DESK'], access: { permissions: model.permissions, uiCapabilities: [] } });
    if (path === '/api/order-updates') return ok({ created: 0, status: 0, entries: [], snapshot: '1:1:' });
    if (path === '/api/orders/stream') return route.fulfill({ status: 503 });
    if (path === '/api/customer-submissions/pending-count') return ok({ count: 0 });
    if (path.startsWith('/api/order-packages/imports/') && path.endsWith('/changes')) return ok([]);
    if (path === '/api/order-packages') return ok({ items: [], total: 0, page: 1, size: 20 });
    if (path === '/api/employees/options') return ok([]);
    if (path === '/api/orders/recognition/parse') return ok(model.recognitionDraft);
    if (path === '/api/orders' && request.method() === 'POST') {
      const input = request.postDataJSON(), key = request.headers()['idempotency-key']; model.createCalls.push({ key, input });
      assert.equal(request.headers()['x-wuhou-order-submission'], input.packageImportIds?.length ? '3+package-imports' : input.packageImages ? '3+package-images' : '3');
      if (!model.orders.has(key)) for (const [itemId, source] of Object.entries(input.packageImages || {})) {
        model.images.push({ imageId: crypto.randomUUID(), orderId, itemId, filename: source.imageId + '.png', contentType: 'image/png',
          size: png.length, width: 10, height: 10, uploadedBy: model.account, uploaderNameSnapshot: model.account, uploadedAt: '2026-11-04T08:00:00Z' });
      }
      if (!model.orders.has(key)) model.orders.set(key, { ...input, orderId, orderNo: 'TEST-IMAGE', status: 'CAKE_BASE', currentStageCode: null, paymentStatus: 'UNPAID', version: 0,
        createdAt: '2026-11-04T08:00:00Z', updatedAt: '2026-11-04T08:00:00Z', createdBy: 'alice', items: input.items.map(({ referenceUnitPriceCents, referenceMemberPriceCents, ...item }) => ({ ...item, unitPriceCents: referenceUnitPriceCents ?? item.unitPriceCents, memberPriceCents: referenceMemberPriceCents ?? item.memberPriceCents, recentNotes: [], productionStatus: 'NOT_STARTED' })) });
      model.order = model.orders.get(key);
      if (model.loseCreate) { model.loseCreate = false; return route.abort('failed'); }
      return ok(model.order, 201);
    }
    if (path === `/api/orders/${orderId}`) return ok(model.order);
    if (path === `/api/orders/${orderId}/images`) {
      if (request.method() === 'GET') return ok(model.images);
      const body = request.postDataBuffer().toString('latin1');
      const itemId = /name="itemId"\r\n\r\n([^\r]+)/.exec(body)?.[1], name = /filename="([^"]+)"/.exec(body)?.[1];
      const key = request.headers()['idempotency-key']; model.uploads.push({ itemId, name, key });
      assert.ok(key); assert.ok(model.order.items.some(item => item.itemId === itemId));
      if (model.failNames.has(name)) return route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
      let image = model.images.find(image => image.imageId === key);
      if (!image) { image = { imageId: key, orderId, itemId, filename: name, contentType: 'image/png', size: png.length, width: 10, height: 10, uploadedBy: model.account, uploaderNameSnapshot: model.account, uploadedAt: '2026-11-04T08:00:00Z' }; model.images.push(image); }
      if (model.lostNames.delete(name)) return route.abort('failed');
      return ok(image, 201);
    }
    if (path.startsWith(`/api/orders/${orderId}/images/`)) {
      if (request.method() === 'DELETE') { model.images = model.images.filter(image => image.imageId !== path.split('/').at(-1)); return ok(null); }
      return route.fulfill({ contentType: 'image/png', body: png });
    }
    if (path.endsWith('/activities')) return ok({ items: [], total: 0, page: 1, size: 20 });
    if (path.endsWith('/calendar/days')) return ok([]);
    if (path.endsWith('/production-reminders')) return ok({ date: '2026-11-12', today: 0, overdue: 0 });
    if (path.endsWith('/workbench/cards')) return ok(workbenchCards(request, []));
    if (path.endsWith('/receipt-summary')) return ok({ orderCount: 0, amountCents: '0', missingAmountOrderCount: 0 });
    if (path.endsWith('/cake-bases')) return ok({ items: [] });
    if (path.endsWith('/payment-summary')) return ok({ totalOrderCount: 0, waitingDeliveryOrderCount: 0, paidWithoutDateOrderCount: 0, paid: { orderCount: 0, amountCents: '0' }, unpaid: { orderCount: 0, amountCents: '0' } });
    return route.fulfill({ status: 404, json: { success: false, code: 'NOT_FOUND' } });
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/#/orders/new`); await page.locator('#phone').waitFor();
  png = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 10; canvas.height = 10; canvas.getContext('2d').fillRect(0, 0, 10, 10); return canvas.toDataURL().split(',')[1]; }), 'base64');
  const select = names => page.locator('input[type=file]').setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer: png })));
  const saved = async () => await pendingOrderDraft(page, model.account) ?? await savedOrderDraft(page, model.account);
  const queue = () => page.evaluate(async ([account, id]) => (await import('/src/draftImages.ts')).imageQueue(account, id).then(rows => rows.map(({ file, ...row }) => row)), [model.account, orderId]);
  const complete = async () => { await page.locator('#phone').fill('13800000000'); await page.getByRole('button', { name: /交接方式/ }).click(); await page.getByRole('option', { name: '门店自提' }).click(); await page.locator('[id="items.0.name"]').fill('蛋糕A'); };
  return { context, page, model, errors, png, select, saved, queue, complete };
}

function fractionalSeconds(time) {
  return Number('0.' + (time?.match(/:\d{2}\.(\d+)/)?.[1] ?? '0'));
}

export function calendarDays(rows) {
  const days = new Map();
  for (const row of rows.filter(row => !row.deleted).sort((a, b) =>
    (a.plannedHandoffAt == null) - (b.plannedHandoffAt == null)
    || Date.parse(a.plannedHandoffAt) - Date.parse(b.plannedHandoffAt)
    || fractionalSeconds(a.plannedHandoffAt) - fractionalSeconds(b.plannedHandoffAt) || a.orderNo.localeCompare(b.orderNo))) {
    const day = days.get(row.calendarDate) ?? { calendarDate: row.calendarDate, orderCount: 0,
      unfinishedCount: 0, firstOrderId: row.orderId, firstItemName: row.items?.[0]?.name ?? null, customerPhoneLast4: row.customerPhoneLast4 ?? null };
    day.orderCount++;
    if (['CAKE_BASE', 'LAYER', 'FROSTING', 'DECORATING', 'WAITING_DELIVERY'].includes(row.status)) day.unfinishedCount++;
    days.set(row.calendarDate, day);
  }
  return [...days.values()];
}
