export const paymentMethods: Readonly<Record<string, string>> = {
  UNIONPAY: '银联', MEMBER_CARD: '扣卡', BANK_TRANSFER: '对公转账', SERVICE_WECHAT: '客服微信', WECHAT_PAY: '微信小程序', CASH: '现金',
  DOUYIN_GROUP_BUY: '抖音团购', MEITUAN_GROUP_BUY: '美团团购', YINBAO_PAY: '银豹付', UNPAID: '未付',
};
export function effectiveOrderAmount(original: number | null, member: number | null): number | null { return member ?? original; }
export function paymentMethodLabel(method: string | null | undefined, status: string | null): string {
  return method ? paymentMethods[method] || method : status === 'PAID' ? '已付款（方式未记录）' : '未付';
}

export function selectedMethods(value: { paymentMethods?: string[] | null; paymentMethod?: string | null }): string[] {
  return value.paymentMethods ?? (value.paymentMethod && value.paymentMethod !== 'UNPAID' ? [value.paymentMethod] : []);
}

export function validChannels(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(method => typeof method === 'string' && method !== 'UNPAID' && Object.hasOwn(paymentMethods, method));
}

export function channelLabels(methods: string[]): string {
  return Object.keys(paymentMethods).filter(method => methods.includes(method)).map(method => paymentMethods[method]).join('、');
}
