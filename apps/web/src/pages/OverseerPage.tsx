import { useEffect, useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import toast from 'react-hot-toast';
import { errorMessage } from '@/api/client';
import { platformApi } from '@/api/platform';
import { LineChart } from '@/components/charts/LineChart';
import { formatDuration } from '@/components/charts/time';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { timeAgo } from '@/lib/utils';
import { useAuthStore } from '@/store/auth.store';

const TABS = { orgs: 'Workspaces', users: 'Accounts', devices: 'Devices', audit: 'Activity' } as const;
type Tab = keyof typeof TABS;
interface Ask { title: string; message: string; label: string; run: () => Promise<unknown> }
const PAGE = 50;
const ago = (v?: string | null) => (v ? timeAgo(v) : <span className="faint">Never</span>);

/** The person running this server sees every workspace, account and device on it. */
export function OverseerPage() {
  const queryClient = useQueryClient();
  const { fmtAudit } = useFmtTs();
  const me = useAuthStore(s => s.user) as any;
  const [tab, setTab] = useState<Tab>('orgs');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [org, setOrg] = useState<{ id: string; name: string } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setOffset(0); }, 250); return () => clearTimeout(t); }, [text]);

  const { data: o } = useQuery({ queryKey: ['platform', 'overview'], queryFn: platformApi.overview, refetchInterval: 30_000 });
  const params = { search: search || undefined, limit: PAGE, offset, orgId: org?.id };
  const { data: list, isPending, isError, refetch } = useQuery({
    queryKey: ['platform', tab, params], queryFn: () => platformApi[tab](params),
    placeholderData: (previous, query) => (query?.queryKey[1] === tab ? keepPreviousData(previous) : undefined), refetchInterval: 60_000,
  });

  const act = useMutation({
    mutationFn: (a: Ask) => a.run(),
    onSuccess: () => { toast.success('Done'); setAsk(null); queryClient.invalidateQueries({ queryKey: ['platform'] }); },
    onError: e => toast.error(errorMessage(e)),
  });

  const open = (next: Tab, scope: typeof org = null) => { setTab(next); setOrg(scope); setText(''); setSearch(''); setOffset(0); };
  const growth = (key: 'users' | 'devices') => (o?.growth ?? []).map(g => ({ ts: Date.parse(g.date), value: g[key] }));

  const figure = (value: ReactNode, name: string, note: ReactNode, to?: Tab) => (
    <button className="over-figure" disabled={!to} onClick={() => to && open(to)}>
      <span>{name}</span><b>{value ?? '–'}</b><small>{note}</small>
    </button>
  );

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1><em>Overseer</em>.</h1>
          <p className="lede">Every workspace, account and device on this server. What you change here is recorded under Activity.</p>
        </div>
        {o && (
          <div className="meta">
            <div>Up for {formatDuration(o.system.uptimeSeconds * 1000)}, {o.system.memoryMb} MB</div>
            <div>Database <b>{o.system.database}</b></div>
            <div>MQTT <b>{o.system.mqtt}</b></div>
          </div>
        )}
      </div>

      <div className="over-figures">
        {figure(o?.orgs.toLocaleString(), 'Workspaces', `${o?.activeUsers ?? 0} people signed in this week`, 'orgs')}
        {figure(o?.users.toLocaleString(), 'Accounts', `${o?.newUsers ?? 0} new this week`, 'users')}
        {figure(o?.devices.toLocaleString(), 'Devices', `${o?.devicesOnline ?? 0} online, ${o?.newDevices ?? 0} new this week`, 'devices')}
        {figure(o?.messages24h.toLocaleString(), 'Readings, last 24 hours', `${o?.activeAlerts ?? 0} active ${o?.activeAlerts === 1 ? 'alert' : 'alerts'}`)}
      </div>

      {o && (
        <section style={{ margin: '28px 0 36px' }}>
          <div className="dash-head"><h2>New each day, last 30 days</h2><span className="over-legend"><i style={{ background: 'var(--series-1)' }} />Accounts<i style={{ background: 'var(--series-2)' }} />Devices</span></div>
          <LineChart height={170} names={false} displayTz="UTC" series={[
            { name: 'Accounts', data: growth('users') }, { name: 'Devices', data: growth('devices') },
          ] as any} />
        </section>
      )}

      <div className="over-bar">
        <div className="seg" role="tablist">
          {(Object.keys(TABS) as Tab[]).map(t => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => open(t)}>{TABS[t]}</button>)}
        </div>
        {org && <button className="btn btn-sm" onClick={() => open('orgs')}>Only {org.name} ×</button>}
        {tab !== 'audit' && (
          <label className="over-search"><Search size={14} /><input value={text} onChange={e => setText(e.target.value)} placeholder={`Search ${TABS[tab].toLowerCase()}`} /></label>
        )}
        <span className="dim" style={{ marginLeft: 'auto', fontSize: 13 }}>{list && `${list.total.toLocaleString()} in total`}</span>
      </div>

      {isError ? <p>The list could not be loaded. <button className="btn btn-sm" onClick={() => refetch()}>Try again</button></p>
        : isPending ? <div className="skeleton" style={{ height: 280 }} /> : (
        <div className="table-responsive">
          <table className="table over-table">
            {tab === 'orgs' && <>
              <thead><tr><th>Workspace</th><th>Created</th><th>Accounts</th><th>Devices</th><th>Last sign-in</th><th>Last reading</th><th /></tr></thead>
              <tbody>{list.data.map(r => (
                <tr key={r._id}>
                  <td><b>{r.name}</b>{r.isDemo && <span className="tag tag-info">Demo</span>}{r.suspended && <span className="tag tag-error">Suspended</span>}</td>
                  <td>{fmtAudit(r.createdAt, 'date')}</td>
                  <td><button className="over-link" onClick={() => open('users', { id: r._id, name: r.name })}>{r.users}</button></td>
                  <td><button className="over-link" onClick={() => open('devices', { id: r._id, name: r.name })}>{r.devices}</button> <span className="faint">{r.devicesOnline} online</span></td>
                  <td>{ago(r.lastLoginAt)}</td>
                  <td>{ago(r.lastSeenAt)}</td>
                  <td>{r._id !== String(me?.orgId) && (
                    <button className="btn btn-sm" onClick={() => setAsk(r.suspended
                      ? { title: `Restore ${r.name}?`, message: 'Its people can sign in again.', label: 'Restore', run: () => platformApi.suspendOrg(r._id, false) }
                      : { title: `Suspend ${r.name}?`, message: `Its ${r.users} accounts are signed out and cannot sign in until you restore it. Nothing is deleted.`, label: 'Suspend', run: () => platformApi.suspendOrg(r._id, true) })}>
                      {r.suspended ? 'Restore' : 'Suspend'}
                    </button>)}
                  </td>
                </tr>))}</tbody>
            </>}
            {tab === 'users' && <>
              <thead><tr><th>Account</th><th>Workspace</th><th>Role</th><th>Created</th><th>Last sign-in</th><th /></tr></thead>
              <tbody>{list.data.map(r => (
                <tr key={r._id}>
                  <td><b>{r.name}</b>{!r.isActive && <span className="tag tag-error">Disabled</span>}<small>{r.email}</small></td>
                  <td><button className="over-link" onClick={() => open('users', { id: r.orgId, name: r.orgName })}>{r.orgName}</button></td>
                  <td>{r.role.replace('_', ' ')}</td>
                  <td>{fmtAudit(r.createdAt, 'date')}</td>
                  <td>{ago(r.lastLoginAt)}</td>
                  <td>{r._id !== me?._id && (
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      <button className="btn btn-sm" onClick={() => setAsk({ title: `Sign out ${r.name}?`, message: 'Every browser using this account must sign in again.', label: 'Sign out', run: () => platformApi.signOutUser(r._id) })}>Sign out</button>
                      <button className="btn btn-sm" onClick={() => setAsk(r.isActive
                        ? { title: `Disable ${r.name}?`, message: `${r.email} is signed out and cannot sign in until you enable it.`, label: 'Disable', run: () => platformApi.setUserActive(r._id, false) }
                        : { title: `Enable ${r.name}?`, message: `${r.email} can sign in again.`, label: 'Enable', run: () => platformApi.setUserActive(r._id, true) })}>
                        {r.isActive ? 'Disable' : 'Enable'}
                      </button>
                    </div>)}
                  </td>
                </tr>))}</tbody>
            </>}
            {tab === 'devices' && <>
              <thead><tr><th>Device</th><th>Workspace</th><th>Type</th><th>Firmware</th><th>Registered</th><th>Last reading</th></tr></thead>
              <tbody>{list.data.map(r => (
                <tr key={r._id}>
                  <td><i className={`dot dot-${r.status}`} title={r.status} style={{ display: 'inline-block', marginRight: 10 }} /><b>{r.name}</b><small>{r.serialNumber}</small></td>
                  <td><button className="over-link" onClick={() => open('devices', { id: r.orgId, name: r.orgName })}>{r.orgName}</button></td>
                  <td>{r.category}, {r.protocol}</td>
                  <td>{r.firmwareVersion || <span className="faint">Unknown</span>}</td>
                  <td>{fmtAudit(r.createdAt, 'date')}</td>
                  <td>{ago(r.lastSeenAt)}</td>
                </tr>))}</tbody>
            </>}
            {tab === 'audit' && <>
              <thead><tr><th>When</th><th>Action</th><th>On</th><th>By</th><th>Address</th></tr></thead>
              <tbody>{list.data.map(r => (
                <tr key={r._id}>
                  <td>{fmtAudit(r.createdAt ?? r.timestamp)}</td><td><b>{String(r.action).replace(/[._]/g, ' ')}</b></td>
                  <td>{r.details?.name ?? r.details?.email ?? r.resource}</td><td>{r.details?.by ?? r.userEmail ?? r.userId}</td><td className="mono">{r.ipAddress}</td>
                </tr>))}</tbody>
            </>}
          </table>
          {!list.data.length && <p className="dim" style={{ padding: '32px 0', textAlign: 'center' }}>{search ? `Nothing matches “${search}”.` : 'Nothing here yet.'}</p>}
        </div>
      )}

      {list && list.total > PAGE && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 16 }}>
          <button className="btn btn-sm" disabled={!offset} onClick={() => setOffset(v => Math.max(0, v - PAGE))}>Previous</button>
          <span className="dim" style={{ fontSize: 13 }}>{offset + 1} to {Math.min(offset + PAGE, list.total)}</span>
          <button className="btn btn-sm" disabled={offset + PAGE >= list.total} onClick={() => setOffset(v => v + PAGE)}>Next</button>
        </div>
      )}

      {ask && <ConfirmModal title={ask.title} message={ask.message} confirmLabel={ask.label} onConfirm={() => act.mutate(ask)} onCancel={() => setAsk(null)} />}
    </div>
  );
}
