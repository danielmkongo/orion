export interface Px { x: number; y: number }
export interface TrailLayout { pts: Px[]; along: number[]; total: number; kept: Uint8Array; rank: Float32Array }

export const SPACING = 52;
/** Clear space before the pin at the end of the trail. */
const END_GAP = 24;
const NEAR = 24, SAME_WAY = 44;

/** Drops the small wander of a parked device, which would point arrows in every direction. */
function smooth(raw: Px[]): Px[] {
  const pts: Px[] = [];
  raw.forEach((p, i) => {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 5) pts.push(p);
    else if (i === raw.length - 1 && pts.length > 1) pts[pts.length - 1] = p;
  });
  return pts;
}

export function placeAt({ pts, along, total }: Pick<TrailLayout, 'pts' | 'along' | 'total'>, d: number): Px {
  const at = Math.max(0, Math.min(total, d));
  let lo = 0, hi = along.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid] <= at) lo = mid; else hi = mid; }
  const f = (at - along[lo]) / (along[hi] - along[lo] || 1);
  return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * f, y: pts[lo].y + (pts[hi].y - pts[lo].y) * f };
}

export function headingAt(line: Pick<TrailLayout, 'pts' | 'along' | 'total'>, d: number): number {
  const a = placeAt(line, d - 8), b = placeAt(line, d + 8);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

/** Distance along the trail of arrow `k`; arrow 0 is the newest. */
export const slotAt = (total: number, k: number, spacing = SPACING) => total - END_GAP - k * spacing;

/**
 * Decides which arrows to draw, evenly spaced on the screen. Starting from the newest, an arrow gives way when a newer
 * one is already there, so a road driven many times stays readable; the way out and the way back both keep theirs.
 */
export function layoutTrail(raw: Px[]): TrailLayout | null {
  const pts = smooth(raw);
  if (pts.length < 2) return null;
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = along[along.length - 1];
  const count = Math.max(0, Math.floor((total - END_GAP) / SPACING) + 1);
  const line = { pts, along, total };
  const kept = new Uint8Array(count), rank = new Float32Array(count);
  const grid = new Map<string, Array<Px & { a: number }>>();
  const cell = (v: number) => Math.floor(v / SAME_WAY);
  let n = 0;
  for (let k = 0; k < count; k++) {
    const d = slotAt(total, k), p = placeAt(line, d), a = headingAt(line, d);
    let free = true;
    for (let gx = -1; gx <= 1 && free; gx++) for (let gy = -1; gy <= 1 && free; gy++) {
      free = !grid.get(`${cell(p.x) + gx},${cell(p.y) + gy}`)?.some(o => {
        const gap = Math.hypot(o.x - p.x, o.y - p.y);
        return gap < NEAR || (gap < SAME_WAY && Math.cos(o.a - a) > 0.5);
      });
    }
    rank[k] = n;
    if (!free) continue;
    kept[k] = 1; n++;
    const key = `${cell(p.x)},${cell(p.y)}`;
    grid.set(key, [...(grid.get(key) ?? []), { ...p, a }]);
  }
  // 1 for the newest arrow, towards 0 for the oldest one still showing.
  for (let k = 0; k < count; k++) rank[k] = n > 1 ? 1 - rank[k] / n : 1;
  return { ...line, kept, rank };
}
