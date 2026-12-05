import { validDate } from './orderForm.ts';
import { shiftDate } from './dates.ts';
import { exportOptions } from './exportFiles.ts';
import { calendarStatusOptions, calendarStatusCriteria } from './calendarFilters.ts';
import { orderingMethodError, type OrderingMethodDraft } from './orderingMethod.ts';
import { paymentMethods } from './orderPayment.ts';

export interface ManagementDraft extends OrderingMethodDraft { from: string; through: string; status: string; paymentStatus: string; fulfillmentType: string;
  sizeInches: string; creditedEmployeeId: string; unassigned: boolean; includeCancelled: boolean; keyword: string; productName?: string; paymentMethod?: string; dateBasis: string; hasWorkNotes?: boolean; allUnpaid?: boolean; deleted?: boolean }
export interface ManagementView { draft: ManagementDraft; applied: ManagementDraft; page: number }
export const orderPageSize = 10;
export function orderPagination(total: number, page: number) {
  const count = Number.isSafeInteger(total) && total > 0 ? total : 0;
  const size = orderPageSize;
  const last = Math.max(1, Math.ceil(count / size));
  const current = Math.max(1, Math.min(Number.isSafeInteger(page) ? page : 1, last));
  let pages: (number | 'gap')[];
  if (last <= 7) pages = Array.from({ length: last }, (_, index) => index + 1);
  else if (current <= 4) pages = [1, 2, 3, 4, 5, 'gap', last];
  else if (current >= last - 3) pages = [1, 'gap', last - 4, last - 3, last - 2, last - 1, last];
  else pages = [1, 'gap', current - 1, current, current + 1, 'gap', last];
  return { total: count, size, last, current, from: count ? (current - 1) * size + 1 : 0, through: Math.min(current * size, count), pages };
}
export function defaultManagementDraft(date: string): ManagementDraft {
  return { from: date.slice(0, 8) + '01', through: date, status: '', paymentStatus: '', fulfillmentType: '',
    sizeInches: '', creditedEmployeeId: '', unassigned: false, includeCancelled: false, keyword: '', productName: '', orderingMethod: '', paymentMethod: '', dateBasis: 'CREATED' };
}
export function managementQuery(draft: ManagementDraft): string {
  if (draft.allUnpaid && !draft.deleted) return new URLSearchParams({ allUnpaid: 'true' }).toString();
  if (!validDate(draft.from) || !validDate(draft.through) || draft.from > draft.through) throw new Error('请填写有效的开始和结束日期，结束日期不能早于开始日期。');
  const to = shiftDate(draft.through, 1);
  if ((Date.parse(to) - Date.parse(draft.from)) / 86400000 > 366) throw new Error('一次最多查询 366 天，请缩小日期范围。');
  const query = new URLSearchParams({ from: draft.from, to, includeCancelled: String(draft.includeCancelled), unassigned: String(draft.unassigned) });
  if (draft.hasWorkNotes) query.set('hasWorkNotes', 'true');
  if (draft.deleted) query.set('deleted', 'true');
  if (!['RECEIVE', 'CREATED'].includes(draft.dateBasis)) throw new Error('请选择有效的日期口径。');
  query.set('dateBasis', draft.dateBasis);
  const criteria = calendarStatusCriteria(draft.status);
  if (draft.status) {
    if (!calendarStatusOptions(false).some(([value]) => value === draft.status)) throw new Error('请选择有效的订单状态。');
    query.set('status', criteria.view ? 'DELIVERY_VIEW' : criteria.status!);
  }
  for (const key of ['paymentStatus', 'fulfillmentType'] as const) if (draft[key]) {
    if (!Object.hasOwn(exportOptions[key], draft[key])) throw new Error('筛选条件无效，请重新选择。');
    query.set(key, draft[key]);
  }
  if (criteria.fulfillmentType) query.set('fulfillmentType', criteria.fulfillmentType);
  if (criteria.view) query.set('fulfillmentType', 'DELIVERY');
  if (draft.sizeInches.trim()) query.set('sizeInches', draft.sizeInches.trim());
  if (draft.creditedEmployeeId && !draft.unassigned) {
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(draft.creditedEmployeeId)) throw new Error('请选择有效的员工。');
    query.set('creditedEmployeeId', draft.creditedEmployeeId);
  }
  if (draft.keyword.trim()) query.set('keyword', draft.keyword.trim());
  const productName = draft.productName?.trim();
  if (productName && productName.length > 100) throw new Error('商品名称最多填写 100 字。');
  if (productName) query.set('productName', productName);
  const channelError = orderingMethodError(draft);
  if (channelError) throw new Error(channelError);
  if (draft.orderingMethod?.trim()) query.set('orderingMethod', draft.orderingMethod.trim());
  if (draft.paymentMethod) {
    if (draft.paymentMethod !== 'UNKNOWN' && !Object.hasOwn(paymentMethods, draft.paymentMethod)) throw new Error('请选择有效的支付方式。');
    query.set('paymentMethod', draft.paymentMethod);
  }
  return query.toString();
}
export { exactYuan } from './money.ts';
