import { ProductFieldLabel, ProductFormFields } from './ProductFormFields';
import { changePickupTime, changeFinishTime, pickupTimeLabel } from './orderTimes';
import { FinishTimeHelp } from './FinishTimeHelp';
import { Plus, Trash } from '@phosphor-icons/react';
import { DateInput } from './DateInput';
import { ProductTypeSelect } from './ProductTypeSelect';
import { Select } from './Select';
import { EmployeeSelect } from './EmployeeSelect';
import { changeItemDraft, newItem } from './orderForm';
import { productTypeLabel } from './productTypes';
import type { SubmissionDraft } from './customerSubmission';
import { productFormLabels, type ProductFormField } from './productFormLayout';
import { useRef } from 'react';
import { SubmissionItemImages } from './SubmissionItemImages';
import type { SubmissionImageScope } from './SubmissionItemImages';
import type { SubmissionContent, SubmissionItemDraft } from './customerSubmission';

export const deliveryNotice = '3公里以内满58元免运费，未满58元收6元。超过3公里至7公里，满120元免运费，满58元不足120元收6元，未满58元请咨询客服。超过7公里运费另算。节假日运费可能调整，节假日高峰或暴雨天气配送可能延误，建议自提。';

const ignoreImagePending = () => {};

export function SubmissionFields({ draft, onChange, errors, busy, staff = false, confirmerName, imageScope, original, markImagePending = ignoreImagePending }: {
  draft: SubmissionDraft; onChange: (value: SubmissionDraft) => void; errors: Record<string, string>; busy: boolean; staff?: boolean; confirmerName?: string;
  imageScope: SubmissionImageScope; original?: SubmissionContent; markImagePending?: (item: string, active: boolean) => void;
}) {
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };
  const customerRows: ProductFormField[][] = [['size', 'quantity'], ['base', 'flavor'], ['filling'], ['message'], ['requirements']];
  const customerLabels: Partial<Record<ProductFormField, string>> = { size: '尺寸（寸）', base: '内胚', flavor: '奶油', filling: '夹心馅料', requirements: '其他要求' };
  const hints: Partial<Record<ProductFormField, string>> = { base: '（不填默认原味）', flavor: '（不填默认原味动物奶油）', filling: '（不填默认芒果）' };
  const label = (field: ProductFormField, required: boolean) => staff ? <ProductFieldLabel field={field} required={required} /> : <>{customerLabels[field] ?? productFormLabels[field]}{required && ' *'}{hints[field] && <small className="specification-default-hint">{hints[field]}</small>}</>;
  const props = (name: string) => ({ id: name, name, 'aria-invalid': Boolean(errors[name]), 'aria-describedby': errors[name] ? name + '-error' : undefined });
  const issue = (name: string) => errors[name] && <span className="field-error" id={name + '-error'}>{errors[name]}</span>;
  const updateItem = (index: number, patch: Partial<SubmissionItemDraft>, specification?: string) => onChange({ ...draft,
    items: draft.items.map((item, i) => i === index ? { ...item, ...changeItemDraft(item, patch, specification) } : item) });
  return <fieldset className="create-fields submission-fields" disabled={busy}>
    <section className="panel create-group"><h2>收货信息</h2><div className="create-grid">
      <label>联系电话 *<input {...props('phone')} type="tel" autoComplete="tel" value={draft.phone} maxLength={32} required onChange={e => onChange({ ...draft, phone: e.target.value })} />{issue('phone')}</label>
      <label>会员手机号（选填）<input {...props('memberPhone')} type="tel" value={draft.memberPhone} maxLength={32} onChange={e => onChange({ ...draft, memberPhone: e.target.value })} />{issue('memberPhone')}</label>
      <label>收货方式<Select {...props('fulfillmentType')} label="收货方式" value={draft.fulfillmentType} disabled={busy} onChange={value => onChange({ ...draft, fulfillmentType: value as SubmissionDraft['fulfillmentType'] })}><option value="DELIVERY">配送上门</option><option value="PICKUP">门店自提</option></Select></label>
      <label>{pickupTimeLabel(draft.fulfillmentType)}（北京时间） *<DateInput {...props('requestedReceiveAt')} type="datetime-local" label={pickupTimeLabel(draft.fulfillmentType)} value={draft.requestedReceiveAt} required disabled={busy} onChange={value => onChange(changePickupTime(draft, value))} />{issue('requestedReceiveAt')}{!staff && draft.fulfillmentType === 'DELIVERY' && <span className="form-help">请填写配送员到门店取货的时间。不确定时，请先联系门店客服。</span>}</label>
      <label className="form-wide">{draft.fulfillmentType === 'DELIVERY' ? '配送地址 *' : '地址（选填）'}<textarea {...props('address')} autoComplete="street-address" rows={2} value={draft.address} maxLength={2000} required={draft.fulfillmentType === 'DELIVERY'} onChange={e => onChange({ ...draft, address: e.target.value })} />{issue('address')}</label>
      {!staff && draft.fulfillmentType === 'DELIVERY' && <p className="form-wide form-help">运费说明：{deliveryNotice}</p>}
    </div></section>
    <section className="panel create-group"><div className="section-heading"><h2>商品信息</h2><span className="muted">{draft.items.length} 项商品</span></div>
      {draft.items.map((item, index) => <div className="create-item" key={item.key}>
        <div className="create-item-heading product-form-heading"><h3>商品 {index + 1}</h3>
          <label className="product-type-field" htmlFor={`items.${index}.productType`}><span className="form-field-heading">商品类型 *</span><ProductTypeSelect {...props(`items.${index}.productType`)} value={item.productType} disabled={busy} required onChange={value => {
            const defaultName = !staff && value === 'OTHER' ? '' : productTypeLabel(value);
            const name = !item.name.trim() || item.name === productTypeLabel(item.productType) ? defaultName : item.name;
            const next = changeItemDraft(item, { productType: value, name });
            onChange({ ...draft, items: draft.items.map((other, i) => i === index ? { ...item, ...next } : other) });
          }} />{issue(`items.${index}.productType`)}</label>
          <button type="button" className="text-button danger" disabled={busy || draft.items.length === 1} onClick={() => onChange({ ...draft, items: draft.items.filter((_, i) => i !== index) })}><Trash />移除商品 {index + 1}</button>
        </div>
        <ProductFormFields type={item.productType} rows={staff ? undefined : item.productType === 'OTHER' ? [['name', 'quantity'], ['specification'], ['requirements']] : customerRows} renderField={field => {
          const name = `items.${index}.${field}`, required = field === 'name' || field === 'size';
          if (field === 'name' || field === 'quantity' || field === 'unitPrice' || field === 'memberPrice') return <label htmlFor={name}><span className="form-field-heading">{label(field, required)}</span><input {...props(name)} maxLength={field === 'name' ? 128 : undefined} inputMode={field === 'quantity' ? 'numeric' : field.endsWith('Price') ? 'decimal' : undefined} value={item[field]} placeholder={field === 'quantity' ? '未填按 1 件' : undefined} required={required} onChange={event => updateItem(index, { [field]: event.target.value })} />{issue(name)}</label>;
          return <label htmlFor={name}><span className="form-field-heading">{label(field, required)}</span>{(field === 'requirements' || field === 'filling' || field === 'specification') ? <textarea {...props(name)} maxLength={field === 'specification' ? 16000 : 2000} rows={2} value={item.attributes[field] || ''} onChange={event => updateItem(index, { attributes: { ...item.attributes, [field]: event.target.value } }, field)} /> : <input {...props(name)} maxLength={2000} required={required} value={item.attributes[field] || ''} onChange={event => updateItem(index, { attributes: { ...item.attributes, [field]: event.target.value } }, field)} />}{issue(name)}{!staff && field === 'filling' && <span className="form-help">可换火龙果、草莓、奥利奥碎、黄油脆片、脆啵啵、马蹄爆爆珠，也可混搭，最多三种。</span>}</label>;
        }} />
        <SubmissionItemImages scope={imageScope} item={item.key} selected={item.imageIds || []}
          originals={original?.items.find(row => row.itemId === item.key)?.imageIds || []} markPending={markImagePending}
          setSelected={update => {
            const current = latest.current.draft;
            latest.current.onChange({ ...current, items: current.items.map(row => row.key === item.key ? { ...row, imageIds: update(row.imageIds || []) } : row) });
          }} />
      </div>)}
      <button type="button" className="secondary" disabled={busy || draft.items.length >= 30} onClick={() => onChange({ ...draft, items: [...draft.items, { ...newItem(), name: '蛋糕' }] })}><Plus />添加商品</button>{issue('items')}
    </section>
    {staff && <section className="panel create-group"><h2>接单信息</h2><div className="create-grid">
      <label>整单约定金额（元） *<input {...props('totalAmount')} inputMode="decimal" value={draft.totalAmount} onChange={e => onChange({ ...draft, totalAmount: e.target.value })} />{issue('totalAmount')}</label>
      <label>业绩归属员工<EmployeeSelect id="creditedEmployeeId" name="creditedEmployeeId" label="业绩归属员工" emptyLabel={`跟随确认员工${confirmerName ? `（当前：${confirmerName}）` : ''}`} value={draft.creditedEmployeeId} disabled={busy} onChange={value => onChange({ ...draft, creditedEmployeeId: value })} />{issue('creditedEmployeeId')}</label>
      <label className="form-wide">出品时间（选填）<DateInput {...props('plannedFinishAt')} type="datetime-local" label="出品时间" value={draft.plannedFinishAt} disabled={busy} onChange={value => onChange(changeFinishTime(draft, value))} />{issue('plannedFinishAt')}<FinishTimeHelp draft={draft} error={errors.plannedFinishAt} disabled={busy} onChange={onChange} /></label>
    </div></section>}
  </fieldset>;
}
