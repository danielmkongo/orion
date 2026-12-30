import { DAY, MINUTE } from '@/components/charts/time';

/**
 * The stretch of time on screen, shared by every graph on the page. It lives outside React, because scrolling
 * changes it sixty times a second; React hears about it once it comes to rest.
 */
export class TimeView {
  /** Where the readings begin and end. Scrolling stops a little beyond them. */
  min = -Infinity;
  max: () => number;
  cursor: number | null = null;
  /** The closest zoom: about twenty readings of the fastest sensor. */
  least = 2 * MINUTE;
  /** Following the present: the window moves along with the clock. */
  live = false;
  private listeners = new Set<() => void>();
  private frame = 0;

  constructor(public from: number, public to: number, max: () => number = Date.now, private calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches) {
    this.max = max;
  }
  get span() { return this.to - this.from; }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  tell() { this.listeners.forEach(f => f()); }
  point(t: number | null) { if (t !== this.cursor) { this.cursor = t; this.tell(); } }

  /** Move to a window, kept within reach of the readings. */
  set(from: number, to: number) {
    const max = this.max(), whole = Number.isFinite(this.min) ? Math.max((max - this.min) * 1.3, DAY) : Infinity;
    const span = Math.min(Math.max(to - from, this.least), whole);
    if (span < to - from && to >= max - span * 0.005) from = to - span; // more than there is: keep the end where it is
    else if (span !== to - from) { const mid = (from + to) / 2; from = mid - span / 2; to = mid + span / 2; }
    if (to > max + span * 0.02) { to = max + span * 0.02; from = to - span; }
    const floor = this.min - span * 0.25;
    if (from < floor && to - from < whole) { from = floor; to = from + span; if (to > max + span * 0.02) { to = max + span * 0.02; from = to - span; } }
    this.from = from; this.to = to; this.live = to >= max - span * 0.005;
    this.tell();
  }
  halt() { cancelAnimationFrame(this.frame); this.frame = 0; }
  get moving() { return this.frame !== 0; }
  pan(by: number) { this.set(this.from + by, this.to + by); }
  /** Larger than 1 shows more time. `at` stays where it is on the screen. */
  zoom(factor: number, at = this.live ? this.to : (this.from + this.to) / 2) {
    const span = Math.max(this.least, this.span * factor), share = (at - this.from) / this.span;
    this.set(at - share * span, at + (1 - share) * span);
  }
  /** Glide to a window. */
  go(from: number, to: number) {
    this.halt();
    if (this.calm()) return this.set(from, to);
    const a = { from: this.from, to: this.to }, began = performance.now(), r = Math.log((to - from) / (a.to - a.from));
    const step = (now: number) => {
      const k = Math.min(1, (now - began) / 420), e = 1 - (1 - k) ** 3;
      // The length changes by a steady factor, so going from an hour to a year feels like one movement.
      const span = (a.to - a.from) * Math.exp(r * e), end = a.to + (to - a.to) * (Math.abs(r) < 1e-6 ? e : (Math.exp(r * e) - 1) / (Math.exp(r) - 1));
      this.frame = k < 1 ? requestAnimationFrame(step) : 0;
      if (k < 1) this.set(end - span, end); else this.set(from, to);
    };
    this.frame = requestAnimationFrame(step);
  }
  /** Let go while moving: roll on and slow down. `speed` is in time per millisecond. */
  roll(speed: number) {
    this.halt();
    if (this.calm() || Math.abs(speed) < this.span * 0.00015) return this.tell();
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(40, now - last); last = now;
      const was = this.from; speed *= Math.exp(-dt / 325);
      this.frame = Math.abs(speed) > this.span * 0.00003 ? requestAnimationFrame(step) : 0;
      this.pan(speed * dt);
      if (this.from === was) this.halt(); // the end of the readings
    };
    this.frame = requestAnimationFrame(step);
  }
}
