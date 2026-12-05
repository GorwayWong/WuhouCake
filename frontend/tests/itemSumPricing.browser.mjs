import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createRequire } from 'node:module';
import { createOrderFixture, orderId, cycleOrderDraft, seedLegacyOrderDraft, openOrderDraft, saveOrderDraftAndExit, visibleOrderFields } from './orderBrowserFixture.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: 'chrome' }); });
after(async () => { await browser?.close(); });
async function until(check) { for (let i = 0; i < 150; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 30)); } throw new Error('Timed out'); }

test('新下单手填价格、参考合计、零价付款和草稿恢复', async () => {
  const { context, page, model, complete, saved, errors } = await createOrderFixture(browser, base);
  try {
    model.permissions.push('ORDER_PAYMENT_UPDATE'); await page.reload(); await complete();
    assert.equal(await page.locator('#totalAmount').getAttribute('readonly'), null);
    for (const name of ['现金', '抖音团购', '美团团购', '银豹付']) {
      assert.equal(await page.getByRole('checkbox', { name, exact: true }).isDisabled(), true);
    }
    await page.keyboard.press('Escape');
    await page.locator('[id="items.0.unitPrice"]').fill('10.01');
    await page.locator('[id="items.0.quantity"]').fill('3');
    assert.equal(await page.locator('#totalAmount').inputValue(), '');
    await page.getByText('商品原价合计 ¥30.03', { exact: false }).waitFor();
    await page.getByRole('button', { name: '采用商品合计' }).click();
    await page.locator('#totalAmount').fill('25');
    await page.locator('[id="items.0.memberPrice"]').fill('0');
    assert.equal(await page.locator('#memberAmount').inputValue(), '');
    await page.locator('#memberAmount').fill('0');
    await page.getByRole('checkbox', { name: '抖音团购', exact: true }).click();
    await cycleOrderDraft(page);
    assert.equal(await page.locator('#totalAmount').inputValue(), '25');
    assert.equal(await page.locator('#memberAmount').inputValue(), '0');
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const add = page.getByRole('button', { name: '添加商品', exact: true });
      assert.equal(await add.locator('..').locator('..').getByRole('heading', { name: '商品信息' }).count(), 1);
      await page.locator('[id="items.0.unitPrice"]').scrollIntoViewIfNeeded();
      if (process.env.PRICING_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.PRICING_SCREENSHOT_DIR}/item-sum-${width}.png` });
    }
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.createCalls.length === 1);
    assert.equal(model.createCalls[0].input.pricingMode, 'MANUAL');
    assert.equal(model.createCalls[0].input.totalAmountCents, 0);
    assert.deepEqual(model.createCalls[0].input.paymentMethods, ['DOUYIN_GROUP_BUY']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('旧草稿恢复保持手填金额，不静默切换', async () => {
  const { context, page, complete, saved } = await createOrderFixture(browser, base);
  try {
    await complete(); await seedLegacyOrderDraft(page);
    await page.evaluate(() => { const key = 'wuhou:order-draft:v1:alice', record = JSON.parse(localStorage.getItem(key)); delete record.initial.pricingMode; delete record.value.pricingMode; record.value.totalAmount = '88.88'; record.value.memberAmount = '80'; localStorage.setItem(key, JSON.stringify(record)); });
    await openOrderDraft(page);
    assert.equal(await page.locator('#totalAmount').getAttribute('readonly'), null);
    assert.equal(await page.locator('#totalAmount').inputValue(), '88.88');
    await page.locator('#totalAmount').fill('99');
    assert.equal(await page.locator('#memberAmount').inputValue(), '80');
  } finally { await context.close(); }
});

test('套餐售价与商品明细有差额仍可带入，改商品不覆盖整单金额', async () => {
  const { context, page, saved, errors } = await createOrderFixture(browser, base);
  try {
    const value = { id: 'p', name: '茶歇', version: 1, updatedAt: '', originalAmountCents: 999, memberAmountCents: null,
      items: [{ itemId: crypto.randomUUID(), imageId: null, name: '点心', productType: 'OTHER', quantity: 2, unitPriceCents: 1000, memberPriceCents: null, attributes: { specification: '少糖\n独立包装' } }] };
    await context.route('**/api/order-packages**', route => route.fulfill({ json: { success: true, data: new URL(route.request().url()).pathname.endsWith('/changes') ? [] : new URL(route.request().url()).pathname !== '/api/order-packages' ? value : { items: [value], total: 1, page: 1, size: 20 } } }));
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption('p');
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await until(async () => await page.locator('[id="items.0.name"]').inputValue() === '点心');
    assert.equal(await page.locator('#totalAmount').inputValue(), '9.99');
    await page.getByText('商品原价合计 ¥20.00 · 将采用填写金额').waitFor();
    await page.locator('[id="items.0.quantity"]').fill('3');
    await page.getByText('商品原价合计 ¥30.00', { exact: false }).waitFor();
    assert.equal(await page.locator('#totalAmount').inputValue(), '9.99');
    assert.equal(await page.locator('[id="items.0.unitPrice"]').inputValue(), '10.00');
    assert.equal(await page.locator('[id="items.0.requirements"]').inputValue(), '少糖\n独立包装');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('未报价套餐可带入并保存未付订单', async () => {
  const { context, page, model, errors } = await createOrderFixture(browser, base);
  try {
    const value = { id: 'unpriced', name: '未报价套餐', version: 1, originalAmountCents: null, memberAmountCents: null,
      items: [{ itemId: crypto.randomUUID(), imageId: null, name: '果盘', productType: 'OTHER', quantity: 5, attributes: {} }] };
    await context.route('**/api/order-packages**', route => route.fulfill({ json: { success: true, data:
      new URL(route.request().url()).pathname.endsWith('/changes') ? [] : new URL(route.request().url()).pathname !== '/api/order-packages' ? value : { items: [value], total: 1, page: 1, size: 20 } } }));
    await page.locator('#phone').fill('13800000000');
    await page.getByRole('button', { name: /交接方式/ }).click();
    await page.getByRole('option', { name: '门店自提' }).click();
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(value.id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByText(/订单金额待补，可先录为未付/).waitFor();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.createCalls.length === 1);
    assert.equal(model.createCalls[0].input.paymentMethod, 'UNPAID');
    assert.equal(model.createCalls[0].input.totalAmountCents, null);
    assert.equal(model.createCalls[0].input.items[0].quantity, 5);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const change of ['updated', 'deleted', 'timeout', 'cancelled', 'offline', 'redacted']) test(`确认套餐先重读详情：${change}`, async () => {
  const { context, page, complete, saved, png, errors } = await createOrderFixture(browser, base);
  const pending = Promise.withResolvers();
  const sendEvent = Promise.withResolvers();
  try {
    await complete();
    await page.locator('[id="items.0.unitPrice"]').fill('100');
    await page.locator('#totalAmount').fill('100');
    const before = await visibleOrderFields(page);
    const id = crypto.randomUUID(), itemId = crypto.randomUUID();
    let value = { id, name: '茶歇套餐', version: 1, originalAmountCents: 1000, memberAmountCents: null,
      items: [{ itemId, imageId: crypto.randomUUID(), name: '原款点心', productType: 'OTHER', quantity: 1,
        unitPriceCents: 1000, memberPriceCents: null, attributes: {} }] };
    let detailReads = 0;
    const images = [];
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true,
      data: { items: value ? [value] : [], total: value ? 1 : 0, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}/imports`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route(`**/api/order-packages/${id}`, async route => {
      detailReads++;
      if (detailReads === 2 && ['timeout', 'cancelled', 'offline'].includes(change)) await pending.promise;
      await (value ? route.fulfill({ json: { success: true, data: value } })
        : route.fulfill({ status: 404, json: { success: false, code: 'PACKAGE_NOT_FOUND' } })).catch(() => {});
    });
    await context.route(`**/api/order-packages/${id}/items/*/images/*`, route => {
      images.push(route.request().url());
      return route.fulfill({ contentType: 'image/png', body: png });
    });
    if (change === 'cancelled') {
      await context.route('**/api/orders/stream', async route => {
        await sendEvent.promise;
        await route.fulfill({ contentType: 'text/event-stream',
          body: `event: package.changed\ndata: ${JSON.stringify({ packageId: id })}\n\n` }).catch(() => {});
      });
      await saveOrderDraftAndExit(page);
      await page.reload();
      await openOrderDraft(page);
    }
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    const dialog = page.getByRole('region', { name: '确认带入套餐' });
    await dialog.getByText('原款点心', { exact: true }).waitFor();
    const confirm = dialog.getByRole('button', { name: '带入并采用建议金额', exact: true });
    if (change === 'deleted') {
      value = null;
      await confirm.click();
      await dialog.waitFor({ state: 'detached' });
      await page.getByText(/所选套餐已删除或不可用/).waitFor();
    } else if (change === 'updated') {
      value = { ...value, version: 2, originalAmountCents: 2500,
        items: [{ ...value.items[0], name: '新版点心', imageId: crypto.randomUUID(), unitPriceCents: 2500 }] };
      await confirm.click();
      await dialog.getByText('新版点心', { exact: true }).waitFor();
      await dialog.getByRole('alert').filter({ hasText: '套餐已更新' }).waitFor();
    } else if (change === 'redacted') {
      value = { ...value, originalAmountCents: null, items: [{ ...value.items[0], unitPriceCents: null }] };
      await confirm.click();
      await dialog.getByRole('alert').filter({ hasText: '套餐已更新' }).waitFor();
      assert.equal(await confirm.isDisabled(), true);
      assert.equal(await dialog.getByRole('button', { name: '带入并保留金额' }).isEnabled(), true);
    } else {
      if (change === 'timeout' || change === 'offline') await page.clock.install();
      if (change === 'offline') await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await confirm.click();
      await until(() => detailReads === 2);
      if (change === 'timeout' || change === 'offline') {
        await page.clock.fastForward(30_001);
        await dialog.getByRole('alert').filter({ hasText: '读取超时' }).waitFor();
      } else {
        sendEvent.resolve();
        await dialog.getByRole('alert').filter({ hasText: '套餐读取已取消' }).waitFor();
      }
      pending.resolve();
      if (change === 'offline') {
        assert.equal(await dialog.getByRole('button', { name: '取消', exact: true }).isEnabled(), true);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.clock.runFor(100);
        assert.equal(detailReads, 2);
      }
    }
    assert.deepEqual(await visibleOrderFields(page), before);
    assert.deepEqual(images, []);
    if (change !== 'deleted' && change !== 'redacted') {
      await confirm.click();
      await dialog.waitFor({ state: 'detached' });
      assert.equal(detailReads, 3);
      await cycleOrderDraft(page);
      assert.equal((await saved()).value.items.at(-1).name, value.items[0].name);
      assert.equal(await page.locator('#totalAmount').inputValue(), change === 'updated' ? '125.00' : '110.00');
      assert.equal((await saved()).value.items.at(-1).packageImage.imageId, value.items[0].imageId);
    }
    assert.deepEqual(errors, []);
  } finally { pending.resolve(); sendEvent.resolve(); await context.close(); }
});

test('仅缺图片上传权限的员工仍可用原价和数量导入套餐下单', async () => {
  const { context, page, model } = await createOrderFixture(browser, base);
  const id = crypto.randomUUID();
  const item = { itemId: crypto.randomUUID(), imageId: crypto.randomUUID(), name: '礼盒', productType: 'OTHER', quantity: 2, attributes: {} };
  const value = { id, name: '礼盒套餐', version: 1, originalAmountCents: 800, memberAmountCents: null, items: [item] };
  try {
    model.permissions = model.permissions.filter(permission => permission !== 'ORDER_IMAGE_UPLOAD');
    await page.reload();
    await page.locator('#phone').fill('13800000000');
    await page.getByRole('button', { name: /交接方式/ }).click();
    await page.getByRole('option', { name: '门店自提' }).click();
    await context.route('**/api/order-packages**', route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ json: { success: true, data: path.endsWith('/changes') ? [] : path.endsWith('/order-packages')
        ? { items: [value], total: 1, page: 1, size: 20 } : value } });
    });
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '当前岗位未带入 1 张参考图' }).waitFor();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.createCalls.length === 1);
    const input = model.createCalls[0].input;
    assert.equal(input.items[0].quantity, 2);
    assert.equal(input.totalAmountCents, 800);
    assert.equal(input.packageImportIds.length, 1);
    assert.equal(input.packageImages, undefined);
  } finally { await context.close(); }
});

test('套餐参考图超出整单容量后保留输入，移除图片可以重新建单', async () => {
  const { context, page, model, png } = await createOrderFixture(browser, base);
  const id = crypto.randomUUID();
  const item = { itemId: crypto.randomUUID(), imageId: crypto.randomUUID(), name: '有图礼盒', productType: 'OTHER', quantity: 1, attributes: {} };
  const value = { id, name: '礼盒套餐', version: 1, originalAmountCents: 800, memberAmountCents: null, items: [item] };
  try {
    await page.locator('#phone').fill('13800000000');
    await page.getByRole('button', { name: /交接方式/ }).click();
    await page.getByRole('option', { name: '门店自提' }).click();
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true, data: { items: [value], total: 1, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route(`**/api/order-packages/${id}/imports`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route('**/api/order-packages/imports/*/changes', route => route.fulfill({ json: { success: true, data: [] } }));
    await context.route(`**/api/order-packages/${id}/items/*/images/*?importId=*`, route => route.fulfill({ contentType: 'image/png', body: png }));
    await context.route('**/api/orders', route => route.fulfill({ status: 409, json: { success: false, code: 'ORDER_IMAGE_STORAGE_EXCEEDED' } }), { times: 1 });
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByText('已选 1 / 5 张').waitFor();
    const submit = page.getByRole('button', { name: '创建订单', exact: true });
    await submit.click();
    await page.getByRole('alert').filter({ hasText: '请从草稿移除部分参考图后重试' }).waitFor();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    await page.getByRole('button', { name: '移除套餐参考图' }).click();
    await submit.click();
    await until(() => model.createCalls.length === 1);
    assert.equal(model.createCalls[0].input.packageImages, undefined);
    assert.equal(model.createCalls[0].input.items[0].name, '有图礼盒');
  } finally { await context.close(); }
});

test('旧草稿建单时套餐图已更换，刷新录单页后仍恢复款式提示、整单输入和相册图', async () => {
  const { context, page, select, model, errors } = await createOrderFixture(browser, base);
  const id = crypto.randomUUID();
  const item = { itemId: crypto.randomUUID(), imageId: crypto.randomUUID(), name: '原款点心', productType: 'OTHER', quantity: 1, attributes: {} };
  const value = { id, name: '点心套餐', version: 1, originalAmountCents: null, memberAmountCents: null, items: [item] };
  try {
    await page.locator('#phone').fill('13800000000');
    await page.getByRole('button', { name: /交接方式/ }).click(); await page.getByRole('option', { name: '门店自提' }).click();
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true, data: { items: [value], total: 1, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}/imports`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route(`**/api/order-packages/${id}`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route('**/api/orders', route => route.fulfill({ status: 409, json: { success: false, code: 'PACKAGE_IMAGE_CHANGED',
      data: { itemId: route.request().postDataJSON().items[0].itemId } } }), { times: 1 });
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.getByRole('button', { name: /选择套餐/ }).click(); await page.getByRole('option', { name: /点心套餐/ }).click();
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByText('已选 1 / 5 张').waitFor();
    await seedLegacyOrderDraft(page);
    await page.evaluate(() => {
      const key = 'wuhou:order-draft:v1:alice', record = JSON.parse(localStorage.getItem(key));
      delete record.value.packageImports; delete record.value.packageImportDraftId;
      delete record.value.items[0].packageImage.importId;
      localStorage.setItem(key, JSON.stringify(record));
    });
    await openOrderDraft(page);
    await select(['confirmed.png']);
    await page.getByText('已选 2 / 5 张').waitFor();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '「原款点心」的套餐图已更换或删除' }).waitFor();
    await page.reload();
    await page.getByRole('alert').filter({ hasText: '「原款点心」的套餐图已更换或删除' }).waitFor();
    await page.getByRole('button', { name: '查看该商品' }).click();
    assert.equal(await page.locator('#phone').inputValue(), '13800000000');
    await page.getByAltText('confirmed.png').waitFor();
    await page.getByRole('button', { name: '移除套餐参考图' }).click();
    await page.getByText('已选 1 / 5 张').waitFor();
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.uploads.length === 1);
    assert.equal(model.createCalls[0].input.packageImages, undefined);
    assert.equal(model.uploads[0].name, 'confirmed.png');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('套餐详情读取中可以保存退出，迟到的响应不会导入商品', async () => {
  const { context, page, saved, errors } = await createOrderFixture(browser, base);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const id = crypto.randomUUID();
  const value = { id, name: '慢预览', version: 0, originalAmountCents: 1000, memberAmountCents: null,
    items: [{ itemId: crypto.randomUUID(), name: '点心', productType: 'OTHER', imageId: null, quantity: 1, attributes: {} }] };
  let writes = 0;
  try {
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true,
      data: { items: [value], total: 1, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}`, async route => {
      started.resolve(); await release.promise;
      await route.fulfill({ json: { success: true, data: value } }).catch(() => {});
    });
    await context.route(`**/api/order-packages/${id}/imports`, route => { writes++; return route.fulfill({ json: { success: true, data: value } }); });
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await started.promise;
    await page.locator('#phone').fill('13800003901');
    await saveOrderDraftAndExit(page);
    release.resolve();
    await openOrderDraft(page);
    assert.equal(await page.locator('#phone').inputValue(), '13800003901');
    assert.equal((await saved()).value.packageImports, undefined);
    assert.equal(writes, 0); assert.deepEqual(errors, []);
  } finally { release.resolve(); await context.close(); }
});

test('套餐导入回执丢失后按原操作重试，恢复草稿提示修改人并用旧图下单', async () => {
  const { context, page, model, png, saved, errors } = await createOrderFixture(browser, base);
  const id = crypto.randomUUID(), itemId = crypto.randomUUID(), imageId = crypto.randomUUID();
  const value = { id, name: '点心套餐', version: 0, originalAmountCents: 800, memberAmountCents: null,
    items: [{ itemId, imageId, name: '少糖点心', productType: 'OTHER', quantity: 2, attributes: {} }] };
  const keys = [];
  let changes = [];
  const draftIds = [];
  try {
    await page.locator('#phone').fill('13800000000');
    await page.getByRole('button', { name: /交接方式/ }).click();
    await page.getByRole('option', { name: '门店自提' }).click();
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true,
      data: { items: changes.length ? [] : [value], total: changes.length ? 0 : 1, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}`, route => changes.length ? route.fulfill({ status: 404, json: { success: false, code: 'PACKAGE_NOT_FOUND' } }) : route.fulfill({ json: { success: true, data: value } }));
    await context.route(`**/api/order-packages/${id}/imports`, route => {
      draftIds.push(route.request().postDataJSON().draftId);
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1 || keys.length === 3)
        return route.fulfill({ status: 503, json: { success: false, code: 'PACKAGE_MAINTENANCE' } });
      return keys.length === 2 ? route.abort('failed') : route.fulfill({ json: { success: true, data: value } });
    });
    let changesUnavailable = true;
    await context.route('**/api/order-packages/imports/*/changes', route => changesUnavailable
      ? route.fulfill({ status: 503, json: { success: false, code: 'SERVICE_UNAVAILABLE' } })
      : route.fulfill({ json: { success: true, data: changes } }));
    await context.route(`**/api/order-packages/${id}/items/*/images/*?importId=*`, route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByText('套餐正在维护，请稍后重试。', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole('region', { name: '确认带入套餐' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '创建订单', exact: true }).isEnabled(), true);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByRole('button', { name: '继续上次导入' }).waitFor();
    await cycleOrderDraft(page);
    assert.equal((await saved()).version, 5, '未确认的套餐也必须保存在旧页不能提交的草稿中');
    changes = [{ packageId: id, version: 1, updatedAt: '2026-12-04T06:32:00Z', actorName: '王店长', deleted: true }];
    assert.equal(await page.getByRole('button', { name: '创建订单', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '收起套餐', exact: true }).click();
    await page.getByRole('button', { name: '继续上次导入' }).click();
    await page.getByText('套餐正在维护，请稍后重试。', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '创建订单', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '继续上次导入' }).click();
    await page.getByText(/已带入「点心套餐」/).waitFor();
    assert.equal(keys.length, 4); assert.equal(new Set(keys.slice(1)).size, 1); assert.equal(new Set(draftIds).size, 1);
    await page.getByRole('button', { name: '移除套餐参考图' }).scrollIntoViewIfNeeded();
    await page.getByAltText('套餐商品参考图').waitFor();
    await cycleOrderDraft(page);
    assert.equal((await saved()).version, 5);
    const retryChanges = page.getByRole('button', { name: '重试核对' });
    await retryChanges.waitFor();
    assert.equal(await page.getByRole('button', { name: '创建订单', exact: true }).isEnabled(), true);
    changesUnavailable = false;
    await retryChanges.click();
    await retryChanges.waitFor({ state: 'detached' });
    await page.getByRole('status').filter({ hasText: /王店长.*14:32.*删除，本单沿用导入时的内容/ }).waitFor();
    await page.getByRole('button', { name: '移除套餐参考图' }).scrollIntoViewIfNeeded();
    await page.getByAltText('套餐商品参考图').waitFor();
    assert.equal(await page.locator('#totalAmount').inputValue(), '8.00');
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await until(() => model.createCalls.length === 1);
    const request = model.createCalls[0].input;
    assert.equal(request.items[0].quantity, 2);
    assert.deepEqual(request.packageImportIds, [keys[1]]);
    assert.equal(request.packageImages[request.items[0].itemId].importId, keys[1]);
    const versions = await page.evaluate(async () => ({
      declared: document.querySelector('meta[name="wuhou-creation-draft-db-version"]')?.content,
      stored: (await indexedDB.databases()).find(db => db.name === 'wuhou-create-drafts')?.version,
    }));
    assert.equal(versions.stored, 3);
    assert.equal(versions.declared, String(versions.stored));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('旧标签页不能漏下待确认套餐，刷新后可保留手填商品与金额并一次建单',
  { skip: !process.env.PRE_IMPORT_FRONTEND_DIST }, async () => {
  const { context, page, model, complete, saved } = await createOrderFixture(browser, base);
  const id = crypto.randomUUID(), keys = [];
  const value = { id, name: '茶歇套餐', version: 1, originalAmountCents: 2000, memberAmountCents: null,
    items: [{ itemId: crypto.randomUUID(), imageId: null, name: '小点心', productType: 'OTHER', quantity: 2, attributes: {} }] };
  try {
    await complete();
    await page.locator('#totalAmount').fill('88');
    await context.route('**/api/order-packages?*', route => route.fulfill({ json: { success: true, data: { items: [value], total: 1, page: 1, size: 20 } } }));
    await context.route(`**/api/order-packages/${id}`, route => route.fulfill({ json: { success: true, data: value } }));
    await context.route(`**/api/order-packages/${id}/imports`, route => {
      keys.push(route.request().headers()['idempotency-key']);
      return keys.length === 1 ? route.abort('failed') : route.fulfill({ json: { success: true, data: value } });
    });
    await page.getByRole('button', { name: '导入套餐', exact: true }).click();
    await page.locator('.package-picker select').selectOption(id);
    await page.getByRole('button', { name: '带入商品', exact: true }).click();
    await page.getByRole('button', { name: '带入并保留金额' }).click();
    await page.getByRole('region', { name: '确认带入套餐' }).getByRole('alert').waitFor();
    await saveOrderDraftAndExit(page);
    const snapshot = await saved();

    const old = await context.newPage();
    await old.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/' || path.startsWith('/assets/'))
        return route.fulfill({ path: process.env.PRE_IMPORT_FRONTEND_DIST + (path === '/' ? '/index.html' : path) });
      return route.fallback();
    });
    await old.goto(base + '/#/orders/new');
    await old.getByRole('button', { name: '继续填写', exact: true }).click();
    await old.getByText(/若草稿版本较新，请刷新页面/).waitFor();
    assert.equal(await old.getByRole('button', { name: '创建订单', exact: true }).count(), 0);
    assert.deepEqual(await saved(), snapshot);
    assert.equal(model.createCalls.length, 0);

    await page.goto(base + '/#/orders/new');
    await page.getByRole('button', { name: '继续填写', exact: true }).click();
    await page.getByRole('button', { name: '继续上次导入' }).click();
    await page.getByText('上次选择保留订单金额。').waitFor();
    await page.getByRole('button', { name: '带入并保留金额' }).click();
    await page.getByText(/已带入「茶歇套餐」/).waitFor();
    model.loseCreate = true;
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.getByRole('button', { name: '重试提交', exact: true }).waitFor();
    const pending = await saved();
    assert.equal(model.orders.size, 1);
    await old.reload();
    await old.getByText(/本机草稿无法读取|无法打开上次的草稿/).waitFor();
    assert.equal(await old.getByRole('button', { name: '放弃并新建', exact: true }).count(), 0);
    await old.locator('#phone').fill('13800000000');
    await old.getByRole('button', { name: /交接方式/ }).click();
    await old.getByRole('option', { name: '门店自提' }).click();
    await old.locator('[id="items.0.name"]').fill('旧页重录');
    await old.getByRole('button', { name: '创建订单', exact: true }).click();
    await old.getByText(/本机提交记录保存失败/).waitFor();
    assert.equal(model.createCalls.length, 1);
    assert.deepEqual(await saved(), pending);
    await old.unroute('**/*');
    await old.reload();
    const retry = old.getByRole('button', { name: '重试提交', exact: true });
    await retry.waitFor();
    assert.equal(model.createCalls.length, 1);
    await retry.click();
    await until(() => model.createCalls.length === 2);
    assert.deepEqual(model.createCalls[1], model.createCalls[0]);
    assert.equal(model.orders.size, 1);
    const request = model.createCalls[0].input;
    assert.deepEqual(keys, [snapshot.value.pendingPackageImport.key, snapshot.value.pendingPackageImport.key]);
    assert.deepEqual(request.packageImportIds, [keys[0]]);
    assert.deepEqual(request.items.map(item => [item.name, item.quantity]), [['蛋糕A', 1], ['小点心', 2]]);
    assert.equal(request.totalAmountCents, 8800);
  } finally { await context.close(); }
});

test('前台详情并排显示整单金额，编辑时查看商品价格差额', async () => {
  const { context, page, model, complete, errors } = await createOrderFixture(browser, base);
  try {
    await complete(); await page.locator('[id="items.0.unitPrice"]').fill('10'); await page.locator('#totalAmount').fill('12');
    await page.getByRole('button', { name: '创建订单', exact: true }).click();
    await page.waitForURL('**/#/?date=*');
    await page.goto(base + '/#/orders/' + orderId);
    const payment = page.locator('.front-payment-panel');
    await payment.waitFor();
    const quotes = payment.locator('.order-quoted-prices');
    const changeAmount = payment.getByRole('button', { name: '修改金额', exact: true });
    await changeAmount.waitFor();
    assert.deepEqual(await quotes.locator('dt').allTextContents(), ['原价', '会员价', '成交金额']);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const [original, member, total] = await quotes.locator(':scope > div').evaluateAll(
        fields => fields.map(field => field.getBoundingClientRect().toJSON()));
      assert.equal(original.y, member.y);
      assert.equal(member.y, total.y);
      assert.ok(original.x < member.x && member.x < total.x);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await context.route(`**/api/orders/${orderId}`, async route => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const request = route.request().postDataJSON();
      const item = model.order.items.find(item => item.itemId === request.itemId);
      assert.equal(request.expectedVersion, model.order.version);
      item.unitPriceCents = request.changes.referenceUnitPriceCents;
      model.order.version++;
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.locator('.product-actions').getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#item-unitPrice').fill('20');
    await page.locator('.item-form').getByText('商品原价合计 ¥20.00', { exact: false }).waitFor();
    await page.locator('.item-form').getByRole('button', { name: '保存', exact: true }).click();
    await until(() => model.order.version === 1);
    await changeAmount.waitFor();
    assert.equal(await payment.locator('.price-reference').count(), 0);
    assert.equal(await payment.getByText(/商品原价合计|暂时算不出/).count(), 0);
    assert.deepEqual(await quotes.locator('dd').allTextContents(), ['¥12.00', '未填写', '¥12.00']);
    await changeAmount.click();
    await payment.locator('.amount-editor').getByText('商品原价合计 ¥20.00 · 将采用填写金额', { exact: true }).waitFor();
    await payment.getByRole('button', { name: '取消', exact: true }).click();

    for (const [originalAmountCents, memberAmountCents, totalAmountCents, expected] of [
      [null, null, null, ['未填写', '未填写', '未填写']],
      [20000, 18000, 18000, ['¥200.00', '¥180.00', '¥180.00']],
      [20000, 0, 0, ['¥200.00', '¥0.00', '¥0.00']],
      [undefined, undefined, 16800, ['¥168.00', '未填写', '¥168.00']],
    ]) {
      Object.assign(model.order, { originalAmountCents, memberAmountCents, totalAmountCents });
      await page.reload();
      await quotes.waitFor();
      assert.deepEqual(await quotes.locator('dd').allTextContents(), expected);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
