import { PriceAmountHint, PriceReference, draftPriceItems } from './PriceReference';
import { draftQuoteCents } from './orderForm';
import { today } from './dates';
import { Select } from './Select';
import { PaymentChannels } from './PaymentChannels';
import { selectedMethods } from './orderPayment';
import { ProductFieldLabel, ProductFormFields } from './ProductFormFields';
import { firstProductFormError, productFormRows } from './productFormLayout';
import { DraftItemImages } from './DraftItemImages';
import { DraftImageReceiptError, localImageError, requireDraftImages } from './draftImages';
import type { ImageScope } from './draftImages';
import { changePickupTime, changeFinishTime, pickupTimeLabel } from './orderTimes';
import { FinishTimeHelp } from './FinishTimeHelp';
import { createContext, useContext, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Cake, Plus, Trash, Receipt, CurrencyCny } from '@phosphor-icons/react';
import { ApiError, creationResultUnknown, errorText } from './api';
import type { DuplicateOrderMatch } from './orderDraftStorage';
import { changeItemDraft, createOrderRequest, newItem } from './orderForm';
import { OrderRecognition } from './OrderRecognition';
import { foldOtherRecognitionFeedback, formFeedback, retainRecognitionFeedback } from './recognition';
import type { RecognitionFeedbackMap } from './recognition';
import { ItemPageNumber } from './ItemPageNumber';
import { OrderPackagePicker } from './OrderPackagePicker';
import { DateInput } from './DateInput';
import { OrderingMethodInput } from './OrderingMethodInput';
import { ProductTypeSelect } from './ProductTypeSelect';
import { focusFormField } from './formFocus';
import { itemKeyForField, selectItemAfterChange } from './orderItemView';
import type { ItemDraft, OrderDraft } from './orderForm';
import type { CreateOrderRequest } from './types';
import type { DraftEditor } from './orderDraftStorage';

const RecognitionFields = createContext<RecognitionFeedbackMap>({});
function Field({ label, name, error, children, wide = false, className = '' }: { label: ReactNode; name: string; error?: string; children: ReactNode; wide?: boolean; className?: string }) {
  const mark = useContext(RecognitionFields)[name];
  const message = error || mark?.error;
  const imported = Boolean(mark && !mark.error && mark.source !== 'DEFAULT');
  return <label className={[wide ? 'form-wide' : '', imported ? 'recognition-filled' : '', className].filter(Boolean).join(' ') || undefined} htmlFor={name} data-recognition={mark ? 'true' : undefined}>
    <span className="form-field-heading">{label}{mark && !mark.error && (mark.source !== 'DEFAULT' || mark.needsReview) && <span className="recognition-field-badge">{mark.needsReview ? '请核对' : '已带入'}</span>}</span>
    {children}{message && <span className="field-error" id={`${name}-error`}>{message}</span>}
    {mark?.hint && <span className="form-help" id={`${name}-recognition-hint`}>{mark.hint}</span>}
  </label>;
}
export function OrderCreate({ packageUpdatesLive, draft, initialDraft, onChange, onSubmit, busy, error, submitted, duplicateReview, changedPackageItemId, editor, onEditorChange, blocked, imageScope, canUploadImages = false, canRecordPayment = false, onImageWritingChange, createdOrderId }: {
  draft: OrderDraft; onChange: (draft: OrderDraft, editor?: Partial<DraftEditor>, retainRemovedImages?: boolean, requireSaved?: boolean) => boolean; onSubmit: (request: CreateOrderRequest) => void; busy: boolean; error: unknown; submitted?: CreateOrderRequest;
  duplicateReview?: DuplicateOrderMatch; changedPackageItemId?: string;
  packageUpdatesLive: boolean; imageScope: ImageScope; canUploadImages?: boolean; canRecordPayment?: boolean; onImageWritingChange: (busy: boolean) => void; createdOrderId?: string;
  blocked: boolean; editor: DraftEditor; onEditorChange: (editor: Partial<DraftEditor>) => void;
  initialDraft: OrderDraft;
}) {
  const original = draftQuoteCents(draft.totalAmount), member = draftQuoteCents(draft.memberAmount || '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [imageBusy, setImageBusy] = useState(false);
  const imageWriting = (pending: boolean) => { setImageBusy(pending); onImageWritingChange(pending); };
  const [selectedItemKey, selectItem] = useState(editor.selectedItemKey || draft.items[0]?.key || '');
  const setSelectedItemKey = (key: string) => { selectItem(key); onEditorChange({ selectedItemKey: key }); };
  const activeIndex = Math.max(0, draft.items.findIndex(item => item.key === selectedItemKey));
  const activeItem = draft.items[activeIndex];
  const cardStart = useRef<HTMLDivElement>(null);
  const [pendingTarget, setPendingTarget] = useState<{ field?: string; focus?: boolean } | null>(null);
  const [feedback, setFeedback] = useState<RecognitionFeedbackMap>(editor.feedback);
  const feedbackRef = useRef(feedback);
  const getFeedback = useCallback(() => feedbackRef.current, []);
  const updateFeedback = (next: RecognitionFeedbackMap) => { feedbackRef.current = next; setFeedback(next); };
  const feedbackByName = formFeedback(draft, feedback);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => window.scrollTo(0, editor.scrollY)); });
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => {
    if (!pendingTarget) return;
    if (pendingTarget.field) {
      if (pendingTarget.focus) focusFormField(form.current, pendingTarget.field);
      else Array.from(form.current?.querySelectorAll<HTMLElement>('label[for]') || [])
        .find(element => element.getAttribute('for') === pendingTarget.field)?.scrollIntoView({ block: 'center' });
    } else cardStart.current?.scrollIntoView({ block: 'start' });
    setPendingTarget(null);
  }, [pendingTarget, activeItem?.key]);
  const revealField = (field: string, items: ItemDraft[], focus = false) => {
    const key = itemKeyForField(items, field);
    if (key) setSelectedItemKey(key);
    setPendingTarget({ field, focus });
  };
  const selectProduct = (index: number) => {
    const item = draft.items[index];
    if (!item) return;
    setSelectedItemKey(item.key); setPendingTarget({});
  };
  const latest = useRef(draft); latest.current = draft;
  const manualFields = useRef(new Set<string>(editor.manualFields));
  const getDraft = useCallback(() => latest.current, []);
  const change = (next: OrderDraft, requireSaved = false) => {
    const previousFields = requireSaved ? new Set(manualFields.current) : null;
    const selection = selectItemAfterChange(latest.current.items, next.items, activeItem?.key || '');
    for (const field of Object.keys(next) as (keyof OrderDraft)[]) {
      if (['items', 'finishTimeMode', 'pendingPackageImport', 'packageImportDraftId', 'packageImports'].includes(field)) continue;
      if (field === 'plannedFinishAt' && next.finishTimeMode !== 'MANUAL') continue;
      if (next[field] !== latest.current[field]) manualFields.current.add(field === 'totalAmount' ? 'totalAmountCents' : field);
    }
    for (const item of next.items) {
      const previous = latest.current.items.find(x => x.key === item.key);
      if (!previous) manualFields.current.add(item.key + '.new');
      else {
        for (const field of ['name', 'productType', 'quantity', 'unitPrice', 'memberPrice'] as const)
          if (previous[field] !== item[field]) manualFields.current.add(item.key + '.' + (field === 'unitPrice' ? 'unitPriceCents' : field === 'memberPrice' ? 'memberPriceCents' : field));
        for (const field of Object.keys(item.attributes) as (keyof ItemDraft['attributes'])[]) if (previous.attributes[field] !== item.attributes[field]) manualFields.current.add(item.key + '.' + field);
      }
    }
    if (next.finishTimeMode === 'AUTO') manualFields.current.delete('plannedFinishAt');
    let marks = retainRecognitionFeedback(latest.current, feedbackRef.current);
    for (const item of next.items) {
      const previous = latest.current.items.find(candidate => candidate.key === item.key);
      if (previous && previous.productType !== 'OTHER' && item.productType === 'OTHER')
        marks = foldOtherRecognitionFeedback(item, marks);
    }
    const feedback = retainRecognitionFeedback(next, marks);
    const saved = onChange(next, { feedback, manualFields: [...manualFields.current], selectedItemKey: selection }, false, requireSaved);
    if (!saved && previousFields) { manualFields.current = previousFields; return false; }
    if (selection !== activeItem?.key) { selectItem(selection); setPendingTarget({}); }
    updateFeedback(feedback);
    latest.current = next; setErrors({});
    return saved;
  };
  const recognitionChange = (next: OrderDraft, marks: RecognitionFeedbackMap, restore = false) => {
    const selection = selectItemAfterChange(latest.current.items, next.items, activeItem?.key || '', !restore);
    selectItem(selection);
    updateFeedback(retainRecognitionFeedback(next, restore ? marks : { ...feedbackRef.current, ...marks }));
    latest.current = next; setErrors({}); onChange(next, { feedback: feedbackRef.current, manualFields: [...manualFields.current], selectedItemKey: selection }, true);
    const first = firstProductFormError(formFeedback(next, marks), next.items);
    if (!restore && first) revealField(first, next.items);
    else if (selection !== activeItem?.key) setPendingTarget({});
  };
  const updateItem = (key: string, changes: Partial<ItemDraft>, editedSpecification?: string) => {
    change({ ...draft, items: draft.items.map(item => item.key === key ? changeItemDraft(item, changes, editedSpecification) : item) });
  };
  const inputProps = (name: string) => ({ id: name, name, 'aria-invalid': Boolean(errors[name]), 'aria-describedby': [
    errors[name] || feedbackByName[name]?.error ? `${name}-error` : '',
    feedbackByName[name]?.hint ? `${name}-recognition-hint` : '',
  ].filter(Boolean).join(' ') || undefined });
  const customerFields = [['customerName', '客户姓名', 80], ['phone', '联系电话 *', 32], ['memberPhone', '会员手机', 32]] as const;
  const unknownResult = creationResultUnknown(error);
  const updateRequired = error instanceof ApiError && error.code === 'ORDER_CREATE_CLIENT_UPDATE_REQUIRED';
  const creationErrorText = error instanceof ApiError && error.code === 'ORDER_IMAGE_STORAGE_EXCEEDED'
    ? '订单尚未创建，套餐参考图合计超过 32 MiB。请从草稿移除部分参考图后重试。' : errorText(error);
  const changedItem = draft.items.find(item => changedPackageItemId && item.key === changedPackageItemId && item.packageImage);
  const editBlocked = busy || imageBusy || unknownResult || blocked || Boolean(createdOrderId);
  return <div className="create-page">
    <OrderRecognition initialDraft={initialDraft} getDraft={getDraft} getFeedback={getFeedback} manualFields={manualFields.current} onChange={recognitionChange} busy={editBlocked} text={editor.text} open={editor.open} onEditorChange={onEditorChange} />
    <RecognitionFields.Provider value={feedbackByName}><form ref={form} noValidate onSubmit={async event => {
      event.preventDefault();
      if (busy || imageBusy || blocked || draft.pendingPackageImport) return;
      if (unknownResult && submitted) { onSubmit(submitted); return; }
      if (!canUploadImages && draft.items.some(item => item.images?.length || item.packageImage)) { setErrors({ images: '当前账号没有图片上传或订单查看权限，请移除已选图片后提交，或联系店长调整权限。' }); return; }
      const result = createOrderRequest(draft);
      if (result.request && selectedMethods(result.request).length && !canRecordPayment) result.errors.paymentMethod = '当前账号不能登记已付款，请选择未付或联系店长。';
      setErrors(result.errors);
      if (result.request && !Object.keys(result.errors).length) {
        imageWriting(true);
        try { await requireDraftImages({ ...imageScope, value: draft }); onSubmit(result.request); }
        catch (failure) { setErrors({ images: localImageError(failure) }); }
        finally { imageWriting(false); }
      }
      else {
        revealField(firstProductFormError(result.errors, draft.items)!, draft.items, true);
      }
    }}>
      <fieldset className="create-fields" disabled={editBlocked}>
        <section className="panel create-group create-order-info"><h2><Receipt />订单信息</h2>
          <Field className="create-fulfillment-field" label="交接方式" name="fulfillmentType" error={errors.fulfillmentType}><Select label="交接方式"
            {...inputProps('fulfillmentType')} value={draft.fulfillmentType} disabled={editBlocked}
            onChange={value => change({ ...draft, fulfillmentType: value as OrderDraft['fulfillmentType'] })}>
            <option value="DELIVERY">配送上门</option><option value="PICKUP">门店自提</option>
          </Select></Field>
          <div className="create-grid create-time-grid">
            <Field label={pickupTimeLabel(draft.fulfillmentType) + ' *'} name="requestedReceiveAt" error={errors.requestedReceiveAt || errors.requestedReceiveDate}><DateInput label={pickupTimeLabel(draft.fulfillmentType)} disabled={editBlocked} {...inputProps('requestedReceiveAt')} type="datetime-local" dateDisplay={draft.plannedFinishAt && draft.plannedFinishAt.slice(0, 10) !== draft.requestedReceiveDate ? 'full' : 'business'} compactTime showTimeHint={false} timeOptional resetTimeOnDateChange value={draft.requestedReceiveAt} onChange={(value, parts) => change({ ...changePickupTime(draft, value), requestedReceiveDate: parts?.date || '' })} required /></Field>
            {draft.requestedReceiveAt && draft.requestedReceiveAt.slice(0, 10) < today() &&
              <p className="notice" role="status">取货日期早于今天，请确认是否为历史补录。</p>}
            <Field label="出品时间" name="plannedFinishAt" error={errors.plannedFinishAt}><DateInput label="出品时间" disabled={editBlocked} {...inputProps('plannedFinishAt')} type="datetime-local" dateDisplay={draft.plannedFinishAt && draft.plannedFinishAt.slice(0, 10) !== draft.requestedReceiveDate ? 'full' : 'business'} compactTime value={draft.plannedFinishAt} onChange={value => change(changeFinishTime(draft, value))} /><FinishTimeHelp draft={draft} error={errors.plannedFinishAt} disabled={editBlocked} onChange={change} /></Field>
          </div>
          <div className="create-grid create-customer-grid">
            <Field label="下单方式" name="orderingMethod" error={errors.orderingMethod} wide><OrderingMethodInput id="orderingMethod" disabled={editBlocked} value={draft.orderingMethod || ''} custom={draft.orderingMethodCustom} invalid={Boolean(errors.orderingMethod)} describedBy={inputProps('orderingMethod')['aria-describedby']} onChange={method => change({ ...draft, ...method })} /></Field>
            {customerFields.map(([name, label, maximum]) => <Field key={name} label={label} name={name} error={errors[name]} wide={name === 'memberPhone'}><input {...inputProps(name)} type={name === 'phone' || name === 'memberPhone' ? 'tel' : 'text'} value={draft[name]} onChange={event => change({ ...draft, [name]: event.target.value })} required={name === 'phone'} maxLength={maximum} autoComplete="off" /></Field>)}
            {draft.fulfillmentType === 'DELIVERY' && <Field label="配送地址 *" name="address" error={errors.address} wide>
              <textarea {...inputProps('address')} rows={2} value={draft.address} onChange={event => change({ ...draft, address: event.target.value })} required />
            </Field>}
        </div></section>
        <section className="panel create-group">
          <OrderPackagePicker updatesLive={packageUpdatesLive} draftId={draft.packageImportDraftId || imageScope.requestId} draft={draft} getDraft={getDraft} onChange={next => change(next, true)}
            canUploadImages={canUploadImages} onImageWritingChange={imageWriting} disabled={editBlocked}
            heading={<h2><Cake />商品信息</h2>}
            actions={<div className="actions"><span className="muted">{draft.items.length} 项</span>
              <button type="button" className="secondary" onClick={() => change({ ...draft, items: [...draft.items, newItem()] })}>
                <Plus />添加商品
              </button></div>} />
          <div className="create-product-page" data-item-tone={activeIndex % 10}>
          <div className="item-card-navigation" ref={cardStart} role="group" aria-label="商品切换">
            <button type="button" className="secondary icon-button" aria-label="上一个商品" disabled={activeIndex === 0} onClick={() => selectProduct(activeIndex - 1)}><ArrowLeft /></button>
            <div className="item-card-caption"><ItemPageNumber current={activeIndex + 1} total={draft.items.length} disabled={editBlocked} onJump={selectProduct} /><strong>{activeItem?.name.trim() || '未命名商品'}</strong></div>
            <button type="button" className="secondary icon-button" aria-label="下一个商品" disabled={activeIndex >= draft.items.length - 1} onClick={() => selectProduct(activeIndex + 1)}><ArrowRight /></button>
          </div>
          {activeItem && <div className="create-item" key={`fields:${activeItem.key}`}>
            <div className="create-item-heading product-form-heading"><h3>商品 {activeIndex + 1}</h3>
              <Field className="product-type-field" label={activeItem.requiresTypeConfirmation ? '商品类型 *' : '商品类型'} name={`items.${activeIndex}.productType`} error={errors[`items.${activeIndex}.productType`]}>
                <ProductTypeSelect disabled={editBlocked} {...inputProps(`items.${activeIndex}.productType`)} value={activeItem.productType} onChange={value => updateItem(activeItem.key, { productType: value })} required={Boolean(activeItem.requiresTypeConfirmation)} />
              </Field>
              <button type="button" className="text-button danger" aria-label={`移除商品 ${activeIndex + 1}`} disabled={draft.items.length === 1} onClick={() => change({ ...draft, items: draft.items.filter(other => other.key !== activeItem.key) })}><Trash />移除</button>
            </div>
            <ProductFormFields type={activeItem.productType}
              rows={productFormRows(activeItem.productType, true).filter(row => !row.includes('specification'))} renderField={field => {
              const name = `items.${activeIndex}.${field}`;
              const required = field === 'name';
              if (field === 'name' || field === 'quantity' || field === 'unitPrice' || field === 'memberPrice') return <Field label={<ProductFieldLabel field={field} required={required} />} name={name} error={errors[name]}>
                <input {...inputProps(name)} type="text" inputMode={field === 'quantity' ? 'numeric' : field.endsWith('Price') ? 'decimal' : undefined} value={activeItem[field]} onChange={event => updateItem(activeItem.key, { [field]: event.target.value })} required={required} maxLength={field === 'name' ? 128 : undefined} placeholder={field === 'quantity' ? '未填按 1 件' : field.endsWith('Price') ? '未填写' : undefined} />
              </Field>;
              return <Field label={<ProductFieldLabel field={field} />} name={name} error={errors[name]}>
                {(field === 'requirements' || field === 'filling') ? <textarea {...inputProps(name)} rows={2} value={activeItem.attributes[field] || ''} onChange={event => updateItem(activeItem.key, { attributes: { ...activeItem.attributes, [field]: event.target.value } }, field)} /> : <input {...inputProps(name)} value={activeItem.attributes[field] || ''} onChange={event => updateItem(activeItem.key, { attributes: { ...activeItem.attributes, [field]: event.target.value } }, field)} />}
              </Field>;
            }} />
          </div>}
          {draft.items.length > 1 && <div className="item-card-footer" role="group" aria-label="商品底部切换">
            <button type="button" className="secondary" disabled={activeIndex === 0} onClick={() => selectProduct(activeIndex - 1)}><ArrowLeft />上一项</button>
            <span>{activeIndex + 1} / {draft.items.length}</span>
            <button type="button" className="secondary" disabled={activeIndex >= draft.items.length - 1} onClick={() => selectProduct(activeIndex + 1)}>下一项<ArrowRight /></button>
          </div>}
          <DraftItemImages before={null} key={`images:${activeItem.key}`} scope={imageScope} itemId={activeItem.key} packageImage={activeItem.packageImage}
            removePackageImage={() => updateItem(activeItem.key, { packageImage: undefined })} images={activeItem.images || []} disabled={editBlocked} allowed={canUploadImages} onBusyChange={imageWriting} onChange={images => change({ ...latest.current, items: latest.current.items.map(item => item.key === activeItem.key ? { ...item, images } : item) })} />
          </div>
        </section>
        <section className="panel create-group">
          <h2><CurrencyCny />金额信息</h2>
          <div className="create-grid order-pricing-fields">
            <Field label="原价（元）" name="totalAmount" error={errors.totalAmount}><input {...inputProps('totalAmount')} inputMode="decimal" value={draft.totalAmount} onChange={event => change({ ...draft, totalAmount: event.target.value })} placeholder="未填写" /><PriceAmountHint items={draftPriceItems(draft.items)} kind="original" amount={original} /></Field>
            <Field label="会员价（元）" name="memberAmount" error={errors.memberAmount}><input {...inputProps('memberAmount')} inputMode="decimal" value={draft.memberAmount || ''} onChange={event => change({ ...draft, memberAmount: event.target.value })} placeholder="未填写" /><PriceAmountHint items={draftPriceItems(draft.items)} kind="member" amount={member} /></Field>
            <div className="form-wide"><PaymentChannels errorId={errors.paymentMethod ? "paymentMethod-error" : undefined} value={selectedMethods(draft)} disabled={editBlocked} disableAdding={!canRecordPayment || original === null && member === null}
              onChange={paymentMethods => change({ ...draft, paymentMethod: undefined, paymentMethods })} />
              {errors.paymentMethod && <p id="paymentMethod-error" role="alert">{errors.paymentMethod}</p>}
              <p className="form-help">整单已付清时勾选使用过的方式，留空记为未付。</p></div>
          </div>
          <p className="form-help">成交金额采用会员价，未填写会员价时采用原价。没有整单金额可以先录为未付。</p>
          <PriceReference inlineAmounts items={draftPriceItems(draft.items)} original={original} member={member}
            useTotals={(totalAmount, memberAmount) => change({ ...draft, totalAmount: totalAmount ?? draft.totalAmount, memberAmount: memberAmount ?? draft.memberAmount })} />
        </section>
      </fieldset>
      {Object.keys(errors).length > 0 && <div className="notice error" role="alert">{errors.images || '请检查标出的内容后再创建订单。'}</div>}
      {createdOrderId ? <div className="notice error" role="alert">{error instanceof DraftImageReceiptError ? error.message : '订单已创建，部分图片未上传。'}<a href={`#/orders/${createdOrderId}`}>查看订单详情</a></div>
        : unknownResult ? <div className="notice error" role="alert">{updateRequired ? errorText(error) : '提交结果待确认，可以重试。'}</div>
        : duplicateReview ? <div className="notice" role="status">
          同一联系电话、同一取货日已有 {duplicateReview.count} 笔订单
          {duplicateReview.orderNos.length > 0 ? `（${duplicateReview.orderNos.map(no => `#${no}`).join('、')}）` : ''}。请核对是否为另一笔订单。
        </div> : changedItem || error ? <div className="notice error" role="alert">{changedItem ? <>{`「${changedItem.name}」的套餐图已更换或删除。请移除这张图，核对款式后再创建订单。`}
          <button type="button" className="text-button" onClick={() => selectProduct(draft.items.indexOf(changedItem))}>查看该商品</button></> : creationErrorText}</div> : null}
      {draft.pendingPackageImport && !imageBusy && <p className="form-help">请在导入套餐处确认或放弃上次导入，再创建订单。</p>}
      <div className="create-submit"><button className="primary" disabled={busy || imageBusy || blocked || Boolean(draft.pendingPackageImport)}>{busy ? '正在创建订单…' : createdOrderId ? '重试上传图片' : unknownResult ? '重试提交' : duplicateReview ? '按独立订单保存' : '创建订单'}<ArrowRight /></button></div>
    </form></RecognitionFields.Provider>
  </div>;
}
