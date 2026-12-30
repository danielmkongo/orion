import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Upload, Package, CheckCircle2, AlertCircle, Trash2, Archive,
  RotateCcw, Star, AlertTriangle, X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import apiClient, { errorMessage } from '@/api/client';
import { devicesApi } from '@/api/devices';
import { timeAgo } from '@/lib/utils';
import { ConfirmModal } from '@/components/ui/ConfirmModal';

type FirmwareStatus = 'active' | 'deprecated' | 'archived' | 'ready';
type JobStatus = 'in_progress' | 'completed' | 'stopped' | 'pending';

const CATEGORIES = ['tracker', 'environmental', 'industrial', 'energy', 'water', 'gateway', 'research', 'telemetry', 'pump', 'mobile', 'fixed', 'custom'];

interface Firmware {
  _id: string;
  name: string;
  version: string;
  category: string;
  size: string;
  status: FirmwareStatus;
  uploadedAt: string;
  devices: number;
  changelog?: string;
  fileUrl?: string;
}

interface Job {
  _id: string;
  name: string;
  firmwareVersion: string;
  firmwareId: string;
  status: JobStatus;
  progress: number;
  total: number;
  startedAt: string;
}

const STATUS_CFG: Record<FirmwareStatus, { tag: string; label: string }> = {
  active:     { tag: 'tag-online',  label: 'Active'     },
  ready:      { tag: 'tag-info',    label: 'Ready'      },
  deprecated: { tag: 'tag-warn',    label: 'Deprecated' },
  archived:   { tag: 'tag-offline', label: 'Archived'   },
};

const JOB_CFG: Record<JobStatus, { tag: string; color: string; label: string }> = {
  in_progress: { tag: 'tag-warn',   color: 'hsl(var(--warn))',    label: 'Updating' },
  completed:   { tag: 'tag-online', color: 'hsl(var(--good))',    label: 'Completed'   },
  stopped:     { tag: 'tag-offline', color: 'hsl(var(--muted-fg))', label: 'Stopped'    },
  pending:     { tag: 'tag-info',   color: 'hsl(var(--primary))', label: 'Waiting'     },
};

/* ── Upload Modal ──────────────────────────────────────────────────── */
function UploadModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName]       = useState('');
  const [version, setVersion] = useState('');
  const [category, setCat]    = useState('tracker');
  const [file, setFile]       = useState<File | null>(null);
  const [notes, setNotes]     = useState('');

  const uploadMut = useMutation({
    mutationFn: (payload: FormData) => apiClient.post('/firmware', payload, { headers: { 'Content-Type': undefined }, timeout: 300_000 }).then(r => r.data),
    onSuccess: () => {
      toast.success('Firmware uploaded');
      queryClient.invalidateQueries({ queryKey: ['firmware'] });
      onClose();
    },
    onError: err => toast.error(errorMessage(err, 'The firmware could not be uploaded')),
  });

  const submit = () => {
    if (!name.trim() || !version.trim()) { toast.error('Enter a name and a version'); return; }
    if (!file) { toast.error('Choose the firmware file'); return; }
    const fd = new FormData();
    // Text first: the server reads the parts in order.
    for (const [k, v] of Object.entries({ name: name.trim(), version: version.trim(), category, changelog: notes })) fd.append(k, v);
    fd.append('file', file);
    uploadMut.mutate(fd);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)' }} onClick={onClose} />
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}
        className="panel" onClick={e => e.stopPropagation()}
        style={{ position: 'relative', width: '100%', maxWidth: 480, background: 'hsl(var(--surface))', borderTop: '3px solid hsl(var(--primary))' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid hsl(var(--border))' }}>
          <span className="eyebrow" style={{ fontSize: 10 }}>Upload firmware</span>
          <button onClick={onClose} className="btn btn-ghost btn-sm btn-icon"><X size={14} /></button>
        </div>
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Name *</label>
              <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Tracker Firmware" />
            </div>
            <div>
              <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Version *</label>
              <input className="input" value={version} onChange={e => setVersion(e.target.value)} placeholder="2.5.0" />
            </div>
          </div>
          <div>
            <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Built for</label>
            <select className="select" value={category} onChange={e => setCat(e.target.value)}>
              {CATEGORIES.map(c => (
                <option key={c} value={c}>{c.charAt(0).toUpperCase() + c.slice(1)} devices</option>
              ))}
            </select>
          </div>
          <div>
            <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Firmware file *</label>
            <label style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
              gap: 8, border: `2px dashed ${file ? 'hsl(var(--primary) / 0.5)' : 'hsl(var(--border))'}`,
              padding: '24px 16px', cursor: 'pointer',
              background: file ? 'hsl(var(--primary) / 0.04)' : 'transparent',
              transition: 'all 0.15s',
            }}>
              <input type="file" style={{ display: 'none' }} onChange={e => setFile(e.target.files?.[0] ?? null)} accept=".bin,.hex,.elf,.uf2,.img,.fw,.zip,.gz,.tgz" />
              {file ? (
                <>
                  <CheckCircle2 size={18} style={{ color: 'hsl(var(--primary))' }} />
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{file.name}</span>
                  <span className="mono faint" style={{ fontSize: 11 }}>{(file.size / 1024).toFixed(0)} KB</span>
                </>
              ) : (
                <>
                  <Upload size={18} className="faint" />
                  <span className="dim" style={{ fontSize: 13 }}>Click to choose a file</span>
                  <span className="mono faint" style={{ fontSize: 11 }}>.bin, .hex, .elf, .uf2, .img, .fw or a zip, up to 50 MB</span>
                </>
              )}
            </label>
          </div>
          <div>
            <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Changelog / Notes</label>
            <textarea className="textarea" rows={3} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What changed in this release?" />
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '14px 20px', borderTop: '1px solid hsl(var(--border))' }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={submit} disabled={uploadMut.isPending} style={{ gap: 6 }}>
            <Upload size={13} /> {uploadMut.isPending ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

/* ── Deploy Modal ──────────────────────────────────────────────────── */
function DeployModal({ fw, onClose }: { fw: Firmware; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [jobName, setJobName] = useState(`${fw.name} v${fw.version}`);
  const [everyone, setEveryone] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const { data, isLoading } = useQuery({ queryKey: ['devices', 'ota', fw.category], queryFn: () => devicesApi.list({ category: fw.category, limit: 500 } as any) });
  const targets = (data?.devices ?? []) as any[];
  const count = everyone ? targets.length : chosen.length;

  const deployMut = useMutation({
    mutationFn: (body: object) => apiClient.post('/ota-jobs', body).then(r => r.data),
    onSuccess: () => {
      toast.success('Rollout started. Devices update when they next check in.');
      queryClient.invalidateQueries({ queryKey: ['ota-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['firmware'] });
      onClose();
    },
    onError: err => toast.error(errorMessage(err, 'The rollout could not be started')),
  });

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)' }} onClick={onClose} />
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}
        className="panel" onClick={e => e.stopPropagation()}
        style={{ position: 'relative', width: '100%', maxWidth: 400, background: 'hsl(var(--surface))', borderTop: '3px solid hsl(var(--primary))' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid hsl(var(--border))' }}>
          <span className="eyebrow" style={{ fontSize: 10 }}>Deploy firmware</span>
          <button onClick={onClose} className="btn btn-ghost btn-sm btn-icon"><X size={14} /></button>
        </div>
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ fontSize: 13, margin: 0 }}>{fw.name} <strong>v{fw.version}</strong> <span className="dim">for {fw.category} devices only</span></p>
          <div className="seg" role="group" aria-label="Which devices">
            <button type="button" className={!everyone ? 'on' : ''} aria-pressed={!everyone} onClick={() => setEveryone(false)}>Try on a few first</button>
            <button type="button" className={everyone ? 'on' : ''} aria-pressed={everyone} onClick={() => setEveryone(true)}>All {targets.length}</button>
          </div>
          {isLoading ? <div className="skeleton" style={{ height: 80 }} />
            : !targets.length ? <p className="dim" style={{ fontSize: 13, margin: 0 }}>You have no {fw.category} devices, so there is nothing to update.</p>
            : !everyone && (
              <div className="panel" style={{ maxHeight: 200, overflowY: 'auto' }}>
                {targets.map(d => (
                  <label key={d._id} style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '8px 12px', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={chosen.includes(d._id)} style={{ accentColor: 'hsl(var(--primary))' }}
                      onChange={e => setChosen(ids => (e.target.checked ? [...ids, d._id] : ids.filter(x => x !== d._id)))} />
                    <span style={{ flex: 1, minWidth: 0 }}>{d.name}</span>
                    <span className="mono faint" style={{ fontSize: 11 }}>{d.firmwareVersion ? `v${String(d.firmwareVersion).replace(/^v/i, '')}` : 'version unknown'}</span>
                    <span className={`dot dot-${d.status}`} title={d.status} />
                  </label>
                ))}
              </div>
            )}
          <div>
            <label className="eyebrow" style={{ fontSize: 9, display: 'block', marginBottom: 6 }}>Name of this rollout</label>
            <input className="input" value={jobName} onChange={e => setJobName(e.target.value)} />
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '14px 20px', borderTop: '1px solid hsl(var(--border))' }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={deployMut.isPending || !count}
            onClick={() => deployMut.mutate({ name: jobName, firmwareId: fw._id, deviceIds: everyone ? [] : chosen })}
          >
            {deployMut.isPending ? 'Starting…' : count ? `Update ${count} device${count === 1 ? '' : 's'}` : 'Choose devices'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

/* ── Firmware table row ────────────────────────────────────────────── */
function FirmwareRow({
  fw, onStatusChange, onDelete, onDeploy,
}: {
  fw: Firmware;
  onStatusChange: (id: string, s: FirmwareStatus) => void;
  onDelete: (fw: Firmware) => void;
  onDeploy: (fw: Firmware) => void;
}) {
  const cfg = STATUS_CFG[fw.status] ?? STATUS_CFG.ready;
  return (
    <tr>
      <td>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Package size={13} style={{ color: 'hsl(var(--primary))', flexShrink: 0 }} />
          <div>
            <div style={{ fontSize: 13, fontWeight: 500 }}>{fw.name}</div>
            {fw.changelog && <div className="dim" style={{ fontSize: 11, marginTop: 1 }}>{fw.changelog}</div>}
          </div>
        </div>
      </td>
      <td><code className="acc mono" style={{ fontSize: 12 }}>v{fw.version}</code></td>
      <td className="mono faint" style={{ fontSize: 11.5 }}>{fw.category}</td>
      <td className="mono faint" style={{ fontSize: 11.5 }}>{fw.size}</td>
      <td className="mono faint" style={{ fontSize: 11.5 }}>{fw.devices}</td>
      <td><span className={`tag ${cfg.tag}`}>{cfg.label}</span></td>
      <td className="mono faint" style={{ fontSize: 11.5 }}>{fw.uploadedAt?.split('T')[0] ?? '—'}</td>
      <td>
        <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
          {fw.status !== 'archived' && fw.status !== 'deprecated' && fw.fileUrl && (
            <button onClick={() => onDeploy(fw)} className="btn btn-ghost btn-sm" style={{ fontSize: 11, gap: 4 }}>
              <Upload size={11} /> Deploy
            </button>
          )}
          {fw.status === 'active' && (
            <button onClick={() => onStatusChange(fw._id, 'deprecated')} className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} title="Stop offering this version">
              <AlertTriangle size={11} />
            </button>
          )}
          {fw.status === 'deprecated' && (
            <button onClick={() => onStatusChange(fw._id, 'ready')} className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} title="Restore">
              <Star size={11} />
            </button>
          )}
          {fw.status !== 'archived' && (
            <button onClick={() => onStatusChange(fw._id, 'archived')} className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} title="Archive">
              <Archive size={11} />
            </button>
          )}
          {fw.status === 'archived' && (
            <button onClick={() => onStatusChange(fw._id, 'ready')} className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} title="Restore">
              <RotateCcw size={11} />
            </button>
          )}
          <button onClick={() => onDelete(fw)} className="btn btn-ghost btn-sm btn-icon" style={{ color: 'hsl(var(--bad))' }}>
            <Trash2 size={11} />
          </button>
        </div>
      </td>
    </tr>
  );
}

/* ── Main Page ─────────────────────────────────────────────────────── */
export function OtaPage() {
  const queryClient = useQueryClient();
  const [showUpload, setShowUpload]     = useState(false);
  const [deployTarget, setDeployTarget] = useState<Firmware | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Firmware | null>(null);
  const [filter, setFilter]             = useState<FirmwareStatus | 'all'>('all');

  const { data: fwData, isLoading: fwLoading } = useQuery({
    queryKey: ['firmware', filter],
    queryFn: () => apiClient.get('/firmware', { params: filter !== 'all' ? { status: filter } : {} }).then(r => r.data),
    refetchInterval: 30_000,
  });

  const { data: jobsData, isLoading: jobsLoading } = useQuery({
    queryKey: ['ota-jobs'],
    queryFn: () => apiClient.get('/ota-jobs').then(r => r.data),
    refetchInterval: 15_000,
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: FirmwareStatus }) =>
      apiClient.patch(`/firmware/${id}`, { status }),
    onSuccess: (_, { status }) => {
      toast.success(status === 'archived' ? 'Archived' : status === 'deprecated' ? 'Marked deprecated' : 'Status updated');
      queryClient.invalidateQueries({ queryKey: ['firmware'] });
      queryClient.invalidateQueries({ queryKey: ['ota-jobs'] });
    },
    onError: err => toast.error(errorMessage(err, 'The version could not be changed')),
  });

  const stopMut = useMutation({
    mutationFn: (id: string) => apiClient.post(`/ota-jobs/${id}/stop`, {}),
    onSuccess: () => { toast.success('Rollout stopped'); queryClient.invalidateQueries({ queryKey: ['ota-jobs'] }); queryClient.invalidateQueries({ queryKey: ['firmware'] }); },
    onError: err => toast.error(errorMessage(err, 'The rollout could not be stopped')),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/firmware/${id}`),
    onSuccess: () => { toast.success('Deleted'); queryClient.invalidateQueries({ queryKey: ['firmware'] }); setDeleteTarget(null); },
    onError: () => toast.error('Failed to delete firmware'),
  });

  const firmware: Firmware[] = fwData?.data ?? [];
  const jobs: Job[]          = jobsData?.data ?? [];

  const activeCount     = firmware.filter(f => f.status === 'active').length;
  const inProgressCount = jobs.filter(j => j.status === 'in_progress' || j.status === 'pending').length;
  const completedCount  = jobs.filter(j => j.status === 'completed').length;

  return (
    <div className="page">
      {/* ── Page header ── */}
      <div className="ph">
        <div>
          <div style={{ marginBottom: 6 }}><span className="eyebrow">Maintain · Firmware management</span></div>
          <h1>OTA <em>Updates</em>.</h1>
          <p className="lede">Send new firmware to a few devices, check that they are well, then send it to the rest.</p>
        </div>
        <div style={{ gridColumn: 3, display: 'flex', alignItems: 'flex-end', gap: 8, paddingBottom: 20 }}>
          <button className="btn btn-primary btn-sm" style={{ gap: 6 }} onClick={() => setShowUpload(true)}>
            <Upload size={13} /> Upload firmware
          </button>
        </div>
      </div>

      {/* ── KPI ticker ── */}
      <div className="ticker">
        {[
          { v: firmware.length,  l: 'Total versions',   c: undefined },
          { v: activeCount,      l: 'Being offered',  c: 'hsl(var(--good))' },
          { v: inProgressCount,  l: 'Rollouts under way', c: 'hsl(var(--warn))' },
          { v: completedCount,   l: 'Rollouts finished',   c: 'hsl(var(--primary))' },
        ].map(({ v, l, c }) => (
          <div key={l}>
            <div className="eyebrow" style={{ marginBottom: 8 }}>{l}</div>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 40, lineHeight: 1, letterSpacing: '-.03em', color: c }}>{v}</div>
          </div>
        ))}
      </div>

      {/* ── Section I: Firmware Library ── */}
      <div className="section" style={{ alignItems: 'start' }}>
        <div>
          <div className="ssh">Firmware<br />Library</div>
          <p className="dim" style={{ fontSize: 13, marginTop: 8, maxWidth: '22ch' }}>
            {firmware.length} version{firmware.length !== 1 ? 's' : ''} shown.
          </p>
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="seg" style={{ marginBottom: 12 }}>
            {(['all', 'active', 'ready', 'deprecated', 'archived'] as const).map(f => (
              <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
              </button>
            ))}
          </div>
          <div className="panel table-responsive" style={{ overflow: 'auto' }}>
          {fwLoading ? (
            <div className="skeleton" style={{ height: 200 }} />
          ) : firmware.length === 0 ? (
            <div style={{ padding: '48px 16px', textAlign: 'center' }}>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: 22, marginBottom: 8 }}>
                No <em style={{ color: 'hsl(var(--primary))' }}>firmware</em> here
              </div>
              <p className="dim" style={{ fontSize: 13 }}>Try a different filter or upload a new version.</p>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Firmware</th>
                  <th>Version</th>
                  <th className="hide-sm">Built for</th>
                  <th className="hide-sm">Size</th>
                  <th className="hide-sm">Running it</th>
                  <th>Status</th>
                  <th className="hide-sm">Uploaded</th>
                  <th style={{ width: 140 }} />
                </tr>
              </thead>
              <tbody>
                  {firmware.map(fw => (
                    <FirmwareRow
                      key={fw._id} fw={fw}
                      onStatusChange={(id, s) => statusMut.mutate({ id, status: s })}
                      onDelete={setDeleteTarget}
                      onDeploy={setDeployTarget}
                    />
                  ))}
              </tbody>
            </table>
          )}
          </div>
        </div>
      </div>

      {/* ── Section II: Update Jobs ── */}
      <div className="section">
        <div>
          <div className="ssh">Rollouts</div>
          <p className="dim" style={{ fontSize: 13, marginTop: 8, maxWidth: '22ch' }}>
            Counted from the version each device reports.
          </p>
        </div>
        <div>
          {jobsLoading ? (
            <div className="skeleton" style={{ height: 200 }} />
          ) : jobs.length === 0 ? (
            <div className="panel" style={{ padding: '48px 16px', textAlign: 'center' }}>
              <p className="dim" style={{ fontSize: 13 }}>No rollouts yet. Deploy a version to start one.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {jobs.map(job => {
                const cfg = JOB_CFG[job.status] ?? JOB_CFG.pending;
                const pct = job.total ? Math.round((job.progress / job.total) * 100) : 0;
                return (
                  <div key={job._id} className="panel" style={{ padding: '16px 20px' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 500, marginBottom: 2 }}>{job.name}</div>
                        <div className="mono faint" style={{ fontSize: 11 }}>
                          v{job.firmwareVersion}, started {timeAgo(job.startedAt)}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {(job.status === 'pending' || job.status === 'in_progress') && (
                          <button className="btn btn-ghost btn-sm" disabled={stopMut.isPending} onClick={() => stopMut.mutate(job._id)}>Stop</button>
                        )}
                        <span className={`tag ${cfg.tag}`}>{cfg.label}</span>
                      </div>
                    </div>
                    <div style={{ height: 3, background: 'hsl(var(--border))', overflow: 'hidden' }}>
                      <motion.div
                        initial={{ width: 0 }} animate={{ width: `${pct}%` }}
                        transition={{ duration: 0.6, ease: 'easeOut' }}
                        style={{ height: '100%', background: cfg.color }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                      <span className="mono faint" style={{ fontSize: 11 }}>{job.progress} of {job.total} device{job.total === 1 ? '' : 's'} updated</span>
                      <span className="mono faint" style={{ fontSize: 11 }}>{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── Modals ── */}
      <AnimatePresence>
        {showUpload && <UploadModal onClose={() => setShowUpload(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {deployTarget && <DeployModal fw={deployTarget} onClose={() => setDeployTarget(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {deleteTarget && (
          <ConfirmModal
            title="Delete firmware"
            message={`Delete ${deleteTarget.name} v${deleteTarget.version}? This cannot be undone.`}
            confirmLabel="Delete"
            danger
            onConfirm={() => deleteMut.mutate(deleteTarget._id)}
            onCancel={() => setDeleteTarget(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
