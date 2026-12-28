import { useState } from 'react';
import type { Detail } from './types';
import { PaymentChannels } from './PaymentChannels';
import { selectedMethods } from './orderPayment';

export function OrderPaymentEditor({ order, disabled, save, editingAmount, reversalBlocked, retryMethods }: {
  retryMethods?: string[];
  editingAmount: boolean; reversalBlocked: boolean; order: Detail; disabled: boolean; save: (methods: string[]) => void;
}) {
  const current = selectedMethods(order);
  const [methods, setMethods] = useState(retryMethods?.length ? retryMethods : current);
  const paid = order.paymentStatus === 'PAID';
  const [expanded, setExpanded] = useState(paid && Boolean(retryMethods?.length));
  disabled = disabled || !paid && order.totalAmountCents == null;
  const unchanged = methods.length === current.length && methods.every(method => current.includes(method));
  return <div className="order-payment-editor">
    {paid && !editingAmount && <button type="button" className="secondary compact" disabled={disabled} aria-expanded={expanded}
      onClick={() => { setMethods(current); setExpanded(!expanded); }}>{expanded ? '收起付款编辑' : '修改付款登记'}</button>}
    {paid && (editingAmount || expanded) && <div className="notice payment-lock">
      <p>已登记付款，请先撤销付款登记再改价。</p>
      <button type="button" className="secondary" disabled={reversalBlocked} onClick={() => {
        if (window.confirm('撤销后订单将改为未付款，当前付款时间会清除。确定撤销付款登记？')) save([]);
      }}>撤销付款登记</button>
    </div>}
    {(!paid || (expanded && !editingAmount)) && <>
      <PaymentChannels value={methods} onChange={setMethods} disabled={disabled} />
      <button type="button" className="secondary" disabled={disabled || unchanged || !methods.length} onClick={() => save(methods)}>
        {paid ? '保存支付方式' : '确认已付款'}
      </button>
      {!paid && <p className="form-help">{order.totalAmountCents == null ? '请填写订单金额后再登记付款。' : '请核对整单已付清，再登记支付方式。'}</p>}
    </>}
  </div>;
}
