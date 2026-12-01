import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CaretDown, CaretUp, Plus } from '@phosphor-icons/react';
import { readQuery } from './api';
import { businessDate, calendarRange, today, weekStart, workbenchDate } from './dates';
import type { Account, CalendarDay, WorkbenchCards } from './types';
import { ErrorNotice, Loading } from './ui';
import { allCalendarFilters, calendarStatusCriteria, calendarStatusOptions } from './calendarFilters';
import type { CalendarFilters } from './calendarFilters';
import { exportOptions } from './exportFiles';
import { DateInput } from './DateInput';
import { Select } from './Select';
import { calendarHref, jumpCalendarDate, selectCalendarDate, shiftCalendarPeriod, toggleCalendarMode } from './calendarView';
import type { CalendarView, CreatedOrderFocus } from './calendarView';
import { OrderTimeline, resetTimelineGroups } from './OrderTimeline';
import { orderAccess } from './access';
import { useReturnScroll } from './returnScroll';
import { DayShippingSummary } from './DayShippingSummary';
import { DayPreparationSummary } from './DayPreparationSummary';
import { ProductionReminders } from './ProductionReminders';
import { visibleCalendarFilters } from './shippingPayment';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
function MonthDayCell({ date, day, view, onSelect }: { date: string; day?: CalendarDay; view: CalendarView; onSelect: (date: string) => void }) {
  const count = day?.orderCount ?? 0;
  const overdue = date < today() ? day?.unfinishedCount ?? 0 : 0;
  return <button type="button" className={`date-block ${overdue ? 'has-overdue' : ''} ${date === view.date ? 'selected' : ''} ${view.mode === 'month' && date.slice(0, 7) !== view.month ? 'outside-month' : ''}`}
    aria-label={`${date}${date === today() ? ' 今天' : ''}，${count} 笔订单${overdue ? `，未完成 ${overdue} 单` : ''}`}
    aria-pressed={date === view.date} aria-current={date === today() ? 'date' : undefined}
    aria-expanded={view.mode === 'month' ? view.expanded && date === view.date : undefined}
    aria-controls={view.mode === 'month' ? `month-orders-${weekStart(date)}` : undefined} onClick={() => onSelect(date)}>
    <span className="date-select"><span>{Number(date.slice(8))}</span>{date === today() && <small>今</small>}</span>
    {overdue > 0 && <span className="date-overdue">未完成 {overdue} 单</span>}
    {view.mode === 'month' ? day && <span className="month-day-summary"><strong>{day.firstOrderId === null ? '摘要待刷新' : day.firstItemName || '订单'}</strong><span>{day.customerPhoneLast4}</span>{count > 1 && <span className="month-more" aria-label={`还有 ${count - 1} 笔订单`}>…</span>}</span>
      : <span className={`day-order-dot ${count ? 'has-orders' : ''}`} aria-hidden="true" />}
  </button>;
}
export function Calendar({ account, view, onViewChange, filters, onFiltersChange, createdOrder, onCreatedOrderLocated }: {
  account: Account;
  view: CalendarView; onViewChange: (view: CalendarView) => void; filters: CalendarFilters;
  onFiltersChange: (filters: CalendarFilters) => void;
  createdOrder?: CreatedOrderFocus; onCreatedOrderLocated?: (orderId: string) => void;
}) {
  const { date: selected, mode } = view;
  const access = orderAccess(account);
  const effectiveFilters = visibleCalendarFilters(filters, access.amounts);
  const range = calendarRange(mode === 'month' ? `${view.month}-01` : selected, mode);
  const calendar = useQuery({ queryKey: ['calendar', 'days', range.from, range.to], queryFn: ({ signal }) => readQuery<CalendarDay[]>(`/orders/calendar/days?from=${range.from}&to=${range.to}`, signal) });
  const focusOrderId = createdOrder?.date === selected ? createdOrder.orderId : undefined;
  const { status, fulfillmentType, view: filterView } = calendarStatusCriteria(effectiveFilters.status);
  const cardView = filterView ?? (access.productionView ? 'production' : undefined);
  const workbench = useInfiniteQuery({
    queryKey: ['workbench', 'cards', selected, effectiveFilters.status, effectiveFilters.paymentStatus, focusOrderId,
      cardView, account.accountId, access.amounts, access.phone, access.customer],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ date: selected });
      if (status) params.set('status', status);
      if (fulfillmentType) params.set('fulfillmentType', fulfillmentType);
      if (cardView) params.set('view', cardView);
      if (effectiveFilters.paymentStatus) params.set('paymentStatus', effectiveFilters.paymentStatus);
      if (pageParam) params.set('cursor', pageParam);
      else if (focusOrderId) params.set('focusOrderId', focusOrderId);
      return readQuery<WorkbenchCards>(`/orders/workbench/cards?${params}`, signal);
    },
    getNextPageParam: page => page.nextCursor,
    enabled: mode === 'week' || view.expanded,
  });
  const firstPage = workbench.data?.pages[0];
  const more = useRef<HTMLButtonElement>(null);
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = workbench;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetching, fetchNextPage]);
  useEffect(() => {
    if (!hasNextPage || isFetching || isFetchNextPageError) return;
    const onScroll = () => {
      const button = more.current;
      if (!button?.getClientRects().length) return;
      const bounds = button.getBoundingClientRect();
      if (bounds.top < window.innerHeight + 120 && bounds.bottom > 0) loadMore();
    };
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [hasNextPage, isFetching, isFetchNextPageError, loadMore]);
  useReturnScroll(calendarHref(view), Boolean(calendar.data) && (!(mode === 'week' || view.expanded) || Boolean(workbench.data)), false, Boolean(createdOrder));
  const scrolledOrder = useRef<string | null>(null);
  const showCreatedOrder = useCallback((element: HTMLAnchorElement) => {
    if (!createdOrder || createdOrder.located || scrolledOrder.current === createdOrder.orderId) return;
    scrolledOrder.current = createdOrder.orderId;
    element.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    onCreatedOrderLocated?.(createdOrder.orderId);
  }, [createdOrder, onCreatedOrderLocated]);
  const statuses = calendarStatusOptions(selected === today());
  const dailyById = new Map((workbench.data?.pages ?? []).flatMap(page => page.orders).map(order => [order.orderId, order]));
  const focused = firstPage?.focusedOrder;
  if (focused && !dailyById.has(focused.orderId)) dailyById.set(focused.orderId, focused);
  const daily = [...dailyById.values()];
  const days = new Map(calendar.data?.map(day => [day.calendarDate, day]));
  const weeks = Array.from({ length: range.dates.length / 7 }, (_, index) => range.dates.slice(index * 7, index * 7 + 7));
  const calendarElement = useRef<HTMLDivElement>(null);
  const workbenchElement = useRef<HTMLDivElement>(null);
  const [reservedHeight, setReservedHeight] = useState<number | undefined>();
  const [resetVersion, setResetVersion] = useState(0);
  const [collapsedWeekDate, setCollapsedWeekDate] = useState<string | null>(null);
  const previousDate = useRef(selected);
  useLayoutEffect(() => {
    if (previousDate.current === selected) return;
    previousDate.current = selected;
    resetTimelineGroups(account.accountId, selected);
    setResetVersion(value => value + 1); setCollapsedWeekDate(null);
  }, [selected, account.accountId]);
  const scrollAnchor = useRef<{ date: string; top: number } | null>(null);
  const resetDay = (date: string) => { resetTimelineGroups(account.accountId, date); setResetVersion(value => value + 1); setCollapsedWeekDate(null); };
  const selectDate = (date: string) => {
    const row = calendarElement.current?.querySelector<HTMLElement>(`[data-week="${weekStart(date)}"]`);
    if (row) {
      scrollAnchor.current = { date, top: row.getBoundingClientRect().top };
      setReservedHeight(workbenchElement.current?.getBoundingClientRect().height);
    }
    resetDay(date); onViewChange(selectCalendarDate(view, date));
  };
  const jumpDate = (date: string) => {
    resetDay(date); scrollAnchor.current = { date, top: 16 };
    setReservedHeight(workbenchElement.current?.getBoundingClientRect().height);
    onViewChange(jumpCalendarDate(view, date));
  };
  const collapseMonthPanel = () => {
    calendarElement.current?.querySelector<HTMLButtonElement>('.date-block.selected')?.focus({ preventScroll: true });
    selectDate(selected);
  };
  useEffect(() => {
    const cancel = () => { scrollAnchor.current = null; setReservedHeight(undefined); };
    window.addEventListener('wheel', cancel, { passive: true });
    window.addEventListener('touchmove', cancel, { passive: true });
    const key = (event: KeyboardEvent) => { if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' '].includes(event.key)) cancel(); };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('wheel', cancel); window.removeEventListener('touchmove', cancel); window.removeEventListener('keydown', key); };
  }, []);
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    if (!anchor || anchor.date !== view.date) return;
    const ready = !(mode === 'week' || view.expanded) || !workbench.isPending;
    if (ready && reservedHeight !== undefined) { setReservedHeight(undefined); return; }
    const row = calendarElement.current?.querySelector<HTMLElement>(`[data-week="${weekStart(anchor.date)}"]`);
    if (row) window.scrollBy(0, row.getBoundingClientRect().top - anchor.top);
    if (ready) scrollAnchor.current = null;
  }, [view, mode, workbench.isPending, workbench.data, calendar.data, reservedHeight, resetVersion]);
  const changeFilters = (next: CalendarFilters) => { resetDay(selected); onFiltersChange(next); };
  const filtersControl = <div className="calendar-filters" aria-label="订单筛选">
    {((access.amounts ? ['status', 'paymentStatus'] : ['status']) as (keyof CalendarFilters)[]).map(key => <label className="calendar-filter" key={key}>{key === 'status' ? '订单状态' : '付款状态'}<Select label={key === 'status' ? '订单状态' : '付款状态'} value={effectiveFilters[key]} onChange={value => changeFilters({ ...filters, [key]: value })}><option value="">全部</option>{(key === 'status' ? statuses : Object.entries(exportOptions.paymentStatus)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</Select></label>)}
    {(effectiveFilters.status || effectiveFilters.paymentStatus) && <button type="button" className="text-button" onClick={() => changeFilters({ ...allCalendarFilters })}>清除筛选</button>}
  </div>;
  const timeline = <>
    <ErrorNotice error={isFetchNextPageError ? null : workbench.error} retry={() => void workbench.refetch()} />
    {workbench.error && !isFetchNextPageError && firstPage && <p className="notice" role="status">订单刷新失败，以下为上次读取的内容，请重试更新。</p>}
    {workbench.isPending && !workbench.error ? <Loading /> : firstPage && <OrderTimeline key={`${selected}:${mode}:${effectiveFilters.status}:${resetVersion}`} orders={daily} counts={firstPage.groupCounts} view={view} account={account} status={effectiveFilters.status} createdOrderId={createdOrder?.orderId} onCreatedOrderVisible={showCreatedOrder} />}
    {hasNextPage && <div className="actions">
      {isFetchNextPageError && <ErrorNotice error={workbench.error} />}
      <button ref={more} type="button" className="secondary" disabled={isFetching} onClick={loadMore}>
        {workbench.isFetchingNextPage ? '正在加载…' : isFetchNextPageError ? '重试加载更多' : '加载更多'}
      </button>
    </div>}
  </>;
  return <div className="calendar-workbench" ref={workbenchElement} style={{ minHeight: reservedHeight }}>
    {createdOrder && <div className="notice created-order-notice" role="status">订单 #{createdOrder.orderNo} 已创建，{createdOrder.located ? '已定位到' : '正在定位到'}{businessDate(createdOrder.date)}</div>}
    <div className="page-heading workbench-heading"><div className="workbench-heading-actions"><button type="button" className="secondary compact" onClick={() => jumpDate(today())}>回到今天</button>{access.entry && <a className="primary" href="#/orders/new"><Plus />新建订单</a>}</div></div>
    {access.productionView && <ProductionReminders account={account} view={view} />}
    <section className={`panel calendar-panel ${mode}`} aria-label={mode === 'week' ? '周历' : '月历'}>
      <div className="calendar-toolbar"><label className="date-jump"><span className="sr-only">跳转日期</span><DateInput label="跳转日期" value={selected} onChange={value => { if (value && workbenchDate(`#/?date=${value}`)) jumpDate(value); }} /></label><div className="period-actions"><button type="button" className="icon-button" aria-label={mode === 'week' ? '上一周' : '上个月'} onClick={() => onViewChange(shiftCalendarPeriod(view, -1))}><ArrowLeft /></button><button type="button" className="icon-button" aria-label={mode === 'week' ? '下一周' : '下个月'} onClick={() => onViewChange(shiftCalendarPeriod(view, 1))}><ArrowRight /></button></div></div>
      <ErrorNotice error={calendar.error} retry={() => void calendar.refetch()} />
      {calendar.error && calendar.data && <p className="notice" role="status">刷新失败，当前显示上次数据。</p>}
      <div className="calendar-scroll" ref={calendarElement}><div className="calendar-weekdays">{weekdays.map(day => <span key={day}>周{day}</span>)}</div><div className="calendar-weeks">{weeks.map(week => <Fragment key={week[0]}>
        <div className="calendar-grid" data-week={week[0]}>{week.map(date => <MonthDayCell key={date} date={date} day={days.get(date)} view={view} onSelect={selectDate} />)}</div>
        {mode === 'month' && <section id={`month-orders-${week[0]}`} className="month-expanded" aria-label={`${selected} 当日订单`} hidden={!view.expanded || !week.includes(selected)}>
          {view.expanded && week.includes(selected) && <><div className="section-heading"><h2>{businessDate(selected)} 订单 <span>{firstPage?.total ?? '—'}</span></h2><button type="button" className="text-button" onClick={collapseMonthPanel} aria-expanded="true" aria-controls={`month-orders-${week[0]}`}><CaretUp />收起</button></div>{filtersControl}{timeline}</>}
        </section>}
      </Fragment>)}</div></div>
      <button type="button" className="calendar-toggle" onClick={() => onViewChange(toggleCalendarMode(view))}>{mode === 'week' ? '展开本月日历' : '切换周历工作台'}{mode === 'week' ? <CaretDown /> : <CaretUp />}</button>
    </section>
    {mode === 'month' && !view.expanded && <div className="calendar-filter-bar">{filtersControl}</div>}
    {mode === 'week' && <>
      <div className="section-heading"><h2>{businessDate(selected)} 订单 <span>{firstPage?.total ?? '—'}</span></h2><button type="button" className="text-button" aria-expanded={collapsedWeekDate !== selected} aria-controls="week-day-orders" onClick={() => setCollapsedWeekDate(collapsedWeekDate === selected ? null : selected)}>{collapsedWeekDate === selected ? <CaretDown /> : <CaretUp />}{collapsedWeekDate === selected ? '展开当日订单' : '收起当日订单'}</button></div>
      <div id="week-day-orders" hidden={collapsedWeekDate === selected}>{filtersControl}{timeline}</div>
    </>}
    {(mode === 'week' || view.expanded) && <details className="panel daily-statistics">
      <summary>当日统计</summary>
      {!access.productionView && <DayShippingSummary date={selected} canReadAmounts={access.amounts} operationalCounts={firstPage?.operationalCounts} />}
      <DayPreparationSummary date={selected} />
    </details>}
  </div>;
}
