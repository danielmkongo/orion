import { useMemo, useRef } from 'react';
import { useQueries } from '@tanstack/react-query';
import { telemetryApi } from '@/api/telemetry';
import type { Analysis } from '@/api/views';
import { toSeries } from '@/lib/analysis/load';
import { derive, parse, refs, type Node } from '@/lib/analysis/formula';
import { TooLittle, type Info, type Series, type Setting } from '@/lib/analysis/types';
import type { FieldInfo } from '@/components/charts/TelemetryExplorer';

export const NONE: Analysis = { open: false, auto: true, tools: [], kinds: {}, formulas: [] };
export const FORMULA = '=';
/** Reads what a link or a saved view carries, and nothing else that may be in there. */
export function analysisFrom(raw: any): Analysis | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = (v: any, max: number) => Object.fromEntries((v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([k, x]) => k.length <= 160 && !/[.$]/.test(k) && ['string', 'number', 'boolean'].includes(typeof x) && String(x).length <= 200).slice(0, max)) as Record<string, Setting>;
  const list = (v: any, max: number) => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object').slice(0, max) : []);
  return { open: raw.open === true, auto: raw.auto !== false && !list(raw.tools, 1).length, tools: list(raw.tools, 12).filter(t => typeof t.id === 'string').map(t => ({ id: t.id, params: obj(t.params, 20) })), kinds: obj(raw.kinds, 100) as Record<string, string>, formulas: list(raw.formulas, 20).filter(f => /^[a-z_]\w*$/i.test(f.key) && typeof f.expr === 'string').map(f => ({ key: f.key, label: String(f.label ?? f.key).slice(0, 60), unit: String(f.unit ?? '').slice(0, 20), expr: f.expr.slice(0, 500) })) };
}

export interface Source { id: string; device: string; key: string; label: string; unit: string; rate?: number; tree?: Node }
type Bare = Record<string, Series>;
const plain = { id: '', label: '', unit: '', kind: 'other' as const, step: 60_000 };

/**
 * The readings of some parameters. Slow parameters of a device come in one request and fast ones each in their own, so that
 * cards asking for the same thing share it and adding one does not load the rest again.
 */
export function useReadings(ids: string[], sources: Map<string, Source>, slow: Record<string, string[]>, from: number, to: number, infos: Map<string, Info> | null) {
  const wants = useMemo(() => {
    const out = new Map<string, { device: string; keys: string[] }>(), add = (device: string, key: string) => { const s = sources.get(`${device}|${key}`); if (s?.rate) out.set(`${device}|~${key}`, { device, keys: [key] }); else out.set(device, { device, keys: [...new Set([...(slow[device] ?? []), key])].sort() }); };
    for (const id of ids) { const s = sources.get(id); if (!s) continue; if (s.tree) refs(s.tree).forEach(k => add(s.device, k)); else add(s.device, s.key); } return [...out.values()];
  }, [ids, sources, slow]);
  // The readings of the period before stay in use until the new ones arrive.
  const kept = useRef(new Map<string, Bare>());
  const now = useQueries({
    queries: wants.map(w => ({
      queryKey: ['raw', w.device, w.keys.join(), from, to], enabled: to > from, staleTime: 5 * 60_000, gcTime: 90_000, retry: 1,
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Bare> => { const raw = await telemetryApi.raw(w.device, w.keys, from, to, undefined, signal); return Object.fromEntries(w.keys.map(key => [key, toSeries(raw, { ...plain, key })])); },
    })),
    combine: r => ({ parts: r.map(x => x.data), failed: r.some(x => x.isError && !x.data), again: () => r.forEach(x => { if (x.isError) void x.refetch(); }) }),
  });
  const name = (w: { device: string; keys: string[] }) => `${w.device}|${w.keys.join()}`, before = kept.current;
  const parts = wants.map((w, i) => now.parts[i] ?? (now.failed ? undefined : before.get(name(w))));
  kept.current = new Map(wants.flatMap((w, i) => (parts[i] ? [[name(w), parts[i]!] as const] : [])));
  const got = { ...now, parts, stale: !now.failed && now.parts.some((p, i) => !p && parts[i]), pending: !now.failed && parts.some(p => !p) };
  const series = useMemo(() => {
    const by = new Map<string, Series>(), out = new Map<string, Series>(), wrong = new Map<string, string>(); wants.forEach((w, i) => { const p = got.parts[i]; if (p) for (const k of w.keys) if (p[k]) by.set(`${w.device}|${k}`, p[k]); });
    for (const id of ids) {
      const s = sources.get(id); if (!s) continue; const as = { id, label: s.label, unit: s.unit, kind: infos?.get(id)?.kind ?? ('other' as const) };
      if (!s.tree) { const own = by.get(id); if (own) out.set(id, { ...own, ...as }); continue; }
      const need = refs(s.tree).map(k => [k, by.get(`${s.device}|${k}`)] as const); if (need.some(([, v]) => !v)) continue;
      try { out.set(id, derive(s.tree, Object.fromEntries(need) as Bare, as)); } catch (e) { wrong.set(id, e instanceof TooLittle ? e.message : 'This formula could not be worked out here.'); }
    }
    return { out, wrong };
    // The list of parts is new on every pass; what is in it is not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wants, ids, sources, infos, got.parts.map(tag).join()]);
  return { series: series.out, wrong: series.wrong, pending: got.pending, stale: got.stale, failed: got.failed, again: got.again };
}
const tags = new WeakMap<object, number>(); let count = 0;
/** A number for each set of readings, so a list of them can be compared. */
export const tag = (x: object | undefined) => { if (!x) return 0; let n = tags.get(x); if (!n) tags.set(x, (n = ++count)); return n; };

/** Every parameter of every device on screen, and each formula worked out for each device that has what it needs. */
export function sourcesOf(devices: string[], owned: Record<string, FieldInfo[]>, waves: Record<string, Record<string, number>>, formulas: Analysis['formulas'], nameOf: (id: string) => string): Map<string, Source> {
  const out = new Map<string, Source>(), many = devices.length > 1;
  for (const d of devices) {
    const own = owned[d] ?? [], tail = many ? `${nameOf(d)}, ` : '';
    for (const f of own) out.set(`${d}|${f.key}`, { id: `${d}|${f.key}`, device: d, key: f.key, label: `${tail}${f.label}`, unit: f.unit, rate: waves[d]?.[f.key] });
    for (const f of formulas) try { const tree = parse(f.expr, own), used = refs(tree).map(k => waves[d]?.[k]), id = `${d}|${FORMULA}${f.key}`; out.set(id, { id, device: d, key: `${FORMULA}${f.key}`, label: `${tail}${f.label}`, unit: f.unit, rate: used.every(Boolean) ? Math.min(...(used as number[])) : undefined, tree }); } catch { /* this device lacks a parameter in it */ }
  }
  return out;
}
