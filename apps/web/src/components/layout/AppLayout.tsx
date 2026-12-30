import { Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import toast from 'react-hot-toast';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { CommandPalette } from './CommandPalette';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { authApi } from '@/api/auth';
import { useSocket } from '@/hooks/useSocket';
import { useAuthStore } from '@/store/auth.store';
import { useUIStore } from '@/store/ui.store';

export function PageLoading() {
  return (
    <div className="page" aria-busy="true" aria-label="Loading">
      <div className="skeleton" style={{ height: 56, width: 280, maxWidth: '70%', marginBottom: 28 }} />
      <div className="skeleton" style={{ height: 320 }} />
    </div>
  );
}

export function AppLayout() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { on } = useSocket();
  const [palette, setPalette] = useState(false);
  const { sidebarCollapsed, animationsEnabled } = useUIStore();
  const user = useAuthStore(s => s.user);

  // What this account may do can change while it is signed in.
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: authApi.me, staleTime: 5 * 60_000 });
  useEffect(() => { if (me) useAuthStore.getState().setUser(me); }, [me]);

  useEffect(() => { document.documentElement.classList.toggle('no-motion', !animationsEnabled); }, [animationsEnabled]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(v => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const refreshDevices = () => {
      queryClient.invalidateQueries({ queryKey: ['devices'] });
      queryClient.invalidateQueries({ queryKey: ['overview'] });
    };
    const stops = [
      on<any>('alert.created', event => {
        const alert = event?.data ?? event;
        const severe = alert?.severity === 'critical' || alert?.severity === 'error';
        const prefs = useUIStore.getState().notifPrefs;
        if (severe ? prefs.critical : prefs.rules) {
          toast(alert?.title ?? 'New alert', { style: { borderLeft: `3px solid hsl(var(--${severe ? 'bad' : 'warn'}))` } });
        }
        queryClient.invalidateQueries({ queryKey: ['alerts'] });
        queryClient.invalidateQueries({ queryKey: ['overview'] });
      }),
      on<any>('device.offline', event => {
        if (useUIStore.getState().notifPrefs.offline) {
          const id = event?.deviceId ?? event?.data?.deviceId;
          const known = queryClient.getQueriesData<any>({ queryKey: ['devices'] }).flatMap(([, d]) => d?.devices ?? []).find((d: any) => d._id === id);
          toast(`${known?.name ?? 'A device'} went offline`, { id: `offline-${id}` });
        }
        refreshDevices();
      }),
      on<unknown>('device.online', refreshDevices),
    ];
    return () => stops.forEach(stop => stop());
  }, [on, queryClient]);

  const openPalette = useCallback(() => setPalette(true), []);

  return (
    <MotionConfig reducedMotion={animationsEnabled ? 'user' : 'always'}>
      <div className={`app ${sidebarCollapsed ? 'is-compact' : ''}`}>
        <Sidebar />
        <Header onSearch={openPalette} />
        <main className="app-main">
          {user?.isDemo && (
            <div className="demo-bar" role="status">
              <span><b>Live demo.</b> The readings are simulated and arrive as you watch. Commands reach the simulated devices; other changes are switched off.</span>
              <button className="btn btn-sm" onClick={() => { void authApi.logout().finally(() => { useAuthStore.getState().logout(); navigate('/login'); }); }}>Leave demo</button>
            </div>
          )}
          <ErrorBoundary key={location.pathname}>
            <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
          </ErrorBoundary>
        </main>
        {palette && <CommandPalette onClose={() => setPalette(false)} />}
      </div>
    </MotionConfig>
  );
}
