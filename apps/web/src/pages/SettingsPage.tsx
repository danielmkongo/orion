import { useState, useEffect } from 'react';
import { useAuthStore } from '@/store/auth.store';
import { useUIStore } from '@/store/ui.store';
import { authApi, orgApi } from '@/api/auth';
import apiClient, { errorMessage } from '@/api/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { saveBlob, timeAgo } from '@/lib/utils';
import type { Organization } from '@orion/shared';
import { Check, Eye, EyeOff, Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Select } from '@/components/ui/Select';

/** Fetched rather than opened in a tab, because the server needs the sign-in token. */
async function exportFile(kind: 'devices' | 'telemetry') {
  try {
    const res = await apiClient.get(`/export/${kind}-csv`, { params: { tz: useUIStore.getState().timezone || Intl.DateTimeFormat().resolvedOptions().timeZone }, responseType: 'blob', timeout: 600_000 });
    saveBlob(res.data, `orion-${kind}-${new Date().toISOString().slice(0, 10)}.csv`);
  } catch (err) { toast.error(errorMessage(err, 'The export failed')); }
}

function Toggle({ enabled, onChange }: { enabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch" style={{ cursor: 'pointer' }}>
      <input type="checkbox" checked={enabled} onChange={e => onChange(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
      <span />
    </label>
  );
}

function SaveBanner({ saved }: { saved: boolean }) {
  if (!saved) return null;
  return (
    <div style={{
      display: 'inline-flex', alignItems: 'center', gap: 6,
      padding: '6px 12px', background: 'hsl(var(--primary) / 0.1)',
      border: '1px solid hsl(var(--primary) / 0.3)',
      color: 'hsl(var(--primary))', fontSize: 12, marginLeft: 12,
    }}>
      <Check size={13} /> Saved
    </div>
  );
}

const SECTIONS = [
  { id: 'appearance',    label: 'Appearance'       },
  { id: 'notifications', label: 'Notifications'    },
  { id: 'security',      label: 'Security'         },
  { id: 'organization',  label: 'Organization'     },
  { id: 'data',          label: 'Data' },
];

/** Browsers signed in to this account. */
function Sessions() {
  const queryClient = useQueryClient();
  const { data = [], isPending } = useQuery({ queryKey: ['sessions'], queryFn: authApi.sessions });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['sessions'] });
  const end = async (work: Promise<unknown>) => {
    try { await work; refresh(); } catch (err) { toast.error(errorMessage(err)); }
  };
  return (
    <div style={{ marginTop: 32, maxWidth: 620 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div className="eyebrow">Where you are signed in</div>
        {data.length > 1 && <button className="btn btn-sm" onClick={() => end(authApi.endOtherSessions())}>Sign out everywhere else</button>}
      </div>
      {isPending && <div className="skeleton" style={{ height: 56 }} />}
      {data.map(s => (
        <div key={s.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '12px 0', borderTop: '1px solid hsl(var(--border))' }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontSize: 13.5, margin: 0 }}>{browserName(s.userAgent)}{s.current && <span className="good"> (this browser)</span>}</p>
            <p className="dim" style={{ fontSize: 12, margin: '2px 0 0' }}>{s.ip ?? 'Unknown address'}{s.lastUsedAt && `, active ${timeAgo(s.lastUsedAt)}`}</p>
          </div>
          {!s.current && <button className="btn btn-sm" onClick={() => end(authApi.endSession(s.id))}>Sign out</button>}
        </div>
      ))}
    </div>
  );
}

function browserName(ua = ''): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Unknown browser';
  const system = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

export function SettingsPage() {
  const { user, setUser } = useAuthStore();
  const navigate = useNavigate();
  const {
    theme, setTheme,
    sidebarCollapsed, setSidebarCollapsed,
    relativeTimestamps, setRelativeTimestamps,
    animationsEnabled, setAnimationsEnabled,
    timezone, setTimezone,
    notifPrefs, setNotifPref,
  } = useUIStore();

  const TIMEZONES = [
    { label: 'Auto (browser)',                    value: '' },
    { label: 'UTC',                               value: 'UTC' },
    { label: 'EAT — Africa/Nairobi (UTC+3)',      value: 'Africa/Nairobi' },
    { label: 'EAT — Africa/Addis Ababa (UTC+3)',  value: 'Africa/Addis_Ababa' },
    { label: 'SAST — Africa/Johannesburg (UTC+2)',value: 'Africa/Johannesburg' },
    { label: 'EET — Africa/Cairo (UTC+2/3)',      value: 'Africa/Cairo' },
    { label: 'WAT — Africa/Lagos (UTC+1)',        value: 'Africa/Lagos' },
    { label: 'WET — Europe/London (UTC+0/1)',     value: 'Europe/London' },
    { label: 'CET — Europe/Berlin (UTC+1/2)',     value: 'Europe/Berlin' },
    { label: 'GST — Asia/Dubai (UTC+4)',          value: 'Asia/Dubai' },
    { label: 'IST — Asia/Kolkata (UTC+5:30)',     value: 'Asia/Kolkata' },
    { label: 'SGT — Asia/Singapore (UTC+8)',      value: 'Asia/Singapore' },
    { label: 'JST — Asia/Tokyo (UTC+9)',          value: 'Asia/Tokyo' },
    { label: 'EST — America/New_York (UTC-5/4)',  value: 'America/New_York' },
    { label: 'PST — America/Los_Angeles (UTC-8/7)',value:'America/Los_Angeles' },
    { label: 'AEDT — Australia/Sydney (UTC+10/11)',value:'Australia/Sydney' },
  ];

  const [activeSection, setActiveSection] = useState('appearance');
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);

  // ── Profile ──
  const [profileName, setProfileName] = useState(user?.name ?? '');
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);

  // ── Password ──
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwShowCurrent, setPwShowCurrent] = useState(false);
  const [pwShowNew, setPwShowNew] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);

  // ── Organization ──
  const [org, setOrg] = useState<Organization | null>(null);
  const [orgName, setOrgName] = useState('');
  const [orgSaved, setOrgSaved] = useState(false);
  const [orgError, setOrgError] = useState('');
  const [orgLoading, setOrgLoading] = useState(false);

  useEffect(() => {
    if (activeSection === 'organization' && !org) {
      orgApi.get().then(o => {
        setOrg(o);
        setOrgName(o.name);
      }).catch(() => {});
    }
  }, [activeSection]);

  async function saveProfile() {
    if (!profileName.trim()) return;
    setProfileLoading(true);
    setProfileError('');
    try {
      const updated = await authApi.updateMe(profileName.trim());
      setUser({ ...user, ...updated });
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 3000);
    } catch (e: any) {
      setProfileError(e?.response?.data?.error ?? 'Failed to update profile');
    } finally {
      setProfileLoading(false);
    }
  }

  async function savePassword() {
    if (!pwCurrent || !pwNew || !pwConfirm) { setPwError('All fields required'); return; }
    if (pwNew !== pwConfirm) { setPwError('New passwords do not match'); return; }
    if (pwNew.length < 10) { setPwError('Password must be at least 10 characters'); return; }
    setPwLoading(true);
    setPwError('');
    try {
      await authApi.changePassword(pwCurrent, pwNew);
      setPwSuccess(true);
      setPwCurrent(''); setPwNew(''); setPwConfirm('');
      setTimeout(() => setPwSuccess(false), 3000);
    } catch (e: any) {
      setPwError(e?.response?.data?.error ?? 'Failed to change password');
    } finally {
      setPwLoading(false);
    }
  }

  async function saveOrg() {
    if (!orgName.trim()) return;
    setOrgLoading(true);
    setOrgError('');
    try {
      const updated = await orgApi.update({ name: orgName.trim() });
      setOrg(updated);
      setOrgSaved(true);
      setTimeout(() => setOrgSaved(false), 3000);
    } catch (e: any) {
      setOrgError(e?.response?.data?.error ?? 'Failed to update organization');
    } finally {
      setOrgLoading(false);
    }
  }

  const canEditOrg = user?.role === 'admin' || user?.role === 'super_admin';

  return (
    <div className="page">
      <div className="ph">
        <div>
          <div style={{ marginBottom: 6 }}>
            <span className="eyebrow">Admin · Workspace preferences</span>
          </div>
          <h1><em>Settings</em>.</h1>
          <p className="lede">Appearance, notifications, security and your data.</p>
        </div>
        <div className="meta hide-sm" style={{ gridColumn: 3 }}>
          <div>Signed in as</div>
          <div><b>{user?.name}</b></div>
          <div>{user?.email}</div>
        </div>
      </div>

      <div className="settings-layout">
        {/* Nav */}
        <div className="settings-nav">
          {SECTIONS.map(({ id, label }, i) => (
            <button
              key={id}
              onClick={() => setActiveSection(id)}
              className={activeSection === id ? 'active-setting' : ''}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                width: '100%', padding: '9px 10px',
                fontSize: 13.5, fontWeight: activeSection === id ? 500 : 400,
                color: activeSection === id ? 'hsl(var(--fg))' : 'hsl(var(--muted-fg))',
                background: 'transparent', border: 0,
                borderLeft: `2px solid ${activeSection === id ? 'hsl(var(--primary))' : 'transparent'}`,
                marginLeft: -2, cursor: 'pointer', transition: 'all 0.12s', textAlign: 'left',
              }}
            >
              <span className="mono faint hide-sm" style={{ fontSize: 10, width: 16 }}>{String(i + 1).padStart(2, '0')}</span>
              {label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div>

          {/* ── Appearance ── */}
          {activeSection === 'appearance' && (
            <div className="section" style={{ paddingTop: 0, borderTop: 'none' }}>
              <div className="ssh" style={{ fontSize: 20 }}>Appearance</div>

              <div className="eyebrow" style={{ marginBottom: 12 }}>Theme</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 200px))', gap: 12, marginBottom: 28 }}>
                {([
                  { value: 'light', label: 'Light', bg: '#F6F5F1' },
                  { value: 'dark',  label: 'Dark',  bg: '#050505' },
                ] as const).map(({ value, label, bg }) => (
                  <button
                    key={value}
                    onClick={() => setTheme(value)}
                    className="panel"
                    style={{
                      padding: 16, textAlign: 'left', cursor: 'pointer',
                      border: theme === value ? '2px solid hsl(var(--primary))' : '1px solid hsl(var(--border))',
                      background: 'hsl(var(--surface))',
                    }}
                  >
                    <div style={{ width: '100%', height: 56, background: bg, marginBottom: 10, border: '1px solid hsl(var(--border))' }} />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
                      {theme === value && <span style={{ width: 8, height: 8, background: 'hsl(var(--primary))', borderRadius: '50%' }} />}
                    </div>
                  </button>
                ))}
              </div>

              <div className="eyebrow" style={{ marginBottom: 12 }}>Display</div>
              {[
                {
                  key: 'compact' as const,
                  label: 'Compact sidebar',
                  desc: 'Show only icons in the sidebar',
                  value: sidebarCollapsed,
                  onChange: (v: boolean) => setSidebarCollapsed(v),
                },
                {
                  key: 'relative' as const,
                  label: 'Relative timestamps',
                  desc: '"5 minutes ago" instead of a date',
                  value: relativeTimestamps,
                  onChange: (v: boolean) => setRelativeTimestamps(v),
                },
                {
                  key: 'animated' as const,
                  label: 'Animated transitions',
                  desc: 'Enable smooth page and widget animations',
                  value: animationsEnabled,
                  onChange: (v: boolean) => setAnimationsEnabled(v),
                },
              ].map(({ key, label, desc, value, onChange }) => (
                <div key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: '1px solid hsl(var(--border) / 0.5)' }}>
                  <div>
                    <p style={{ fontSize: 13 }}>{label}</p>
                    <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>{desc}</p>
                  </div>
                  <Toggle enabled={value} onChange={onChange} />
                </div>
              ))}

              <div className="eyebrow" style={{ marginTop: 28, marginBottom: 12 }}>Time &amp; Date</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: '1px solid hsl(var(--border) / 0.5)' }}>
                <div>
                  <p style={{ fontSize: 13 }}>Timezone</p>
                  <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>
                    Used for data timestamps throughout the platform.{' '}
                    {!timezone && <span>Currently: <b>{Intl.DateTimeFormat().resolvedOptions().timeZone}</b> (browser)</span>}
                  </p>
                </div>
                <div style={{ minWidth: 260 }}>
                  <Select
                    value={timezone}
                    onChange={setTimezone}
                    options={TIMEZONES.map(tz => ({ value: tz.value, label: tz.label }))}
                  />
                </div>
              </div>
            </div>
          )}

          {/* ── Notifications ── */}
          {activeSection === 'notifications' && (
            <div className="section" style={{ paddingTop: 0, borderTop: 'none' }}>
              <div className="ssh" style={{ fontSize: 20 }}>Notifications</div>
              <p className="dim" style={{ fontSize: 13, marginBottom: 20 }}>
                Choose what pops up while Orion is open. Alerts are always listed on the Alerts page.
              </p>
              <div className="eyebrow" style={{ marginBottom: 12 }}>Show a message for</div>
              {([
                { key: 'critical' as const, label: 'Critical alerts',   desc: 'Critical and error alerts'},
                { key: 'offline'  as const, label: 'Device offline',    desc: 'A device stopped reporting'},
                { key: 'rules'    as const, label: 'Other alerts', desc: 'Warnings and information from your rules'},
              ]).map(({ key, label, desc }) => (
                <div key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: '1px solid hsl(var(--border) / 0.5)' }}>
                  <div>
                    <p style={{ fontSize: 13 }}>{label}</p>
                    <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>{desc}</p>
                  </div>
                  <Toggle enabled={notifPrefs[key]} onChange={v => {
                    setNotifPref(key, v);
                    apiClient.patch('/users/me/notifications', { [key]: v }).catch(() => {});
                  }} />
                </div>
              ))}
            </div>
          )}

          {/* ── Security ── */}
          {activeSection === 'security' && (
            <div className="section" style={{ paddingTop: 0, borderTop: 'none' }}>
              <div className="ssh" style={{ fontSize: 20 }}>Security</div>

              {/* Profile name */}
              <div className="eyebrow" style={{ marginBottom: 12 }}>Profile</div>
              <div style={{ maxWidth: 380, marginBottom: 32 }}>
                <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Display name</label>
                <input
                  className="input"
                  value={profileName}
                  onChange={e => setProfileName(e.target.value)}
                  style={{ marginBottom: 12 }}
                />
                {profileError && <p style={{ color: 'hsl(var(--bad))', fontSize: 12, marginBottom: 8 }}>{profileError}</p>}
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <button className="btn btn-primary" onClick={saveProfile} disabled={profileLoading || !profileName.trim()}>
                    {profileLoading ? 'Saving…' : 'Update name'}
                  </button>
                  <SaveBanner saved={profileSaved} />
                </div>
              </div>

              {/* Change password */}
              <div className="eyebrow" style={{ marginBottom: 12 }}>Change password</div>
              <div style={{ maxWidth: 380 }}>
                {[
                  { label: 'Current password', value: pwCurrent, setter: setPwCurrent, show: pwShowCurrent, toggle: () => setPwShowCurrent(s => !s) },
                  { label: 'New password',      value: pwNew,     setter: setPwNew,     show: pwShowNew,    toggle: () => setPwShowNew(s => !s)     },
                  { label: 'Confirm new',       value: pwConfirm, setter: setPwConfirm, show: pwShowNew,    toggle: () => {}                        },
                ].map(({ label, value, setter, show, toggle }) => (
                  <div key={label} style={{ marginBottom: 12 }}>
                    <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>{label}</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        className="input"
                        type={show ? 'text' : 'password'}
                        value={value}
                        onChange={e => setter(e.target.value)}
                        style={{ paddingRight: 36 }}
                      />
                      <button onClick={toggle} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 0, cursor: 'pointer', color: 'hsl(var(--muted-fg))' }}>
                        {show ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                ))}
                {pwError && <p style={{ color: 'hsl(var(--bad))', fontSize: 12, marginBottom: 8 }}>{pwError}</p>}
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <button className="btn btn-primary" onClick={savePassword} disabled={pwLoading}>
                    {pwLoading ? 'Updating…' : 'Change password'}
                  </button>
                  {pwSuccess && <SaveBanner saved />}
                </div>
              </div>

              <Sessions />
            </div>
          )}

          {/* ── Organization ── */}
          {activeSection === 'organization' && (
            <div className="section" style={{ paddingTop: 0, borderTop: 'none' }}>
              <div className="ssh" style={{ fontSize: 20 }}>Organization</div>

              {!canEditOrg && (
                <div style={{ padding: '10px 14px', background: 'hsl(var(--surface-raised))', border: '1px solid hsl(var(--border))', fontSize: 12, color: 'hsl(var(--muted-fg))', marginBottom: 20 }}>
                  You need admin access to edit organization settings.
                </div>
              )}

              <div style={{ maxWidth: 440 }}>
                <div style={{ marginBottom: 16 }}>
                  <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Organization name</label>
                  <input
                    className="input"
                    value={orgName}
                    onChange={e => setOrgName(e.target.value)}
                    disabled={!canEditOrg}
                  />
                </div>
                <div style={{ marginBottom: 16 }}>
                  <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Slug</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input className="input" value={org?.slug ?? ''} readOnly style={{ flex: 1, opacity: 0.6 }} />
                    <span className="dim" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>.orion.vortan.io</span>
                  </div>
                </div>
                <div style={{ marginBottom: 24 }}>
                  <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Plan</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="tag tag-accent" style={{ textTransform: 'capitalize' }}>{org?.plan ?? 'free'}</span>
                    <span className="dim" style={{ fontSize: 12 }}>
                      {org?.plan === 'enterprise' ? 'Unlimited · Dedicated support'
                        : org?.plan === 'pro' ? 'Unlimited devices · Priority support'
                        : 'Up to 5 devices'}
                    </span>
                  </div>
                </div>
                {orgError && <p style={{ color: 'hsl(var(--bad))', fontSize: 12, marginBottom: 8 }}>{orgError}</p>}
                {canEditOrg && (
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <button className="btn btn-primary" onClick={saveOrg} disabled={orgLoading || !orgName.trim()}>
                      {orgLoading ? 'Saving…' : 'Save changes'}
                    </button>
                    <SaveBanner saved={orgSaved} />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Data & Retention ── */}
          {activeSection === 'data' && (
            <div className="section" style={{ paddingTop: 0, borderTop: 'none' }}>
              <div className="ssh" style={{ fontSize: 20 }}>Data</div>
              <p className="dim" style={{ fontSize: 13, marginBottom: 20 }}>Readings are kept until you delete them.</p>

              <div style={{ marginTop: 32 }}>
                <div className="eyebrow" style={{ marginBottom: 12 }}>Export & Delete</div>
                <div className="panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', marginBottom: 8 }}>
                  <div>
                    <p style={{ fontSize: 13, fontWeight: 500 }}>Export devices</p>
                    <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>Download all devices as CSV</p>
                  </div>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => exportFile('devices')}>
                    Download CSV
                  </button>
                </div>
                <div className="panel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', marginBottom: 8 }}>
                  <div>
                    <p style={{ fontSize: 13, fontWeight: 500 }}>Export telemetry</p>
                    <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>Every reading of every device as CSV. For charts, Excel and PDF, open Reports.</p>
                  </div>
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => exportFile('telemetry')}>
                    Download CSV
                  </button>
                </div>
                <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <p style={{ fontSize: 13, fontWeight: 500, color: 'hsl(var(--bad))' }}>Delete organization</p>
                      <p className="dim" style={{ fontSize: 12, marginTop: 2 }}>Permanently removes all devices, telemetry, and users — cannot be undone</p>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <input
                      className="input"
                      style={{ flex: '1 1 180px' }}
                      placeholder={`Type "${org?.name ?? 'org name'}" to confirm`}
                      value={deleteConfirmName}
                      onChange={e => setDeleteConfirmName(e.target.value)}
                    />
                    <input className="input" style={{ flex: '1 1 180px' }} type="password" autoComplete="current-password" placeholder="Your password" value={deletePassword} onChange={e => setDeletePassword(e.target.value)} />
                    <button
                      className="btn btn-danger"
                      style={{ fontSize: 12, whiteSpace: 'nowrap' }}
                      disabled={deleteConfirmName !== org?.name || !deletePassword || deleteLoading}
                      onClick={async () => {
                        setDeleteLoading(true);
                        try {
                          await apiClient.delete('/org', { data: { password: deletePassword } });
                          useAuthStore.getState().logout();
                          navigate('/login');
                        } catch (err) {
                          toast.error(errorMessage(err, 'The organization was not deleted'));
                          setDeleteLoading(false);
                        }
                      }}
                    >
                      {deleteLoading ? <Loader2 size={14} className="animate-spin" /> : 'Delete forever'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
