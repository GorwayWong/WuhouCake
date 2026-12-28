import { AdditionChecks } from './AdditionChecks';
import { VersionNotice } from './VersionNotice';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarBlank, LockKey, SignOut, UserCircle } from '@phosphor-icons/react';
import { ApiError, creationResultUnknown, forgetSession, refresh, session, readQuery, writeRequest } from './api';
import type { Account, CreateOrderRequest, Detail } from './types';
import { connectOrders, discardOrderReads, synchronize } from './realtime';
import type { Connection } from './realtime';
import { OrderUpdates } from './OrderUpdates';
import { today } from './dates';
import { hasPermissions, orderAccess } from './access';
import { forgetImageTransfer, promoteDraftImages, transferredOrder } from './draftImages';
import { calendarHref, defaultCalendarView, readCalendarView } from './calendarView';
import type { CalendarView, CreatedOrderFocus } from './calendarView';
import { allCalendarFilters } from './calendarFilters';
import { Brand, ErrorNotice, Loading } from './ui';
import { PaymentOrders } from './PaymentOrders';
import { readPaymentList } from './paymentListRoute';
import { Calendar } from './Calendar';
import { ProductionQuery } from './ProductionQuery';
import { readProductionQuery } from './productionQueryRoute';
import { OrderDetail, OrderHistory } from './OrderDetail';
import { workspaceRoute } from './routes';
import type { ManagementView } from './management';
import type { ReactNode } from 'react';
import { OrderCreate } from './OrderCreate';
import type { OrderDraft } from './orderForm';
import { duplicateOrderMatch, hasSubmissionReview } from './orderDraftStorage';
import type { DraftEditor, OrderDraftRecord } from './orderDraftStorage';
import { useOrderDraft } from './useOrderDraft';
import { OrderDraftDiscard } from './OrderDraftDiscard';
import { OrderDraftRecovery } from './OrderDraftRecovery';
import { AdminOrders } from './AdminOrders';
import { EmployeeAdmin } from './EmployeeAdmin';
import { ServerStatus, useServerStatus } from './ServerStatus';
import { OrderPackageAdmin } from './OrderPackageAdmin';
import { RestoreCreationDraft, SaveCreationDraft } from './CreationDraftDialog';
import type { DraftLeaveGuard } from './CreationDraftDialog';
import { newPasswordError } from './passwordForm';
import { CustomerSubmissions, CustomerSubmissionDetail, canHandleSubmissions } from './CustomerSubmissions';

const pendingCreationError = new Error('创建结果尚未确认');
const duplicateReviewRequired = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409 && error.code === 'DUPLICATE_REVIEW_REQUIRED';

const packageImageChanged = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409 && error.code === 'PACKAGE_IMAGE_CHANGED';

function Login({ changePassword = false, onAccount, onLogout }: { changePassword?: boolean; onAccount: (accountId: string) => void; onLogout: () => Promise<boolean> }) {
  const [employee, setEmployee] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [validation, setValidation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState('');
  const limitKey = 'login-limit:' + employee.trim().toUpperCase();
  const [limit, setLimit] = useState({ key: '', until: 0 });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    try {
      const until = Number(sessionStorage.getItem(limitKey));
      if (until > Date.now() && until <= Date.now() + 600000) setLimit({ key: limitKey, until });
      else sessionStorage.removeItem(limitKey);
    } catch { /* 存储不可用时使用当前页面的计时。 */ }
    setNow(Date.now());
  }, [limitKey]);
  const remaining = !changePassword && limit.key === limitKey ? Math.max(0, Math.ceil((limit.until - now) / 1000)) : 0;
  useEffect(() => {
    if (!remaining) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);
  const profile = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => readQuery<Account>('/me', signal), enabled: changePassword });
  useEffect(() => { if (changePassword && profile.data) onAccount(profile.data.accountId); }, [changePassword, profile.data, onAccount]);
  return <main className="login-layout"><section className="login-story"><img className="login-logo" src="/brand.jpg" alt="午逅 Story" /><h1>午逅工作台</h1></section><section className="login-form-wrap"><form className="login-form" onSubmit={async event => {
    event.preventDefault();
    if (busy || remaining > 0) return;
    setError(null); setMessage('');
    const problem = changePassword ? newPasswordError(newPassword, confirmation) : '';
    setValidation(problem);
    if (problem) return;
    setBusy(true);
    try {
      if (changePassword) {
        await writeRequest('/me/password', { method: 'POST', body: { currentPassword: password, newPassword }, signal: new AbortController().signal });
        setEmployee(profile.data?.employeeNumber || employee.trim());
        setPassword(''); setNewPassword(''); setConfirmation(''); setShowPassword(false); setMessage('密码已更新，请使用新密码重新登录。'); forgetSession();
      } else { await session.login(employee.trim(), password); setPassword(''); }
    } catch (error) {
      if (!changePassword && error instanceof ApiError && error.code === 'LOGIN_THROTTLED') {
        const until = Date.now() + Math.min(600, Math.max(1, Number(error.retryAfter) || 1)) * 1000;
        setNow(Date.now());
        setLimit({ key: limitKey, until });
        try { sessionStorage.setItem(limitKey, String(until)); } catch { /* 页面计时仍生效。 */ }
      } else setError(error);
    } finally { setBusy(false); }
  }}><span className="form-icon"><LockKey size={26} /></span><h2>{changePassword ? '设置新密码' : '员工登录'}</h2>{changePassword && <p className="muted">首次登录需修改密码，完成后重新登录。</p>}
    {message && <div className="notice success" role="status">{message}</div>}
    {changePassword && <p className="muted">当前工号：{profile.data?.employeeNumber || employee || '正在读取…'}</p>}
    {!changePassword && <label>员工工号<input name="employeeNumber" autoComplete="username" value={employee} onChange={event => setEmployee(event.target.value)} required maxLength={32} disabled={busy} placeholder="输入员工工号" /></label>}
    <label>{changePassword ? '当前密码' : '登录密码'}<input name={changePassword ? 'currentPassword' : 'password'} type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required maxLength={256} disabled={busy} placeholder={changePassword ? '填写初始化或重置时使用的旧密码' : '输入密码'} /></label>
    {changePassword && <><label>新密码<input name="newPassword" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={newPassword} onChange={event => { setNewPassword(event.target.value); setValidation(''); }} required maxLength={256} disabled={busy} placeholder="8–128 个字符，不能与当前密码相同" /></label><label>确认新密码<input name="confirmPassword" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmation} onChange={event => { setConfirmation(event.target.value); setValidation(''); }} required maxLength={256} disabled={busy} placeholder="再次输入新密码" /></label></>}
    <button type="button" className="text-button" aria-pressed={showPassword} disabled={busy} onClick={() => setShowPassword(value => !value)}>{showPassword ? '隐藏密码' : '显示密码'}</button>
    {validation && <p className="field-error" role="alert">{validation}</p>}
    {remaining > 0 && <p className="field-error">登录尝试次数过多，请在 {Math.floor(remaining / 60)} 分 {remaining % 60} 秒后重试。忘记密码请联系门店管理员。</p>}
    <ErrorNotice error={error} /><button className="primary" disabled={busy || remaining > 0}>{busy ? '请稍候…' : changePassword ? '保存新密码' : '登录工作台'}<ArrowRight /></button>
    {changePassword && <button type="button" className="text-button" disabled={busy} onClick={async () => {
      setBusy(true);
      try { if (await onLogout()) { setEmployee(''); setPassword(''); setNewPassword(''); setConfirmation(''); setValidation(''); setShowPassword(false); setMessage(''); } }
      catch (error) { setError(error); } finally { setBusy(false); }
    }}>退出登录</button>}
    <p className="login-help">账号问题请联系门店管理员。</p>
  </form></section></main>;
}
function Workspace({ refreshBlocked, hash, calendarView, onCalendarChange, draft, onAccount, onDraftChange, onSubmit, creating, createError, submitted, notice, dismissNotice, onLogout, onEditDirtyChange, writing, onWritingChange, createdOrder, onCreatedOrderLocated, draftControls, onEditorChange, draftBlocked, draftAccountId, onDraftLeaveChange }: {
  hash: string; draft: OrderDraftRecord | null; onAccount: (accountId: string, date?: string, canEnter?: boolean) => void;
  calendarView: CalendarView; onCalendarChange: (view: CalendarView) => void;
  draftAccountId: string; draftBlocked: boolean; draftControls: ReactNode; onEditorChange: (editor: Partial<DraftEditor>) => void;
  onDraftChange: (draft: OrderDraft, editor?: Partial<DraftEditor>, retainRemovedImages?: boolean, requireSaved?: boolean) => boolean; onSubmit: (request: CreateOrderRequest) => void;
  creating: boolean; createError: unknown; submitted?: CreateOrderRequest; notice: string; dismissNotice: () => void; onLogout: () => Promise<boolean>;
  onDraftLeaveChange: (guard: DraftLeaveGuard | null) => void;
  refreshBlocked: boolean; onEditDirtyChange: (dirty: boolean) => void;
  writing: boolean; onWritingChange: (pending: boolean) => void;
  createdOrder: CreatedOrderFocus | null; onCreatedOrderLocated: (orderId: string) => void;
}) {
  const selected = calendarView.date;
  const [filters, setFilters] = useState({ ...allCalendarFilters });
  useEffect(() => { if (createdOrder) setFilters({ ...allCalendarFilters }); }, [createdOrder?.orderId]);
  const client = useQueryClient();
  const [connection, setConnection] = useState<Connection>('connecting');
  const live = connection === 'live';
  const [showConnectionWarning, setShowConnectionWarning] = useState(false);
  useEffect(() => {
    if (live) { setShowConnectionWarning(false); return; }
    const timeout = window.setTimeout(() => setShowConnectionWarning(true), 15000);
    return () => window.clearTimeout(timeout);
  }, [live]);
  const [logoutError, setLogoutError] = useState<unknown>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const managementView = useRef<ManagementView | null>(null);
  const [queryOrderId, setQueryOrderId] = useState<string | null>(null);
  const saveManagementView = useCallback((view: ManagementView) => { managementView.current = view; }, []);
  const me = useQuery({ queryKey: ['me'], queryFn: ({ signal }) => readQuery<Account>('/me', signal) });
  const canSeeServerStatus = me.data?.systemRole === 'SUPER_ADMIN';
  const serverStatus = useServerStatus(canSeeServerStatus ? me.data?.accountId : undefined);
  const showServerAlert = serverStatus.isError || serverStatus.data?.state === 'UNKNOWN'
    || (serverStatus.data?.state === 'AVAILABLE' && serverStatus.data.alerts.length > 0);
  const [streamDenied, setStreamDenied] = useState(false);
  const [submissionsDenied, setSubmissionsDenied] = useState(false);
  const streamAllowed = !streamDenied && hasPermissions(me.data, 'ORDER_READ');
  const submissionsAllowed = !submissionsDenied && canHandleSubmissions(me.data);
  const refreshProfile = useCallback(() => {
    void client.invalidateQueries({ queryKey: ['me'], exact: true });
  }, [client]);
  const denySubmissions = useCallback(() => {
    setSubmissionsDenied(true);
    refreshProfile();
  }, [refreshProfile]);
  const denyStream = useCallback(() => {
    setStreamDenied(true);
    refreshProfile();
  }, [refreshProfile]);
  const pendingSubmissions = useQuery({
    queryKey: ['customer-submissions', 'pending-count', me.data?.accountId],
    queryFn: ({ signal }) => readQuery<{ count: number }>('/customer-submissions/pending-count', signal),
    enabled: submissionsAllowed, refetchInterval: 30000,
  });
  const pendingDenied = pendingSubmissions.error instanceof ApiError && pendingSubmissions.error.status === 403;
  useEffect(() => { if (pendingDenied) denySubmissions(); }, [pendingDenied, denySubmissions]);
  useEffect(() => {
    if (submissionsAllowed || !me.data) return;
    const filter = { predicate: (query: { queryKey: readonly unknown[] }) =>
      ['customer-submissions', 'customer-submission'].includes(String(query.queryKey[0])) };
    void client.cancelQueries(filter).then(() => client.removeQueries(filter));
  }, [client, submissionsAllowed, me.data?.accountId]);
  useEffect(() => {
    if (!streamAllowed) {
      setConnection('denied');
      client.removeQueries({ queryKey: ['order-inbox'] });
      if (me.data) void discardOrderReads(client);
      return;
    }
    return connectOrders(client, setConnection, denyStream);
  }, [client, streamAllowed, denyStream, me.data?.accountId]);
  useEffect(() => {
    if (!streamDenied && !submissionsDenied) return;
    let current = true;
    const recheck = () => {
      if (document.visibilityState === 'hidden') return;
      void me.refetch({ cancelRefetch: false }).then(result => {
        if (!current || !result.isSuccess) return;
        if (hasPermissions(result.data, 'ORDER_READ')) setStreamDenied(false);
        if (canHandleSubmissions(result.data)) setSubmissionsDenied(false);
      });
    };
    window.addEventListener('focus', recheck);
    window.addEventListener('online', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      current = false;
      window.removeEventListener('focus', recheck);
      window.removeEventListener('online', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [me.refetch, streamDenied, submissionsDenied]);
  useEffect(() => { managementView.current = null; setQueryOrderId(null); setFilters({ ...allCalendarFilters }); }, [me.data?.accountId]);
  useEffect(() => { if (me.data) onAccount(me.data.accountId, hash === '#/orders/new' && orderAccess(me.data).entry ? selected : undefined, orderAccess(me.data).entry); }, [me.data, hash, selected, onAccount]);
  useEffect(() => { if (me.data && hash === '#/admin/employees' && me.data.systemRole !== 'SUPER_ADMIN') window.location.hash = '#'; }, [me.data, hash]);
  const route = workspaceRoute(hash, me.data?.systemRole);
  const access = orderAccess(me.data);
  useEffect(() => {
    if (!me.data) return;
    if (!access.management) client.removeQueries({ queryKey: ['management-orders'], type: 'inactive' });
    else if (!access.deleted) client.removeQueries({ queryKey: ['management-orders', true], type: 'inactive' });
    if (!access.deleted && (managementView.current?.applied.deleted || managementView.current?.draft.deleted)) managementView.current = null;
  }, [client, me.data, access.management, access.deleted]);
  const canManagePackages = Boolean(me.data?.jobRoles.some(role => role === 'MANAGER' || role === 'STORE_MANAGER'));
  const id = route.id;
  useEffect(() => { if (!id && route.kind !== 'orders') setQueryOrderId(null); }, [id, route.kind]);
  const productionQuery = route.kind === 'production-query'
    ? readProductionQuery(hash) ?? readProductionQuery('#/production-query')!
    : null;
  const showDraftControls = hash === '#/orders/new' && access.entry && draftAccountId === me.data?.accountId;
  const count = pendingSubmissions.data?.count;
  const submissionsLink = submissionsAllowed && !pendingDenied && <a href="#/customer-submissions"
    aria-current={['submissions', 'submission'].includes(route.kind) ? 'page' : undefined}>客户填单
    {pendingSubmissions.isError || pendingSubmissions.failureCount > 0
      ? <span className="pending-count" aria-label="待处理填单数量暂不可用" title="可打开客户填单列表核对">数量未知</span>
      : count === undefined ? <span className="pending-count" aria-label="正在读取待处理填单数量">…</span>
      : count > 0 && <span className="pending-count" aria-label={`${count} 份待处理填单`} title="全部待处理填单">{count > 99 ? '99+' : count}</span>}
  </a>;
  return <><header className="app-header"><div className="header-inner"><Brand /><span className="header-divider" /><span className="header-title">门店工作台</span><div className="header-right">{streamAllowed && me.data && <OrderUpdates key={me.data.accountId} currentOrderId={id} accountId={me.data.accountId} canReadDeleted={access.deleted} live={live} />}<span className="account"><UserCircle size={23} />{me.data?.nickname || '员工'}</span><button className="icon-button" aria-label="退出登录" disabled={loggingOut || creating || writing} onClick={async () => { setLoggingOut(true); try { await onLogout(); } catch (error) { setLogoutError(error); } finally { setLoggingOut(false); } }}><SignOut size={21} /></button></div></div></header><nav className={`app-nav${showDraftControls ? ' order-entry-nav' : ''}`} aria-label="工作区导航"><a href={calendarHref(calendarView)} aria-current={['calendar', 'create', 'order', 'history', 'payment-orders'].includes(route.kind) ? 'page' : undefined}>日历工作台</a>{access.productionView && <a href="#/production-query" aria-current={route.kind === 'production-query' ? 'page' : undefined}>待制作查询</a>}{access.management && <a href="#/admin/orders" aria-current={route.kind === 'orders' ? 'page' : undefined}>订单查询与统计</a>}{canManagePackages && <a href="#/admin/order-packages" aria-current={route.kind === 'packages' ? 'page' : undefined}>套餐管理</a>}{showDraftControls ? <div className="order-entry-nav-actions">{submissionsLink}<a className="secondary exit-order-link" href={calendarHref(calendarView)}>退出下单</a></div> : submissionsLink}{me.data?.systemRole === 'SUPER_ADMIN' && <a href="#/admin/employees" aria-current={route.kind === 'employees' ? 'page' : undefined}>员工管理</a>}{canSeeServerStatus && <a href="#/admin/server-status" aria-current={route.kind === 'server-status' ? 'page' : undefined}>服务器情况{showServerAlert && <span className="pending-count">有提醒</span>}</a>}</nav><main className={`workspace${hash === '#/orders/new' ? ' workspace-create' : ''}`}>{streamAllowed && me.data && <AdditionChecks key={me.data.accountId} account={me.data} />}<VersionNotice connection={connection} blocked={refreshBlocked || creating || writing} refresh={() => { if (!refreshBlocked && !creating && !writing) window.location.reload(); }} /><ErrorNotice error={logoutError} /><ErrorNotice error={me.error} retry={() => void me.refetch()} />{notice && <div className="notice" role="status">{notice}<button className="text-button" onClick={dismissNotice}>关闭</button></div>}{streamAllowed && !live && showConnectionWarning && <div className="notice" role="status">暂时无法接收新订单动态，当前显示的订单可能不是最新的。</div>}{showDraftControls && draftControls}{hash === '#/orders/new' ? !access.entry ? <p className="notice">当前岗位不显示接单信息。</p> : draft && draft.accountId === me.data?.accountId ? <OrderCreate packageUpdatesLive={streamAllowed && live} key={draft.requestId} draft={draft.value} initialDraft={draft.initial} onChange={onDraftChange} onSubmit={onSubmit} busy={creating} error={createError} submitted={submitted} changedPackageItemId={draft.packageImageReview?.itemId} duplicateReview={draft.duplicateReview?.state === 'REQUIRED' ? draft.duplicateReview.match : undefined} editor={draft.editor} onEditorChange={onEditorChange} blocked={draftBlocked} imageScope={{ accountId: draft.accountId, requestId: draft.requestId }} canRecordPayment={hasPermissions(me.data, 'ORDER_PAYMENT_UPDATE')} canUploadImages={hasPermissions(me.data, 'ORDER_READ', 'ORDER_IMAGE_UPLOAD')} onImageWritingChange={onWritingChange} createdOrderId={draft.createdOrderId} /> : <Loading /> : route.kind === 'submission' && id ? submissionsAllowed ? <CustomerSubmissionDetail key={id} id={id} account={me.data} onDirtyChange={onEditDirtyChange} onWritingChange={onWritingChange} /> : me.data ? <p className="notice">当前账号不能查看客户填单。</p> : <Loading /> : route.kind === 'submissions' && me.data ? submissionsAllowed ? <CustomerSubmissions key={me.data.accountId} account={me.data} onWritingChange={onWritingChange} onDenied={denySubmissions} /> : <p className="notice">当前账号不能查看客户填单。</p> : !streamAllowed && (id || productionQuery || route.kind === 'payment-orders') ? me.data ? <p className="notice">当前账号不能查看订单。</p> : <Loading /> : route.kind === 'history' && id ? !access.history && route.type !== 'NOTE' ? <p className="notice">当前岗位不显示完整操作记录。</p> : <OrderHistory account={me.data} key={id + (route.type || 'all')} id={id} initialType={route.type} returnToCalendar={route.returnToCalendar} /> : id ? <OrderDetail account={me.data} key={`${me.data?.accountId ?? ''}:${id}`} id={id} returnToCalendar={route.returnToCalendar} returnToOrders={queryOrderId === id} onEditDirtyChange={onEditDirtyChange} onWritingChange={onWritingChange} /> : productionQuery ? access.productionView
    ? <ProductionQuery key={JSON.stringify([productionQuery.from, productionQuery.through, productionQuery.stage])} route={productionQuery} />
    : <p className="notice">当前岗位不显示待制作查询。</p> : route.kind === 'payment-orders' ? !access.amounts ? <p className="notice">当前岗位不显示付款明细。</p> : <PaymentOrders route={readPaymentList(hash)!} canExport={access.managementExport} profileReady={me.isSuccess && !me.isPaused} canReadCustomer={access.customer} /> : route.kind === 'orders' ? !access.management ? <p className="notice">当前岗位不显示订单财务查询。</p> : me.data ? <AdminOrders canReview={access.amounts} canReadDeleted={access.deleted} profileUpdatedAt={me.dataUpdatedAt} canExport={access.managementExport} initialView={managementView.current} onViewChange={saveManagementView} onOpenOrder={setQueryOrderId} onWritingChange={onWritingChange} /> : <Loading /> : route.kind === 'packages' ? !me.data ? <Loading /> : canManagePackages ? <OrderPackageAdmin key={me.data.accountId} accountId={me.data.accountId} onWritingChange={onWritingChange} onDirtyChange={onEditDirtyChange} onDraftLeaveChange={onDraftLeaveChange} /> : <p className="notice">仅店长可以管理套餐。</p> : route.kind === 'server-status' ? !me.data && me.isPending ? <Loading />
      : canSeeServerStatus ? <ServerStatus query={serverStatus} /> : <p className="notice">仅管理员可以查看服务器情况。</p>
    : route.kind === 'employees' && me.data ? <EmployeeAdmin accountId={me.data.accountId} onWritingChange={onWritingChange} onDirtyChange={onEditDirtyChange} /> : me.data ? streamAllowed ? <Calendar account={me.data} key={me.data.accountId} view={calendarView} onViewChange={onCalendarChange} filters={filters} onFiltersChange={setFilters} createdOrder={createdOrder?.accountId === me.data.accountId && createdOrder.date === selected ? createdOrder : undefined} onCreatedOrderLocated={onCreatedOrderLocated} /> : <p className="notice">当前账号不能查看订单。</p> : <Loading />}</main><footer className="app-footer"><CalendarBlank size={18} /><span>午逅 Story</span></footer></>;
}
export function App({ onPublicNavigation }: { onPublicNavigation: (hash: string) => void }) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const client = useQueryClient();
  const [hash, setHash] = useState(window.location.hash);
  const [calendarView, setCalendarView] = useState(() => readCalendarView(window.location.hash)
    || readCalendarView(workspaceRoute(window.location.hash).returnToCalendar || '') || readCalendarView(readPaymentList(workspaceRoute(window.location.hash).returnToCalendar || '')?.from || '') || defaultCalendarView(today()));
  const setSelected = useCallback((date: string) => setCalendarView(defaultCalendarView(date)), []);
  const onCalendarChange = useCallback((view: CalendarView) => { window.location.hash = calendarHref(view); }, []);
  const hashRef = useRef(hash);
  const historyPosition = useRef<number>(typeof window.history.state?.wuhouRoutePosition === 'number' ? window.history.state.wuhouRoutePosition : 0);
  const drafts = useOrderDraft();
  const { draft, draftRef, candidate, saved, error: draftError, busy: draftBusy, open: openDraft, leave: leaveDraft,
    suspend: suspendDraft, change: changeDraft, changeEditor, clear: clearDraft, prepare: prepareDraft, rejected: rejectDraft,
    save: saveDraft, needsSave: draftNeedsSave } = drafts;
  const accountRef = useRef('');
  const [orderExit, setOrderExit] = useState<{ leave: () => void; stay: () => void } | null>(null);
  const [orderExitError, setOrderExitError] = useState('');
  const exitSaving = useRef(false);
  useEffect(() => {
    if (!state.token) { suspendDraft(); setOrderExit(null); setOrderExitError(''); }
  }, [state.token, suspendDraft]);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [notice, setNotice] = useState('');
  const [createdOrder, setCreatedOrder] = useState<CreatedOrderFocus | null>(null);
  const onCreatedOrderLocated = useCallback((orderId: string) => {
    setCreatedOrder(current => current?.orderId === orderId && !current.located ? { ...current, located: true } : current);
  }, []);
  useEffect(() => {
    if (createdOrder && (!state.token || workspaceRoute(hash).kind !== 'calendar' || calendarView.date !== createdOrder.date)) setCreatedOrder(null);
  }, [hash, calendarView.date, state.token, createdOrder]);
  const [editDirty, setEditDirty] = useState(false);
  const editDirtyRef = useRef(false);
  const draftLeave = useRef<DraftLeaveGuard | null>(null);
  const onDraftLeaveChange = useCallback((guard: DraftLeaveGuard | null) => { draftLeave.current = guard; }, []);
  const onEditDirtyChange = useCallback((dirty: boolean) => { editDirtyRef.current = dirty; setEditDirty(dirty); }, []);
  const [writing, setWriting] = useState(false);
  const writingRef = useRef(false);
  const onWritingChange = useCallback((pending: boolean) => {
    writingRef.current = pending; setWriting(pending);
    if (!pending) setNotice(current => current === '操作尚未完成，请稍候再离开。' ? '' : current);
  }, []);
  const creation = useMutation({
    mutationFn: async (record: OrderDraftRecord) => {
      const request = record.pending;
      if (!request) throw new Error('录单草稿已失效，请重新打开录单页面。');
      const withImages = record.value.items.some(item => item.images?.length);
      const transferred = withImages ? await transferredOrder(record) : undefined;
      const existingId = record.createdOrderId || transferred;
      const signal = new AbortController().signal;
      const imported = Boolean(request.packageImportIds?.length || Object.values(request.packageImages ?? {}).some(source => source.importId));
      const protocolName = imported ? 'wuhou-package-import-submission-protocol' : request.packageImages ? 'wuhou-package-image-submission-protocol' : 'wuhou-order-submission-protocol';
      const protocol = document.querySelector<HTMLMetaElement>(`meta[name="${protocolName}"]`)?.content ?? '';
      const order = existingId ? await readQuery<Detail>(`/orders/${existingId}`, signal)
        : await writeRequest<Detail>('/orders', { method: 'POST', body: request, signal, headers: {
          'Idempotency-Key': record.idempotencyKey || record.requestId, 'X-Wuhou-Order-Submission': protocol,
          ...(record.pendingDuplicateCheck ? { 'X-Wuhou-Duplicate-Check': record.pendingDuplicateCheck } : {}),
        } });
      if (withImages) {
        if (!await drafts.created(record, order.orderId)) throw new Error('订单已创建，本机保存未完成，草稿已保留。');
        if (transferred !== order.orderId) await promoteDraftImages(record, order, async requestIds => {
          const receipts = new Map<string, string>();
          for (let start = 0; start < requestIds.length; start += 40) {
            const params = new URLSearchParams();
            for (const requestId of requestIds.slice(start, start + 40)) params.append('requestId', requestId);
            const batch = await readQuery<Record<string, string>>(`/orders/${order.orderId}/image-upload-receipts?${params}`, signal);
            for (const [requestId, itemId] of Object.entries(batch)) receipts.set(requestId, itemId);
          }
          return receipts;
        });
      }
      return order;
    },
    onSuccess: async (order, attempt) => {
      if (session.snapshot().token) {
        synchronize(client, order.orderId);
        client.setQueryData(['order', order.orderId, 'detail'], order);
      }
      const record = draftRef.current;
      if (!record || record.requestId !== attempt.requestId || record.accountId !== accountRef.current) return;
      const date = order.fulfillment.requestedReceiveDate;
      const withImages = record.value.items.some(item => item.images?.length);
      const cleared = await clearDraft();
      if (record.accountId !== accountRef.current || !session.snapshot().token) return;
      leaveDraft();
      if (cleared && withImages) void forgetImageTransfer(record).catch(() => {});
      setSelected(date);
      const packageCount = Object.keys(attempt.pending?.packageImages ?? {}).length;
      const localCount = record.value.items.reduce((count, item) => count + (item.images?.length ?? 0), 0);
      const imageNotice = packageCount ? `订单已创建，${packageCount} 张套餐图片已保存。${localCount ? `${localCount} 张本机图片已加入上传队列。` : ''}` : '';
      setNotice(cleared ? imageNotice : '订单已创建，但本机草稿未能清除。再次恢复时请先核对原订单。');
      const next = withImages || packageCount ? `#/orders/${order.orderId}` : calendarHref(defaultCalendarView(date));
      if (!withImages && !packageCount) setCreatedOrder({ accountId: record.accountId, orderId: order.orderId, orderNo: order.orderNo, date, located: false });
      window.history.replaceState(window.history.state, '', next);
      hashRef.current = next; setHash(next); window.scrollTo(0, 0);
    },
    onError: async (error, attempt) => {
      // Session loss can discard a successful response. Keep the original request for an idempotent retry.
      if (error instanceof ApiError && error.status === 401) return;
      if (error instanceof ApiError && error.status === 403) {
        // 离线时补读可能立即暂停，也可能在重试时暂停。旧缓存不能证明本次仍有录单权限。
        const previous = client.getQueryState<Account>(['me'])?.dataUpdateCount;
        void client.invalidateQueries({ queryKey: ['me'], exact: true }).then(async () => {
          const profile = client.getQueryState<Account>(['me']);
          if (previous === undefined || !profile || profile.dataUpdateCount <= previous
              || profile.status !== 'success' || profile.fetchStatus !== 'idle' || profile.isInvalidated
              || profile.data?.accountId !== attempt.accountId || !orderAccess(profile.data).entry) return;
          if (!attempt.createdOrderId && draftRef.current === attempt) await rejectDraft(attempt);
        });
        return;
      }
      if (duplicateReviewRequired(error)) {
        await drafts.requireDuplicateReview(attempt, duplicateOrderMatch(error.data));
      } else if (packageImageChanged(error)) {
        await drafts.requirePackageImageReview(attempt, error.data);
      } else if (!attempt.createdOrderId && !creationResultUnknown(error)) {
        await rejectDraft(attempt);
      }
    },
    onSettled: () => { creatingRef.current = false; setCreating(false); },
  });
  const allowLeave = useCallback(() => {
    if (creatingRef.current) { setNotice('订单正在创建，请稍候再离开。'); return false; }
    if (writingRef.current || exitSaving.current) { setNotice('操作尚未完成，请稍候再离开。'); return false; }
    return !editDirtyRef.current || window.confirm('未保存的内容将丢失，确定离开吗？');
  }, []);
  const promptDraftExit = useCallback<DraftLeaveGuard>((leave, stay) => {
    if (hashRef.current === '#/orders/new' && draftNeedsSave()) {
      setOrderExit(current => current ?? { leave, stay });
      return true;
    }
    return draftLeave.current?.(leave, stay) ?? false;
  }, [draftNeedsSave]);
  const onAccount = useCallback((accountId: string, date?: string, canEnter = false) => {
    setCreatedOrder(current => current && current.accountId !== accountId ? null : current);
    if (accountRef.current && accountRef.current !== accountId) {
      creation.reset(); setSelected(today()); setNotice('');
    }
    accountRef.current = accountId;
    openDraft(accountId, canEnter, date);
  }, [openDraft, creation.reset, setSelected]);
  useEffect(() => {
    window.history.replaceState({ ...window.history.state, wuhouRoutePosition: historyPosition.current }, '');
    const restoreRoute = () => {
      const position: unknown = window.history.state?.wuhouRoutePosition;
      if (window.location.hash === hashRef.current) return;
      // 回到原历史项，保留被取消后退的工作台入口。
      if (typeof position === 'number' && position !== historyPosition.current) window.history.go(historyPosition.current - position);
      else {
        window.history.replaceState({ ...window.history.state, wuhouRoutePosition: historyPosition.current + 1 }, '');
        window.history.back();
      }
    };
    const acceptRoute = () => {
      const next = window.location.hash;
      if (next === hashRef.current) return;
      const position: unknown = window.history.state?.wuhouRoutePosition;
      if (hashRef.current === '#/orders/new') {
        leaveDraft(); setOrderExit(null); setOrderExitError(''); creation.reset();
      }
      historyPosition.current = typeof position === 'number' && position !== historyPosition.current ? position : historyPosition.current + 1;
      window.history.replaceState({ ...window.history.state, wuhouRoutePosition: historyPosition.current }, '');
      if (next.startsWith('#/fill/')) { onPublicNavigation(next); return; }
      const source = workspaceRoute(next).returnToCalendar || '';
      const view = readCalendarView(next) || readCalendarView(source) || readCalendarView(readPaymentList(source)?.from || '');
      if (view) setCalendarView(view);
      const calendarNavigation = workspaceRoute(hashRef.current).kind === 'calendar' && workspaceRoute(next).kind === 'calendar';
      hashRef.current = next; setHash(next);
      if (!calendarNavigation) window.scrollTo(0, 0);
    };
    const listener = () => {
      if (window.location.hash === hashRef.current) return;
      if (!creatingRef.current && !writingRef.current && !exitSaving.current && promptDraftExit(acceptRoute, restoreRoute)) return;
      if (allowLeave()) acceptRoute();
      else restoreRoute();
    };
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, [allowLeave, promptDraftExit, leaveDraft, creation.reset, onPublicNavigation]);
  const dirty = draftNeedsSave();
  useEffect(() => {
    if (!dirty && !editDirty && !creating && !writing && !draftBusy) return;
    const listener = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', listener);
    return () => window.removeEventListener('beforeunload', listener);
  }, [dirty, editDirty, creating, writing, draftBusy]);
  const logout = async () => {
    if (creatingRef.current || writingRef.current || exitSaving.current) return allowLeave();
    const canLeave = await new Promise<boolean>(resolve => {
      if (!promptDraftExit(() => resolve(true), () => resolve(false))) resolve(allowLeave());
    });
    if (!canLeave) return false;
    await session.logout();
    leaveDraft();
    const view = defaultCalendarView(today());
    setCalendarView(view);
    const next = calendarHref(view);
    window.history.replaceState(window.history.state, '', next);
    hashRef.current = next; setHash(next);
    creation.reset(); setNotice('');
    return true;
  };
  const discard = async () => {
    if (!await drafts.discard()) return false;
    creation.reset();
    return true;
  };
  const cleanupNotice = drafts.cleanupFailed && <p className="notice error" role="alert">本机临时图片未能清理，可能仍占用浏览器存储空间。</p>;
  const draftControls = <>
    {cleanupNotice}
    {drafts.readBlocked && <button type="button" onClick={drafts.retryRead}>重试读取草稿</button>}
    {draftError && !orderExit && !saved && <p className="notice error" role="alert">{draftError}</p>}
    {drafts.restored && <p className="draft-save-status" role="status">已恢复上次填写</p>}
    {draft && (draft.pending || draft.createdOrderId || hasSubmissionReview(draft)) && <OrderDraftDiscard compact key={draft.requestId}
      label={hasSubmissionReview(draft) ? '放弃草稿' : '放弃待确认记录'} blocked={creating || writing} conflict={false}
      warning={!hasSubmissionReview(draft)} discard={discard} />}
    {candidate && <OrderDraftRecovery candidate={candidate} blocked={false} accept={drafts.acceptLegacy} discard={discard}
      dismiss={() => { window.location.hash = calendarHref(calendarView); }} />}
    {saved && <RestoreCreationDraft busy={draftBusy} error={draftError} restore={() => void drafts.accept()} discardDamaged={drafts.discardDamaged} startFresh={drafts.start}
      cancel={() => { window.location.hash = calendarHref(calendarView); }} />}
    {orderExit && <SaveCreationDraft hasSaved={hasSubmissionReview(draft) || drafts.hasSaved} busy={draftBusy} error={orderExitError && draftError}
      stay={() => { setOrderExit(null); setOrderExitError(''); orderExit.stay(); }}
      discard={() => { setOrderExit(null); setOrderExitError(''); orderExit.leave(); }}
      save={async () => {
        if (exitSaving.current) return;
        exitSaving.current = true; setOrderExitError('');
        const stored = await saveDraft();
        exitSaving.current = false;
        if (!session.snapshot().token) return;
        if (!stored) { setOrderExitError('failed'); return; }
        setOrderExit(null); setNotice('草稿已保存。'); orderExit.leave();
      }} />}
  </>;
  const createError = (duplicateReviewRequired(creation.error) || packageImageChanged(creation.error)
    || creation.error instanceof ApiError && creation.error.status === 403) && draft?.pending
    ? pendingCreationError : creation.error || (!creating && draft?.pending ? pendingCreationError : null);
  if (state.loading) return <Loading />;
  if (!state.token || state.token.passwordChangeRequired) return <>{cleanupNotice}{notice && <p className="notice" role="status">{notice}</p>}{dirty && <div className="draft-session-notice notice" role="status">登录已失效，未提交草稿已保留。请用原账号重新登录。</div>}{state.error && <div className="session-error"><ErrorNotice error={state.error} retry={state.error instanceof ApiError && state.error.code === 'SESSION_CHANGED' ? undefined : () => void refresh().catch(() => {})} /></div>}<Login changePassword={Boolean(state.token?.passwordChangeRequired)} onAccount={onAccount} onLogout={logout} /></>;
  return <Workspace refreshBlocked={editDirty || hash === '#/orders/new' && (dirty || draftBusy)} createdOrder={createdOrder} onCreatedOrderLocated={onCreatedOrderLocated} draftAccountId={accountRef.current} draftControls={draftControls} onEditorChange={changeEditor} draftBlocked={draftBusy || Boolean(orderExit)} hash={hash} calendarView={calendarView} onCalendarChange={onCalendarChange} draft={draft} onAccount={onAccount} creating={creating} writing={writing} createError={createError} submitted={draft?.pending || creation.variables?.pending} notice={notice} dismissNotice={() => setNotice('')} onEditDirtyChange={onEditDirtyChange} onWritingChange={onWritingChange} onDraftLeaveChange={onDraftLeaveChange} onDraftChange={(value, editor, retainRemovedImages) => {
    const saved = changeDraft(value, editor, retainRemovedImages);
    if (!draftRef.current?.pending) creation.reset();
    return saved;
  }} onSubmit={async request => {
    if (creatingRef.current || exitSaving.current) return;
    creatingRef.current = true; setCreating(true); setNotice('');
    if (creation.variables && creation.variables === draftRef.current && (duplicateReviewRequired(creation.error) || packageImageChanged(creation.error))) {
      try {
        if (creation.error.code === 'PACKAGE_IMAGE_CHANGED') await drafts.requirePackageImageReview(creation.variables, creation.error.data);
        else await drafts.requireDuplicateReview(creation.variables, duplicateOrderMatch(creation.error.data));
      }
      finally { creatingRef.current = false; setCreating(false); }
      return;
    }
    if (await prepareDraft(request) && draftRef.current?.pending) creation.mutate(draftRef.current);
    else { creatingRef.current = false; setCreating(false); }
  }} onLogout={logout} />;
}
