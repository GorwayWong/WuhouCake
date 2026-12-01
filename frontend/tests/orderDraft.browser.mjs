import { testBrowserChannel, closeTestContext, closeTestBrowser, openTestContext } from './browserTrace.mjs';
import { cycleOrderDraft, movePendingOrderDraftToLegacy, openOrderDraft, pendingOrderDraft, savedOrderDraft, saveOrderDraftAndExit } from './orderBrowserFixture.mjs';
import { testJwt } from './testJwt.mjs';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';

const engines = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.DRAFT_BROWSER_ENGINE || 'chromium';
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
const key = 'wuhou:order-draft:v1:alice';
let browser;
before(async () => { browser = await engines[engine].launch({ headless: true, ...(engine === 'chromium' ? { channel: testBrowserChannel() } : {}) }); });
after(async () => { await closeTestBrowser(browser); });

async function fixture() {
  const context = await openTestContext(browser, { viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  context.setDefaultTimeout(10000);
  const model = { account: 'alice', permitted: true, loseResponse: false, reject: false, protocolOutdated: false, orders: new Map(), requests: [],
    recognitionFields: {}, recognitionRequests: [], recognitionFailures: 0, recognitionInvalid: 0, extraPermissions: [] };
  await context.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const ok = data => route.fulfill({ json: { success: true, data } });
    if (path === '/api/auth/csrf') return route.fulfill({ headers: { 'set-cookie': 'XSRF-TOKEN=test; Path=/' }, json: { success: true, data: { headerName: 'X-XSRF-TOKEN' } } });
    if (path === '/api/auth/refresh' || path === '/api/auth/login') return ok({ accessToken: testJwt('test-token'), expiresIn: 3600, passwordChangeRequired: false });
    if (path === '/api/auth/logout') return ok(null);
    if (path === '/api/me') return ok({ accountId: model.account, nickname: model.account, employeeNumber: model.account, jobRoles: ['FRONT_DESK'], access: { permissions: model.permitted ? ['ORDER_READ', 'ORDER_CREATE', 'ORDER_CUSTOMER_READ', 'ORDER_AMOUNT_READ', ...model.extraPermissions] : ['ORDER_READ'], uiCapabilities: [] } });
    if (path === '/api/orders/stream') return route.fulfill({ status: 503 });
    if (path === '/api/orders/calendar/days') return ok([]);
    if (path === '/api/orders/workbench/cards') return ok({ date: '2026-11-04', orders: [], nextCursor: null,
      total: 0, groupCounts: {}, operationalCounts: { totalOrderCount: 0, waitingDeliveryOrderCount: 0 } });
    if (path === '/api/orders/workbench/payment-summary') return ok({ date: '2026-11-04', totalOrderCount: 0, waitingDeliveryOrderCount: 0, paidWithoutDateOrderCount: 0,
      paid: { orderCount: 0, amountCents: '0', missingAmountOrderCount: 0 }, unpaid: { orderCount: 0, amountCents: '0', missingAmountOrderCount: 0 } });
    if (path === '/api/orders/workbench/receipt-summary') return ok({ date: '2026-11-04', orderCount: 0, amountCents: '0', missingAmountOrderCount: 0 });
    if (path === '/api/orders/workbench/cake-bases') return ok({ date: '2026-11-04', items: [] });
    if (path === '/api/orders/recognition/parse') {
      model.recognitionRequests.push(req.postDataJSON().text);
      if (model.recognitionFailures > 0) { model.recognitionFailures--; return route.abort('failed'); }
      if (model.recognitionInvalid > 0) { model.recognitionInvalid--; return ok({ fields: {}, items: null }); }
      return ok({
        fields: { customerName: { value: '识别姓名', source: 'RULE', needsReview: false, evidence: [], issues: [] }, phone: { value: '13900000000', source: 'RULE', needsReview: true, evidence: [], issues: [] }, ...model.recognitionFields },
        items: [], issues: ['请核对原文'], fragments: [{ itemId: 'item-1', text: '合成片段' }], unmappedText: ['其他客户备注'], assistAvailable: true,
      });
    }
    if (path === '/api/order-packages') return ok({ items: [], total: 0, page: 1, size: 20 });
    if (path === '/api/orders' && req.method() === 'POST') {
      const id = req.headers()['idempotency-key'], body = req.postDataJSON();
      assert.equal(req.headers()['x-wuhou-order-submission'], '3');
      model.requests.push({ id, body });
      if (model.duplicateToken) {
        const token = model.duplicateToken;
        model.duplicateHeaders ??= [];
        model.duplicateHeaders.push(req.headers()['x-wuhou-duplicate-check']);
        if (req.headers()['x-wuhou-duplicate-check'] !== token) {
          await model.beforeDuplicateResponse?.();
          return route.fulfill({ status: 409, json: { success: false, code: 'DUPLICATE_REVIEW_REQUIRED',
            data: { count: 1, orderNos: ['ORDER-123'], token } } });
        }
      }
      if (model.protocolOutdated) return route.fulfill({ status: 503, json: { success: false, code: 'ORDER_CREATE_CLIENT_UPDATE_REQUIRED' } });
      if (model.reject) return route.fulfill({ status: 400, json: { success: false, code: 'VALIDATION_FAILED' } });
      if (!model.orders.has(id)) model.orders.set(id, { ...body, orderId: 'order-one', orderNo: 'TEST-001', version: 1, status: 'CAKE_BASE', currentStageCode: null, paymentStatus: 'UNPAID' });
      await model.beforeCreateResponse?.(req);
      if (model.loseResponse) { model.loseResponse = false; return route.abort('failed'); }
      assert.deepEqual(body, model.requests.find(request => request.id === id).body);
      return ok(model.orders.get(id));
    }
    return route.fulfill({ status: 404, json: { success: false, code: 'NOT_FOUND' } });
  });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/#/orders/new`);
  await page.locator('#customerName').waitFor();
  return { context, page, model, errors };
}
const saved = savedOrderDraft;
const pending = pendingOrderDraft;
const fieldValue = (page, name) => page.locator(`input[name="${name}"]`).inputValue();
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function waitFor(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error('Timed out waiting for draft state');
}
async function complete(page) {
  await page.locator('#phone').fill('13800000000');
  await page.getByRole('button', { name: /交接方式/ }).click();
  await page.getByRole('option', { name: '门店自提' }).click();
  await page.locator('[id="items.0.name"]').fill('生日蛋糕');
}
test('手工疑似重复仅提示一次，继续保存后丢失响应仍按原请求重试', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    await complete(page);
    model.duplicateToken = 'b'.repeat(32) + '.' + 'a'.repeat(64);
    await button(page, '创建订单').click();
    await page.getByText(/同一联系电话、同一取货日已有 1 笔订单.*ORDER-123/).waitFor();
    assert.equal(model.orders.size, 0);
    const waiting = await pending(page);
    assert.equal(waiting.duplicateReview.state, 'REQUIRED');
    assert.equal(waiting.pending, undefined);
    assert.equal(waiting.pendingDuplicateCheck, undefined);
    await page.reload();
    await button(page, '按独立订单保存').waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    assert.equal(model.requests.length, 1);
    model.loseResponse = true;
    await button(page, '按独立订单保存').click();
    await button(page, '重试提交').waitFor();
    assert.equal((await pending(page)).pendingDuplicateCheck, model.duplicateToken);
    await page.reload();
    await button(page, '重试提交').click();
    await waitFor(async () => (await pending(page)) === null);
    assert.deepEqual(model.duplicateHeaders, [undefined, model.duplicateToken, model.duplicateToken]);
    assert.deepEqual(model.requests, Array(3).fill(model.requests[0]));
    assert.equal(model.orders.size, 1);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('修改待核对订单后退出保存，恢复时按新内容重新查重', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    model.duplicateToken = 'b'.repeat(32) + '.' + 'a'.repeat(64);
    await button(page, '创建订单').click();
    await button(page, '按独立订单保存').waitFor();
    await page.locator('#phone').fill('13900000000');
    await button(page, '创建订单').waitFor();
    assert.equal(await page.getByText(/同一联系电话、同一取货日已有/).count(), 0);
    await saveOrderDraftAndExit(page);
    await page.getByRole('link', { name: '新建订单', exact: true }).click();
    await page.getByText('已恢复上次填写', { exact: true }).waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13900000000');
    assert.equal((await pending(page)).duplicateReview.state, 'EDITING');
    assert.equal(model.requests.length, 1);
    model.duplicateToken = 'c'.repeat(32) + '.' + 'a'.repeat(64);
    await button(page, '创建订单').click();
    await button(page, '按独立订单保存').waitFor();
    assert.deepEqual(model.duplicateHeaders, [undefined, undefined]);
    assert.equal(model.requests[1].body.customer.phone, '13900000000');
    assert.equal((await pending(page)).duplicateReview.match.token, model.duplicateToken);
    assert.equal(model.orders.size, 0);
  } finally { await closeTestContext(context); }
});

test('旧标签页迟到的查重响应不覆盖另一标签页的放行请求', async () => {
  const { context, page, model } = await fixture();
  const releaseLate = Promise.withResolvers(), releaseApproved = Promise.withResolvers();
  try {
    await complete(page);
    model.duplicateToken = 'b'.repeat(32) + '.' + 'a'.repeat(64);
    model.beforeDuplicateResponse = async () => {
      if (model.requests.length === 1) await releaseLate.promise;
    };
    model.beforeCreateResponse = () => releaseApproved.promise;
    await button(page, '创建订单').click();
    await waitFor(() => model.requests.length === 1);
    const other = await context.newPage();
    await other.goto(`${base}/#/orders/new`);
    await button(other, '重试提交').click();
    await button(other, '按独立订单保存').click();
    await waitFor(() => model.orders.size === 1);
    const newer = await pending(other);
    assert.equal(newer.pendingDuplicateCheck, model.duplicateToken);
    releaseLate.resolve();
    await page.getByText('此账号另有订单结果待确认，请回到原标签页核对。', { exact: true }).waitFor();
    assert.deepEqual(await pending(other), newer);
    releaseApproved.resolve();
    await waitFor(async () => (await pending(other)) === null);
    assert.equal(model.orders.size, 1);
  } finally {
    releaseLate.resolve(); releaseApproved.resolve();
    await closeTestContext(context);
  }
});

test('保存查重结果失败时保留输入，重试本机保存无需再发请求', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    model.duplicateToken = 'b'.repeat(32) + '.' + 'a'.repeat(64);
    model.beforeDuplicateResponse = () => page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (store, mode, options) {
        if (mode === 'readwrite' && store === 'drafts') {
          IDBDatabase.prototype.transaction = transaction;
          throw new DOMException('Storage unavailable', 'InvalidStateError');
        }
        return transaction.call(this, store, mode, options);
      };
    });
    await button(page, '创建订单').click();
    await page.getByText('本机提交记录保存失败，请检查浏览器存储后重试。', { exact: true }).waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    await button(page, '重试提交').click();
    await button(page, '按独立订单保存').waitFor();
    assert.equal(model.requests.length, 1);
    assert.equal((await pending(page)).duplicateReview.match.token, model.duplicateToken);
  } finally { await closeTestContext(context); }
});

test('缺少 Web Locks 时存储事务不可用，保留录单输入并且不发出请求', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (store, mode, options) {
        if (mode === 'readwrite') throw new DOMException('Storage unavailable', 'InvalidStateError');
        return transaction.call(this, store, mode, options);
      };
    });
    await button(page, '创建订单').click();
    await page.getByText('本机提交记录保存失败，请检查浏览器存储后重试。', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(model.requests.length, 0);
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
  } finally { await closeTestContext(context); }
});

test('待确认记录写入后事务中止，刷新不会恢复一笔未发送的订单', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      const put = IDBObjectStore.prototype.put;
      // Abort after the mutation runs, before the browser can commit it.
      IDBObjectStore.prototype.put = function (...args) {
        const req = put.apply(this, args);
        if (this.transaction.db.name === 'wuhou-create-drafts')
          req.addEventListener('success', () => this.transaction.abort(), { once: true });
        return req;
      };
    });
    await button(page, '创建订单').click();
    await page.getByText('本机提交记录保存失败，请检查浏览器存储后重试。', { exact: true }).waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    assert.equal(model.requests.length, 0);
    await page.reload();
    await page.locator('#phone').waitFor();
    assert.equal(await button(page, '重试提交').count(), 0);

    const other = await context.newPage();
    await other.goto(`${base}/#/orders/new`);
    await complete(other);
    await button(other, '创建订单').click();
    await other.waitForURL('**/#/?date=*');
    assert.equal(model.requests.length, 1);
  } finally { await closeTestContext(context); }
});

test('缺少 Web Locks 时双标签页仅发出一笔待确认提交，原单可恢复并以同键重试', async () => {
  const { context, page, model } = await fixture();
  const disableLocks = () => Object.defineProperty(navigator, 'locks', { value: undefined });
  const release = Promise.withResolvers();
  try {
    await context.addInitScript(disableLocks);
    await page.evaluate(disableLocks);
    const other = await context.newPage();
    await other.goto(`${base}/#/orders/new`);
    await other.locator('#customerName').waitFor();
    await Promise.all([complete(page), complete(other)]);
    await other.locator('#phone').fill('13900001111');
    model.loseResponse = true;
    model.beforeCreateResponse = () => release.promise;

    const request = context.waitForEvent('request', {
      predicate: req => new URL(req.url()).pathname === '/api/orders' && req.method() === 'POST',
      timeout: 5000,
    });
    await Promise.all([button(page, '创建订单').click(), button(other, '创建订单').click(), request]);
    const winner = (await request).frame().page();
    const blocked = winner === page ? other : page;
    const blockedPhone = winner === page ? '13900001111' : '13800000000';
    await blocked.getByText('此账号另有订单结果待确认，请回到原标签页核对。', { exact: true }).waitFor();
    assert.equal(await blocked.locator('#phone').inputValue(), blockedPhone);
    assert.equal(model.requests.length, 1);
    release.resolve();
    await button(winner, '重试提交').waitFor();
    await winner.reload();
    await button(winner, '重试提交').click();
    await winner.waitForURL('**/#/?date=*');
    assert.equal(model.requests[1].id, model.requests[0].id);
    assert.deepEqual(model.requests[1].body, model.requests[0].body);
    assert.equal(model.orders.size, 1);

    await button(blocked, '创建订单').click();
    await blocked.waitForURL('**/#/?date=*');
    assert.equal(model.requests.length, 3);
    assert.notEqual(model.requests[2].id, model.requests[0].id);
    assert.equal(model.orders.size, 2);
  } finally { release.resolve(); await closeTestContext(context); }
});

test('只粘贴原文可显式保存，重开时选择恢复', async () => {
  const { context, page, errors } = await fixture();
  try {
    assert.equal(await saved(page), null);
    await page.getByText('粘贴下单信息', { exact: true }).click();
    await page.locator('#recognition-text').fill('微信原文：王女士生日蛋糕 🎂');
    assert.equal(await saved(page), null);
    await saveOrderDraftAndExit(page);
    assert.equal((await saved(page)).editor.text, '微信原文：王女士生日蛋糕 🎂');
    await page.reload(); await openOrderDraft(page);
    assert.equal(await page.getByRole('dialog').count(), 0);
    if (process.env.DRAFT_SCREENSHOT) await page.screenshot({ path: process.env.DRAFT_SCREENSHOT });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('link', { name: '日历工作台', exact: true }).click();
    await page.getByRole('link', { name: '新建订单', exact: true }).waitFor();
    assert.ok(await saved(page));
    await openOrderDraft(page);
    assert.equal(await page.locator('#recognition-text').inputValue(), '微信原文：王女士生日蛋糕 🎂');
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});
test('多商品、未完成金额、当前商品及手工标记随已保存草稿恢复', async () => {
  const { context, page } = await fixture();
  try {
    await page.locator('#customerName').fill('王女士');
    await page.locator('[id="items.0.unitPrice"]').fill('199.');
    await page.getByRole('button', { name: '添加商品', exact: true }).click();
    await page.locator('[id="items.1.name"]').fill('第二个蛋糕');
    await page.evaluate(() => window.scrollTo(0, 500));
    await saveOrderDraftAndExit(page); const original = await saved(page);
    await page.reload(); await openOrderDraft(page);
    assert.equal(await page.locator('#customerName').inputValue(), '王女士');
    assert.equal((await saved(page)).value.items[0].unitPrice, '199.');
    assert.equal(await page.locator('#totalAmount').inputValue(), '');
    assert.equal(await page.locator('[id="items.1.name"]').inputValue(), '第二个蛋糕');
    const restored = await saved(page);
    assert.deepEqual(restored.value.items, original.value.items);
    assert.ok(restored.editor.manualFields.includes('customerName'));
    await page.evaluate(() => { location.hash = '#'; });
    await waitFor(() => page.locator('#customerName').count().then(n => n === 0));
    await openOrderDraft(page);
  } finally { await closeTestContext(context); }
});
test('旧版待确认记录恢复原始载荷及幂等键，重试仍只有一单并清除草稿', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    await complete(page); model.loseResponse = true;
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByRole('button', { name: '重试提交' }).waitFor();
    const original = await pending(page);
    assert.ok(original.pending);
    await movePendingOrderDraftToLegacy(page);
    await page.reload();
    await page.getByText('已恢复上次填写', { exact: true }).waitFor();
    assert.equal(await page.locator('#phone').isDisabled(), true);
    assert.equal(model.requests.length, 1);
    await page.getByRole('button', { name: '重试提交' }).click();
    await waitFor(async () => (await pending(page)) === null);
    assert.equal(model.orders.size, 1);
    assert.deepEqual(model.requests.map(request => request.id), [original.requestId, original.requestId]);
    assert.deepEqual(model.requests[1].body, original.pending);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});
test('录单响应体挂起后解除页面锁定，原提交可按相同键取回', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.clock.install();
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (path, options) => {
        const result = await original(path, options);
        if (path !== '/api/orders' || options?.method !== 'POST' || window.firstOrderHeaders) return result;
        if (!result.ok) throw new Error('测试订单未创建');
        window.firstOrderHeaders = true;
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); } }),
          { status: 201, headers: { 'Content-Type': 'application/json' } });
      };
    });
    await complete(page);
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.waitForFunction(() => window.firstOrderHeaders);
    const original = await pending(page);
    assert.ok(original.pending);
    await page.clock.fastForward(60_001);
    await page.getByText('提交结果待确认，可以重试。', { exact: true }).waitFor();
    await page.getByRole('link', { name: '退出下单', exact: true }).click();
    await page.waitForURL('**/#/?date=*');
    assert.deepEqual((await pending(page)).pending, original.pending);
    await page.getByRole('link', { name: '新建订单', exact: true }).click();
    await page.getByRole('button', { name: '重试提交' }).click();
    await waitFor(async () => (await pending(page)) === null);
    assert.deepEqual(model.requests.map(request => request.id), [original.requestId, original.requestId]);
    assert.deepEqual(model.requests[1].body, original.pending);
    assert.equal(model.orders.size, 1);
  } finally { await closeTestContext(context); }
});
test('明确拒绝后解锁表单，草稿保持可编辑', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page); model.reject = true;
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByText(/填写内容不符合要求/).waitFor();
    assert.equal(await pending(page), null);
    await page.locator('#customerName').fill('拒绝后继续修改');
    await saveOrderDraftAndExit(page);
    assert.equal((await saved(page)).value.customerName, '拒绝后继续修改');
  } finally { await closeTestContext(context); }
});
test('跨标签页同时退出保存，旧版本须再次确认才能覆盖', async () => {
  const { context, page } = await fixture();
  try {
    const peer = await context.newPage();
    await peer.goto(`${base}/#/orders/new`);
    await page.locator('#customerName').fill('甲草稿');
    await peer.locator('#customerName').fill('乙草稿');
    for (const tab of [page, peer]) await tab.getByRole('link', { name: '日历工作台', exact: true }).click();
    await Promise.all([page, peer].map(tab => button(tab, '保存草稿并退出').click()));
    await waitFor(async () => await saved(page) !== null);
    const winner = (await saved(page)).value.customerName === '甲草稿' ? page : peer;
    const other = winner === page ? peer : page;
    await winner.getByRole('link', { name: '新建订单', exact: true }).waitFor();
    await other.getByRole('alert').filter({ hasText: '其他标签页已更新草稿' }).waitFor();
    assert.equal(await other.locator('#customerName').inputValue(), winner === page ? '乙草稿' : '甲草稿');
    await button(other, '保存草稿并退出').click();
    await other.getByRole('link', { name: '新建订单', exact: true }).waitFor();
    assert.equal((await saved(page)).value.customerName, winner === page ? '乙草稿' : '甲草稿');
  } finally { await closeTestContext(context); }
});

test('草稿写入失败时旧快照保留，恢复浏览器存储后可重试', async () => {
  const { context, page } = await fixture();
  try {
    await page.locator('#customerName').fill('旧草稿');
    await cycleOrderDraft(page);
    await page.locator('#customerName').fill('重试保存的新内容');
    await page.evaluate(() => {
      window.originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'drafts') throw new DOMException('quota', 'QuotaExceededError');
        return window.originalPut.apply(this, args);
      };
    });
    await page.getByRole('link', { name: '退出下单', exact: true }).click();
    await button(page, '保存草稿并退出').click();
    await page.getByRole('alert').filter({ hasText: '草稿保存失败' }).waitFor();
    assert.equal((await saved(page)).value.customerName, '旧草稿');
    assert.equal(await page.locator('#customerName').inputValue(), '重试保存的新内容');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.originalPut; });
    await button(page, '保存草稿并退出').click();
    await page.getByRole('link', { name: '新建订单', exact: true }).waitFor();
    assert.equal((await saved(page)).value.customerName, '重试保存的新内容');
  } finally { await closeTestContext(context); }
});

test('登录过期保留当前页，主动退出可保存到原账号草稿', async () => {
  const { context, page } = await fixture();
  try {
    await page.locator('#customerName').fill('过期前内容');
    await page.evaluate(async () => { (await import('/src/api.ts')).forgetSession(); });
    await page.getByRole('heading', { name: '员工登录' }).waitFor();
    assert.equal(await saved(page), null);
    await page.locator('[name="employeeNumber"]').fill('alice');
    await page.locator('[name="password"]').fill('test-password');
    await button(page, '登录工作台').click();
    await page.locator('#customerName').waitFor();
    assert.equal(await page.locator('#customerName').inputValue(), '过期前内容');
    await button(page, '退出登录').click();
    await button(page, '继续填写').click();
    assert.equal(await page.locator('#customerName').inputValue(), '过期前内容');
    await button(page, '退出登录').click();
    await button(page, '保存草稿并退出').click();
    await page.getByRole('heading', { name: '员工登录' }).waitFor();
    assert.equal((await saved(page)).value.customerName, '过期前内容');
  } finally { await closeTestContext(context); }
});

test('不同员工及失去录单权限时不展示原账号草稿', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.locator('#customerName').fill('alice 私有草稿');
    await saveOrderDraftAndExit(page);
    model.account = 'bob'; await page.goto(`${base}/#/orders/new`); await page.reload();
    await page.locator('#customerName').waitFor();
    assert.equal(await page.locator('#customerName').inputValue(), '');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal((await saved(page)).value.customerName, 'alice 私有草稿');
    model.account = 'alice'; model.permitted = false; await page.reload();
    await page.getByText('当前岗位不显示接单信息。').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal((await saved(page)).value.customerName, 'alice 私有草稿');
  } finally { await closeTestContext(context); }
});
test('恢复草稿后登录过期，其他员工登录时不展示原草稿', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.locator('#customerName').fill('Alice-private-customer');
    await cycleOrderDraft(page);
    await page.evaluate(async () => { (await import('/src/api.ts')).forgetSession(); });
    await page.getByRole('heading', { name: '员工登录' }).waitFor();
    await page.evaluate(() => {
      window.oldAccountDialogs = [];
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('dialog') || node.querySelector('dialog')) && node.textContent.includes('Alice-private-customer')) window.oldAccountDialogs.push(node.textContent);
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    model.account = 'bob';
    await page.locator('[name="employeeNumber"]').fill('bob');
    await page.locator('[name="password"]').fill('test-password');
    await page.getByRole('button', { name: '登录工作台' }).click();
    await page.locator('#customerName').waitFor();
    assert.equal(await page.locator('#customerName').inputValue(), '');
    assert.deepEqual(await page.evaluate(() => window.oldAccountDialogs), []);
    assert.equal((await saved(page)).value.customerName, 'Alice-private-customer');
  } finally { await closeTestContext(context); }
});
test('损坏草稿不会被默认表单覆盖，明确放弃后才清除', async () => {
  const { context, page } = await fixture();
  try {
    await page.evaluate(key => localStorage.setItem(key, '{broken'), key);
    await page.reload();
    await page.getByRole('heading', { name: '草稿暂时无法恢复' }).waitFor();
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '{broken');
    await page.getByRole('button', { name: '放弃并新建' }).click();
    await page.getByRole('button', { name: '确认放弃', exact: true }).click();
    await page.locator('#customerName').waitFor();
    assert.equal(await saved(page), null);
  } finally { await closeTestContext(context); }
});
test('识别核对标记及手工字段保护跨恢复保留，再次识别不覆盖手工姓名', async () => {
  const { context, page } = await fixture();
  try {
    await page.locator('#customerName').fill('手工姓名');
    await page.getByText('粘贴下单信息', { exact: true }).click();
    await page.locator('#recognition-text').fill('识别姓名 13900000000');
    await page.getByRole('button', { name: '识别并填入', exact: true }).click();
    await waitFor(async () => (await page.locator('#phone').inputValue()) === '13900000000');
    assert.equal(await page.getByText('未识别内容', { exact: true }).count(), 0);
    assert.equal(await page.locator('.recognition-receipt').innerText(), '撤销本次填入');
    if (process.env.DRAFT_SCREENSHOT) {
      await page.locator('.recognition-section').scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.DRAFT_SCREENSHOT.replace(/\.png$/, '-recognition.png') });
    }
    await saveOrderDraftAndExit(page);
    const original = await saved(page);
    assert.ok(Object.keys(original.editor.feedback).length);
    await page.reload(); await openOrderDraft(page);
    assert.equal(await page.locator('#customerName').inputValue(), '手工姓名');
    assert.deepEqual((await saved(page)).editor.feedback, original.editor.feedback);
    await page.getByText('粘贴下单信息', { exact: true }).click();
    await page.getByRole('button', { name: '识别并填入', exact: true }).click();
    await waitFor(async () => !(await page.getByRole('button', { name: '识别并填入', exact: true }).isDisabled()));
    assert.equal(await page.locator('#customerName').inputValue(), '手工姓名');
  } finally { await closeTestContext(context); }
});
test('切后台及 pagehide 不覆盖已保存草稿，保留当前页面输入', async () => {
  const { context, page } = await fixture();
  try {
    await page.locator('#customerName').fill('切后台内容');
    await cycleOrderDraft(page);
    await page.locator('#customerName').fill('只在当前页');
    const previous = await saved(page);
    await page.evaluate(() => {
      window.scrollTo(0, 420);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
    });
    assert.deepEqual(await saved(page), previous);
    assert.equal(await page.locator('#customerName').inputValue(), '只在当前页');
    assert.equal(await page.getByRole('dialog').count(), 0);
  } finally { await closeTestContext(context); }
});

async function selectTime(page, field, unit, value) {
  await page.locator(`.date-time-field[data-field-name="${field}"] .time-field .choice-trigger`).nth(unit === 'hour' ? 0 : 1).click();
  await page.getByRole('option', { name: new RegExp('^' + value + '(?: [时分])?$') }).click();
}
test('时间字段位于客户信息前，手机两列、窄屏单列，日期和时分分行且日历不溢出', async () => {
  const { context, page } = await fixture();
  try {
    for (const width of [320, 360, 390, 430, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const geometry = await page.evaluate(() => {
        const grid = document.querySelector('.create-time-grid');
        const labels = [...grid.children];
        const rect = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, bottom: r.bottom }; };
        return { fields: labels.map(rect), grid: rect(grid), customers: rect(document.querySelector('.create-customer-grid')),
          parts: labels.map(label => ({ date: rect(label.querySelector('.date-control')), hour: rect(label.querySelector('.time-field .choice-trigger')) })),
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(geometry.overflow, false, `page overflow at ${width}`);
      assert.ok(geometry.customers.y >= geometry.grid.bottom);
      if (width >= 360) {
        assert.ok(Math.abs(geometry.fields[0].y - geometry.fields[1].y) < 1);
        assert.ok(Math.abs(geometry.fields[0].width - geometry.fields[1].width) < 1);
        assert.ok(geometry.fields[1].x > geometry.fields[0].x);
      } else assert.ok(geometry.fields[1].y >= geometry.fields[0].bottom);
      for (const part of geometry.parts) {
        assert.ok(part.hour.y >= part.date.bottom);
        assert.ok(part.hour.width >= 44);
      }
      for (const field of ['requestedReceiveAt', 'plannedFinishAt']) {
        assert.equal(await page.locator('#' + field).count(), 1);
        if (field === 'plannedFinishAt') await page.locator(`.date-time-field[data-field-name="${field}"] .date-month-day`).click();
        else await page.locator('#' + field).click();
        const popup = page.getByRole('dialog'); await popup.waitFor();
        const box = await popup.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `calendar overflow at ${width}`);
        await page.keyboard.press('Escape');
      }
      if (process.env.DRAFT_SCREENSHOT && [360, 390, 1280].includes(width)) {
        await page.evaluate(() => document.activeElement?.blur());
        await page.locator('.create-order-info').scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.DRAFT_SCREENSHOT.replace(/\.png$/, `-times-${width}.png`) });
      }
    }
  } finally { await closeTestContext(context); }
});
test('取货日期、时刻和出品输入沿用原规则，恢复后同步提交，改日期清时刻并定位错误', async () => {
  const { context, page, model } = await fixture();
  const value = field => page.locator(`input[name="${field}"]`).inputValue();
  try {
    await complete(page); model.reject = true;
    const size = page.locator('[id="items.0.size"]');
    await size.fill('  心形  20×15cm  ');
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await waitFor(() => Promise.resolve(model.requests.length === 1));
    await waitFor(async () => (await pending(page)) === null);
    assert.equal(model.requests[0].body.items[0].attributes.size, '心形  20×15cm');
    assert.equal(model.requests[0].body.fulfillment.requestedReceiveAt, null);
    assert.equal(model.requests[0].body.fulfillment.plannedHandoffAt, null);
    const date = await value('requestedReceiveAt');
    await selectTime(page, 'requestedReceiveAt', 'hour', '09');
    assert.equal(await value('requestedReceiveAt'), date + 'T09:00');
    const minutes = page.locator('[data-control-label="到店自提时间分钟"] .choice-trigger');
    await minutes.click();
    const options = page.getByRole('listbox', { name: '到店自提时间分钟' }).getByRole('option');
    assert.deepEqual(await options.allTextContents(), ['分钟', '00', '10', '20', '30', '40', '50']);
    await options.filter({ hasText: /^20$/ }).click();
    await page.locator('#plannedFinishAt').click();
    await page.getByRole('button', { name: '今天', exact: true }).click();
    await selectTime(page, 'plannedFinishAt', 'hour', '08');
    const production = await value('plannedFinishAt');
    await cycleOrderDraft(page);
    assert.equal(await size.inputValue(), '  心形  20×15cm  ');
    assert.equal(await value('requestedReceiveAt'), date + 'T09:20');
    assert.equal(await value('plannedFinishAt'), production);
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await waitFor(() => Promise.resolve(model.requests.length === 2));
    await waitFor(async () => (await pending(page)) === null);
    const fulfillment = model.requests[1].body.fulfillment;
    assert.equal(fulfillment.requestedReceiveAt, fulfillment.plannedHandoffAt);
    assert.equal(fulfillment.requestedReceiveAt, date + 'T09:20:00+08:00');
    assert.equal(fulfillment.plannedFinishAt, production + ':00+08:00');
    await page.getByRole('button', { name: '清除时刻', exact: true }).click();
    assert.equal(await value('requestedReceiveAt'), date);
    await selectTime(page, 'requestedReceiveAt', 'hour', '10');
    await page.locator('#requestedReceiveAt').click();
    await page.locator('.date-calendar [role="button"]:not([data-selected]):not([data-outside-month]):not([data-disabled])').first().click();
    const changed = await value('requestedReceiveAt');
    assert.match(changed, /^\d{4}-\d{2}-\d{2}$/);
    assert.notEqual(changed, date);
    await page.locator('#requestedReceiveAt').click();
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.locator('#requestedReceiveAt-error').waitFor();
    assert.equal(model.requests.length, 2);
    assert.equal(await page.locator('.date-time-field[data-field-name="requestedReceiveAt"]').evaluate(element => element.contains(document.activeElement)), true);
    assert.equal(await page.locator('.create-time-grid [data-invalid]').count() > 0, true);
  } finally { await closeTestContext(context); }
});
test('识别带入的取货和出品时间在顶部显示，草稿恢复保留时间及核对标记', async () => {
  const { context, page, model } = await fixture();
  try {
    const candidate = value => ({ value, source: 'RULE', needsReview: true, evidence: [], issues: [] });
    model.recognitionFields = { requestedReceiveAt: candidate('2026-11-08T15:30'), plannedFinishAt: candidate('2026-11-08T13:00') };
    await page.getByText('粘贴下单信息', { exact: true }).click();
    await page.locator('#recognition-text').fill('11月8日15:30取货，13:00出品');
    await page.getByRole('button', { name: '识别并填入', exact: true }).click();
    await waitFor(async () => await fieldValue(page, 'requestedReceiveAt') === '2026-11-08T15:30');
    assert.equal(await page.locator('.create-time-grid > label[data-recognition="true"]').count(), 2);
    await cycleOrderDraft(page);
    assert.equal(await page.locator('input[name="requestedReceiveAt"]').inputValue(), '2026-11-08T15:30');
    assert.equal(await page.locator('input[name="plannedFinishAt"]').inputValue(), '2026-11-08T13:00');
    assert.equal(await page.locator('.create-time-grid > label[data-recognition="true"]').count(), 2);
  } finally { await closeTestContext(context); }
});

test('移动端字段显示补年与时刻异常，同一原文在手改、撤销和换原文后均不重放', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    const candidate = (value, issue) => ({ value, source: 'RULE', needsReview: true, evidence: [], issues: [issue] });
    model.recognitionFields = {
      requestedReceiveDate: candidate('2027-11-02', '原文未写年份，已按最近日期补为2027年。'),
      plannedHandoffAt: candidate(null, '时段与时刻冲突，请核对'),
    };
    const panel = page.locator('.recognition-panel');
    const parse = page.getByRole('button', { name: '识别并填入', exact: true });
    const enter = async text => {
      if (await panel.getAttribute('open') === null) await panel.locator('summary').click();
      await page.locator('#recognition-text').fill(text);
    };
    const original = '取货时间：11月2号上午17:00\n电话：13900000000';
    await enter(original);
    await page.evaluate(() => {
      const button = document.querySelector('.recognition-panel button.primary');
      button.click();
      button.click();
    });
    const pickup = page.locator('.create-time-grid > label').first();
    await pickup.getByText('原文未写年份，已按最近日期补为2027年。').waitFor();
    await pickup.getByText('时段与时刻冲突，请核对').waitFor();
    assert.equal(model.recognitionRequests.length, 1);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByText('AI 补充（可选）', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await fieldValue(page, 'requestedReceiveAt'), '2027-11-02');
    await page.locator('#phone').fill('13800000012');
    await enter('  ' + original + '  ');
    await parse.click();
    assert.equal(await page.locator('#phone').inputValue(), '13800000012');
    await page.getByRole('button', { name: '撤销本次填入', exact: true }).click();
    const values = () => Promise.all(['phone', 'customerName', 'requestedReceiveAt', 'plannedFinishAt'].map(name => fieldValue(page, name)));
    const undone = await values();
    await parse.click();
    assert.deepEqual(await values(), undone);

    model.recognitionFailures = 1;
    model.recognitionInvalid = 1;
    await enter('另一张合成原文');
    for (let i = 0; i < 2; i++) {
      await parse.click();
      await page.getByText(/识别暂不可用，原文和表单已保留/).waitFor();
      assert.deepEqual(await values(), undone);
    }
    await parse.click();
    await pickup.getByText('原文未写年份，已按最近日期补为2027年。').waitFor();
    await enter(original);
    await parse.click();
    assert.deepEqual(model.recognitionRequests, [original, '另一张合成原文', '另一张合成原文', '另一张合成原文']);

    await page.getByRole('link', { name: '退出下单', exact: true }).click();
    await button(page, '不保存并退出').click();
    await page.getByRole('link', { name: '新建订单', exact: true }).click();
    await enter(original);
    await parse.click();
    await pickup.getByText('原文未写年份，已按最近日期补为2027年。').waitFor();
    assert.equal(model.recognitionRequests.length, 5);
    assert.equal(model.recognitionRequests.at(-1), original);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('移动端取货优先，同日仅日期清除自动时刻，撤销恢复且相同原文不重放', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    const field = value => ({ value, source: 'RULE', needsReview: false, evidence: [], issues: [] });
    const panel = page.locator('.recognition-panel');
    const button = page.getByRole('button', { name: '识别并填入', exact: true });
    const paste = async text => {
      if (await panel.getAttribute('open') === null) await panel.locator('summary').click();
      await page.locator('#recognition-text').fill(text);
      await button.click();
    };
    model.recognitionFields = {
      requestedReceiveAt: field('2026-11-13T18:00'),
      plannedHandoffAt: field('2026-11-12T17:00'),
    };
    await paste('收货时间：2026-11-13 18:00\n取货时间：2026-11-12 17:00');
    await waitFor(async () => await fieldValue(page, 'requestedReceiveAt') === '2026-11-12T17:00');
    assert.equal(await fieldValue(page, 'plannedFinishAt'), '2026-11-12T16:00');

    const dateOnly = '取货日期：2026-11-12';
    model.recognitionFields = {
      requestedReceiveDate: field('2026-11-12'),
      requestedReceiveAt: field('2026-11-13T18:00'),
      plannedHandoffAt: field(null),
    };
    await paste(dateOnly);
    await waitFor(async () => await fieldValue(page, 'requestedReceiveAt') === '2026-11-12');
    assert.equal(await fieldValue(page, 'plannedFinishAt'), '');
    await page.getByRole('button', { name: '撤销本次填入', exact: true }).click();
    assert.equal(await fieldValue(page, 'requestedReceiveAt'), '2026-11-12T17:00');
    assert.equal(await fieldValue(page, 'plannedFinishAt'), '2026-11-12T16:00');
    await paste(dateOnly);
    assert.equal(model.recognitionRequests.length, 2);
    assert.equal(await fieldValue(page, 'requestedReceiveAt'), '2026-11-12T17:00');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('出品自动随动、手动保留、刷新恢复及恢复自动，移动端无溢出', async () => {
  const { context, page, errors } = await fixture();
  const value = field => page.locator(`input[name="${field}"]`).inputValue();
  try {
    const date = await value('requestedReceiveAt');
    await selectTime(page, 'requestedReceiveAt', 'hour', '17');
    await selectTime(page, 'requestedReceiveAt', 'minute', '30');
    assert.equal(await value('plannedFinishAt'), date + 'T16:30');
    await selectTime(page, 'plannedFinishAt', 'hour', '14');
    await selectTime(page, 'requestedReceiveAt', 'hour', '18');
    assert.equal(await value('plannedFinishAt'), date + 'T14:30');
    await cycleOrderDraft(page);
    assert.equal((await saved(page)).value.finishTimeMode, 'MANUAL');
    assert.equal(await value('plannedFinishAt'), date + 'T14:30');
    if (process.env.TIME_SCREENSHOT) await page.screenshot({ path: process.env.TIME_SCREENSHOT });
    const restore = page.getByRole('button', { name: '恢复自动计算', exact: true });
    await restore.click();
    assert.equal(await value('plannedFinishAt'), date + 'T17:30');
    assert.equal(await restore.count(), 0);
    await selectTime(page, 'requestedReceiveAt', 'hour', '19');
    assert.equal(await value('plannedFinishAt'), date + 'T18:30');
    await page.getByRole('button', { name: '清除时刻', exact: true }).click();
    assert.equal(await value('plannedFinishAt'), '');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('合法跨日出品不提醒，出品过晚时可一键修正', async () => {
  const { context, page, model, errors } = await fixture();
  const warning = page.locator('.finish-date-warning');
  try {
    const date = await page.locator('input[name="requestedReceiveAt"]').inputValue();
    await selectTime(page, 'requestedReceiveAt', 'hour', '17');
    assert.equal(await warning.count(), 0);

    await page.locator('#plannedFinishAt').click();
    await page.locator('.date-calendar [role="button"]:not([data-selected]):not([data-outside-month]):not([data-disabled])').first().click();
    const chosenFinish = await page.locator('input[name="plannedFinishAt"]').inputValue();
    if (chosenFinish.slice(0, 10) < date) assert.equal(await warning.count(), 0);
    await page.getByRole('button', { name: '恢复自动计算', exact: true }).click();
    await warning.waitFor({ state: 'detached' });

    const nextDate = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
    model.recognitionFields = { plannedFinishAt: { value: nextDate + 'T16:00', source: 'RULE', needsReview: false, evidence: [], issues: [] } };
    await page.locator('.recognition-panel summary').click();
    await page.locator('#recognition-text').fill('出品时间：' + nextDate + ' 16:00');
    await page.getByRole('button', { name: '识别并填入', exact: true }).click();
    await warning.waitFor();
    assert.match(await warning.innerText(), /至少提前 1 小时/);
    assert.equal(await page.getByRole('dialog').count(), 0);
    if (process.env.TIME_WARNING_SCREENSHOT) {
      await page.locator('.create-order-info').scrollIntoViewIfNeeded();
      await page.locator('.create-order-info').screenshot({ path: process.env.TIME_WARNING_SCREENSHOT });
    }
    await page.setViewportSize({ width: 320, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.locator('#plannedFinishAt').click();
    await page.getByRole('button', { name: '今天', exact: true }).click();
    await warning.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('历史订单编辑只展示取货和出品，保留原始差异，不改时间只提交电话', async () => {
  const { context, page, model, errors } = await fixture();
  const patches = [];
  const detail = { orderId: '00000000-0000-4000-8000-000000000001', orderNo: 'TEST-LEGACY', version: 1, status: 'CAKE_BASE', paymentStatus: 'UNPAID', currentStageCode: null,
    customer: { phone: '13800000000', customerName: '测试客户', memberPhone: null, buyerName: null },
    fulfillment: { type: 'DELIVERY', address: '测试地址', requestedReceiveDate: '2026-11-05', requestedReceiveAt: '2026-11-05T10:00:00Z',
      plannedHandoffAt: '2026-11-04T16:37:42Z', plannedFinishAt: '2026-11-04T14:00:00Z' },
    totalAmountCents: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', items: [] };
  try {
    model.extraPermissions = ['ORDER_READ', 'ORDER_BUSINESS_DETAILS_READ', 'ORDER_EDIT'];
    await context.route('**/api/employees/options?*', route => route.fulfill({ json: { success: true, data: [] } }));
    await context.route('**/api/orders/00000000-0000-4000-8000-000000000001**', route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      let data = detail;
      if (path.endsWith('/information')) { patches.push(req.postDataJSON()); detail.version++; detail.customer.phone = patches.at(-1).changes.phone; }
      else if (path.endsWith('/customer-origin')) data = null;
      else if (path.endsWith('/images')) data = [];
      else if (path.endsWith('/activities') || path.endsWith('/notes')) data = { items: [], total: 0, page: 1, size: 20 };
      return route.fulfill({ json: { success: true, data } });
    });
    await page.reload(); await page.locator('#customerName').waitFor();
    await page.goto(`${base}/#/orders/00000000-0000-4000-8000-000000000001`);
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    assert.equal(await page.locator('input[name="requestedReceiveAt"]').inputValue(), '2026-11-05T00:37');
    await page.locator('[data-control-label="配送员取货时间分钟"] .choice-trigger').click();
    const originalMinute = page.getByRole('option', { name: '37（原值）' });
    assert.equal(await originalMinute.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('input[name="plannedFinishAt"]').inputValue(), '2026-11-04T22:00');
    assert.equal(await page.locator('.information-form input[name="plannedHandoffAt"]').count(), 0);
    assert.equal(await page.getByText('历史时间不同，请核对：', { exact: false }).count(), 1);
    assert.equal(patches.length, 0);
    await page.locator('#edit-phone').fill('13900000000');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await waitFor(() => Promise.resolve(patches.length === 1));
    assert.deepEqual(patches[0], { expectedVersion: 1, changes: { phone: '13900000000' } });
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});
test('客户扫码响应丢失后用原请求重试，员工确认时暂存并核对重复单', async () => {
  const { context, page, model, errors } = await fixture();
  const attempts = [];
  let savedReview;
  try {
    await context.route('**/api/public/order-entries/test**', route => {
      const request = route.request();
      if (request.method() === 'POST') {
        attempts.push({ key: request.headers()['idempotency-key'], content: request.postDataJSON() });
        if (attempts.length === 1) return route.abort('failed');
        return route.fulfill({ status: 201, json: { success: true, data: { submissionId: '20000000-0000-4000-8000-000000000011', submissionNo: 'F20000000-0000-4000-8000-000000000011' } } });
      }
      return route.fulfill({ json: { success: true, data: { ownerName: '测试客服' } } });
    });
    await page.goto(`${base}/#/fill/test`);
    await page.locator('#phone').fill('13800000000'); await page.locator('#address').fill('测试地址');
    await page.locator('#requestedReceiveAt').click(); await page.getByRole('button', { name: '今天', exact: true }).click();
    await selectTime(page, 'requestedReceiveAt', 'hour', '17'); await selectTime(page, 'requestedReceiveAt', 'minute', '30');
    await page.locator('[id="items.0.size"]').fill(' 6+8寸双层 ');
    assert.equal(await page.locator('input[name="plannedHandoffAt"], input[name="plannedFinishAt"]').count(), 0);
    await page.getByRole('button', { name: '提交预订', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '原提交结果仍待确认，输入已保留' }).waitFor();
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].content.items[0].attributes.size, '6+8寸双层');
    assert.equal(await page.getByLabel('联系电话').inputValue(), '13800000000');
    assert.equal(await page.getByLabel('联系电话').isDisabled(), true);
    await page.getByRole('button', { name: '重试提交', exact: true }).click();
    await page.getByRole('heading', { name: '已提交，待客服确认' }).waitFor();
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts[1], attempts[0]);
    const posted = attempts[0].content;
    assert.ok(posted.requestedReceiveAt); assert.equal('plannedFinishAt' in posted, false);
    model.extraPermissions = ['CUSTOMER_SUBMISSION_PROCESS', 'ORDER_BUSINESS_DETAILS_READ'];
    const submission = { id: '00000000-0000-4000-8000-000000000002', original: posted, reviewed: null, status: 'PENDING', ownerId: '00000000-0000-4000-8000-000000000004', ownerName: '测试客服', version: 0, createdAt: new Date().toISOString(), orderId: null };
    const duplicate = { kind: 'ORDER', id: '00000000-0000-4000-8000-000000000003', phone: '13800000000',
      requestedReceiveAt: posted.requestedReceiveAt, orderNo: 'DUP-1', status: 'WAITING_DELIVERY', items: [], requiresAcknowledgement: true };
    const duplicates = [{ ...duplicate, fulfillmentType: 'DELIVERY' },
      { ...duplicate, id: '00000000-0000-4000-8000-000000000006', orderNo: 'DUP-2', fulfillmentType: 'PICKUP' },
      { ...duplicate, id: '00000000-0000-4000-8000-000000000007', orderNo: 'DUP-3' }];
    const details = () => ({ submission, duplicates: submission.reviewed && submission.status === 'PENDING' ? duplicates : [],
      activities: [], duplicateCheckToken: 'test' });
    let confirmAttempts = 0;
    const submissionPath = '**/api/customer-submissions/00000000-0000-4000-8000-000000000002';
    await context.route(submissionPath, route => {
      if (route.request().method() === 'PATCH') {
        savedReview = route.request().postDataJSON().review; submission.reviewed = savedReview; submission.version++;
      }
      return route.fulfill({ json: { success: true, data: details() } });
    });
    await context.route(submissionPath + '/confirm', route => {
      assert.deepEqual(route.request().postDataJSON(), { expectedVersion: 1, duplicateCheckToken: 'test', attributionV2: true });
      confirmAttempts++;
      submission.status = 'CONFIRMED'; submission.version++; submission.orderId = '00000000-0000-4000-8000-000000000005';
      return route.abort('failed');
    });
    await context.route('**/api/employees/options?*', route => route.fulfill({ json: { success: true, data: [
      { accountId: '00000000-0000-4000-8000-000000000004', nickname: '测试店员', employeeNumber: 'TEST' },
    ] } }));
    await page.goto(`${base}/#/customer-submissions/00000000-0000-4000-8000-000000000002`); await page.reload();
    await page.locator('#plannedFinishAt').waitFor();
    const value = await page.locator('input[name="plannedFinishAt"]').inputValue(); assert.ok(value.endsWith('T16:30'), value);
    assert.equal(await page.locator('input[name="plannedHandoffAt"]').count(), 0);
    await page.locator('#totalAmount').fill('150');
    await page.getByRole('button', { name: /跟随确认员工（当前：alice）.*业绩归属员工/ }).click();
    await page.getByRole('option', { name: '测试店员 · TEST', exact: true }).click();
    await page.getByRole('button', { name: /测试店员.*业绩归属员工/ }).click();
    await page.getByRole('option', { name: '跟随确认员工（当前：alice）', exact: true }).click();
    const confirm = page.getByRole('button', { name: '确认接单', exact: true });
    await confirm.click();
    await page.getByText('已暂存。请核实疑似重复单后继续接单。').waitFor();
    const duplicateList = page.locator('.duplicate-records');
    assert.equal(await duplicateList.getByText('待配送', { exact: true }).getAttribute('data-order-tone'), 'delivery');
    assert.equal(await duplicateList.getByText('待自提', { exact: true }).getAttribute('data-order-tone'), 'handoff');
    assert.equal(await duplicateList.getByText('待交接', { exact: true }).getAttribute('data-order-tone'), null);
    assert.equal(confirmAttempts, 0);
    assert.equal(savedReview.creditedEmployeeId, null);
    assert.equal(savedReview.attributionMode, 'CONFIRMER');
    assert.equal(savedReview.plannedHandoffAt, savedReview.content.requestedReceiveAt);
    assert.equal(Date.parse(savedReview.plannedHandoffAt) - Date.parse(savedReview.plannedFinishAt), 3600000);
    await page.getByRole('checkbox', { name: /已核实，这是独立订单/ }).check();
    await confirm.click();
    await page.getByRole('link', { name: '查看正式订单' }).waitFor();
    assert.equal(confirmAttempts, 1);
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});


test('放弃待确认记录就地确认，删除失败可见且重试闭环，不调用系统确认框', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.locator('#customerName').fill('保留客户');
    await complete(page); model.loseResponse = true;
    await button(page, '创建订单').click(); await button(page, '重试提交').waitFor();
    const original = await pending(page);
    await page.reload();
    const modal = page.locator('.draft-toolbar, .draft-discard-confirmation');
    await page.getByText('已恢复上次填写', { exact: true }).waitFor();
    await page.evaluate(() => { window.confirm = () => { throw new Error('unexpected native confirm'); }; });
    await modal.getByRole('button', { name: '放弃待确认记录' }).click();
    assert.equal(await modal.getByRole('button', { name: '返回', exact: true }).evaluate(el => el === document.activeElement), true);
    await modal.getByRole('button', { name: '返回', exact: true }).click();
    assert.equal((await pending(page)).requestId, original.requestId);
    await modal.getByRole('button', { name: '放弃待确认记录' }).click();
    await page.evaluate(() => {
      window.originalDelete = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        if (this.transaction.db.name === 'wuhou-create-drafts') throw new DOMException('denied', 'InvalidStateError');
        return window.originalDelete.call(this, key);
      };
    });
    await modal.getByRole('button', { name: '确认放弃', exact: true }).click();
    await modal.getByRole('alert').filter({ hasText: '草稿未能删除' }).waitFor();
    assert.equal((await pending(page)).requestId, original.requestId);
    assert.equal(await page.locator('#customerName').inputValue(), '保留客户');
    await page.evaluate(() => { IDBObjectStore.prototype.delete = window.originalDelete; });
    await modal.getByRole('button', { name: '重试删除' }).click();
    await waitFor(async () => await pending(page) === null);
    assert.equal(await page.locator('#customerName').inputValue(), '');
    assert.equal(await page.locator('dialog[open]').count(), 0);
  } finally { await closeTestContext(context); }
});

test('恢复确认期间其他标签页更新，禁止删除新版本', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page); model.loseResponse = true;
    await button(page, '创建订单').click(); await button(page, '重试提交').waitFor();
    await page.reload();
    const modal = page.locator('.draft-toolbar, .draft-discard-confirmation');
    await modal.getByRole('button', { name: '放弃待确认记录' }).click();
    const peer = await context.newPage();
    await peer.goto(`${base}/#/orders/new`);
    await button(peer, '放弃待确认记录').click();
    await button(peer, '确认放弃').click();
    await complete(peer);
    await peer.locator('#customerName').fill('其他标签页');
    model.loseResponse = true;
    await button(peer, '创建订单').click();
    await button(peer, '重试提交').waitFor();
    await button(page, '确认放弃').click();
    await modal.getByRole('alert').filter({ hasText: '草稿未能删除' }).waitFor();
    assert.equal((await pending(page)).value.customerName, '其他标签页');
  } finally { await closeTestContext(context); }
});

test('建单协议过期时提示刷新，原提交可用同键恢复', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    model.protocolOutdated = true;
    await button(page, '创建订单').click();
    await page.getByText('录单页面需要更新。原提交已保留，请刷新后继续核对。').waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    assert.equal(model.orders.size, 0);

    model.protocolOutdated = false;
    await page.reload();
    await button(page, '重试提交').click();
    await page.waitForURL('**/#/?date=*');
    assert.equal(model.requests.length, 2);
    assert.deepEqual(model.requests[1], model.requests[0]);
    assert.equal(model.orders.size, 1);
  } finally { await closeTestContext(context); }
});

for (const initialReadFails of [false, true]) test(`旧单${initialReadFails ? '首次读取失败' : '迁移中止'}后仍显示原单，同页重试沿用幂等键`, async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page);
    model.loseResponse = true;
    await button(page, '创建订单').click();
    await button(page, '重试提交').waitFor();
    await movePendingOrderDraftToLegacy(page);
    await page.addInitScript(initialReadFails => {
      const get = IDBObjectStore.prototype.get;
      let failedRead = false;
      IDBObjectStore.prototype.get = function (key) {
        if (initialReadFails && key === 'order-pending:alice' && !failedRead) {
          failedRead = true;
          throw new DOMException('pending read failed', 'InvalidStateError');
        }
        return get.call(this, key);
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        const request = put.call(this, value, key);
        if (key === 'order-pending:alice' && !window.allowMigrationWrites)
          request.addEventListener('success', () => this.transaction.abort(), { once: true });
        return request;
      };
    }, initialReadFails);
    await page.reload();
    await page.locator('#phone').waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    await page.getByText(/旧待确认记录暂未迁移/).waitFor();
    await button(page, '重试提交').click();
    await page.getByText('本机提交记录保存失败，请检查浏览器存储后重试。', { exact: true }).waitFor();
    assert.equal(model.requests.length, 1);
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');

    await page.evaluate(() => { window.allowMigrationWrites = true; });
    await button(page, '重试提交').click();
    await page.waitForURL('**/#/?date=*');
    assert.equal(model.requests.length, 2);
    assert.deepEqual(model.requests[1], model.requests[0]);
    assert.equal(model.orders.size, 1);
  } finally { await closeTestContext(context); }
});

test('旧待确认记录迁移后，旧副本清理失败可以重试且清理成功后不会复活', async () => {
  const { context, page, model } = await fixture();
  try {
    await complete(page); model.loseResponse = true;
    await button(page, '创建订单').click();
    await button(page, '重试提交').waitFor();
    await movePendingOrderDraftToLegacy(page);
    await page.addInitScript(() => {
      window.originalRemove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (key) {
        if (key === 'wuhou:order-draft:v1:alice') throw new DOMException('denied', 'SecurityError');
        return window.originalRemove.call(this, key);
      };
    });
    await page.reload();
    await button(page, '重试提交').waitFor();
    await button(page, '放弃待确认记录').click();
    await button(page, '确认放弃').click();
    await page.getByRole('alert').filter({ hasText: '草稿未能删除' }).waitFor();
    assert.equal((await pending(page)).requestId, model.requests[0].id);
    await page.evaluate(() => { Storage.prototype.removeItem = window.originalRemove; });
    await button(page, '重试删除').click();
    await waitFor(async () => await pending(page) === null);
    await page.reload();
    await page.locator('#customerName').waitFor();
    assert.equal(await button(page, '重试提交').count(), 0);
    assert.equal(model.requests.length, 1);
  } finally { await closeTestContext(context); }
});

test('已创建及结果未知草稿放弃仅清本机，关闭重入不沿用确认状态', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.locator('#customerName').fill('待核对');
    await saveOrderDraftAndExit(page);
    const initial = await saved(page);
    const request = { customer: { phone: '13800000000', customerName: null, memberPhone: null, buyerName: null }, fulfillment: { type: 'PICKUP', requestedReceiveDate: initial.value.requestedReceiveDate, address: null, plannedHandoffAt: null, plannedFinishAt: null }, totalAmountCents: null, items: [{ name: '蛋糕', productType: 'CAKE', quantity: 1, unitPriceCents: null, memberPriceCents: null, attributes: {} }] };
    for (const extra of [{ pending: request }, { createdOrderId: '10000000-0000-4000-8000-000000000001' }]) {
      await page.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), { key, record: { ...initial, ...extra } });
      await page.goto(`${base}/#/orders/new`); await page.reload();
      const modal = page.locator('.draft-toolbar, .draft-discard-confirmation');
      await modal.getByRole('button', { name: '放弃待确认记录' }).click();
      await modal.getByText('删除本机草稿不会撤销订单', { exact: false }).waitFor();
      await page.getByRole('link', { name: '日历工作台', exact: true }).click();
      await page.getByRole('link', { name: '新建订单', exact: true }).click();
      await modal.getByRole('button', { name: '放弃待确认记录' }).waitFor();
      assert.equal(await modal.getByRole('button', { name: '确认放弃', exact: true }).count(), 0);
      await modal.getByRole('button', { name: '放弃待确认记录' }).click();
      await modal.getByRole('button', { name: '确认放弃', exact: true }).click();
      await waitFor(async () => await pending(page) === null);
      await button(page, '重新填写').click();
      await page.locator('#customerName').waitFor();
      assert.equal(model.requests.length, 0);
    }
  } finally { await closeTestContext(context); }
});



test('另起新单后退出不保存，仍可恢复原来的订单草稿', async () => {
  const { context, page, errors } = await fixture();
  const button = name => page.getByRole('button', { name, exact: true });
  const calendar = page.getByRole('link', { name: '日历工作台', exact: true });
  const start = () => page.getByRole('link', { name: '新建订单', exact: true }).click();
  const name = page.locator('#customerName');
  try {
    await name.fill('应保留的草稿');
    await calendar.click();
    const exit = page.getByRole('dialog', { name: '保存草稿？', exact: true });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const box = await exit.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width);
      for (const choice of await exit.getByRole('button').all()) {
        const bounds = await choice.boundingBox();
        assert.ok(bounds.x >= box.x && bounds.x + bounds.width <= box.x + box.width && bounds.height >= 44);
      }
      if (process.env.DRAFT_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.DRAFT_SCREENSHOT_DIR}/order-draft-exit-${width}.png` });
    }
    await button('保存草稿并退出').click();
    await start(); await button('重新填写').click();
    assert.equal(await name.inputValue(), '');
    await name.fill('放弃的新输入');
    await page.goBack();
    await button('继续填写').click();
    await page.waitForURL('**/#/orders/new');
    assert.equal(await name.inputValue(), '放弃的新输入');
    await page.goBack();
    await button('不保存并退出').click();
    await start(); await button('继续填写').click();
    assert.equal(await name.inputValue(), '应保留的草稿');
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});
