import { useEffect, useState } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { ArrowRight, Bell, Menu, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import apiClient from '@/api/client';
import { OrionMark } from '@/components/ui/OrionLogo';
import { dtf } from '@/components/charts/time';
import { useLiveStatus } from '@/hooks/useSocket';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { timeAgo } from '@/lib/utils';
import { useUIStore } from '@/store/ui.store';
import { NAV, isActive } from './nav';

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

function Clock() {
  const { displayTz } = useFmtTs();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const time = dtf(displayTz, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(now);
  return <span className="top-clock" title={`Times are shown in ${displayTz}`}>{time} <small>{displayTz.split('/').pop()!.replace(/_/g, ' ')}</small></span>;
}

export function Header({ onSearch }: { onSearch: () => void }) {
  const location = useLocation();
  const setMenuOpen = useUIStore(s => s.setMenuOpen);
  const connected = useLiveStatus(s => s.connected);
  const [open, setOpen] = useState(false);
  const title = NAV.find(n => isActive(location.pathname, n.href))?.label ?? 'Orion';

  const { data } = useQuery({
    queryKey: ['alerts', 'active', 8],
    queryFn: () => apiClient.get<{ data: any[]; total: number }>('/alerts', { params: { status: 'active', limit: 8 } }).then(r => r.data),
    refetchInterval: 30_000,
  });
  const alerts = data?.data ?? [];
  const count = data?.total ?? 0;

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  return (
    <header className="top">
      <Link to="/dashboard" className="top-brand">
        <OrionMark size={26} className="text-primary flex-shrink-0" />
        <em>Orion</em>
        <span>by Vortan</span>
      </Link>
      <button className="top-menu btn btn-ghost btn-sm btn-icon" onClick={() => setMenuOpen(true)} aria-label="Open the menu"><Menu size={18} /></button>
      <b className="top-title">{title}</b>

      <button className="top-search" onClick={onSearch}>
        <Search size={14} /><span>Find a device or a page</span><kbd>{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      <div className="top-right">
        <span className={`top-live ${connected ? 'is-live' : ''}`} title={connected ? 'New readings appear as they arrive' : 'Trying to reconnect. Pages still refresh every 30 seconds.'}>
          <i className={`dot ${connected ? 'dot-online' : 'dot-warn'}`} /><span>{connected ? 'Live' : 'Reconnecting'}</span>
        </span>
        <Clock />
        <button className="top-search-small btn btn-ghost btn-sm btn-icon" onClick={onSearch} aria-label="Search"><Search size={16} /></button>
        <div style={{ position: 'relative' }}>
          <button className="btn btn-ghost btn-sm btn-icon" onClick={() => setOpen(v => !v)} aria-expanded={open} aria-label={`${count} active alerts`}>
            <Bell size={16} />
            {count > 0 && <span className="top-count">{count > 99 ? '99+' : count}</span>}
          </button>
          {open && (
            <>
              <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} />
              <div className="top-alerts">
                {alerts.map(a => (
                  <Link key={a._id} to={a.deviceId ? `/devices/${a.deviceId}` : '/alerts'}>
                    <i className={`dot ${a.severity === 'critical' || a.severity === 'error' ? 'dot-error' : a.severity === 'warning' ? 'dot-warn' : 'dot-info'}`} />
                    <span><b>{a.title ?? a.message}</b><small>{timeAgo(a.createdAt)}</small></span>
                  </Link>
                ))}
                {!alerts.length && <p>No active alerts.</p>}
                <Link to="/alerts" className="acc">See all alerts <ArrowRight size={12} /></Link>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
