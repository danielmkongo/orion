import { fitLine, gapLimit, limits, mean, median, quantile, sorted, spread, stretches, t975, thin, together, variance } from '../core';
import { is } from '../kinds';
import { TooLittle, best, no, ok, type Info, type Mark, type Tool } from '../types';
import { DAY, dur, need, nice, num, pick, plural, round, spanOf, val, when } from './common';

const moves = (x: Info) => !is(x, 'state', 'counter', 'energy');
const limitParam = (x: Info | undefined) => [num('limit', 'Limit', NaN, { unit: x?.unit, hint: 'Empty uses the highest 5%' }), pick('side', 'Look for', 'above', [['above', 'Above the limit'], ['below', 'Below the limit']])];
const limitOf = (v: Float64Array, given: number, side: string) => (Number.isFinite(given) ? given : Number(quantile(sorted(v), side === 'below' ? 0.05 : 0.95).toPrecision(4)));

export const odd: Tool[] = [
  {
    id: 'limit', name: 'Time above or below a limit', group: 'Unusual and limits', takes: 'one', words: 'threshold exceed duration percent safe range',
    line: 'How long and how often a limit was crossed.', when: 'For food safety, comfort, overload, or any promise to stay inside a range.',
    method: 'The moment of crossing is worked out between two readings with a straight line. Time without readings is not counted.',
    params: limitParam, fit: x => (is(x, 'state', 'counter') ? no('Needs a measured value') : x.fast ? ok('') : best(is(x, 'temperature', 'humidity', 'pressure', 'level') ? 1 : 10, 'says how long a limit was crossed')),
    run: ({ x, num: n, say, tz }) => {
      need(x, 2); const side = say('side', 'above'), L = limitOf(x.v, n('limit', NaN), side), over = (v: number) => (side === 'below' ? v < L : v > L), gap = gapLimit(x); let time = 0, all = 0, times = 0, on = over(x.v[0]), from = x.t[0], longest = 0, longAt = 0; if (on) times = 1; const areas: Array<{ from: number; to: number; tone: 'warn' }> = [];
      const close = (t: number) => { if (t - from > longest) { longest = t - from; longAt = from; } areas.push({ from, to: t, tone: 'warn' }); time += t - from; };
      for (let i = 1; i < x.t.length; i++) {
        const d = x.t[i] - x.t[i - 1], b = over(x.v[i]);
        if (d > gap) { if (on) close(x.t[i - 1]); on = b; if (b) { times++; from = x.t[i]; } continue; }
        all += d; if (b !== on) { const at = x.t[i - 1] + (d * (L - x.v[i - 1])) / (x.v[i] - x.v[i - 1]); if (b) { from = at; times++; } else close(at); on = b; }
      }
      if (on) close(x.t[x.t.length - 1]); const share = all ? (100 * time) / all : 0, word = side === 'below' ? 'below' : 'above';
      return { answer: times ? `${x.label} was ${word} ${val(L, x.unit)} for ${dur(time)}, ${val(share)}% of the measured time, in ${plural(times, 'stretch', 'stretches')}.` : `${x.label} was never ${word} ${val(L, x.unit)} here.`, figures: [{ label: 'Limit', value: round(L), unit: x.unit }, { label: `Time ${word}`, value: time, kind: 'duration' }, { label: 'Share of measured time', value: round(share, 4), unit: '%' }, { label: 'Times crossed', value: times }, { label: 'Longest', value: longest, kind: 'duration', hint: longest ? when(longAt, tz, spanOf(x)) : undefined }], charts: [{ type: 'line', title: `${x.label} and the limit`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: x.label, x: x.t, y: x.v }], levels: [{ y: L, label: val(L, x.unit), tone: 'bad' }], areas: areas.slice(0, 500) }] };
    },
  },
  {
    id: 'events', name: 'Events', group: 'Unusual and limits', takes: 'one', words: 'alarm trigger list occurrences bursts',
    line: 'A list of every time a limit was crossed, with start, length and peak.', when: 'To count overloads, door openings, impacts or pump runs one by one.',
    method: 'An event starts when the limit is crossed and ends when the value comes back past it. Events closer together than the pause are one event; shorter ones than the least length are left out.',
    params: x => [...limitParam(x), num('least', 'Shortest event', 0, { unit: x?.fast ? 'ms' : 's', min: 0 }), num('pause', 'Join when closer than', nice((x?.step ?? 1000) * (x?.fast ? 40 : 2) / (x?.fast ? 1 : 1000)), { unit: x?.fast ? 'ms' : 's', min: 0 })],
    fit: x => (is(x, 'counter', 'energy') ? no('Needs a value that comes and goes') : x.fast ? best(13, 'lists every impact or burst') : ok('')),
    run: ({ x, num: n, say }) => {
      need(x, 2); const side = say('side', 'above'), L = x.kind === 'state' && !Number.isFinite(n('limit', NaN)) ? 0.5 : limitOf(x.v, n('limit', NaN), side), ms = x.fast ? 1 : 1000, over = (v: number) => (side === 'below' ? v < L : v > L), list: Array<{ a: number; b: number; peak: number; at: number }> = [], gap = Math.max(gapLimit(x), 0);
      for (let i = 0; i < x.v.length; i++) if (over(x.v[i])) {
        const last = list[list.length - 1], end = i + 1 < x.t.length && x.t[i + 1] - x.t[i] <= gap ? x.t[i + 1] : x.t[i] + x.step;
        if (last && x.t[i] - last.b <= Math.max(x.step * 0.01, n('pause', 0) * ms)) { last.b = end; if (side === 'below' ? x.v[i] < last.peak : x.v[i] > last.peak) { last.peak = x.v[i]; last.at = x.t[i]; } } else list.push({ a: x.t[i], b: end, peak: x.v[i], at: x.t[i] });
      }
      const found = list.filter(e => e.b - e.a >= n('least', 0) * ms), length = found.map(e => e.b - e.a), top = found.length ? found.reduce((a, b) => ((side === 'below' ? b.peak < a.peak : b.peak > a.peak) ? b : a)) : null;
      return { answer: top ? `${plural(found.length, 'event')} ${side} ${val(L, x.unit)}. The strongest reached ${val(top.peak, x.unit)}.` : `Nothing went ${side} ${val(L, x.unit)} here.`, figures: [{ label: 'Events', value: found.length }, { label: 'Usual length', value: found.length ? median(length) : null, kind: 'duration' }, { label: 'Longest', value: found.length ? limits(length)[1] : null, kind: 'duration' }, { label: 'Usual time between starts', value: found.length > 2 ? median(found.slice(1).map((e, i) => e.a - found[i].a)) : null, kind: 'duration' }],
        charts: [{ type: 'line', title: 'Events', x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: x.label, x: x.t, y: x.v }], levels: [{ y: L, label: val(L, x.unit), tone: 'bad' }], areas: found.slice(0, 500).map(e => ({ from: e.a, to: e.b, tone: 'warn' as const })) }],
        tables: found.length ? [{ title: found.length > 200 ? 'First 200 events' : 'Events', head: ['Start', 'Length', side === 'below' ? 'Lowest' : 'Highest'], kinds: ['time', 'duration', 'number'], rows: found.slice(0, 200).map(e => [e.a, e.b - e.a, round(e.peak)]) }] : [] };
    },
  },
  {
    id: 'unusual', name: 'Unusual readings', group: 'Unusual and limits', takes: 'one', words: 'anomaly outlier spike detection',
    line: 'Single readings that do not fit the ones around them.', when: 'To find spikes, sensor faults and brief disturbances.',
    method: 'Each reading is compared with a smooth curve through the eight on either side. Odd neighbours are left out of that curve step by step (robust local regression). The usual distance is measured robustly, so the spikes themselves do not hide it. Daily rhythm and slow drift are not flagged.',
    params: () => [num('strict', 'How far off counts', 6, { min: 2, max: 30, hint: 'In usual distances. Lower finds more' })],
    fit: x => (!moves(x) ? no('Needs a parameter that moves up and down') : x.fast ? ok('For impacts in samples use “Events” or “Envelope spectrum”.') : best(8, 'finds spikes and brief faults')),
    run: ({ x, num: n }) => {
      need(x, 25); const mid = neighbours(x.t, x.v, stretches(x)), left = x.v.map((v, i) => v - mid[i]), s = Math.max(spread(left, 0), (limits(x.v)[1] - limits(x.v)[0]) * 1e-4), k = Math.max(2, n('strict', 6)), found: number[] = [];
      // With readings in coarse steps the usual distance can be nothing at all; then a step of the sensor counts.
      const steps = sorted(x.v).filter((v, i, a) => i && v !== a[i - 1]).length, gridSteps = steps < x.v.length / 10 ? sorted(new Set(x.v) as any as number[]) : null, res = gridSteps && gridSteps.length > 1 ? median(gridSteps.slice(1).map((v, i) => v - gridSteps[i])) : 0, limit = Math.max(s * k, res * 2.5);
      for (let i = 0; i < left.length; i++) if (Math.abs(left[i]) > limit) found.push(i); const strong = [...found].sort((a, b) => Math.abs(left[b]) - Math.abs(left[a]));
      return { answer: found.length ? `${plural(found.length, 'reading does', 'readings do')} not fit. The furthest is ${val(x.v[strong[0]], x.unit)} where about ${val(mid[strong[0]], x.unit)} was expected.` : `Nothing stands out: every reading is within ${val(limit, x.unit)} of its neighbours.`, figures: [{ label: 'Unusual readings', value: found.length, tone: found.length ? 'warn' : 'good' }, { label: 'Share', value: round((100 * found.length) / x.v.length, 3), unit: '%' }, { label: 'Counts as unusual from', value: round(limit, 3), unit: x.unit }],
        charts: [{ type: 'line', title: `${x.label} with unusual readings`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v }, ...(found.length ? [{ name: 'Unusual', x: found.map(i => x.t[i]), y: found.map(i => x.v[i]), dots: true, color: 7 }] : [])] }],
        tables: found.length ? [{ title: 'Furthest off', head: ['Time', 'Reading', 'Expected'], kinds: ['time', 'number', 'number'], rows: strong.slice(0, 50).map(i => [x.t[i], round(x.v[i]), round(mid[i])]) }] : [], notes: x.bucketMs ? [`The readings were averaged over ${dur(x.bucketMs)} first, so a very short spike can be missed. Show a shorter period to be sure.`] : [] };
    },
  },
  {
    id: 'combined', name: 'Unusual combinations', group: 'Unusual and limits', takes: 'many', words: 'anomaly multivariate mahalanobis combined',
    line: 'Moments when parameters do not go together as they usually do.', when: 'When each value looks normal on its own but the combination does not, such as high current at low speed.',
    method: 'Mahalanobis distance from the usual pattern of all chosen parameters, with a robust scale. 1 in 1000 normal moments would be flagged by chance.',
    fit: (_, c) => { const m = c.chosen.filter(moves); return m.length < 2 ? no('Needs two or more parameters, chosen above the graph') : new Set(m.map(x => x.fast)).size > 1 ? no('Needs parameters of similar speed') : best(5, `watches ${m.length} parameters together`); },
    run: ({ many, tz }) => {
      const list = many.filter(s => limits(s.v)[0] < limits(s.v)[1]); if (list.length < 2) throw new TooLittle('Needs two or more parameters that change.');
      const m = together(list, 60_000), n = m.t.length, d = list.length; if (n < d * 10 + 20) throw new TooLittle(`The parameters were only heard together ${n} times. At least ${d * 10 + 20} are needed.`);
      const mid = m.v.map(v => median(v)), sc = m.v.map((v, k) => spread(v, mid[k]) || Math.sqrt(variance(v)) || 1), z = m.v.map((v, k) => Float64Array.from(v, y => Math.max(-6, Math.min(6, (y - mid[k]) / sc[k])))), real = m.v.map((v, k) => Float64Array.from(v, y => (y - mid[k]) / sc[k]));
      const C = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => { let s = 0; const a = mean(z[i]), b = mean(z[j]); for (let q = 0; q < n; q++) s += (z[i][q] - a) * (z[j][q] - b); return s / (n - 1) + (i === j ? 0.02 : 0); })), P = invert(C), dist = new Float64Array(n), who = new Uint8Array(n);
      for (let q = 0; q < n; q++) { let s = 0, top = -1; for (let i = 0; i < d; i++) { let g = 0; for (let j = 0; j < d; j++) g += P[i][j] * real[j][q]; s += real[i][q] * g; const off = (g * g) / P[i][i]; if (off > top) { top = off; who[q] = i; } } dist[q] = Math.sqrt(Math.max(0, s)); }
      const h = 2 / (9 * d), limit = Math.max(Math.sqrt(d * (1 - h + 3.09 * Math.sqrt(h)) ** 3), median(dist) * 2.5), found: number[] = []; for (let q = 0; q < n; q++) if (dist[q] > limit) found.push(q);
      const strong = [...found].sort((a, b) => dist[b] - dist[a]), tally = list.map((_, i) => found.filter(q => who[q] === i).length), most = tally.indexOf(Math.max(...tally));
      return { answer: found.length ? `${plural(found.length, 'moment')} out of ${n} ${found.length === 1 ? 'does' : 'do'} not fit the usual pattern, most often because of ${list[most].label}. The strongest was ${when(m.t[strong[0]], tz, spanOf(m))}.` : `The ${d} parameters kept their usual pattern the whole time.`, figures: [{ label: 'Unusual moments', value: found.length, tone: found.length ? 'warn' : 'good' }, { label: 'Moments compared', value: n }, ...list.map((s, i) => ({ label: `Because of ${s.label}`, value: tally[i] })).filter(f => f.value > 0).sort((a, b) => b.value - a.value).slice(0, 5)],
        charts: [{ type: 'line', title: 'Distance from the usual pattern', x: { label: 'Time', kind: 'time' }, y: { label: 'Distance' }, traces: [{ name: 'Distance', x: m.t, y: dist }], levels: [{ y: limit, label: 'Unusual', tone: 'bad' }], zero: true }], tables: found.length ? [{ title: 'Most unusual moments', head: ['Time', 'Because of', ...list.map(s => `${s.label}${s.unit ? ` (${s.unit})` : ''}`)], kinds: ['time', 'text'], rows: strong.slice(0, 50).map(q => [m.t[q], list[who[q]].label, ...m.v.map(v => round(v[q]))]) }] : [] };
    },
  },
  {
    id: 'changes', name: 'Change points', group: 'Unusual and limits', takes: 'one', words: 'shift step level regime cusum',
    line: 'Moments when the normal level moved to a new one and stayed there.', when: 'To find when a setting was changed, a part failed or a season began.',
    method: 'The period is split where two different levels explain the readings much better than one (binary segmentation). The bar is raised for readings that resemble their neighbours, so ordinary ups and downs do not count.',
    params: () => [pick('strict', 'How clear a change must be', '2', [['1', 'Slight'], ['2', 'Clear'], ['4', 'Very clear']])],
    fit: x => (!moves(x) ? no('Needs a parameter that moves up and down') : x.fast ? ok('') : best(13, 'finds when the normal level moved')),
    run: ({ x, say, tz }) => {
      need(x, 30); const d = thin(x.t, x.v, 3000), n = d.v.length, c = new Float64Array(n + 1), q = new Float64Array(n + 1); const all = mean(d.v); for (let i = 0; i < n; i++) { const e = d.v[i] - all; c[i + 1] = c[i] + e; q[i + 1] = q[i] + e * e; }
      const cost = (a: number, b: number) => q[b] - q[a] - (c[b] - c[a]) ** 2 / (b - a), least = Math.max(5, Math.floor(n / 100)), cuts: number[] = [], strict = Number(say('strict', '2'));
      const search = (a: number, b: number, deep: number) => {
        if (b - a < least * 2 || deep > 6 || cuts.length >= 20) return; let at = -1, gain = 0; const whole = cost(a, b);
        for (let i = a + least; i <= b - least; i++) { const g = whole - cost(a, i) - cost(i, b); if (g > gain) { gain = g; at = i; } }
        if (at < 0) return; const m1 = (c[at] - c[a]) / (at - a), m2 = (c[b] - c[at]) / (b - at); let near = 0, sse = 0, last = 0; for (let i = a; i < b; i++) { const r = d.v[i] - all - (i < at ? m1 : m2); sse += r * r; if (i > a) near += r * last; last = r; }
        const rho = sse ? Math.min(0.99, Math.max(0, near / sse)) : 0, noise = (sse / (b - a)) * ((1 + rho) / (1 - rho));
        if (gain > strict * noise * 3 * Math.log(n) && (m2 - m1) ** 2 > (sse / (b - a)) * 0.5 * strict) { cuts.push(at); search(a, at, deep + 1); search(at, b, deep + 1); }
      };
      search(0, n, 0); cuts.sort((a, b) => a - b); const marks = [0, ...cuts, n], levels = marks.slice(1).map((b, i) => ({ from: d.t[marks[i]], to: d.t[b - 1], v: mean(d.v.subarray(marks[i], b)) })), jumps = levels.slice(1).map((l, i) => ({ t: l.from, by: l.v - levels[i].v, a: levels[i].v, b: l.v })), big = jumps.length ? jumps.reduce((a, b) => (Math.abs(b.by) > Math.abs(a.by) ? b : a)) : null, span = spanOf(x);
      return { answer: big ? `The level changed ${jumps.length === 1 ? 'once' : `${jumps.length} times`}. The largest change was from ${val(big.a, x.unit)} to ${val(big.b, x.unit)}, ${when(big.t, tz, span)}.` : 'The normal level stayed the same over this period.', charts: [{ type: 'line', title: `Levels of ${x.label}`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v, faint: true }, { name: 'Level', x: levels.flatMap(l => [l.from, l.to]), y: levels.flatMap(l => [l.v, l.v]) }], marks: jumps.map<Mark>(j => ({ x: j.t, label: `${j.by > 0 ? '+' : '−'}${val(Math.abs(j.by), x.unit)}`, tone: 'info' })) }], tables: jumps.length ? [{ title: 'Changes', head: ['When', 'Level before', 'Level after', 'Change'], kinds: ['time', 'number', 'number', 'number'], rows: jumps.map(j => [j.t, round(j.a, 5), round(j.b, 5), round(j.by, 4)]) }] : [] };
    },
  },
  {
    id: 'control', name: 'Control chart', group: 'Unusual and limits', takes: 'one', words: 'spc shewhart sigma western electric process stable',
    line: 'Whether a process is steady, or something changed it.', when: 'For production and machines that should run the same way all the time.',
    method: 'Averages of small groups against limits at three standard deviations. The limits come from the first part of the period and the spread between neighbouring groups. Also flagged: eight groups in a row on one side of the centre, and six in a row rising or falling.',
    params: x => [num('group', 'Readings in a group', x?.fast ? 1024 : 5, { min: 1, max: 100_000 }), num('base', 'Learn the limits from the first', 50, { unit: '%', min: 10, max: 100 })],
    fit: x => (!moves(x) ? no('Needs a parameter that moves up and down') : ok('Best for a process that should hold one steady value.')),
    run: ({ x, num: n }) => {
      const g = Math.max(1, Math.round(n('group', 5))), t: number[] = [], v: number[] = []; for (const [a, b] of stretches(x)) for (let i = a; i + g <= b; i += g) { t.push(mean(x.t.subarray(i, i + g))); v.push(mean(x.v.subarray(i, i + g))); }
      if (v.length < 15) throw new TooLittle(`There are only ${v.length} groups of ${g} here; 15 are needed. Choose smaller groups or show a longer period.`);
      const k = Math.max(8, Math.round((v.length * Math.min(100, Math.max(10, n('base', 50)))) / 100)), base = v.slice(0, k), mid = mean(base), sd = mean(base.slice(1).map((y, i) => Math.abs(y - base[i]))) / 1.128, hi = mid + 3 * sd, lo = mid - 3 * sd, flags = new Map<number, string>(); let side = 0, run = 0, dir = 0, going = 0;
      v.forEach((y, i) => { const s = Math.sign(y - mid); run = s && s === side ? run + 1 : 1; side = s; const e = i ? Math.sign(y - v[i - 1]) : 0; going = e && e === dir ? going + 1 : 1; dir = e; if (y > hi || y < lo) flags.set(i, 'Outside the limits'); else if (run >= 8 && s) flags.set(i, 'Eight in a row on one side'); else if (going >= 6) flags.set(i, 'Six in a row in one direction'); });
      const near = fitLine(base.map((_, i) => i), base), out = [...flags].filter(([, w]) => w[0] === 'O').length, alike = variance(base) > 3 * sd * sd;
      return { answer: flags.size ? `Not steady: ${plural(flags.size, 'group')} of ${v.length} broke a rule, ${out} of them outside the limits.` : `Steady: all ${v.length} groups are within ${val(lo, x.unit)} and ${val(hi, x.unit)}.`, figures: [{ label: 'Centre', value: round(mid), unit: x.unit }, { label: 'Lower limit', value: round(lo), unit: x.unit }, { label: 'Upper limit', value: round(hi), unit: x.unit }, { label: 'Rules broken', value: flags.size, tone: flags.size ? 'bad' : 'good' }],
        charts: [{ type: 'line', title: 'Control chart', x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Group average', x: t, y: v }, ...(flags.size ? [{ name: 'Broke a rule', x: [...flags.keys()].map(i => t[i]), y: [...flags.keys()].map(i => v[i]), dots: true, color: 7 }] : [])], levels: [{ y: mid, label: 'Centre' }, { y: hi, label: 'Upper limit', tone: 'bad' }, { y: lo, label: 'Lower limit', tone: 'bad' }] }], tables: flags.size ? [{ title: 'Rules broken', head: ['Time', 'Value', 'Rule'], kinds: ['time', 'number', 'text'], rows: [...flags].slice(0, 100).map(([i, w]) => [t[i], round(v[i]), w]) }] : [],
        notes: alike && near.neff < base.length / 2 ? ['Neighbouring groups are much alike, so slow natural movement also breaks the rules. Larger groups help, or use “Change points” instead.'] : [] };
    },
  },
  {
    id: 'forecast', name: 'Forecast to a limit', group: 'Unusual and limits', takes: 'one', words: 'predict future when reach empty full maintenance remaining',
    line: 'When the value would reach a limit if it goes on like this.', when: 'For tanks running empty, filters clogging, batteries, or slow wear.',
    method: 'A straight line through the latest readings, carried on. Earliest and latest come from a 95% interval of the slope. If the trend is not certain, Orion says so and gives no date.',
    params: x => [num('limit', 'Limit', NaN, { unit: x?.unit, hint: x?.kind === 'level' && x.unit.trim() === '%' ? 'Empty waits for 0% or 100%' : 'The value you are waiting for' }), num('last', 'Use the last', 50, { unit: '%', min: 5, max: 100, hint: 'Share of the period the trend is taken from' })],
    fit: x => (is(x, 'state') ? no('Needs a measured value') : x.fast ? no(`Needs slow readings. Use ${x.label} RMS`) : best(is(x, 'level', 'energy') ? 3 : 18, is(x, 'level') ? 'says when it will be empty or full' : 'says when a limit will be reached')),
    run: ({ x, num: n, tz }) => {
      need(x, 10); const typed = n('limit', NaN); const from = x.t[x.t.length - 1] - (spanOf(x) * Math.min(100, Math.max(5, n('last', 50)))) / 100; let a = 0; while (x.t[a] < from) a++; a = Math.min(a, x.t.length - 8);
      // A tank that was filled, or a meter set back, starts afresh there: the line is taken from after that jump.
      let jump = 0, big = 0, moves = 0; for (let i = a + 1; i < x.v.length; i++) { const s = x.v[i] - x.v[i - 1]; moves += s; if (Math.abs(s) > Math.abs(big)) { big = s; jump = i; } } const [low, high] = limits(x.v.subarray(a)), fresh = Math.abs(big) > (high - low) * 0.4 && (moves - big) * big < 0 && x.t.length - jump >= 10 ? jump : 0; if (fresh) a = fresh;
      const d = thin(x.t.subarray(a), x.v.subarray(a), 4000), f = fitLine(d.t, d.v), T = x.t[x.t.length - 1], m = t975(f.neff - 2) * f.se, now = f.at + f.slope * (T - f.mt), L = Number.isFinite(typed) ? typed : x.kind === 'level' && x.unit.trim() === '%' ? (f.slope < 0 ? 0 : 100) : NaN, sure = Math.abs(f.slope) > m, span = T - d.t[0], at = (t: number, s = f.slope) => f.at + s * (t - f.mt);
      const reach = (s: number) => (Number.isFinite(L) && (L - now) * s > 0 ? T + (L - now) / s : null), hit = sure ? reach(f.slope) : null, early = sure ? reach(f.slope + Math.sign(f.slope) * m) : null, late = sure ? reach(f.slope - Math.sign(f.slope) * m) : null, end = Math.min(hit ? (hit - T) * 1.25 + T : T + span, T + span * 4), tr = [T, end];
      return { answer: !Number.isFinite(L) ? 'Type the limit you are waiting for.' : (now - L) * (at(d.t[0]) - L) <= 0 && sure && !hit ? `${x.label} has already passed ${val(L, x.unit)}.` : !sure ? `No forecast: ${x.label} shows no certain trend in the last ${dur(span)}.` : !hit ? `${x.label} is moving away from ${val(L, x.unit)}, so it will not get there like this.` : `${x.label} reaches ${val(L, x.unit)} around ${when(hit, tz)}, in ${dur(hit - T)}${early && late ? ` (between ${dur(early - T)} and ${dur(late - T)})` : ''}, if it goes on like this.`,
        figures: [{ label: 'Now (on the line)', value: round(now, 4), unit: x.unit }, { label: 'Change per day', value: round(f.slope * DAY, 4), unit: x.unit }, { label: 'Expected', value: hit, kind: 'time' }, { label: 'Earliest', value: early, kind: 'time' }, { label: 'Latest', value: late, kind: 'time' }],
        charts: [{ type: 'line', title: 'Forecast', x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v, faint: true }, { name: 'Trend', x: [d.t[0], T], y: [at(d.t[0]), now] }, { name: 'Forecast', x: tr, y: tr.map(t => now + f.slope * (t - T)), lo: tr.map(t => now + (f.slope - m) * (t - T)), hi: tr.map(t => now + (f.slope + m) * (t - T)), dash: true, color: 1 }], levels: Number.isFinite(L) ? [{ y: L, label: val(L, x.unit), tone: 'bad' }] : [] }], notes: [...(fresh ? [`The value jumped by ${val(Math.abs(big), x.unit)} on ${when(x.t[fresh], tz)}, so only the readings after that are used.`] : []), ...(hit && hit - T > span * 3 ? [`This looks ${dur(hit - T)} ahead from only ${dur(span)} of readings, so take it as a rough idea.`] : [])] };
    },
  },
];

/** What the readings around each one lead to expect: a small curve through them that gives little weight to odd ones. */
export function neighbours(t: Float64Array, v: Float64Array, parts: Array<[number, number]>, reach = 8): Float64Array {
  const out = Float64Array.from(v), w = new Float64Array(2 * reach + 1), r = new Float64Array(2 * reach + 1), box = new Float64Array(2 * reach + 1);
  // Sorting a handful of numbers in place, a quarter of a million times.
  const mids = (x: Float64Array, from: number, n: number) => { for (let i = 0; i < n; i++) { const y = x[from + i]; let j = i - 1; while (j >= 0 && box[j] > y) { box[j + 1] = box[j]; j--; } box[j + 1] = y; } return n % 2 ? box[n >> 1] : (box[n / 2 - 1] + box[n / 2]) / 2; };
  for (const [a, b] of parts) for (let i = a; i < b; i++) {
    const lo = Math.max(a, i - reach), hi = Math.min(b - 1, i + reach), n = hi - lo + 1; if (n < 7) { out[i] = mids(v, lo, n); continue; }
    const curve = i - lo >= 5 && hi - i >= 5, scale = Math.max(t[hi] - t[i], t[i] - t[lo]) || 1, mid = mids(v, lo, n); let guess = mid, slope = 0, bend = 0;
    for (let turn = 0; turn < 4; turn++) {
      for (let j = 0; j < n; j++) { const u = (t[lo + j] - t[i]) / scale; r[j] = Math.abs(v[lo + j] - guess - slope * u - bend * u * u); }
      const s = 4.5 * Math.max(mids(r, 0, n), 1e-12 * (Math.abs(mid) + 1)); let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0, Y0 = 0, Y1 = 0, Y2 = 0;
      for (let j = 0; j < n; j++) { const q = r[j] / s; w[j] = lo + j === i ? 0 : q < 1 ? (1 - q * q) ** 2 : 0; const u = (t[lo + j] - t[i]) / scale, y = v[lo + j] - mid, k = w[j]; S0 += k; S1 += k * u; S2 += k * u * u; S3 += k * u * u * u; S4 += k * u * u * u * u; Y0 += k * y; Y1 += k * u * y; Y2 += k * u * u * y; }
      if (S0 < 2) break;
      if (curve) { const D = S0 * (S2 * S4 - S3 * S3) - S1 * (S1 * S4 - S3 * S2) + S2 * (S1 * S3 - S2 * S2); if (!(D > 1e-9 * S0 ** 3)) break; guess = mid + (Y0 * (S2 * S4 - S3 * S3) - S1 * (Y1 * S4 - S3 * Y2) + S2 * (Y1 * S3 - S2 * Y2)) / D; slope = (S0 * (Y1 * S4 - Y2 * S3) - Y0 * (S1 * S4 - S3 * S2) + S2 * (S1 * Y2 - Y1 * S2)) / D; bend = (S0 * (S2 * Y2 - S3 * Y1) - S1 * (S1 * Y2 - Y1 * S2) + Y0 * (S1 * S3 - S2 * S2)) / D; }
      else { const D = S0 * S2 - S1 * S1; if (!(D > 1e-9 * S0 ** 2)) break; slope = (S0 * Y1 - S1 * Y0) / D; guess = mid + (Y0 - slope * S1) / S0; bend = 0; }
    }
    out[i] = guess;
  }
  return out;
}

/** Inverse by Gauss–Jordan; the small amount added to the diagonal keeps it solvable. */
export function invert(m: number[][]): number[][] {
  const n = m.length, a = m.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => +(i === j))]);
  for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r; [a[i], a[p]] = [a[p], a[i]]; const d = a[i][i] || 1e-12; for (let j = 0; j < 2 * n; j++) a[i][j] /= d; for (let r = 0; r < n; r++) if (r !== i) { const f = a[r][i]; if (f) for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[i][j]; } }
  return a.map(r => r.slice(n));
}
