import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Image as ImageIcon, Maximize2, Minus, Plus, X } from 'lucide-react';
import { useWidth } from '@/components/charts/LineChart';
import type { Chart } from '@/lib/analysis/types';
import { formatValue } from '@/components/charts/time';
import { colorsOf, paint, type Env, type Geo, type Tip, type Win } from './paint';
import { save } from './export';

/** Colours written for the page, as the canvas needs them. Read afresh after a change of theme. */
function inkFrom(probe: HTMLElement) { const known = new Map<string, string>(); return (css: string) => { let c = known.get(css); if (!c) { probe.style.color = ''; probe.style.color = css; c = getComputedStyle(probe).color; known.set(css, c); } return c; }; }
const heightOf = (c: Chart, w: number) => (c.type === 'cloud' ? Math.min(460, Math.max(300, w * 0.7)) : c.type === 'ridge' ? 360 : c.type === 'heat' ? (c.yNames && c.xNames === c.yNames ? Math.min(520, Math.max(220, 90 + c.yNames.length * 30)) : c.yNames ? 90 + c.yNames.length * 26 : 280) : 250);

/** One result as a picture you can point at, zoom and keep. */
export function Plot({ chart, tz, file, onShow }: { chart: Chart; tz: string; file: string; onShow?: (t: number) => void }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), probe = useRef<HTMLSpanElement>(null), width = useWidth(box), height = heightOf(chart, width);
  const m = useRef({ win: null as Win | null, turn: { a: -0.6, b: 0.35, near: 1 }, geo: null as Geo | null, ask: 0, ink: null as Env['ink'] | null, hold: new Map<number, { x: number; y: number }>(), moved: false, wide: 0, name: '' });
  const [tip, setTip] = useState<Tip | null>(null), [near, setNear] = useState(false), [mark, setMark] = useState<{ a: number; b: number } | null>(null), [pointed, setPointed] = useState(false), [pin, setPin] = useState<Tip | null>(null);
  const now = useRef({ chart, tz, width, height }); now.current = { chart, tz, width, height };
  const env = (): Env => { m.current.ink ??= inkFrom(probe.current!); return { ink: m.current.ink, tz: now.current.tz, font: getComputedStyle(canvas.current!).fontFamily, dark: document.documentElement.classList.contains('dark'), turn: m.current.turn }; };
  const draw = () => {
    m.current.ask = 0; const el = canvas.current, p = now.current; if (!el || !probe.current || p.width < 60) return;
    const r = Math.min(3, devicePixelRatio || 1), w = Math.round(p.width * r), h = Math.round(p.height * r); if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    const g = el.getContext('2d')!; g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, p.width, p.height); m.current.geo = paint(g, p.width, p.height, p.chart, m.current.win, env());
  };
  const again = () => { m.current.ask ||= requestAnimationFrame(draw); };
  // The zoom belongs to a graph, not to one set of readings: new data keeps it as long as it still fits.
  useEffect(() => { const s = m.current, key = `${chart.title}|${chart.type}`; if (s.name !== key) { s.name = key; s.win = null; setNear(false); s.turn.near = 1; } setTip(null); setPin(null); draw(); if (s.win && s.geo && (s.win.to <= s.geo.full.from || s.win.from >= s.geo.full.to)) { s.win = null; setNear(false); draw(); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [chart, width, height, tz]);
  useEffect(() => { const seen = new MutationObserver(() => { m.current.ink = null; again(); }); seen.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] }); return () => { seen.disconnect(); cancelAnimationFrame(m.current.ask); m.current.ask = 0; }; /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const log = () => m.current.geo?.scale === 'log', f = (v: number) => (log() ? Math.log10(v) : v), back = (v: number) => (log() ? 10 ** v : v);
  const show = (from: number, to: number) => { const g = m.current.geo; if (!g?.zooms) return; const a = f(g.full.from), z = f(g.full.to), span = Math.min(z - a, Math.max((z - a) * 1e-5, to - from)), start = Math.min(z - span, Math.max(a, from)); m.current.win = span >= (z - a) * 0.999 ? null : { from: back(start), to: back(start + span) }; setNear(!!m.current.win); setTip(null); again(); };
  const zoom = (k: number, px?: number) => { if (now.current.chart.type === 'cloud') { const t = m.current.turn; t.near = Math.min(12, Math.max(1, t.near / k)); if (t.near < 1.02) t.near = 1; setNear(t.near > 1); setTip(null); again(); return; } const g = m.current.geo; if (!g) return; const a = f(g.win.from), z = f(g.win.to), share = px === undefined ? 0.5 : Math.min(1, Math.max(0, (px - g.left) / (g.right - g.left))), at = a + share * (z - a); show(at - share * (z - a) * k, at + (1 - share) * (z - a) * k); };
  useEffect(() => { const el = canvas.current; if (!el) return; const wheel = (e: WheelEvent) => { const flat = Math.abs(e.deltaX) > Math.abs(e.deltaY); if (!(m.current.geo?.zooms || now.current.chart.type === 'cloud') || !(e.ctrlKey || e.metaKey || (flat && m.current.win))) return; e.preventDefault(); if (flat && !e.ctrlKey) { const g = m.current.geo; if (!g) return; const by = (e.deltaX / (g.right - g.left)) * (f(g.win.to) - f(g.win.from)); show(f(g.win.from) + by, f(g.win.to) + by); } else zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.006), e.clientX - el.getBoundingClientRect().left); }; el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const at = (e: PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: PointerEvent) => { const p = at(e), s = m.current; s.hold.set(e.pointerId, p); s.moved = false; canvas.current!.setPointerCapture(e.pointerId); if (s.hold.size === 2) { const [a, b] = [...s.hold.values()]; s.wide = Math.abs(a.x - b.x); setMark(null); } else if (s.geo?.zooms && !s.win && e.pointerType === 'mouse' && p.x >= s.geo.left && p.x <= s.geo.right) setMark({ a: p.x, b: p.x }); };
  const move = (e: PointerEvent) => {
    const p = at(e), s = m.current, g = s.geo, was = s.hold.get(e.pointerId); if (!g) return;
    if (!was) { setTip(g.hit(p.x, p.y)); return; }
    if (Math.abs(p.x - was.x) + Math.abs(p.y - was.y) > 2) { s.moved = true; setTip(null); }
    if (s.hold.size === 2) { s.hold.set(e.pointerId, p); const [a, b] = [...s.hold.values()], w = Math.abs(a.x - b.x); if (w > 10 && s.wide > 10) zoom(s.wide / w, (a.x + b.x) / 2); s.wide = w; return; }
    if (now.current.chart.type === 'cloud') { s.turn = { near: s.turn.near, a: s.turn.a - (p.x - was.x) * 0.01, b: Math.min(1.5, Math.max(-1.5, s.turn.b + (p.y - was.y) * 0.01)) }; s.hold.set(e.pointerId, p); again(); return; }
    if (mark) setMark({ ...mark, b: Math.min(g.right, Math.max(g.left, p.x)) });
    else if (s.win) { const by = ((was.x - p.x) / (g.right - g.left)) * (f(g.win.to) - f(g.win.from)); s.hold.set(e.pointerId, p); show(f(g.win.from) + by, f(g.win.to) + by); }
  };
  const up = (e: PointerEvent) => { const s = m.current, g = s.geo, p = at(e); s.hold.delete(e.pointerId); if (mark && g) { const [a, b] = [Math.min(mark.a, mark.b), Math.max(mark.a, mark.b)], part = (x: number) => f(g.win.from) + ((x - g.left) / (g.right - g.left)) * (f(g.win.to) - f(g.win.from)); if (b - a > 8) show(part(a), part(b)); setMark(null); } if (!s.moved && g) { const hit = g.hit(p.x, p.y); setTip(hit); if (now.current.chart.type === 'cloud') setPin(hit); } };
  const key = (e: KeyboardEvent) => { const g = m.current.geo; if (!g?.zooms) return; const w = f(g.win.to) - f(g.win.from), a = f(g.win.from); if (e.key === '+' || e.key === '=') zoom(0.6); else if (e.key === '-') zoom(1.7); else if (e.key === 'ArrowLeft') show(a - w * 0.2, a + w * 0.8); else if (e.key === 'ArrowRight') show(a + w * 0.2, a + w * 1.2); else return; e.preventDefault(); };
  const picture = () => {
    const w = Math.max(720, width), h = height + 44 + (keys.length > 1 ? 18 : 0), el = document.createElement('canvas'), r = 2, ev = env(); el.width = w * r; el.height = h * r; const g = el.getContext('2d')!; g.setTransform(r, 0, 0, r, 0, 0); g.fillStyle = ev.ink('hsl(var(--bg))'); g.fillRect(0, 0, w, h); g.fillStyle = ev.ink('hsl(var(--fg))'); g.font = `600 14px ${ev.font}`; g.textAlign = 'left'; g.fillText(chart.title, 14, 24);
    if (keys.length > 1) { let x = 14; g.font = `11px ${ev.font}`; keys.forEach((k, i) => { g.fillStyle = ev.ink(inks[i]); g.fillRect(x, 38, 12, 3); g.fillStyle = ev.ink('hsl(var(--fg))'); g.fillText(k, x + 17, 43); x += g.measureText(k).width + 34; }); }
    g.translate(0, h - height); paint(g, w, height, chart, m.current.win, ev); el.toBlob(b => b && save(b, `${file}.png`));
  };
  const keys = chart.type === 'line' ? chart.traces.map(t => t.name) : chart.type === 'bars' ? [...chart.sets.map(s => s.name), ...(chart.curve ? [chart.curve.name] : [])] : chart.type === 'cloud' ? chart.groups?.names ?? [] : [], inks = colorsOf(chart), zooms = chart.type === 'line' || chart.type === 'ridge' || (chart.type === 'heat' && !chart.xNames) || chart.type === 'cloud';
  const facts = chart.type === 'cloud' && pin?.dot !== undefined ? chart.facts : undefined;
  return (
    <figure className="plot">
      <figcaption><b>{chart.title}</b><span className="plot-tools">
        {zooms && <><button type="button" className="btn btn-ghost btn-sm btn-icon" title="Zoom out" aria-label={`Zoom out: ${chart.title}`} disabled={!near} onClick={() => zoom(1.7)}><Minus size={13} /></button><button type="button" className="btn btn-ghost btn-sm btn-icon" title="Zoom in" aria-label={`Zoom in: ${chart.title}`} onClick={() => zoom(0.6)}><Plus size={13} /></button>{near && <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Show all" aria-label={`Show all: ${chart.title}`} onClick={() => { m.current.win = null; m.current.turn.near = 1; setNear(false); again(); }}><Maximize2 size={13} /></button>}</>}
        <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Save as a picture" aria-label={`Save as a picture: ${chart.title}`} onClick={picture}><ImageIcon size={13} /></button></span></figcaption>
      {keys.length > 1 && <div className="plot-keys">{keys.map((k, i) => <span key={i}><i style={{ background: inks[i] }} />{k}</span>)}</div>}
      <div ref={box} className="plot-box" style={{ height }} onPointerEnter={() => setPointed(true)} onPointerLeave={() => { setPointed(false); if (!m.current.hold.size) setTip(null); }}>
        <span ref={probe} hidden />
        <canvas ref={canvas} role="img" aria-label={chart.title} tabIndex={zooms ? 0 : -1} className={near || chart.type === 'cloud' ? 'is-loose' : ''} style={{ width: '100%', height, touchAction: chart.type === 'cloud' ? 'none' : 'pan-y' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={e => { m.current.hold.delete(e.pointerId); setMark(null); }} onKeyDown={key} onDoubleClick={e => { const r = canvas.current!.getBoundingClientRect(), hit = m.current.geo?.hit(e.clientX - r.left, e.clientY - r.top); if (hit?.at && onShow) onShow(hit.at); }} />
        {mark && Math.abs(mark.b - mark.a) > 2 && <div className="plot-mark" style={{ left: Math.min(mark.a, mark.b), width: Math.abs(mark.b - mark.a) }} />}
        {tip && !mark && !(facts && tip.dot === pin?.dot) && <><div className="plot-dot" style={{ left: tip.x, top: Math.min(height, Math.max(0, tip.y)) }} />
          <div className="chart-tip" style={{ left: tip.x > width / 2 ? undefined : tip.x + 14, right: tip.x > width / 2 ? width - tip.x + 14 : undefined, top: Math.max(0, Math.min(height - 40 - tip.rows.length * 22, tip.y - 20)) }}><div className="chart-tip-time" style={tip.rows.length ? undefined : { margin: 0 }}>{tip.head}</div>{tip.rows.map((r, i) => <div key={i} className="plot-row"><i style={{ background: r.color ?? 'transparent' }} /><span>{r.name}</span><b>{r.text}</b></div>)}{tip.at && onShow && pointed ? <div className="plot-hint">Double-click to show it in the graph</div> : null}</div></>}
      </div>
      {facts && chart.type === 'cloud' && <aside className="plot-pin"><header><b>{chart.groups ? chart.groups.names[chart.groups.of[pin!.dot!]] : 'This window'}</b><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Close" onClick={() => setPin(null)}><X size={12} /></button></header><p>{pin!.head}</p>
          <dl>{facts.names.map((name, i) => <div key={name} className={chart.axes.includes(name) ? 'is-axis' : ''}><dt>{name}</dt><dd>{formatValue(facts.v[pin!.dot! * facts.names.length + i])}</dd></div>)}</dl>{pin!.at && onShow && <button type="button" className="over-link" onClick={() => onShow(pin!.at!)}>Show it in the graph</button>}</aside>}
    </figure>
  );
}
