import test from 'node:test';
import assert from 'node:assert/strict';
import { orderingMethods, customOrderingMethod, orderingMethodError } from '../src/orderingMethod.ts';
import { createOrderRequest, newDraft } from '../src/orderForm.ts';

test('下单方式常用值、自定义值和历史值保持原文，其他空白不能提交', () => {
  assert.deepEqual(orderingMethods, ['老板', '小程序', '到店', '客服号']);
  assert.equal(customOrderingMethod({ orderingMethod: '下单人' }), true);
  for (const orderingMethod of orderingMethods) assert.equal(customOrderingMethod({ orderingMethod }), false);
  assert.equal(customOrderingMethod({ orderingMethod: ' 微信 ' }), true);
  assert.equal(customOrderingMethod({ orderingMethod: '', orderingMethodCustom: true }), true);
  assert.ok(orderingMethodError({ orderingMethodCustom: true, orderingMethod: '　 ' }));
  assert.equal(orderingMethodError({ orderingMethod: '长'.repeat(80) }), undefined);
  assert.ok(orderingMethodError({ orderingMethod: '长'.repeat(81) }));
  const draft = { ...newDraft('2026-11-05'), orderingMethodCustom: true };
  assert.ok(createOrderRequest(draft).errors.orderingMethod);
});
