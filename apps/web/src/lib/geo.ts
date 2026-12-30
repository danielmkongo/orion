export interface LatLng { lat: number; lng: number }

export interface Zone {
  type: 'circle' | 'polygon';
  center?: LatLng;
  /** metres */
  radius?: number;
  coordinates?: LatLng[];
}

const EARTH = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distance(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const formatDistance = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 100_000 ? 0 : 1)} km` : `${Math.round(m)} m`);

/** Ring of [lng, lat] for a zone; circles become 64-sided polygons. */
export function zoneRing(zone: Zone): [number, number][] {
  if (zone.type === 'polygon') {
    const ring = (zone.coordinates ?? []).map((c): [number, number] => [c.lng, c.lat]);
    return ring.length ? [...ring, ring[0]] : [];
  }
  if (!zone.center) return [];
  const { lat, lng } = zone.center, r = zone.radius ?? 500;
  const ring: [number, number][] = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * 2 * Math.PI;
    const dLat = (r / EARTH) * Math.cos(a) * (180 / Math.PI);
    ring.push([lng + ((r / EARTH) * Math.sin(a) * (180 / Math.PI)) / Math.max(0.01, Math.cos(rad(lat))), lat + dLat]);
  }
  return ring;
}

/** A usable position from any of the shapes devices store, or null. 0,0 is what a GPS sends without a fix. */
export function readLocation(loc: any): LatLng | null {
  const lat = Number(loc?.lat), lng = Number(loc?.lng ?? loc?.lon);
  if (loc?.lat == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return lat === 0 && lng === 0 ? null : { lat, lng };
}

/** "-6.79, 39.2" typed into a search box. */
export function parseCoordinates(text: string): LatLng | null {
  const m = text.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  return m ? readLocation({ lat: m[1], lng: m[2] }) : null;
}

const GEOCODER = import.meta.env?.VITE_GEOCODER_URL ?? 'https://nominatim.openstreetmap.org/search';
let lastSearch = 0;
const found = new Map<string, LatLng | null>();

/**
 * Find a place by name. The public OpenStreetMap service allows one request a second and no
 * search-as-you-type, so call this only when the user submits.
 */
export async function findPlace(text: string): Promise<LatLng | null> {
  const query = text.trim();
  if (!query) return null;
  const typed = parseCoordinates(query);
  if (typed) return typed;
  if (found.has(query)) return found.get(query)!;
  const wait = lastSearch + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastSearch = Date.now();
  const res = await fetch(`${GEOCODER}?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error('The place search is not available right now');
  const [hit] = await res.json();
  const place = hit ? readLocation({ lat: hit.lat, lng: hit.lon }) : null;
  found.set(query, place);
  return place;
}
