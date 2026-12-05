import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createRequire } from 'node:module';
import { createOrderFixture, orderId, cycleOrderDraft, seedLegacyOrderDraft, saveOrderDraftAndExit, resumeOrderDraft, openOrderDraft } from './orderBrowserFixture.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });
async function until(check) { for (let i = 0; i < 150; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 30)); } throw new Error('Timed out'); }

async function restoreLegacy(page) {
  await seedLegacyOrderDraft(page);
  await page.evaluate(() => { const key = 'wuhou:order-draft:v1:alice'; const record = JSON.parse(localStorage.getItem(key)); delete record.value.pricingMode; delete record.initial.pricingMode; localStorage.setItem(key, JSON.stringify(record)); });
  await openOrderDraft(page);
}

test('整单双报价和支付方式跨草稿恢复，响应丢失仍使用相同载荷与幂等标识', async () => {
  const { context, page, model, complete, saved, errors } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_PAYMENT_UPDATE'); await page.reload(); await complete(); await restoreLegacy(page);
    await page.locator('#totalAmount').fill('158.01'); await page.locator('#memberAmount').fill('128.02');
    await page.getByRole('checkbox', { name: '现金', exact: true }).check();
    await page.getByRole('checkbox', { name: '扣卡', exact: true }).check();
    await page.locator('#totalAmount').fill('');
    await page.locator('#memberAmount').fill('');
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    assert.equal(await page.getByRole('checkbox', { name: '扣卡', exact: true }).evaluate(input => input === document.activeElement), true);
    await page.keyboard.press('Space');
    assert.equal(await page.getByRole('checkbox', { name: '扣卡', exact: true }).isDisabled(), true);
    await page.locator('#totalAmount').fill('158.01');
    await page.locator('#memberAmount').fill('128.02');
    await page.getByRole('checkbox', { name: '扣卡', exact: true }).check();
    await cycleOrderDraft(page);
    assert.equal(await page.locator('#totalAmount').inputValue(), '158.01');
    assert.equal(await page.locator('#memberAmount').inputValue(), '128.02');
    assert.match(await page.locator('#paymentMethod').innerText(), /现金/);
    for (const width of [320, 390, 430, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const original = await page.locator('#totalAmount').boundingBox(), member = await page.locator('#memberAmount').boundingBox();
      if (width >= 360) { assert.ok(member.x > original.x); assert.equal(member.y, original.y); } else assert.equal(member.x, original.x);
      if (width === 390 && process.env.PRICING_SCREENSHOT_DIR) { await page.locator('#memberAmount').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.PRICING_SCREENSHOT_DIR}/order-pricing-390.png` }); }
    }
    model.loseCreate = true;
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByRole('button', { name: '重试提交', exact: true }).waitFor();
    const pending = (await saved()).pending;
    assert.equal(pending.originalAmountCents, 15801); assert.equal(pending.memberAmountCents, 12802);
    assert.equal(pending.totalAmountCents, 12802); assert.deepEqual(pending.paymentMethods, ['CASH', 'MEMBER_CARD']);
    await page.reload(); await page.getByRole('button', { name: '重试提交' }).waitFor();
    assert.equal(await page.locator('#memberAmount').isDisabled(), true);
    await page.getByRole('button', { name: '重试提交', exact: true }).click();
    await until(() => model.createCalls.length === 2);
    assert.equal(model.createCalls[0].key, model.createCalls[1].key);
    assert.deepEqual(model.createCalls[0].input, model.createCalls[1].input);
    assert.equal(model.orders.size, 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('详情先撤销付款才能改价，重新登记使用新金额和时间', async () => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_BUSINESS_DETAILS_READ', 'ORDER_EDIT', 'ORDER_PAYMENT_UPDATE');
    const paidAt = '2026-11-08T04:00:00Z';
    model.order = { orderId, orderNo: 'PRICES', version: 0, status: 'CAKE_BASE', paymentStatus: 'PAID', paymentMethod: 'CASH', paidAt,
      originalAmountCents: 15800, memberAmountCents: 12800, totalAmountCents: 12800,
      createdAt: paidAt, updatedAt: paidAt, customer: { phone: '13800000000' }, fulfillment: { type: 'PICKUP', requestedReceiveDate: '2026-11-09' },
      items: [{ itemId: crypto.randomUUID(), name: '蛋糕', productType: 'CAKE', quantity: 1, attributes: {}, productionStatus: 'NOT_STARTED', recentNotes: [] }] };
    const patches = [];
    await context.route(`**/api/orders/${orderId}/information`, async route => {
      const request = route.request().postDataJSON(); patches.push(request);
      assert.equal(request.expectedVersion, model.order.version);
      Object.assign(model.order, request.changes);
      model.order.totalAmountCents = model.order.memberAmountCents ?? model.order.originalAmountCents; model.order.version++;
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await context.route(`**/api/orders/${orderId}/payment-status`, async route => {
      const request = route.request().postDataJSON(); patches.push(request);
      assert.equal(request.expectedVersion, model.order.version);
      if (request.paymentStatus !== model.order.paymentStatus) {
        model.order.paidAt = request.paymentStatus === 'PAID' ? '2026-11-09T04:00:00Z' : null;
      }
      Object.assign(model.order, { paymentMethods: request.paymentMethods, paymentStatus: request.paymentStatus }); model.order.version++;
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.goto(base + '/#/orders/' + orderId); await page.reload();
    assert.equal(await page.getByRole('button', { name: '修改金额', exact: true }).count(), 0);
    const editRegistration = page.getByRole('button', { name: '修改付款登记', exact: true });
    const transfer = page.getByRole('checkbox', { name: '对公转账', exact: true });
    await editRegistration.waitFor();
    assert.equal(await transfer.count(), 0);
    await editRegistration.click();
    await transfer.click();
    await page.getByRole('button', { name: '收起付款编辑' }).click();
    assert.equal(patches.length, 0);
    await editRegistration.click();
    assert.equal(await transfer.isChecked(), false);
    await transfer.click();
    await page.getByRole('button', { name: '保存支付方式', exact: true }).click();
    await until(() => model.order.version === 1);
    assert.deepEqual(patches[0].paymentMethods, ['CASH', 'BANK_TRANSFER']);
    assert.equal(model.order.paidAt, paidAt);
    page.once('dialog', async dialog => {
      assert.match(dialog.message(), /改为未付款.*付款时间会清除/);
      await dialog.accept();
    });
    await editRegistration.click();
    await page.getByRole('button', { name: '撤销付款登记', exact: true }).click();
    await until(() => model.order.version === 2);
    assert.equal(model.order.paidAt, null);
    await page.getByRole('button', { name: '修改金额', exact: true }).click();
    await page.locator('#edit-memberAmount').fill('');
    await page.locator('.amount-editor').getByRole('button', { name: '保存修改', exact: true }).click();
    await until(() => model.order.version === 3);
    assert.deepEqual(patches[2].changes, { memberAmountCents: null });
    assert.equal(model.order.totalAmountCents, 15800);
    await page.getByRole('checkbox', { name: '现金', exact: true }).click();
    await page.getByRole('button', { name: '确认已付款', exact: true }).click();
    await until(() => model.order.version === 4);
    assert.equal(patches[3].paymentStatus, 'PAID');
    assert.equal(model.order.paidAt, '2026-11-09T04:00:00Z');
    assert.equal(model.order.totalAmountCents, 15800);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('无付款登记权限只能选择未付，新订单默认未付', async () => {
  const { context, page } = await createOrderFixture(browser, base);
  try {
    assert.equal(await page.locator('#paymentMethod :checked').count(), 0);
    for (const label of ['银联', '扣卡', '对公转账', '客服微信', '现金']) assert.equal(await page.getByRole('checkbox', { name: label, exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('checkbox', { name: '未付' }).count(), 0);
  } finally { await context.close(); }
});

test('同一张混合付款单从建单、更正到经营查询只展示一个成交额', async () => {
  const { context, page, model, complete } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_PAYMENT_UPDATE', 'ORDER_MANAGEMENT_READ', 'ORDER_BUSINESS_DETAILS_READ');
    await page.reload();
    await complete();
    await page.locator('#totalAmount').fill('200');
    await page.locator('#memberAmount').fill('180');
    await page.getByRole('checkbox', { name: '扣卡', exact: true }).check();
    await page.getByRole('checkbox', { name: '现金', exact: true }).check();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.waitForURL(url => !url.hash.startsWith('#/orders/new'));
    assert.equal(model.order.totalAmountCents, 18000);
    assert.deepEqual(model.order.paymentMethods, ['MEMBER_CARD', 'CASH']);
    model.order.paymentStatus = 'PAID';
    await context.route('**/api/orders/*/payment-status', route => {
      const change = route.request().postDataJSON();
      Object.assign(model.order, { paymentMethods: change.paymentMethods, version: 1 });
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.goto(base + '/#/orders/' + orderId);
    await page.reload();
    await page.getByText('支付方式：扣卡、现金', { exact: true }).waitFor();
    await page.getByRole('button', { name: '修改付款登记', exact: true }).click();
    await page.getByRole('checkbox', { name: '现金', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: '微信小程序', exact: true }).check();
    await page.getByRole('button', { name: '保存支付方式' }).click();
    await page.getByText('支付方式：扣卡、微信小程序', { exact: true }).waitFor();
    await context.route('**/api/admin/orders?**', route => {
      const filter = new URL(route.request().url()).searchParams.get('paymentMethod');
      const found = !filter || model.order.paymentMethods.includes(filter);
      return route.fulfill({ json: { success: true, data: { items: [], employees: [], sizes: [], page: 1, size: 10,
        totals: { orderCount: found ? 1 : 0, totalAmountCents: found ? '18000' : '0', matchingQuantity: 1, cakeQuantity: 1,
          unclassifiedCakeQuantity: 0, paidAmountCents: found ? '18000' : '0', unpaidAmountCents: '0', missingAmountOrders: 0 } } } });
    });
    await page.goto(base + '/#/admin/orders');
    await page.getByRole('button', { name: '展开筛选条件' }).click();
    await page.locator('#management-paymentMethod').click();
    await page.getByRole('option', { name: '微信小程序', exact: true }).click();
    await page.getByRole('button', { name: '查询', exact: true }).click();
    await page.getByText('金额为匹配订单的整单成交额，各付款方式的查询结果不可相加。').waitFor();
    assert.deepEqual(await page.locator('.report-totals dd').allTextContents(), ['1 单', '¥180.00']);
  } finally { await context.close(); }
});

// Set PREVIOUS_FRONTEND_DIST to a built single-channel release to exercise its actual decoder.
test('旧页面无法将新版多渠道草稿提交为未付，新页面可恢复图片和渠道', { skip: !process.env.PREVIOUS_FRONTEND_DIST }, async () => {
  const { context, page, model, complete, select, saved } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_PAYMENT_UPDATE');
    await page.reload(); await complete();
    await page.locator('#totalAmount').fill('200');
    await page.locator('#memberAmount').fill('180');
    await page.getByRole('checkbox', { name: '扣卡', exact: true }).check();
    await page.getByRole('checkbox', { name: '现金', exact: true }).check();
    await select(['cake.png']);
    await saveOrderDraftAndExit(page);
    const before = await saved();
    assert.equal(before.version, 2);
    const old = await context.newPage();
    await old.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/' || path.startsWith('/assets/')) {
        return route.fulfill({ path: process.env.PREVIOUS_FRONTEND_DIST + (path === '/' ? '/index.html' : path) });
      }
      return route.fallback();
    });
    await old.goto(base + '/#/orders/new');
    await old.getByText(/本机草稿无法读取/).waitFor();
    assert.equal(await old.getByRole('button', { name: '继续填写', exact: true }).count(), 0);
    assert.equal(model.createCalls.length, 0);
    assert.deepEqual(await saved(), before);
    await page.getByRole('link', { name: '新建订单', exact: true }).click();
    await resumeOrderDraft(page);
    assert.equal(await page.getByRole('checkbox', { name: '扣卡', exact: true }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: '现金', exact: true }).isChecked(), true);
    assert.equal(await page.locator('#memberAmount').inputValue(), '180');
    model.loseCreate = true;
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByRole('button', { name: '重试提交', exact: true }).waitFor();
    const pending = await saved();
    await old.reload();
    await old.getByText(/本机草稿无法读取/).waitFor();
    assert.equal(await old.getByRole('button', { name: '放弃并新建' }).count(), 0);
    await old.locator('#phone').fill('13800000000');
    await old.getByRole('button', { name: /交接方式/ }).click();
    await old.getByRole('option', { name: '门店自提' }).click();
    await old.locator('[id="items.0.name"]').fill('旧页面尝试另录');
    await old.getByRole('button', { name: '创建订单', exact: true }).click();
    await old.getByText(/本机提交记录保存失败/).waitFor();
    assert.equal(model.createCalls.length, 1);
    assert.deepEqual(await saved(), pending);
    await page.reload();
    await page.getByRole('button', { name: '重试提交', exact: true }).click();
    await until(() => model.uploads.length === 1);
    assert.equal(model.orders.size, 1);
    assert.deepEqual(model.createCalls[0], model.createCalls[1]);
    assert.deepEqual(model.createCalls[0].input.paymentMethods, ['MEMBER_CARD', 'CASH']);
    Object.assign(model.order, { paymentStatus: 'PAID', paymentMethod: '多种支付方式（请刷新查看）' });
    await old.goto(base + '/#/orders/' + orderId);
    await old.reload();
    await old.getByText('支付方式：多种支付方式（请刷新查看）', { exact: true }).waitFor();
    Object.assign(model.order, { paymentMethod: null, paymentMethods: [] });
    await old.reload();
    await old.getByText('支付方式：已付款（方式未记录）', { exact: true }).waitFor();
  } finally { await context.close(); }
});

for (const damage of ['unknown-version', 'invalid-image', 'missing-image']) for (const concurrent of [false, true]) {
  test(`不可读草稿在首次或并发保存时保留：${damage} / ${concurrent}`, async () => {
    const { context, page, complete, select } = await createOrderFixture(browser, base);
    try {
      await complete(); await select(['snapshot.png']);
      await page.getByAltText('snapshot.png', { exact: true }).waitFor();
      await saveOrderDraftAndExit(page);
      const damageSaved = () => page.evaluate(async damage => {
        const { updateCreationDraft } = await import('/src/creationDraftStorage.ts');
        const result = await updateCreationDraft('order:alice', saved => {
          saved.revision = crypto.randomUUID();
          if (damage === 'unknown-version') {
            saved.value.record.version = 999;
            saved.value.record.editor.scrollY = 1n;
          }
          else if (damage === 'invalid-image') saved.value.images[0].size++;
          else saved.value.images = [];
          return { ...saved };
        });
        return result.revision;
      }, damage);
      let revision;
      if (!concurrent) revision = await damageSaved();
      await page.getByRole('link', { name: '新建订单', exact: true }).click();
      if (damage === 'unknown-version' && !concurrent) {
        await page.getByRole('button', { name: '继续填写', exact: true }).click();
        await page.getByText(/若草稿版本较新，请刷新页面/).waitFor();
        assert.equal(await page.getByRole('button', { name: '放弃损坏草稿并重新填写' }).count(), 0);
      }
      await page.getByRole('button', { name: '重新填写', exact: true }).click();
      await complete();
      if (concurrent) revision = await damageSaved();
      await page.getByRole('link', { name: '退出下单', exact: true }).click();
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.getByRole('button', { name: '保存草稿并退出', exact: true }).click();
        await page.getByText(/当前页面无法读取已有草稿或图片/).waitFor();
      }
      const stored = await page.evaluate(async () => {
        const { readCreationDraft } = await import('/src/creationDraftStorage.ts');
        const saved = await readCreationDraft('order:alice');
        return [saved.revision, saved.value.images[0]?.file.size ?? 0];
      });
      assert.equal(stored[0], revision);
      assert.equal(stored[1] > 0, damage !== 'missing-image');
      await page.getByRole('button', { name: '继续填写', exact: true }).click();
      assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    } finally { await context.close(); }
  });
}

test('草稿恢复后撤回付款权限，键盘可取消原渠道并以未付提交', async () => {
  const { context, page, model, complete } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_PAYMENT_UPDATE');
    await page.reload(); await complete();
    await page.locator('#totalAmount').fill('128');
    const cash = page.getByRole('checkbox', { name: '现金', exact: true });
    await cash.check();
    await saveOrderDraftAndExit(page);
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_PAYMENT_UPDATE');
    await page.reload();
    await openOrderDraft(page);
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    assert.equal(await cash.evaluate(input => input === document.activeElement), true);
    assert.equal(model.createCalls.length, 0);
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.createCalls.length === 1);
    assert.deepEqual(model.createCalls[0].input.paymentMethods, []);
  } finally { await context.close(); }
});

test('首次读取被旧标签页阻塞，可在原页重试并恢复已保存的表单', async () => {
  const { context, page, complete, select } = await createOrderFixture(browser, base);
  try {
    await complete(); await page.locator('#totalAmount').fill('128'); await select(['legacy.png']);
    await page.getByAltText('legacy.png', { exact: true }).waitFor();
    await saveOrderDraftAndExit(page);
    const holder = await context.newPage();
    await holder.route('**/legacy-storage', route => route.fulfill({ contentType: 'text/html', body: '<title>旧草稿</title>' }));
    await holder.goto(base + '/legacy-storage');
    await holder.evaluate(async () => {
      const { readCreationDraft } = await import('/src/creationDraftStorage.ts');
      const saved = await readCreationDraft('order:alice');
      saved.value.record.version = 1;
      saved.value.record.value.paymentMethod = 'CASH';
      const result = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      await result(indexedDB.deleteDatabase('wuhou-create-drafts'));
      const request = indexedDB.open('wuhou-create-drafts', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      const db = await result(request);
      window.legacyConnection = db;
      await result(db.transaction('drafts', 'readwrite').objectStore('drafts').put(saved, 'order:alice'));
    });
    await page.getByRole('link', { name: '新建订单', exact: true }).click();
    const retry = page.getByRole('button', { name: '重试读取草稿' });
    await retry.click();
    await retry.waitFor();
    assert.equal(await page.locator('#phone').count(), 0);
    await holder.close();
    await page.evaluate(() => new Promise(resolve => {
      const request = indexedDB.open('wuhou-create-drafts', 2);
      request.onsuccess = () => { request.result.close(); resolve(); };
    }));
    await retry.click();
    await resumeOrderDraft(page);
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    assert.equal(await page.getByRole('checkbox', { name: '现金', exact: true }).isChecked(), true);
    await page.getByAltText('legacy.png', { exact: true }).waitFor();
  } finally { await context.close(); }
});

test('旧数据库连接阻塞升级后可重试，草稿、待确认请求及图片原地保留', async () => {
  const context = await browser.newContext(), page = await context.newPage();
  try {
    await page.route('**/storage-upgrade-test', route => route.fulfill({ contentType: 'text/html', body: '<title>草稿升级测试</title>' }));
    await page.goto(base + '/storage-upgrade-test');
    const result = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('wuhou-create-drafts', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('drafts');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
        store.put({ value: { images: [new Blob(['photo'])] } }, 'order:alice');
        store.put({ value: { record: { idempotencyKey: 'original', pending: { paymentMethod: 'CASH' } } } }, 'order-pending:alice');
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      const { readCreationDraft } = await import('/src/creationDraftStorage.ts');
      let message;
      try { await readCreationDraft('order:alice'); } catch (failure) { message = failure.message; }
      const { saveCreationDraft, DraftUpgradeBlocked } = await import('/src/creationDraftStorage.ts');
      for (const action of [() => readCreationDraft('order:alice'), () => saveCreationDraft('other', null, {})]) {
        for (let i = 0; i < 2; i++) {
          try { await action(); throw new Error('意外放行'); }
          catch (error) { if (!(error instanceof DraftUpgradeBlocked)) throw error; }
        }
      }
      db.close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('wuhou-create-drafts', 2);
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
      await saveCreationDraft('other', null, { restored: true });
      const normal = await readCreationDraft('order:alice'), pending = await readCreationDraft('order-pending:alice');
      return [message, await normal.value.images[0].text(), pending.value.record];
    });
    assert.match(result[0], /关闭其他录单标签页/);
    assert.deepEqual(result.slice(1), ['photo', { idempotencyKey: 'original', pending: { paymentMethod: 'CASH' } }]);
  } finally { await context.close(); }
});

for (const [damage, concurrent] of [['invalid-items', false], ['bigint', false], ['cycle', true]]) {
  test(`正文损坏草稿只在确认后按原版本放弃：${damage}，并发更新：${concurrent}`, async () => {
    const { context, page, complete, errors } = await createOrderFixture(browser, base);
    try {
      await complete();
      await saveOrderDraftAndExit(page);
      await page.evaluate(async damage => {
        const { updateCreationDraft } = await import('/src/creationDraftStorage.ts');
        await updateCreationDraft('order:alice', current => {
          const record = current.value.record;
          if (damage === 'bigint') record.editor.scrollY = 1n;
          else if (damage === 'cycle') record.value.items = record.value;
          else record.value.items = null;
          return { ...current };
        });
      }, damage);
      await page.getByRole('link', { name: '新建订单', exact: true }).click();
      const restore = page.getByRole('button', { name: '继续填写', exact: true });
      await restore.click();
      const discard = page.getByRole('button', { name: '放弃损坏草稿并重新填写' });
      page.once('dialog', dialog => dialog.dismiss());
      await discard.click();
      await discard.waitFor();
      await page.evaluate(async concurrent => {
        const { updateCreationDraft } = await import('/src/creationDraftStorage.ts');
        for (const key of ['order:bob', 'order-pending:alice'])
          await updateCreationDraft(key, () => ({ revision: 'protected', value: {} }));
        if (concurrent) await updateCreationDraft('order:alice', current => ({ revision: 'other-tab', value: { ...current.value,
          record: { ...current.value.record, value: { ...current.value.record.initial, phone: '13900000000' } } } }));
      }, concurrent);
      if (!concurrent) {
        await page.evaluate(() => {
          const original = IDBObjectStore.prototype.delete;
          IDBObjectStore.prototype.delete = function (key) {
            if (key === 'order:alice') {
              IDBObjectStore.prototype.delete = original;
              throw new DOMException('测试删除失败', 'UnknownError');
            }
            return original.call(this, key);
          };
        });
        page.once('dialog', dialog => dialog.accept());
        await discard.click();
        await page.getByText('未能清除损坏的草稿，请重试。').waitFor();
      }
      page.once('dialog', dialog => dialog.accept());
      await discard.click();
      if (concurrent) {
        await page.getByText(/其他标签页已更新草稿/).waitFor();
        await restore.click();
        assert.equal(await page.locator('#phone').inputValue(), '13900000000');
      } else {
        assert.equal(await page.locator('#phone').inputValue(), '');
      }
      await page.evaluate(async () => {
        const { readCreationDraft, removeCreationDraft } = await import('/src/creationDraftStorage.ts');
        for (const key of ['order:bob', 'order-pending:alice']) {
          if ((await readCreationDraft(key))?.revision !== 'protected') throw new Error('其他记录已改变');
          await removeCreationDraft(key, 'protected');
        }
      });
      if (!concurrent) {
        await complete();
        await saveOrderDraftAndExit(page);
        await openOrderDraft(page);
        assert.equal(await page.locator('#phone').inputValue(), '13800000000');
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
