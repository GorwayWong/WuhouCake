import { paymentMethods } from './orderPayment';

export function PaymentChannels({ value, onChange, disabled, disableAdding = false, errorId }: {
  value: string[]; onChange: (methods: string[]) => void; disabled: boolean; disableAdding?: boolean; errorId?: string;
}) {
  return <fieldset id="paymentMethod" data-field-name="paymentMethod" aria-invalid={errorId ? true : undefined} aria-describedby={errorId} className="payment-channels" disabled={disabled}>
    <legend>支付方式（可多选）</legend>
    {Object.entries(paymentMethods).filter(([method]) => method !== 'UNPAID').map(([method, label]) =>
      <label key={method}><input type="checkbox" disabled={disableAdding && !value.includes(method)} checked={value.includes(method)} onChange={event =>
        onChange(event.target.checked ? [...value, method] : value.filter(item => item !== method))} />{label}</label>)}
  </fieldset>;
}
