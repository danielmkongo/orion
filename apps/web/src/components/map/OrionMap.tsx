import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { findPlace, zoneRing, type LatLng, type Zone } from '@/lib/geo';
import { loadGoogleMaps, MAPS_KEY, onRefused, placePin, type PlacedPin } from './google';
import { drawTrail } from './trail';

export type MapStyleId = 'satellite' | 'black' | 'hybrid' | 'roadmap' | 'terrain';
const STYLE_NAMES: Record<MapStyleId, string> = { satellite: 'Satellite', black: 'Orion Black', hybrid: 'Hybrid', roadmap: 'Map', terrain: 'Terrain' };
const STYLE_IDS = Object.keys(STYLE_NAMES) as MapStyleId[];
/** Orion Black is Google's road map inverted by the stylesheet. Google's own map styling is ignored without a working key. */
const googleType = (id: MapStyleId) => (id === 'black' ? 'roadmap' : id);
const STYLE_KEY = 'orion-map-style';
const rememberedStyle = (): MapStyleId | null => {
  const id = localStorage.getItem(STYLE_KEY) as MapStyleId;
  return STYLE_IDS.includes(id) ? id : null;
};

export interface MapPin {
  id: string;
  position: LatLng;
  color?: string;
  /** Symbol of the device type, shown inside the pin on satellite. */
  icon?: string;
  /** Pulsing ring for devices that are sending now. */
  live?: boolean;
  muted?: boolean;
  selected?: boolean;
  label?: string;
  /** Replaces the standard pin. */
  content?: ReactNode;
  heading?: number;
}
export interface MapZone extends Zone { id: string; color?: string; muted?: boolean; name?: string }
export interface MapTrack { id: string; points: LatLng[]; color?: string }

export interface OrionMapProps {
  pins?: MapPin[];
  zones?: MapZone[];
  tracks?: MapTrack[];
  mapStyle?: MapStyleId;
  /** Show the style switcher. */
  switcher?: boolean;
  /** More buttons for the bar at the top. */
  tools?: ReactNode;
  /** Show a place search box. */
  search?: boolean;
  center?: LatLng;
  zoom?: number;
  /** Moves the map whenever `key` changes. */
  focus?: { key: string; at?: LatLng; zoom?: number; zone?: Zone; points?: LatLng[] } | null;
  /** Ctrl/two-finger to zoom, so the page around it can scroll. */
  embedded?: boolean;
  onPinClick?: (id: string) => void;
  onZoneClick?: (id: string) => void;
  onClick?: (at: LatLng) => void;
  /** Lets the reader drag the only pin. */
  onPinDrag?: (at: LatLng) => void;
  draw?: 'circle' | 'polygon' | null;
  onDraw?: (zone: Zone) => void;
  onDrawCancel?: () => void;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/** Google darkens its tiles when there is no working key. On a developer's own machine Orion Black allows for that; a public site must have a key. */
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

// Shared constants: a fresh [] on every render would re-run the effects below forever.
const NO_PINS: MapPin[] = [], NO_ZONES: MapZone[] = [], NO_TRACKS: MapTrack[] = [];

type Shape = google.maps.Circle | google.maps.Polygon | google.maps.Polyline;

export function OrionMap(props: OrionMapProps) {
  const {
    pins = NO_PINS, zones = NO_ZONES, tracks = NO_TRACKS, mapStyle = 'satellite', switcher = false, search = false, center, zoom, focus,
    embedded = false, draw = null, tools, children, className = '', style,
  } = props;
  const box = useRef<HTMLDivElement>(null);
  const markers = useRef(new Map<string, PlacedPin>());
  const latest = useRef(props); // map listeners are attached once and must see current callbacks
  latest.current = props;

  const [map, setMap] = useState<google.maps.Map | null>(null);
  const [chosen, setChosen] = useState<MapStyleId>(() => (switcher && rememberedStyle()) || mapStyle);
  const [failed, setFailed] = useState('');
  const [slots, setSlots] = useState<Array<{ pin: MapPin; el: HTMLDivElement }>>([]);
  const [vertices, setVertices] = useState<LatLng[]>([]);
  const black = chosen === 'black';

  useEffect(() => { setChosen((switcher && rememberedStyle()) || mapStyle); }, [mapStyle, switcher]);
  useEffect(() => onRefused(setFailed), []);

  /* ── Create once ── */
  useEffect(() => {
    let gone = false;
    let created: google.maps.Map | null = null;
    // Google fills its own element, so leaving the page simply drops it.
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0';
    box.current?.appendChild(host);
    loadGoogleMaps().then(maps => {
      if (gone) return;
      const first = center ?? latest.current.pins?.[0]?.position;
      created = new maps.Map(host, {
        center: first ?? { lat: 2, lng: 25 }, zoom: zoom ?? (first ? 12 : 3), minZoom: 3,
        mapTypeId: googleType(chosen),
        gestureHandling: embedded ? 'cooperative' : 'greedy', backgroundColor: '#050505',
        streetViewControl: false, mapTypeControl: false, fullscreenControl: false, clickableIcons: false,
        zoomControlOptions: { position: maps.ControlPosition.RIGHT_TOP }, cameraControl: false, zoomControl: true, rotateControl: false,
      });
      created.addListener('click', (e: google.maps.MapMouseEvent) => {
        if (!e.latLng) return;
        const at = { lat: e.latLng.lat(), lng: e.latLng.lng() };
        const now = latest.current;
        if (now.draw === 'circle') now.onDraw?.({ type: 'circle', center: at, radius: 500 });
        else if (now.draw === 'polygon') setVertices(v => [...v, at]);
        else now.onClick?.(at);
      });
      setMap(created);
    }).catch(e => { if (!gone) setFailed(e.message); });
    const kept = markers.current;
    return () => {
      gone = true;
      kept.forEach(k => k.remove());
      kept.clear();
      if (created) google.maps.event.clearInstanceListeners(created);
      host.remove();
      setMap(null);
      fitted.current = !!center;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { map?.setMapTypeId(googleType(chosen)); }, [map, chosen]);

  /* ── Zones, trails and the shape being drawn ── */
  useEffect(() => {
    if (!map) return;
    const shapes: Shape[] = [];
    for (const z of zones) {
      const look = {
        map, strokeColor: z.color ?? '#FF5B1F', fillColor: z.color ?? '#FF5B1F', strokeWeight: 2,
        strokeOpacity: z.muted ? 0.35 : 0.9, fillOpacity: z.muted ? 0.05 : 0.16, clickable: !draw,
      };
      const shape = z.type === 'circle' && z.center ? new google.maps.Circle({ ...look, center: z.center, radius: z.radius ?? 500 })
        : (z.coordinates?.length ?? 0) > 2 ? new google.maps.Polygon({ ...look, paths: z.coordinates }) : null;
      if (!shape) continue;
      shape.addListener('click', () => latest.current.onZoneClick?.(z.id));
      shapes.push(shape);
    }
    return () => shapes.forEach(s => { google.maps.event.clearInstanceListeners(s); s.setMap(null); });
  }, [map, zones, draw]);

  useEffect(() => {
    if (!map) return;
    const stops = tracks.filter(t => t.points.length > 1).map(t => drawTrail(map, t.points, t.color ?? '#FF5B1F', black));
    return () => stops.forEach(stop => stop());
  }, [map, tracks, black]);

  useEffect(() => {
    if (!map || !vertices.length) return;
    const look = { map, strokeColor: '#FF5B1F', strokeWeight: 2, clickable: false, zIndex: 5 };
    const shapes: Shape[] = [
      vertices.length > 2 ? new google.maps.Polygon({ ...look, paths: vertices, fillColor: '#FF5B1F', fillOpacity: 0.18 }) : new google.maps.Polyline({ ...look, path: vertices }),
      ...vertices.map(center => new google.maps.Marker({
        map, position: center, clickable: false,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 5, fillColor: '#ffffff', fillOpacity: 1, strokeColor: '#FF5B1F', strokeWeight: 2 },
      }) as unknown as Shape),
    ];
    return () => shapes.forEach(s => s.setMap(null));
  }, [map, vertices]);

  useEffect(() => {
    setVertices([]);
    map?.setOptions({ draggableCursor: draw ? 'crosshair' : null, disableDoubleClickZoom: !!draw });
  }, [map, draw]);

  /* ── Pins: ordinary React elements placed by the map ── */
  useEffect(() => {
    if (!map) return;
    const seen = new Set<string>();
    for (const pin of pins) {
      seen.add(pin.id);
      let entry = markers.current.get(pin.id);
      if (!entry) {
        entry = placePin(map, pin.position, {
          click: () => { if (!latest.current.draw) latest.current.onPinClick?.(pin.id); },
          drag: props.onPinDrag && (at => latest.current.onPinDrag?.(at)),
        });
        markers.current.set(pin.id, entry);
      }
      entry.move(pin.position);
      entry.raise(pin.selected ? 20 : pin.muted ? 1 : 2);
    }
    markers.current.forEach((entry, id) => { if (!seen.has(id)) { entry.remove(); markers.current.delete(id); } });
    setSlots(pins.map(pin => ({ pin, el: markers.current.get(pin.id)!.el })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, pins]);

  /* ── Camera ── */
  /** Room taken by the information card: below on a phone, at the left on a wide map. */
  const covered = () => {
    const area = box.current, card = area?.parentElement?.querySelector<HTMLElement>('.map-card');
    if (!area || !card) return { left: 0, bottom: 0 };
    const a = area.getBoundingClientRect(), c = card.getBoundingClientRect();
    if (a.width < 700) return { left: 0, bottom: Math.min(a.bottom - c.top, a.height * 0.65) };
    return { left: c.right - a.left, bottom: 0 };
  };
  const fit = (points: LatLng[]) => {
    if (!map || !points.length) return;
    if (points.length === 1) { map.panTo(points[0]); map.setZoom(Math.max(map.getZoom() ?? 0, 12)); return; }
    const bounds = new google.maps.LatLngBounds();
    points.forEach(p => bounds.extend(p));
    const { left, bottom } = covered(), narrow = (box.current?.clientWidth ?? 0) < 700;
    map.fitBounds(bounds, narrow ? { top: 100, right: 36, left: 36, bottom: bottom + 24 } : { top: 70, right: 70, bottom: 70, left: left + 70 });
  };
  const fitted = useRef(!!center);
  useEffect(() => {
    if (!map || fitted.current || !pins.length) return;
    fitted.current = true;
    fit(pins.map(p => p.position));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, pins]);
  useEffect(() => {
    if (!focus || !map) return;
    fitted.current = true;
    if (focus.zone) fit(zoneRing(focus.zone).map(([lng, lat]) => ({ lat, lng })));
    else if (focus.points?.length) fit(focus.points);
    else if (focus.at) { map.panTo(focus.at); map.setZoom(focus.zoom ?? Math.max(map.getZoom() ?? 0, 15)); map.panBy(0, covered().bottom / 2); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, focus?.key]);

  /* ── Place search ── */
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // the map may sit inside another form
    setNote('Searching…');
    try {
      const place = await findPlace(text);
      setNote(place ? '' : 'Nothing found');
      if (place) { map?.panTo(place); map?.setZoom(13); }
    } catch (err: any) { setNote(err.message); }
  };

  const change = (id: MapStyleId) => { setChosen(id); localStorage.setItem(STYLE_KEY, id); };
  const finish = () => { if (vertices.length >= 3) props.onDraw?.({ type: 'polygon', coordinates: vertices }); };

  return (
    <div className={`orion-map ${black ? 'is-black dark' : 'is-satellite'} ${LOCAL && (failed || !MAPS_KEY) ? 'is-dimmed' : ''} ${className}`} style={style}>
      <div ref={box} className="orion-map-canvas" />
      {slots.map(({ pin, el }) => createPortal(pin.content ?? <Pin pin={pin} />, el, pin.id))}

      {(search || switcher || tools) && (
        <div className="orion-map-top">
          {search && (
            <div className="orion-map-search">
              <Search size={13} />
              <input value={text} onChange={e => { setText(e.target.value); setNote(''); }} onKeyDown={e => { if (e.key === 'Enter') void submit(e as unknown as FormEvent); }}
                placeholder="Find a place, or type lat, lng" aria-label="Find a place" />
              {note && <span role="status">{note}</span>}
            </div>
          )}
          {switcher && <>
            <div className="seg orion-map-styles" role="group" aria-label="Map style">
              {STYLE_IDS.map(id => (
                <button type="button" key={id} className={chosen === id ? 'on' : ''} aria-pressed={chosen === id} onClick={() => change(id)}>{STYLE_NAMES[id]}</button>
              ))}
            </div>
            <select className="orion-map-styles-small" aria-label="Map style" value={chosen} onChange={e => change(e.target.value as MapStyleId)}>
              {STYLE_IDS.map(id => <option key={id} value={id}>{STYLE_NAMES[id]}</option>)}
            </select>
          </>}
          {tools}
        </div>
      )}

      {draw && (
        <div className="orion-map-hint">
          <span>{draw === 'circle' ? 'Click where the centre of the zone should be'
            : vertices.length < 3 ? `Click to add corners (${vertices.length} of at least 3)` : `${vertices.length} corners`}</span>
          {vertices.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setVertices(v => v.slice(0, -1))}>Undo</button>}
          {vertices.length >= 3 && <button type="button" className="btn btn-sm btn-primary" onClick={finish}>Finish</button>}
          {props.onDrawCancel && <button type="button" className="btn btn-sm" onClick={props.onDrawCancel}>Cancel</button>}
        </div>
      )}
      {(failed || !MAPS_KEY) && <div className="orion-map-failed" role="alert">{failed || 'No Google Maps key is set, so Google shows its development notice.'}</div>}
      {children}
    </div>
  );
}

function Pin({ pin }: { pin: MapPin }) {
  return (
    <div className={`pin ${pin.selected ? 'is-selected' : ''} ${pin.muted ? 'is-muted' : ''} ${pin.live ? 'is-live' : ''}`}
      style={{ '--pin': pin.color ?? 'hsl(var(--primary))' } as CSSProperties} title={pin.label}>
      {pin.heading != null && <i className="pin-heading" style={{ transform: `rotate(${pin.heading}deg)` }} />}
      <b>{pin.icon}</b>
      {pin.label && <span>{pin.label}</span>}
    </div>
  );
}

export default OrionMap;
