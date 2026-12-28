import { useEmployeeOptions } from './EmployeeSelect';
import { useEffect, useMemo, useRef, useState } from 'react';
import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, DownloadSimple, QrCode } from '@phosphor-icons/react';
import { ApiError, creationResultUnknown, readQuery, writeRequest } from './api';
import { Empty, ErrorNotice, Loading, money, Status, statusNames } from './ui';
import { EmployeeSelect } from './EmployeeSelect';
import { Select } from './Select';
import { SubmissionFields } from './SubmissionFields';
import { SubmissionImageTile, useSubmissionImagePending } from './SubmissionItemImages';
import { draftFromSubmission, submissionRequest, overdueSubmissionDate, searchSubmissionView, submissionListQuery } from './customerSubmission';
import type { EntryLink, SubmissionContent, SubmissionDetail, SubmissionActivityPage, SubmissionDuplicate, SubmissionOrigin, SubmissionReview, SubmissionListView, SubmissionDraft } from './customerSubmission';
import { brandedQr } from './brandedQr';
import { exactYuan } from './money';
import type { Account, Page } from './types';
import { businessDate, businessTime, time, today } from './dates';
import { synchronize } from './realtime';
import { focusFormField } from './formFocus';
import { firstProductFormError } from './productFormLayout';
import { hasPermissions, orderAccess } from './access';
import { EditDraftRecovery } from './EditDraftRecovery';
import type { EditDraftWriter } from './EditDraftRecovery';
import { mergeSubmissionDraft, submissionDraftText } from './submissionDraftMerge';
import type { ReviewChoice } from './submissionDraftMerge';

export function canHandleSubmissions(account?: Account): boolean {
  return orderAccess(account).submissions;
}
function ContentSummary({ content, historical = false }: { content: SubmissionContent; historical?: boolean }) {
  const displayTime = historical ? (value: string) => time(value, true) : businessTime;
  const labels: Record<string, string> = { size: '尺寸', base: '内胚', filling: '夹心／口味', flavor: '奶油', message: '祝福语', requirements: '其他要求', specification: '规格' };
  return <div className="submission-summary"><p><strong>{content.phone}</strong>{content.memberPhone && ` · 会员 ${content.memberPhone}`}</p><p>取货时间：{displayTime(content.requestedReceiveAt)} · {content.fulfillmentType === 'PICKUP' ? '自提' : '配送'}</p>{content.address && <p>{content.address}</p>}
    <ul>{content.items.map((item, index) => <li key={index}><strong>{item.name} × {item.quantity}</strong><p className="product-spec-text">{Object.entries(item.attributes).filter(([, value]) => value).map(([key, value]) => `${labels[key] || key}：${value}`).join('；')}</p></li>)}</ul>
  </div>;
}
function OriginalSubmissionImages({ submission }: { submission: SubmissionDetail['submission'] }) {
  const items = submission.original.items.filter(item => item.itemId && item.imageIds?.length);
  if (!items.length) return null;
  return <details><summary>查看顾客原图</summary>{items.map(item => <div key={item.itemId}>
    <p>{item.name} × {item.quantity}</p>
    <ul className="image-grid">{item.imageIds!.map((image, photo) => <SubmissionImageTile key={image} item={item.itemId!} image={image}
      scope={{ base: `/customer-submissions/${submission.id}` }} label={`顾客原图 ${photo + 1}`} />)}</ul>
  </div>)}</details>;
}

export function SubmissionHistory({ data }: { data: SubmissionDetail }) {
  return <HistoryPages key={`${data.submission.id}:${data.submission.version}`} data={data} />;
}

function HistoryPages({ data }: { data: SubmissionDetail }) {
  const client = useQueryClient();
  const [cursors, setCursors] = useState<string[]>([]);
  const beforeId = cursors.at(-1);
  const id = data.submission.id;
  const older = useQuery({
    queryKey: ['customer-submission', id, 'activities', beforeId], enabled: Boolean(beforeId), gcTime: 0,
    queryFn: ({ signal }) => readQuery<SubmissionActivityPage>(`/customer-submissions/${id}/activities?beforeId=${beforeId}`, signal),
  });
  useEffect(() => {
    if (older.error instanceof ApiError && [403, 404].includes(older.error.status))
      void client.invalidateQueries({ queryKey: ['customer-submission', id], exact: true });
  }, [older.error, client, id]);
  const page = beforeId ? older.isError ? undefined : older.data : data;
  const next = page?.nextBeforeId;
  const names: Record<string, string> = { SUBMITTED: '用户填写', REVIEWED: '员工核对', CONFIRMED: '确认接单', DELETED: '移出待确认列表' };
  return <section className="panel"><h2>填写与处理记录</h2>
    {beforeId && <ErrorNotice error={older.error} retry={() => void older.refetch()} />}
    {beforeId && older.isPending && <Loading />}
    <ol className="activity-feed">{page?.activities.map(activity => <li key={activity.id}><span className="activity-dot" /><div>
    <div className="note-meta"><strong>{activity.actorName}</strong><span>{names[activity.type] || activity.type}</span><time>{time(activity.createdAt, true)}</time></div>
    {activity.type === 'CONFIRMED' && <p>业绩归属员工：{String(activity.details.creditedEmployeeName || '已记录')}</p>}
    {activity.type === 'CONFIRMED' && Boolean(activity.details.duplicateReview) && <details><summary>已核实为独立订单</summary><DuplicateRecords historical records={(activity.details.duplicateReview as { records: SubmissionDuplicate[] }).records} /></details>}
    {activity.type === 'REVIEWED' && <details><summary>查看更正前后内容</summary><div className="submission-log"><h3>更正前</h3><ReviewSummary value={activity.details.before} /><h3>更正后</h3><ReviewSummary value={activity.details.after} /></div></details>}
  </div></li>)}</ol>
    {(beforeId || next) && <div className="actions">
      <button type="button" className="secondary" disabled={!beforeId} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</button>
      <span aria-live="polite">第 {cursors.length + 1} 页</span>
      <button type="button" className="secondary" disabled={!next} onClick={() => next && setCursors([...cursors, next])}>下一页</button>
    </div>}
  </section>;
}
function ReviewSummary({ value }: { value: unknown }) {
  const review = value as (Partial<SubmissionReview> & { creditedEmployeeName?: string }) | null;
  return review?.content ? <><ContentSummary historical content={{ ...review.content, requestedReceiveAt: review.plannedHandoffAt || review.content.requestedReceiveAt }} />{review.plannedHandoffAt && Date.parse(review.plannedHandoffAt) !== Date.parse(review.content.requestedReceiveAt) && <p className="notice">历史原客户收货时间：{time(review.content.requestedReceiveAt, true)}；原到店取货时间：{time(review.plannedHandoffAt, true)}，请核对。</p>}<p>整单金额：{review.totalAmountCents == null ? '未填写' : `${exactYuan(review.totalAmountCents)} 元`}</p><p>出品时间：{review.plannedFinishAt ? time(review.plannedFinishAt, true) : '待定'}</p><p>业绩归属员工：{review.attributionMode === 'CONFIRMER' ? '跟随确认员工' : review.creditedEmployeeName || '未填写'}</p></> : <p>未填写</p>;
}
function DuplicateRecords({ records, historical = false }: { records: SubmissionDuplicate[]; historical?: boolean }) {
  return <ul className="duplicate-records">{records.map(record => <li key={`${record.kind}:${record.id}`}>
    <div className="note-meta"><strong>{record.kind === 'ORDER' ? `订单 #${record.orderNo}` : `填单 F${record.id}`}</strong>{record.kind === 'SUBMISSION' ? <span>待确认</span>
      : !record.fulfillmentType && (record.status === 'WAITING_DELIVERY' || record.status === 'COMPLETED') ? <span>{statusNames[record.status]}</span> : (
      <Status order={{ ...record, fulfillmentType: record.fulfillmentType ?? undefined }} label={historical && !Object.hasOwn(statusNames, record.status) ? record.status : undefined} />
    )}{record.status === 'CANCELLED' && <span>历史参考</span>}</div>
    <p>{record.phone} · 取货 {record.requestedReceiveAt ? historical ? time(record.requestedReceiveAt, true) : businessTime(record.requestedReceiveAt) : `${historical ? record.requestedReceiveDate : businessDate(record.requestedReceiveDate)}（时刻未填写）`}</p>
    <p>{record.items.map(item => `${item.name} × ${item.quantity}`).join('、')} · 合计 {record.items.reduce((sum, item) => sum + item.quantity, 0)} 件</p>
    <p>金额：{money(record.totalAmountCents)} · 经办：{record.handledBy}</p>
    <a className="text-button" href={record.kind === 'ORDER' ? `#/orders/${record.id}` : `#/customer-submissions/${record.id}`} target="_blank" rel="noreferrer">查看{record.kind === 'ORDER' ? '订单' : '填单'}详情<ArrowRight /></a>
  </li>)}</ul>;
}
function EntryManager({ account, expanded, onWritingChange }: { account: Account; expanded: boolean; onWritingChange: (busy: boolean) => void }) {
  const client = useQueryClient(); const [owner, setOwner] = useState(account.accountId);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null); const [qrImage, setQrImage] = useState<{ url: string; owner: string; data: string } | null>(null);
  const [qrError, setQrError] = useState<unknown>(null); const [qrAttempt, setQrAttempt] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    if (active.current) { active.current.abort(); active.current = null; onWritingChange(false); }
  }, [onWritingChange]);
  const entry = useQuery({ queryKey: ['customer-entry', owner], queryFn: ({ signal }) => readQuery<EntryLink | null>(`/customer-submissions/entry?ownerId=${owner}`, signal),
    staleTime: 0, gcTime: 0, enabled: expanded, networkMode: 'always', retry: false, refetchOnReconnect: true });
  const ownerEligible = entry.data?.ownerEligible;
  const statusKnown = !entry.isError && typeof ownerEligible === 'boolean';
  const usableUrl = statusKnown && entry.data?.enabled && ownerEligible ? entry.data.url : undefined;
  useEffect(() => {
    let alive = true; setQrImage(null); setQrError(null);
    if (usableUrl) void brandedQr(usableUrl).then(data => { if (alive) setQrImage({ url: usableUrl, owner, data }); })
      .catch(failure => { if (alive) setQrError(failure); });
    return () => { alive = false; };
  }, [usableUrl, owner, qrAttempt]);
  const canChange = !busy && entry.isSuccess && !entry.isFetching;
  const canIssue = canChange && Boolean(usableUrl);
  const image = canIssue && qrImage?.owner === owner && qrImage.url === usableUrl ? qrImage.data : '';
  const change = async (action: string) => {
    if (!canChange || active.current) return;
    if (action === 'RESET' && !window.confirm('重置二维码？已发出的二维码将失效。')) return;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); onWritingChange(true); setError(null);
    try {
      const result = await writeRequest<EntryLink>(`/customer-submissions/entry?ownerId=${owner}`, { method: 'POST', body: { action }, signal: controller.signal });
      if (controller.signal.aborted) return;
      await client.cancelQueries({ queryKey: ['customer-entry', owner], exact: true });
      if (!controller.signal.aborted) client.setQueryData(['customer-entry', owner], result);
    } catch (failure) {
      if (controller.signal.aborted) return;
      // 响应丢失时只补读当前码，不能再次提交重置。补读不占用工作台导航锁。
      setError(failure);
      void entry.refetch();
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); onWritingChange(false); }
    }
  };
  return <section className="panel entry-manager"><div className="section-heading"><h2><QrCode />填单二维码</h2></div>
    {hasPermissions(account, 'CUSTOMER_ENTRY_MANAGE_ALL') && <label>管理员工二维码<EmployeeSelect disabled={busy} value={owner} emptyLabel="请选择员工" onChange={value => { if (value) { setOwner(value); setError(null); } }} /></label>}
    <ErrorNotice error={entry.error || error} retry={() => { setError(null); void entry.refetch(); setQrAttempt(value => value + 1); }} />
    {Boolean(qrError) && <p className="notice" role="alert">二维码生成失败。<button className="text-button" onClick={() => setQrAttempt(value => value + 1)}>重新生成图片</button></p>}
    {entry.isPending ? <Loading /> : entry.data ? <div className="entry-content"><div>{image && <img className="entry-qr" src={image} alt={`${entry.data.ownerName}的客户填单二维码`} width={240} height={240} />}</div><div><h3>{entry.data.ownerName} · {!statusKnown ? '状态待确认' : usableUrl ? '接收填单中' : entry.data.enabled ? '已启用' : '已停用'}{statusKnown && !ownerEligible && ' · 发码员工暂无接单资格'}</h3>{canIssue && <a className="entry-url" href={usableUrl} target="_blank" rel="noreferrer">打开客户填写页面<ArrowRight /></a>}<div className="actions">
      {image && <a className="secondary" href={image} download={`午逅填单-${entry.data.ownerName}.png`}><DownloadSimple />下载二维码</a>}
      <button className="secondary" type="button" disabled={!canChange} onClick={() => void change(entry.data!.enabled ? 'DISABLE' : 'ENABLE')}>{entry.data.enabled ? '停用' : '重新启用'}</button><button className="text-button danger" type="button" disabled={!canChange} onClick={() => void change('RESET')}>重置二维码</button>
    </div></div></div> : entry.isSuccess && <>{owner === account.accountId ? <button className="secondary" disabled={!canChange} onClick={() => void change('CREATE')}>{busy ? '正在生成…' : '生成我的二维码'}</button> : <p className="muted">该员工尚未生成二维码，请由本人先生成。</p>}</>}
  </section>;
}
type SubmissionListRow = Pick<SubmissionDetail, 'submission'> &
  ({ requiresAcknowledgement: boolean } | Pick<SubmissionDetail, 'duplicates'>);

const submissionListViews = new Map<string, SubmissionListView>();
export function CustomerSubmissions({ account, onWritingChange, onDenied }: { account: Account; onWritingChange: (busy: boolean) => void; onDenied: () => void }) {
  const [entryExpanded, setEntryExpanded] = useState(false);
  const client = useQueryClient();
  const [view, setView] = useState<SubmissionListView>(() => submissionListViews.get(account.accountId) || { mine: false, status: 'PENDING', keyword: '', page: 1 });
  const [searchText, setSearchText] = useState(view.keyword);
  const { mine, status, keyword, page } = view;
  const changeView = (next: SubmissionListView) => { setView(next); submissionListViews.set(account.accountId, next); };
  const params = submissionListQuery(view);
  const query = useQuery({ queryKey: ['customer-submissions', params], gcTime: 0, staleTime: 0, queryFn: ({ signal }) => readQuery<Page<SubmissionListRow>>(`/customer-submissions?${params}&view=summary`, signal), refetchInterval: 15000, enabled: canHandleSubmissions(account) });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const actualPage = query.data?.page;
  const canCorrectPage = query.isFetchedAfterMount && query.isSuccess && !query.isFetching;
  const result = !denied && actualPage === page ? query.data : undefined;
  useEffect(() => {
    if (canCorrectPage && actualPage != null && actualPage !== page) {
      const next = { mine, status, keyword, page: actualPage };
      setView(next); submissionListViews.set(account.accountId, next);
    }
  }, [actualPage, canCorrectPage, page, mine, status, keyword, account.accountId]);
  if (!canHandleSubmissions(account)) return <Empty>前台和管理人员可以处理客户填单。</Empty>;
  return <div className="management-page"><div className="page-heading"><div><h1>客户填单</h1></div></div>
    <section className="panel"><form className="submission-search" onSubmit={event => { event.preventDefault(); const next = searchSubmissionView(view, searchText); changeView(next); if (submissionListQuery(next) === params) void query.refetch(); }}>
      <label htmlFor="submission-search">手机号／填单编号<input id="submission-search" type="search" enterKeyHint="search" value={searchText} maxLength={100} placeholder="输入手机号或填单编号" onChange={event => setSearchText(event.target.value)} /></label>
      <button type="submit" className="primary">搜索</button><button type="button" className="secondary" disabled={!searchText && !keyword} onClick={() => { setSearchText(''); changeView(searchSubmissionView(view, '')); }}>清除</button>
    </form><div className="submission-filters"><label>查看范围<Select label="查看范围" value={mine ? 'mine' : 'all'} onChange={value => { changeView({ ...view, mine: value === 'mine', page: 1 }); }}><option value="mine">我的二维码收到的</option><option value="all">全部客服的</option></Select></label><label>处理状态<Select label="处理状态" value={status} onChange={value => { changeView({ ...view, status: value as SubmissionListView['status'], page: 1 }); }}><option value="ALL">全部</option><option value="PENDING">待确认</option><option value="CONFIRMED">已确认</option></Select></label><button className="secondary" disabled={query.isFetching} onClick={() => void client.invalidateQueries({ queryKey: ['customer-submissions'] })}>刷新列表</button></div>
      <ErrorNotice error={query.error} retry={() => void query.refetch()} />{query.isPending || (actualPage !== page && !query.isError) ? <Loading /> : result?.total === 0 ? <Empty>{keyword ? '未找到匹配的填单。' : `暂无${mine ? '我的' : ''}${status === 'ALL' ? '' : status === 'PENDING' ? '待确认' : '已确认'}填单。`}</Empty> : !result ? null : !result.items.length ? <Empty><span>当前页暂无记录，请刷新</span><button className="text-button" onClick={() => { if (page === 1) void query.refetch(); else changeView({ ...view, page: 1 }); }}>返回第一页</button></Empty> : <ul className="submission-list">{result.items.map(row => { const { submission: s } = row; const requiresAcknowledgement = 'requiresAcknowledgement' in row
        ? row.requiresAcknowledgement : row.duplicates.some(record => record.requiresAcknowledgement); const overdueDate = overdueSubmissionDate(s, today()); return <li key={s.id}><div><div className="note-meta"><strong>{s.original.phone}</strong><span>{s.ownerName}</span><span className="submission-state">{s.status === 'CONFIRMED' ? '已确认' : '待确认'}</span><time>{time(s.createdAt, true)}</time></div><p className="submission-reference">填单编号：F{s.id}</p>{s.reviewed?.content.phone && s.reviewed.content.phone !== s.original.phone && <p className="muted">核对手机号：{s.reviewed.content.phone}</p>}<p>{s.original.items.map(item => `${item.name} × ${item.quantity}`).join('、')}</p><p className="muted">原始客户填写取货 {businessTime(s.original.requestedReceiveAt)} · {s.original.fulfillmentType === 'PICKUP' ? '自提' : '配送'}</p>{overdueDate && <p className="submission-warning">取货日期已过（{businessDate(overdueDate)}），待核对</p>}{requiresAcknowledgement && <span className="submission-warning">有疑似重复记录，请核对。</span>}</div><a className="secondary" href={`#/customer-submissions/${s.id}`}>{s.status === 'CONFIRMED' ? '查看记录' : '核对填单'}<ArrowRight /></a></li>; })}</ul>}
      {result && (result.total > 20 || page > 1) && <div className="pagination"><button className="secondary" disabled={page === 1} onClick={() => changeView({ ...view, page: page - 1 })}>上一页</button><span>第 {page} 页 · {result.total} 份</span><button className="secondary" disabled={page * 20 >= result.total} onClick={() => changeView({ ...view, page: page + 1 })}>下一页</button></div>}
    </section><details className="panel entry-settings" onToggle={event => setEntryExpanded(event.currentTarget.open)}><summary>填单二维码管理</summary><EntryManager account={account} expanded={entryExpanded} onWritingChange={onWritingChange} /></details>
  </div>;
}
interface SavedReviewDraft {
  version: number;
  basis: SubmissionDraft;
  value: SubmissionDraft;
  stableItems: boolean;
  attributionV2?: true;
  legacyEmployeeId?: string;
  copiedItems?: string;
}

const stableItems = (detail: SubmissionDetail) => (detail.submission.reviewed?.content.items ?? detail.submission.original.items)
  .every(item => Boolean(item.itemId));

type SubmissionRead = { detail: SubmissionDetail; denied?: never } | { denied: ApiError; detail?: never };

export function CustomerSubmissionDetail({ id, account, onDirtyChange, onWritingChange }: { id: string; account?: Account; onDirtyChange: (dirty: boolean) => void; onWritingChange: (busy: boolean) => void }) {
  return <><a className="back-link" href="#/customer-submissions"><ArrowLeft />返回客户填单</a>{!account ? <Loading />
    : canHandleSubmissions(account) ? <SubmissionDetailQuery key={`${account.accountId}:${id}`} accountId={account.accountId} accountName={account.nickname} canUpload={hasPermissions(account, 'ORDER_IMAGE_UPLOAD')} id={id} onDirtyChange={onDirtyChange} onWritingChange={onWritingChange} />
    : <Empty>当前账号不能查看客户填单。</Empty>}</>;
}

function SubmissionDetailQuery({ id, accountId, accountName, canUpload, onDirtyChange, onWritingChange }: { id: string; accountId: string; accountName: string; canUpload: boolean; onDirtyChange: (dirty: boolean) => void; onWritingChange: (busy: boolean) => void }) {
  const client = useQueryClient();
  const [showDraft, setShowDraft] = useState(true);
  const query = useQuery({ queryKey: ['customer-submission', id], gcTime: 0, refetchInterval: 15000,
    structuralSharing: (previous, incoming) => {
      const cached = previous as SubmissionRead | undefined, next = incoming as SubmissionRead;
      // 写入与轮询共用缓存；同版本的查重清单仍可能变化。
      if (cached?.detail && next.detail && cached.detail.submission.version > next.detail.submission.version) return cached;
      return replaceEqualDeep(previous, next);
    },
    queryFn: async ({ signal }): Promise<SubmissionRead> => {
      try { return { detail: await readQuery<SubmissionDetail>(`/customer-submissions/${id}`, signal) }; }
      catch (error) {
        // A rejected read must replace cached sensitive data. Transient failures keep the last usable result.
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return { denied: error };
        throw error;
      }
    },
  });
  const deniedStatus = query.data?.denied?.status;
  useEffect(() => {
    if (deniedStatus === 403) void client.invalidateQueries({ queryKey: ['me'], exact: true });
  }, [client, deniedStatus]);
  const detail = query.data?.detail;
  return <><ErrorNotice error={query.data?.denied ?? query.error} retry={() => void query.refetch()} />{detail
    ? showDraft ? <EditDraftRecovery<SavedReviewDraft> scope={JSON.stringify(['submission-review', accountId, id])}
        openStored={detail.submission.status !== 'PENDING'} onClose={() => setShowDraft(false)}>
        {(draft, writer) => <SubmissionEditor initial={detail} latest={detail} recovered={draft} writer={writer} accountName={accountName} canUpload={canUpload}
          onDirtyChange={onDirtyChange} onWritingChange={onWritingChange} />}
      </EditDraftRecovery>
      : <><section className="panel"><h2>客户原始填写</h2><ContentSummary content={detail.submission.original} /><OriginalSubmissionImages submission={detail.submission} />
        <button type="button" className="secondary" onClick={() => setShowDraft(true)}>继续核对</button>
      </section><SubmissionHistory data={detail} /></>
    : query.isPending && <Loading />}</>;
}
function SubmissionEditor({ initial, latest, recovered, writer, accountName, canUpload, onDirtyChange, onWritingChange }: {
  initial: SubmissionDetail; latest: SubmissionDetail; canUpload: boolean; recovered?: SavedReviewDraft; writer: EditDraftWriter<SavedReviewDraft>; accountName: string;
  onDirtyChange: (dirty: boolean) => void; onWritingChange: (busy: boolean) => void;
}) {
  const client = useQueryClient();
  const { pending: imagesPending, markPending } = useSubmissionImagePending();
  const [baseline, setBaseline] = useState(initial);
  const [version, setVersion] = useState(recovered?.version ?? initial.submission.version);
  const recoverAttribution = (value: SubmissionDraft) => recovered?.attributionV2
    ? value : { ...value, creditedEmployeeId: '' };
  const [basis, setBasis] = useState(() => recovered ? recoverAttribution(recovered.basis) : draftFromSubmission(initial.submission));
  const [draft, setDraft] = useState(() => recovered ? recoverAttribution(recovered.value) : basis);
  const [legacyDraftEmployeeId, setLegacyDraftEmployeeId] = useState(recovered?.attributionV2
    ? recovered.legacyEmployeeId : recovered?.value.creditedEmployeeId);
  const [basisHasStableItems, setBasisHasStableItems] = useState(recovered?.stableItems ?? stableItems(initial));
  const [copiedItems, setCopiedItems] = useState(recovered?.copiedItems);
  const [durable, setDurable] = useState(Boolean(recovered));
  const latestWrite = useRef(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [selection, setSelection] = useState<{ version: number; choices: Record<string, ReviewChoice | undefined> }>();
  const [error, setError] = useState<unknown>(null); const [message, setMessage] = useState('');
  const [activeAction, setActiveAction] = useState<'save' | 'confirm' | 'delete' | null>(null);
  const busy = activeAction !== null;
  const writing = useRef(false); const form = useRef<HTMLFormElement>(null); const mounted = useRef(true);
  const [acknowledge, setAcknowledge] = useState<string | null>(null);
  useEffect(() => { setAcknowledge(null); }, [latest.duplicateCheckToken]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(basis), submission = baseline.submission;
  const employees = useEmployeeOptions(false, submission.status === 'PENDING');
  const legacyEmployeeIds = [...new Set([legacyDraftEmployeeId,
    submission.reviewed?.attributionMode == null ? submission.reviewed?.creditedEmployeeId : null].filter((id): id is string => Boolean(id)))];
  const stale = latest.submission.version !== version;
  const detailKey = ['customer-submission', submission.id];
  const currentDetail = () => client.getQueryData<SubmissionRead>(detailKey)?.detail;
  const itemIdConflict = error instanceof ApiError && error.code === 'SUBMISSION_ITEM_ID_CONFLICT';
  const latestBasis = useMemo(() => draftFromSubmission(latest.submission), [latest.submission]);
  const choices = selection?.version === latest.submission.version ? selection.choices : {};
  const choose = (id: string, value: ReviewChoice | undefined) =>
    setSelection({ version: latest.submission.version, choices: { ...choices, [id]: value } });
  const proposal = reviewing ? mergeSubmissionDraft(basis, draft, latestBasis,
    basisHasStableItems && stableItems(latest), choices, itemIdConflict) : null;
  useEffect(() => { onDirtyChange((dirty || Boolean(copiedItems)) && !durable); return () => onDirtyChange(false); },
    [dirty, copiedItems, durable, onDirtyChange]);

  async function persist(record: SavedReviewDraft) {
    const write = ++latestWrite.current;
    setDurable(false);
    const result = await writer.save(record);
    if (write === latestWrite.current) setDurable(result === 'saved');
  }

  function applyReview() {
    if (busy || !proposal || proposal.conflicts.some(conflict => !choices[conflict.id])) return;
    const current = currentDetail();
    if (!current || current.submission.version !== latest.submission.version || current.submission.status !== 'PENDING') return;
    const copy = proposal.copiedItems ?? copiedItems;
    setBaseline(latest); setVersion(latest.submission.version); setBasis(latestBasis); setBasisHasStableItems(stableItems(latest));
    setDraft(proposal.value); setCopiedItems(copy);
    setReviewing(false); setSelection(undefined); setErrors({}); setError(null); setAcknowledge(null);
    void persist({ version: latest.submission.version, basis: latestBasis, value: proposal.value,
      stableItems: stableItems(latest), attributionV2: true, legacyEmployeeId: legacyDraftEmployeeId, copiedItems: copy });
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; onWritingChange(false); };
  }, [onWritingChange]);
  const accept = (data: SubmissionDetail) => {
    if (!mounted.current || !currentDetail()) return false;
    const active = currentDetail();
    if (active && active.submission.version > data.submission.version) data = active;
    const next = draftFromSubmission(data.submission);
    setBaseline(data); setVersion(data.submission.version); setBasis(next); setBasisHasStableItems(stableItems(data));
    setDraft(next); setLegacyDraftEmployeeId(undefined); setCopiedItems(undefined); setReviewing(false); setErrors({});
    client.setQueryData<SubmissionRead>(detailKey, { detail: data }); setAcknowledge(null);
    return true;
  };
  const updateDraft = (value: SubmissionDraft) => {
    setDraft(value); setErrors({}); setError(null); setMessage('');
    void persist({ version, basis, value, stableItems: basisHasStableItems, attributionV2: true,
      legacyEmployeeId: legacyDraftEmployeeId, copiedItems });
  };
  const act = async (action: 'save' | 'confirm' | 'delete') => {
    if (writing.current || imagesPending || stale || reviewing || itemIdConflict || currentDetail()?.submission.status !== 'PENDING') return;
    if (action === 'delete' && !window.confirm('将此填单移出待确认列表？原始内容和删除记录仍会保留。')) return;
    let body: unknown = { expectedVersion: version };
    const needsSave = action === 'save' || action === 'confirm' && (dirty || !submission.reviewed || !submission.reviewed.attributionMode);
    if (needsSave || action === 'confirm') {
      const result = submissionRequest(draft, true);
      if (action === 'confirm') {
        if (result.review.totalAmountCents == null) result.errors.totalAmount ||= '请填写整单约定金额。';
      }
      setErrors(result.errors);
      if (Object.keys(result.errors).length) { setError(null); focusFormField(form.current, firstProductFormError(result.errors, draft.items)!); return; }
      body = { expectedVersion: version, review: result.review };
    }
    const signal = new AbortController().signal;
    writing.current = true; setActiveAction(action); onWritingChange(true); setError(null); setMessage('');
    try {
      const path = `/customer-submissions/${submission.id}`;
      let data: SubmissionDetail;
      if (action === 'confirm') {
        const saved = needsSave ? await writeRequest<SubmissionDetail>(path, { method: 'PATCH', body, signal }) : null;
        if (saved) {
          await writer.clear();
          if (!accept(saved)) return;
          await client.invalidateQueries({ queryKey: ['customer-submissions'] });
          if (!mounted.current || !currentDetail()) return;
          if (saved.duplicates.some(record => record.requiresAcknowledgement)) {
            setMessage('已暂存。请核实疑似重复单后继续接单。');
            return;
          }
        }
        data = await writeRequest<SubmissionDetail>(path + '/confirm', { method: 'POST', signal, body: {
          expectedVersion: saved?.submission.version ?? version,
          duplicateCheckToken: saved ? null : acknowledge, attributionV2: true,
        } });
      } else {
        data = await writeRequest<SubmissionDetail>(path, { method: action === 'save' ? 'PATCH' : 'DELETE', body, signal });
      }
      await client.invalidateQueries({ queryKey: ['customer-submissions'] });
      if (!mounted.current || !currentDetail()) return;
      if (action === 'delete') { onDirtyChange(false); window.location.hash = '#/customer-submissions'; }
      else {
        await writer.clear();
        if (accept(data)) {
          setMessage(action === 'confirm' ? '已确认并生成正式订单。' : '核对结果已保存。');
          if (action === 'confirm') await synchronize(client, data.submission.orderId!);
        }
      }
    } catch (failure) {
      if (mounted.current) {
        setAcknowledge(null); setError(failure); await client.invalidateQueries({ queryKey: detailKey, exact: true });
        const refreshed = currentDetail();
        if (mounted.current && refreshed && !dirty && !copiedItems && (action === 'confirm' && refreshed.submission.status === 'CONFIRMED' || action === 'delete' && refreshed.submission.status === 'DELETED')) {
          accept(refreshed); setError(null);
        }
      }
    }
    finally { writing.current = false; if (mounted.current) { setActiveAction(null); onWritingChange(false); } }
  };
  const reviewed = submission.reviewed;
  const duplicates = latest.duplicates;
  const requiresAcknowledgement = duplicates.some(record => record.requiresAcknowledgement);
  const editable = latest.submission.status === 'PENDING';
  const displayed = latest.submission;
  return <div className="management-page"><div className="page-heading"><div><h1>{displayed.status === 'CONFIRMED' ? '已确认填单' : displayed.status === 'DELETED' ? '已删除填单' : '核对客户填单'}</h1><p className="muted">来源：用户填写 · 发码客服 {submission.ownerName} · {time(submission.createdAt, true)}</p></div></div>
    {editable && (stale || itemIdConflict) && <div className="notice">
      <p role="status">{itemIdConflict ? '历史商品和报价需要重新核对，当前输入已保留。' : '同事已更新填单，当前输入已保留。'}</p>
      {!reviewing && <button type="button" className="secondary" disabled={busy} onClick={() => setReviewing(true)}>核对同事改动</button>}
      {proposal && <div className="information-review">
        {proposal.conflicts.length ? proposal.conflicts.map(conflict => <fieldset key={conflict.id}>
          <legend>{conflict.label}</legend>
          <label>我的输入<textarea readOnly value={conflict.local || '未填写'} rows={3} /></label>
          <label>最新内容<textarea readOnly value={conflict.remote || '未填写'} rows={3} /></label>
          {conflict.images && (['local', 'remote'] as const).map(side => {
            const images = conflict.images!;
            const label = side === 'local' ? '我的参考图片' : '最新参考图片';
            return <div key={side} role="group" aria-label={label}>
              <strong>{label}</strong>
              {images[side].length ? <ul className="image-grid">{images[side].map((image, index) =>
                <SubmissionImageTile key={image} scope={{ base: `/customer-submissions/${submission.id}` }} item={images.item} image={image}
                  label={`${label} ${index + 1}`} />)}</ul> : <p>无参考图片</p>}
            </div>;
          })}
          {conflict.copyOnly ? <label><input type="checkbox" checked={choices[conflict.id] === 'remote'}
            onChange={event => choose(conflict.id, event.target.checked ? 'remote' : undefined)} />
            用最新商品继续，保留本地商品供复制</label>
            : <div className="actions">{(['local', 'remote'] as const).map(choice => <label key={choice}>
              <input type="radio" name={`review-${conflict.id}`} checked={choices[conflict.id] === choice}
                onChange={() => choose(conflict.id, choice)} />
              {choice === 'local' ? '采用我的输入' : '采用最新内容'}
            </label>)}</div>}
        </fieldset>) : <p>两边修改了不同内容，可以一起保留。</p>}
        <button type="button" className="secondary" disabled={busy || proposal.conflicts.some(conflict => !choices[conflict.id])}
          onClick={applyReview}>核对后继续编辑</button>
      </div>}
    </div>}
    <section className="panel"><h2>客户原始填写</h2><ContentSummary content={submission.original} /><OriginalSubmissionImages submission={submission} /></section>
    {duplicates.length > 0 && editable && <section className="panel submission-warning" aria-label="疑似重复记录"><h2>疑似重复记录（{duplicates.length}）</h2><p>请核对以下同电话、同取货日的记录是否重复。</p><DuplicateRecords records={duplicates} />{requiresAcknowledgement && <label className="check-label"><input type="checkbox" checked={acknowledge === latest.duplicateCheckToken} disabled={busy || stale || dirty || creationResultUnknown(error)} onChange={e => setAcknowledge(e.target.checked ? latest.duplicateCheckToken : null)} />已核实，这是独立订单，继续接单。</label>}</section>}
    {displayed.orderId && <a className="primary" href={`#/orders/${displayed.orderId}`}>查看正式订单<ArrowRight /></a>}
    {editable && <form ref={form} noValidate onSubmit={event => { event.preventDefault(); void act('save'); }}><h2>客服核对结果</h2>{reviewed?.plannedHandoffAt && Date.parse(reviewed.plannedHandoffAt) !== Date.parse(reviewed.content.requestedReceiveAt) && <p className="notice">历史时间不同，请核对：原到店取货时间 {businessTime(reviewed.plannedHandoffAt)}；原客户收货时间 {businessTime(reviewed.content.requestedReceiveAt)}。修改取货时间后两项将同步。</p>}<SubmissionFields staff original={submission.original} imageScope={{ base: `/customer-submissions/${submission.id}`, allowUpload: canUpload }} markImagePending={markPending} draft={draft} onChange={updateDraft} confirmerName={accountName} errors={errors} busy={busy || stale || reviewing || itemIdConflict || creationResultUnknown(error)} />
      {legacyEmployeeIds.map(id => {
        const employee = employees.data?.find(option => option.accountId === id);
        const name = employee ? `${employee.nickname} · ${employee.employeeNumber}` : id;
        return <div key={id} className="notice"><span>旧核对归属：{name}。当前默认跟随确认员工。</span>
          {employee && <button className="text-button" type="button" disabled={busy || stale || reviewing || itemIdConflict || creationResultUnknown(error) || draft.creditedEmployeeId === id}
            onClick={() => updateDraft({ ...draft, creditedEmployeeId: id })}>手动指定给 {employee.nickname}</button>}</div>;
      })}
      <ErrorNotice error={error} />{message && <p className="notice success" role="status">{message}</p>}{creationResultUnknown(error) && <p className="notice">结果未确认，输入已保留。请先核对最新结果，再决定是否重试。<button className="text-button" type="button" disabled={busy} onClick={() => void client.invalidateQueries({ queryKey: detailKey, exact: true }, { throwOnError: true }).then(() => {
        const refreshed = currentDetail();
        if (!mounted.current || !refreshed) return;
        if (refreshed.submission.status !== 'PENDING' && !dirty && !copiedItems) accept(refreshed);
        setError(null);
      }).catch(() => {})}>核对最新结果</button></p>}
      <div className="create-submit">{imagesPending && <p className="form-help">请完成上传或移除未上传的图片。</p>}<button className="text-button danger" type="button" disabled={busy || imagesPending || stale || reviewing || itemIdConflict} onClick={() => void act('delete')}>删除未确认填单</button><div className="actions"><button className="secondary" disabled={busy || imagesPending || stale || reviewing || itemIdConflict || creationResultUnknown(error)}>{activeAction === 'save' ? '正在暂存…' : '暂存核对结果'}</button><button type="button" className="primary" disabled={busy || imagesPending || stale || reviewing || itemIdConflict || creationResultUnknown(error) || Boolean(!dirty && reviewed && requiresAcknowledgement && acknowledge !== latest.duplicateCheckToken)} onClick={() => void act('confirm')}>{activeAction === 'confirm' ? '正在确认…' : '确认接单'}<ArrowRight /></button></div></div>
    </form>}
    {!editable && dirty && <details className="panel"><summary>查看本机核对草稿</summary>
      <label>本机核对草稿（可复制）<textarea readOnly value={submissionDraftText(draft)} rows={7} /></label>
      <button type="button" className="secondary" onClick={async () => {
        if (!window.confirm('放弃这份本机草稿？')) return;
        if (await writer.clear()) { setDraft(basis); setCopiedItems(undefined); }
      }}>放弃草稿</button>
    </details>}
    {copiedItems && <label>本机历史商品输入（可复制）<textarea readOnly value={copiedItems} rows={5} /></label>}
    {!editable && Boolean(error) && <ErrorNotice error={error} />}
    <SubmissionHistory data={latest} />
  </div>;
}
export function CustomerOrderOrigin({ orderId }: { orderId: string }) {
  const origin = useQuery({ queryKey: ['customer-origin', orderId], queryFn: ({ signal }) => readQuery<SubmissionOrigin | null>(`/orders/${orderId}/customer-origin`, signal) });
  const me = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => readQuery<Account>('/me', signal) });
  if (origin.error) return <ErrorNotice error={origin.error} retry={() => void origin.refetch()} />;
  return origin.data ? <div className="notice customer-origin"><span>来源：用户填写 · 发码客服 {origin.data.entryOwnerName}</span>{canHandleSubmissions(me.data) && <a className="text-button" href={`#/customer-submissions/${origin.data.submissionId}`}>查看原始填写与处理记录<ArrowRight /></a>}</div> : null;
}
