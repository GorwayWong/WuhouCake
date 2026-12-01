import { useState } from 'react';
import type { Detail } from './types';
import { PaymentChannels } from './PaymentChannels';
import { selectedMethods } from './orderPayment';

export function OrderPaymentEditor({ order, disabled, save }: {
  order: Detail; disabled: boolean; save: (methods: string[]) => void;
}) {
  const current = selectedMethods(order);
  const [methods, setMethods] = useState(current);
  const paid = order.paymentStatus === 'PAID';
  disabled = disabled || !paid && order.totalAmountCents == null;
  const unchanged = methods.length === current.length && methods.every(method => current.includes(method));
  return <div className="order-payment-editor">
    <PaymentChannels value={methods} onChange={setMethods} disabled={disabled} />
    <button type="button" className="secondary" disabled={disabled || unchanged || !methods.length} onClick={() => save(methods)}>
      {paid ? '保存支付方式' : '确认已付款'}</button>
    <p className="form-help">{!paid && order.totalAmountCents == null ? '请填写订单金额后再登记付款。' : '请核对整单已付清，再登记支付方式。'}</p>
  </div>;
}
