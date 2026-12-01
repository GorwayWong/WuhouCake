import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultManagementDraft, managementQuery, exactYuan, orderPagination } from '../src/management.ts';
import { allCalendarFilters, matchesCalendarFilters } from '../src/calendarFilters.ts';
import { itemInput, newItem } from '../src/orderForm.ts';

test('商品名称与客户关键词独立传递，兼容旧视图并受长度和快捷模式约束', () => {
  const draft = { ...defaultManagementDraft('2026-11-05'), keyword: ' 139 ', productName: " 草莓%_'蛋糕 " };
  const query = new URLSearchParams(managementQuery(draft));
  assert.equal(query.get('keyword'), '139'); assert.equal(query.get('productName'), "草莓%_'蛋糕");
  for (const productName of [undefined, '', '　 ']) assert.equal(new URLSearchParams(managementQuery({ ...draft, productName })).has('productName'), false);
  assert.equal(new URLSearchParams(managementQuery({ ...draft, productName: '糕'.repeat(100) })).get('productName')?.length, 100);
  assert.throws(() => managementQuery({ ...draft, productName: '糕'.repeat(101) }));
  assert.equal(managementQuery({ ...draft, allUnpaid: true, productName: '糕'.repeat(101) }), 'allUnpaid=true');
  assert.equal(defaultManagementDraft('2026-11-05').productName, '');
});

test('管理默认查询本月录单日期，未来收货的预约单不被收货范围排除', () => {
  const draft = defaultManagementDraft('2026-10-17');
  const q = new URLSearchParams(managementQuery(draft));
  assert.equal(q.get('dateBasis'), 'CREATED');
  assert.equal(q.get('from'), '2026-10-01'); assert.equal(q.get('to'), '2026-10-18');
  assert.equal(q.get('includeCancelled'), 'false'); assert.equal(q.has('status'), false);
  assert.equal(new URLSearchParams(managementQuery({ ...draft, dateBasis: 'RECEIVE', through: '2026-11-01' })).get('dateBasis'), 'RECEIVE');
});

test('经营条件保留尺寸文本并验证日期、员工与金额', () => {
  const draft = { from: '2026-10-01', through: '2026-10-31', status: '', paymentStatus: '', fulfillmentType: '', sizeInches: '8.00', creditedEmployeeId: '', unassigned: false, includeCancelled: false, keyword: ' 合成 ', dateBasis: 'RECEIVE' };
  const q = new URLSearchParams(managementQuery(draft));
  assert.equal(q.get('to'), '2026-11-01'); assert.equal(q.get('sizeInches'), '8.00'); assert.equal(q.get('includeCancelled'), 'false'); assert.equal(q.get('keyword'), '合成');
  const textSize = new URLSearchParams(managementQuery({ ...draft, sizeInches: ' 6+8寸双层  ' }));
  assert.equal(textSize.get('sizeInches'), '6+8寸双层');
  assert.throws(() => managementQuery({ ...draft, through: '2026-02-30' })); assert.throws(() => managementQuery({ ...draft, status: 'bad' }));
  assert.equal(exactYuan('900719925474099100'), '9007199254740991.00');
  assert.equal(q.get('dateBasis'), 'RECEIVE');
  assert.equal(new URLSearchParams(managementQuery({ ...draft, dateBasis: 'CREATED' })).get('dateBasis'), 'CREATED');
  assert.throws(() => managementQuery({ ...draft, dateBasis: 'bad' }));
});
test('日历默认全部，两个筛选共同生效', () => {
  assert.deepEqual(allCalendarFilters, { status: '', paymentStatus: '' });
  assert.equal(matchesCalendarFilters({ status: 'COMPLETED', paymentStatus: 'PAID' }, { status: '', paymentStatus: '' }), true);
  assert.equal(matchesCalendarFilters({ status: 'LAYER', paymentStatus: 'PAID' }, { status: 'LAYER', paymentStatus: 'UNPAID' }), false);
});
test('商品提交保留尺寸格式并补齐默认规格', () => {
  const draft = newItem(); draft.name = '合成蛋糕'; draft.attributes.size = '08.00'; draft.attributes.base = ' '; draft.attributes.filling = '';
  assert.deepEqual(itemInput(draft).item?.attributes, { size: '08.00', base: '原味', filling: '芒果', flavor: '原味奶油' });
  draft.attributes.size = '  心形  20×15cm  ';
  assert.equal(itemInput(draft).item?.attributes.size, '心形  20×15cm');
});

test('订单分页覆盖空结果、末页、页码窗口及结果减少后的回退', () => {
  assert.deepEqual(orderPagination(0, 1), { total: 0, size: 10, last: 1, current: 1, from: 0, through: 0, pages: [1] });
  const last = orderPagination(53, 6);
  assert.equal(last.from, 51); assert.equal(last.through, 53); assert.deepEqual(last.pages, [1, 2, 3, 4, 5, 6]);
  assert.equal(orderPagination(53, 7).current, 6);
  assert.equal(orderPagination(12, 3).current, 2);
  assert.deepEqual(orderPagination(310, 10).pages, [1, 'gap', 9, 10, 11, 'gap', 31]);
  assert.deepEqual(orderPagination(310, 1).pages, [1, 2, 3, 4, 5, 'gap', 31]);
  assert.deepEqual(orderPagination(310, 31).pages, [1, 'gap', 27, 28, 29, 30, 31]);
});
test('已删除模式独立于所有历史未付款，日期半开区间及原状态筛选保留', () => {
  const draft = { ...defaultManagementDraft('2026-10-25'), deleted: true, allUnpaid: true, status: 'CANCELLED' };
  const query = new URLSearchParams(managementQuery(draft));
  assert.equal(query.get('deleted'), 'true'); assert.equal(query.get('status'), 'CANCELLED');
  assert.equal(query.get('from'), '2026-10-01'); assert.equal(query.get('to'), '2026-10-26');
  assert.equal(query.has('allUnpaid'), false);
});

test('经营查询按工作台的交接状态筛选，并保留支付方式', () => {
  const draft = defaultManagementDraft('2026-12-01');
  for (const [choice, status, type] of [
    ['WAITING_DELIVERY:DELIVERY', 'WAITING_DELIVERY', 'DELIVERY'],
    ['WAITING_DELIVERY:PICKUP', 'WAITING_DELIVERY', 'PICKUP'],
    ['COMPLETED:DELIVERY', 'COMPLETED', 'DELIVERY'],
    ['COMPLETED:PICKUP', 'COMPLETED', 'PICKUP'],
    ['delivery', 'DELIVERY_VIEW', 'DELIVERY'],
  ]) {
    const query = new URLSearchParams(managementQuery({ ...draft, status: choice, paymentMethod: 'MEITUAN_GROUP_BUY' }));
    assert.equal(query.get('status'), status);
    assert.equal(query.get('fulfillmentType'), type);
    assert.equal(query.get('paymentMethod'), 'MEITUAN_GROUP_BUY');
  }
  assert.throws(() => managementQuery({ ...draft, paymentMethod: 'invalid' }));
  assert.equal(managementQuery({ ...draft, paymentMethod: 'CASH', allUnpaid: true }), 'allUnpaid=true');
});

test('自定义下单方式与支付方式及付款状态分别传递', () => {
  const draft = { ...defaultManagementDraft('2026-12-01'), orderingMethodCustom: true,
    orderingMethod: ' 电话预订 ', paymentMethod: 'YINBAO_PAY', paymentStatus: 'PAID' };
  const query = new URLSearchParams(managementQuery(draft));
  assert.equal(query.get('orderingMethod'), '电话预订');
  assert.equal(query.get('paymentMethod'), 'YINBAO_PAY');
  assert.equal(query.get('paymentStatus'), 'PAID');
  assert.throws(() => managementQuery({ ...draft, orderingMethod: ' ' }));
  assert.throws(() => managementQuery({ ...draft, paymentMethod: '客服号' }));
  assert.equal(managementQuery({ ...draft, allUnpaid: true }), 'allUnpaid=true');
});
