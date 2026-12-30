/// <reference types="google.maps" />
export const MAPS_KEY: string = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';

let loading: Promise<typeof google.maps> | null = null;
let refused = '';
const listeners = new Set<(message: string) => void>();

/** Hears when Google turns the key down, now or later. */
export function onRefused(listener: (message: string) => void): () => void {
  if (refused) listener(refused);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Load Google Maps once, on the first page that shows a map. */
export function loadGoogleMaps(): Promise<typeof google.maps> {
  loading ??= new Promise((resolve, reject) => {
    const w = window as any;
    w.gm_authFailure = () => {
      refused = 'Google refused the map key. Check that billing is on, the Maps JavaScript API is enabled and this website is allowed.';
      listeners.forEach(l => l(refused));
    };
    w.__orionMapsReady = () => resolve(google.maps);
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ ...(MAPS_KEY ? { key: MAPS_KEY } : {}), v: 'weekly', loading: 'async', callback: '__orionMapsReady' })}`;
    script.onerror = () => { loading = null; script.remove(); reject(new Error('Google Maps could not be reached.')); };
    document.head.appendChild(script);
  });
  return loading;
}

export interface PlacedPin { el: HTMLDivElement; move: (at: google.maps.LatLngLiteral) => void; raise: (z: number) => void; remove: () => void }

/** Puts an ordinary element on the map, centred on its position. */
export function placePin(map: google.maps.Map, start: google.maps.LatLngLiteral, on: { click: () => void; drag?: (at: google.maps.LatLngLiteral) => void }): PlacedPin {
  const el = document.createElement('div');
  el.style.cssText = 'position:absolute;transform:translate(-50%,-50%)';
  let at = start;
  const overlay = new google.maps.OverlayView();
  overlay.onAdd = () => { overlay.getPanes()!.floatPane.appendChild(el); };
  overlay.onRemove = () => el.remove();
  overlay.draw = () => {
    const p = overlay.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(at));
    if (p) { el.style.left = `${p.x}px`; el.style.top = `${p.y}px`; }
  };
  google.maps.OverlayView.preventMapHitsAndGesturesFrom(el);
  overlay.setMap(map);

  el.addEventListener('click', on.click);
  if (on.drag) {
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', down => {
      down.preventDefault();
      el.setPointerCapture(down.pointerId);
      const move = (e: PointerEvent) => {
        const area = map.getDiv().getBoundingClientRect();
        const to = overlay.getProjection().fromContainerPixelToLatLng(new google.maps.Point(e.clientX - area.left, e.clientY - area.top));
        if (to) { at = { lat: to.lat(), lng: to.lng() }; overlay.draw(); }
      };
      el.addEventListener('pointermove', move);
      const from = at;
      const end = () => { el.removeEventListener('pointermove', move); if (at !== from) on.drag!(at); };
      el.addEventListener('pointerup', end, { once: true });
      el.addEventListener('pointercancel', end, { once: true });
    });
  }
  return {
    el,
    move: next => { at = next; overlay.draw(); },
    raise: z => { el.style.zIndex = String(z); },
    remove: () => overlay.setMap(null),
  };
}
