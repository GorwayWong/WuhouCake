import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, creationResultUnknown, readQuery, writeRequest } from './api';
import { additionCheckKeys, EditDraftSlot } from './editDraftStorage';
import type { PendingItemAddition } from './ItemEdit';
import type { Account } from './types';
import { synchronize } from './realtime';
import { ErrorNotice } from './ui';

interface Check { accountId: string; orderId: string; scope?: string; pending: PendingItemAddition }
interface Receipt { added: boolean; canRetry: boolean; version: number; orderNo: string }
type Marker = { pending?: PendingItemAddition };
const checkEvent = 'wuhou:check-item-addition';

export function checkAddition(check: Check) {
  window.dispatchEvent(new CustomEvent<Check>(checkEvent, { detail: check }));
}

// 同一浏览器的其他标签页须等在途追加结束，再核对该请求。
export async function withAdditionLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('wuhou:item-addition:' + key, action) : action();
}

async function readReceipt(path: string, signal: AbortSignal) {
  const result = await readQuery<Receipt>(path, signal);
  if (!result || typeof result.added !== 'boolean' || typeof result.canRetry !== 'boolean'
    || !Number.isSafeInteger(result.version) || result.version < 0) throw new Error('Invalid addition receipt');
  return result;
}

async function clearMarker(scope: string, key: string) {
  const slot = new EditDraftSlot<Marker>(scope);
  if ((await slot.read())?.pending?.key !== key) return;
  const result = await slot.write(undefined);
  if (result !== 'saved') throw new Error('Could not clear checked request');
  window.dispatchEvent(new CustomEvent('wuhou:edit-draft-cleared', { detail: scope }));
}

function AdditionCheck({ check, account, finish }: { check: Check; account: Account; finish: (check: Check) => void }) {
  const client = useQueryClient();
  const { pending, orderId, scope } = check;
  const item = pending.request.item;
  const priced = [item.referenceUnitPriceCents, item.referenceMemberPriceCents, item.unitPriceCents, item.memberPriceCents].some(value => value != null);
  const params = new URLSearchParams({ productType: item.productType || 'CAKE', priced: String(priced) });
  const path = `/orders/${orderId}/item-addition-receipts/${pending.key}?${params}`;
  const journal = JSON.stringify([account.accountId, orderId, 'addition-receipt', pending.key]);
  const posting = useRef(false);
  const retryJournalStored = useRef(false);
  const session = useRef(new AbortController());
  useEffect(() => {
    session.current = new AbortController();
    return () => session.current.abort();
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [cleaned, setCleaned] = useState(false);
  const receipt = useQuery({
    queryKey: ['order', orderId, 'addition-receipt', account.accountId, pending.key, account.access?.permissions],
    queryFn: ({ signal }) => withAdditionLock(pending.key, () => readReceipt(path, signal)),
    enabled: !busy, retry: false, staleTime: 0, gcTime: 0,
    refetchInterval: query => {
      if (query.state.error instanceof ApiError && [401, 403, 404].includes(query.state.error.status)) return false;
      return query.state.error || !query.state.data ? 5000 : 30000;
    },
    refetchOnReconnect: 'always', refetchOnWindowFocus: 'always',
  });
  const result = receipt.data;
  const gone = receipt.error instanceof ApiError && ['ORDER_NOT_FOUND', 'ORDER_DELETED_FORBIDDEN'].includes(receipt.error.code);
  useEffect(() => {
    if (busy || (!gone && (!result || receipt.isError))) return;
    const terminal = gone || !result?.canRetry || result.added;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function clean() {
      try {
        const retained = await withAdditionLock(pending.key, async () => {
          if (!active) return false;
          if (!terminal && (scope || retryJournalStored.current)) {
            const slot = new EditDraftSlot<Marker>(journal);
            if (!(await slot.read())?.pending) {
              if (!scope || scope === journal || (await new EditDraftSlot<Marker>(scope).read())?.pending?.key !== pending.key)
                return false;
              if (await slot.write({ pending }) !== 'saved') throw new Error('Could not preserve retry');
            }
            retryJournalStored.current = true;
          }
          if (scope && (terminal || scope !== journal)) await clearMarker(scope, pending.key);
          if (terminal && scope !== journal && (scope || retryJournalStored.current)) await clearMarker(journal, pending.key);
          return true;
        });
        if (!retained) { if (active) finish(check); return; }
      } catch {
        // 存储暂不可用时仍可核对内存中的请求，恢复后再清理持久记录。
        if (active) {
          setCleaned(true);
          timer = setTimeout(() => void clean(), 5000);
        }
        return;
      }
      if (!active) return;
      setCleaned(true);
      if (terminal) {
        timer = setTimeout(() => finish(check), 8000);
        void client.invalidateQueries({ queryKey: ['order', orderId, 'detail'] });
      }
    }
    void clean();
    return () => { active = false; clearTimeout(timer); };
  }, [result, receipt.dataUpdatedAt, busy, receipt.isError, gone, scope, journal, pending, finish, check, client, orderId]);

  async function retry() {
    if (posting.current || !result?.canRetry || !cleaned) return;
    posting.current = true;
    setBusy(true); setError(undefined);
    const signal = session.current.signal;
    try {
      await withAdditionLock(pending.key, async () => {
        const current = await readReceipt(path, signal);
        if (current.added || !current.canRetry) return;
        const slot = new EditDraftSlot<Marker>(journal);
        if (scope || retryJournalStored.current) {
          try {
            const marker = await slot.read();
            if (!marker && (!scope || scope === journal || (await new EditDraftSlot<Marker>(scope).read())?.pending?.key !== pending.key)) {
              finish(check); return;
            }
          } catch {
            setError('无法核对本机记录，本次尚未提交。请恢复浏览器存储后重新添加。');
            return;
          }
        } else {
          try { await slot.read(); retryJournalStored.current = await slot.write({ pending }) === 'saved'; }
          catch { /* 本机无法存储时，当前页面保留原请求。 */ }
        }
        await writeRequest(`/orders/${orderId}/items`, { method: 'POST', body: { ...pending.request, expectedVersion: current.version },
          headers: { 'Idempotency-Key': pending.key }, signal });
      });
    } catch (failure) {
      if (!creationResultUnknown(failure)) setError(failure);
    } finally {
      if (signal.aborted) return;
      await receipt.refetch();
      posting.current = false;
      setBusy(false);
      void synchronize(client, orderId);
    }
  }
  if (receipt.error instanceof ApiError && [401, 403, 404].includes(receipt.error.status)) return null;
  const orderLabel = result?.orderNo ? `订单 #${result.orderNo} · ` : '';
  if (result && cleaned && !busy && !receipt.isError && (result.added || !result.canRetry))
    return <div className="notice" role="status">{orderLabel}{result.added ? `已添加「${item.name}」。` : `上次没有加上「${item.name}」。`}</div>;
  return <div className="notice" role="status">
    {result?.canRetry && cleaned && !busy && !receipt.isError ? <>
      <p>{orderLabel}上次没有加上「{item.name}」。</p>
      <button type="button" className="secondary" onClick={() => void retry()}>重新添加</button>
      <button type="button" className="text-button" onClick={async () => {
        setBusy(true);
        try {
          await withAdditionLock(pending.key, async () => {
            if (scope && scope !== journal) await clearMarker(scope, pending.key);
            if (scope || retryJournalStored.current) await clearMarker(journal, pending.key);
          });
          finish(check);
        } catch { setError('本机记录暂时无法清除，请恢复浏览器存储后重试。'); }
        finally { setBusy(false); }
      }}>不用了</button>
    </> : `正在确认「${item.name}」有没有加上…`}
    {typeof error === 'string' ? <p className="field-error" role="alert">{error}</p> : <ErrorNotice error={error} />}
  </div>;
}

export function AdditionChecks({ account }: { account: Account }) {
  const [checks, setChecks] = useState<Check[]>([]);
  const add = useCallback((check: Check) => setChecks(previous => previous.some(c => c.pending.key === check.pending.key && c.orderId === check.orderId)
    ? previous : [...previous, check]), []);
  useEffect(() => {
    let active = true;
    const receive = (event: Event) => {
      const check = (event as CustomEvent<Check>).detail;
      if (check.accountId === account.accountId) add(check);
    };
    let restoring = false;
    async function restore() {
      if (restoring) return;
      restoring = true;
      try {
        for (const { orderId, scope } of await additionCheckKeys(account.accountId)) {
          const marker = await new EditDraftSlot<Marker>(scope).read();
          const pending = marker?.pending;
          if (!pending || !active) continue;
          await withAdditionLock(pending.key, async () => {
            const latest = await new EditDraftSlot<Marker>(scope).read();
            if (active && latest?.pending?.key === pending.key) add({ accountId: account.accountId, orderId, scope, pending });
          });
        }
      } catch { /* 当前会话也可从写请求回调收到待核对记录。 */ }
      finally { restoring = false; }
    }
    window.addEventListener(checkEvent, receive);
    window.addEventListener('online', restore);
    window.addEventListener('focus', restore);
    void restore();
    return () => {
      active = false;
      window.removeEventListener(checkEvent, receive);
      window.removeEventListener('online', restore);
      window.removeEventListener('focus', restore);
    };
  }, [account.accountId, add]);
  const finish = useCallback((check: Check) => setChecks(previous => previous.filter(c => c !== check)), []);
  return <>{checks.map(check => <AdditionCheck key={check.orderId + check.pending.key} check={check} account={account} finish={finish} />)}</>;
}
