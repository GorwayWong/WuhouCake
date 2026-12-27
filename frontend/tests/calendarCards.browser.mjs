import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createRequire } from 'node:module';
import { calendarDays, createOrderFixture, orderId, workbenchCards } from './orderBrowserFixture.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });

test('日期首单按实际取货时刻和订单号决定，待定排最后', () => {
  const row = (orderNo, plannedHandoffAt) => ({ orderId: orderNo, orderNo, plannedHandoffAt, calendarDate: '2026-11-20' });
  const rows = [row('00', null), row('01', '2026-11-20T01:00:00.000500Z'),
    row('03', '2026-11-20T09:00:00.000400+08:00'), row('02', '2026-11-20T01:00:00.000400Z')];
  assert.equal(calendarDays(rows)[0].firstOrderId, '02');
});

test('月历收到首单删除通知后即使刷新失败也隐藏旧预览，恢复后显示下一单', async () => {
  const { context, page } = await createOrderFixture(browser, base);
  const date = '2026-11-20';
  const day = { calendarDate: date, firstOrderId: orderId, orderCount: 2, unfinishedCount: 1,
    firstItemName: '旧首单蛋糕', customerPhoneLast4: '0123' };
  const other = { ...day, calendarDate: '2026-11-21', firstOrderId: crypto.randomUUID(), firstItemName: '次日蛋糕' };
  let phase = 'before', release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await context.route('**/api/orders/calendar/days?**', route => {
      if (phase === 'offline') return route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
      const current = phase === 'before' ? day : { ...day, firstOrderId: crypto.randomUUID(),
        orderCount: 1, unfinishedCount: 0, firstItemName: '新首单蛋糕', customerPhoneLast4: '4567' };
      return route.fulfill({ json: { success: true, data: [current, other] } });
    });
    await context.route('**/api/orders/stream', async route => {
      await gate;
      return route.fulfill({ contentType: 'text/event-stream', body: 'event: order.changed\ndata: '
        + JSON.stringify({ orderId, changeType: 'ORDER_DELETED', version: 4 }) + '\n\n' });
    });
    await page.goto(base + '/#/?date=' + date + '&view=month&month=2026-11');
    const cell = page.locator('.date-block').filter({ hasText: '旧首单蛋糕' });
    await cell.waitFor();
    phase = 'offline';
    release();
    await page.getByText('摘要待刷新', { exact: true }).waitFor();
    await page.getByText('刷新失败，当前显示上次数据。', { exact: true }).waitFor();
    const selected = page.locator('.date-block.selected');
    assert.doesNotMatch(await selected.innerText(), /旧首单蛋糕|0123/);
    assert.ok(await page.getByText('次日蛋糕', { exact: true }).isVisible());
    phase = 'after';
    await page.locator('.calendar-panel').getByRole('button', { name: /重试/ }).click();
    await selected.getByText('新首单蛋糕', { exact: true }).waitFor();
    assert.match(await selected.innerText(), /4567/);
  } finally { release(); await context.close(); }
});

test('日历、订单详情、付款明细及查询明细使用相同的交接状态和颜色', async () => {
  const { context, page, model } = await createOrderFixture(browser, base);
  const date = '2026-11-20';
  const states = [
    ['WAITING_DELIVERY', 'DELIVERY', '待配送'], ['WAITING_DELIVERY', 'PICKUP', '待自提'],
    ['COMPLETED', 'DELIVERY', '已送达'], ['COMPLETED', 'PICKUP', '已自提'],
  ];
  const rows = states.map(([status, fulfillmentType, name], index) => ({
    orderId: `10000000-0000-4000-8000-00000000000${index}`, orderNo: String(index),
    status, fulfillmentType, paymentStatus: 'UNPAID', calendarDate: date, items: [{ name, quantity: 1 }],
  }));
  const readColors = badge => badge.evaluate(element => {
    const style = getComputedStyle(element);
    const colors = [style.color, style.backgroundColor];
    const luminance = value => value.match(/\d+/g).slice(0, 3).map(Number).reduce((result, channel, i) => {
      const scaled = channel / 255;
      return result + [0.2126, 0.7152, 0.0722][i] * (scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4);
    }, 0);
    const brightness = colors.map(luminance).sort((a, b) => a - b);
    return { colors, contrast: (brightness[1] + 0.05) / (brightness[0] + 0.05) };
  });
  try {
    model.permissions.push('ORDER_MANAGEMENT_READ');
    await context.route(`**/api/orders/${orderId}/customer-origin`, route => route.fulfill({ json: { success: true, data: null } }));
    await context.route('**/api/orders/workbench/cards?**', route =>
      route.fulfill({ json: { success: true, data: workbenchCards(route.request(), rows) } }));
    const colors = new Map();
    await page.goto(`${base}/#/?date=${date}`);
    await page.reload();
    for (const [, , label] of states) {
      await page.locator('[data-control-label="订单状态"] .choice-trigger').click();
      await page.getByRole('option', { name: label, exact: true }).click();
      const badge = page.locator('.order-summary-card:visible .badges').getByText(label, { exact: true });
      await badge.waitFor();
      const sample = await readColors(badge);
      assert.ok(sample.contrast >= 4.5);
      colors.set(label, sample.colors);
      assert.equal(await page.locator('.order-summary-card').count(), 1);
      assert.match(await page.locator('.timeline-partition-toggle').innerText(), /1 单/);
    }
    assert.notDeepEqual(colors.get('待配送'), colors.get('待自提'));
    assert.deepEqual(colors.get('已送达'), colors.get('已自提'));

    const target = rows[1];
    model.order = { ...target, orderId, version: 1, fulfillment: { type: target.fulfillmentType, requestedReceiveDate: date },
      items: [{ ...target.items[0], itemId: crypto.randomUUID(), attributes: {}, recentNotes: [] }] };
    await page.goto(`${base}/#/orders/${orderId}`);
    assert.deepEqual((await readColors(page.locator('.page-heading .badge').getByText('待自提', { exact: true }))).colors, colors.get('待自提'));
    assert.equal(await page.locator('[aria-current="step"] .progress-label').textContent(), '待自提');

    await context.route('**/api/orders/workbench/payment-orders?**', route => route.fulfill({ json: { success: true,
      data: { page: 1, total: rows.length, orders: rows.map(row => ({ ...row, amountCents: null })) } } }));
    await page.goto(`${base}/#/payment-orders?date=${date}&kind=SHIPPING_UNPAID`);
    for (const [label, expected] of colors) {
      assert.deepEqual((await readColors(page.getByRole('table').getByText(label, { exact: true }))).colors, expected);
    }

    const extraStates = ['CAKE_BASE', 'LAYER', 'FROSTING', 'DECORATING', 'CANCELLED', 'FUTURE_STATE', 'CAKE_BASE'];
    const reportRows = [...rows, ...extraStates.map((status, index) => ({ ...rows[0], status, orderNo: `extra-${index}`,
      orderId: crypto.randomUUID(), paymentStatus: 'PAID', deleted: index === 6 }))];
    await context.route('**/api/admin/orders?**', route => route.fulfill({ json: { success: true,
      data: { page: 1, size: 20, totals: { orderCount: reportRows.length, totalAmountCents: '0', paidAmountCents: '0', unpaidAmountCents: '0' },
        items: reportRows.map(row => ({ ...row, receiveDate: date, totalAmountCents: null, productTypes: ['CAKE'] })), sizes: [], employees: [] } } }));
    await page.goto(`${base}/#/admin/orders`);
    for (const [label, expected] of colors) {
      assert.deepEqual((await readColors(page.locator('.state-badge:visible').getByText(label, { exact: true }))).colors, expected);
    }
    const fabrication = new Set();
    for (const label of ['出胚', '夹层', '抹面', '装饰', '已取消', '状态待更新', '已删除', '已付款', '未付款']) {
      const sample = await readColors(page.locator('.state-badge:visible').getByText(label, { exact: true }).first());
      assert.ok(sample.contrast >= 4.5, label);
      if (['出胚', '夹层', '抹面', '装饰'].includes(label)) fabrication.add(sample.colors.join('|'));
    }
    assert.equal(fabrication.size, 4);
  } finally { await context.close(); }
});

test('前台卡片精简、时间两列、创建高亮、筛选与详情往返，以及制作岗位原展示', async () => {
  const { context, page, model, complete, errors } = await createOrderFixture(browser, base);
  const extra = [];
  const pending = () => model.order ? [{ ...model.order, calendarDate: model.order.fulfillment.requestedReceiveDate,
    plannedHandoffAt: model.order.fulfillment.plannedHandoffAt, requestedReceiveAt: model.order.fulfillment.requestedReceiveAt,
    plannedFinishAt: model.order.fulfillment.plannedFinishAt, fulfillmentType: model.order.fulfillment.type }, ...extra] : [];
  try {
    await context.route('**/api/orders/calendar/days?**', route => route.fulfill({ json: { success: true, data: calendarDays(pending().map(order => ({ ...order, customerPhoneLast4: '0000' }))) } }));
    await context.route('**/api/orders/workbench/cards?**', route => route.fulfill({ json: { success: true, data: workbenchCards(route.request(), pending()) } }));
    await context.route(`**/api/orders/${orderId}/customer-origin`, route => route.fulfill({ json: { success: true, data: null } }));
    await page.evaluate(() => {
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        const request = remove.call(this, key);
        if (key === 'order-pending:alice') {
          const tx = this.transaction;
          const complete = tx.oncomplete;
          tx.oncomplete = event => { window.finishDraftCleanup = () => complete.call(tx, event); };
        }
        return request;
      };
      const scroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) {
        if (this.classList.contains('is-new-order')) window.scrolledToNewOrder = this.dataset.orderId;
        return scroll.call(this, options);
      };
    });
    await complete(); await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.waitForFunction(() => typeof window.finishDraftCleanup === 'function');
    assert.ok(page.url().endsWith('#/orders/new'));
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.finishDraftCleanup();
    });
    await page.locator('.is-new-order .created-order-badge').waitFor();
    assert.equal(await page.locator('.is-new-order .created-order-badge').innerText(), '刚刚创建');
    const date = model.order.fulfillment.requestedReceiveDate;
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('date'), date);
    assert.equal(await page.evaluate(() => window.scrolledToNewOrder), orderId);
    const prior = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const cake = model.order.items[0];
    cake.name = '草莓芒果生日蛋糕'.repeat(8);
    model.order.items.push({ ...cake, itemId: '20000000-0000-4000-8000-000000000002', name: '小饼干', quantity: 6 });
    model.order.fulfillment.plannedHandoffAt = date + 'T23:45:00+08:00';
    model.order.fulfillment.requestedReceiveAt = date + 'T21:00:00+08:00';
    model.order.fulfillment.plannedFinishAt = prior + 'T23:15:00+08:00';
    model.order.latestNote = { id: 1, content: '请提前联系取货', itemId: null, actorNameSnapshot: '测试员工', createdAt: date + 'T08:00:00Z' };
    extra.push({ ...pending()[0], orderId: '30000000-0000-4000-8000-000000000003', orderNo: 'TEST-PENDING', items: [{ ...cake, name: '野餐盒' }],
      status: 'LAYER', paymentStatus: 'PAID', plannedHandoffAt: null, requestedReceiveAt: null, plannedFinishAt: null, latestNote: null });
    extra.push({ ...pending()[0], orderId: '40000000-0000-4000-8000-000000000004', orderNo: 'TEST-COMPLETED', items: [{ ...cake, name: '历史已完成订单' }],
      status: 'COMPLETED', plannedHandoffAt: null, requestedReceiveAt: date + 'T09:10:00+08:00', plannedFinishAt: date + 'T08:00:00+08:00', latestNote: null });
    await page.reload();
    const main = page.locator(`[data-order-id="${orderId}"]`), unspecified = page.locator('[data-order-id="30000000-0000-4000-8000-000000000003"]');
    await main.locator('.front-card-times').waitFor();
    const removedCopy = /按取货日期显示订单|取货时段|准确时间见订单卡片/;
    assert.doesNotMatch(await page.locator('#week-day-orders').innerText(), removedCopy);
    assert.equal(await main.locator('h3').innerText(), cake.name + ' · 另有 1 项');
    assert.equal(await main.locator('.order-summary-caption > span').count(), 0);
    assert.equal(await main.locator('.order-summary-meta').count(), 0);
    assert.equal(await main.locator('.order-summary-number').count(), 0);
    assert.equal(await main.locator('.order-summary-heading .order-summary-phone').innerText(), '13800000000');
    assert.equal((await main.innerText()).includes('TEST-IMAGE'), false);
    assert.equal(await main.locator('.front-card-times dd').nth(0).innerText(), '23:45');
    assert.equal(await main.locator('.front-card-times dd').nth(1).innerText(), '前一天 23:15');
    assert.equal(await main.locator('.order-summary-note-preview').innerText(), '备注：请提前联系取货');
    assert.equal(await main.locator('.badges').getByText('出胚', { exact: true }).count(), 1);
    assert.equal(await main.locator('.badges').getByText('未付款', { exact: true }).count(), 1);
    assert.equal(await unspecified.locator('h3').innerText(), '野餐盒');
    assert.equal(await unspecified.locator('.front-card-times dd').nth(0).innerText(), '待定');
    assert.equal(await unspecified.locator('.front-card-times dd').nth(1).innerText(), '待定');
    assert.equal(await main.locator('xpath=ancestor::section[contains(@class,"timeline-group")]').getAttribute('aria-label'), date + ' 取货时段 23:30 至次日 00:00');
    assert.equal(await page.locator('.order-partition').filter({ hasText: '已交接' }).locator('.timeline-partition-toggle').getAttribute('aria-expanded'), 'false');
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      const positions = await main.locator('.front-card-times > div').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })));
      assert.equal(positions[0].y, positions[1].y); assert.ok(positions[1].x > positions[0].x);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await main.scrollIntoViewIfNeeded(); await page.screenshot({ path: `/private/tmp/wuhou-calendar-cards-${width}.png`, fullPage: true });
    }
    await page.getByRole('button', { name: '展开本月日历' }).click();
    await page.getByRole('region', { name: '月历', exact: true }).getByRole('button', { name: new RegExp(`^${date}`) }).click();
    await main.waitFor();
    const monthOrders = page.getByRole('region', { name: `${date} 当日订单`, exact: true });
    assert.doesNotMatch(await monthOrders.innerText(), removedCopy);
    assert.equal(await monthOrders.getByRole('region', { name: `${date} 取货时段 23:30 至次日 00:00`, exact: true }).locator('.order-summary-card').count(), 1);
    await page.getByRole('button', { name: '切换周历工作台' }).click();
    await main.waitFor();
    await page.locator('[data-control-label="订单状态"] .choice-trigger').click(); await page.getByRole('option', { name: '出胚', exact: true }).click();
    await page.locator('[data-control-label="付款状态"] .choice-trigger').click();
    const filtered = page.waitForResponse(response => {
      const { pathname, searchParams } = new URL(response.url());
      return pathname === '/api/orders/workbench/cards' && searchParams.get('date') === date
        && searchParams.get('status') === 'CAKE_BASE' && searchParams.get('paymentStatus') === 'UNPAID';
    });
    await page.getByRole('option', { name: '未付款', exact: true }).click();
    assert.ok((await filtered).ok());
    await main.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.order-summary-card:visible').count(), 1);
    const calendarUrl = page.url();
    await main.click(); await page.locator('.front-order-information').waitFor();
    await page.getByRole('link', { name: '日历工作台', exact: true }).click();
    await main.waitFor(); assert.equal(page.url(), calendarUrl);
    assert.equal(await page.locator('.order-summary-card:visible').count(), 1);
    assert.match(await page.locator('[data-control-label="订单状态"] .choice-trigger').innerText(), /出胚/);
    assert.match(await page.locator('[data-control-label="付款状态"] .choice-trigger').innerText(), /未付款/);
    await page.getByRole('button', { name: '清除筛选', exact: true }).click();
    await page.locator('.order-partition').filter({ hasText: '已交接' }).locator('.timeline-partition-toggle').click();
    const completed = page.locator('[data-order-id="40000000-0000-4000-8000-000000000004"]'); await completed.waitFor();
    assert.equal(await completed.locator('.front-card-times dd').nth(0).innerText(), '09:10');
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_AMOUNT_READ');
    await page.reload(); await main.locator('.front-card-times').waitFor();
    assert.equal(await main.locator('.badges .badge').count(), 1);
    assert.equal(await page.locator('[data-control-label="付款状态"]').count(), 0);
    model.permissions = ['ORDER_READ', 'ORDER_PHONE_READ', 'ORDER_PRODUCTION_UPDATE'];
    await page.reload(); await main.locator('.production-thumbnail').waitFor();
    assert.equal(await main.locator('.front-card-times').count(), 0);
    assert.match(await main.locator('.order-summary-caption > span').innerText(), /2 项 · 7 件/);
    assert.equal(await main.locator('.order-summary-phone').innerText(), '13800000000');
    assert.equal(await main.locator('.order-summary-receive-time').count(), 0);
    assert.equal(await main.locator('.production-card-specifications').count(), 1);
    assert.match(await main.locator('.order-summary-number').innerText(), /TEST-IMAGE/);
    assert.equal(await main.locator('xpath=ancestor::section[contains(@class,"timeline-group")]').getAttribute('aria-label'), prior + ' 出品时间 23:15');
    model.permissions = ['ORDER_READ'];
    await page.reload(); await main.locator('.production-thumbnail').waitFor();
    assert.equal(await main.locator('.order-summary-phone').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('高峰日滚动加载，失败可重试且首批卡片和全日数量仍可用', async () => {
  const { context, page, errors } = await createOrderFixture(browser, base);
  const date = '2026-11-05';
  const rows = Array.from({ length: 52 }, (_, i) => ({
    orderId: crypto.randomUUID(), orderNo: String(i).padStart(4, '0'), calendarDate: date,
    status: 'CAKE_BASE', paymentStatus: 'UNPAID', fulfillmentType: 'PICKUP',
    plannedHandoffAt: date + 'T16:00:00+08:00', plannedFinishAt: null,
    items: [{ itemId: crypto.randomUUID(), name: '订单商品 ' + i, productType: 'CAKE', quantity: 1, attributes: {} }],
  }));
  let attempts = 0;
  try {
    await context.route('**/api/orders/workbench/cards?**', route => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor');
      if (cursor && ++attempts === 1) return route.fulfill({ status: 400, json: { success: false, code: 'VALIDATION_FAILED' } });
      return route.fulfill({ json: { success: true, data: workbenchCards(route.request(),
        cursor ? rows.slice(50) : rows.slice(0, 50), { counts: rows, nextCursor: cursor ? null : 'page-2' }) } });
    });
    await page.goto(base + '/#/?date=' + date);
    const more = page.getByRole('button', { name: '加载更多', exact: true });
    await more.waitFor();
    assert.equal(await page.locator('.order-summary-card').count(), 50);
    assert.equal(await page.locator('.calendar-workbench > .section-heading h2 span').innerText(), '52');
    assert.match(await page.locator('.timeline-partition-toggle').innerText(), /待处理 52 单/);
    assert.equal(attempts, 0);
    await more.scrollIntoViewIfNeeded();
    const retry = page.getByRole('button', { name: '重试加载更多' });
    await retry.waitFor();
    assert.equal(await page.locator('.order-summary-card').count(), 50);
    await retry.click();
    await page.getByRole('heading', { name: '订单商品 51', exact: true }).waitFor();
    assert.equal(await page.locator('.order-summary-card').count(), 52);
    assert.equal(attempts, 2);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const scenario of ['第二行核款', '末页核款', '未填写金额', '只读账号']) {
  test('手机未付款明细入口：' + scenario, async () => {
    const { context, page, model } = await createOrderFixture(browser, base);
    const date = '2026-11-20';
    const lastPage = scenario === '末页核款';
    const missingAmount = scenario === '未填写金额';
    const readOnly = scenario === '只读账号';
    const amount = missingAmount ? null : 8800;
    const target = { orderId, orderNo: 'TEST-088', calendarDate: date, paymentStatus: 'UNPAID', status: 'CAKE_BASE',
      amountCents: amount === null ? null : String(amount) };
    const others = Array.from({ length: lastPage ? 10 : 1 }, (_, i) => ({ ...target, orderId: crypto.randomUUID(), orderNo: 'OTHER-' + i }));
    try {
      model.permissions = ['ORDER_READ', 'ORDER_AMOUNT_READ', 'ORDER_BUSINESS_DETAILS_READ', ...(readOnly ? [] : ['ORDER_PAYMENT_UPDATE'])];
      model.order = { ...target, totalAmountCents: amount, version: 1, fulfillment: { type: 'PICKUP', requestedReceiveDate: date },
        items: [{ itemId: crypto.randomUUID(), name: '核款蛋糕', productType: 'CAKE', quantity: 1, attributes: {}, recentNotes: [] }] };
      await context.route('**/api/orders/workbench/payment-orders?**', route => {
        const rows = model.order.paymentStatus === 'UNPAID' ? [...others, target] : others;
        const requested = Number(new URL(route.request().url()).searchParams.get('page'));
        const current = Math.min(requested, Math.ceil(rows.length / 10));
        return route.fulfill({ json: { success: true, data: { page: current, total: rows.length, orders: rows.slice((current - 1) * 10, current * 10) } } });
      });
      const writes = [];
      await context.route(`**/api/orders/${orderId}/payment-status`, route => {
        const body = route.request().postDataJSON();
        writes.push(body);
        Object.assign(model.order, { paymentStatus: body.paymentStatus, paymentMethods: body.paymentMethods, version: 2 });
        return route.fulfill({ json: { success: true, data: model.order } });
      });
      await page.goto(`${base}/#/payment-orders?date=${date}&kind=SHIPPING_UNPAID&page=${lastPage ? 2 : 1}`);
      await page.reload();
      const link = page.getByRole('link', { name: '未付款，查看订单 TEST-088', exact: true });
      await link.scrollIntoViewIfNeeded();
      assert.ok(await page.locator('.table-scroll').evaluate(el => el.scrollLeft > 0));
      await link.click();
      await page.getByText('核款蛋糕', { exact: true }).first().waitFor();
      assert.deepEqual(writes, []);
      const confirm = page.getByRole('button', { name: '确认已付款', exact: true });
      if (readOnly) {
        assert.equal(await confirm.count(), 0);
      } else if (missingAmount) {
        await page.getByText('请填写订单金额后再登记付款。').waitFor();
        assert.ok(await confirm.isDisabled());
      } else {
        await page.getByRole('checkbox', { name: '现金', exact: true }).click();
        await confirm.click();
        await page.locator('.payment-panel').getByText('已付款', { exact: true }).waitFor();
        assert.deepEqual(writes, [{ expectedVersion: 1, paymentStatus: 'PAID', paymentMethods: ['CASH'] }]);
        await page.getByRole('link', { name: '返回付款订单列表' }).first().click();
        await page.getByText(`共 ${others.length} 笔订单`).waitFor();
        await page.getByText('第 1 / 1 页').waitFor();
        assert.equal(await link.count(), 0);
        assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('date'), date);
      }
    } finally { await context.close(); }
  });
}

test('手机已付款明细可从付款方式或付款状态进入订单详情并返回原列表', async () => {
  const { context, page } = await createOrderFixture(browser, base);
  const date = '2026-12-02';
  try {
    await context.route('**/workbench/payment-orders?**', route => route.fulfill({ json: { success: true,
      data: { page: 1, total: 1, orders: [{ orderId, orderNo: 'A001', calendarDate: date,
        paymentStatus: 'PAID', memberPhone: '13800000000', paymentMethods: ['MEMBER_CARD', 'CASH'], amountCents: '18800', status: 'COMPLETED' }] } } }));
    for (const kind of ['SHIPPING_PAID', 'RECEIPT']) {
      const name = kind === 'RECEIPT' ? '扣卡、现金，查看订单 A001' : '已付款，查看订单 A001';
      await page.goto(`${base}/#/payment-orders?date=${date}&kind=${kind}`);
      await page.getByRole('link', { name }).waitFor();
      assert.equal(await page.getByRole('button', { name: '导出全部 Excel' }).count(), 0);
      if (kind === 'RECEIPT') {
        assert.deepEqual(await page.locator('.management-table th').allTextContents(),
          ['订单号', '订单名称', '付款时间', '客户取货日期', '会员号', '订单总金额', '付款方式', '订单状态']);
        await page.getByText('13800000000').waitFor();
      }
      await page.getByRole('link', { name }).click();
      assert.equal(new URL(page.url()).hash.split('?')[0], '#/orders/' + orderId);
      await page.getByRole('link', { name: '返回付款订单列表' }).first().click();
      await page.getByRole('link', { name }).waitFor();
      assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('kind'), kind);
    }
  } finally { await context.close(); }
});

test('当日已付款和未付款按所选日期导出全部页', async () => {
  const { context, page, model } = await createOrderFixture(browser, base);
  const date = '2026-12-02';
  try {
    model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
    await context.route('**/workbench/payment-orders?**', route => route.fulfill({ json: { success: true,
      data: { page: 2, total: 11, orders: [{ orderId, orderNo: 'A011', calendarDate: date,
        paymentStatus: new URL(route.request().url()).searchParams.get('kind') === 'RECEIPT' ? 'PAID' : 'UNPAID',
        amountCents: '18800', status: 'COMPLETED' }] } } }));
    await context.route('**/workbench/payment-orders/export?**', route => route.fulfill({
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'test' }));
    for (const [kind, title] of [['RECEIPT', '当日付款订单'], ['SHIPPING_UNPAID', '当天出货未付款订单']]) {
      await page.goto(`${base}/#/payment-orders?date=${date}&kind=${kind}&page=2`);
      await page.reload();
      await page.getByRole('heading', { name: new RegExp(title) }).waitFor();
      const [download, request] = await Promise.all([page.waitForEvent('download'),
        page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/payment-orders/export')),
        page.getByRole('button', { name: '导出全部 Excel' }).click()]);
      assert.deepEqual(Object.fromEntries(new URL(request.url()).searchParams), { date, kind });
      assert.equal(download.suggestedFilename(), `${title}-${date}.xlsx`);
    }
  } finally { await context.close(); }
});

test('付款明细翻页加载时继续下载，且不能重复提交', async () => {
  const { context, page, model } = await createOrderFixture(browser, base);
  const date = '2026-12-02';
  const releaseExport = Promise.withResolvers(), releasePage = Promise.withResolvers();
  try {
    model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
    await context.route('**/workbench/payment-orders?**', async route => {
      const pageNumber = Number(new URL(route.request().url()).searchParams.get('page'));
      if (pageNumber === 2) await releasePage.promise;
      await route.fulfill({ json: { success: true, data: { page: pageNumber, total: 11,
        orders: [{ orderId, orderNo: 'A00' + pageNumber, calendarDate: date,
          paymentStatus: 'PAID', amountCents: '18800', status: 'COMPLETED' }] } } });
    });
    await context.route('**/workbench/payment-orders/export?**', async route => {
      await releaseExport.promise;
      await route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'test' });
    });
    await page.goto(`${base}/#/payment-orders?date=${date}&kind=RECEIPT`);
    await page.reload();
    const started = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/payment-orders/export'));
    await page.getByRole('button', { name: '导出全部 Excel' }).click();
    await started;
    const next = page.waitForRequest(req => new URL(req.url()).searchParams.get('page') === '2');
    await page.getByRole('link', { name: '下一页' }).click();
    await next;
    const busy = page.getByRole('button', { name: '正在生成…' });
    assert.equal(await busy.isDisabled(), true);
    releasePage.resolve();
    await page.getByText('A002', { exact: true }).waitFor();
    assert.equal(await busy.isDisabled(), true);
    const download = page.waitForEvent('download');
    releaseExport.resolve();
    assert.equal((await download).suggestedFilename(), `当日付款订单-${date}.xlsx`);
    await page.getByRole('button', { name: '导出全部 Excel' }).waitFor();
  } finally { releaseExport.resolve(); releasePage.resolve(); await context.close(); }
});

test('周历提前付款归付款日，未付款归出货日，两个明细跟随所选日', async () => {
  const { context, page } = await createOrderFixture(browser, base);
  const paidDay = '2026-12-02', shipDay = '2026-12-07';
  const group = cents => ({ orderCount: cents ? 1 : 0, amountCents: String(cents), missingAmountOrderCount: 0 });
  const ok = (route, data) => route.fulfill({ json: { success: true, data } });
  const dateOf = route => new URL(route.request().url()).searchParams.get('date');
  try {
    await context.route('**/workbench/receipt-summary?**', route => ok(route, group(dateOf(route) === paidDay ? 12000 : 0)));
    await context.route('**/workbench/payment-summary?**', route => {
      const shipping = dateOf(route) === shipDay;
      return ok(route, { totalOrderCount: shipping ? 2 : 0, waitingDeliveryOrderCount: 0,
        paid: group(shipping ? 12000 : 0), unpaid: group(shipping ? 8000 : 0), paidWithoutDateOrderCount: 0 });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await context.route('**/workbench/payment-orders?**', route => {
      const paid = dateOf(route) === paidDay;
      return ok(route, { page: 1, total: 1, orders: [{ orderId, orderNo: paid ? 'A001' : 'A002',
        orderName: paid ? '草莓蛋糕' : '黄油饼干', calendarDate: shipDay, paymentStatus: paid ? 'PAID' : 'UNPAID',
        paidAt: paid ? paidDay + 'T03:00:00Z' : null, amountCents: paid ? '12000' : '8000', status: 'WAITING_DELIVERY' }] });
    });
    for (const [date, paid, unpaid, label, kind] of [
      [paidDay, '¥120.00', '¥0.00', '当日已付款', 'RECEIPT'],
      [shipDay, '¥0.00', '¥80.00', '当日未付款', 'SHIPPING_UNPAID'],
    ]) {
      await page.goto(base + '/#/?date=' + date);
      await page.locator('.daily-statistics summary').click();
      const row = name => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
      await row('当日已付款').getByText(paid, { exact: true }).waitFor();
      await row('当日未付款').getByText(unpaid, { exact: true }).waitFor();
      assert.equal(await page.locator('.shipping-summary tbody tr').count(), 2);
      await page.getByText(/已付款按付款登记日统计，不含已取消订单。未付款按所选日期出货且当前仍未付的订单统计/).waitFor();
      if (date === paidDay) await page.getByText('当天暂无出货订单。').waitFor();
      const request = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/workbench/payment-orders'));
      await row(label).getByRole('link').click();
      const params = new URL((await request).url()).searchParams;
      assert.equal(params.get('date'), date);
      assert.equal(params.get('kind'), kind);
      await page.getByRole('columnheader', { name: '订单名称' }).waitFor();
      if (kind === 'RECEIPT') await page.getByText(/按付款时间，不限取货日期，不含已取消订单/).waitFor();
      const cells = page.locator('.management-table tbody tr').first().locator('td');
      assert.equal(await cells.nth(0).innerText(), date === paidDay ? 'A001' : 'A002');
      assert.equal(await cells.nth(1).innerText(), date === paidDay ? '草莓蛋糕' : '黄油饼干');
    }
  } finally { await context.close(); }
});
