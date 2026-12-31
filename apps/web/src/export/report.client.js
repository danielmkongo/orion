/* Runs inside an exported report. Plain JavaScript with no imports: the file must work on its own, offline, for years. */
(() => {
  'use strict';
  const R = JSON.parse(document.getElementById('data').textContent);
  const NS = 'http://www.w3.org/2000/svg', MIN = 60000, HOUR = 3600000, DAY = 86400000;
  const root = document.documentElement;
  const ANGLE = /(^|_)(heading|bearing|course|direction)$/i; // an average or a rank of directions means nothing
  const still = R.still || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') el.textContent = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, ''); else if (v != null && v !== false) el.setAttribute(k, v);
    }
    el.append(...kids.flat().filter(x => x != null && x !== false));
    return el;
  };
  const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const svg = (w, hh, body) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', `0 0 ${w} ${hh}`); s.setAttribute('height', hh); s.innerHTML = body; return s; };

  /* ── time and numbers ── */
  const fmts = {};
  const f = (name, o) => (fmts[name] ??= new Intl.DateTimeFormat('en-GB', { ...o, timeZone: R.tz, hourCycle: 'h23' }));
  const moment = t => f('m', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(t);
  const exact = t => f('e', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(t);
  const day = t => f('d', { day: 'numeric', month: 'short' }).format(t);
  const clock = t => f('c', { hour: '2-digit', minute: '2-digit' }).format(t);
  const offset = t => { // ms east of UTC at that instant
    const p = {}; for (const x of f('o', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t)) p[x.type] = +x.value;
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
  };
  const value = (v, spread) => {
    if (v == null || !isFinite(v)) return '–';
    if (Number.isInteger(v) || Math.abs(v) >= 1e4) return Math.round(v).toLocaleString('en-GB');
    const s = spread || Math.abs(v);
    return v.toFixed(s >= 100 ? 0 : s >= 10 ? 1 : s >= 1 ? 2 : 3);
  };
  const long = ms => { if (ms < MIN) return ms < 1000 ? `${Number(ms.toPrecision(3))} ms` : `${Number((ms / 1000).toPrecision(3))} s`; const m = Math.round(ms / MIN); if (m < 60) return `${m} min`; const x = Math.floor(m / 60); return x < 48 ? (m % 60 ? `${x} h ${m % 60} min` : `${x} h`) : `${Math.round(x / 24)} days`; };
  const at = (t, x) => { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m + 1; else hi = m; } return lo - 1; }; // last index ≤ x
  const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] ?? 0; };

  // The normal time between readings. Pairs, bursts and late readings are the pace of a sensor, not silence.
  const pace = a => { const s = [...a].sort((x, y) => x - y), mid = s[s.length >> 1] ?? 0, far = s[Math.min(s.length - 1, Math.floor(s.length * 0.9))] ?? 0; return s.length >= 3 && far > mid * 1.75 ? far : mid; };
  // Where a line breaks: a wait of almost twice the pace, that is also long next to the waits around it. The same rule as the graphs in Orion.
  const breaks = (t, bucketMs) => {
    const step = pace(t.slice(1).map((x, i) => x - t[i])), quiet = step > 0 ? Math.max(step * 1.75, bucketMs * 2) : 2 * MIN, cut = new Set();
    for (let i = 1; i < t.length; i++) {
      const wait = t[i] - t[i - 1]; if (wait <= quiet) continue;
      const near = []; for (let k = Math.max(1, i - 5); k <= Math.min(t.length - 1, i + 5); k++) if (k !== i) near.push(t[k] - t[k - 1]);
      near.sort((x, y) => y - x); if (near.length < 3 || wait > near[Math.floor(near.length * 0.35)] * 1.75) cut.add(i);
    }
    return { step, quiet, cut };
  };

  /* ── data ── */
  const devices = R.devices.map(d => {
    let t0 = d.t0; const t = d.t.map(x => (t0 += x));
    const { step, quiet, cut } = breaks(t, d.bucketMs), gaps = [...cut].map(i => [t[i - 1], t[i]]);
    const fields = d.fields.filter(x => x.kind === 'number').map((x, i) => {
      const v = d.cols[x.key], lo = d.lo?.[x.key] ?? v, hi = d.hi?.[x.key] ?? v;
      let min = -1, max = -1, sum = 0, n = 0, last = -1;
      for (let k = 0; k < v.length; k++) { if (v[k] == null) continue; sum += v[k]; n++; last = k; if (min < 0 || lo[k] < lo[min]) min = k; if (max < 0 || hi[k] > hi[max]) max = k; }
      // Each parameter has its own pace: not all of them arrive in the same message.
      const own = []; for (let k = 0; k < v.length; k++) if (v[k] != null) own.push(k);
      const mine = breaks(own.map(k => t[k]), d.bucketMs), cut = new Set([...mine.cut].map(k => own[k]));
      return { ...x, v, lo, hi, n, cut, quiet: mine.quiet, avg: sum / n, min, max, last, spread: n ? hi[max] - lo[min] : 0, ink: x.color || `var(--s${(i % 8) + 1})` };
    }).filter(x => x.n);
    return { ...d, t, step, quiet, gaps, fields };
  });
  const asked = R.asked ?? { from: R.from, to: R.to };
  const show = { compare: true, side: true, together: true, reliability: true, rhythm: true, track: true, readings: true, ...R.show };
  let view = { from: R.from, to: R.to }, head = Math.min(R.to, devices.reduce((m, d) => Math.max(m, d.t[d.t.length - 1] ?? 0), 0) || R.to), playing = false;

  /* ── charts ── */
  const STEPS = [MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY];
  function timeTicks(from, to, max) {
    const step = STEPS.find(s => (to - from) / s <= max) ?? STEPS[STEPS.length - 1], out = [];
    for (let w = Math.ceil((from + offset(from)) / step) * step; out.length < 40; w += step) { const t = w - offset(w - offset(w)); if (t > to) break; if (t >= from) out.push([t, w % DAY === 0 || step >= DAY ? day(t) : clock(t)]); }
    return out;
  }
  function valueTicks(lo, hi, n) {
    const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw * 0.999), out = [];
    for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(+(i * step).toPrecision(12));
    return out;
  }
  const PAD = 46;
  /** Time in which nothing arrived, shaded and named, so nobody takes the empty place for part of the graph. */
  function silence(d, X, from, to, hh) {
    const first = d.t[0], last = d.t[d.t.length - 1], until = Math.min(to, R.created), all = d.gaps.map(([a, b]) => [a, b, `No signal for ${long(b - a)}`, 'No signal']);
    if (first - from > d.quiet) all.push([from, first, 'No readings', 'No readings']);
    if (until - last > d.quiet) all.push([last, until, `No signal since ${moment(last)}`, 'No signal']);
    let out = '';
    for (const [a, b, full, brief] of all) {
      if (b <= from || a >= to) continue;
      const x = X(Math.max(a, from)), w = Math.max(1, X(Math.min(b, to)) - x), cx = x + w / 2, cy = 6 + (hh - 28) / 2;
      const words = w >= full.length * 6 + 14 ? full : w >= 66 || (w >= 15 && hh >= 98) ? brief : '';
      out += `<g><title>${esc(full)}</title><rect x="${x}" y="6" width="${w}" height="${hh - 28}" fill="var(--soft)"/>${words ? `<text x="${cx}" y="${cy + 4}" text-anchor="middle"${w < 66 ? ` transform="rotate(-90 ${cx} ${cy})"` : ''}>${esc(words)}</text>` : ''}</g>`;
    }
    return out;
  }
  /** One lane. Each pixel column keeps its lowest and highest reading, so no spike is lost at any zoom. */
  function chart(d, fd, w, hh, win) {
    const { from, to } = win, a = Math.max(0, at(d.t, from)), b = Math.min(d.t.length - 1, at(d.t, to) + 1);
    const cols = new Map(); let lo = Infinity, hi = -Infinity;
    const X = t => PAD + ((t - from) / (to - from)) * (w - PAD - 8);
    for (let i = a; i <= b; i++) {
      if (fd.v[i] == null) continue;
      const x = Math.round(X(d.t[i])), c = cols.get(x);
      if (c) { c.s += fd.v[i]; c.n++; c.lo = Math.min(c.lo, fd.lo[i]); c.hi = Math.max(c.hi, fd.hi[i]); c.t2 = d.t[i]; }
      else cols.set(x, { x, s: fd.v[i], n: 1, lo: fd.lo[i], hi: fd.hi[i], t: d.t[i], t2: d.t[i], cut: fd.cut.has(i) });
      if (d.t[i] >= from && d.t[i] <= to) { lo = Math.min(lo, fd.lo[i]); hi = Math.max(hi, fd.hi[i]); }
    }
    if (lo === Infinity) return { body: `<text x="${PAD}" y="${hh / 2}">No readings in this window</text>`, X };
    if (hi - lo < 1e-9) { const m = Math.abs(hi) * 0.05 || 1; lo -= m; hi += m; }
    const pad = (hi - lo) * 0.08, L = lo - (lo >= 0 && lo - pad < 0 ? lo : pad), H = hi + pad;
    const Y = v => 6 + (1 - (v - L) / (H - L)) * (hh - 28);
    const pts = [...cols.values()], segs = [[]];
    pts.forEach((p, i) => { if (i && p.cut) segs.push([]); segs[segs.length - 1].push(p); });
    let out = '';
    for (const v of valueTicks(L, H, 4)) out += `<line x1="${PAD}" x2="${w - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${PAD - 7}" y="${Y(v) + 4}" text-anchor="end">${value(v, H - L)}</text>`;
    if (d.prev?.[fd.key] && show.compare) {
      const all = d.prev[fd.key], cut = breaks(all.map(x => x[0]), d.bucketMs).cut, p = all.map((x, i) => [x[0], x[1], cut.has(i)]).filter(x => x[0] >= from && x[0] <= to && x[1] >= L && x[1] <= H);
      if (p.length > 1) out += `<path d="${p.map((x, i) => `${i && !x[2] ? 'L' : 'M'}${X(x[0]).toFixed(1)} ${Y(x[1]).toFixed(1)}`).join('')}" fill="none" stroke="var(--dim)" stroke-width="1.2" stroke-dasharray="4 3"/>`;
    }
    let end = 0;
    for (const [t, name] of timeTicks(from, to, w / 78)) { const x = X(t); if (x - end < 44 || x > w - 26) continue; end = x; out += `<text x="${x}" y="${hh - 4}" text-anchor="middle">${esc(name)}</text>`; }
    out += silence(d, X, from, to, hh);
    for (const s of segs) {
      const line = s.map(p => `${p.x} ${Y(p.s / p.n).toFixed(1)}`);
      if (s.some(p => p.hi > p.lo)) out += `<path d="M${s.map(p => `${p.x} ${Y(p.hi).toFixed(1)}`).join('L')}L${[...s].reverse().map(p => `${p.x} ${Y(p.lo).toFixed(1)}`).join('L')}Z" fill="${fd.ink}" fill-opacity=".22"/>`;
      out += line.length > 1 ? `<path d="M${line.join('L')}" fill="none" stroke="${fd.ink}" stroke-width="1.8" stroke-linejoin="round"/>` : `<circle cx="${s[0].x}" cy="${Y(s[0].s / s[0].n)}" r="2.5" fill="${fd.ink}"/>`;
    }
    for (const al of d.alerts) if (al.t >= from && al.t <= to) out += `<path d="M${X(al.t)} 6v${hh - 28}" stroke="var(--${al.severity === 'info' || al.severity === 'warning' ? 'warn' : 'bad'})" stroke-dasharray="2 3"><title>${esc(al.title)}, ${esc(moment(al.t))}</title></path>`;
    return { body: out, X, Y };
  }

  /** Every measurement of a device on one graph. Real values share one axis; `share` draws each as a percentage of its own range. */
  function chartAll(d, fds, w, hh, win, share) {
    const { from, to } = win, a = Math.max(0, at(d.t, from)), b = Math.min(d.t.length - 1, at(d.t, to) + 1);
    const X = t => PAD + ((t - from) / (to - from)) * (w - PAD - 8);
    const ends = fds.map(fd => { let lo = Infinity, hi = -Infinity; for (let i = a; i <= b; i++) if (fd.v[i] != null && d.t[i] >= from && d.t[i] <= to) { lo = Math.min(lo, fd.lo[i]); hi = Math.max(hi, fd.hi[i]); } return { lo, hi }; });
    let L = share ? 0 : Math.min(...ends.map(e => e.lo)), H = share ? 100 : Math.max(...ends.map(e => e.hi));
    if (!isFinite(L) || !isFinite(H)) return { body: `<text x="${PAD}" y="${hh / 2}">No readings in this window</text>`, X };
    const pad = share ? 3 : (H - L) * 0.06 || Math.abs(H) * 0.05 || 1; L = !share && L >= 0 && L - pad < 0 ? 0 : L - pad; H += pad;
    const y = v => 6 + (1 - (v - L) / (H - L)) * (hh - 28);
    const Y = fds.map((fd, i) => v => y(share ? (ends[i].hi > ends[i].lo ? ((v - ends[i].lo) / (ends[i].hi - ends[i].lo)) * 100 : 50) : v));
    let out = '', end = 0;
    for (const v of valueTicks(L, H, 6)) if (!share || (v >= 0 && v <= 100)) out += `<line x1="${PAD}" x2="${w - 8}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${PAD - 7}" y="${y(v) + 4}" text-anchor="end">${share ? `${v}%` : value(v, H - L)}</text>`;
    for (const [t, name] of timeTicks(from, to, w / 78)) { const x = X(t); if (x - end < 44 || x > w - 26) continue; end = x; out += `<text x="${x}" y="${hh - 4}" text-anchor="middle">${esc(name)}</text>`; }
    out += silence(d, X, from, to, hh);
    fds.forEach((fd, n) => {
      const cols = new Map();
      for (let i = a; i <= b; i++) { if (fd.v[i] == null) continue; const x = Math.round(X(d.t[i])), c = cols.get(x); if (c) { c.s += fd.v[i]; c.n++; c.t2 = d.t[i]; } else cols.set(x, { x, s: fd.v[i], n: 1, t: d.t[i], t2: d.t[i], cut: fd.cut.has(i) }); }
      let path = '', dots = '', open = 0, before = null;
      for (const p of cols.values()) {
        const go = before && !p.cut, py = Y[n](p.s / p.n).toFixed(1);
        if (!go && before && open === 1) dots += `<circle cx="${before.x}" cy="${before.y}" r="2.5" fill="${fd.ink}"/>`;
        path += `${go ? 'L' : 'M'}${p.x} ${py}`; open = go ? open + 1 : 1; before = { x: p.x, y: py, t2: p.t2 };
      }
      if (before && open === 1) dots += `<circle cx="${before.x}" cy="${before.y}" r="2.5" fill="${fd.ink}"/>`;
      const dash = fd.dash;
      // Off-window points are drawn for continuity, so the line is cut at the edges of the plot.
      out += `<g data-i="${n}" class="one"><path d="${path}" fill="none" stroke="${fd.ink}" stroke-width="2" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>${dots}</g>`;
    });
    for (const al of d.alerts) if (al.t >= from && al.t <= to) out += `<path d="M${X(al.t)} 6v${hh - 28}" stroke="var(--${al.severity === 'info' || al.severity === 'warning' ? 'warn' : 'bad'})" stroke-dasharray="2 3"><title>${esc(al.title)}, ${esc(moment(al.t))}</title></path>`;
    return { body: out, X, Ys: Y };
  }

  /* ── where it went: drawn from the positions alone, so it needs no map service ── */
  function trackPicture(d) {
    const lat0 = d.track[0][1] * Math.PI / 180, P = d.track.map(p => [p[2] * Math.cos(lat0) * 111320, -p[1] * 110574]);
    let km = 0; const rad = Math.PI / 180;
    for (let i = 1; i < P.length; i++) { const a = d.track[i - 1], b = d.track[i], s = Math.hypot((b[2] - a[2]) * rad * Math.cos(a[1] * rad), (b[1] - a[1]) * rad) * 6371009; if (s > 25) km += s / 1000; }
    const xs = P.map(p => p[0]), ys = P.map(p => p[1]), min = (a) => a.reduce((x, y) => Math.min(x, y)), max = a => a.reduce((x, y) => Math.max(x, y));
    const w = 520, hh = 380, size = Math.max((max(xs) - min(xs)) / (w - 80), (max(ys) - min(ys)) / (hh - 90), 1);
    if ((max(xs) - min(xs)) < 60 && (max(ys) - min(ys)) < 60) return null; // it never moved
    const cx = (max(xs) + min(xs)) / 2, cy = (max(ys) + min(ys)) / 2;
    const at2 = P.map(p => [w / 2 + (p[0] - cx) / size, hh / 2 - 8 + (p[1] - cy) / size]);
    const bar = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000].find(m => m / size >= 60) ?? 1e6;
    const all = at2.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L');
    const s = svg(w, hh, `<path d="M${all}" fill="none" stroke="var(--line)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <path class="gone" fill="none" stroke="var(--hot)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${at2[0][0]}" cy="${at2[0][1]}" r="4" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.5"/><circle class="here" r="7" fill="var(--hot)" stroke="var(--paper)" stroke-width="2.5"/>
      <path d="M20 ${hh - 18}h${bar / size}" stroke="var(--ink)" stroke-width="1.5"/><text x="20" y="${hh - 25}">${bar >= 1000 ? `${bar / 1000} km` : `${bar} m`}</text><text x="${w - 20}" y="26" text-anchor="end">North ↑</text>`);
    s.removeAttribute('height');
    const gone = s.querySelector('.gone'), here = s.querySelector('.here'), times = d.track.map(p => p[0]);
    return { el: s, km, move(t) {
      const i = Math.max(0, at(times, t)), n = Math.min(i + 1, at2.length - 1), k = n > i ? Math.min(1, Math.max(0, (t - times[i]) / (times[n] - times[i]))) : 0;
      const p = [at2[i][0] + (at2[n][0] - at2[i][0]) * k, at2[i][1] + (at2[n][1] - at2[i][1]) * k];
      const from = Math.max(0, i - 400); // the recent part, so long journeys stay readable
      gone.setAttribute('d', `M${at2.slice(from, i + 1).concat([p]).map(q => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join('L')}`);
      here.setAttribute('cx', p[0]); here.setAttribute('cy', p[1]);
    } };
  }

  /* ── daily rhythm: one row per day, one cell per hour ── */
  const WEEKS = 62; // days; from here on one row is a week
  function rhythm(d, fd) {
    const cells = new Map(); let lo = Infinity, hi = -Infinity;
    const off = offset(R.from);
    const d0 = Math.floor((R.from + off) / DAY), d1 = Math.floor((R.to + off) / DAY), per = d1 - d0 >= WEEKS ? 7 : 1, rows = Math.ceil((d1 - d0 + 1) / per);
    d.t.forEach((t, i) => { if (fd.v[i] == null) return; const w = t + off, k = Math.floor((Math.floor(w / DAY) - d0) / per) * 24 + Math.floor((((w % DAY) + DAY) % DAY) / HOUR); const c = cells.get(k) ?? { s: 0, n: 0 }; c.s += fd.v[i]; c.n++; cells.set(k, c); });
    for (const c of cells.values()) { lo = Math.min(lo, c.s / c.n); hi = Math.max(hi, c.s / c.n); }
    const rh = rows > 40 ? 8 : rows > 16 ? 14 : 22, cw = 18.5;
    let out = '';
    for (const x of [0, 6, 12, 18]) out += `<text x="${58 + x * cw}" y="11">${String(x).padStart(2, '0')}:00</text>`;
    for (let r = 0; r < rows; r++) {
      if (r % Math.ceil(14 / rh) === 0) out += `<text x="50" y="${20 + r * rh + rh / 2 + 4}" text-anchor="end">${esc(day((d0 + r * per) * DAY - off + 12 * HOUR))}</text>`;
      for (let x = 0; x < 24; x++) {
        const c = cells.get(r * 24 + x), v = c && c.s / c.n;
        out += `<rect x="${58 + x * cw}" y="${20 + r * rh}" width="${cw - 1.5}" height="${rh - 1.5}" fill="${c ? fd.ink : 'var(--soft)'}" fill-opacity="${c ? (0.1 + 0.9 * (hi > lo ? (v - lo) / (hi - lo) : 0.5)).toFixed(2) : 1}">${c ? `<title>${esc(per > 1 ? `Week from ${day((d0 + r * per) * DAY - off + 12 * HOUR)}, ${String(x).padStart(2, '0')}:00` : moment(((d0 + r) * 24 + x) * HOUR - off))}: ${value(v, hi - lo)} ${esc(fd.unit)}</title>` : ''}</rect>`;
      }
    }
    const s = svg(58 + 24 * cw, 22 + rows * rh, out); s.removeAttribute('height'); return s;
  }

  /* ── who was reporting when ── */
  function reliability() {
    const end = asked.to; // silence at the end counts, even where the graphs stop earlier
    const cell = Math.max(HOUR, ...devices.map(d => d.bucketMs), (end - R.from) / 120), n = Math.max(1, Math.ceil((end - R.from) / cell)), W = 760, rh = 26, cw = (W - 260) / n;
    let out = ''; const score = [];
    devices.forEach((d, r) => {
      const heard = new Set(d.t.map(t => Math.min(n - 1, Math.floor((t - R.from) / cell)))), first = Math.max(0, Math.min(n - 1, Math.floor((Math.min(d.device.since, d.t[0] ?? Infinity) - R.from) / cell))), y = 4 + r * rh;
      const pct = heard.size / (n - first) * 100; score.push(pct);
      out += `<text x="0" y="${y + 14}" style="font-size:12px;fill:var(--ink)">${esc(d.device.name.length > 26 ? `${d.device.name.slice(0, 25)}…` : d.device.name)}</text>`;
      for (let i = first; i < n; i++) out += `<rect x="${(180 + i * cw).toFixed(1)}" y="${y}" width="${Math.max(0.6, cw - (cw > 4 ? 1 : 0)).toFixed(1)}" height="19" fill="var(--${heard.has(i) ? 'ink' : 'soft'})" ${heard.has(i) ? 'fill-opacity=".72"' : ''}><title>${esc(moment(R.from + i * cell))}: ${heard.has(i) ? 'reporting' : 'no signal'}</title></rect>`;
      out += `<text x="${W}" y="${y + 14}" text-anchor="end" style="font-size:13px;fill:var(--ink)">${pct >= 99.95 ? 100 : pct.toFixed(1)}%</text>`;
    });
    const H = 8 + devices.length * rh, s = svg(W, H + 14, `${out}<text x="180" y="${H + 10}">${esc(moment(R.from))}</text><text x="${W - 80}" y="${H + 10}" text-anchor="end">${esc(moment(end))}</text>`); s.removeAttribute('height'); s.style.minWidth = '560px';
    return h('section', { class: 'part' }, h('h2', { text: devices.length > 1 ? 'Who was reporting' : 'When it was reporting' }), h('p', { class: 'dim', text: `Each block is ${long(cell)}. Dark means at least one reading arrived, light means no signal; the figure is the share of blocks with data.` }), h('div', { class: 'scroll' }, s));
  }

  /* ── the same measurement on several devices ── */
  function sideBySide() {
    const groups = new Map();
    for (const d of devices) for (const fd of d.fields) { if (ANGLE.test(fd.key)) continue; const k = `${fd.key}|${fd.unit}`; groups.set(k, [...(groups.get(k) ?? []), { d, fd }]); }
    const shared = [...groups.values()].filter(g => g.length > 1).slice(0, 6);
    if (!shared.length) return null;
    return h('section', { class: 'part' }, h('h2', { text: 'Side by side' }), h('p', { class: 'dim', text: 'The line runs from the lowest to the highest reading; the dot is the average.' }), h('div', { class: 'pair', style: 'margin-top:20px' }, shared.map(g => {
      g.sort((a, b) => b.fd.avg - a.fd.avg);
      const lo = Math.min(...g.map(x => x.fd.lo[x.fd.min])), hi = Math.max(...g.map(x => x.fd.hi[x.fd.max])), W = 520, X = v => 176 + (hi > lo ? (v - lo) / (hi - lo) : 0.5) * (W - 276);
      const s = svg(W, g.length * 34 + 8, g.map(({ d, fd }, i) => { const y = 20 + i * 34; return `<text x="0" y="${y + 4}" style="font-size:12.5px;fill:var(--ink)">${esc(d.device.name.length > 24 ? `${d.device.name.slice(0, 23)}…` : d.device.name)}</text><line x1="${X(fd.lo[fd.min])}" x2="${X(fd.hi[fd.max])}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="7" stroke-linecap="round"/><circle cx="${X(fd.avg)}" cy="${y}" r="6" fill="${g[0].fd.ink}"><title>${value(fd.lo[fd.min], hi - lo)} to ${value(fd.hi[fd.max], hi - lo)}</title></circle><text x="${W}" y="${y + 4}" text-anchor="end" style="font-size:13px;fill:var(--ink)">${value(fd.avg, hi - lo)} ${esc(fd.unit)}</text>`; }).join('')); s.removeAttribute('height');
      return h('div', {}, h('h3', { text: g[0].fd.label }), s);
    })));
  }

  /* ── which measurements move together: Orion worked the links out when it made the report ── */
  function scatter(d, a, b) {
    const W = 520, H = 300, ax = a.lo[a.min], bx = b.lo[b.min], X = v => 52 + ((v - ax) / a.spread) * (W - 72), Y = v => 10 + (1 - (v - bx) / b.spread) * (H - 56);
    const both = []; for (let i = 0; i < d.t.length; i++) if (a.v[i] != null && b.v[i] != null) both.push(i);
    let out = '';
    for (const v of valueTicks(bx, bx + b.spread, 4)) out += `<line x1="52" x2="${W - 20}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="46" y="${Y(v) + 4}" text-anchor="end">${value(v, b.spread)}</text>`;
    for (const v of valueTicks(ax, ax + a.spread, 5)) out += `<text x="${X(v)}" y="${H - 28}" text-anchor="middle">${value(v, a.spread)}</text>`;
    for (let k = 0, step = Math.max(1, Math.floor(both.length / 900)); k < both.length; k += step) out += `<circle cx="${X(a.v[both[k]]).toFixed(1)}" cy="${Y(b.v[both[k]]).toFixed(1)}" r="2.4" fill="${b.ink}" fill-opacity=".35"/>`;
    const s = svg(W, H, `${out}<text x="${W - 20}" y="${H - 6}" text-anchor="end">${esc(a.label)}${a.unit ? ` (${esc(a.unit)})` : ''} →</text><text x="52" y="${H - 6}">↑ ${esc(b.label)}${b.unit ? ` (${esc(b.unit)})` : ''}</text>`); s.removeAttribute('height');
    return s;
  }
  let edit = null; // only Orion's own preview sets this: { mode, pairs, max }
  const same = (p, q) => (p[0] === q[0] && p[1] === q[1]) || (p[0] === q[1] && p[1] === q[0]);
  function links(d) {
    const cards = d.links?.cards ?? [], can = edit && d.fields.length > 1;
    return h('div', { class: 'links' }, h('h3', { text: 'What moves together' }), h('p', { class: 'dim', text: d.links?.note ?? 'No pairs chosen. Add one, or let Orion choose.' }),
      can && h('p', { class: 'screen tip', text: `Click a name to compare something else.${edit.mode === 'mine' && devices.length > 1 ? ' Your pairs are used for every device in this report.' : ''}` }),
      cards.length > 0 && h('div', { class: 'pair' }, cards.map((c, i) => {
        const a = d.fields.find(x => x.key === c.a), b = d.fields.find(x => x.key === c.b);
        return h('div', {}, c.tag && h('small', { class: 'tag', text: c.tag }), can && chooser(d, cards, c, i), h('h3', { class: can ? 'paper-only' : null, text: c.title }), h('p', { class: 'dim', text: c.text }), c.plot && a?.spread > 0 && b?.spread > 0 && scatter(d, a, b));
      })),
      can && h('div', { class: 'screen tools' },
        h('button', { type: 'button', 'data-k': 'add', disabled: listed(cards).length >= edit.max || cards.length >= d.fields.length * (d.fields.length - 1) / 2, onclick: () => tell(d, listed(cards), true), text: '+ Add a pair' }),
        edit.mode === 'mine' && h('button', { type: 'button', 'data-k': 'auto', onclick: () => parent.postMessage({ orion: 'pairs', mode: 'auto' }, '*'), text: 'Let Orion choose' }),
        listed(cards).length >= edit.max && h('small', { class: 'dim', text: `${edit.max} pairs is the most a report can hold.` })));
  }
  /** The pairs being edited: the chosen ones, or, until something is chosen, the ones Orion shows on this device. */
  const listed = cards => (edit.mode === 'mine' ? edit.pairs : cards.map(c => [c.a, c.b]));
  const tell = (d, pairs, add) => parent.postMessage({ orion: 'pairs', mode: 'mine', pairs, add: !!add, device: d.device.id }, '*');
  function chooser(d, cards, c, i) {
    const list = listed(cards), at = list.findIndex(p => same(p, [c.a, c.b]));
    const name = x => (d.fields.some(o => o !== x && o.label === x.label) ? `${x.label} (${x.key})` : x.label);
    const side = n => {
      const now = [c.a, c.b][n], other = [c.a, c.b][1 - n];
      const pick = h('select', { 'data-k': `${i}.${n}`, 'aria-label': `Pair ${i + 1}, ${n ? 'second' : 'first'} measurement`, onchange: () => tell(d, list.map((p, k) => (k !== at ? p : n ? [c.a, pick.value] : [pick.value, c.b]))) },
        d.fields.map(x => h('option', { value: x.key, selected: x.key === now, disabled: x.key !== now && (x.key === other || list.some((p, k) => k !== at && same(p, [x.key, other]))), text: name(x) })));
      return pick;
    };
    return h('div', { class: 'choose screen' }, side(0), h('span', { text: 'and' }), side(1),
      h('button', { type: 'button', 'data-k': `${i}.x`, 'aria-label': `Remove ${c.title}`, title: 'Remove this pair', onclick: () => tell(d, list.filter((_, k) => k !== at)), text: '×' }));
  }
  /** New pairs from Orion, put in place without redrawing the page, so nothing jumps. */
  function relink(m) {
    const more = edit && m.edit.pairs.length > edit.pairs.length && m.edit.added;
    edit = m.edit;
    for (const d of devices) {
      const old = document.querySelector(`#d${d.device.id} .links`); if (!old || !(d.device.id in m.links)) continue;
      const k = old.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      d.links = m.links[d.device.id];
      const fresh = links(d); old.replaceWith(fresh);
      if (more && m.edit.added === d.device.id) { const s = [...fresh.querySelectorAll('.choose')].pop(); s?.querySelector('select').focus({ preventScroll: true }); s?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' }); }
      else if (k) (fresh.querySelector(`[data-k="${k}"]`) ?? fresh.querySelector('[data-k="add"]'))?.focus({ preventScroll: true });
    }
  }

  /* ── moments worth a look, worked out from the readings ── */
  function moments(d) {
    const out = [];
    const kinds = new Map(); for (const a of d.alerts) { const k = kinds.get(a.title); if (k) k.n++; else kinds.set(a.title, { a, n: 1 }); }
    for (const { a, n } of [...kinds.values()].slice(0, 4)) out.push({ t: a.t, tone: a.severity === 'info' || a.severity === 'warning' ? 'warn' : 'bad', text: `${a.title}${n > 1 ? `, ${n} times` : ''}` });
    const g = d.gaps.reduce((x, y) => (!x || y[1] - y[0] > x[1] - x[0] ? y : x), null);
    if (g) out.push({ t: g[0], tone: 'warn', text: `No signal for ${long(g[1] - g[0])}` });
    for (const fd of d.fields.filter(x => x.spread).slice(0, 3)) out.push({ t: d.t[fd.max], text: `${fd.label} peaked at ${value(fd.hi[fd.max], fd.spread)}${fd.unit ? ` ${fd.unit}` : ''}` });
    return out.slice(0, 8);
  }
  const momentList = (list, target) => h('ul', { class: 'moments' }, list.map(m => h('li', {}, h('button', { type: 'button', onclick: () => {
    const span = Math.min(R.to - R.from, Math.max((R.to - R.from) / 6, HOUR));
    zoom(m.t - span / 2, m.t + span / 2); seek(m.t);
    (m.deviceId && document.getElementById(`d${m.deviceId}`) || target?.())?.scrollIntoView({ behavior: still ? 'auto' : 'smooth' });
  } }, !m.told && h('small', {}, m.tone && h('i', { class: m.tone }), m.t ? moment(m.t) : 'Whole period'), m.text))));

  /* ── page ── */
  const mark = '<circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" stroke-width="2.25"/><circle cx="14" cy="14" r="6.5" fill="none" stroke="currentColor" stroke-width="2" opacity=".4"/><circle cx="14" cy="14" r="2.5" fill="currentColor"/>';
  const icon = () => { const s = svg(28, 28, mark); s.setAttribute('width', 22); s.setAttribute('height', 22); return s; };
  const total = devices.reduce((s, d) => s + d.total, 0);
  const lanes = [], movers = [], tables = [], players = [];

  const top = h('div', { class: 'top' }, h('b', {}, icon(), R.org || 'Orion'), h('div', {},
    h('button', { type: 'button', onclick: () => { root.classList.toggle('dark'); draw(); } , text: 'Light or dark' }),
    h('button', { type: 'button', onclick: () => print(), text: 'Save as PDF' })));

  const main = h('main', {});
  /** Says what the graphs leave out, so a shorter axis is never a surprise. */
  function emptyEnds() {
    const head = R.from > asked.from, tail = R.to < asked.to; if (!head && !tail) return '';
    const times = devices.flatMap(d => (d.t.length ? [d.t[0], d.t[d.t.length - 1]] : [])).concat(devices.flatMap(d => (d.track.length ? [d.track[0][0], d.track[d.track.length - 1][0]] : [])));
    const first = moment(Math.min(...times)), last = moment(Math.max(...times));
    return head && tail ? `Readings run from ${first} to ${last}. The graphs show that part, and leave out the empty time around it.`
      : head ? `The first reading in this period is from ${first}, so the graphs start there.` : `The last reading arrived ${last}, so the graphs end there.`;
  }
  const story = R.story;
  main.append(h('section', { class: 'cover' },
    h('p', { class: 'dim', text: `${R.title}. ${day(asked.from)} ${clock(asked.from)} to ${day(asked.to)} ${clock(asked.to)}` }),
    h('h1', { class: (story?.headline || R.headline).length > 62 ? 'long' : null, text: story?.headline || R.headline }),
    h('p', { class: 'lede', text: story?.summary || R.summary }),
    R.note && h('p', { class: 'lede note', text: R.note }),
    story?.advice && h('p', { class: 'advice', text: story.advice }),
    emptyEnds() && h('p', { class: 'by dim', text: emptyEnds() }),
    story && h('p', { class: 'by dim', text: 'Written by Orion, calculated from these readings. They were not shared with any AI service.' }),
    momentList(story?.highlights?.length ? story.highlights.map(m => ({ ...m, told: !m.tone, text: devices.length > 1 ? `${m.device}: ${m.text}` : m.text })) : devices.length === 1 ? moments(devices[0]) : devices.flatMap(d => moments(d).filter(m => m.tone).slice(0, 2).map(m => ({ ...m, deviceId: d.device.id, text: `${d.device.name}: ${m.text}` }))).slice(0, 8), () => document.querySelector('.device'))));

  if (devices.length > 1) main.append(h('nav', { 'aria-label': 'Devices' }, devices.map(d => h('a', { href: `#d${d.device.id}`, onclick: e => { e.preventDefault(); document.getElementById(`d${d.device.id}`).scrollIntoView({ behavior: still ? 'auto' : 'smooth' }); } }, d.device.name, h('small', { text: `${d.total.toLocaleString('en-GB')} readings` })))));
  if (show.reliability && total) main.append(reliability());
  if (show.side && devices.length > 1) { const s = sideBySide(); if (s) main.append(s); }

  devices.forEach((d, n) => {
    const sec = h('section', { class: `device${devices.length > 1 ? '' : ' first'}`, id: `d${d.device.id}` }, h('header', {}, h('div', {}, h('h2', { text: d.device.name }), h('p', { class: 'dim', text: d.device.description || d.device.category })),
      h('p', { class: 'dim num', text: `${d.total.toLocaleString('en-GB')} readings${d.device.serial ? `, serial ${d.device.serial}` : ''}` })));
    main.append(sec);
    if (!d.t.length) { sec.append(h('p', { class: 'dim', text: 'This device sent nothing in this period.' })); return; }
    const stage = h('div', { class: 'stage' });
    if (d.fields.length) { stage.append(transport(d, stage)); sec.append(h('p', { class: 'hint dim', text: 'Press Play to watch the period unfold. Drag across a graph to zoom in.' }), stage); }
    const share = R.graphs === 'normalized';
    if (share || R.graphs === 'overlaid') {
      if (d.fields.length) {
        const plot = h('div', { class: 'plot', role: 'img', 'aria-label': `${d.fields.map(x => x.label).join(', ')} on one graph` });
        const lane = { d, all: d.fields, share, plot, front: -1 };
        lane.nows = d.fields.map(() => h('b', { class: 'num' }));
        lane.keys = d.fields.map((fd, i) => h('li', { title: `${value(fd.lo[fd.min], fd.spread)} to ${value(fd.hi[fd.max], fd.spread)} ${fd.unit}`, onpointerenter: () => bring(lane, i), onpointerleave: () => bring(lane, -1) },
          swatch(d.fields, i), h('span', { text: fd.label }), lane.nows[i]));
        stage.append(h('div', { class: 'lane all' }, h('div', {}, h('ul', {}, lane.keys), h('p', { class: 'before dim', text: share ? 'Each line runs from its own lowest (0%) to its own highest (100%).' : 'All lines share one scale.' })), plot));
        lanes.push(lane); pointer(lane);
      }
    } else for (const fd of d.fields) {
      const now = h('div', { class: 'now' }), plot = h('div', { class: 'plot', role: 'img', 'aria-label': `${fd.label}: lowest ${value(fd.lo[fd.min], fd.spread)}, average ${value(fd.avg, fd.spread)}, highest ${value(fd.hi[fd.max], fd.spread)} ${fd.unit}` });
      stage.append(h('div', { class: 'lane' }, h('div', {}, h('div', { class: 'name' }, h('i', { style: `background:${fd.ink}` }), fd.label), now,
        !ANGLE.test(fd.key) && h('dl', {}, h('dt', { text: 'Low' }), h('dd', { text: value(fd.lo[fd.min], fd.spread) }), h('dt', { text: 'Average' }), h('dd', { text: value(fd.avg, fd.spread) }), h('dt', { text: 'High' }), h('dd', { text: value(fd.hi[fd.max], fd.spread) })), before(d, fd)), plot));
      const lane = { d, fd, now, plot };
      lanes.push(lane); pointer(lane);
    }
    const pair = h('div', { class: 'pair' });
    const tr = show.track && d.track.length > 1 && trackPicture(d);
    if (tr) {
      movers.push(tr);
      (d.fields.length ? stage : sec).append(h('div', { class: 'lane track' }, h('div', {}, h('div', { class: 'name', text: 'Where it went' }), h('p', { class: 'before dim', text: `About ${tr.km < 10 ? tr.km.toFixed(1) : Math.round(tr.km).toLocaleString('en-GB')} km` })), tr.el));
    }
    const hourAt = t => Math.floor((t + offset(R.from)) / HOUR);
    if (show.rhythm && d.fields.length && hourAt(d.t[0]) === hourAt(d.t[d.t.length - 1])) pair.append(h('div', { class: 'rhythm' }, h('h3', { text: 'Hour by hour' }), h('p', { class: 'dim', text: R.tooShort })));
    else if (show.rhythm && d.fields.length) {
      // Everything somebody chose gets its own picture; what Orion chose starts the list, and the rest are one click away.
      const wanted = (d.hours ?? []).map(p => ({ at: d.fields.findIndex(x => x.key === p.key), why: p.why })).filter(p => p.at >= 0), starts = R.hours?.length && wanted.length ? wanted : [wanted[0] ?? { at: 0, why: '' }];
      for (const start of starts) {
      const box = h('div', { class: 'rhythm' }), hold = h('div'), pick = h('select', { 'aria-label': 'Parameter', onchange: () => { hold.replaceChildren(rhythm(d, d.fields[pick.value])); label(); } }, d.fields.map((x, i) => h('option', { value: i, text: x.label })));
      const why = h('p', { class: 'dim' });
      const label = () => { box.querySelector('.paper-only').textContent = `: ${d.fields[pick.value].label}`; why.textContent = +pick.value === start.at ? start.why : 'Chosen by you.'; };
      pick.value = start.at; hold.append(rhythm(d, d.fields[start.at]));
      pick.style.cssText = 'background:var(--paper);border:1px solid var(--line);padding:3px 6px;font-size:13px;margin-left:8px';
      box.append(h('h3', {}, 'Hour by hour', h('span', { class: 'paper-only' }), pick), h('p', { class: 'dim', text: `${Math.floor((R.to + offset(R.from)) / DAY) - Math.floor((R.from + offset(R.from)) / DAY) >= WEEKS ? 'Each row is a week. ' : ''}Stronger colour means a higher average. Empty hours had no readings.` }), why, hold);
      label(); pair.append(box);
      }
    }
    if (pair.children.length) sec.append(pair);
    if (d.links || R.editable && show.together && d.fields.length > 1) sec.append(links(d));
    if (show.readings) sec.append(table(d));
  });
  const grouped = devices.some(d => d.bucketMs);
  // The file holds the readings; a printed page or PDF only shows what was drawn from them, so each says its own truth.
  main.append(h('footer', {}, h('p', {}, `Made with Orion by Vortan on ${exact(R.created)}. Times are in ${R.tz}. `,
    h('span', { class: 'screen', text: `${grouped ? 'Long periods are grouped; every group keeps its lowest and highest reading.' : `All ${total.toLocaleString('en-GB')} readings are inside this file.`} It works without an internet connection and sends nothing anywhere.` }),
    h('span', { class: 'paper-only', text: `The graphs are drawn from ${total.toLocaleString('en-GB')} readings${grouped ? ', grouped to fit, with every low and high kept' : ''}. Single readings are not listed here; the CSV export in Orion has every one.` }))));

  function swatch(fds, i) {
    const dash = fds[i].dash, s = svg(22, 8, `<path d="M0 4h22" stroke="${fds[i].ink}" stroke-width="3"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
    s.setAttribute('width', 22); return s;
  }
  /** One line forward, the others faded, so it can be followed through the crowd. */
  function bring(l, i) {
    if (l.front === i) return; l.front = i;
    l.plot.querySelectorAll('.one').forEach(g => { g.style.opacity = i < 0 || +g.dataset.i === i ? 1 : 0.15; });
    l.keys.forEach((k, n) => k.classList.toggle('on', n === i));
  }
  function before(d, fd) {
    const p = d.prev?.[fd.key]; if (!show.compare || !p || p.length < 6 || ANGLE.test(fd.key)) return null;
    const avg = p.reduce((s, x) => s + x[1], 0) / p.length, diff = fd.avg - avg;
    return h('p', { class: 'before dim', text: Math.abs(diff) < fd.spread * 0.01 ? 'Same average as the period before' : `${value(Math.abs(diff), fd.spread)} ${fd.unit === '%' ? 'points' : fd.unit} ${diff > 0 ? 'above' : 'below'} the period before (dashed)`.replace('  ', ' ') });
  }

  /* ── every reading ── */
  function table(d) {
    let page = 0; const size = 12, pages = Math.ceil(d.t.length / size);
    const body = h('tbody'), where = h('span', { class: 'dim num' }), cols = d.fields;
    const text = R.devices.find(x => x.device.id === d.device.id).fields.filter(x => x.kind === 'text');
    const show = (p, mark = -1) => {
      page = Math.max(0, Math.min(pages - 1, p));
      body.replaceChildren(...Array.from({ length: Math.min(size, d.t.length - page * size) }, (_, k) => { const i = page * size + k;
        return h('tr', { class: i === mark ? 'at' : null }, h('td', { class: 'num', text: exact(d.t[i]) }), cols.map(c => h('td', { class: 'r', text: value(c.v[i], c.spread) })), text.map(c => h('td', { text: d.cols[c.key][i] ?? '–' }))); }));
      where.textContent = `Page ${page + 1} of ${pages}`; back.disabled = !page; next.disabled = page >= pages - 1;
    };
    const back = h('button', { type: 'button', onclick: () => show(page - 1), text: 'Earlier' }), next = h('button', { type: 'button', onclick: () => show(page + 1), text: 'Later' });
    show(pages - 1); tables.push(t => { const i = Math.max(0, at(d.t, t)); show(Math.floor(i / size), i); });
    return h('div', { class: 'data' }, h('h3', { text: d.bucketMs ? 'The readings, grouped' : 'Every reading' }), h('p', { class: 'dim', text: d.bucketMs ? `${d.total.toLocaleString('en-GB')} readings, averaged every ${long(d.bucketMs)}.` : 'Follows the time you choose on the graphs.' }),
      h('div', { class: 'tools' }, back, next, where, h('button', { type: 'button', text: 'Copy the data out (CSV)', onclick: () => csv(d) })),
      h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Time' }), cols.map(c => h('th', { class: 'r', text: c.label + (c.unit ? ` (${c.unit})` : '') })), text.map(c => h('th', { text: c.label })))), body)));
  }
  function csv(d) {
    const src = R.devices.find(x => x.device.id === d.device.id), q = v => { let s = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [[`time (${R.tz})`, 'time (UTC)', ...src.fields.map(c => c.label + (c.unit ? ` (${c.unit})` : ''))], ...d.t.map((t, i) => [new Date(t + offset(t)).toISOString().slice(0, 19).replace('T', ' '), new Date(t).toISOString(), ...src.fields.map(c => d.cols[c.key][i])])];
    const a = h('a', { href: URL.createObjectURL(new Blob(['\uFEFF' + rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' })), download: `${d.device.name}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ── playing: each device's graphs carry their own control, and all of them share one moment in time ── */
  function transport(d, stage) {
    const go = h('button', { type: 'button', class: 'go', onclick: () => {
      if (playing) return stop();
      // Pressed low on the screen, the graphs are still below the edge: bring them up so the movement is seen.
      if (stage.getBoundingClientRect().top > innerHeight * 0.4) stage.scrollIntoView({ behavior: still ? 'auto' : 'smooth' });
      play();
    } });
    const time = h('time'), needle = h('div', { class: 'head' }), win = h('div', { class: 'win', hidden: true });
    const scrub = h('div', { class: 'scrub', role: 'slider', tabindex: 0, 'aria-label': 'Moment in time', 'aria-valuemin': R.from, 'aria-valuemax': R.to }, activity(d), needle, win);
    const reset = h('button', { type: 'button', class: 'out', text: 'Zoom out', onclick: () => zoom(R.from, R.to) });
    const place = x => { const r = scrub.getBoundingClientRect(); return R.from + Math.max(0, Math.min(1, (x - r.left) / r.width)) * (R.to - R.from); };
    scrub.addEventListener('pointerdown', e => { stop(); scrub.setPointerCapture(e.pointerId); seek(place(e.clientX)); });
    scrub.addEventListener('pointermove', e => scrub.hasPointerCapture(e.pointerId) && seek(place(e.clientX)));
    scrub.addEventListener('keydown', e => { const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (k) { e.preventDefault(); stop(); seek(head + (k * (R.to - R.from)) / 100); } });
    players.push({ stage, go, time, needle, win, scrub, reset });
    return h('div', { class: 'player' }, go, time, scrub, reset);
  }
  function glyph() {
    for (const p of players) p.go.innerHTML = playing
      ? '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z"/></svg>Pause'
      : '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M4 1.5v13l10-6.5z"/></svg>Play';
  }
  function activity(d) {
    const N = 160, bins = Array(N).fill(0); let max = 1;
    for (const t of d.t) { const i = Math.min(N - 1, Math.floor(((t - R.from) / (R.to - R.from)) * N)); if (i >= 0) max = Math.max(max, ++bins[i]); }
    let out = ''; bins.forEach((n, i) => { const y = n ? 4 + 26 * (n / max) : 1; out += `<rect x="${i * 5}" y="${36 - y}" width="3.4" height="${y}" fill="currentColor" opacity=".22"/>`; });
    for (const a of d.alerts) out += `<rect x="${((a.t - R.from) / (R.to - R.from)) * 800 - 1}" y="38" width="3" height="4" fill="var(--hot)"/>`;
    const s = svg(800, 42, out); s.setAttribute('preserveAspectRatio', 'none'); s.removeAttribute('height'); return s;
  }

  let queued = 0;
  function seek(t) { head = Math.max(R.from, Math.min(R.to, t)); if (!queued) queued = requestAnimationFrame(() => { queued = 0; showHead(); }); }
  let slow = 0;
  function showHead() {
    for (const p of players) {
      p.time.textContent = moment(head);
      p.scrub.setAttribute('aria-valuenow', Math.round(head)); p.scrub.setAttribute('aria-valuetext', moment(head));
      p.needle.style.left = `${((head - R.from) / (R.to - R.from)) * 100}%`;
    }
    for (const l of lanes) {
      if (l.all) {
        const inside = head >= view.from && head <= view.to; if (l.cross) l.cross.style.display = inside ? '' : 'none';
        const x = l.X?.(head); if (l.cross && inside) l.cross.firstChild.setAttribute('d', `M${x} 6V${l.H - 22}`);
        l.at = l.all.map((fd, n) => {
          let i = at(l.d.t, head); while (i > 0 && fd.v[i] == null) i--;
          const old = i < 0 || fd.v[i] == null || head - l.d.t[i] > fd.quiet, dot = l.cross?.children[n + 1], y = old || !l.Ys ? null : l.Ys[n](fd.v[i]);
          l.nows[n].replaceChildren(old ? '–' : value(fd.v[i], fd.spread), h('small', { text: old ? '' : ` ${fd.unit}` }));
          if (dot) { dot.style.display = y == null ? 'none' : ''; if (y != null) { dot.setAttribute('cx', x); dot.setAttribute('cy', y); } }
          return y;
        });
        continue;
      }
      let i = at(l.d.t, head); while (i > 0 && l.fd.v[i] == null) i--;
      const old = i < 0 || head - l.d.t[i] > l.fd.quiet, v = i < 0 ? null : l.fd.v[i];
      l.now.replaceChildren(old ? '–' : value(v, l.fd.spread), h('small', { text: old ? ' no signal' : ` ${l.fd.unit}` }));
      if (!l.cross) continue;
      const inside = head >= view.from && head <= view.to;
      l.cross.style.display = inside ? '' : 'none';
      if (inside) { const x = l.X(head); l.cross.firstChild.setAttribute('d', `M${x} 6V${l.H - 22}`); const dot = l.cross.lastChild; dot.style.display = old || v == null || !l.Y ? 'none' : ''; if (!old && v != null && l.Y) { dot.setAttribute('cx', x); dot.setAttribute('cy', l.Y(v)); } }
    }
    movers.forEach(m => m.move(head));
    clearTimeout(slow); slow = setTimeout(() => tables.forEach(s => s(head)), playing ? 400 : 60);
  }
  let last = 0;
  function play() { if (head >= view.to - 1 || head < view.from) head = view.from; playing = true; last = 0; glyph(); requestAnimationFrame(tick); }
  function stop() { playing = false; glyph(); }
  function tick(now) {
    if (!playing) return;
    if (last) head += ((now - last) / 24000) * (view.to - view.from); // any period plays in 24 seconds
    last = now;
    if (head >= view.to) { head = view.to; stop(); }
    showHead(); requestAnimationFrame(tick);
  }

  function zoom(from, to, on) { // on: the graph that was dragged across
    const steps = devices.map(d => d.step).filter(x => x > 0), least = Math.min(2 * MIN, ...steps.map(x => x * 20)); if (to - from < least) { const m = (from + to) / 2; from = m - least / 2; to = m + least / 2; }
    view = { from: Math.max(R.from, from), to: Math.min(R.to, to) };
    const whole = view.from <= R.from && view.to >= R.to;
    for (const l of lanes) l.out.hidden = whole || l !== on;
    for (const { reset, win } of players) {
      reset.hidden = win.hidden = whole;
      win.style.left = `${((view.from - R.from) / (R.to - R.from)) * 100}%`; win.style.width = `${((view.to - view.from) / (R.to - R.from)) * 100}%`;
    }
    draw();
  }
  function pointer(l) {
    let start = null; const band = h('div', { class: 'band', hidden: true });
    const tAt = e => { const r = l.plot.getBoundingClientRect(); return view.from + Math.max(0, Math.min(1, (e.clientX - r.left - PAD) / (r.width - PAD - 8))) * (view.to - view.from); };
    l.plot.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button) return; stop(); start = { x: e.clientX, t: tAt(e) }; seek(start.t); if (e.pointerType === 'mouse') l.plot.setPointerCapture(e.pointerId); });
    l.plot.addEventListener('pointermove', e => {
      if (playing) return; seek(tAt(e));
      if (l.at && !start) { const y = e.clientY - l.plot.getBoundingClientRect().top; let best = 16, hit = -1; l.at.forEach((v, i) => { if (v != null && Math.abs(v - y) < best) { best = Math.abs(v - y); hit = i; } }); bring(l, hit); }
      if (!start || e.pointerType !== 'mouse') return;
      const r = l.plot.getBoundingClientRect(); band.hidden = Math.abs(e.clientX - start.x) < 6; band.style.left = `${Math.min(e.clientX, start.x) - r.left}px`; band.style.width = `${Math.abs(e.clientX - start.x)}px`;
    });
    l.plot.addEventListener('pointerup', e => { const s = start; start = null; band.hidden = true; if (s && e.pointerType === 'mouse' && Math.abs(e.clientX - s.x) > 8) { const t = tAt(e); zoom(Math.min(s.t, t), Math.max(s.t, t), l); } });
    if (l.all) l.plot.addEventListener('pointerleave', () => bring(l, -1));
    l.plot.addEventListener('pointercancel', () => { start = null; band.hidden = true; });
    l.plot.addEventListener('dblclick', () => zoom(R.from, R.to));
    // The way back sits on the graph that was zoomed. It keeps its presses to itself, or the graph would start a new selection.
    l.out = h('button', { type: 'button', class: 'out', text: 'Zoom out', hidden: true, onclick: () => zoom(R.from, R.to) });
    for (const k of ['pointerdown', 'pointermove', 'pointerup', 'dblclick']) l.out.addEventListener(k, e => e.stopPropagation());
    l.band = band;
  }
  const tall = n => Math.min(560, Math.max(320, 60 + n * 27)); // as tall as its list of names
  let clips = 0;
  const clipped = (body, w, hh) => { const id = `c${++clips}`; return `<clipPath id="${id}"><rect x="${PAD}" y="0" width="${w - PAD - 8}" height="${hh - 20}"/></clipPath>${body.replace(/class="one"/g, `class="one" clip-path="url(#${id})"`)}`; };
  function draw(width) {
    for (const l of lanes) {
      if (l.all) {
        const w = Math.max(240, Math.round(width || l.plot.clientWidth)), H = tall(l.all.length), c = chartAll(l.d, l.all, w, H, view, l.share);
        const s = svg(w, H, `${clipped(c.body, w, H)}<g class="cross"><path stroke="var(--hot)" stroke-width="1.3"/>${l.all.map(fd => `<circle r="4" fill="${fd.ink}" stroke="var(--paper)" stroke-width="1.5"/>`).join('')}</g>`);
        Object.assign(l, { X: c.X, Ys: c.Ys, H, cross: s.querySelector('.cross'), front: -1 });
        l.plot.replaceChildren(s, l.band, l.out); continue;
      }
      const w = Math.max(240, Math.round(width || l.plot.clientWidth)), H = 150, c = chart(l.d, l.fd, w, H, view);
      const s = svg(w, H, `${c.body}<g class="cross"><path stroke="var(--hot)" stroke-width="1.3"/><circle r="4.500" fill="${l.fd.ink}" stroke="var(--paper)" stroke-width="2"/></g>`);
      Object.assign(l, { X: c.X, Y: c.Y, H, cross: s.querySelector('.cross') });
      l.plot.replaceChildren(s, l.band, l.out);
    }
    showHead();
  }

  /* ── a picture of the charts, for chats and slides ── */
  function picture(dark, face) {
    const css = getComputedStyle(root), was = root.classList.contains('dark'); root.classList.toggle('dark', dark);
    const inks = {}; for (const k of ['paper', 'ink', 'dim', 'line', 'soft', 'hot', 'bad', 'warn', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']) inks[k] = css.getPropertyValue(`--${k}`).trim();
    root.classList.toggle('dark', was);
    const W = 1200, many = lanes.some(l => l.all), some = lanes.slice(0, many ? 3 : 5), words = (story?.headline || R.headline).split(' '), rows = [''];
    for (const w of words) { if ((rows[rows.length - 1] + w).length > 46) rows.push(''); rows[rows.length - 1] += `${w} `; }
    const rowsOf = l => Math.ceil(l.all.length / 4), size = l => (l.all ? 440 + rowsOf(l) * 26 + (devices.length > 1 ? 28 : 0) : 190);
    const y0 = 120 + rows.length * 56, H = y0 + some.reduce((n, l) => n + size(l), 0) + 70; let down = y0;
    let out = `<rect width="${W}" height="${H}" fill="var(--paper)"/><text x="60" y="66" style="font-size:19px">${esc(R.title)}, ${esc(moment(view.from))} to ${esc(moment(view.to))}</text>`;
    rows.forEach((r, i) => { out += `<text x="58" y="${126 + i * 56}" style="font:400 54px 'Instrument Serif',Georgia,serif;fill:var(--ink);letter-spacing:-1px">${esc(r.trim())}</text>`; });
    some.forEach(l => { const y = down, LH = 190; down += size(l);
      if (l.all) {
        const top = y + (devices.length > 1 ? 28 : 0);
        out += `<line x1="60" x2="1140" y1="${y - 8}" y2="${y - 8}" stroke="var(--line)"/>${devices.length > 1 ? `<text x="60" y="${y + 18}" style="font-size:17px;font-weight:600;fill:var(--ink)">${esc(l.d.device.name)}</text>` : ''}`;
        l.all.forEach((fd, n) => { const x = 60 + (n % 4) * 272, ty = top + 20 + Math.floor(n / 4) * 26, dash = fd.dash, name = fd.label.length > 26 ? `${fd.label.slice(0, 25)}…` : fd.label;
          out += `<path d="M${x} ${ty - 5}h22" stroke="${fd.ink}" stroke-width="3.5"${dash ? ` stroke-dasharray="${dash}"` : ''}/><text x="${x + 30}" y="${ty}" style="font-size:15px;fill:var(--ink)">${esc(name)}</text>`; });
        out += `<g transform="translate(60 ${top + rowsOf(l) * 26 + 10})">${clipped(chartAll(l.d, l.all, 1080, 390, view, l.share).body, 1080, 390)}</g>`; return;
      }
      out += `<line x1="60" x2="1140" y1="${y - 8}" y2="${y - 8}" stroke="var(--line)"/><rect x="60" y="${y + 13}" width="14" height="4" fill="${l.fd.ink}"/><text x="82" y="${y + 20}" style="font-size:16px;font-weight:600;fill:var(--ink)">${esc(l.fd.label)}</text>
        <text x="60" y="${y + 68}" style="font:400 44px 'Instrument Serif',Georgia,serif;fill:var(--ink)">${value(l.fd.avg, l.fd.spread)} <tspan style="font:15px Geist,'Segoe UI',sans-serif;fill:var(--dim)">${esc(l.fd.unit)} average</tspan></text>
        <text x="60" y="${y + 98}" style="font-size:15px">${value(l.fd.lo[l.fd.min], l.fd.spread)} to ${value(l.fd.hi[l.fd.max], l.fd.spread)}</text>${devices.length > 1 ? `<text x="60" y="${y + 122}" style="font-size:15px">${esc(l.d.device.name)}</text>` : ''}
        <g transform="translate(320 ${y})">${chart(l.d, l.fd, 828, LH - 24, view).body}</g>`; });
    out += `<g transform="translate(60 ${H - 48}) scale(.8)" color="var(--hot)">${mark}</g><text x="92" y="${H - 31}" style="font-size:15px">${esc(R.org ? `${R.org}, with Orion` : 'Orion')}</text>`;
    out = out.replace(/var\(--(\w+)\)/g, (m, k) => inks[k] ?? m);
    return { w: W, h: H, svg: `<svg xmlns="${NS}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><style>${face}text{font:13px Geist,'Segoe UI',sans-serif;fill:${inks.dim}}</style>${out}</svg>` };
  }

  if (R.dark) root.classList.add('dark');
  document.body.append(top, main);
  glyph(); zoom(R.from, R.to);
  addEventListener('keydown', e => { if (e.key === 'Escape') zoom(R.from, R.to); });
  // Nothing plays unseen: scrolling away from every graph pauses it.
  const seen = new Set(), watch = new IntersectionObserver(es => { for (const e of es) seen[e.isIntersecting ? 'add' : 'delete'](e.target); if (playing && !seen.size) stop(); });
  players.forEach(p => watch.observe(p.stage));
  let width = innerWidth; addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; draw(); } });
  let kept = null;
  addEventListener('beforeprint', () => { stop(); kept = { view, dark: root.classList.contains('dark') }; root.classList.remove('dark'); draw(560); });
  addEventListener('afterprint', () => { if (kept?.dark) root.classList.add('dark'); draw(); });
  // Orion's export window shows this page as a preview and asks it to print or to draw itself.
  addEventListener('message', e => {
    if (e.source !== parent || parent === window) return;
    // The page is drawn and its typefaces are in before the print window opens, so no sheet comes out empty.
    if (e.data?.orion === 'print') Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 3000))]).then(() => requestAnimationFrame(() => setTimeout(() => { print(); parent.postMessage({ orion: 'printed' }, '*'); })));
    if (e.data?.orion === 'show') document.querySelector(e.data.part === 'hours' ? '.rhythm' : '.links')?.scrollIntoView({ behavior: still ? 'auto' : 'smooth' });
    if (e.data?.orion === 'links' && e.data.edit) relink(e.data);
    if (e.data?.orion === 'picture') parent.postMessage({ orion: 'picture', id: e.data.id, ...picture(!!e.data.dark, String(e.data.face ?? '')) }, '*');
  });
  if (parent !== window) parent.postMessage({ orion: 'ready' }, '*');
})();
