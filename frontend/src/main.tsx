import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from 'react-aria-components';
import { App } from './App';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicOrderEntry } from './PublicOrderEntry';
import { ApiError, refresh, session } from './api';
import './styles.css';

// 写操作立即进入有期限的请求流程，离线时也不排队到下次联网自动提交。
const client = new QueryClient({ defaultOptions: { queries: {
  staleTime: 15000, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  retry: (count, error) => !(error instanceof ApiError && error.status < 500 && !(error.status === 408 && error.code === 'READ_TIMEOUT')) && count < 2,
}, mutations: { retry: false, networkMode: 'always' } } });
for (const prefix of ['calendar', 'workbench', 'management-orders', 'order']) {
  client.setQueryDefaults([prefix], { refetchInterval: 30_000, refetchIntervalInBackground: false });
}
let hadSession = false;
session.subscribe(() => {
  const hasSession = Boolean(session.snapshot().token);
  if (hadSession && !hasSession) client.clear();
  hadSession = hasSession;
});
function StaffApp({ onPublicNavigation }: { onPublicNavigation: (hash: string) => void }) {
  useEffect(() => { void refresh().catch(() => {}); }, []);
  return <App onPublicNavigation={onPublicNavigation} />;
}
function Site() {
  const [hash, setHash] = useState(window.location.hash);
  const current = useRef(hash), guard = useRef<(() => boolean) | null>(null);
  const setGuard = useCallback((next: (() => boolean) | null) => { guard.current = next; }, []);
  const showRoute = useCallback((next: string) => { current.current = next; setHash(next); }, []);
  useEffect(() => {
    const change = () => {
      if (!current.current.startsWith('#/fill/')) return;
      const next = window.location.hash;
      if (next !== current.current && guard.current && !guard.current()) { window.history.replaceState(window.history.state, '', current.current); return; }
      showRoute(next);
    };
    window.addEventListener('hashchange', change); return () => window.removeEventListener('hashchange', change);
  }, [showRoute]);
  return hash.startsWith('#/fill/') ? <PublicOrderEntry key={hash} token={hash.slice('#/fill/'.length)} onLeaveGuard={setGuard} /> : <StaffApp onPublicNavigation={showRoute} />;
}
createRoot(document.getElementById('root')!).render(<I18nProvider locale="zh-CN"><QueryClientProvider client={client}><Site /></QueryClientProvider></I18nProvider>);
