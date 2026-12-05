import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';
import { testBrowserChannel } from './browserTrace.mjs';
import { createOrderFixture, orderId } from './orderBrowserFixture.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
const detailUrl = `${base}/#/orders/${orderId}`;
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: testBrowserChannel() }); });
after(async () => { await browser?.close(); });

async function fixture() {
  const result = await createOrderFixture(browser, base);
  const { page, model } = result;
  model.order = {
    orderId, orderNo: 'EDIT-RECOVERY', version: 0, status: 'CAKE_BASE', currentStageCode: null,
    paymentStatus: 'UNPAID', pricingMode: 'MANUAL', totalAmountCents: 1000, createdAt: '2026-11-04T08:00:00Z',
    customer: { customerName: '合成用户', phone: '13800000000', memberPhone: null, buyerName: null },
    fulfillment: { type: 'PICKUP', address: null, requestedReceiveDate: '2026-11-04', requestedReceiveAt: null, plannedFinishAt: null, plannedHandoffAt: null },
    items: [{ itemId: '10000000-0000-4000-8000-000000000002', productType: 'OTHER', name: '已有商品', quantity: 1,
      memberPriceCents: null, unitPriceCents: null, attributes: {}, recentNotes: [], productionStatus: 'NOT_STARTED' }],
  };
  await page.goto(detailUrl);
  await page.getByRole('button', { name: '编辑资料' }).waitFor();
  return result;
}

async function submitAddition(page, name = '蛋挞') {
  await page.getByRole('button', { name: '添加商品', exact: true }).click();
  await page.locator('#item-name').fill(name);
  await page.getByRole('button', { name: '保存', exact: true }).click();
}

async function markers(page, account) {
  return page.evaluate(async account => {
    const { additionCheckKeys, EditDraftSlot } = await import('/src/editDraftStorage.ts');
    const rows = await additionCheckKeys(account);
    const values = await Promise.all(rows.map(row => new EditDraftSlot(row.scope).read()));
    return values.filter(value => value?.pending).length;
  }, account);
}

for (const state of ['已添加', '后来移除', '本机存储不可用', '含蛋糕后无权追加', '已完成交接']) {
  test(`追加断线后自动核对并清理：${state}`, async () => {
    const { context, page, model } = await fixture();
    try {
      if (state === '本机存储不可用') {
        await context.addInitScript(() => {
          const open = indexedDB.open.bind(indexedDB);
          indexedDB.open = (name, version) => {
            if (name === 'wuhou-order-edits') throw new DOMException('unavailable', 'QuotaExceededError');
            return open(name, version);
          };
        });
        await page.reload();
      }
      const committed = !['含蛋糕后无权追加', '已完成交接'].includes(state);
      let sends = 0, reads = 0, key, connected = false;
      await context.route(`**/api/orders/${orderId}/items`, route => {
        sends++; key = route.request().headers()['idempotency-key'];
        const { item } = route.request().postDataJSON();
        if (committed && state !== '后来移除') model.order.items.push({ ...item, recentNotes: [] });
        model.order.version++;
        if (state === '含蛋糕后无权追加') model.order.items.push({ ...model.order.items[0], itemId: crypto.randomUUID(), productType: 'CAKE' });
        if (state === '已完成交接') model.order.status = 'COMPLETED';
        return route.abort('failed');
      });
      await context.route('**/item-addition-receipts/**', route => {
        reads++;
        assert.equal(route.request().method(), 'GET');
        assert.equal(new URL(route.request().url()).pathname.split('/').pop(), key);
        if (!connected) return route.abort('failed');
        return route.fulfill({ json: { success: true, data: { added: committed, canRetry: false, version: model.order.version } } });
      });
      await submitAddition(page);
      await page.getByText('正在确认「蛋挞」有没有加上…').waitFor();
      assert.equal(await page.getByRole('button', { name: '重新添加' }).count(), 0);
      if (state !== '本机存储不可用') {
        await page.reload();
        await page.getByText('正在确认「蛋挞」有没有加上…').waitFor();
      }
      connected = true;
      await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
      await page.getByText(committed ? /已添加「蛋挞」/ : /上次没有加上「蛋挞」/).waitFor();
      if (state !== '本机存储不可用') assert.equal(await markers(page, model.account), 0);
      assert.equal(sends, 1); assert.ok(reads > 0);
      assert.equal(await page.getByRole('button', { name: '重新添加' }).count(), 0);
    } finally { await context.close(); }
  });
}

for (const retry of [true, false]) {
  test(`确认未追加且有权编辑时由员工决定：${retry ? '重新添加' : '不用了'}`, async () => {
    const { context, page, model } = await fixture();
    try {
      const attempts = [];
      let committed = false;
      await context.route(`**/api/orders/${orderId}/items`, route => {
        const body = route.request().postDataJSON();
        attempts.push({ key: route.request().headers()['idempotency-key'], body });
        model.order.version++;
        if (attempts.length === 1) return route.abort('failed');
        model.order.items.push({ ...body.item, recentNotes: [] }); committed = true;
        return route.abort('failed');
      });
      await context.route('**/item-addition-receipts/**', route => route.fulfill({ json: {
        success: true, data: { added: committed, canRetry: !committed, version: model.order.version },
      } }));
      await submitAddition(page);
      const decision = page.getByRole('button', { name: '重新添加', exact: true });
      await decision.waitFor();
      assert.equal(await markers(page, model.account), 1);
      if (!retry) {
        // 模拟回执已保存、源草稿尚未清理时退出。
        await page.evaluate(async ({ owner, id }) => {
          const { additionCheckKeys, editDraftKey, EditDraftSlot } = await import('/src/editDraftStorage.ts');
          const [journal] = await additionCheckKeys(owner);
          const marker = await new EditDraftSlot(journal.scope).read();
          const source = new EditDraftSlot(editDraftKey(owner, id, 'item', undefined, [true, true, true, true]));
          await source.read();
          if (await source.write(marker) !== 'saved') throw new Error('Could not seed interrupted transfer');
        }, { owner: model.account, id: orderId });
        assert.equal(await markers(page, model.account), 2);
      }
      await page.reload();
      await decision.waitFor();
      assert.equal(attempts.length, 1);
      if (retry) {
        await page.evaluate(() => {
          const open = indexedDB.open.bind(indexedDB);
          indexedDB.open = (name, version) => {
            if (name === 'wuhou-order-edits') throw new DOMException('unavailable', 'SecurityError');
            return open(name, version);
          };
          window.restoreEditStorage = () => { indexedDB.open = open; };
        });
        await decision.click();
        await page.getByRole('alert').filter({ hasText: '本次尚未提交' }).waitFor();
        assert.equal(attempts.length, 1);
        await page.evaluate(() => window.restoreEditStorage());
        await decision.click();
        await page.getByText(/已添加「蛋挞」/).waitFor();
        assert.equal(attempts.length, 2); assert.ok(attempts[0].key);
        assert.equal(attempts[1].key, attempts[0].key);
        assert.deepEqual(attempts[1].body.item, attempts[0].body.item);
        assert.equal(attempts[1].body.expectedVersion, 1);
        assert.equal(model.order.items.filter(item => item.name === '蛋挞').length, 1);
      } else {
        const notice = await decision.locator('xpath=ancestor::*[@role="status"][1]').elementHandle();
        await page.getByRole('button', { name: '不用了' }).click();
        await page.waitForFunction(node => !node.isConnected, notice);
        assert.equal(attempts.length, 1);
        await page.reload();
        await page.getByRole('button', { name: '编辑资料', exact: true }).waitFor();
        assert.equal(await markers(page, model.account), 0);
      }
    } finally { await context.close(); }
  });
}

for (const durable of [true, false]) {
  test(durable ? '一页放弃追加后另一页的旧按钮不能再提交' : '不能使用 IndexedDB 时也能放弃本页追加', async () => {
    const { context, page } = await fixture();
    try {
      if (!durable) {
        await context.addInitScript(() => {
          const open = indexedDB.open.bind(indexedDB);
          indexedDB.open = (name, version) => {
            if (name === 'wuhou-order-edits') throw new DOMException('unavailable', 'SecurityError');
            return open(name, version);
          };
        });
        await page.reload();
      }
      let sends = 0;
      await context.route(`**/api/orders/${orderId}/items`, route => { sends++; return route.abort('failed'); });
      await context.route('**/item-addition-receipts/**', route => route.fulfill({ json: {
        success: true, data: { added: false, canRetry: true, version: 1, orderNo: 'TEST' },
      } }));
      await submitAddition(page);
      const discard = page.getByRole('button', { name: '不用了', exact: true });
      await discard.waitFor();
      const peer = durable ? await context.newPage() : null;
      if (peer) {
        await peer.goto(page.url());
        await peer.getByRole('button', { name: '重新添加' }).waitFor();
      }
      await discard.click();
      await discard.waitFor({ state: 'detached' });
      if (peer) {
        const retry = peer.getByRole('button', { name: '重新添加' });
        await retry.evaluateAll(buttons => buttons[0]?.click());
        await retry.waitFor({ state: 'detached' });
      }
      assert.equal(sends, 1);
    } finally { await context.close(); }
  });
}

test('工作台只自动清理本账号已提交的记录，保留后来主动保存的草稿', async () => {
  const { context, page, model } = await fixture();
  try {
    let connected = false, key, sends = 0, reads = 0;
    await context.route(`**/api/orders/${orderId}/items`, route => {
      key = route.request().headers()['idempotency-key']; sends++;
      return route.abort('failed');
    });
    await context.route('**/item-addition-receipts/**', route => {
      reads++;
      assert.equal(new URL(route.request().url()).pathname.split('/').pop(), key);
      return connected ? route.fulfill({ json: { success: true, data: { added: true, canRetry: false, version: 1 } } }) : route.abort('failed');
    });
    await submitAddition(page);
    await page.getByText('正在确认「蛋挞」有没有加上…').waitFor();
    model.account = '另一员工';
    await page.reload();
    await page.getByRole('button', { name: '编辑资料', exact: true }).waitFor();
    assert.equal(await page.getByText('正在确认「蛋挞」有没有加上…').count(), 0);
    assert.equal(await markers(page, model.account), 0);
    model.account = 'alice';
    await page.reload();
    await page.getByText('正在确认「蛋挞」有没有加上…').waitFor();
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    await page.locator('#edit-customerName').fill('下次继续核对的资料');
    await page.getByText('草稿已保存在本机。', { exact: true }).waitFor();
    await page.goto('about:blank');
    connected = true;
    await page.goto(base + '/#/');
    await page.getByText(/已添加「蛋挞」/).waitFor();
    assert.equal(await markers(page, model.account), 0);
    await page.goto(detailUrl);
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '下次继续核对的资料');
    assert.equal(sends, 1); assert.ok(reads > 0);
  } finally { await context.close(); }
});

test('纯其他订单撤销金额权限后能关闭金额草稿并继续推进', async () => {
  const { context, page, model } = await fixture();
  try {
    const originalPermissions = model.permissions;
    let decorator = false;
    await context.route('**/api/me', route => route.fulfill({ json: { success: true, data: {
      accountId: model.account, nickname: '测试员工', jobRoles: [decorator ? 'DECORATOR' : 'FRONT_DESK_CLERK'],
      access: { permissions: decorator ? ['ORDER_READ', 'ORDER_OTHER_ONLY_MANAGE', 'ORDER_PRODUCTION_UPDATE'] : originalPermissions,
        uiCapabilities: [] },
    } } }));
    await context.route(`**/api/orders/${orderId}/information`, route => {
      decorator = true;
      return route.fulfill({ status: 403, json: { success: false, code: 'FORBIDDEN' } });
    });
    await context.route(`**/api/orders/${orderId}/production-actions`, route => {
      assert.deepEqual(route.request().postDataJSON(), { expectedVersion: 0, action: 'COMPLETE_BASE' });
      model.order = { ...model.order, version: 1, status: 'LAYER' };
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.getByRole('button', { name: '修改金额', exact: true }).click();
    await page.locator('#edit-totalAmount').fill('99');
    await page.getByText('草稿已保存在本机。', { exact: true }).waitFor();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByText('当前岗位无法修改订单金额。已暂存的草稿会保留。').waitFor();
    assert.equal(await page.locator('#edit-totalAmount').count(), 0);
    await page.getByRole('button', { name: '关闭编辑草稿' }).click();
    await page.getByRole('button', { name: '完成出胚', exact: true }).click();
    await page.getByRole('button', { name: '完成夹层', exact: true }).waitFor();
    decorator = false;
    await page.reload();
    await page.getByRole('button', { name: '修改金额', exact: true }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await page.locator('#edit-totalAmount').inputValue(), '99');
  } finally { await context.close(); }
});

test('刷新后客户资料仍以旧快照计算差异，复核后不覆盖同事改动', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    let patch;
    await context.route(`**/api/orders/${orderId}/information`, async route => {
      patch = route.request().postDataJSON();
      return route.fulfill({ json: { success: true, data: { ...model.order, version: 2 } } });
    });
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('本机草稿');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.order = { ...model.order, version: 1, customer: { ...model.order.customer, phone: '13900000000' } };
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '本机草稿');
    assert.equal(await page.getByRole('button', { name: '保存修改', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '核对后继续编辑' }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByText('订单资料已保存').waitFor();
    assert.deepEqual(patch, { expectedVersion: 1, changes: { customerName: '本机草稿' } });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('两个标签页并发编辑时，旧标签页不能覆盖本机草稿', async () => {
  const { context, page } = await fixture();
  try {
    const other = await context.newPage();
    await other.goto(detailUrl);
    for (const tab of [page, other]) {
      await tab.getByRole('button', { name: '编辑资料' }).click();
      await tab.locator('#edit-customerName').waitFor();
    }
    await page.locator('#edit-customerName').fill('第一个标签页');
    await page.getByText('草稿已保存在本机。').waitFor();
    await other.locator('#edit-customerName').fill('第二个标签页');
    await other.getByText(/另一个标签页已更新草稿/).waitFor();
    assert.equal(await other.locator('#edit-customerName').inputValue(), '第二个标签页');
    await other.reload();
    await other.getByRole('button', { name: '编辑资料' }).click();
    await other.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await other.locator('#edit-customerName').inputValue(), '第一个标签页');
  } finally { await context.close(); }
});

test('本机草稿按账号隔离，存储不可用时明确提示并保留当前输入', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('账号 A 的草稿');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.account = 'bob';
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).click();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '合成用户');
    await context.addInitScript(() => {
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (name, version) => {
        if (name === 'wuhou-order-edits') throw new DOMException('synthetic storage denial', 'QuotaExceededError');
        return open(name, version);
      };
    });
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('此时输入仍在页面');
    await page.getByText('无法读写本机草稿，请保留当前页面。').waitFor();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '此时输入仍在页面');
  } finally { await context.close(); }
});

test('整单金额草稿刷新后按原分值恢复并保存', async () => {
  const { context, page, model } = await fixture();
  try {
    model.order = { ...model.order, originalAmountCents: 1000, memberAmountCents: null };
    await page.reload();
    let patch;
    await context.route(`**/api/orders/${orderId}/information`, async route => {
      patch = route.request().postDataJSON();
      model.order = { ...model.order, version: 1, totalAmountCents: patch.changes.originalAmountCents, originalAmountCents: patch.changes.originalAmountCents };
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.getByRole('button', { name: '修改金额' }).click();
    await page.locator('#edit-totalAmount').fill('12.34');
    await page.getByText('草稿已保存在本机。').waitFor();
    await page.reload();
    await page.getByRole('button', { name: '修改金额' }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await page.locator('#edit-totalAmount').inputValue(), '12.34');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByText('金额已保存').waitFor();
    assert.deepEqual(patch, { expectedVersion: 0, changes: { originalAmountCents: 1234 } });
  } finally { await context.close(); }
});

test('较早的本机事务完成时仍等待最新草稿事务', async () => {
  const { context, page } = await fixture();
  try {
    await page.getByRole('button', { name: '编辑资料' }).click();
    const name = page.locator('#edit-customerName');
    await name.waitFor();
    await page.evaluate(() => {
      const open = indexedDB.open.bind(indexedDB);
      let opening = 0;
      window.heldDraftOpens = [];
      indexedDB.open = (name, version) => {
        const request = open(name, version);
        if (name === 'wuhou-order-edits' && opening++ < 2) {
          Object.defineProperty(request, 'onsuccess', {
            set(handler) {
              request.addEventListener('success', event => {
                window.heldDraftOpens.push(() => handler.call(request, event));
              }, { once: true });
            },
          });
        }
        return request;
      };
    });
    await name.fill('较早输入');
    await page.waitForFunction(() => window.heldDraftOpens.length === 1);
    await name.fill('最新输入');
    await page.evaluate(() => window.heldDraftOpens[0]());
    await page.waitForFunction(() => window.heldDraftOpens.length === 2);
    assert.equal(await page.getByText('草稿已保存在本机。').count(), 0);
    await page.getByText('正在保存本机草稿…').waitFor();
    await page.evaluate(() => window.heldDraftOpens[1]());
    await page.getByText('草稿已保存在本机。').waitFor();
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await name.inputValue(), '最新输入');
  } finally { await context.close(); }
});

test('同事登记付款后可查看金额草稿，放弃时只删除该份草稿', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.getByRole('button', { name: '修改金额' }).click();
    await page.locator('#edit-totalAmount').fill('17.32');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.order = { ...model.order, version: 1, paymentStatus: 'PAID' };
    await page.reload();
    await page.getByText('查看本机草稿', { exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '修改金额' }).count(), 0);
    await page.getByRole('button', { name: '金额草稿' }).click();
    const content = page.getByRole('textbox', { name: '草稿内容' });
    assert.match(await content.inputValue(), /17\.32/);
    assert.equal(await content.evaluate(element => element.readOnly), true);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '放弃草稿' }).click();
    await page.getByText('查看本机草稿', { exact: true }).waitFor({ state: 'detached' });
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).waitFor();
    assert.equal(await page.getByText('查看本机草稿', { exact: true }).count(), 0);
  } finally { await context.close(); }
});

test('商品被移除后还能查看对应草稿，不写入其他商品', async () => {
  const { context, page, model } = await fixture();
  try {
    await page.locator('.order-products').getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#item-name').fill('被移除商品的改动');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.order = { ...model.order, version: 1,
      items: [{ ...model.order.items[0], itemId: '10000000-0000-4000-8000-000000000003', name: '仍在订单中的商品' }] };
    await page.reload();
    await page.getByText('查看本机草稿', { exact: true }).click();
    await page.getByRole('button', { name: '商品编辑草稿' }).click();
    assert.match(await page.getByRole('textbox', { name: '草稿内容' }).inputValue(), /被移除商品的改动/);
    assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0);
    assert.equal(model.order.items[0].name, '仍在订单中的商品');
  } finally { await context.close(); }
});

test('店长恢复订单后断线，读取原单确认恢复结果', async () => {
  const { context, page, model, errors } = await fixture();
  try {
    model.permissions.push('ORDER_DELETE', 'ORDER_DELETED_READ');
    model.order = { ...model.order, version: 1, status: 'WAITING_DELIVERY',
      deletion: { deletedAt: '2024-11-01T00:00:00Z', deletedBy: 'store-manager', employeeName: '店长', reason: '误删', expiresAt: null } };
    await page.reload();
    let attempts = 0;
    await context.route(`**/api/orders/${orderId}/restore`, async route => {
      attempts++;
      assert.deepEqual(route.request().postDataJSON(), { expectedVersion: 1 });
      model.order = { ...model.order, version: 2, deletion: null };
      await route.abort('failed');
    });
    page.once('dialog', dialog => {
      assert.match(dialog.message(), /EDIT-RECOVERY.*待自提.*未付款/);
      return dialog.accept();
    });
    await page.getByRole('button', { name: '恢复订单', exact: true }).click();
    await page.locator('.feedback .notice.success').filter({ hasText: '订单已恢复。' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '恢复订单', exact: true }).count(), 0);
    assert.equal(attempts, 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('恢复请求断线且补读仍为已删除时不显示成功，后续更新不会改变本次结果', async () => {
  const { context, page, model } = await fixture();
  try {
    model.permissions.push('ORDER_DELETE', 'ORDER_DELETED_READ');
    model.order = { ...model.order, version: 1,
      deletion: { deletedAt: '2024-11-01T00:00:00Z', deletedBy: 'store-manager', employeeName: '店长', reason: '误删', expiresAt: null } };
    await context.route(`**/api/orders/${orderId}/restore`, route => route.abort('failed'));
    await page.reload();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '恢复订单', exact: true }).click();
    await page.getByText('已重新读取订单，请核对当前资料和操作记录后再操作。').waitFor();
    const restore = page.getByRole('button', { name: '恢复订单', exact: true });
    assert.ok(await restore.isEnabled());
    model.order = { ...model.order, version: 2, deletion: null };
    await context.route('**/api/orders/stream', route => route.fulfill({
      contentType: 'text/event-stream', body: 'event: ready\ndata: {}\n\n',
    }));
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
    await restore.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.feedback .notice.success').filter({ hasText: '订单已恢复。' }).count(), 0);
  } finally { await context.close(); }
});

test('已删除订单刷新后仍能复制资料草稿，失去读取权限后不展示', async () => {
  const { context, page, model } = await fixture();
  try {
    model.permissions.push('ORDER_DELETED_READ');
    await page.reload();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('删除前仍在编辑');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.order = { ...model.order, version: 1, deletion: {
      deletedAt: '2026-11-17T01:00:00Z', deletedBy: 'manager', employeeName: '店长', reason: '合成删除', expiresAt: null,
    } };
    await page.reload();
    await page.getByText('查看本机草稿', { exact: true }).click();
    await page.getByRole('button', { name: '订单资料草稿', exact: true }).click();
    await page.getByRole('textbox', { name: '草稿内容' }).waitFor();
    assert.match(await page.getByRole('textbox', { name: '草稿内容' }).inputValue(), /删除前仍在编辑/);
    assert.equal(await page.getByRole('button', { name: '编辑资料' }).isDisabled(), true);
    await context.route(`**/api/orders/${orderId}`, route => route.fulfill({
      status: 403, json: { success: false, code: 'ORDER_DELETED_FORBIDDEN' },
    }));
    await page.reload();
    await page.getByText(/当前岗位|权限/).first().waitFor();
    assert.equal(await page.getByText('查看本机草稿', { exact: true }).count(), 0);
  } finally { await context.close(); }
});

test('同事改成其他商品后，旧尺寸留作参考，独立名称修改仍可保存', async () => {
  const { context, page, model } = await fixture();
  try {
    const item = { ...model.order.items[0], productType: 'CAKE', attributes: { size: '6' } };
    model.order = { ...model.order, items: [item] };
    await page.reload();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#item-name').fill('本地改名');
    await page.locator('#item-size').fill('8');
    await page.getByText('草稿已保存在本机。').waitFor();
    model.order = { ...model.order, version: 1, items: [{ ...item, productType: 'OTHER', attributes: { specification: '尺寸：6' } }] };
    let patch;
    await context.route(`**/api/orders/${orderId}`, route => {
      if (route.request().method() === 'PATCH') {
        patch = route.request().postDataJSON();
        model.order = { ...model.order, version: 2, items: [{ ...model.order.items[0], ...patch.changes }] };
      }
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    await page.reload();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    const save = page.getByRole('button', { name: '保存', exact: true });
    assert.equal(await save.isDisabled(), true);
    await page.getByRole('button', { name: '按最新分类继续', exact: true }).click();
    assert.match(await page.getByRole('textbox', { name: '分类核对前的规格' }).inputValue(), /尺寸：8/);
    assert.equal(await page.locator('#item-specification').inputValue(), '尺寸：6');
    await save.click();
    await page.getByText(/商品已保存/).waitFor();
    assert.deepEqual(patch, { expectedVersion: 1, itemId: item.itemId, changes: { name: '本地改名' } });
    assert.deepEqual(model.order.items[0].attributes, { specification: '尺寸：6' });
  } finally { await context.close(); }
});

test('关闭被远端删除锁定的编辑器保留暂存图片，恢复原单后可继续', async () => {
  const { context, page, model, select } = await fixture();
  try {
    model.permissions.push('ORDER_DELETE', 'ORDER_DELETED_READ');
    await page.reload();
    await page.clock.install();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('保留带图草稿');
    await page.getByText('草稿已保存在本机。').waitFor();
    await select(['locked.png']);
    await page.getByText('待保存：保存修改后上传').waitFor();
    model.order = { ...model.order, version: 1, deletion: {
      deletedAt: '2026-11-17T01:00:00Z', deletedBy: 'manager', employeeName: '店长', reason: '合成删除', expiresAt: null,
    } };
    await page.clock.fastForward(30_010);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '关闭编辑草稿', exact: true }).click();
    const staged = await page.evaluate(async ({ accountId, id }) =>
      (await import('/src/draftImages.ts')).editImageQueue(accountId, id), { accountId: model.account, id: orderId });
    assert.equal(staged.length, 1);
    await context.route(`**/api/orders/${orderId}/restore`, route => {
      model.order = { ...model.order, version: 2, deletion: null };
      return route.fulfill({ json: { success: true, data: model.order } });
    });
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '恢复订单', exact: true }).click();
    await page.getByRole('button', { name: '继续编辑并恢复图片' }).click();
    await page.getByRole('button', { name: '恢复草稿' }).click();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '保留带图草稿');
    assert.equal(model.uploads.length, 0);
  } finally { await context.close(); }
});

test('同页后台刷新被拒时隐藏已缓存的订单资料和编辑器', async () => {
  const { context, page } = await fixture();
  try {
    const title = page.getByRole('heading', { level: 1, name: '已有商品', exact: true });
    await title.waitFor();
    await page.getByText('订单 #EDIT-RECOVERY', { exact: true }).waitFor();
    await page.getByRole('button', { name: '编辑资料' }).click();
    await page.locator('#edit-customerName').fill('仅本机保存');
    await page.getByText('草稿已保存在本机。').waitFor();
    await context.route(`**/api/orders/${orderId}`, route => route.fulfill({
      status: 403, json: { success: false, code: 'ORDER_DELETED_FORBIDDEN' },
    }));
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await page.getByText(/当前岗位|权限/).first().waitFor();
    assert.equal(await title.count(), 0);
    assert.equal(await page.locator('#edit-customerName').count(), 0);
    assert.equal(await page.getByText('合成用户', { exact: true }).count(), 0);
  } finally { await context.close(); }
});

test('整单编辑撤权后可以关闭并保留草稿，商品维护仍可用', async () => {
  const { context, page, model } = await fixture();
  try {
    const originalPermissions = model.permissions;
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    await page.locator('#edit-customerName').fill('保留待核对资料');
    await page.getByText('草稿已保存在本机。').waitFor();
    await context.route(`**/api/orders/${orderId}/information`, route => {
      model.permissions = originalPermissions.map(permission => permission === 'ORDER_EDIT' ? 'ORDER_ITEM_EDIT' : permission);
      return route.fulfill({ status: 403, json: { success: false, code: 'FORBIDDEN' } });
    });
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByText('当前岗位无法修改订单资料。已暂存的草稿会保留。', { exact: true }).waitFor();
    assert.equal(await page.locator('#edit-customerName').count(), 0);
    await page.getByRole('button', { name: '关闭编辑草稿', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '编辑资料', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '修改金额', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '编辑', exact: true }).isEnabled(), true);
    assert.equal(await page.getByRole('button', { name: '添加商品', exact: true }).isEnabled(), true);

    model.permissions = originalPermissions;
    await page.reload();
    await page.getByRole('button', { name: '编辑资料', exact: true }).click();
    await page.getByRole('button', { name: '恢复草稿', exact: true }).click();
    assert.equal(await page.locator('#edit-customerName').inputValue(), '保留待核对资料');
  } finally { await context.close(); }
});
