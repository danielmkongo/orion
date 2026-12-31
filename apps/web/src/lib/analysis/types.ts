/** What every tool works from and what it gives back. Nothing here touches the page, so it runs in a background worker. */

export type Kind =
  | 'vibration' | 'velocity' | 'rotation' | 'sound' | 'current' | 'voltage' | 'power' | 'energy' | 'temperature' | 'humidity' | 'pressure'
  | 'flow' | 'level' | 'speed' | 'state' | 'counter' | 'other';

/** What is known about a parameter before any analysis: enough to say which tools suit it. */
export interface Info {
  /** Starred on the device as what is being studied. */
  main?: boolean;
  /** `device|key`, or `formula|key`. */
  id: string; device: string; key: string; label: string; unit: string;
  kind: Kind;
  /** Why Orion took it for this kind; `chosen` when a person said so. */
  why: string; chosen: boolean;
  /** Usual time between readings, ms. */
  step: number;
  /** Sent as blocks of samples, so waveforms can be analysed. */
  fast: boolean;
  /** Swings around a middle value many times, as alternating current and vibration do. */
  selected: boolean;
  /** Only on and off. */
  binary?: boolean;
}

export interface Series {
  id: string; label: string; unit: string; kind: Kind;
  t: Float64Array; v: Float64Array;
  step: number; fast: boolean;
  /** Not 0 when the values are averages of groups this long, because there were too many to load. */
  bucketMs: number;
  /** Readings in the period, which can be more than were loaded. */
  total: number;
}

export type Setting = string | number | boolean;
export interface Param {
  id: string; label: string; type: 'number' | 'select' | 'text';
  value: Setting; unit?: string; min?: number; max?: number; options?: Array<{ value: string; label: string }>; hint?: string;
}
/** A place for a parameter in a tool that takes several, for example the voltage and the current. */
export interface Role { id: string; label: string; kinds?: Kind[]; fast?: boolean; optional?: boolean; hint?: string }

export interface Fit { state: 'best' | 'ok' | 'no'; why: string; rank: number }

export type AxisKind = 'number' | 'log' | 'time' | 'elapsed' | 'period' | 'none';
export interface Axis { label: string; unit?: string; kind?: AxisKind }
export interface Trace { name: string; x: ArrayLike<number>; y: ArrayLike<number>; lo?: ArrayLike<number>; hi?: ArrayLike<number>; dash?: boolean; faint?: boolean; dots?: boolean; color?: number }
export interface Mark { x: number; label: string; tone?: 'warn' | 'bad' | 'info' | 'good' }
export type Chart =
  | { type: 'line'; title: string; x: Axis; y: Axis; traces: Trace[]; marks?: Mark[]; levels?: Array<{ y: number; label: string; tone?: Mark['tone'] }>; areas?: Array<{ from: number; to: number; tone?: Mark['tone'] }>; zero?: boolean }
  | { type: 'bars'; title: string; x: Axis; y: Axis; labels?: string[]; edges?: number[]; sets: Array<{ name: string; y: number[] }>; curve?: { name: string; x: number[]; y: number[] }; levels?: Array<{ y: number; label: string; tone?: Mark['tone'] }> }
  | { type: 'heat'; title: string; x: Axis; y: Axis; xs: number[]; ys: number[]; z: Float32Array; xNames?: string[]; yNames?: string[]; label: string; unit?: string; diverging?: boolean; write?: boolean }
  | { type: 'ridge'; title: string; x: Axis; xs: number[]; rows: Array<{ t: number; y: Float32Array }>; label: string; unit?: string }
  | { type: 'cloud'; title: string; axes: [string, string, string]; points: Float32Array; times: Float64Array; odd?: number[]; /** A colour for each group, with the group of every dot. */ groups?: { names: string[]; of: number[] }; /** All figures of each dot, shown when it is clicked. */ facts?: { names: string[]; v: Float32Array } };

export interface Figure { label: string; value: number | string | null; unit?: string; hint?: string; tone?: 'good' | 'warn' | 'bad'; kind?: 'time' | 'duration' }
export interface Table { title: string; head: string[]; kinds?: Array<'time' | 'duration' | 'number' | 'text'>; rows: Array<Array<number | string | null>> }
export interface Result {
  /** One plain sentence with the answer. */
  answer: string;
  figures?: Figure[]; charts?: Chart[]; tables?: Table[]; notes?: string[];
}
export interface Job { tool: string; input: Record<string, Series | undefined>; many: Series[]; params: Record<string, Setting>; tz: string; from: number; to: number }

export interface Ctx { all: Info[]; chosen: Info[]; from: number; to: number }
export interface Tool {
  id: string; name: string; group: Group;
  /** What it shows, when to use it, and how it is worked out. */
  line: string; when: string; method: string; words?: string;
  /** One parameter, named places, or every chosen parameter. */
  takes: 'one' | 'many' | Role[];
  /** How well it suits a parameter (or, for the others, the whole selection: `x` is then the first). */
  fit: (x: Info, ctx: Ctx) => Fit;
  params?: (x: Info | undefined, ctx: Ctx) => Param[];
  /** How many settings show before “More settings”; three unless said otherwise. */
  shown?: number;
  run: (job: Job & { x: Series; num: (id: string, fallback: number) => number; say: (id: string, fallback: string) => string }) => Result;
  /** Reads another stretch of time for the second place, e.g. the week before. */
  shift?: (params: Record<string, Setting>, from: number, to: number) => number;
}
export type Group = 'Overview' | 'Unusual and limits' | 'Patterns over time' | 'Between parameters' | 'Frequency' | 'Vibration' | 'Electrical' | 'Process';
export const GROUPS: Group[] = ['Overview', 'Unusual and limits', 'Patterns over time', 'Between parameters', 'Frequency', 'Vibration', 'Electrical', 'Process'];

/** Thrown when the data cannot carry an answer. The text is shown as it is. */
export class TooLittle extends Error {}
export const best = (rank: number, why: string): Fit => ({ state: 'best', why, rank });
export const ok = (why = ''): Fit => ({ state: 'ok', why, rank: 50 });
export const no = (why: string): Fit => ({ state: 'no', why, rank: 99 });
