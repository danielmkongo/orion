import { SavedView } from '../models/SavedView.js';
import { User } from '../models/User.js';
import { hasUnsafeKeys, isFieldKey, isObjectId, str } from '../lib/input.js';

const MAX_VIEWS = 200;
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e14 ? Math.round(v) : null);
const flag = (v: unknown) => v === true;

/** Keeps only what a view may hold, so nothing else can be stored or handed to other people. */
export function cleanState(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || hasUnsafeKeys(raw)) return null;
  const s = raw as Record<string, any>;
  const list = (v: unknown, ok: (x: unknown) => boolean, max: number) => (Array.isArray(v) ? [...new Set(v.filter(ok))].slice(0, max) : []);
  const runs = (Array.isArray(s.runs) ? s.runs : []).flatMap((r: any) => {
    const from = time(r?.from), to = time(r?.to);
    return isObjectId(r?.device) && from && to && to > from ? [{ device: r.device, from, to, name: str(r.name, 60) ?? 'Run' }] : [];
  }).slice(0, 8);
  const devices = list(s.devices, isObjectId, 8);
  if (!devices.length && !runs.length) return null;
  const from = time(s.from), to = time(s.to), span = time(s.span);
  return {
    devices, fields: list(s.fields, isFieldKey, 40), runs, comparing: flag(s.comparing) && runs.length > 0,
    stacked: flag(s.stacked), normalize: flag(s.normalize), area: flag(s.area),
    // A live view keeps a length and always ends now; any other keeps its exact dates.
    ...(from && to && to > from ? { from, to } : { span: span ?? 86_400_000 }),
  };
}

const shape = (v: any, userId: string, owners: Map<string, string>) => ({
  id: String(v._id), name: v.name, shared: v.shared, state: v.state, mine: String(v.ownerId) === userId,
  owner: owners.get(String(v.ownerId)) ?? '', updatedAt: v.updatedAt,
});

export const viewService = {
  async list(orgId: string, userId: string) {
    const views = await SavedView.find({ orgId, $or: [{ ownerId: userId }, { shared: true }] }).sort({ name: 1 }).limit(500).lean() as any[];
    const people = await User.find({ orgId, _id: { $in: views.map(v => v.ownerId) } }).select('name').lean() as any[];
    const owners = new Map(people.map(p => [String(p._id), String(p.name ?? '')]));
    return views.map(v => shape(v, userId, owners));
  },
  async create(orgId: string, userId: string, body: any) {
    const name = str(body?.name, 80), state = cleanState(body?.state);
    if (!name || !state) return { error: 'A view needs a name and at least one device' };
    if (await SavedView.countDocuments({ orgId, ownerId: userId }) >= MAX_VIEWS) return { error: `You can keep up to ${MAX_VIEWS} views` };
    const view = await SavedView.create({ orgId, ownerId: userId, name, shared: body.shared === true, state });
    return { view: shape(view, userId, new Map()) };
  },
  /** Only the owner can change a view, shared or not. */
  async update(orgId: string, userId: string, id: string, body: any) {
    if (!isObjectId(id)) return null;
    const set: Record<string, unknown> = {};
    const name = str(body?.name, 80), state = body?.state === undefined ? null : cleanState(body.state);
    if (name) set.name = name;
    if (state) set.state = state;
    if (typeof body?.shared === 'boolean') set.shared = body.shared;
    const view = await SavedView.findOneAndUpdate({ _id: id, orgId, ownerId: userId }, { $set: set }, { new: true }).lean();
    return view && shape(view, userId, new Map());
  },
  async remove(orgId: string, userId: string, id: string) {
    return isObjectId(id) && (await SavedView.deleteOne({ _id: id, orgId, ownerId: userId })).deletedCount > 0;
  },
};
