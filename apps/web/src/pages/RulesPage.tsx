import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { mainFirst } from '@/lib/fields';
import { OrionMap } from '@/components/map';
import { geofenceApi } from '@/api/geofence';
import { formatDistance } from '@/lib/geo';
import apiClient, { errorMessage } from '@/api/client';
import { devicesApi } from '@/api/devices';
import { timeAgo } from '@/lib/utils';
import { readPayload } from '@/lib/commands';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import {
  Zap, Plus, Pencil, Trash2, Bell, Terminal, Globe,
  Mail, MessageSquare, X, Check, ChevronLeft, ChevronRight,
  Loader2, AlertCircle, Cpu, Activity,
  Circle, Pentagon, Radio,
} from 'lucide-react';
import toast from 'react-hot-toast';


/* ── Operator display ─────────────────────────────────── */
const OPERATORS = [
  { value: 'gt',       symbol: '>',          label: 'greater than'     },
  { value: 'gte',      symbol: '≥',          label: 'greater or equal' },
  { value: 'lt',       symbol: '<',          label: 'less than'        },
  { value: 'lte',      symbol: '≤',          label: 'less or equal'    },
  { value: 'eq',       symbol: '=',          label: 'equals'           },
  { value: 'neq',      symbol: '≠',          label: 'not equal to'     },
  { value: 'contains', symbol: '∋',          label: 'contains'         },
];

const TRIGGER_TYPES = [
  { value: 'telemetry',      Icon: Activity,       label: 'Telemetry',      desc: 'Fires when data matches a condition' },
  { value: 'device_status',  Icon: Cpu,            label: 'Device Status',  desc: 'Fires on device online / offline'    },
  { value: 'location',       Icon: AlertCircle,    label: 'Location',       desc: 'Fires on geo-fence events'           },
];

const ACTION_TYPES = [
  { value: 'alert',        Icon: AlertCircle,   label: 'Alert',        desc: 'Create an in-platform alert'  },
  { value: 'email',        Icon: Mail,          label: 'Email',        desc: 'Send an email notification'   },
  { value: 'sms',          Icon: MessageSquare, label: 'SMS',          desc: 'Send a text message'          },
  { value: 'command',       Icon: Terminal,      label: 'Command',      desc: 'Execute a device command'     },
  { value: 'webhook',       Icon: Globe,         label: 'Webhook',      desc: 'POST to an external URL'      },
  { value: 'mqtt_publish',  Icon: Radio,         label: 'MQTT Publish', desc: 'Publish to an MQTT topic'     },
];

const PRIORITY_OPTIONS = ['low', 'medium', 'high', 'critical'] as const;
type Priority = typeof PRIORITY_OPTIONS[number];
const PRIORITY_BADGE: Record<Priority, string> = {
  low: 'badge-offline', medium: 'badge-info', high: 'badge-warning', critical: 'badge-error',
};

/* ── Location zone types ──────────────────────────────── */
interface LocationZone {
  type: 'circle' | 'polygon';
  center?: { lat: number; lng: number };
  radius?: number;
  coordinates?: { lat: number; lng: number }[];
}

type ZoneEvent = 'enter' | 'exit' | 'both';

/* ── Zone picker ──────────────────────────────────────── */
const ZONE_EVENTS: Array<[ZoneEvent, string]> = [['enter', 'enters'], ['exit', 'leaves'], ['both', 'enters or leaves']];

function RuleLocationMap({ zone, event, onChange }: {
  zone: LocationZone | null;
  event: ZoneEvent;
  onChange: (z: LocationZone | null, ev: ZoneEvent) => void;
}) {
  const [draw, setDraw] = useState<'circle' | 'polygon' | null>(null);
  const { data: saved = [] } = useQuery({ queryKey: ['geofences'], queryFn: () => geofenceApi.list(), staleTime: 60_000 });
  const zones = useMemo(() => (zone ? [{ ...zone, id: 'zone' }] : []), [zone]);
  const [focus, setFocus] = useState(0);
  const start = (type: 'circle' | 'polygon') => { onChange(null, event); setDraw(type); };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" onClick={() => start('circle')} className={`btn btn-sm ${draw === 'circle' ? 'btn-on' : ''}`}><Circle size={12} /> Draw a circle</button>
        <button type="button" onClick={() => start('polygon')} className={`btn btn-sm ${draw === 'polygon' ? 'btn-on' : ''}`}><Pentagon size={12} /> Draw a shape</button>
        {saved.length > 0 && (
          <select className="select" style={{ width: 'auto', height: 30, fontSize: 12 }} value="" aria-label="Use a saved zone"
            onChange={e => {
              const g = saved.find(x => x._id === e.target.value);
              if (g) { setDraw(null); onChange({ type: g.type, center: g.center, radius: g.radius, coordinates: g.coordinates }, event); setFocus(n => n + 1); }
            }}>
            <option value="">Use a saved zone…</option>
            {saved.map(g => <option key={g._id} value={g._id}>{g.name}</option>)}
          </select>
        )}
      </div>
      <OrionMap zones={zones} draw={draw} search switcher style={{ height: 300, border: '1px solid hsl(var(--border))' }}
        focus={focus && zone ? { key: String(focus), zone } : null}
        onDraw={z => { setDraw(null); onChange(z, event); }} onDrawCancel={() => setDraw(null)} />
      {zone?.type === 'circle' && (
        <label className="flex items-center gap-3 text-[13px]">
          Radius
          <input type="range" min={50} max={50000} step={50} value={zone.radius ?? 500} className="flex-1" style={{ accentColor: 'hsl(var(--primary))' }}
            onChange={e => onChange({ ...zone, radius: Number(e.target.value) }, event)} />
          <span className="num" style={{ width: 64, textAlign: 'right' }}>{formatDistance(zone.radius ?? 500)}</span>
        </label>
      )}
      <div className="flex items-center gap-2 flex-wrap text-[13px]">
        <span>Act when a device</span>
        <div className="seg">
          {ZONE_EVENTS.map(([id, text]) => <button key={id} type="button" className={event === id ? 'on' : ''} onClick={() => onChange(zone, id)}>{text}</button>)}
        </div>
        <span>this zone</span>
      </div>
    </div>
  );
}

const ZONE_TEXT: Record<string, string> = { in_zone: 'enters a zone', out_zone: 'leaves a zone', zone_change: 'enters or leaves a zone' };

/* ── Rule card ────────────────────────────────────────── */
function RuleCard({ rule, onToggle, onEdit, onDelete }: {
  rule: any;
  onEdit: () => void;
  onToggle: (id: string) => void;
  onDelete: () => void;
}) {
  const actionIcon = ACTION_TYPES.find(a => a.value === rule.actions?.[0]?.type)?.Icon ?? Bell;
  const ActionIcon = actionIcon;

  return (
    <div
      className="panel"
      style={{
        padding: '16px 20px',
        borderBottom: '1px solid hsl(var(--border))',
        opacity: rule.isEnabled ? 1 : 0.55,
        transition: 'opacity 0.15s',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 500 }}>{rule.name}</span>
            <span className={`tag ${PRIORITY_BADGE[rule.priority as Priority] ?? 'tag-offline'}`} style={{ textTransform: 'capitalize' }}>{rule.priority}</span>
            {!rule.isEnabled && <span className="tag tag-offline">disabled</span>}
          </div>
          {rule.description && (
            <p className="dim" style={{ fontSize: 12, marginBottom: 8 }}>{rule.description}</p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {rule.conditions?.map((cond: any, ci: number) => {
              const op = OPERATORS.find(o => o.value === cond.operator);
              return (
                <Fragment key={ci}>{ci > 0 && <span className="dim" style={{ fontSize: 11 }}>{rule.conditionLogic === 'or' ? 'or' : 'and'}</span>}
                <span className="mono" style={{ fontSize: 11, padding: '3px 8px', border: '1px solid hsl(var(--border))', background: 'hsl(var(--surface-raised))' }}>
                  {ZONE_TEXT[cond.operator] ?? <>{cond.field} <span className="acc">{op?.symbol ?? cond.operator}</span> {String(cond.value)}</>}
                </span></Fragment>
              );
            })}
            {rule.conditions?.length > 0 && <span className="mono faint" style={{ fontSize: 11 }}>→</span>}
            {rule.actions?.map((action: any, ai: number) => (
              <span key={ai} className="tag tag-accent" style={{ gap: 4 }}>
                <ActionIcon size={9} /> {action.type}
              </span>
            ))}
          </div>
          <p className="mono faint" style={{ fontSize: 10.5, marginTop: 8 }}>
            {rule.fireCount > 0 ? `Fired ${rule.fireCount}×` : 'Never fired'}
            {rule.lastFiredAt ? `, last ${timeAgo(rule.lastFiredAt)}` : ''}
          </p>
          {rule.lastError && <p role="alert" style={{ fontSize: 12, margin: '6px 0 0', color: 'hsl(var(--bad))' }}>The last action did not go out. {rule.lastError}</p>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <label className="switch" title={rule.isEnabled ? 'Disable' : 'Enable'}>
            <input type="checkbox" checked={rule.isEnabled} onChange={() => onToggle(rule._id)} />
            <span />
          </label>
          <button
            onClick={onEdit} aria-label={`Edit ${rule.name}`} title="Edit"
            className="btn btn-ghost btn-sm btn-icon"
            style={{ color: 'hsl(var(--muted-fg))' }}
          >
            <Pencil size={13} />
          </button>
          <button
            onClick={onDelete} aria-label={`Delete ${rule.name}`} title="Delete"
            className="btn btn-ghost btn-sm btn-icon"
            style={{ color: 'hsl(var(--muted-fg))' }}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Step indicator ───────────────────────────────────── */
function Steps({ current }: { current: number }) {
  const STEPS = ['Trigger', 'Condition', 'Action', 'Review'];
  return (
    <div className="flex items-center gap-0 mb-8">
      {STEPS.map((label, i) => {
        const n = i + 1;
        return (
          <div key={n} className="flex items-center flex-1">
            <div className="flex flex-col items-center gap-1 flex-shrink-0">
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[12px] font-semibold transition-all ${
                current > n ? 'bg-primary text-white'
                : current === n ? 'bg-primary text-white ring-4 ring-primary/15'
                : 'bg-muted text-muted-foreground border border-border'
              }`}>
                {current > n ? <Check size={12} strokeWidth={3} /> : n}
              </div>
              <span className={`text-[11px] whitespace-nowrap font-medium ${current >= n ? 'text-foreground' : 'text-muted-foreground'}`}>
                {label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={`flex-1 h-px mx-2 mb-4 transition-colors ${current > n ? 'bg-primary' : 'bg-border'}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ── Rule modal ───────────────────────────────────────── */
/** Waiting time before the same device can set the rule off again, in seconds. */
const QUIET = [[0, 'No wait: every reading'], [60, '1 minute'], [300, '5 minutes'], [1800, '30 minutes'], [3600, '1 hour'], [21600, '6 hours'], [86400, '1 day']] as const;
const EVENT_OF: Record<string, ZoneEvent> = { in_zone: 'enter', out_zone: 'exit', zone_change: 'both' };
const text = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function zoneOf(rule: any): LocationZone | null {
  const v = rule?.conditions?.[0]?.value;
  try { return typeof v === 'string' ? JSON.parse(v) : v ?? null; } catch { return null; }
}

/** Creates a rule, or changes an existing one. */
function RuleModal({ rule, onClose }: { rule?: any; onClose: () => void }) {
  const action = rule?.actions?.[0];
  const old = action?.config ?? {};
  const queryClient = useQueryClient();
  const [step, setStep] = useState(1);

  // Step 1 — Trigger
  const [triggerType, setTriggerType] = useState<string>(rule?.triggerType ?? 'telemetry');
  const [deviceScope, setDeviceScope] = useState(rule?.deviceIds?.length ? 'specific' : 'all');
  const [scopeIds, setScopeIds] = useState<string[]>((rule?.deviceIds ?? []).map(String));

  // Step 2 — Conditions
  const [conditions, setConditions] = useState<Array<{ field: string; operator: string; value: string }>>(
    rule?.triggerType === 'telemetry' && rule.conditions?.length
      ? rule.conditions.map((c: any) => ({ field: c.field ?? '', operator: c.operator ?? 'gt', value: text(c.value) }))
      : [{ field: '', operator: 'gt', value: '' }],
  );
  const [logic, setLogic] = useState<'and' | 'or'>(rule?.conditionLogic ?? 'and');
  const [statusValue, setStatusValue] = useState<'offline' | 'online'>(rule?.triggerType === 'device_status' && rule.conditions?.[0]?.value === 'online' ? 'online' : 'offline');
  const [locationCond, setLocationCond] = useState<{ zone: LocationZone | null; event: ZoneEvent }>({
    zone: rule?.triggerType === 'location' ? zoneOf(rule) : null, event: EVENT_OF[rule?.conditions?.[0]?.operator] ?? 'enter',
  });

  // Step 3 — Action
  const [actionType, setActionType] = useState<string>(action?.type ?? 'alert');
  const [actionConfig, setActionConfig] = useState<Record<string, string>>({
    severity: old.severity ?? 'warning', title: text(old.title), message: action?.type === 'alert' || action?.type === 'notification' ? text(old.message) : '',
    email: action?.type === 'email' ? text(old.to) : '', subject: text(old.subject), body: action?.type === 'email' ? text(old.body) : '',
    phone: action?.type === 'sms' ? text(old.to ?? old.phone) : '', smsMessage: action?.type === 'sms' ? text(old.message ?? old.body) : '',
    mqttTopic: text(old.topic), mqttPayload: action?.type === 'mqtt_publish' ? text(old.payload) : '',
    commandDeviceId: text(old.deviceId), commandName: action?.type === 'command' ? text(old.name) : '', commandPayload: action?.type === 'command' ? text(old.payload) || '{}' : '{}',
    webhookUrl: text(old.url), webhookMethod: old.method ?? 'POST', webhookBody: action?.type === 'webhook' ? text(old.body) : '',
  });

  // Step 4 — Settings
  const [ruleName, setRuleName] = useState<string>(rule?.name ?? '');
  const [description, setDescription] = useState<string>(rule?.description ?? '');
  const [priority, setPriority] = useState<Priority>(rule?.priority ?? 'medium');
  const [quiet, setQuiet] = useState<number>(rule?.cooldownSeconds ?? 300);

  const [loading, setLoading] = useState(false);

  const { data: devicesData } = useQuery({
    queryKey: ['devices', 'rules-page'],
    queryFn: () => devicesApi.list({ limit: 500 }),
  });
  const devices = devicesData?.devices ?? [];

  const updCond = (i: number, patch: Partial<typeof conditions[0]>) =>
    setConditions(prev => prev.map((c, idx) => idx === i ? { ...c, ...patch } : c));

  const addCond = () => setConditions(prev => [...prev, { field: '', operator: 'gt', value: '' }]);
  const removeCond = (i: number) => setConditions(prev => prev.filter((_, idx) => idx !== i));

  const updAction = (k: string, v: string) => setActionConfig(prev => ({ ...prev, [k]: v }));

  const buildPayload = () => {
    const builtConditions = triggerType === 'location'
      ? (locationCond.zone ? [{
          field: 'location',
          operator: { enter: 'in_zone', exit: 'out_zone', both: 'zone_change' }[locationCond.event],
          value: JSON.stringify(locationCond.zone),
        }] : [])
      : triggerType === 'device_status'
      ? [{ field: 'status', operator: 'eq', value: statusValue }]
      : conditions.filter(c => c.field.trim()).map(c => ({
          field: c.field.trim(), operator: c.operator,
          value: c.value.trim() !== '' && Number.isFinite(Number(c.value)) ? Number(c.value) : c.value,
        }));

    return {
      name: ruleName,
      description,
      triggerType,
      priority,
      conditions: builtConditions,
      conditionLogic: logic,
      deviceIds: deviceScope === 'specific' ? scopeIds : [],
      cooldownSeconds: quiet,
      // The form shows one action. Any others the rule already has are kept as they are.
      actions: [buildAction(), ...(rule?.actions ?? []).slice(1)],
      ...(rule ? {} : { isEnabled: true }),
    };
  };

  const buildAction = () => {
    switch (actionType) {
      case 'alert':  return { type: 'alert',  config: { severity: actionConfig.severity, title: actionConfig.title, message: actionConfig.message } };
      case 'email':  return { type: 'email',  config: { to: actionConfig.email, subject: actionConfig.subject, body: actionConfig.body } };
      case 'sms':    return { type: 'sms',    config: { to: actionConfig.phone, message: actionConfig.smsMessage } };
      case 'command':return { type: 'command',config: { deviceId: actionConfig.commandDeviceId, name: actionConfig.commandName, payload: actionConfig.commandPayload } };
      case 'webhook':      return { type: 'webhook',      config: { url: actionConfig.webhookUrl, method: actionConfig.webhookMethod, body: actionConfig.webhookBody } };
      case 'mqtt_publish': return { type: 'mqtt_publish', config: { topic: actionConfig.mqttTopic, payload: actionConfig.mqttPayload } };
      default:             return { type: actionType, config: { severity: actionConfig.severity, title: actionConfig.title } };
    }
  };

  /** What is missing on a step, so the reader finds out there and not at the end. */
  const missing = (n: number): string => {
    if (n === 1 && deviceScope === 'specific' && !scopeIds.length) return 'Choose at least one device';
    if (n === 2 && triggerType === 'location' && !locationCond.zone) return 'Draw a zone on the map';
    if (n === 2 && triggerType === 'telemetry' && !conditions.every(c => c.field.trim() && c.value.trim())) return 'Fill in the field and value of every condition';
    if (n === 3) {
      if (actionType === 'email' && !actionConfig.email.trim()) return 'Enter an email address';
      if (actionType === 'sms' && !actionConfig.phone.trim()) return 'Enter a phone number';
      if (actionType === 'webhook' && !/^https:\/\//.test(actionConfig.webhookUrl)) return 'Enter a web address starting with https://';
      if (actionType === 'command' && !actionConfig.commandName.trim()) return 'Enter the command to send';
      if (actionType === 'command') { try { readPayload(actionConfig.commandPayload); } catch { return 'The command payload is not valid JSON'; } }
      if (actionType === 'mqtt_publish' && !actionConfig.mqttTopic.trim()) return 'Enter an MQTT topic';
    }
    return '';
  };
  const next = () => { const problem = missing(step); if (problem) toast.error(problem); else setStep(s => s + 1); };

  const scoped = deviceScope === 'specific' ? devices.filter((d: any) => scopeIds.includes(d._id)) : devices;
  const knownFields = [...new Set(scoped.flatMap((d: any) => mainFirst((d.meta?.dataSchema?.fields ?? []).map((f: any) => f.key as string).filter(Boolean), d.meta?.dataSchema?.fields)))];

  const handleSubmit = async () => {
    if (!ruleName.trim()) { toast.error('Enter a rule name'); return; }
    setLoading(true);
    try {
      if (rule) await apiClient.patch(`/rules/${rule._id}`, buildPayload());
      else await apiClient.post('/rules', buildPayload());
      toast.success(rule ? 'Rule saved' : 'Rule created');
      queryClient.invalidateQueries({ queryKey: ['rules'] });
      onClose();
    } catch (err) { toast.error(errorMessage(err, 'The rule could not be saved')); }
    finally { setLoading(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="absolute inset-0 bg-foreground/30 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 12 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="relative bg-background rounded-2xl border border-border shadow-2xl w-full max-w-2xl max-h-[88vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border flex-shrink-0 bg-surface/60">
          <div>
            <h2 className="text-[16px] font-semibold text-foreground">{rule ? 'Edit rule' : 'New rule'}</h2>
            <p className="text-[12px] text-muted-foreground mt-0.5">
              {step === 1 ? 'Choose what triggers this rule' :
               step === 2 ? 'Define the conditions that must be met' :
               step === 3 ? 'Configure the action to take' :
               'Name your rule and review'}
            </p>
          </div>
          <button onClick={onClose} className="btn btn-ghost btn-sm !px-0 w-8 h-8">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          <Steps current={step} />

          {/* ── Step 1: Trigger ── */}
          {step === 1 && (
            <motion.div key="s1" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
              <p className="text-[13px] font-medium text-foreground">What should trigger this rule?</p>
              <div className="grid grid-cols-2 gap-3">
                {TRIGGER_TYPES.map(({ value, Icon, label, desc }) => (
                  <button
                    key={value} type="button" onClick={() => setTriggerType(value)}
                    className={`flex items-start gap-3 p-4 rounded-xl border text-left transition-all ${
                      triggerType === value
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-border-strong bg-surface'
                    }`}
                  >
                    <div className={`p-2 rounded-lg flex-shrink-0 ${triggerType === value ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                      <Icon size={15} />
                    </div>
                    <div>
                      <p className={`text-[13px] font-semibold ${triggerType === value ? 'text-primary' : 'text-foreground'}`}>{label}</p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">{desc}</p>
                    </div>
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-[13px] font-medium text-foreground mb-2">Device Scope</label>
                <div className="flex gap-2 mb-3">
                  {[{v:'all',l:'All devices'},{v:'specific',l:'Chosen devices'}].map(({v,l}) => (
                    <button
                      key={v} type="button" onClick={() => setDeviceScope(v)}
                      className={`flex-1 py-2 rounded-xl border text-[12px] font-medium transition-all ${
                        deviceScope === v
                          ? 'border-primary bg-primary/5 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                {deviceScope === 'specific' && (
                  <div className="panel" style={{ maxHeight: 180, overflowY: 'auto' }}>
                    {devices.map((d: any) => (
                      <label key={d._id} className="flex items-center gap-2 text-[13px]" style={{ padding: '7px 12px', cursor: 'pointer' }}>
                        <input type="checkbox" checked={scopeIds.includes(d._id)} style={{ accentColor: 'hsl(var(--primary))' }}
                          onChange={e => setScopeIds(ids => (e.target.checked ? [...ids, d._id] : ids.filter(x => x !== d._id)))} />
                        {d.name}
                      </label>
                    ))}
                    {!devices.length && <p className="dim" style={{ padding: 12, fontSize: 13 }}>No devices yet.</p>}
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {/* ── Step 2: Conditions ── */}
          {step === 2 && triggerType === 'location' && (
            <motion.div key="s2-loc" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
              <p className="text-[13px] font-medium text-foreground">Define the geographic zone:</p>
              <RuleLocationMap
                zone={locationCond.zone}
                event={locationCond.event}
                onChange={(z, ev) => setLocationCond({ zone: z, event: ev })}
              />
              {!locationCond.zone && (
                <div className="bg-amber-500/8 border border-amber-500/20 rounded-xl p-3">
                  <p className="text-[11px] text-amber-400">
                    Draw a circle or polygon on the map to define the geofence boundary.
                  </p>
                </div>
              )}
            </motion.div>
          )}

          {step === 2 && triggerType === 'device_status' && (
            <div className="space-y-4">
              <p className="text-[13px] font-medium text-foreground">Act when a device:</p>
              <div className="seg">
                <button type="button" className={statusValue === 'offline' ? 'on' : ''} onClick={() => setStatusValue('offline')}>goes offline</button>
                <button type="button" className={statusValue === 'online' ? 'on' : ''} onClick={() => setStatusValue('online')}>comes online</button>
              </div>
            </div>
          )}

          {step === 2 && triggerType === 'telemetry' && (
            <motion.div key="s2" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
              <p className="text-[13px] font-medium text-foreground">When these conditions are met:</p>

              <datalist id="rule-fields">{knownFields.map(f => <option key={f} value={f} />)}</datalist>
              <div className="space-y-3">
                {conditions.map((cond, i) => (
                  <div key={i} className="space-y-2">
                    {i > 0 && (
                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={() => setLogic(l => (l === 'and' ? 'or' : 'and'))}
                          className="px-4 py-1 rounded-full border border-border bg-muted text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground hover:border-border-strong transition-colors"
                        >
                          {logic}
                        </button>
                      </div>
                    )}
                    <div className="card p-3 flex items-center gap-2">
                      <div className="flex-1">
                        <label className="block text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Field</label>
                        <input
                          className="input text-[13px] font-mono"
                          placeholder="e.g. temperature"
                          list="rule-fields"
                          value={cond.field}
                          onChange={e => updCond(i, { field: e.target.value })}
                        />
                      </div>
                      <div className="flex-shrink-0">
                        <label className="block text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Operator</label>
                        <select
                          value={cond.operator}
                          onChange={e => updCond(i, { operator: e.target.value })}
                          className="select !w-24 text-center text-[16px] font-semibold"
                        >
                          {OPERATORS.map(op => (
                            <option key={op.value} value={op.value} title={op.label}>
                              {op.symbol}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex-1">
                        <label className="block text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Value</label>
                        <input
                          className="input text-[13px]"
                          placeholder="e.g. 80"
                          value={cond.value}
                          onChange={e => updCond(i, { value: e.target.value })}
                        />
                      </div>
                      {conditions.length > 1 && (
                        <button
                          onClick={() => removeCond(i)}
                          className="self-end mb-0.5 p-1.5 text-muted-foreground hover:text-red-500 rounded-lg hover:bg-red-500/10 transition-colors flex-shrink-0"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button" onClick={addCond}
                className="btn btn-secondary btn-sm gap-1.5 w-full"
              >
                <Plus size={13} /> Add Condition
              </button>

              <div className="bg-muted/40 rounded-xl p-3">
                <p className="text-[11px] text-muted-foreground">
                  <strong className="text-foreground">Tip:</strong> Click AND / OR to choose whether all conditions must be met or any one of them.
                </p>
              </div>
            </motion.div>
          )}

          {/* ── Step 3: Action ── */}
          {step === 3 && (
            <motion.div key="s3" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
              <p className="text-[13px] font-medium text-foreground">Then perform this action:</p>

              {/* Action type grid */}
              <div className="grid grid-cols-3 gap-2">
                {ACTION_TYPES.map(({ value, Icon, label, desc }) => (
                  <button
                    key={value} type="button" onClick={() => setActionType(value)}
                    className={`flex flex-col items-start gap-2 p-3 rounded-xl border text-left transition-all ${
                      actionType === value
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-border-strong bg-surface'
                    }`}
                  >
                    <div className={`p-1.5 rounded-lg ${actionType === value ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                      <Icon size={14} />
                    </div>
                    <div>
                      <p className={`text-[12px] font-semibold ${actionType === value ? 'text-primary' : 'text-foreground'}`}>{label}</p>
                      <p className="text-[10px] text-muted-foreground leading-tight mt-0.5">{desc}</p>
                    </div>
                  </button>
                ))}
              </div>

              {/* Dynamic action config */}
              <div className="card p-4 space-y-3">
                {(actionType === 'alert' || actionType === 'notification') && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">Severity</label>
                        <select value={actionConfig.severity} onChange={e => updAction('severity', e.target.value)} className="select">
                          {['info', 'warning', 'error', 'critical'].map(s => (
                            <option key={s} value={s} className="capitalize">{s}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">Title</label>
                        <input value={actionConfig.title} onChange={e => updAction('title', e.target.value)} className="input" placeholder="Alert title" />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Message</label>
                      <textarea value={actionConfig.message} onChange={e => updAction('message', e.target.value)} className="textarea" rows={2} placeholder="Describe the alert condition…" />
                    </div>
                  </>
                )}

                {actionType === 'email' && (
                  <>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">
                        <Mail size={12} className="inline mr-1" />To (email address)
                      </label>
                      <input type="email" value={actionConfig.email} onChange={e => updAction('email', e.target.value)} className="input" placeholder="alerts@company.com" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Subject</label>
                      <input value={actionConfig.subject} onChange={e => updAction('subject', e.target.value)} className="input" placeholder="[Orion Alert] {{rule.name}} triggered" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Body</label>
                      <textarea value={actionConfig.body} onChange={e => updAction('body', e.target.value)} className="textarea" rows={3} placeholder="Device {{device.name}} triggered rule at {{timestamp}}..." />
                    </div>
                    <p className="text-[11px] text-muted-foreground">Use {'{{device.name}}'}, {'{{rule.name}}'}, {'{{value}}'}, {'{{timestamp}}'} as template variables.</p>
                  </>
                )}

                {actionType === 'sms' && (
                  <>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">
                        <MessageSquare size={12} className="inline mr-1" />Phone Number
                      </label>
                      <input type="tel" value={actionConfig.phone} onChange={e => updAction('phone', e.target.value)} className="input" placeholder="+1 555 000 0000" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Message</label>
                      <textarea value={actionConfig.smsMessage} onChange={e => updAction('smsMessage', e.target.value)} className="textarea" rows={3} placeholder="Alert: {{rule.name}} — {{device.name}} at {{value}}" />
                    </div>
                    <p className="text-[11px] text-muted-foreground">Max 160 characters. Use template variables.</p>
                  </>
                )}

                {actionType === 'command' && (
                  <>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Target Device</label>
                      <select value={actionConfig.commandDeviceId} onChange={e => updAction('commandDeviceId', e.target.value)} className="select">
                        <option value="">The device that set off the rule</option>
                        {devices.map((d: any) => <option key={d._id} value={d._id}>{d.name}</option>)}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">Command Name</label>
                        <input value={actionConfig.commandName} onChange={e => updAction('commandName', e.target.value)} className="input font-mono" placeholder="reboot, set_mode…" />
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">Payload (JSON)</label>
                        <input value={actionConfig.commandPayload} onChange={e => updAction('commandPayload', e.target.value)} className="input font-mono text-[12px]" placeholder="{}" />
                      </div>
                    </div>
                  </>
                )}

                {actionType === 'webhook' && (
                  <>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="col-span-2">
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">
                          <Globe size={12} className="inline mr-1" />Webhook URL
                        </label>
                        <input type="url" value={actionConfig.webhookUrl} onChange={e => updAction('webhookUrl', e.target.value)} className="input" placeholder="https://hooks.slack.com/…" />
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-foreground mb-1.5">Method</label>
                        <select value={actionConfig.webhookMethod} onChange={e => updAction('webhookMethod', e.target.value)} className="select">
                          {['POST', 'PUT', 'PATCH'].map(m => <option key={m}>{m}</option>)}
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Body Template (JSON)</label>
                      <textarea value={actionConfig.webhookBody} onChange={e => updAction('webhookBody', e.target.value)} className="textarea font-mono text-[12px]" rows={4}
                        placeholder={'{"text": "Alert: {{rule.name}} fired for {{device.name}}", "value": "{{value}}"}'} />
                    </div>
                  </>
                )}

                {actionType === 'mqtt_publish' && (
                  <>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">
                        <Radio size={12} className="inline mr-1" />MQTT Topic
                      </label>
                      <input value={actionConfig.mqttTopic} onChange={e => updAction('mqttTopic', e.target.value)} className="input font-mono" placeholder="devices/{{device.id}}/alerts" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-foreground mb-1.5">Payload Template</label>
                      <textarea value={actionConfig.mqttPayload} onChange={e => updAction('mqttPayload', e.target.value)} className="textarea font-mono text-[12px]" rows={3}
                        placeholder={'{"event":"alert","device":"{{device.name}}","value":"{{value}}"}'} />
                    </div>
                  </>
                )}
              </div>
            </motion.div>
          )}

          {/* ── Step 4: Review ── */}
          {step === 4 && (
            <motion.div key="s4" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="block text-[13px] font-medium text-foreground mb-1.5">
                    Rule Name <span className="text-red-500">*</span>
                  </label>
                  <input value={ruleName} onChange={e => setRuleName(e.target.value)} className="input" placeholder="e.g. High Temperature Alert" required />
                </div>
                <div className="col-span-2">
                  <label className="block text-[13px] font-medium text-foreground mb-1.5">Description</label>
                  <input value={description} onChange={e => setDescription(e.target.value)} className="input" placeholder="Optional description" />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-foreground mb-1.5">Priority</label>
                  <div className="flex gap-2">
                    {PRIORITY_OPTIONS.map(p => (
                      <button
                        key={p} type="button" onClick={() => setPriority(p)}
                        className={`flex-1 py-1.5 rounded-lg border text-[12px] font-medium capitalize transition-all ${
                          priority === p
                            ? 'border-primary bg-primary/5 text-primary'
                            : 'border-border text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-foreground mb-1.5" htmlFor="rule-quiet">Wait before firing again, per device</label>
                  <select id="rule-quiet" className="select" value={quiet} onChange={e => setQuiet(Number(e.target.value))}>
                    {QUIET.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    {!QUIET.some(([v]) => v === quiet) && <option value={quiet}>{quiet} seconds</option>}
                  </select>
                </div>
              </div>

              {/* Summary */}
              <div className="card p-4 space-y-3 bg-muted/30">
                <p className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Summary</p>
                <div className="grid grid-cols-2 gap-3 text-[13px]">
                  <div>
                    <p className="text-muted-foreground text-[11px]">Trigger</p>
                    <p className="text-foreground font-medium capitalize">{triggerType.replace('_',' ')}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground text-[11px]">Scope</p>
                    <p className="text-foreground font-medium">{deviceScope === 'all' ? 'All devices' : scoped.length === 1 ? (scoped[0] as any)?.name : `${scopeIds.length} devices`}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground text-[11px]">Conditions</p>
                    <p className="text-foreground font-medium">
                      {triggerType === 'location'
                        ? locationCond.zone
                          ? `${locationCond.zone.type} zone · ${locationCond.event}`
                          : 'No zone drawn'
                        : triggerType === 'device_status' ? `Device ${statusValue}`
                        : `${conditions.filter(c => c.field).length} condition(s)`}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground text-[11px]">Action</p>
                    <p className="text-foreground font-medium capitalize">{actionType}</p>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-border flex-shrink-0 bg-surface/60">
          <div>
            {step > 1 && (
              <button onClick={() => setStep(s => s - 1)} className="btn btn-secondary">
                <ChevronLeft size={15} /> Back
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="btn btn-ghost text-muted-foreground">Cancel</button>
            {step < 4 ? (
              <button onClick={next} className="btn btn-primary">
                Continue <ChevronRight size={15} />
              </button>
            ) : (
              <button onClick={handleSubmit} disabled={loading} className="btn btn-primary">
                {loading
                  ? <><Loader2 size={14} className="animate-spin" /> Saving…</>
                  : <><Check size={14} /> {rule ? 'Save changes' : 'Create rule'}</>
                }
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

/* ── Main page ────────────────────────────────────────── */
export function RulesPage() {
  const [editing, setEditing] = useState<{ rule?: any } | null>(null);
  const [removing, setRemoving] = useState<any>(null);
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['rules'],
    queryFn: () => apiClient.get('/rules').then(r => r.data),
  });

  const toggleMutation = useMutation({
    mutationFn: (id: string) => apiClient.post(`/rules/${id}/toggle`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['rules'] }),
    onError: err => toast.error(errorMessage(err, 'The rule could not be changed')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/rules/${id}`),
    onSuccess: () => {
      toast.success('Rule deleted');
      queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: err => toast.error(errorMessage(err, 'The rule could not be deleted')),
  });

  const rules = data?.data ?? [];

  return (
    <div className="page">
      {/* ── Page header ── */}
      <div className="ph">
        <div>
          <div style={{ marginBottom: 6 }}>
            <span className="eyebrow">Intelligence · Automation rules</span>
          </div>
          <h1>Rules <em>Engine</em>.</h1>
          <p className="lede">
            {rules.length > 0 ? `${rules.length} rule${rules.length !== 1 ? 's' : ''} configured.` : 'No rules yet.'} Automate alerts, emails, commands, and webhooks when device conditions are met.
          </p>
        </div>
        <div style={{ gridColumn: 3, display: 'flex', alignItems: 'flex-end', gap: 8, paddingBottom: 20 }}>
          <button onClick={() => setEditing({})} className="btn btn-primary btn-sm" style={{ gap: 6 }}>
            <Plus size={13} /> New rule
          </button>
        </div>
      </div>

      {isLoading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {[1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: 100 }} />)}
        </div>
      ) : rules.length === 0 ? (
        <div className="panel" style={{ padding: '64px 16px', textAlign: 'center' }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 28, lineHeight: 1, marginBottom: 8 }}>
            No <em style={{ color: 'hsl(var(--primary))' }}>rules</em> configured
          </div>
          <p className="dim" style={{ fontSize: 13, marginBottom: 20, maxWidth: '40ch', margin: '0 auto 20px' }}>
            Create automation rules to trigger alerts, emails, commands, or webhooks when device conditions are met.
          </p>
          <button onClick={() => setEditing({})} className="btn btn-primary" style={{ gap: 6 }}>
            <Plus size={13} /> Create first rule
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          {rules.map((rule: any, i: number) => (
            <RuleCard
              key={rule._id}
              rule={rule}
              onToggle={id => toggleMutation.mutate(id)}
              onEdit={() => setEditing({ rule })}
              onDelete={() => setRemoving(rule)}
            />
          ))}
        </div>
      )}

      <AnimatePresence>
        {editing && <RuleModal rule={editing.rule} onClose={() => setEditing(null)} />}
      </AnimatePresence>
      {removing && (
        <ConfirmModal title={`Delete ${removing.name}?`} message="Its alerts and messages stop. Alerts it already raised stay in the list." confirmLabel="Delete rule" danger
          onConfirm={() => { deleteMutation.mutate(removing._id); setRemoving(null); }} onCancel={() => setRemoving(null)} />
      )}
    </div>
  );
}
