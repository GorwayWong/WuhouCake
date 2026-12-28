import { testBrowserChannel, closeTestContext, closeTestBrowser } from './browserTrace.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { createOrderFixture, orderId } from './orderBrowserFixture.mjs';
import { testJwt } from './testJwt.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
const ok = (route, data) => route.fulfill({ json: { success: true, data } });
const fail = (route, status, code) => route.fulfill({ status, json: { success: false, code } });
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: testBrowserChannel() }); });
after(async () => { await closeTestBrowser(browser); });

test('共享 Cookie 换员工后旧标签页不重发订单修改且必须重新登录', async () => {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model, errors } = fixture;
  try {
    await fixture.complete();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.waitForURL('**/#/?date=*');
    await page.evaluate(() => { location.hash = '#/orders/new'; });
    await page.locator('#customerName').fill('员工 A 的录单草稿');
    const alice = testJwt('test', { sub: 'alice' });
    const bob = testJwt('login', { sub: 'bob', sid: 'bob-session' });
    const formerWrites = [], refreshes = [];
    let expireAlice = false;
    await context.addCookies([{ name: 'wuhoucake_refresh', value: 'alice', domain: new URL(base).hostname, path: '/api/auth', httpOnly: true }]);
    await context.route('**/api/auth/refresh', async route => {
      const cookie = await route.request().headerValue('cookie') ?? '';
      refreshes.push(cookie);
      return cookie.includes('wuhoucake_refresh=bob') ? ok(route, { accessToken: bob, expiresIn: 3600 }) : fail(route, 401, 'AUTHENTICATION_FAILED');
    });
    await context.route('**/api/auth/login', route => {
      assert.equal(route.request().postDataJSON().employeeNumber, 'BOB');
      return route.fulfill({ headers: { 'set-cookie': 'wuhoucake_refresh=bob; Path=/api/auth; HttpOnly' },
        json: { success: true, data: { accessToken: bob, expiresIn: 3600 } } });
    });
    await context.route('**/api/me', route => {
      const isBob = route.request().headers().authorization === `Bearer ${bob}`;
      return ok(route, { accountId: isBob ? 'bob' : 'alice', nickname: isBob ? '员工 B' : '员工 A', jobRoles: ['FRONT_DESK'],
        access: { permissions: model.permissions, uiCapabilities: [] } });
    });
    await context.route(`**/api/orders/${orderId}/information`, route => {
      const bearer = route.request().headers().authorization;
      assert.ok(expireAlice);
      if (route.request().frame().page() === page) formerWrites.push(bearer);
      if (bearer === `Bearer ${alice}`) return fail(route, 401, 'AUTHENTICATION_FAILED');
      model.order = { ...model.order, version: model.order.version + 1, customer: { ...model.order.customer, phone: route.request().postDataJSON().changes.phone } };
      return ok(route, model.order);
    });
    await page.evaluate(id => { location.hash = '#/orders/' + id; }, orderId);
    await page.getByRole('button', { name: '保存草稿并退出' }).click();
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    await page.locator('#edit-phone').fill('13900008888');
    const second = await context.newPage();
    await second.goto(`${base}/#/orders/${orderId}`);
    await second.getByLabel('员工工号').fill('BOB');
    await second.locator('input[name="password"]').fill('test-password');
    await second.getByRole('button', { name: '登录工作台' }).click();
    await second.getByText('员工 B', { exact: true }).waitFor();
    expireAlice = true;
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByText('当前标签页的登录会话已变更，请重新登录。').waitFor();
    await page.getByRole('heading', { name: '员工登录', exact: true }).waitFor();
    assert.deepEqual(formerWrites, [`Bearer ${alice}`]);
    assert.ok(refreshes.some(cookie => cookie.includes('wuhoucake_refresh=bob')));
    assert.equal(model.order.customer.phone, '13800000000');
    assert.equal((await fixture.saved()).value.customerName, '员工 A 的录单草稿');
    await second.getByRole('button', { name: '编辑资料', exact: true }).click();
    await second.locator('#edit-phone').fill('13900009999');
    const savedByBob = second.waitForResponse(response => response.url().endsWith('/information') && response.ok());
    await second.getByRole('button', { name: '保存修改', exact: true }).click();
    await savedByBob;
    assert.equal(model.order.customer.phone, '13900009999');
    assert.deepEqual(errors, []);
  } finally { await closeTestContext(context); }
});

test('旧标签页退出携带本页会话，遇到换班只清本页并保留新员工的 Cookie', async t => {
  const { context, page, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await page.goto(base + '/?case=stale-logout#/');
  await page.getByText('alice', { exact: true }).waitFor();
  await context.addCookies([{ name: 'wuhoucake_refresh', value: 'bob', domain: new URL(base).hostname, path: '/api/auth', httpOnly: true }]);
  let session;
  await context.route('**/api/auth/logout', async route => {
    session = route.request().headers()['x-wuhou-session-id'];
    return fail(route, 409, 'SESSION_CHANGED');
  });
  const response = page.waitForResponse(r => r.url().endsWith('/auth/logout'));
  await page.getByRole('button', { name: '退出登录' }).click();
  await response;
  assert.equal(session, 'session');
  await page.getByRole('heading', { name: '员工登录' }).waitFor();
  await page.getByText('当前标签页的登录会话已变更，请重新登录。').waitFor();
  assert.equal((await context.cookies()).find(c => c.name === 'wuhoucake_refresh')?.value, 'bob');
  assert.deepEqual(errors, []);
});

test('退出请求已发出但清理 Cookie 的响应迟到时，另一页登录仍保留新会话', async t => {
  const { context, page, errors } = await createOrderFixture(browser, base);
  const release = Promise.withResolvers();
  t.after(async () => { release.resolve(); await closeTestContext(context); });
  await page.goto(base + '/?case=delayed-logout#/');
  await page.getByText('alice', { exact: true }).waitFor();
  const next = await context.newPage();
  await context.route('**/api/auth/refresh', route => fail(route, 401, 'AUTHENTICATION_FAILED'));
  await next.goto(base + '/?case=next-login#/');
  await next.getByLabel('员工工号').fill('BOB');
  await next.getByLabel('登录密码').fill('test-password');
  const cookies = value => ({ 'set-cookie': 'wuhoucake_refresh=' + value + '; Path=/api/auth; HttpOnly' });
  await context.route('**/api/auth/logout', async route => {
    await release.promise;
    await route.fulfill({ headers: cookies('; Max-Age=0'), json: { success: true, data: null } });
  });
  await context.route('**/api/auth/login', route => route.fulfill({ headers: cookies('new'),
    json: { success: true, data: { accessToken: testJwt('new', { sid: 'next' }), expiresIn: 3600 } } }));
  const sent = page.waitForRequest(r => r.url().endsWith('/auth/logout'));
  await page.getByRole('button', { name: '退出登录' }).click();
  await sent;
  await next.getByRole('button', { name: '登录工作台' }).click();
  // 等待登录已排队或已经完成，再交付旧页面的清理响应。
  await next.waitForFunction(async () => !!document.querySelector('button[aria-label="退出登录"]')
    || (await navigator.locks.query()).pending.some(lock => lock.name === 'wuhou:auth-cookie'));
  release.resolve();
  await page.getByRole('heading', { name: '员工登录' }).waitFor();
  await next.getByRole('button', { name: '退出登录' }).waitFor();
  assert.equal((await context.cookies()).find(c => c.name === 'wuhoucake_refresh')?.value, 'new');
  assert.deepEqual(errors, []);
});

test('退出响应体不响应取消时释放会话锁，保留原账号并允许再次退出', async t => {
  const { context, page, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await page.clock.install();
  await page.goto(base + '/?case=logout-timeout#/');
  await page.getByText('alice', { exact: true }).waitFor();
  await context.route('**/api/auth/logout', route => ok(route, null));
  await page.evaluate(() => {
    const json = Response.prototype.json;
    Response.prototype.json = function () {
      if (this.url.endsWith('/auth/logout') && !window.logoutStalled) {
        window.logoutStalled = true;
        return new Promise(() => {});
      }
      return json.call(this);
    };
  });
  const button = page.getByRole('button', { name: '退出登录' });
  await button.click();
  await page.waitForFunction(() => window.logoutStalled);
  await page.clock.fastForward(15_001);
  await page.getByText(/连接登录服务超时/).waitFor();
  await page.getByText('alice', { exact: true }).waitFor();
  await button.click();
  await page.getByRole('heading', { name: '员工登录' }).waitFor();
  assert.deepEqual(errors, []);
});

for (const payment of [false, true]) {
  test(`离线${payment ? '登记付款' : '创建订单'}立即结束本次请求，重连不自动写入`, async t => {
    const { context, page, model, complete, errors } = await createOrderFixture(browser, base);
    t.after(() => closeTestContext(context));
    await complete();
    const create = page.getByRole('button', { name: '创建订单', exact: true });
    if (payment) {
      await create.click();
      await page.waitForURL('**/#/?date=*');
      model.permissions.push('ORDER_PAYMENT_UPDATE');
      model.order.totalAmountCents = 12800;
      await page.goto(base + '/?case=offline-payment#/orders/' + orderId);
      await page.getByRole('checkbox', { name: '现金', exact: true }).click();
    }
    let attempts = 0;
    const path = payment ? `**/api/orders/${orderId}/payment-status` : '**/api/orders';
    await context.route(path, route => { attempts++; return route.abort('internetdisconnected'); });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const failed = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === path.slice(2));
    await (payment ? page.getByRole('button', { name: '确认已付款', exact: true }) : create).click();
    await failed;
    await page.waitForFunction(() => !document.querySelector('button[aria-label="退出登录"]')?.disabled);
    assert.equal(attempts, 1);
    const read = page.waitForResponse(r => r.url().endsWith('/api/me'));
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await read;
    assert.equal(attempts, 1);
    assert.equal(model.order?.paymentStatus ?? 'UNPAID', 'UNPAID');
    assert.equal(model.createCalls.length, payment ? 1 : 0);
    assert.deepEqual(errors, []);
  });
}

const submissionId = '20000000-0000-4000-8000-000000000001';
const ownerId = '30000000-0000-4000-8000-000000000001';
const phone = '13700008888';
const address = '合成配送地址';
const amount = '128.00';
const original = { phone, memberPhone: null, fulfillmentType: 'DELIVERY', address, requestedReceiveAt: '2026-11-30T10:00:00Z',
  items: [{ itemId: orderId, name: '合成蛋糕', productType: 'CAKE', quantity: 1, attributes: { size: '6' } }] };
const detail = { submission: { id: submissionId, ownerId, ownerName: '合成客服', version: 1, status: 'PENDING',
  original, reviewed: { content: original, totalAmountCents: 12800, creditedEmployeeId: ownerId, plannedHandoffAt: original.requestedReceiveAt, plannedFinishAt: '2026-11-30T09:00:00Z' },
  createdAt: '2026-11-13T10:00:00Z' }, duplicates: [], duplicateCheckToken: 'test',
  activities: [{ id: 1, type: 'REVIEWED', actorName: '合成审核历史', createdAt: '2026-11-13T10:00:00Z', details: {} }] };
const detailPath = `**/api/customer-submissions/${submissionId}`;

test('填单深链接等待账号权限，无权时不请求详情', async t => {
  const { context, page, model } = await submissionFixture(t);
  let reads = 0;
  const profile = Promise.withResolvers();
  await context.route('**/api/me', async route => {
    await profile.promise;
    return ok(route, { accountId: model.account, nickname: '合成测试', jobRoles: ['DECORATOR'], access: { permissions: ['ORDER_READ'], uiCapabilities: [] } });
  });
  await context.route(detailPath, route => { reads++; return ok(route, detail); });
  const waitingForProfile = page.waitForRequest(request => request.url().endsWith('/api/me'));
  await page.goto(`${base}/?case=denied#/customer-submissions/${submissionId}`);
  await waitingForProfile;
  assert.equal(reads, 0);
  profile.resolve();
  await page.getByText('当前账号不能查看客户填单。', { exact: true }).waitFor();
  assert.equal(reads, 0);
  assert.equal(await page.locator('#phone').count(), 0);
});

async function submissionFixture(t) {
  const fixture = await createOrderFixture(browser, base);
  const { context, page, model } = fixture;
  t.after(() => closeTestContext(context));
  model.permissions.push('CUSTOMER_SUBMISSION_PROCESS', 'EMPLOYEE_DIRECTORY_READ');
  await context.route('**/api/employees/options**', route => ok(route, [{ accountId: ownerId, nickname: '合成员工', employeeNumber: 'T001', status: 'ACTIVE' }]));
  await page.clock.install();
  return fixture;
}

test('重置二维码写入后响应丢失，补读失败释放导航且不可重复重置，补读成功只显示新码', async t => {
  const { context, page, model, errors } = await submissionFixture(t);
  model.permissions.push('CUSTOMER_ENTRY_MANAGE');
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const writes = [];
  let unavailable = false;
  const url = code => base + '/#/fill/' + code;
  await context.route('**/api/customer-submissions?*', route => ok(route, { items: [], total: 0, page: 1, size: 20 }));
  await context.route('**/api/customer-submissions/entry?*', async route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON().action);
      unavailable = true;
      await release.promise;
      return route.abort().catch(() => {});
    }
    if (unavailable) return fail(route, 503, 'SERVICE_UNAVAILABLE');
    return ok(route, { ownerId: model.account, ownerName: '客服甲', enabled: true, ownerEligible: true, url: url(writes.length ? 'new' : 'old') });
  });
  await page.goto(base + '/?case=qr-reset#/customer-submissions');
  await page.getByText('填单二维码管理', { exact: true }).click();
  const open = page.getByRole('link', { name: '打开客户填写页面' });
  const download = page.getByRole('link', { name: '下载二维码' });
  await download.waitFor();
  assert.equal(await open.getAttribute('href'), url('old'));
  const reset = page.getByRole('button', { name: '重置二维码' });
  page.once('dialog', dialog => dialog.accept());
  const started = page.waitForRequest(r => r.url().includes('/entry?') && r.method() === 'POST');
  await reset.click();
  await started;
  assert.equal(await download.count(), 0);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.clock.fastForward(60_001);
  await page.getByRole('heading', { name: '客服甲 · 状态待确认', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '退出登录' }).isEnabled(), true);
  assert.equal(await reset.isDisabled(), true);
  assert.equal(await open.count(), 0);
  unavailable = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await download.waitFor();
  assert.equal(await open.getAttribute('href'), url('new'));
  assert.deepEqual(writes, ['RESET']);
  assert.deepEqual(errors, []);
});

async function openSubmission(page, errors) {
  await page.goto(`${base}/?case=submission#/customer-submissions/${submissionId}`);
  await page.getByRole('heading', { name: '客服核对结果' }).waitFor().catch(async error => {
    throw new Error(`填单详情未打开，页面错误 ${JSON.stringify(errors)}，正文 ${await page.locator('body').innerText()}`, { cause: error });
  });
  assert.equal(await page.locator('#phone').inputValue(), phone);
  assert.equal(await page.locator('#totalAmount').inputValue(), amount);
  await page.getByText('合成审核历史').waitFor();
}

for (const [status, code, message] of [[403, 'FORBIDDEN', '当前账号不能查看客户填单。'],
  [404, 'SUBMISSION_NOT_FOUND', '填单不存在，请返回列表重新查看。']]) {
  test(`详情轮询收到 ${status} 后清除敏感展示并忽略迟到写入响应`, async t => {
    const { context, page, model, errors } = await submissionFixture(t);
    let denied = false, releaseWrite, profileReads = 0;
    await context.route('**/api/me', route => {
      profileReads++;
      return ok(route, { accountId: model.account, nickname: '合成测试', jobRoles: ['FRONT_DESK'], access: {
        permissions: denied && status === 403 ? model.permissions.filter(permission => permission !== 'CUSTOMER_SUBMISSION_PROCESS') : model.permissions, uiCapabilities: [] } });
    });
    await context.route(detailPath, route => {
      if (route.request().method() === 'PATCH') return new Promise(resolve => {
        releaseWrite = async () => { await ok(route, detail); resolve(); };
      });
      return denied ? fail(route, status, code) : ok(route, detail);
    });
    await openSubmission(page, errors);
    const writing = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith(submissionId));
    await page.getByRole('button', { name: '暂存核对结果' }).click();
    await writing;
    const readsBeforeDenial = profileReads;
    denied = true;
    const rejectedRead = page.waitForResponse(response => response.status() === status && response.request().method() === 'GET' && response.url().endsWith(submissionId));
    await page.clock.runFor(16_000);
    await rejectedRead;
    if (status === 403) await page.getByText(message, { exact: true }).waitFor();
    else await page.getByRole('alert').filter({ hasText: message }).waitFor();
    assert.ok(releaseWrite);
    const lateWrite = page.waitForResponse(response => response.ok() && response.request().method() === 'PATCH' && response.url().endsWith(submissionId));
    await releaseWrite();
    await lateWrite;
    await page.clock.runFor(100);
    assert.equal(await page.getByText(phone, { exact: true }).count(), 0);
    assert.equal(await page.getByText(address, { exact: true }).count(), 0);
    assert.equal(await page.getByText('合成审核历史', { exact: true }).count(), 0);
    assert.equal(await page.locator('#totalAmount').count(), 0);
    assert.equal(await page.getByRole('button', { name: '确认接单' }).count(), 0);
    assert.equal(profileReads - readsBeforeDenial, status === 403 ? 1 : 0);
    assert.deepEqual(errors, []);
  });
}

test('确认被拒但详情可读，后续读取 503 仍保留核对草稿', async t => {
  const { context, page, errors } = await submissionFixture(t);
  let detailReads = 0, unavailable = false;
  await context.route(detailPath, route => {
    detailReads++;
    return unavailable ? fail(route, 503, 'SERVICE_UNAVAILABLE') : ok(route, detail);
  });
  await context.route(detailPath + '/confirm', route => fail(route, 403, 'FORBIDDEN'));
  await openSubmission(page, errors);
  const reread = page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith(submissionId));
  await page.getByRole('button', { name: '确认接单' }).click();
  await reread;
  await page.getByText('当前账号不能执行此操作。', { exact: true }).waitFor();
  assert.ok(detailReads >= 2);
  await page.locator('#address').fill('未保存核对地址');
  unavailable = true;
  const failed = page.waitForResponse(response => response.status() === 503 && response.url().endsWith(submissionId));
  await page.clock.fastForward(15_001);
  await failed;
  await page.clock.fastForward(3000);
  assert.equal(await page.locator('#address').inputValue(), '未保存核对地址');
  assert.ok(await page.getByRole('button', { name: '暂存核对结果' }).isEnabled());
  assert.deepEqual(errors, []);
});

test('客户填单列表明确撤权后隐藏旧资料和待确认数量，重新获权后补读', async t => {
  const { context, page, model, errors } = await submissionFixture(t);
  let permission = true, status = 200;
  await context.route('**/api/me', route => ok(route, {
    accountId: model.account, nickname: '合成测试', jobRoles: ['FRONT_DESK'],
    access: { permissions: model.permissions.filter(p => permission || p !== 'CUSTOMER_SUBMISSION_PROCESS'), uiCapabilities: [] },
  }));
  await context.route(/\/api\/customer-submissions\?/, route => status === 200
    ? ok(route, { items: [detail], total: 1, page: 1, size: 20 })
    : fail(route, status, status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE'));
  await context.route('**/api/customer-submissions/pending-count', route => ok(route, { count: 1 }));
  await page.goto(base + '/?case=list-revocation#/customer-submissions');
  await page.getByText(phone, { exact: true }).waitFor();
  await page.getByLabel('1 份待处理填单').waitFor();

  status = 503;
  const unavailable = page.waitForResponse(r => r.url().includes('/customer-submissions?') && r.status() === 503);
  await page.getByRole('button', { name: '刷新列表' }).click();
  await unavailable;
  assert.equal(await page.getByText(phone, { exact: true }).count(), 1);
  await page.clock.runFor(12_000);
  await page.getByRole('alert').waitFor();

  permission = false;
  status = 403;
  await page.getByRole('button', { name: '刷新列表' }).click();
  await page.getByText('当前账号不能查看客户填单。').waitFor();
  assert.equal(await page.getByText(phone, { exact: true }).count(), 0);
  assert.equal(await page.getByLabel('1 份待处理填单').count(), 0);

  permission = true;
  status = 200;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText(phone, { exact: true }).waitFor();
  await page.getByLabel('1 份待处理填单').waitFor();
  assert.deepEqual(errors, []);
});

test('SSE 403 暂停重连，旧订单响应不能恢复显示，重新获权后补读', async t => {
  const fixture = await submissionFixture(t);
  const { context, page, model, errors } = fixture;
  await fixture.complete();
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  await page.waitForURL('**/#/?date=*');
  let permission = true, status = 200, connections = 0, reads = 0;
  await context.route('**/api/me', route => ok(route, {
    accountId: model.account, nickname: '合成测试', jobRoles: ['FRONT_DESK'],
    access: { permissions: model.permissions.filter(p => permission || p !== 'ORDER_READ'), uiCapabilities: [] },
  }));
  await context.route('**/api/orders/stream', route => {
    connections++;
    return status === 200 ? route.fulfill({ contentType: 'text/event-stream', body: 'event: ready\ndata: {}\n\n' })
      : fail(route, status, 'FORBIDDEN');
  });
  const late = Promise.withResolvers(), started = Promise.withResolvers();
  let holdRead = false;
  await context.route(`**/api/orders/${orderId}`, async route => {
    reads++;
    if (holdRead) { started.resolve(); await late.promise; }
    await ok(route, model.order).catch(() => {});
  });
  await page.goto(base + '/?case=stream-revocation#/orders/' + orderId);
  await page.getByRole('button', { name: '编辑资料', exact: true }).waitFor();
  holdRead = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await started.promise;
  permission = false;
  status = 403;
  await page.clock.runFor(2000);
  await page.getByText('当前账号不能查看订单。').waitFor();
  late.resolve();
  await page.clock.runFor(70_000);
  assert.equal(await page.getByRole('button', { name: '编辑资料', exact: true }).count(), 0);
  const deniedConnections = connections;
  await page.clock.runFor(70_000);
  assert.equal(connections, deniedConnections);

  holdRead = false;
  permission = true;
  status = 200;
  const readsBefore = reads;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: '编辑资料', exact: true }).waitFor();
  assert.ok(connections > deniedConnections);
  assert.ok(reads > readsBefore);
  assert.deepEqual(errors, []);
});

test('确认填单后迟到的旧版本读取保留正式订单，同版本仍更新查重结果', async t => {
  const { context, page, errors } = await submissionFixture(t);
  let latest = structuredClone(detail);
  latest.submission.reviewed.attributionMode = 'CONFIRMER';
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let hold = false;
  await context.route(detailPath, async route => {
    const snapshot = structuredClone(latest);
    if (hold) { hold = false; started.resolve(); await release.promise; }
    await ok(route, snapshot);
  });
  await context.route(detailPath + '/confirm', route => {
    latest = { ...latest, submission: { ...latest.submission, status: 'CONFIRMED', orderId, version: 2 } };
    return ok(route, latest);
  });
  await openSubmission(page, errors);
  latest.duplicates = [{ kind: 'ORDER', id: orderId, orderNo: 'TEST-DUP', status: 'CAKE_BASE', phone, items: [],
    requestedReceiveAt: original.requestedReceiveAt, requiresAcknowledgement: true }];
  latest.duplicateCheckToken = 'first-match';
  await page.clock.fastForward(15_001);
  const acknowledge = page.getByRole('checkbox', { name: /已核实/ });
  await acknowledge.check();
  latest.duplicateCheckToken = 'changed-match';
  await page.clock.fastForward(15_001);
  await page.waitForFunction(() => document.querySelector('.submission-warning input')?.checked === false);
  await acknowledge.check();
  hold = true;
  await page.clock.fastForward(15_001);
  await started.promise;
  await page.getByRole('button', { name: '确认接单', exact: true }).click();
  const link = page.getByRole('link', { name: '查看正式订单' });
  await link.waitFor();
  const read = page.waitForResponse(r => r.url().endsWith(submissionId) && r.request().method() === 'GET');
  release.resolve();
  await (await read).finished();
  await page.clock.runFor(100);
  assert.equal(await page.locator('h1').innerText(), '已确认填单');
  assert.equal(await link.count(), 1);
  assert.deepEqual(errors, []);
});

test('待处理数读取失败后标明未知，恢复后区分零份与非零份，撤权时隐藏入口', async t => {
  const { context, page, model, errors } = await submissionFixture(t);
  let count = 0, status = 503;
  await context.route('**/api/me', route => ok(route, { accountId: model.account, nickname: status === 403 ? '已撤回权限的合成客服' : '合成客服', jobRoles: ['FRONT_DESK'],
    access: { permissions: model.permissions.filter(p => status !== 403 || p !== 'CUSTOMER_SUBMISSION_PROCESS'), uiCapabilities: [] } }));
  const pendingPath = '**/api/customer-submissions/pending-count';
  await context.route(pendingPath, route => status === 200 ? ok(route, { count }) : fail(route, status, status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE'));
  const response = () => page.waitForResponse(r => r.url().endsWith('/pending-count'));
  const first = response();
  await page.goto(base + '/?case=pending-unknown#/');
  await first;
  await page.clock.runFor(6000);
  const unknown = page.getByLabel('待处理填单数量暂不可用');
  await unknown.waitFor({ timeout: 3000 });
  const nav = page.locator('a[href="#/customer-submissions"]');
  async function poll() {
    const next = response();
    await page.clock.fastForward(30_001);
    await (await next).finished();
    await page.clock.runFor(100);
  }
  status = 200;
  await poll();
  assert.equal(await nav.innerText(), '客户填单');
  count = 7;
  await poll();
  await page.getByLabel('7 份待处理填单').waitFor();
  status = 503;
  await poll();
  await page.clock.runFor(6000);
  await unknown.waitFor();
  assert.equal(await page.getByLabel('7 份待处理填单').count(), 0);
  status = 403;
  await poll();
  await nav.waitFor({ state: 'detached' });
  await page.getByText('已撤回权限的合成客服', { exact: true }).waitFor();
  status = 200; count = 2;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByLabel('2 份待处理填单').waitFor();
  assert.deepEqual(errors, []);
});

for (const { name, button, hungMethod, writes: expectedWrites } of [
  { name: '暂存', button: '暂存核对结果', hungMethod: 'PATCH', writes: ['PATCH'] },
  { name: '确认前暂存', button: '确认接单', hungMethod: 'PATCH', writes: ['PATCH'] },
  { name: '确认', button: '确认接单', hungMethod: 'POST', writes: ['PATCH', 'POST'] },
  { name: '删除', button: '删除未确认填单', hungMethod: 'DELETE', writes: ['DELETE'] },
]) {
  test(`员工填单${name}写请求挂起时释放全局锁，保留输入并等待核对`, async t => {
    const { context, page, errors } = await submissionFixture(t);
    const release = Promise.withResolvers(), writes = [];
    t.after(() => release.resolve());
    let latest = structuredClone(detail);
    const write = async route => {
      const method = route.request().method();
      if (method === 'GET') return ok(route, latest);
      writes.push(method);
      if (method === hungMethod) { await release.promise; return route.abort().catch(() => {}); }
      latest = { ...latest, submission: { ...latest.submission, version: latest.submission.version + 1,
        reviewed: route.request().postDataJSON().review } };
      return ok(route, latest);
    };
    await context.route(detailPath, write);
    await context.route(detailPath + '/confirm', write);
    await openSubmission(page, errors);
    const input = page.locator('#address');
    await input.fill('写入未确认时保留的配送地址');
    await page.getByText('草稿已保存在本机。', { exact: true }).waitFor();
    if (hungMethod === 'DELETE') page.once('dialog', dialog => dialog.accept());
    const request = page.waitForRequest(r => r.url().includes(submissionId) && r.method() === hungMethod);
    await page.getByRole('button', { name: button, exact: true }).click();
    await request;
    const logout = page.getByRole('button', { name: '退出登录', exact: true });
    assert.equal(await logout.isDisabled(), true);
    await page.clock.fastForward(59_000);
    assert.equal(await logout.isDisabled(), true);
    await page.clock.fastForward(2_000);
    const verify = page.getByRole('button', { name: '核对最新结果', exact: true });
    await verify.waitFor();
    await page.waitForFunction(() => !document.querySelector('button[aria-label="退出登录"]').disabled);
    assert.equal(await input.inputValue(), '写入未确认时保留的配送地址');
    for (const name of ['暂存核对结果', '确认接单']) {
      assert.equal(await page.getByRole('button', { name, exact: true }).isDisabled(), true);
    }
    await page.clock.fastForward(61_000);
    assert.deepEqual(writes, expectedWrites);
    await verify.click();
    await verify.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '写入未确认时保留的配送地址');
    assert.deepEqual(writes, expectedWrites);
    if (name === '确认前暂存') {
      await page.reload();
      await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
      assert.equal(await input.inputValue(), '写入未确认时保留的配送地址');
    }
    assert.deepEqual(errors, []);
  });
}

const reportPath = '/api/admin/orders';
const paymentPath = '/api/orders/workbench/payment-orders';
const reportPage = (orderNo, page, deleted = false) => ({
  items: [{ orderId, orderNo, receiveDate: '2026-11-05', status: 'CAKE_BASE', paymentStatus: 'UNPAID',
    deleted, phone, customerName: '合成客户', totalAmountCents: '52000', matchingQuantity: 1, cakeQuantity: 1, products: '合成蛋糕' }],
  totals: { orderCount: 1, matchingQuantity: 1, cakeQuantity: 1, unclassifiedCakeQuantity: 0,
    totalAmountCents: '52000', paidAmountCents: '0', unpaidAmountCents: '52000', missingAmountOrders: 0 },
  sizes: [], employees: [], page, size: 10,
});
const paymentPage = (orderNo, page) => ({ page, total: 1, orders: [{ orderId, orderNo, calendarDate: '2026-11-05',
  amountCents: '52000', paymentStatus: 'UNPAID', status: 'CAKE_BASE' }] });
const focusWorkspace = page => page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));

for (const source of ['账号撤回导出权限', '明细返回 403']) {
  test(`付款导出遇到${source}，紧接着完成的文件不会保存`, async t => {
    const { context, page, model, errors } = await createOrderFixture(browser, base);
    t.after(() => closeTestContext(context));
    model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
    const denyList = source === '明细返回 403';
    let revoked = false;
    await context.route('**/workbench/payment-orders?**', route => revoked && denyList
      ? fail(route, 403, 'FORBIDDEN') : ok(route, paymentPage('A001', 1)));
    await context.route('**/workbench/payment-orders/export?**', route => route.fulfill({
      headers: { 'X-Test-Export': 'payment' }, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'synthetic download',
    }));
    await page.addInitScript(denyList => {
      const blob = Response.prototype.blob, json = Response.prototype.json;
      window.paymentDownloads = 0;
      document.addEventListener('click', e => { if (e.target.download) window.paymentDownloads++; }, true);
      Response.prototype.blob = async function () {
        const file = await blob.call(this);
        if (this.headers.get('X-Test-Export') === 'payment') {
          await new Promise(resolve => { window.releasePaymentFile = resolve; });
          window.paymentFileReleased = true;
        }
        return file;
      };
      Response.prototype.json = async function () {
        const body = await json.call(this);
        const denied = denyList ? this.url.includes('/payment-orders?') && this.status === 403
          : this.url.endsWith('/api/me') && !body.data.access.permissions.includes('ORDER_EXPORT');
        // 在下一个任务释放已读完的文件，不等待 React 更新按钮或卸载组件。
        if (denied && window.releasePaymentFile) setTimeout(window.releasePaymentFile, 0);
        return body;
      };
    }, denyList);
    await page.goto(base + '/?case=payment-race#/payment-orders?date=2026-11-05&kind=RECEIPT');
    await page.getByRole('button', { name: '导出全部 Excel' }).click();
    await page.waitForFunction(() => !!window.releasePaymentFile);
    revoked = true;
    if (!denyList) model.permissions = model.permissions.filter(p => p !== 'ORDER_EXPORT');
    await focusWorkspace(page);
    await page.waitForFunction(() => window.paymentFileReleased);
    await page.getByRole('button', { name: /导出全部 Excel|正在生成/ }).waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.paymentDownloads), 0);
    assert.deepEqual(errors, []);
  });
}

test('付款明细仅收回客户权限后立即隐藏会员号，保留订单金额', async t => {
  const { context, page, model } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
  const refresh = Promise.withResolvers();
  t.after(() => refresh.resolve());
  const phone = '13800000000';
  let revoked = false;
  await context.route('**/workbench/payment-orders?**', async route => {
    const data = paymentPage('A001', 1);
    Object.assign(data.orders[0], { paymentStatus: 'PAID', memberPhone: phone });
    if (revoked) await refresh.promise;
    await ok(route, data);
  });
  await page.goto(base + '/#/payment-orders?date=2026-11-05&kind=RECEIPT');
  await page.reload();
  await page.getByText(phone, { exact: true }).waitFor();
  const button = page.getByRole('button', { name: '导出全部 Excel' });
  await button.waitFor();
  revoked = true;
  model.permissions = model.permissions.filter(permission => permission !== 'ORDER_CUSTOMER_READ');
  await focusWorkspace(page);
  await button.waitFor({ state: 'detached' });
  assert.equal(await page.getByText(phone, { exact: true }).count(), 0);
  refresh.resolve();
  await page.getByText('¥520.00', { exact: true }).waitFor();
  assert.equal(await page.getByText(phone, { exact: true }).count(), 0);
  assert.equal(await button.count(), 0);
});

for (const removed of ['ORDER_CUSTOMER_READ', 'ORDER_EXPORT']) {
  test(`付款导出 403 后主动刷新账号和明细，撤回 ${removed}`, async t => {
    const { context, page, model } = await createOrderFixture(browser, base);
    t.after(() => closeTestContext(context));
    model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
    const phone = '13800000000';
    let denied = false;
    await context.route('**/workbench/payment-orders?**', route => {
      const data = paymentPage(denied ? 'A002' : 'A001', 1);
      Object.assign(data.orders[0], { paymentStatus: 'PAID',
        memberPhone: model.permissions.includes('ORDER_CUSTOMER_READ') ? phone : null });
      return ok(route, data);
    });
    await context.route('**/workbench/payment-orders/export?**', route => {
      denied = true;
      model.permissions = model.permissions.filter(permission => permission !== removed);
      return fail(route, 403, 'FORBIDDEN');
    });
    await page.goto(base + '/?case=payment-export-denied#/payment-orders?date=2026-11-05&kind=RECEIPT');
    await page.getByText(phone, { exact: true }).waitFor();
    const button = page.getByRole('button', { name: '导出全部 Excel' });
    await Promise.all([
      page.waitForRequest(req => denied && new URL(req.url()).pathname === '/api/me', { timeout: 5000 }),
      page.waitForRequest(req => denied && new URL(req.url()).pathname === paymentPath, { timeout: 5000 }),
      button.click(),
    ]);
    await page.getByText('A002', { exact: true }).waitFor();
    await page.getByText('当前账号不能执行此操作。', { exact: true }).waitFor();
    await page.getByRole('button', { name: /导出全部 Excel|正在生成/ }).waitFor({ state: 'detached' });
    assert.equal(await page.getByText(phone, { exact: true }).count(), removed === 'ORDER_CUSTOMER_READ' ? 0 : 1);
    assert.equal(await page.getByText('¥520.00', { exact: true }).count(), 1);
  });
}

for (const restored of [true, false]) {
  test(`付款导出 403 后查权连续 503，重试确认${restored ? '有权限才恢复下载' : '已撤权则继续隐藏导出'}`, async t => {
    const { context, page, model } = await createOrderFixture(browser, base);
    t.after(() => closeTestContext(context));
    model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
    let unavailable = false, failures = 0, exports = 0;
    await context.route('**/api/me', route => {
      if (unavailable) {
        failures++;
        return fail(route, 503, 'SERVICE_UNAVAILABLE');
      }
      return ok(route, { accountId: model.account, nickname: model.account, jobRoles: ['FRONT_DESK'],
        access: { permissions: model.permissions, uiCapabilities: [] } });
    });
    await context.route('**/workbench/payment-orders?**', route => ok(route, paymentPage('A001', 1)));
    await context.route('**/workbench/payment-orders/export?**', route => {
      if (++exports === 1) {
        unavailable = true;
        return fail(route, 403, 'FORBIDDEN');
      }
      return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'test' });
    });
    await page.goto(base + '/?case=payment-export-recheck#/payment-orders?date=2026-11-05&kind=SHIPPING_UNPAID');
    const button = page.getByRole('button', { name: '导出全部 Excel' });
    await button.click();
    const retry = page.getByRole('alert').filter({ hasText: '服务暂时不可用' }).getByRole('button', { name: '重试' });
    await retry.waitFor();
    assert.equal(failures, 3);
    assert.equal(await page.getByText('¥520.00', { exact: true }).count(), 1);
    assert.equal(await button.count(), 0);
    assert.equal(exports, 1);
    if (!restored) model.permissions = model.permissions.filter(p => p !== 'ORDER_EXPORT');
    unavailable = false;
    await retry.click();
    await retry.waitFor({ state: 'detached' });
    if (restored) {
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
      assert.equal(download.suggestedFilename(), '当天出货未付款订单-2026-11-05.xlsx');
      assert.equal(exports, 2);
    } else {
      assert.equal(await button.count(), 0);
      assert.equal(exports, 1);
    }
  });
}

const managementRow = (page, orderNo) => page.locator('.mobile-order-results .order-result-link').filter({ hasText: orderNo });

for (const { name, hash, path, data, permission, deniedMessage } of [
  { name: '经营', hash: '#/admin/orders', path: reportPath, data: reportPage,
    permission: 'ORDER_MANAGEMENT_READ', deniedMessage: '当前岗位不显示订单财务查询。' },
  { name: '付款', hash: '#/payment-orders?date=2026-11-05&kind=RECEIPT', path: paymentPath, data: paymentPage,
    permission: 'ORDER_AMOUNT_READ', deniedMessage: '当前岗位不显示付款明细。' },
]) {
  test(`${name}查询保留短暂故障前的结果，403 到达后立刻清除旧结果`, async t => {
    const { context, page, model, errors } = await createOrderFixture(browser, base);
    t.after(() => closeTestContext(context));
    if (!model.permissions.includes(permission)) model.permissions.push(permission);
    await page.clock.install();
    const profile = Promise.withResolvers();
    t.after(() => profile.resolve());
    let status = 200;
    await context.route('**/api/me', async route => {
      if (status === 403) await profile.promise;
      return ok(route, { accountId: model.account, nickname: '合成员工', jobRoles: ['FRONT_DESK'],
        access: { permissions: model.permissions.filter(p => status !== 403 || p !== permission), uiCapabilities: [] } });
    });
    await context.route(`**${path}?**`, route => status === 200 ? ok(route, data('MGT-CACHED', 1))
      : fail(route, status, status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE'));
    await page.goto(base + '/?case=query-revocation' + hash);
    const order = path === reportPath ? managementRow(page, 'MGT-CACHED') : page.getByRole('link', { name: 'MGT-CACHED', exact: true });
    await order.waitFor().catch(async error => {
      throw new Error(`查询未展示预期订单，页面错误 ${JSON.stringify(errors)}，正文 ${await page.locator('body').innerText()}`, { cause: error });
    });
    status = 503;
    for (const delay of [0, 1_100, 2_100]) {
      const failure = page.waitForResponse(r => new URL(r.url()).pathname === path && r.status() === 503);
      if (delay) await page.clock.runFor(delay);
      else await focusWorkspace(page);
      await (await failure).finished();
      await page.clock.runFor(100);
    }
    await page.getByRole('alert').filter({ hasText: '服务暂时不可用，请稍后重试。' }).waitFor();
    assert.equal(await order.isVisible(), true);
    status = 403;
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await order.waitFor({ state: 'detached' });
    await page.getByRole('alert').filter({ hasText: '当前账号不能执行此操作。' }).waitFor();
    profile.resolve();
    await page.getByText(deniedMessage, { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  });
}

test('撤回已删除订单权限时停用已删除筛选，保留普通查询并隔离同页不同筛选', async t => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_DELETED_READ');
  await page.clock.install();
  const releaseFiltered = Promise.withResolvers(), releaseDeleted = Promise.withResolvers(), startedDeleted = Promise.withResolvers();
  t.after(() => { releaseFiltered.resolve(); releaseDeleted.resolve(); startedDeleted.resolve(); });
  const calls = [];
  let holdDeleted = false;
  await context.route('**/api/me', async route => {
    if (holdDeleted) await startedDeleted.promise;
    return ok(route, { accountId: model.account, nickname: '合成员工', jobRoles: ['FRONT_DESK'],
      access: { permissions: model.permissions, uiCapabilities: [] } });
  });
  await context.route(`**${reportPath}?**`, async route => {
    const url = new URL(route.request().url()), deleted = url.searchParams.has('deleted'), keyword = url.searchParams.get('keyword');
    const page = Number(url.searchParams.get('page'));
    calls.push({ deleted, keyword, page });
    if (keyword) await releaseFiltered.promise;
    if (deleted && holdDeleted) { startedDeleted.resolve(); await releaseDeleted.promise; }
    await ok(route, reportPage(deleted ? 'DELETED-ORDER' : keyword ? 'FILTERED-ORDER' : 'REGULAR-ORDER', page, deleted)).catch(() => {});
  });
  await page.goto(base + '/?case=deleted-permission-revocation#/admin/orders');
  const regular = managementRow(page, 'REGULAR-ORDER');
  const filtered = managementRow(page, 'FILTERED-ORDER');
  const deleted = managementRow(page, 'DELETED-ORDER');
  await regular.waitFor();
  await page.getByRole('button', { name: '展开筛选条件', exact: true }).click();
  await page.getByRole('textbox', { name: '客户／电话', exact: true }).fill('另一位客户');
  const request = page.waitForRequest(r => new URL(r.url()).searchParams.has('keyword'));
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await request;
  await regular.waitFor({ state: 'detached' });
  releaseFiltered.resolve();
  await filtered.waitFor();
  const deletedFilter = page.getByRole('button', { name: '已删除订单', exact: true });
  await deletedFilter.click();
  await deleted.waitFor();
  const regularReads = calls.filter(call => !call.deleted && !call.keyword).length;
  holdDeleted = true;
  model.permissions = model.permissions.filter(p => p !== 'ORDER_DELETED_READ');
  await focusWorkspace(page);
  await deletedFilter.waitFor({ state: 'detached' });
  await deleted.waitFor({ state: 'detached' });
  await regular.waitFor();
  assert.equal(calls.filter(call => !call.deleted && !call.keyword).length, regularReads);
  releaseDeleted.resolve();
  const deletedReads = calls.filter(call => call.deleted).length;
  await page.clock.fastForward(31_000);
  assert.equal(calls.filter(call => call.deleted).length, deletedReads);
  assert.equal(await deleted.count(), 0);
  assert.equal(await regular.isVisible(), true);
  assert.ok(calls.some(call => call.keyword === '另一位客户' && call.page === 1));
  assert.deepEqual(errors, []);
});

test('已删除读取 403 且权限补读失败时仍可重试查权，重新获权后再次打开', async t => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_DELETED_READ');
  await page.clock.install();
  let denied = false, profileUnavailable = false;
  await context.route('**/api/me', route => profileUnavailable ? fail(route, 503, 'SERVICE_UNAVAILABLE')
    : ok(route, { accountId: model.account, nickname: '合成员工', jobRoles: ['FRONT_DESK'],
      access: { permissions: model.permissions, uiCapabilities: [] } }));
  await context.route(`**${reportPath}?**`, route => {
    const deleted = new URL(route.request().url()).searchParams.has('deleted');
    return deleted && denied ? fail(route, 403, 'ORDER_DELETED_FORBIDDEN')
      : ok(route, reportPage(deleted ? 'DELETED-ORDER' : 'REGULAR-ORDER', 1, deleted));
  });
  await page.goto(base + '/?case=deleted-read-revocation#/admin/orders');
  const regular = managementRow(page, 'REGULAR-ORDER');
  const deleted = managementRow(page, 'DELETED-ORDER');
  const deletedFilter = page.getByRole('button', { name: '已删除订单', exact: true });
  await regular.waitFor();
  await deletedFilter.click();
  await deleted.waitFor();
  denied = true; profileUnavailable = true;
  await focusWorkspace(page);
  const deniedAlert = page.getByRole('alert').filter({ hasText: '当前岗位不能查看已删除订单。' });
  await deniedAlert.getByRole('button', { name: '重试', exact: true }).waitFor();
  await deleted.waitFor({ state: 'detached' });
  await deletedFilter.waitFor({ state: 'detached' });
  await regular.waitFor();

  denied = false; profileUnavailable = false;
  await deniedAlert.getByRole('button', { name: '重试', exact: true }).click();
  await deletedFilter.waitFor();
  assert.equal(await deleted.count(), 0);
  await deletedFilter.click();
  await deleted.waitFor();
  assert.deepEqual(errors, []);
});

test('经营报表长时间收不到响应时释放导航并忽略迟到文件', async t => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  const release = Promise.withResolvers();
  t.after(async () => { release.resolve(); await closeTestContext(context); });
  model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT');
  const downloads = [];
  page.on('download', file => downloads.push(file));
  await page.clock.install();
  await context.route(`**${reportPath}?**`, route => ok(route, reportPage('REPORT', 1)));
  await context.route(`**${reportPath}/export?**`, async route => {
    await release.promise;
    await route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'late download' }).catch(() => {});
  });
  await page.goto(base + '/?case=report-timeout#/admin/orders');
  const started = page.waitForRequest(r => new URL(r.url()).pathname === reportPath + '/export');
  await page.getByRole('button', { name: '导出统计汇总 Excel', exact: true }).click();
  await started;
  const logout = page.getByRole('button', { name: '退出登录' });
  assert.equal(await logout.isDisabled(), true);
  await page.clock.fastForward(120_001);
  await page.getByText(/导出超时/).waitFor();
  assert.equal(await logout.isDisabled(), false);
  release.resolve();
  await page.getByRole('link', { name: '日历工作台' }).click();
  await page.waitForURL(url => url.hash.startsWith('#/?date='));
  assert.equal(downloads.length, 0);
  assert.deepEqual(errors, []);
});

test('报表只在下载仍获授权时保存迟到的文件', async t => {
  for (const scenario of [
    { name: '普通经营读取 403 取消汇总 XLSX', denial: 'FORBIDDEN', message: '当前账号不能执行此操作。' },
    { name: '仅撤回导出权限取消普通 ZIP', removed: 'ORDER_EXPORT', zip: true },
    { name: '已删读取 403 取消已删 ZIP', denial: 'ORDER_DELETED_FORBIDDEN', message: '当前岗位不能查看已删除订单。', deleted: true, zip: true },
    { name: '仅撤回已删读取权限后普通慢速 ZIP 仍可下载', removed: 'ORDER_DELETED_READ', zip: true, saves: true },
  ]) {
    await t.test(scenario.name, async t => {
      const { context, page, model, errors } = await createOrderFixture(browser, base);
      const profile = Promise.withResolvers();
      t.after(async () => { profile.resolve(); await closeTestContext(context); });
      model.permissions.push('ORDER_MANAGEMENT_READ', 'ORDER_EXPORT', 'ORDER_DELETED_READ');
      await page.clock.install();
      let revoked = false;
      await context.route('**/api/me', async route => {
        // 读取已拒绝时保持资料补读未完成，证明下载无需等待其结果便停止保存。
        if (revoked && scenario.denial) await profile.promise;
        return ok(route, { accountId: model.account, nickname: '合成员工', jobRoles: ['FRONT_DESK'],
          access: { permissions: model.permissions, uiCapabilities: [] } }).catch(() => {});
      });
      await context.route(`**${reportPath}?**`, route => {
        const deleted = new URL(route.request().url()).searchParams.has('deleted');
        if (revoked && scenario.denial && deleted === Boolean(scenario.deleted)) return fail(route, 403, scenario.denial);
        return ok(route, reportPage(deleted ? 'DELETED-ORDER' : 'REGULAR-ORDER', 1, deleted));
      });
      const exportPath = `${reportPath}/${scenario.zip ? 'exports/zip' : 'export'}`;
      await context.route(url => url.pathname === exportPath, route => route.fulfill({
        headers: { 'X-Test-Export': exportPath },
        contentType: scenario.zip ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body: 'synthetic download',
      }));
      await page.addInitScript(path => {
        const blob = Response.prototype.blob;
        Response.prototype.blob = async function () {
          const file = await blob.call(this);
          // 在文件字节已读入后暂停，模拟取消信号无法阻止的迟到完成。
          if (this.headers.get('X-Test-Export') === path) await new Promise(resolve => { window.finishReportExport = resolve; });
          return file;
        };
      }, exportPath);

      await page.goto(base + '/?case=report-export-revocation#/admin/orders');
      const regular = managementRow(page, 'REGULAR-ORDER');
      const deletedShortcut = page.getByRole('button', { name: '已删除订单', exact: true });
      await regular.waitFor();
      if (scenario.deleted) { await deletedShortcut.click(); await managementRow(page, 'DELETED-ORDER').waitFor(); }
      const exportButton = page.getByRole('button', { name: scenario.zip ? '导出逐单 Excel ZIP' : '导出统计汇总 Excel', exact: true });
      const logout = page.getByRole('button', { name: '退出登录', exact: true });
      const saved = page.getByText('文件已交给浏览器下载，请在下载记录中确认保存。', { exact: true });
      const downloads = [];
      page.on('download', file => downloads.push(file));
      await exportButton.click();
      await page.waitForFunction(() => typeof window.finishReportExport === 'function');
      assert.equal(await logout.isDisabled(), true);

      revoked = true;
      model.permissions = model.permissions.filter(permission => permission !== scenario.removed);
      await focusWorkspace(page);
      if (scenario.denial) await page.getByRole('alert').filter({ hasText: scenario.message }).waitFor();
      else if (scenario.removed === 'ORDER_EXPORT') await page.getByText('逐单导出最多 100 单，每单一份 Excel。').waitFor({ state: 'detached' });
      else await deletedShortcut.waitFor({ state: 'detached' });
      if (scenario.denial !== 'FORBIDDEN') await regular.waitFor();
      if (scenario.saves) await page.clock.fastForward(31_000);
      const download = scenario.saves ? page.waitForEvent('download') : undefined;
      await page.evaluate(() => window.finishReportExport());
      await page.waitForFunction(() => !document.querySelector('button[aria-label="退出登录"]').disabled);
      if (scenario.saves) { await download; await saved.waitFor(); }
      else { assert.equal(await saved.count(), 0); assert.equal(downloads.length, 0); }
      assert.deepEqual(errors, []);
    });
  }
});

test('录单写入前撤权，恢复后仅由本人手动重试同一请求', async t => {
  const { context, page, model, complete, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await complete();
  const keys = [];
  await context.route('**/api/orders', route => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length > 1) return route.fallback();
    model.permissions = model.permissions.filter(value => value !== 'ORDER_CREATE');
    return fail(route, 403, 'FORBIDDEN');
  });
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  await page.getByText('当前岗位不显示接单信息。').waitFor();
  model.permissions.push('ORDER_CREATE');
  await page.reload();
  const retry = page.getByRole('button', { name: '重试提交', exact: true });
  await retry.waitFor();
  assert.equal(await page.locator('#phone').inputValue(), '13800000000');
  assert.equal(keys.length, 1);
  await retry.click();
  await page.waitForURL('**/#/?date=*');
  assert.ok(keys[0]);
  assert.deepEqual(keys, [keys[0], keys[0]]);
  assert.deepEqual(errors, []);
});

test('付款失权后重新获权，同版本仍保留已选渠道且不自动写入', async t => {
  const { context, page, model, complete, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await complete();
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  await page.waitForURL('**/#/?date=*');
  model.permissions.push('ORDER_PAYMENT_UPDATE');
  model.order.totalAmountCents = 12800;
  await page.goto(base + '/?case=payment-permission#/orders/' + orderId);
  const cash = page.getByRole('checkbox', { name: '现金', exact: true });
  await cash.click();
  let attempts = 0;
  await context.route(`**/api/orders/${orderId}/payment-status`, route => {
    attempts++;
    model.permissions = model.permissions.filter(value => value !== 'ORDER_PAYMENT_UPDATE');
    return fail(route, 403, 'FORBIDDEN');
  });
  await page.getByRole('button', { name: '确认已付款', exact: true }).click();
  await cash.waitFor({ state: 'hidden' });
  model.permissions.push('ORDER_PAYMENT_UPDATE');
  const refreshed = page.waitForResponse(response => response.url().endsWith('/api/me'));
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  await refreshed;
  await cash.waitFor();
  assert.ok(await cash.isChecked());
  assert.equal(attempts, 1);
  assert.deepEqual(errors, []);
});

test('上传失权后保留本批未传图片，重新获权不会自动续传', async t => {
  const { context, page, model, complete, select, queue, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await complete();
  await select(['first.png', 'second.png']);
  await page.getByAltText('second.png', { exact: true }).waitFor();
  let attempts = 0;
  await context.route(`**/api/orders/${orderId}/images`, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts++;
    if (attempts > 1) return route.fallback();
    model.permissions = model.permissions.filter(value => value !== 'ORDER_IMAGE_UPLOAD');
    return fail(route, 403, 'FORBIDDEN');
  });
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  await page.waitForURL(`**/#/orders/${orderId}`);
  await page.getByText('上传权限已变更，请恢复权限后重试。').waitFor();
  assert.equal(attempts, 1);
  assert.equal((await queue()).filter(row => row.error).length, 2);
  model.permissions.push('ORDER_IMAGE_UPLOAD');
  await page.reload();
  const retry = page.getByRole('button', { name: '重试上传' });
  await retry.first().waitFor();
  assert.equal(attempts, 1);
  await retry.first().click();
  await page.waitForFunction(() => document.querySelectorAll('.draft-image-thumbnail').length === 1);
  assert.equal(attempts, 2);
  assert.equal((await queue()).length, 1);
  assert.deepEqual(errors, []);
});

for (const phase of ['补读前', '补读中']) test(`录单撤权后${phase}断网，释放导航并保留原请求及图片`, async t => {
  const { context, page, model, complete, select, saved, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await complete();
  await select(['pending.png']);
  await page.getByAltText('pending.png', { exact: true }).waitFor();
  const keys = [];
  const original = [...model.permissions];
  let disconnected = false;
  async function disconnect() {
    disconnected = true;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  }
  await context.route('**/api/me', async route => {
    if (keys.length && !disconnected && phase === '补读中') {
      await disconnect();
      return route.abort('internetdisconnected');
    }
    return route.fallback();
  });
  await context.route('**/api/orders', async route => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length > 1) return route.fallback();
    model.permissions = model.permissions.filter(value => value !== 'ORDER_CREATE');
    if (phase === '补读前') await disconnect();
    return fail(route, 403, 'FORBIDDEN');
  });
  const offline = phase === '补读中' && page.waitForEvent('requestfailed', req => req.url().endsWith('/api/me'), { timeout: 5000 });
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  if (phase === '补读中') await offline;
  await page.getByRole('button', { name: '重试提交', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('button[aria-label="退出登录"]')?.disabled);
  const held = await saved();
  assert.ok(held?.pending);
  assert.equal(held.value.items[0].images.length, 1);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText('当前岗位不显示接单信息。').waitFor();
  assert.equal((await saved())?.revision, held.revision);
  model.permissions = original;
  await page.reload();
  await page.getByAltText('pending.png', { exact: true }).waitFor();
  assert.equal(await page.locator('#phone').inputValue(), '13800000000');
  assert.equal(keys.length, 1);
  const uploaded = page.waitForResponse(res => res.url().endsWith('/images') && res.request().method() === 'POST');
  await page.getByRole('button', { name: '重试提交', exact: true }).click();
  assert.equal((await uploaded).status(), 201);
  assert.ok(keys[0]);
  assert.deepEqual(keys, [keys[0], keys[0]]);
  assert.deepEqual(errors, []);
});

test('撤销读取和上传权限时，卸载详情前整批图片均已暂停', async t => {
  const { context, page, model, complete, select, queue, errors } = await createOrderFixture(browser, base);
  t.after(() => closeTestContext(context));
  await complete();
  await select(['1.png', '2.png', '3.png', '4.png', '5.png']);
  await page.getByAltText('5.png', { exact: true }).waitFor();
  const original = [...model.permissions];
  let attempts = 0;
  await context.route(`**/api/orders/${orderId}/images`, route => {
    if (route.request().method() !== 'POST' || ++attempts > 1) return route.fallback();
    model.permissions = [];
    return fail(route, 403, 'FORBIDDEN');
  });
  await page.getByRole('button', { name: '创建订单', exact: true }).click();
  await page.getByText('当前账号不能查看订单。').waitFor();
  const held = await queue();
  assert.equal(held.length, 5);
  assert.ok(held.every(row => row.error));
  model.permissions = original;
  await page.reload();
  const retry = page.getByRole('button', { name: '重试上传' });
  await retry.nth(4).waitFor();
  assert.equal(attempts, 1);
  await retry.first().click();
  await page.waitForFunction(() => document.querySelectorAll('.draft-image-thumbnail').length === 4);
  assert.equal(attempts, 2);
  assert.equal((await queue()).length, 4);
  assert.deepEqual(errors, []);
});
