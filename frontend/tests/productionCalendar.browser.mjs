import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createRequire } from 'node:module';
import { testBrowserChannel } from './browserTrace.mjs';
import { calendarDays, createOrderFixture, orderId, workbenchCards } from './orderBrowserFixture.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
const date = '2026-11-05';
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: testBrowserChannel() }); });
after(async () => { await browser?.close(); });

const recoverNetwork = page => page.evaluate(() => {
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
});

test('手机日历配送筛选按约定时间排列并分隔已送达订单', async () => {
  const { context, page, errors } = await createOrderFixture(browser, base);
  try {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const order = (orderNo, time, status, extras = {}) => ({
      orderId: crypto.randomUUID(), orderNo, status, calendarDate: today, fulfillmentType: 'DELIVERY',
      paymentStatus: 'UNPAID', plannedHandoffAt: `${today}T${time}:00+08:00`,
      plannedFinishAt: `${today}T08:00:00+08:00`, items: [], ...extras,
    });
    const delivered = order('送达', '08:30', 'COMPLETED');
    const frosting = order('抹面', '09:00', 'FROSTING', { plannedFinishAt: `${today}T08:45:00+08:00` });
    const ready = order('待送', '10:00', 'WAITING_DELIVERY', { address: '测试街道'.repeat(32), customer: { phone: '13800000000' } });
    const paid = order('已付款制作', '11:00', 'CAKE_BASE', { paymentStatus: 'PAID' });
    const nextDay = order('次日送达', '11:00', 'COMPLETED', {
      calendarDate: tomorrow, plannedHandoffAt: `${tomorrow}T11:00:00+08:00`,
    });
    const rows = [delivered, paid, ready, frosting, nextDay,
      order('自提', '08:00', 'WAITING_DELIVERY', { fulfillmentType: 'PICKUP' }),
      order('取消', '08:00', 'CANCELLED')];
    await context.route('**/api/orders/workbench/cards?**', route => {
      const selected = new URL(route.request().url()).searchParams.get('date');
      return route.fulfill({ json: { success: true, data: workbenchCards(route.request(), rows.filter(row => row.calendarDate === selected)) } });
    });
    await page.goto(`${base}/#/?date=${today}`);
    const select = async (label, name) => {
      await page.locator(`[data-control-label="${label}"] button`).click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    await select('订单状态', '今日需配送');
    const cards = page.locator('.order-timeline .order-summary-card');
    const readyCard = page.locator(`[data-order-id="${ready.orderId}"]`);
    const separator = page.getByRole('heading', { name: '已送达', exact: true });
    await readyCard.locator('xpath=ancestor::section[@aria-label="' + today + ' 配送时间 10:00"]').waitFor();
    assert.deepEqual(await cards.locator('h3').allTextContents(), ['订单 #抹面', '订单 #待送', '订单 #已付款制作', '订单 #送达']);
    const highlighted = page.locator('.order-summary-card.is-ready-for-delivery');
    assert.equal(await highlighted.count(), 1);
    assert.match(await readyCard.locator('.calendar-address-preview').innerText(), /^配送地址.*测试街道/u);
    assert.equal(await page.locator(`[data-order-id="${paid.orderId}"] .calendar-address-preview`).innerText(), '配送地址未填写');
    assert.equal(await highlighted.getAttribute('data-order-id'), ready.orderId);
    assert.equal(await highlighted.evaluate(node => getComputedStyle(node).borderTopWidth), '2px');
    assert.equal(await separator.evaluate(node => getComputedStyle(node).borderTopWidth), '1px');
    assert.equal(await separator.locator('..').locator('.order-summary-card').getAttribute('data-order-id'), delivered.orderId);
    assert.match(await readyCard.getAttribute('href'), new RegExp(ready.orderId));
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const address = readyCard.locator('.calendar-address-preview');
      assert.ok(await address.evaluate(node => node.scrollHeight > node.clientHeight
        && node.clientHeight <= 2 * parseFloat(getComputedStyle(node).lineHeight) + 1));
      assert.ok(await readyCard.getByText('13800000000').isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    if (process.env.PRODUCTION_SCREENSHOT_DIR) {
      await page.locator('.order-timeline').screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/delivery-calendar-390.png` });
    }

    await select('付款状态', '已付款');
    await expectCardNames(['订单 #已付款制作']);
    assert.equal(await separator.count(), 0);
    await select('付款状态', '全部');
    await highlighted.waitFor();
    ready.status = 'COMPLETED';
    await recoverNetwork(page);
    await highlighted.waitFor({ state: 'detached' });
    await expectCardNames(['订单 #抹面', '订单 #已付款制作', '订单 #送达', '订单 #待送']);

    await page.evaluate(date => { location.hash = `#/?date=${date}&view=month&expanded=1`; }, tomorrow);
    await expectCardNames(['订单 #次日送达']);
    assert.ok(await page.locator('[data-control-label="订单状态"] button').getByText('当日需配送').isVisible());
    assert.ok(await separator.isVisible());
    assert.deepEqual(errors, []);

    async function expectCardNames(names) {
      await page.waitForFunction(expected => {
        const names = [...document.querySelectorAll('.order-timeline .order-summary-card h3')].map(node => node.textContent);
        return JSON.stringify(names) === JSON.stringify(expected);
      }, names);
    }
  } finally {
    await context.close();
  }
});

test('制作日历续页沿用制作视图，切换配送筛选改用配送视图', async () => {
  const { context, page, model } = await createOrderFixture(browser, base);
  try {
    model.permissions = ['ORDER_READ', 'ORDER_PHONE_READ'];
    const rows = Array.from({ length: 51 }, (_, index) => ({
      orderId: crypto.randomUUID(), orderNo: String(index + 1), calendarDate: date, status: 'FROSTING',
      fulfillmentType: 'DELIVERY', plannedFinishAt: null, items: [],
    }));
    const requests = [];
    await context.route('**/api/orders/workbench/cards?**', route => {
      const params = new URL(route.request().url()).searchParams;
      requests.push([params.get('view'), params.get('cursor')]);
      const more = params.has('cursor');
      const data = workbenchCards(route.request(), more ? rows.slice(50) : rows.slice(0, 50),
        { counts: rows, nextCursor: more ? null : 'page-two' });
      return route.fulfill({ json: { success: true, data } });
    });
    await page.goto('about:blank');
    await page.goto(`${base}/#/?date=${date}`);
    await page.locator(`[data-order-id="${rows[0].orderId}"].production-card`).waitFor();
    const more = page.getByRole('button', { name: '加载更多', exact: true });
    await more.focus();
    await page.keyboard.press('Enter');
    await page.locator(`[data-order-id="${rows[50].orderId}"]`).waitFor();
    assert.ok(requests.some(([view, cursor]) => view === 'production' && cursor === 'page-two'));
    await page.locator('[data-control-label="订单状态"] button').click();
    const response = page.waitForResponse(res => res.url().includes('/workbench/cards?') &&
      new URL(res.url()).searchParams.get('view') === 'delivery');
    await page.getByRole('option', { name: '当日需配送', exact: true }).click();
    await response;
    assert.ok(requests.some(([view, cursor]) => view === 'delivery' && cursor === null));
  } finally { await context.close(); }
});

test('制作日历离屏卡片释放图片并暂停轮询，滚回后核对最新款式', async () => {
  const { context, page, model, png, errors } = await createOrderFixture(browser, base);
  try {
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '师傅', jobRoles: ['BAKER'], access: { permissions: ['ORDER_READ', 'ORDER_PRODUCTION_UPDATE'], uiCapabilities: [] },
    } } }));
    const rows = Array.from({ length: 18 }, (_, i) => ({
      orderId: crypto.randomUUID(), orderNo: String(i + 1).padStart(7, '0'), calendarDate: date, status: 'CAKE_BASE',
      fulfillmentType: 'PICKUP', plannedFinishAt: date + 'T16:00:00+08:00', plannedHandoffAt: date + 'T18:00:00+08:00',
      items: [{ itemId: crypto.randomUUID(), name: '蛋糕', productType: 'CAKE', quantity: 1, attributes: {} }],
    }));
    const reads = new Map();
    await context.route('**/api/orders/workbench/cards?**', route => route.fulfill({ json: { success: true, data: workbenchCards(route.request(), rows) } }));
    await context.route('**/api/orders/*/images', route => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2);
      reads.set(id, (reads.get(id) || 0) + 1);
      return route.fulfill({ json: { success: true, data: [{ imageId: crypto.randomUUID(), itemId: null }] } });
    });
    await context.route('**/api/orders/*/images/*', route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.clock.install();
    await page.addInitScript(() => {
      const revoke = URL.revokeObjectURL;
      window.revoked = new Set();
      URL.revokeObjectURL = url => { window.revoked.add(url); revoke.call(URL, url); };
    });
    await page.goto(`${base}/#/?date=${date}`);
    await page.reload();
    const cards = page.locator('.order-summary-card.production-card');
    await cards.nth(rows.length - 1).waitFor();
    const first = cards.first(), last = cards.last();
    await first.scrollIntoViewIfNeeded();
    const id = await first.getAttribute('data-order-id');
    const url = await first.locator('.production-thumbnail img').evaluate(img => img.src);
    assert.ok(reads.size < rows.length);
    await last.scrollIntoViewIfNeeded();
    await last.locator('.production-thumbnail img').waitFor();
    await page.waitForFunction(value => window.revoked.has(value), url);
    const count = reads.get(id);
    const lastId = await last.getAttribute('data-order-id');
    const refresh = id => page.waitForResponse(response => response.url().endsWith(`/orders/${id}/images`) && response.ok());
    await Promise.all([refresh(lastId), page.clock.fastForward(31_000)]);
    assert.equal(reads.get(id), count);
    await Promise.all([refresh(id), first.scrollIntoViewIfNeeded()]);
    await first.locator('.production-thumbnail img').waitFor();
    assert.ok(reads.get(id) > count);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('制作日历准确时间、首项规格、缩略图归属、统计及权限组合', async () => {
  const { context, page, model, png, errors } = await createOrderFixture(browser, base);
  try {
    model.permissions = ['ORDER_READ', 'ORDER_PHONE_READ', 'ORDER_PRODUCTION_UPDATE'];
    let roles = ['BAKER'];
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: { accountId: model.account, nickname: '测试师傅', jobRoles: roles, access: { permissions: model.permissions, uiCapabilities: [] } } } }));
    const firstId = crypto.randomUUID(), secondId = crypto.randomUUID();
    const item = { itemId: firstId, name: '草莓蛋糕', productType: 'CAKE', quantity: 2, attributes: { size: '6', base: '原味', flavor: '冰淇淋', filling: '草莓' }, recentNotes: [] };
    const order = (orderNo, finish, patch = {}) => ({ orderId: crypto.randomUUID(), orderNo, calendarDate: date, status: 'CAKE_BASE', currentStageCode: null, paymentStatus: null,
      fulfillmentType: 'PICKUP', plannedHandoffAt: date + 'T18:00:00+08:00', requestedReceiveAt: date + 'T18:00:00+08:00', plannedFinishAt: finish,
      customer: null, address: null, items: [{ ...item }], latestNote: null, ...patch });
    const main = order('001', date + 'T16:10:35+08:00', { orderId, items: [item, { ...item, itemId: secondId, name: '第二个蛋糕', quantity: 1, attributes: { size: '12', base: '巧克力' } }],
      latestNote: { id: 1, content: '装饰请参考图片', actorNameSnapshot: '前台', createdAt: date + 'T08:00:00+08:00' } });
    const sameTime = order('002', date + 'T16:10:35+08:00');
    const nextTime = order('003', date + 'T16:11:00+08:00', { items: [{ ...item, productType: 'COOKIE', attributes: { specification: '12片装' } }] });
    const prior = order('004', '2026-11-04T16:10:00+08:00');
    const unspecified = order('005', null, { items: [{ ...item, attributes: {} }] });
    const completed = order('006', date + 'T17:00:00+08:00', { status: 'COMPLETED' });
    const cancelled = order('007', null, { status: 'CANCELLED' });
    const deleted = order('008', null, { deleted: true });
    const rows = [nextTime, main, sameTime, prior, unspecified, completed, cancelled, deleted];
    const requests = [];
    page.on('request', request => { if (request.url().includes('/api/')) requests.push(request.url()); });
    await context.route('**/api/orders/calendar/days?**', route => route.fulfill({ json: { success: true, data: calendarDays(rows.filter(row => !row.deleted).map(row => ({ ...row, customerPhoneLast4: null }))) } }));
    await context.route('**/api/orders/workbench/cards?**', route => route.fulfill({ json: { success: true, data: workbenchCards(route.request(), rows) } }));
    await context.route('**/api/orders/workbench/cake-bases?**', route => route.fulfill({ json: { success: true, data: { date, items: [{ size: '6', flavor: '原味', quantity: 8 }] } } }));
    const otherImage = crypto.randomUUID(), orderImage = crypto.randomUUID(), firstImage = crypto.randomUUID();
    let images = [{ imageId: otherImage, itemId: secondId }, { imageId: orderImage, itemId: null }, { imageId: firstImage, itemId: firstId }];
    const imageRequests = [];
    await context.route(`**/api/orders/${orderId}/images`, route => route.fulfill({ json: { success: true, data: images } }));
    await context.route(`**/api/orders/${orderId}/images/*`, route => { imageRequests.push(new URL(route.request().url()).pathname.split('/').at(-1)); return route.fulfill({ contentType: 'image/png', body: png }); });
    await page.goto('about:blank'); requests.length = 0;
    await page.goto(`${base}/#/?date=${date}`);
    const card = page.locator(`[data-order-id="${orderId}"]`);
    await card.locator('.production-card-specifications').waitFor();
    await card.scrollIntoViewIfNeeded();
    await card.locator('.production-thumbnail img').waitFor();
    const lastCardView = () => new URL(requests.filter(url => url.includes('/workbench/cards?')).at(-1)).searchParams.get('view');
    assert.equal(lastCardView(), 'production');
    assert.deepEqual(imageRequests, [firstImage]);
    assert.deepEqual(await card.locator('.production-card-specifications dd').allTextContents(), ['6', '原味', '冰淇淋', '草莓']);
    assert.match(await card.locator('.order-summary-caption > span').innerText(), /2 项 · 3 件 · 另有 1 项/);
    assert.equal((await card.innerText()).includes('第二个蛋糕'), false);
    assert.equal(await card.locator('.order-summary-receive-time').count(), 0);
    assert.doesNotMatch(await card.innerText(), /取货时间|出品时间|制作订单/);
    assert.match(await card.innerText(), /装饰请参考图片/);
    assert.equal(await page.locator('.timeline-end').count(), 0);
    const exact = page.getByRole('region', { name: date + ' 出品时间 16:10', exact: true });
    assert.deepEqual(await exact.locator('.order-summary-number').allTextContents(), ['#001', '#002']);
    assert.equal(await page.getByRole('region', { name: date + ' 出品时间 16:11', exact: true }).count(), 1);
    assert.equal(await page.getByRole('region', { name: '2026-11-04 出品时间 16:10', exact: true }).locator('.timeline-date').innerText(), '11/04');
    assert.match(await page.locator(`[data-order-id="${unspecified.orderId}"]`).innerText(), /尺寸待确认[\s\S]*蛋糕胚待确认/);
    assert.equal(await page.getByRole('region', { name: '出品待定', exact: true }).count(), 1);
    assert.deepEqual(await page.locator(`[data-order-id="${nextTime.orderId}"] .production-card-specifications dt`).allTextContents(), ['规格']);
    assert.equal(await page.locator(`[data-order-id="${deleted.orderId}"]`).count(), 0);
    assert.equal(await page.locator('.calendar-workbench > .section-heading h2 span').innerText(), '7');
    const statistics = page.locator('.daily-statistics');
    assert.equal(await statistics.getAttribute('open'), null);
    await statistics.locator('summary').click();
    const cakeBases = statistics.getByRole('region', { name: '蛋糕胚统计' });
    await cakeBases.getByText('8 个', { exact: true }).first().waitFor();
    assert.deepEqual(await statistics.getByRole('heading').allTextContents(), ['11/05 蛋糕胚统计']);
    assert.doesNotMatch(await statistics.innerText(), /待配送|付款|查看明细/);
    assert.equal(requests.some(url => /(?:payment|receipt)-summary/.test(url)), false);
    await page.locator('[data-control-label="订单状态"] button').click();
    await page.getByRole('option', { name: '出胚', exact: true }).click();
    assert.ok(await cakeBases.getByText('8 个', { exact: true }).first().isVisible());
    await page.getByRole('button', { name: '清除筛选', exact: true }).click();
    const originalName = item.name;
    item.name = '超长蛋糕名称'.repeat(12); item.attributes.base = '原味与巧克力混合蛋糕胚'.repeat(8);
    await recoverNetwork(page);
    await page.waitForFunction(({ name, id }) => document.querySelector(`[data-order-id="${id}"] h3`)?.textContent === name, { name: item.name, id: orderId });
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      const positions = await card.locator('.production-card-specifications > div').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y })));
      assert.equal(positions[0].y, positions[1].y); assert.ok(positions[1].x > positions[0].x);
      assert.equal(positions[2].y, positions[3].y); assert.ok(positions[2].y > positions[0].y);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}: 无横向溢出`);
      if (process.env.PRODUCTION_SCREENSHOT_DIR) { await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/production-calendar-${width}.png`, fullPage: true }); }
    }
    item.name = originalName; item.attributes.base = '原味';
    await recoverNetwork(page);
    await page.waitForFunction(id => document.querySelector(`[data-order-id="${id}"] h3`)?.textContent === '草莓蛋糕', orderId);
    if (process.env.PRODUCTION_SCREENSHOT_DIR) {
      await page.setViewportSize({ width: 390, height: 844 });
      await card.screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/production-card-390.png` });
      await page.screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/production-calendar-normal-390.png`, fullPage: true });
    }
    images = images.filter(image => image.itemId !== firstId); imageRequests.length = 0;
    await page.reload(); await card.scrollIntoViewIfNeeded(); await card.locator('.production-thumbnail img').waitFor(); assert.deepEqual(imageRequests, [orderImage]);
    images = images.filter(image => image.itemId !== null); imageRequests.length = 0;
    await page.reload(); await card.scrollIntoViewIfNeeded(); await card.getByText('暂无款式图片', { exact: true }).waitFor(); assert.deepEqual(imageRequests, []);
    model.permissions.push('ORDER_AMOUNT_READ'); requests.length = 0;
    await page.reload(); await card.waitFor(); await statistics.locator('summary').click();
    assert.equal(lastCardView(), 'production');
    assert.equal(await page.locator('[data-control-label="付款状态"]').count(), 1);
    assert.equal(requests.some(url => /(?:payment|receipt)-summary/.test(url)), false);
    assert.doesNotMatch(await statistics.innerText(), /订单汇总|订单总数|待配送|付款/);
    for (const jobRoles of [['BAKER', 'FRONT_DESK_CLERK'], ['STORE_MANAGER']]) {
      roles = jobRoles;
      model.permissions = ['ORDER_READ', 'ORDER_CUSTOMER_READ', 'ORDER_BUSINESS_DETAILS_READ', 'ORDER_AMOUNT_READ'];
      await page.reload(); await card.locator('.front-card-times').waitFor();
      assert.equal(lastCardView(), null);
      assert.equal(await card.locator('.production-card-specifications').count(), 0);
      assert.equal(await card.locator('xpath=ancestor::section[contains(@class,"timeline-group")]').getAttribute('aria-label'), date + ' 取货时段 18:00 至 18:30');
      await statistics.locator('summary').click(); await statistics.getByRole('heading', { name: '订单汇总', exact: true }).waitFor();
      assert.match(await statistics.innerText(), /待配送/);
    }
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_AMOUNT_READ');
    await page.reload(); await card.locator('.front-card-times').waitFor();
    assert.equal(await page.locator('[data-control-label="付款状态"]').count(), 0);
    const signal = Promise.withResolvers();
    await context.route('**/api/orders/stream', async route => {
      const change = await signal.promise;
      await route.fulfill({ contentType: 'text/event-stream', body: `event: order.changed\ndata: ${JSON.stringify(change)}\n\n` }).catch(() => {});
    });
    model.order = { ...main, version: 0, fulfillment: { type: 'PICKUP', requestedReceiveDate: date }, currentStageCode: null };
    await page.reload(); await card.waitFor();
    const detailPage = await context.newPage();
    await detailPage.goto(base + '/#/orders/' + orderId);
    await detailPage.locator('[aria-current="step"]').getByText('出胚', { exact: true }).waitFor();
    await page.locator('[data-control-label="订单状态"] button').click();
    await page.getByRole('option', { name: '出胚', exact: true }).click();
    main.status = 'LAYER';
    model.order = { ...model.order, status: 'LAYER', version: 1 };
    signal.resolve({ orderId, version: 1, changeType: 'ORDER_PRODUCTION_CHANGED' });
    await detailPage.locator('[aria-current="step"]').getByText('夹层', { exact: true }).waitFor();
    await card.waitFor({ state: 'hidden' });
    await page.locator('[data-control-label="订单状态"] button').click();
    await page.getByRole('option', { name: '夹层', exact: true }).click();
    await card.locator('.badge').getByText('夹层', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } catch (error) { console.log('制作回归失败页面', page.url(), (await page.locator('body').innerText()).slice(0, 1800)); throw error; } finally { await context.close(); }
});

test('手机与桌面详情共用六节点，师傅纵向浏览商品可核对规格、要求和对应图片', async () => {
  const { context, page, model, select, png, errors } = await createOrderFixture(browser, base);
  try {
    const originalPermissions = model.permissions;
    let roles = ['DECORATOR'];
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '测试裱花师', jobRoles: roles, access: { permissions: model.permissions, uiCapabilities: [] },
    } } }));
    await context.route(`**/api/orders/${orderId}/customer-origin`, route => route.fulfill({ json: { success: true, data: null } }));
    const cake = { itemId: crypto.randomUUID(), name: '草莓蛋糕', productType: 'CAKE', quantity: 1,
      attributes: { size: '8', base: '原味', filling: '芒果、奥利奥碎、黄油脆片', flavor: '动物奶油', message: '生日快乐', requirements: '请把文字写在蛋糕正中\n' + '请分开包装并准备蜡烛'.repeat(8) },
      unitPriceCents: 18800, memberPriceCents: 16900, productionStatus: 'COMPLETED', recentNotes: [] };
    const cookies = { itemId: crypto.randomUUID(), name: '手工饼干', productType: 'COOKIE', quantity: 3,
      attributes: { specification: '每盒六片', requirements: '分袋装' }, productionStatus: 'IN_PROGRESS', recentNotes: [] };
    model.order = { orderId, orderNo: 'TEST-SIX', version: 4, status: 'DECORATING', currentStageCode: null,
      customer: { customerName: '测试客户', phone: '13800000000', buyerName: '测试订购人' }, orderingMethod: '到店',
      fulfillment: { type: 'PICKUP', address: '合成取货地址', requestedReceiveDate: date, plannedFinishAt: date + 'T16:10:00+08:00' },
      createdAt: '2026-11-04T08:00:00Z',
      items: [cake, cookies], pricingMode: 'ITEM_SUM', paymentStatus: 'PAID', paymentMethod: 'CASH',
      paidAt: '2026-11-04T08:01:00Z', totalAmountCents: 16900 };
    model.images = [cake, cookies].map(item => ({ imageId: crypto.randomUUID(), orderId, itemId: item.itemId,
      filename: item.name + '.png', contentType: 'image/png', uploadedAt: model.order.createdAt, uploaderNameSnapshot: '测试员工' }));
    model.images.push({ ...model.images[0], imageId: crypto.randomUUID(), filename: '第二张款式.png' });
    model.images.push({ ...model.images[0], imageId: crypto.randomUUID(), itemId: null, filename: '历史款式.png' });
    model.images.push({ ...model.images[0], imageId: crypto.randomUUID(), itemId: crypto.randomUUID(), filename: '已移除商品款式.png' });
    const decoratorPermissions = ['ORDER_READ', 'ORDER_PRODUCTION_UPDATE', 'ORDER_FULFILLMENT_UPDATE',
      'ORDER_PHONE_READ', 'ORDER_ORDERING_DETAILS_READ', 'ORDER_IMAGE_UPLOAD', 'ORDER_IMAGE_DELETE',
      'ORDER_CANCEL', 'ORDER_EXPORT', 'ORDER_ACTIVITY_READ', 'ORDER_NOTE_CREATE'];
    model.permissions = decoratorPermissions;
    const open = async () => {
      await page.goto('about:blank');
      await page.goto(base + '/#/orders/' + orderId);
      await page.getByRole('list', { name: '整单状态进度' }).waitFor();
    };
    const labels = ['出胚', '夹层', '抹面', '装饰', '待自提', '已自提'];
    const checkProgress = async () => {
      assert.deepEqual(await page.locator('.progress-label').allTextContents(), labels);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const steps = page.locator('.progress-step');
      const rows = await steps.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size);
      assert.equal(rows, 1);
      assert.equal(await steps.nth(3).evaluate(node => getComputedStyle(node, '::after').display), 'block');
      assert.equal(await steps.getByRole('button').count(), 0);
      const current = await steps.evaluateAll(nodes => nodes.findIndex(node => node.getAttribute('aria-current') === 'step'));
      assert.equal(await steps.locator('.progress-done-mark:visible').count(), current);
      assert.equal(await steps.locator('.progress-done-mark:not([aria-hidden="true"])').count(), 0);
      assert.equal(await page.locator('.progress-step:not(.done) .progress-done-mark').count(), 0);
    };
    const information = page.getByRole('region', { name: '订单信息', exact: true });
    const contacts = page.getByRole('region', { name: '客户与交接', exact: true });
    const checkContacts = async fields => {
      assert.deepEqual(await information.locator('dt').allTextContents(), ['到店自提时间', '出品时间']);
      const times = await information.locator('dd').allTextContents();
      assert.match(times[0], /^(?:2026年)?11月5日 · 时刻待定$/);
      assert.match(times[1], /^(?:2026年)?11月5日 16:10$/);
      const highlighted = information.locator('strong').filter({ hasText: '16:10' });
      assert.deepEqual(await highlighted.allTextContents(), ['16:10']);
      const [clockSize, dateSize] = await highlighted.evaluate(clock => [
        parseFloat(getComputedStyle(clock).fontSize), parseFloat(getComputedStyle(clock.previousElementSibling).fontSize),
      ]);
      assert.ok(clockSize >= 24 && clockSize > dateSize);
      assert.deepEqual(await contacts.locator('dt').allTextContents(), fields);
      assert.equal(await contacts.locator('a[href="tel:13800000000"]').count(), 1);
      assert.ok(await contacts.evaluate(section => section === section.parentElement.lastElementChild));
    };
    const panels = page.getByRole('region', { name: '商品资料' });
    const products = panels.first();
    const second = panels.nth(1);
    const images = products.getByRole('region', { name: '图片', exact: true });
    const addImage = images.getByRole('button', { name: '添加图片', exact: true });
    const uploadHelp = images.getByText(/每商品最多 5 张，JPG/);
    const removeSavedImage = images.getByRole('button', { name: /^移除图片：/ });
    const currentImageTile = images.locator('.image-grid').first().locator('.reference-image');
    const cancelOrder = page.getByRole('button', { name: '取消订单', exact: true });
    const downloadOrder = page.getByRole('button', { name: '下载 XLSX', exact: true });
    const reversePayment = page.getByRole('button', { name: '撤销付款登记', exact: true });
    const payment = page.locator('.payment-disclosure');
    const paymentSummary = payment.locator('summary');
    const supplement = page.getByText('补充资料', { exact: true });
    const checkProductFields = async editable => {
      for (const name of ['添加商品', '编辑', '移除']) {
        const action = products.getByRole('button', { name, exact: true });
        if (editable) assert.ok(await action.isEnabled());
        else assert.equal(await action.count(), 0);
      }
      const rows = [];
      for (const label of ['数量', '尺寸', '内胚', '夹馅', '奶油']) {
        const field = products.getByText(label, { exact: true }).locator('..');
        assert.ok(await field.locator('dt').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16));
        assert.ok(await field.locator('dd').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 20 && el.scrollWidth <= el.clientWidth + 1));
        rows.push(await field.evaluate(el => el.getBoundingClientRect().top));
      }
      assert.deepEqual(rows.map(y => y === rows[0]), [true, true, true, false, false]);
      assert.equal(rows[3], rows[4]);
      assert.equal(await products.getByText('商品名称', { exact: true }).count(), 0);
    };
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await open();
      await checkProgress();
      assert.equal(await page.locator('[aria-current="step"] .progress-label').textContent(), '装饰');
      await checkContacts(['下单客户', '下单方式', '交接方式', '客户手机号', '下单时间']);
      assert.match(await contacts.locator('dd').last().innerText(), /16:00/);
      await contacts.getByText('测试订购人', { exact: true }).waitFor();
      assert.equal(await page.getByText('合成取货地址', { exact: false }).count(), 0);
      await checkProductFields(false);
      assert.ok(await products.locator('.section-heading').getByRole('checkbox', { name: '草莓蛋糕制作完成' }).isEnabled());
      const requirements = products.locator('.front-order-requirements p');
      assert.equal(await requirements.textContent(), cake.attributes.requirements);
      assert.ok(await requirements.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 18 && el.scrollWidth <= el.clientWidth));
      await currentImageTile.first().scrollIntoViewIfNeeded();
      assert.equal(await addImage.count(), 0);
      assert.equal(await uploadHelp.count(), 0);
      assert.equal(await removeSavedImage.count(), 0);
      assert.equal(await currentImageTile.locator('.image-caption').count(), 0);
      assert.deepEqual(await page.locator('.historical-images .image-scope').allTextContents(), ['整单历史图片', '已移除商品']);
      assert.equal(await images.locator('.image-filename').count(), 0);
      assert.equal(await images.getByText(/\/ 5 张/).count(), 0);
      assert.equal(await products.getByText('原单价', { exact: true }).count(), 0);
      await images.getByRole('button', { name: '查看大图：草莓蛋糕.png' }).click();
      const preview = images.getByRole('dialog', { name: '参考图片：草莓蛋糕.png' });
      await preview.getByRole('img', { name: '草莓蛋糕.png' }).waitFor();
      await preview.getByRole('button', { name: '关闭大图' }).click();
      if (process.env.PRODUCTION_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/production-detail-${width}.png`, fullPage: true });
      }
      assert.equal(await panels.count(), 2);
      assert.equal(await page.getByRole('button', { name: '下一个商品' }).count(), 0);
      assert.equal(await page.getByRole('textbox', { name: /商品序号/ }).count(), 0);
      assert.ok((await second.boundingBox()).y > (await products.boundingBox()).y);
      await second.getByText('每盒六片', { exact: true }).waitFor();
      await second.locator('.reference-image').first().scrollIntoViewIfNeeded();
      await second.getByRole('button', { name: '查看大图：手工饼干.png' }).waitFor();
      assert.equal(await second.getByRole('button', { name: '查看大图：草莓蛋糕.png' }).count(), 0);
      assert.equal(await products.getByRole('button', { name: '查看大图：手工饼干.png' }).count(), 0);
      await products.locator('.section-heading').getByRole('checkbox', { name: '草莓蛋糕制作完成' }).waitFor();
      await page.getByRole('button', { name: '完成装饰' }).click();
      const unfinished = page.getByRole('dialog', { name: '还有 1 项商品未完成' });
      await unfinished.getByRole('button', { name: '第 2 个商品 · 手工饼干' }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '手工饼干制作完成');
      assert.equal(await payment.count(), 0);
      for (const entry of [cancelOrder, downloadOrder, reversePayment, supplement]) assert.equal(await entry.count(), 0);
      await page.locator('.note-panel summary').click();
      await page.getByRole('button', { name: '发布备注', exact: true }).waitFor();
    }
    await context.route(`**/api/orders/${orderId}/items/*/production-status`, route => {
      assert.ok(route.request().url().endsWith(`/items/${cookies.itemId}/production-status`));
      assert.deepEqual(route.request().postDataJSON(), { expectedVersion: 4, completed: true });
      cookies.productionStatus = 'COMPLETED';
      model.order.version++;
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await second.getByRole('checkbox', { name: '手工饼干制作完成' }).click();
    await second.getByText('已完成', { exact: true }).waitFor();
    assert.ok(await products.getByRole('checkbox', { name: '草莓蛋糕制作完成' }).isChecked());
    model.order.status = 'WAITING_DELIVERY';
    model.permissions = [...decoratorPermissions, 'ORDER_EDIT'];
    for (const role of ['PASTRY_SUPERVISOR', 'BAKER', 'PASTRY_CHEF']) {
      roles = [role];
      await open();
      await checkProgress();
      await checkProductFields(false);
      await addImage.waitFor();
      await page.getByRole('button', { name: '确认自提', exact: true }).waitFor();
      assert.equal(await payment.count(), 0);
    }
    await second.locator('input[type=file]').setInputFiles({ name: 'cookies.png', mimeType: 'image/png', buffer: png });
    await second.getByText('图片已上传。', { exact: true }).waitFor();
    assert.equal(model.uploads.at(-1).itemId, cookies.itemId);
    assert.equal(await products.getByText('图片已上传。', { exact: true }).count(), 0);
    const paymentWrites = [];
    page.on('request', request => { if (request.url().endsWith('/payment-status')) paymentWrites.push(request.method()); });
    model.permissions = [...originalPermissions, ...decoratorPermissions, 'ORDER_PAYMENT_UPDATE'];
    for (const [width, otherRole] of [[390, 'FRONT_DESK_CLERK'], [1280, 'STORE_MANAGER']]) {
      roles = ['DECORATOR', otherRole];
      await page.setViewportSize({ width, height: 900 });
      await open();
      await checkProgress();
      await checkProductFields(true);
      await checkContacts(['客户', '电话', '下单方式', '交接方式', '地址', '下单时间']);
      await contacts.getByText('门店自提 · 合成取货地址', { exact: true }).waitFor();
      assert.equal(await information.getByRole('button', { name: '编辑资料', exact: true }).isEnabled(), true);
      assert.equal(await page.locator('[aria-current="step"] .progress-label').textContent(), '待自提');
      await page.getByRole('button', { name: '确认自提' }).waitFor();
      assert.equal(await payment.evaluate(el => el.open), false);
      assert.equal(await payment.getByText('成交金额', { exact: true }).isVisible(), false);
      await paymentSummary.press('Enter');
      await payment.getByText('成交金额', { exact: true }).waitFor();
      await supplement.waitFor();
      assert.equal(await reversePayment.count(), 0);
      await page.getByRole('button', { name: '修改付款登记' }).click();
      const transfer = payment.getByRole('checkbox', { name: '对公转账', exact: true });
      await transfer.check();
      await paymentSummary.click();
      await paymentSummary.press('Enter');
      await payment.getByRole('button', { name: '修改付款登记' }).click();
      assert.equal(await transfer.isChecked(), false);
      assert.equal(await payment.getByRole('checkbox', { name: '现金', exact: true }).isChecked(), true);
      assert.deepEqual(paymentWrites, []);
      for (const entry of [cancelOrder, reversePayment]) assert.ok(await entry.isEnabled());
      if (otherRole === 'STORE_MANAGER') assert.ok(await downloadOrder.isEnabled());
      else assert.equal(await downloadOrder.count(), 0);
      await products.getByText('原单价', { exact: true }).waitFor();
      assert.equal(await uploadHelp.count(), 0);
      await second.getByRole('button', { name: '移除图片：历史款式.png' }).waitFor();
      for (const button of await removeSavedImage.all()) assert.ok(await button.isEnabled());
      await addImage.waitFor();
    }
    await page.setViewportSize({ width: 320, height: 900 });
    for (const role of ['FRONT_DESK_CLERK', 'FRONT_DESK_SUPERVISOR', 'STORE_MANAGER', 'FRONT_DESK', 'MANAGER']) {
      roles = [role];
      await open();
      await checkProgress();
      assert.equal(await payment.count(), 0);
      await page.getByRole('heading', { name: '金额与付款' }).waitFor();
      if (process.env.PRODUCTION_SCREENSHOT_DIR && role === 'FRONT_DESK_CLERK') {
        await page.locator('.production-summary').screenshot({ path: `${process.env.PRODUCTION_SCREENSHOT_DIR}/front-desk-progress-320.png` });
      }
    }
    await page.setViewportSize({ width: 390, height: 900 });

    roles = ['DECORATOR', 'FRONT_DESK_CLERK'];
    model.order.pricingMode = 'MANUAL';
    model.order.paymentStatus = 'UNPAID';
    model.order.items = [cake];
    cake.name = '很长的定制商品名'.repeat(12);
    await open();
    assert.equal(await products.getByText('商品名称', { exact: true }).count(), 0);
    const caption = page.locator('.detail-item-navigation strong');
    assert.equal(await caption.textContent(), cake.name);
    assert.ok(await caption.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    assert.equal(await page.getByRole('button', { name: '下一个商品' }).count(), 0);
    await paymentSummary.click();
    const editAmount = payment.getByRole('button', { name: '修改金额' });
    assert.equal(await editAmount.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
    await editAmount.click();
    const price = payment.getByRole('textbox', { name: '原价（元）' });
    await price.fill('188.50');
    await paymentSummary.click();
    assert.equal(await payment.evaluate(el => el.open), true);
    await context.route(`**/api/orders/${orderId}/information`, route =>
      route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } }));
    await payment.getByRole('button', { name: '保存修改' }).click();
    await payment.getByRole('alert').filter({ hasText: /服务|稍后/ }).first().waitFor();
    assert.equal(await price.inputValue(), '188.50');
    await payment.getByRole('button', { name: '取消', exact: true }).click();
    await paymentSummary.click();
    assert.equal(await payment.evaluate(el => el.open), false);

    model.failNames.add('retry.png');
    model.failNames.add('discard.png');
    await select(['retry.png', 'discard.png']);
    await images.getByText('仍有图片上传未完成', { exact: false }).waitFor();
    model.failNames.clear();
    roles = ['DECORATOR'];
    model.permissions = decoratorPermissions;
    await open();
    await images.locator('.reference-image').filter({ hasText: 'discard.png' }).getByRole('button', { name: '移除待上传图片' }).click();
    await images.getByText('discard.png', { exact: true }).waitFor({ state: 'detached' });
    await images.getByRole('button', { name: '重试上传', exact: true }).click();
    await images.getByText('图片已上传。', { exact: true }).waitFor();
    assert.ok(model.images.some(image => image.filename === 'retry.png'));
    assert.ok(!model.images.some(image => image.filename === 'discard.png'));
    assert.equal(await removeSavedImage.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

async function openProductionOrder(fixture, count, withPhotos = false) {
  const { context, page, model } = fixture;
  await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
    accountId: model.account, nickname: '兼岗师傅', jobRoles: model.jobRoles ?? ['BAKER', 'FRONT_DESK_CLERK'],
    access: { permissions: [...model.permissions, 'ORDER_PRODUCTION_UPDATE'], uiCapabilities: [] },
  } } }));
  await context.route('**/customer-origin', route => route.fulfill({ json: { success: true, data: null } }));
  const items = Array.from({ length: count }, (_, i) => ({
    itemId: crypto.randomUUID(), name: '蛋糕' + i, productType: 'CAKE', quantity: 1, attributes: { size: '8' },
    productionStatus: 'IN_PROGRESS', recentNotes: [],
  }));
  model.order = { orderId, orderNo: 'MULTI', version: 1, status: 'CAKE_BASE', paymentStatus: 'UNPAID',
    createdAt: date + 'T08:00:00Z', customer: { phone: '13800000000' }, fulfillment: { type: 'PICKUP', requestedReceiveDate: date },
    items, pricingMode: 'MANUAL', totalAmountCents: 10000 };
  if (withPhotos) model.images = items.flatMap((item, i) => Array.from({ length: 3 }, (_, j) => ({
    orderId, itemId: item.itemId, imageId: crypto.randomUUID(), filename: `image-${i}-${j}.png`,
    contentType: 'image/png', uploadedAt: model.order.createdAt, ...(j ? { width: 10, height: 10 } : {}),
  })));
  await page.goto('about:blank');
  await page.goto(base + '/#/orders/' + orderId);
  const compact = model.jobRoles?.includes('BAKER') ?? true;
  await page.locator('.order-products').nth(compact ? count - 1 : 0).waitFor();
}

test('长商品备注按需查看全文并能收起', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, errors } = fixture;
  try {
    let reads = 0;
    await context.route(`**/api/orders/${orderId}/notes/73`, route => {
      reads++;
      return route.fulfill({ json: { success: true, data: { content: '长备注完整内容' } } });
    });
    await openProductionOrder(fixture, 1);
    model.order.items[0].recentNotes = [{ id: 73, orderId, content: '长备注预览…', details: { contentTruncated: true },
      actorNameSnapshot: '前厅', createdAt: model.order.createdAt }];
    await page.reload();
    await page.getByText('长备注预览…', { exact: true }).waitFor();
    assert.equal(reads, 0);
    await page.getByRole('button', { name: '查看全文', exact: true }).click();
    await page.getByText('长备注完整内容', { exact: true }).waitFor();
    assert.equal(reads, 1);
    await page.getByRole('button', { name: '收起全文', exact: true }).click();
    await page.getByText('长备注预览…', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

async function disableItemDraftStorage(page) {
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === 'wuhou-order-edits') throw new Error('storage unavailable');
      return open.call(this, name, ...args);
    };
  });
}

for (const [add, compact] of [[true, false], [false, false], [true, true], [false, true]]) test(
  `商品${add ? '新增' : '编辑'}期间${compact ? '取消' : '增加'}制作兼岗，保留输入并立即应用权限变更`, async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, errors } = fixture;
  try {
    const front = ['FRONT_DESK_CLERK'], combined = [...front, 'BAKER'];
    model.jobRoles = compact ? combined : front;
    await openProductionOrder(fixture, 2);
    await disableItemDraftStorage(page);
    const panels = page.locator('.order-products');
    if (add) await page.getByRole('button', { name: '添加商品', exact: true }).click();
    else await panels.last().getByRole('button', { name: '编辑', exact: true }).click();
    const name = page.locator('#item-name');
    await name.fill('本次商品输入');
    await page.getByText('无法读写本机草稿，请保留当前页面。').waitFor();
    const upload = page.getByRole('button', { name: '添加图片', exact: true }).first();
    await upload.waitFor();
    model.jobRoles = compact ? front : combined;
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_IMAGE_UPLOAD');
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await upload.waitFor({ state: 'detached' });
    assert.equal(await panels.count(), compact ? 2 : 1);
    assert.equal(await name.inputValue(), '本次商品输入');
    await page.locator('.item-form').getByRole('button', { name: '取消', exact: true }).click();
    if (compact) await page.getByRole('button', { name: '下一个商品' }).waitFor();
    else await panels.nth(1).waitFor();
    assert.equal(await panels.count(), compact ? 1 : 2);

    await panels.first().getByRole('button', { name: '编辑', exact: true }).click();
    await name.waitFor();
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_EDIT');
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await page.getByText(/当前岗位无法修改商品资料/).waitFor();
    assert.equal(await page.locator('.item-form').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('跨商品删除图片时，第二次失败只显示本次错误，重试成功清除错误', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, errors } = fixture;
  try {
    await openProductionOrder(fixture, 2, true);
    const second = model.images.find(image => image.filename === 'image-1-0.png');
    let fail = true;
    await context.route(`**/api/orders/${orderId}/images/${second.imageId}`, route => {
      if (route.request().method() !== 'DELETE' || !fail) return route.fallback();
      return route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
    });
    page.on('dialog', dialog => dialog.accept());
    const panels = page.locator('.order-products');
    const success = page.getByText('参考图片已移除。', { exact: true });
    await panels.first().getByRole('button', { name: '移除图片：image-0-0.png' }).click();
    await success.waitFor();
    const remove = panels.nth(1).getByRole('button', { name: '移除图片：image-1-0.png' });
    await remove.click();
    const alert = panels.nth(1).locator('.reference-images [role=alert]');
    await alert.waitFor();
    assert.equal(await success.count(), 0);
    assert.ok(model.images.includes(second));
    fail = false;
    await remove.click();
    await panels.nth(1).getByText('参考图片已移除。', { exact: true }).waitFor();
    assert.equal(await alert.count(), 0);
    assert.ok(!model.images.includes(second));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('制作详情新增商品时同事移除首件，本机草稿不可用仍保留当前输入', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, errors } = fixture;
  try {
    await openProductionOrder(fixture, 2);
    await disableItemDraftStorage(page);
    await page.getByRole('button', { name: '添加商品', exact: true }).click();
    await page.locator('#item-name').fill('待添加的蛋糕');
    await page.getByText('无法读写本机草稿，请保留当前页面。').waitFor();
    model.order.items.shift();
    model.order.version++;
    await recoverNetwork(page);
    await page.getByText('订单已更新，输入已保留。核对最新内容后再保存。').waitFor();
    assert.equal(await page.locator('#item-name').inputValue(), '待添加的蛋糕');
    assert.equal(await page.locator('.order-products').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('制作详情编辑对象被移除后，可单独清理暂存图片并保留文字', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, png, errors } = fixture;
  try {
    await openProductionOrder(fixture, 2);
    const first = page.locator('.order-products').first();
    await first.getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#item-name').fill('临时输入');
    await first.locator('input[type=file]').setInputFiles({ name: 'staged.png', mimeType: 'image/png', buffer: png });
    await page.getByText('保存修改后上传图片。').waitFor();
    model.order.items.shift();
    model.order.version++;
    await recoverNetwork(page);
    const warning = page.getByText('暂存图片对应的商品已移除，请移除这张本机图片。');
    await warning.waitFor();
    assert.ok(await first.getByRole('button', { name: '添加图片' }).isDisabled());
    await page.getByRole('button', { name: '移除暂存图片' }).click();
    await warning.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#item-name').inputValue(), '临时输入');
    assert.deepEqual(model.uploads, []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('制作详情滚动长单释放远处图片，保留占位和打开的大图，滑回重新加载', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, errors } = fixture;
  try {
    await page.addInitScript(() => {
      const revoke = URL.revokeObjectURL;
      window.revoked = new Set();
      URL.revokeObjectURL = url => { window.revoked.add(url); revoke.call(URL, url); };
    });
    await openProductionOrder(fixture, 10, true);
    const tiles = page.locator('.order-products .reference-image');
    const first = tiles.first();
    await first.scrollIntoViewIfNeeded();
    const thumb = first.locator('.image-thumbnail');
    await thumb.waitFor();
    await thumb.locator('img').evaluate(img => img.decode());
    const height = (await first.boundingBox()).height;
    const url = await thumb.locator('img').getAttribute('src');
    await thumb.click();
    const preview = page.getByRole('dialog', { name: '参考图片：image-0-0.png' });
    await preview.waitFor();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await tiles.last().locator('.image-thumbnail').waitFor();
    assert.equal(await preview.locator('img').getAttribute('src'), url);
    await preview.getByRole('button', { name: '关闭大图' }).click();
    await tiles.last().scrollIntoViewIfNeeded();
    await page.waitForFunction(value => window.revoked.has(value), url);
    await first.locator('.sized-placeholder').waitFor();
    assert.ok(Math.abs((await first.boundingBox()).height - height) < 2);
    for (const tile of await tiles.all()) {
      await tile.scrollIntoViewIfNeeded();
      await tile.locator('.image-thumbnail').waitFor();
    }
    await first.scrollIntoViewIfNeeded();
    await thumb.waitFor();
    assert.notEqual(await thumb.locator('img').getAttribute('src'), url);
    await tiles.last().locator('.sized-placeholder').waitFor();
    assert.ok(await tiles.locator('.image-thumbnail').count() < 10);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('前厅改价期间兼任制作岗位，原编辑器继续显示，取消后应用折叠布局', async () => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  try {
    let roles = ['FRONT_DESK_CLERK'];
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '测试前厅', jobRoles: roles, access: { permissions: model.permissions, uiCapabilities: [] },
    } } }));
    await context.route(`**/api/orders/${orderId}/customer-origin`, route => route.fulfill({ json: { success: true, data: null } }));
    model.order = { orderId, orderNo: 'TEST-PAYMENT-LAYOUT', version: 1, status: 'CAKE_BASE', pricingMode: 'MANUAL',
      originalAmountCents: 12000, totalAmountCents: 12000, paymentStatus: 'UNPAID', paymentMethod: 'UNPAID',
      customer: {}, fulfillment: { type: 'PICKUP', requestedReceiveDate: date },
      items: [{ itemId: crypto.randomUUID(), name: '测试蛋糕', productType: 'CAKE', quantity: 1,
        attributes: {}, productionStatus: 'NOT_STARTED', recentNotes: [] }],
    };
    await page.goto(base + '/#/orders/' + orderId);
    await page.getByRole('button', { name: '修改金额' }).click();
    const price = page.getByRole('textbox', { name: '原价（元）' });
    await price.fill('188.50');
    await page.getByText('草稿已保存在本机。', { exact: true }).waitFor();

    roles = ['FRONT_DESK_CLERK', 'DECORATOR'];
    model.permissions.push('ORDER_PRODUCTION_UPDATE');
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await page.locator('.compact-production-detail').waitFor();
    assert.equal(await price.inputValue(), '188.50');
    assert.ok(await page.getByRole('button', { name: '保存修改' }).isEnabled());
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const payment = page.locator('.payment-disclosure');
    await payment.waitFor();
    assert.equal(await payment.evaluate(el => el.open), false);
    await payment.locator('summary').click();
    await payment.getByRole('button', { name: '修改金额' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('纯其他订单在制作详情可编辑岗位可见资料并继续确认送达', async () => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  try {
    model.permissions = ['ORDER_READ', 'ORDER_OTHER_ONLY_MANAGE', 'ORDER_PHONE_READ', 'ORDER_ORDERING_DETAILS_READ'];
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '测试裱花师', jobRoles: ['DECORATOR'], access: { permissions: model.permissions, uiCapabilities: [] },
    } } }));
    model.order = { orderId, orderNo: 'TEST-OTHER', version: 0, status: 'DECORATING',
      customer: { phone: '13900000000' }, fulfillment: { type: 'DELIVERY', requestedReceiveDate: date },
      items: [{ itemId: crypto.randomUUID(), name: '饼干', productType: 'OTHER', quantity: 1,
        attributes: {}, productionStatus: 'COMPLETED', recentNotes: [] }],
    };
    await context.route(`**/api/orders/${orderId}/information`, route => {
      const { changes } = route.request().postDataJSON();
      assert.deepEqual(changes, { phone: '13800000001' });
      model.order.customer.phone = changes.phone; model.order.version++;
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    for (const [path, action, status] of [['production-actions', 'COMPLETE_DECORATION', 'WAITING_DELIVERY'],
      ['fulfillment-actions', 'COMPLETE_DELIVERY', 'COMPLETED']]) {
      await context.route(`**/api/orders/${orderId}/${path}`, route => {
        assert.equal(route.request().postDataJSON().action, action);
        model.order.status = status; model.order.version++;
        return route.fulfill({ json: { success: true, data: model.order } });
      });
    }
    await page.goto('about:blank');
    await page.goto(`${base}/#/orders/${orderId}?from=${encodeURIComponent('#/?date=' + date)}`);
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-phone').waitFor();
    assert.equal(await page.locator('#edit-address, #edit-totalAmount, #edit-memberPhone').count(), 0);
    await page.locator('#edit-phone').fill('13800000001');
    await page.getByRole('button', { name: '保存修改' }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('.item-form').waitFor();
    await page.locator('.item-form').getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '完成装饰', exact: true }).click();
    await page.getByRole('button', { name: '确认送达', exact: true }).click();
    await page.getByRole('button', { name: '确认送达', exact: true }).waitFor({ state: 'detached' });
    assert.equal(model.order.status, 'COMPLETED');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('单岗裱花师完成装饰后回原工作台，有未发布备注时留在详情，兼岗继续交接', async () => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  try {
    const businessPermissions = model.permissions;
    const decoratorPermissions = ['ORDER_READ', 'ORDER_PRODUCTION_UPDATE', 'ORDER_FULFILLMENT_UPDATE', 'ORDER_NOTE_CREATE'];
    let roles = ['DECORATOR'];
    model.permissions = decoratorPermissions;
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '测试裱花师', jobRoles: roles, access: { permissions: model.permissions, uiCapabilities: [] },
    } } }));
    await context.route(`**/api/orders/${orderId}/customer-origin`, route => route.fulfill({ json: { success: true, data: null } }));
    model.order = { orderId, orderNo: 'TEST-RETURN', version: 0, status: 'DECORATING',
      fulfillment: { type: 'DELIVERY', requestedReceiveDate: date, address: '合成配送地址' },
      createdAt: '2026-11-04T08:00:00Z', paymentStatus: 'UNPAID',
      items: [{ itemId: crypto.randomUUID(), name: '草莓蛋糕', productType: 'CAKE', quantity: 1,
        attributes: {}, productionStatus: 'COMPLETED', recentNotes: [] }],
    };
    let fail = true;
    await context.route(`**/api/orders/${orderId}/production-actions`, route => {
      const { action, expectedVersion } = route.request().postDataJSON();
      assert.ok(['COMPLETE_DECORATION', 'REOPEN_PRODUCTION'].includes(action));
      assert.equal(expectedVersion, model.order.version);
      if (fail) return route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
      const status = action === 'COMPLETE_DECORATION' ? 'WAITING_DELIVERY' : 'DECORATING';
      model.order = { ...model.order, status, version: expectedVersion + 1 };
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await context.route(`**/api/orders/${orderId}/fulfillment-actions`, route => {
      const { action, expectedVersion } = route.request().postDataJSON();
      assert.equal(action, 'ROLLBACK_FULFILLMENT');
      assert.equal(expectedVersion, model.order.version);
      model.order = { ...model.order, status: 'WAITING_DELIVERY', version: expectedVersion + 1 };
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    const calendar = '#/?date=2026-11-04&view=month&month=2026-11&expanded=1';
    const detail = `#/orders/${orderId}?${new URLSearchParams({ from: calendar })}`;
    const open = async () => {
      await page.goto('about:blank');
      await page.goto(base + detail);
      await page.getByRole('list', { name: '整单状态进度' }).waitFor();
    };
    const finish = page.getByRole('button', { name: '完成装饰', exact: true });
    const reopen = page.getByRole('button', { name: '退回装饰', exact: true });
    await open();
    await finish.click();
    await page.getByRole('alert').filter({ hasText: /服务|稍后/ }).waitFor();
    assert.equal(new URL(page.url()).hash, detail);
    fail = false;
    await page.locator('.note-panel summary').click();
    const note = page.getByRole('textbox', { name: '备注内容' });
    await note.fill('还没发布的工作备注');
    await finish.click();
    await page.getByText('完成装饰已确认').waitFor();
    await reopen.waitFor();
    assert.equal(new URL(page.url()).hash, detail);
    assert.equal(await note.inputValue(), '还没发布的工作备注');
    assert.equal(await page.getByRole('button', { name: '确认送达', exact: true }).count(), 0);
    await note.fill('');
    model.order.status = 'DECORATING';
    await open();
    await finish.click();
    await page.waitForURL(url => url.hash === calendar);

    for (const [type, confirmation, rollback] of [
      ['DELIVERY', '确认送达', '退回待配送'], ['PICKUP', '确认自提', '退回待自提'],
    ]) {
      model.order.fulfillment.type = type;
      model.order.status = 'WAITING_DELIVERY';
      await open();
      await reopen.waitFor();
      assert.equal(await page.getByRole('button', { name: confirmation, exact: true }).count(), 0);
      page.once('dialog', dialog => dialog.accept());
      await reopen.click();
      await finish.waitFor();
      model.order.status = 'COMPLETED';
      await open();
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: rollback, exact: true }).click();
      await reopen.waitFor();
    }
    model.permissions = [...businessPermissions, ...decoratorPermissions];
    for (const [otherRole, type, confirmation] of [
      ['FRONT_DESK_CLERK', 'DELIVERY', '确认送达'], ['STORE_MANAGER', 'PICKUP', '确认自提'],
    ]) {
      roles = ['DECORATOR', otherRole];
      model.order.fulfillment.type = type;
      model.order.status = 'DECORATING';
      await open();
      await finish.click();
      await page.getByRole('button', { name: confirmation, exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, detail);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

async function openOrderActionFixture(...permissions) {
  const fixture = await createOrderFixture(browser, base);
  const { model, context, page } = fixture;
  model.permissions.push('ORDER_CANCEL', 'ORDER_DELETE', ...permissions);
  model.order = { orderId, orderNo: 'TEST-CONFIRM', version: 1, status: 'CAKE_BASE', paymentStatus: 'UNPAID',
    totalAmountCents: 5000, createdAt: '2026-11-04T08:00:00Z', customer: { phone: '13800000000' },
    fulfillment: { type: 'PICKUP', requestedReceiveDate: date }, items: [
      { itemId: crypto.randomUUID(), name: '测试蛋糕', productType: 'CAKE', quantity: 1, attributes: {},
        recentNotes: [], productionStatus: 'NOT_STARTED' },
    ] };
  await context.route('**/api/orders/stream', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: ready\ndata: {}\n\n',
  }));
  await page.goto('about:blank');
  await page.goto(`${base}/#/orders/${orderId}`);
  return fixture;
}

for (const [action, verb] of [['cancel', '取消'], ['delete', '删除']]) {
  test(`${verb}订单在并发变更后保留原因，按重新核对的版本确认`, async () => {
    const { context, page, model } = await openOrderActionFixture();
    try {
      const calls = [];
      const endpoint = `/api/orders/${orderId}/${action}`;
      await context.route('**' + endpoint, route => {
        calls.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, data: { ...model.order, version: 4,
          ...(action === 'cancel' ? { status: 'CANCELLED' } : { deleted: true }) } } });
      });
      const open = page.getByRole('button', { name: `${verb}订单`, exact: true });
      const confirm = page.getByRole('button', { name: `确认${verb}订单`, exact: true });
      const review = page.getByRole('button', { name: `已核对，继续${verb}`, exact: true });
      const reason = page.getByLabel(`${verb}原因`);
      await open.click();
      await reason.fill('客户已来电');
      async function refresh() {
        const read = page.waitForResponse(response => new URL(response.url()).pathname === `/api/orders/${orderId}`);
        await recoverNetwork(page);
        await read;
      }
      await refresh();
      assert.ok(await confirm.isEnabled());
      for (const version of [2, 3]) {
        model.order = { ...model.order, version, status: version === 2 ? 'LAYER' : 'FROSTING' };
        await refresh();
        await review.waitFor();
        assert.ok(await confirm.isDisabled());
        await reason.press('Enter');
        assert.deepEqual(calls, []);
        assert.equal((await reason.inputValue()).trim(), '客户已来电');
        await review.click();
        assert.ok(await confirm.isEnabled());
      }
      if (action === 'delete') page.once('dialog', dialog => dialog.accept());
      const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint);
      await confirm.click();
      await response;
      assert.deepEqual(calls, [{ expectedVersion: 3, reason: '客户已来电' }]);
    } finally {
      await context.close();
    }
  });
}

test('失去删除权限或订单已完成时收起对应确认表单', async () => {
  const { context, page, model } = await openOrderActionFixture();
  try {
    await page.getByRole('button', { name: '取消订单', exact: true }).click();
    await page.getByRole('button', { name: '删除订单', exact: true }).click();
    const cancel = page.getByRole('button', { name: '确认取消订单', exact: true });
    const remove = page.getByRole('button', { name: '确认删除订单', exact: true });
    await cancel.waitFor();
    await remove.waitFor();
    model.order = { ...model.order, version: 2, status: 'COMPLETED' };
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_DELETE');
    await recoverNetwork(page);
    await cancel.waitFor({ state: 'detached' });
    await remove.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button', { name: '删除订单', exact: true }).count(), 0);
  } finally {
    await context.close();
  }
});

for (const scenario of ['已收款', '未收款', '补读失败', '补读挂起']) {
  test(`付款响应超时后核对结果及离页：${scenario}`, async () => {
    const { context, page, model } = await openOrderActionFixture('ORDER_PAYMENT_UPDATE', 'ORDER_ACTIVITY_READ');
    try {
      const endpoint = `/api/orders/${orderId}`;
      const payments = [];
      let readMode = '正常', heldRead, activityReads = 0;
      await context.route('**' + endpoint, route => {
        if (readMode === '补读挂起') { heldRead = route; return; }
        if (readMode === '补读失败') return route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
        return route.fulfill({ json: { success: true, data: model.order } });
      });
      await context.route('**' + endpoint + '/activities?**', route => {
        activityReads++;
        return route.fulfill({ json: { success: true, data: { items: [], total: 0, page: 1, size: 3 } } });
      });
      await context.route('**' + endpoint + '/payment-status', route => {
        payments.push(route.request().postDataJSON());
        if (payments.length === 1) return;
        model.order = { ...model.order, version: 2, paymentStatus: 'PAID', paymentMethod: 'CASH' };
        return route.fulfill({ json: { success: true, data: model.order } });
      });
      await page.clock.install();
      async function pay() {
        const confirm = page.getByRole('button', { name: '确认已付款', exact: true });
        if (await confirm.isDisabled()) {
          await page.getByRole('checkbox', { name: '现金', exact: true }).click();
        }
        const sent = page.waitForRequest(r => new URL(r.url()).pathname === endpoint + '/payment-status');
        await confirm.click();
        await sent;
      }
      await pay();
      if (scenario === '已收款') {
        model.order = { ...model.order, version: 2, paymentStatus: 'PAID', paymentMethod: 'CASH' };
        await recoverNetwork(page);
        await page.getByRole('button', { name: '修改付款登记' }).waitFor();
      }
      if (scenario.startsWith('补读')) readMode = scenario;
      const fresh = page.waitForRequest(r => new URL(r.url()).pathname === endpoint);
      const log = page.waitForRequest(r => new URL(r.url()).pathname === endpoint + '/activities');
      await page.clock.fastForward(61_000);
      await Promise.all([fresh, log]);
      const gated = page.getByRole('button', { name: '重新读取订单', exact: true });
      const restored = page.getByText('已重新读取订单，请核对当前资料和操作记录后再操作。');
      const logout = page.getByRole('button', { name: '退出登录' });
      if (scenario.startsWith('补读')) {
        await gated.waitFor();
        assert.ok(await page.getByRole('button', { name: '取消订单', exact: true }).isDisabled());
        assert.ok(await logout.isEnabled());
        if (scenario === '补读挂起') {
          await page.getByRole('link', { name: '日历工作台' }).click();
          await page.locator('.calendar-workbench').waitFor();
          assert.ok(heldRead);
          const returnRead = page.waitForRequest(r => new URL(r.url()).pathname === endpoint);
          await page.evaluate(id => { location.hash = '#/orders/' + id; }, orderId);
          await returnRead;
          assert.equal(await page.getByRole('button', { name: '确认已付款', exact: true }).count(), 0);
          await heldRead.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } });
          await page.getByRole('link', { name: '日历工作台' }).click();
          await page.locator('.calendar-workbench').waitFor();
          readMode = '正常';
          await page.evaluate(id => { location.hash = '#/orders/' + id; }, orderId);
          await page.getByRole('button', { name: '确认已付款', exact: true }).waitFor();
          await pay();
        } else {
          await context.route('**/api/orders/stream', route => route.fulfill({ status: 503 }));
          await page.clock.runFor(4000);
          await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
            button.textContent === '重新读取订单' && !button.disabled));
          readMode = '正常';
          await gated.click();
          await restored.waitFor();
          await pay();
        }
      } else {
        await restored.waitFor();
        assert.ok(await logout.isEnabled());
        if (scenario === '已收款') {
          readMode = '补读挂起';
          const nextRead = page.waitForRequest(r => new URL(r.url()).pathname === endpoint);
          await recoverNetwork(page);
          await nextRead;
          assert.ok(await page.getByRole('button', { name: '修改付款登记' }).isEnabled());
        } else await pay();
      }
      assert.equal(payments.length, scenario === '已收款' ? 1 : 2);
      assert.ok(payments.every(body => body.expectedVersion === 1 && body.paymentStatus === 'PAID'));
      assert.ok(activityReads > 0);
    } finally {
      await context.close();
    }
  });
}
