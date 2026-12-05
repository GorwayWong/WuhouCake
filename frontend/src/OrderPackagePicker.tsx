import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { isCancelledError, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorText, readQuery, writeRequest } from './api';
import { Select } from './Select';
import { isEmptyPackageDraft, packageSummary, previewPackage, samePackageContent } from './orderPackages';
import type { OrderPackage } from './orderPackages';
import type { OrderDraft } from './orderForm';
import { randomUUID } from './uuid';
import { time } from './dates';
import { money } from './ui';
import type { Page } from './types';

export function OrderPackagePicker({ updatesLive, draftId, draft, getDraft, onChange, disabled, canUploadImages, onImageWritingChange, heading, actions }: {
  updatesLive: boolean; draftId: string; draft: OrderDraft; getDraft: () => OrderDraft; onChange: (draft: OrderDraft) => boolean; disabled: boolean;
  heading: ReactNode; actions: ReactNode;
  canUploadImages: boolean; onImageWritingChange: (busy: boolean) => void;
}) {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(Boolean(draft.pendingPackageImport));
  const contentId = useId();
  const [keyword, setKeyword] = useState(''), [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const params = new URLSearchParams({ keyword: search, page: String(page), size: '20' });
  const query = useQuery({ queryKey: ['order-packages', params.toString()], queryFn: ({ signal }) => api<Page<OrderPackage>>(`/order-packages?${params}`, { signal }), refetchOnMount: 'always', enabled: expanded });
  const [selected, setSelected] = useState('');
  const imports = draft.packageImports ?? [];
  const pendingImport = draft.pendingPackageImport;
  const changes = useQuery({
    queryKey: ['order-package-import-changes', draftId, [...new Set(imports.map(source => source.packageId))].sort()],
    queryFn: ({ signal }) => readQuery<{ packageId: string; version: number; updatedAt: string; actorName: string; deleted: boolean }[]>(
      `/order-packages/imports/${draftId}/changes`, signal),
    enabled: imports.length > 0, refetchInterval: updatesLive ? false : 60_000, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
  });
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState<unknown>(null);
  const chosen = query.data?.items.find(value => value.id === selected);
  const latest = useRef({ getDraft, onChange, disabled }); latest.current = { getDraft, onChange, disabled };
  const [review, setReview] = useState<OrderPackage | null>(null);
  const [reviewError, setReviewError] = useState('');
  let preview: ReturnType<typeof previewPackage> | undefined, previewError = '';
  if (review) try { preview = previewPackage(draft, review, true, undefined, canUploadImages); }
  catch (failure) { previewError = (failure as Error).message; }
  const active = useRef<AbortController | null>(null);
  const readKey = useRef<readonly string[] | null>(null);
  useEffect(() => () => { active.current?.abort(); if (readKey.current) void client.cancelQueries({ queryKey: readKey.current, exact: true }); }, [client]);
  useEffect(() => {
    if (!query.isSuccess || query.isFetching) return;
    const last = Math.max(1, Math.ceil(query.data.total / query.data.size));
    if (page > last) { setPage(last); setSelected(''); }
    else if (selected && !query.data.items.some(value => value.id === selected)) { setSelected(''); setMessage(draft.packageImports?.some(source => source.packageId === selected) ? '' : '所选套餐已更新或已移出当前列表，请重新选择。已填写商品保持不变。'); }
  }, [query.data, query.isSuccess, query.isFetching, page, selected, draft.packageImports]);
  function readDetail(id: string) {
    const key = ['order-packages', 'detail', id];
    readKey.current = key;
    return client.fetchQuery({ queryKey: key, queryFn: ({ signal }) => readQuery<OrderPackage>(`/order-packages/${id}`, signal),
      staleTime: 0, gcTime: 0, networkMode: 'always', retry: false });
  }
  const verified = useRef<{ key: string; snapshot: OrderPackage } | null>(null);
  function clearPending() {
    verified.current = null;
    const current = latest.current.getDraft();
    if (current.pendingPackageImport) latest.current.onChange({ ...current, pendingPackageImport: undefined,
      packageImportDraftId: current.packageImports?.length ? current.packageImportDraftId : undefined });
  }

  async function append(suggested = true, confirmed?: OrderPackage) {
    const previewedDraft = latest.current.getDraft();
    let attempt = previewedDraft.pendingPackageImport;
    const id = attempt?.packageId ?? confirmed?.id ?? chosen?.id;
    if (!id || active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller; setExpanded(true); setBusy(true); setReviewError(''); setError(null); setMessage('');
    let writing = false;
    let value = confirmed;
    try {
      if (!attempt) {
        value = await readDetail(id);
        if (controller.signal.aborted || latest.current.disabled) return;
        if (confirmed && (confirmed.version !== value.version || !samePackageContent(confirmed, value))) {
          setReview(value); setReviewError('套餐已更新，请核对新版内容后再次确认。');
          return;
        }
        const current = latest.current.getDraft();
        if (confirmed && current !== previewedDraft) {
          setReview(value); setReviewError('草稿已有变化，请核对更新后的合并结果。');
          return;
        }
        const plan = previewPackage(current, value, suggested, undefined, canUploadImages);
        if (!confirmed && (!isEmptyPackageDraft(current) || plan.resetPayment)) {
          setReview(value);
          return;
        }
        attempt = { key: randomUUID(), packageId: id, version: value.version, name: value.name, suggested };
      } else if (attempt.suggested !== suggested) {
        attempt = { ...attempt, suggested };
      }
      const before = { ...latest.current.getDraft(), packageImportDraftId: draftId, pendingPackageImport: attempt };
      if (!latest.current.onChange(before)) return;
      writing = true; onImageWritingChange(true);
      const snapshot = verified.current?.key === attempt.key ? verified.current.snapshot : await writeRequest<OrderPackage>(`/order-packages/${id}/imports`, {
        method: 'POST', headers: { 'Idempotency-Key': attempt.key }, body: { draftId, version: attempt.version }, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const plan = previewPackage(before, snapshot, suggested, attempt.key, canUploadImages);
      const needsReview = value ? !samePackageContent(snapshot, value) : !isEmptyPackageDraft(before) || plan.resetPayment;
      if (needsReview || latest.current.getDraft() !== before) {
        verified.current = { key: attempt.key, snapshot };
        setReview(snapshot); setReviewError(value ? '草稿或套餐展示内容有变化，请核对后确认。' : '');
        return;
      }
      const next = { ...plan.next, pendingPackageImport: undefined, packageImports: [...(before.packageImports ?? []),
        { importId: attempt.key, packageId: id, version: snapshot.version, name: snapshot.name }] };
      if (!latest.current.onChange(next)) throw new Error('草稿已有变化，请核对后重试。');
      verified.current = null; setReview(null);
      setMessage(`已带入「${snapshot.name}」的 ${snapshot.items.length} 项商品。${plan.skippedImages ? `当前岗位未带入 ${plan.skippedImages} 张参考图。` : ''}${!next.totalAmount.trim() && !next.memberAmount?.trim() ? '订单金额待补，可先录为未付。' : ''}`);
      void client.invalidateQueries({ queryKey: ['order-package-import-changes', draftId] });
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.code === 'PACKAGE_MAINTENANCE') {
        if (!previewedDraft.pendingPackageImport) clearPending();
        setError(failure);
      } else if (failure instanceof ApiError && failure.code === 'PACKAGE_NOT_FOUND') {
        clearPending(); setReview(null); setSelected(''); setMessage('所选套餐已删除或不可用，已填写商品保持不变。'); void query.refetch();
      } else if (failure instanceof ApiError && failure.code === 'CONCURRENT_MODIFICATION') {
        clearPending(); setReview(null); setSelected(id);
        setMessage('套餐已更新，请重新带入并核对新版内容。'); void query.refetch();
      } else {
        const feedback = isCancelledError(failure) ? '套餐读取已取消，请重新核对后确认。'
          : failure instanceof Error && !(failure instanceof ApiError || failure instanceof TypeError) ? failure.message : errorText(failure);
        if (attempt && isEmptyPackageDraft(latest.current.getDraft()) && !confirmed) {
          setReview(null); setMessage(feedback);
        } else if (value) { setReview(value); setReviewError(feedback); }
        else if (failure instanceof ApiError) setError(failure);
        else setMessage(feedback);
      }
    } finally {
      if (active.current === controller) { active.current = null; readKey.current = null; setBusy(false); }
      if (writing) onImageWritingChange(false);
    }
  }
  return <div className="package-picker-section">
    <div className="section-heading order-create-products-heading">
      {heading}
      <button type="button" className="secondary package-toggle" aria-expanded={expanded} aria-controls={contentId} disabled={disabled || busy || Boolean(review)} onClick={() => setExpanded(value => !value)}>{expanded ? '收起套餐' : '导入套餐'}</button>
      {actions}
    </div>
    {imports.length > 0 && changes.isError && <p className="form-help" role="status">
      暂未核实套餐是否更新，本单仍沿用导入内容。
      <button type="button" className="text-button" disabled={changes.isFetching} onClick={() => void changes.refetch()}>重试核对</button>
    </p>}
    {changes.data?.map(change => {
      const source = imports.find(entry => entry.packageId === change.packageId && entry.version < change.version);
      return source && <p className="form-help" role="status" key={change.packageId}>
        「{source.name}」已由{change.actorName}于{time(change.updatedAt, true)}{change.deleted ? '删除' : '更新'}，本单沿用导入时的内容。
      </p>;
    })}
    {pendingImport && !review && !busy && <div className="notice" role="status">
      「{pendingImport.name}」的带入结果待核对。
      <button type="button" className="text-button" disabled={disabled} onClick={() => void append(pendingImport.suggested)}>继续上次导入</button>
      <button type="button" className="text-button" disabled={disabled} onClick={clearPending}>放弃本次导入</button>
    </div>}
    <div id={contentId} className="package-picker" hidden={!expanded}>
    <div className="package-actions"><label>搜索套餐<input value={keyword} placeholder="输入套餐名称" maxLength={80} disabled={disabled || busy} onChange={event => setKeyword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); setSearch(keyword.trim()); setPage(1); setSelected(''); } }} /></label>
      <button type="button" className="secondary" disabled={disabled || busy} onClick={() => { setSearch(keyword.trim()); setPage(1); setSelected(''); void query.refetch(); }}>搜索</button>
      <label>选择套餐<Select label="选择套餐" value={selected} onChange={setSelected} disabled={disabled || busy || query.isPending}>
        <option value="">{query.isPending ? '正在读取…' : '选择套餐'}</option>{query.data?.items.map(value => <option key={value.id} value={value.id}>{value.name} · {value.items.length} 项</option>)}
      </Select></label><button type="button" className="secondary" disabled={disabled || busy || Boolean(review || draft.pendingPackageImport) || !chosen} onClick={() => void append()}>{busy ? '正在读取…' : imports.some(source => source.packageId === selected) ? '再添加一份' : '带入商品'}</button></div>
    {message && <p role="status">{message}</p>}{(error || query.error) && <p className="field-error" role="alert">{errorText(error || query.error)}</p>}
    {chosen && <p className="package-summary">{chosen.items.length} 项商品：{packageSummary(chosen)}</p>}
    {query.data && query.data.total > 20 && <div className="package-actions"><button type="button" className="text-button" disabled={disabled || busy || page === 1} onClick={() => { setPage(page - 1); setSelected(''); }}>上一页</button><span>第 {page} 页，共 {query.data.total} 个套餐</span><button type="button" className="text-button" disabled={disabled || busy || page * 20 >= query.data.total} onClick={() => { setPage(page + 1); setSelected(''); }}>下一页</button></div>}
    {query.data?.total === 0 && <p className="muted">{search ? '没有匹配的套餐。' : '暂无套餐，请联系店长维护。'}</p>}
    <p className="form-help">带入商品数量、报价和特殊要求。名称、类型、商品说明、特殊要求及报价一致时合并数量。</p>
    {review && <section className="panel package-inline-review" aria-label="确认带入套餐" aria-busy={busy}>
      {pendingImport && <p className="form-help">上次选择{pendingImport.suggested ? '采用建议金额' : '保留订单金额'}。</p>}
      <p>「{review.name}」将带入 {review.items.length} 项商品。请核对合并结果和整单金额。</p>
      {preview && <><ul className="package-merge-list">{preview.changes.map((change, index) => <li key={index}>
        <strong>{change.name}</strong>{change.requirements && <span className="product-spec-text">特殊要求：{change.requirements}</span>}
        <span>{change.previousQuantity ? `合并到商品 ${change.index + 1}：${change.previousQuantity} → ${change.count}` : `新增 × ${change.count}`} · {change.image}</span>
      </li>)}</ul>
      <dl className="package-amount-preview"><div><dt>订单原价</dt><dd>{money(preview.beforeOriginal)} → <strong>{money(preview.original)}</strong></dd></div>
        <div><dt>订单会员价</dt><dd>{money(preview.beforeMember)} → <strong>{money(preview.member)}</strong></dd></div></dl></>}
      {preview?.resetPayment && <p className="notice">采用建议金额后将改为未付，请核对收款。</p>}
      {(reviewError || previewError) && <p className="field-error" role="alert">{[reviewError, previewError].filter(Boolean).join(' ')}</p>}
      <div className="package-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => { clearPending(); setReview(null); }}>取消</button>
        <button type="button" className={pendingImport?.suggested ? 'secondary' : 'primary'} disabled={busy || disabled || !preview} onClick={() => void append(false, review)}>带入并保留金额</button>
        <button type="button" className={pendingImport?.suggested ? 'primary' : 'secondary'} disabled={busy || disabled || !preview || preview.original === null && preview.member === null}
          onClick={() => void append(true, review)}>带入并采用建议金额</button>
      </div>
    </section>}
    </div>
  </div>;
}
