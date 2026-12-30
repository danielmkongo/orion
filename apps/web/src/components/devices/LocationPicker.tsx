import { useMemo, useRef } from 'react';
import { OrionMap } from '@/components/map';
import { readLocation, type LatLng } from '@/lib/geo';

/** Choose a position by searching, clicking the map, dragging the pin or typing coordinates. */
export function LocationPicker({ lat, lng, onChange }: { lat: number; lng: number; onChange: (lat: number, lng: number) => void }) {
  const position = readLocation({ lat, lng });
  const start = useRef(position);
  const pins = useMemo(() => (position ? [{ id: 'here', position }] : []), [position?.lat, position?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (at: LatLng) => onChange(Number(at.lat.toFixed(6)), Number(at.lng.toFixed(6)));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <OrionMap pins={pins} center={start.current ?? undefined} search switcher onClick={pick} onPinDrag={pick} style={{ height: 280 }} />
      <p className="dim" style={{ fontSize: 12, margin: 0 }}>Click the map to place the device, or drag the pin.</p>
      <div className="form-2col" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {([['Latitude', lat, (v: number) => onChange(v, lng)], ['Longitude', lng, (v: number) => onChange(lat, v)]] as const).map(([label, value, set]) => (
          <label key={label} style={{ fontSize: 12 }}>
            <span className="dim" style={{ display: 'block', marginBottom: 4 }}>{label}</span>
            <input type="number" step="any" className="input mono" value={value || ''} placeholder="0.000000" onChange={e => set(parseFloat(e.target.value) || 0)} />
          </label>
        ))}
      </div>
    </div>
  );
}
