import type { TimeLine } from './Timeline';

/** The graphs in `box` as one picture, with the names of their lines above. */
export function pictureOf(box: HTMLElement, lines: TimeLine[], title: string): Promise<Blob | null> {
  const all = [...box.querySelectorAll('canvas')], scale = 2, ink = (css: string) => { const p = document.createElement('span'); p.style.color = css; box.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  const w = Math.max(...all.map(c => c.clientWidth)), el = document.createElement('canvas'), g = el.getContext('2d')!, font = getComputedStyle(box).fontFamily, fg = ink('hsl(var(--fg))'); g.font = `12px ${font}`;
  const keys: Array<{ x: number; y: number; l: TimeLine }> = []; let x = 16, y = 48; for (const l of lines) { const own = g.measureText(l.label + (l.unit ? ` (${l.unit})` : '')).width + 40; if (x + own > w && x > 16) { x = 16; y += 20; } keys.push({ x, y, l }); x += own; }
  const top = y + 16; el.width = w * scale; el.height = (top + all.reduce((a, c) => a + c.clientHeight + 10, 0)) * scale; g.scale(scale, scale); g.fillStyle = ink('hsl(var(--bg))'); g.fillRect(0, 0, w, el.height);
  g.fillStyle = fg; g.font = `600 14px ${font}`; g.fillText(title, 16, 26); g.font = `12px ${font}`;
  for (const k of keys) { g.fillStyle = ink(k.l.color); g.fillRect(k.x, k.y - 6, 14, 4); g.fillStyle = fg; g.fillText(k.l.label + (k.l.unit ? ` (${k.l.unit})` : ''), k.x + 20, k.y); }
  let at = top; for (const c of all) { g.drawImage(c, 0, at, c.clientWidth, c.clientHeight); at += c.clientHeight + 10; }
  return new Promise(done => el.toBlob(done));
}
