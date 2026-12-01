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
  await context.route('**/api/me', route => ok(route, { accountId: model.account, nickname: '合成客服', jobRoles: ['FRONT_DESK'],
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
  status = 200; count = 2;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByLabel('2 份待处理填单').waitFor();
  assert.deepEqual(errors, []);
});
