import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, FileSpreadsheet, SlidersHorizontal, X } from 'lucide-react';
import { exactly, formatDuration, formatMoment, formatValue } from '@/components/charts/time';
import { Select } from '@/components/ui/Select';
import { work } from '@/lib/analysis/load';
import { fill, suits } from '@/lib/analysis/tools';
import { TooLittle, type Ctx, type Figure, type Info, type Param, type Result, type Series, type Setting, type Tool } from '@/lib/analysis/types';
import { resultCsv, save } from './export';
import { useReadings, type Source } from './data';
import { Glyph } from './glyphs';
import { Plot } from './Plot';

const LEAVE = '-';
export interface CardProps {
  tool: Tool; params: Record<string, Setting>; ctx: Ctx; infos: Map<string, Info>; sources: Map<string, Source>; slow: Record<string, string[]>;
  tz: string; onParams: (p: Record<string, Setting>) => void; onRemove: () => void; onAgain: () => void; onShow: (t: number) => void;
}

/** One tool at work: what it takes, its settings, and what it found. */
export function ToolCard({ tool, params, ctx, infos, sources, slow, tz, onParams, onRemove, onAgain, onShow }: CardProps) {
  const { from, to } = ctx, [more, setMore] = useState(false);
  /* What goes in: a parameter a person chose for this tool, or else a main measurement it can work on, or else the one that suits it best. */
  const input = useMemo(() => {
    const real = (id: unknown) => (typeof id === 'string' && infos.has(id) ? id : undefined);
    if (tool.takes === 'many') return {} as Record<string, string>;
    if (tool.takes === 'one') { const best = [...ctx.chosen].map(x => { const f = tool.fit(x, ctx); return { x, r: f.rank - (x.main && f.state !== 'no' ? 100 : 0) }; }).sort((a, b) => a.r - b.r)[0]; const id = real(params['@x']) ?? best?.x.id; return id ? { x: id } : {}; }
    const own = fill(tool.takes, ctx), out: Record<string, string> = {}; for (const r of tool.takes) { if (params[`@${r.id}`] === LEAVE) continue; const id = real(params[`@${r.id}`]) ?? own[r.id]; if (id) out[r.id] = id; } return out;
  }, [tool, params, ctx, infos]);
  const main = infos.get(input.x ?? input.a ?? '') ?? (tool.takes === 'many' ? ctx.chosen[0] : infos.get(Object.values(input)[0] ?? ''));
  const fields = useMemo(() => tool.params?.(main, ctx) ?? [], [tool, main, ctx]);
  const values = useMemo(() => { const v = Object.fromEntries(fields.map(f => [f.id, params[f.id] ?? f.value])); if (tool.shift && input.b && input.b !== input.a && params.against === undefined) v.against = 'same'; return v; }, [fields, params, tool, input]);
  const fit = main ? tool.fit(main, ctx) : { state: 'no' as const, why: 'Choose a parameter first', rank: 99 };
  const missing = Array.isArray(tool.takes) ? tool.takes.filter(r => !r.optional && !input[r.id]) : [], can = fit.state !== 'no' && !missing.length;

  const back = tool.shift ? tool.shift(values, from, to) : 0;
  const ids = useMemo(() => (!can ? [] : tool.takes === 'many' ? ctx.chosen.map(x => x.id) : [...new Set(Object.values(input))].filter(id => !(back && tool.shift && id === input.b && id !== input.a))), [can, tool, ctx, input, back]);
  const earlier = useMemo(() => (can && back ? [input.b ?? input.a] : []), [can, back, input]);
  const here = useReadings(ids, sources, slow, from, to, infos), before = useReadings(earlier, sources, slow, from - back, to - back, infos);
  const loading = here.pending || before.pending, stale = here.stale || before.stale;

  const [found, setFound] = useState<{ result?: Result; note?: string; used: Series[] } | null>(null), [busy, setBusy] = useState(false), turn = useRef(0), task = useRef<Promise<unknown>>(Promise.resolve());
  const setup = JSON.stringify([values, input]);
  useEffect(() => {
    if (!can) { turn.current++; setFound(null); setBusy(false); return; }
    if (loading || stale) return;
    const wrong = [...here.wrong.values(), ...before.wrong.values()][0], mine = ++turn.current; if (wrong) { setFound({ note: wrong, used: [] }); setBusy(false); return; }
    const inputs = Object.fromEntries(Object.entries(input).map(([k, id]) => [k, here.series.get(id)])); if (tool.shift && back) inputs.b = before.series.get(earlier[0]);
    const many = tool.takes === 'many' ? ctx.chosen.flatMap(x => here.series.get(x.id) ?? []) : [], used = [...many, ...Object.values(inputs).filter((s): s is Series => !!s)]; setBusy(true);
    // One calculation at a time for each card. Whatever changed meanwhile is worked out next, and nothing in between.
    task.current = task.current.then(async () => {
      if (mine !== turn.current) return;
      try { const result = await work({ tool: tool.id, input: inputs, many, params: values, tz, from, to }); if (mine === turn.current) setFound({ result, used }); }
      catch (e) { if (mine === turn.current) setFound({ note: e instanceof TooLittle ? e.message : (e as Error).message, used }); }
      if (mine === turn.current) setBusy(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, setup, can, loading, stale, here.series, before.series, from, to, tz]);
  useEffect(() => () => { turn.current++; }, []);

  const set = (id: string, v: Setting) => onParams({ ...params, [id]: v }), span = to - from, all = ctx.all, r = found?.result, failed = here.failed || before.failed;
  const options = (list: Info[]) => list.map(x => ({ value: x.id, label: x.label }));
  const name = Object.values(input).length ? [...new Set(Object.values(input))].map(id => infos.get(id)?.label).filter(Boolean).join(' and ') : '';
  const cutShort = [...new Map((found?.used ?? []).map(s => [s.id, s])).values()].flatMap(s => (s.bucketMs ? [`${s.label}: there are ${s.total.toLocaleString('en-GB')} readings here, so averages of ${formatDuration(s.bucketMs)} were used. Zoom in for every reading.`] : s.total > s.v.length + 1 ? [`${s.label}: the newest ${s.v.length.toLocaleString('en-GB')} of ${s.total.toLocaleString('en-GB')} samples were used. Zoom in to choose others.`] : []));
  return (
    <section className={`bench-card ${busy || stale ? 'is-busy' : ''}`} aria-busy={busy || loading}>
      <header><Glyph id={tool.id} /><div><h3>{tool.name}</h3><p>{tool.line}</p></div>
        <div className="bench-card-tools">{r && <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Save the result as a spreadsheet (CSV)" aria-label={`Save as CSV: ${tool.name}`} onClick={() => save(resultCsv(tool.name, `${name ? `${name}, ` : ''}${formatMoment(from, tz, exactly(span))} to ${formatMoment(to, tz, exactly(span))} (${tz})`, r, tz), `${tool.name} ${name}.csv`)}><FileSpreadsheet size={14} /></button>}
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Open another one, to compare settings or parameters" aria-label={`Open another ${tool.name}`} onClick={onAgain}><Copy size={13} /></button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Close" aria-label={`Close ${tool.name}`} onClick={onRemove}><X size={14} /></button></div></header>

      {(tool.takes !== 'many' || fields.length > 0) && <div className="bench-set">
        {tool.takes === 'one' && ctx.all.length > 1 && <label><span>Parameter</span><Select size="sm" value={input.x ?? ''} onChange={v => set('@x', v)} options={all.map(x => { const f = tool.fit(x, ctx); return { value: x.id, label: x.label, disabled: f.state === 'no' && x.id !== input.x }; })} /></label>}
        {Array.isArray(tool.takes) && tool.takes.map(q => <label key={q.id} title={q.hint}><span>{q.label}</span><Select size="sm" value={input[q.id] ?? LEAVE} placeholder="Choose" onChange={v => set(`@${q.id}`, v)} options={[...(q.optional ? [{ value: LEAVE, label: tool.shift ? 'Itself' : 'None' }] : input[q.id] ? [] : [{ value: LEAVE, label: 'Choose', disabled: true }]), ...options(all.filter(x => suits(q, x)))]} /></label>)}
        {fields.slice(0, more ? 99 : tool.shown ?? 3).map(f => <Field key={f.id} param={f} value={values[f.id]} onChange={v => set(f.id, v)} />)}
        {fields.length > (tool.shown ?? 3) && <button type="button" className="btn btn-ghost btn-sm" aria-expanded={more} onClick={() => setMore(!more)}><SlidersHorizontal size={13} /> {more ? 'Fewer settings' : 'More settings'}</button>}
      </div>}

      {fit.state === 'no' ? <p className="bench-note">{fit.why}.</p> : missing.length ? <p className="bench-note">This needs {missing.map(q => q.label.toLowerCase()).join(' and ')}. Choose {missing.length > 1 ? 'them' : 'it'} above, or set the kind of a parameter if Orion took it for something else.</p>
        : failed ? <p className="bench-note">The readings could not be loaded. <button type="button" className="over-link" onClick={() => { here.again(); before.again(); }}>Try again</button></p>
        : !found ? <div className="bench-wait" role="status"><div className="skeleton" style={{ height: 18, width: '70%' }} /><div className="skeleton" style={{ height: 180 }} /></div>
        : found.note ? <p className="bench-note" role="status">{found.note}</p>
        : r && <>
          <p className="bench-answer" aria-live="polite">{r.answer}</p>
          {r.charts?.map((c, i) => <Plot key={`${i}${c.type}`} chart={c} tz={tz} file={`${tool.name} ${c.title}`} onShow={onShow} />)}
          {!!r.figures?.length && <dl className="bench-figures">{r.figures.map((f, i) => <div key={i} className={f.tone ? `is-${f.tone}` : ''} title={f.hint}><dt>{f.label}</dt><dd>{sayFigure(f, tz, span)}{f.unit && typeof f.value === 'number' && !f.kind && <small> {f.unit}</small>}{typeof f.value === 'string' && f.unit && <small> {f.unit}</small>}</dd>{f.hint && <span>{f.hint}</span>}</div>)}</dl>}
          {r.tables?.filter(t => t.rows.length).map((t, i) => <Rows key={i} table={t} tz={tz} span={span} onShow={onShow} />)}
          {[...(r.notes ?? []), ...cutShort].map(n => <p key={n} className="bench-small">{n}</p>)}
        </>}
      <details className="bench-how"><summary>How it is worked out</summary><p>{tool.method}</p><p>{tool.when}</p></details>
    </section>
  );
}

const sayFigure = (f: Figure, tz: string, span: number) => (f.value === null ? '—' : typeof f.value === 'string' ? f.value : f.kind === 'time' ? formatMoment(f.value, tz, exactly(span)) : f.kind === 'duration' ? formatDuration(f.value) : formatValue(f.value));

function Rows({ table, tz, span, onShow }: { table: NonNullable<Result['tables']>[number]; tz: string; span: number; onShow: (t: number) => void }) {
  const [all, setAll] = useState(false), rows = all ? table.rows.slice(0, 500) : table.rows.slice(0, 5);
  return (
    <div className="bench-table"><h4>{table.title}</h4><div className="table-responsive"><table className="table"><thead><tr>{table.head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={typeof v === 'number' ? 'num' : ''}>{v === null ? '—' : typeof v === 'string' ? v : table.kinds?.[j] === 'time' ? <button type="button" className="over-link" title="Show it in the graph" onClick={() => onShow(v)}>{formatMoment(v, tz, exactly(span))}</button> : table.kinds?.[j] === 'duration' ? formatDuration(v) : formatValue(v)}</td>)}</tr>)}</tbody></table></div>
      {table.rows.length > 5 && <button type="button" className="over-link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${table.rows.length}`}</button>}</div>
  );
}

const write = (v: Setting) => (v === undefined || v === null || (typeof v === 'number' && !Number.isFinite(v)) ? '' : String(v)); // no number yet means the tool finds one itself
/** A setting. Typing is applied after a short pause, so a half-typed number does not start a calculation. */
export function Field({ param: p, value, onChange }: { param: Param; value: Setting; onChange: (v: Setting) => void }) {
  const [text, setText] = useState(write(value)), timer = useRef(0), typed = useRef(false);
  useEffect(() => { if (!typed.current) setText(write(value)); }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (p.type === 'select') return <label title={p.hint}><span>{p.label}</span><Select size="sm" value={String(value)} onChange={onChange} options={p.options ?? []} /></label>;
  const n = Number(text), wrong = p.type === 'number' && text.trim() !== '' && (!Number.isFinite(n) || (p.min !== undefined && n < p.min) || (p.max !== undefined && n > p.max));
  const apply = (s: string) => { clearTimeout(timer.current); typed.current = false; const v = Number(s); if (p.type === 'text') onChange(s); else if (s.trim() === '') onChange(''); else if (Number.isFinite(v) && (p.min === undefined || v >= p.min) && (p.max === undefined || v <= p.max)) onChange(v); };
  return <label title={p.hint}><span>{p.label}{p.unit && <small> ({p.unit})</small>}</span><input className="input" inputMode={p.type === 'number' ? 'decimal' : 'text'} value={text} placeholder={p.type === 'number' && write(p.value) === '' ? (/^Empty/.test(p.hint ?? '') ? 'Automatic' : 'Type a value') : undefined} aria-invalid={wrong} title={wrong ? `Between ${p.min ?? 'any'} and ${p.max ?? 'any'}` : p.hint}
    onChange={e => { const s = e.target.value; setText(s); typed.current = true; clearTimeout(timer.current); timer.current = window.setTimeout(() => apply(s), 700); }} onBlur={() => typed.current && apply(text)} onKeyDown={e => { if (e.key === 'Enter') apply(text); }} /></label>;
}
