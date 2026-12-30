/// <reference types="google.maps" />
import { headingAt, layoutTrail, placeAt, slotAt, SPACING, type TrailLayout } from './trail-layout';

const MARGIN = 120;
/** Pixels per second the arrows drift towards the device. */
const SPEED = 14;
const FRAME = 1000 / 30;

const still = () => document.documentElement.classList.contains('no-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;

function arrow(ctx: CanvasRenderingContext2D, s: number) {
  ctx.beginPath();
  ctx.moveTo(s, 0); ctx.lineTo(-s * 0.8, s * 0.8); ctx.lineTo(-s * 0.35, 0); ctx.lineTo(-s * 0.8, -s * 0.8);
  ctx.closePath();
}

/** Arrowheads along a route: small and faint where it began, large and bright where the device is now. */
export function drawTrail(map: google.maps.Map, points: google.maps.LatLngLiteral[], color: string, black: boolean): () => void {
  const line = new google.maps.Polyline({ map, path: points, strokeColor: color, strokeWeight: 2, strokeOpacity: black ? 0.4 : 0.6, clickable: false, zIndex: 1 });
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:3';
  const overlay = new google.maps.OverlayView();
  let trail: TrailLayout | null = null;
  let frame = 0, last = 0;

  const paint = (now: number) => {
    const projection = overlay.getProjection();
    const corner = projection?.fromContainerPixelToLatLng(new google.maps.Point(0, 0));
    const origin = corner && projection.fromLatLngToDivPixel(corner);
    if (!origin) return;
    const box = map.getDiv(), w = box.clientWidth + MARGIN * 2, h = box.clientHeight + MARGIN * 2, dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    }
    const left = origin.x - MARGIN, top = origin.y - MARGIN;
    canvas.style.left = `${left}px`; canvas.style.top = `${top}px`;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!trail) return;
    const moving = !still();
    const phase = moving ? ((now / 1000 * SPEED) / SPACING) % 1 : 0;
    ctx.lineJoin = 'round';
    for (let k = trail.kept.length - 1; k >= 0; k--) {
      if (!trail.kept[k]) continue;
      const d = slotAt(trail.total, k) + phase * SPACING;
      const p = placeAt(trail, d), x = p.x - left, y = p.y - top;
      if (x < 0 || y < 0 || x > w || y > h) continue;
      const age = trail.rank[k];
      // An arrow with no arrow ahead of it fades away; one with none behind it fades in.
      const fade = moving ? Math.min(trail.kept[k - 1] ? 1 : 1 - phase, trail.kept[k + 1] ? 1 : phase) : 1;
      const size = 4 + 7 * age ** 1.3;
      ctx.save();
      ctx.translate(x, y); ctx.rotate(headingAt(trail, d));
      ctx.globalAlpha = (0.35 + 0.65 * age) * fade;
      arrow(ctx, size);
      if (black) { ctx.strokeStyle = `${color}40`; ctx.lineWidth = 9 * age + 2; } else { ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = 3; }
      ctx.stroke();
      ctx.fillStyle = color; ctx.fill();
      ctx.restore();
    }
  };
  const measure = () => {
    const projection = overlay.getProjection();
    if (!projection) return;
    trail = layoutTrail(points.flatMap(p => { const at = projection.fromLatLngToDivPixel(new google.maps.LatLng(p)); return at ? [{ x: at.x, y: at.y }] : []; }));
    paint(performance.now());
  };
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    if (now - last < FRAME || still()) return;
    last = now;
    paint(now);
  };

  overlay.onAdd = () => { overlay.getPanes()!.overlayLayer.appendChild(canvas); frame = requestAnimationFrame(tick); };
  overlay.draw = measure;
  overlay.onRemove = () => { cancelAnimationFrame(frame); canvas.remove(); };
  overlay.setMap(map);
  const watch = [map.addListener('bounds_changed', () => paint(performance.now())), map.addListener('idle', measure)];
  return () => { watch.forEach(l => l.remove()); overlay.setMap(null); line.setMap(null); };
}
