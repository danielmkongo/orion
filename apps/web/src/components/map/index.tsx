import { lazy, Suspense } from 'react';
import type { OrionMapProps } from './OrionMap';

const Lazy = lazy(() => import('./OrionMap'));

/** Loads only on pages that show a map. */
export function OrionMap(props: OrionMapProps) {
  return (
    <Suspense fallback={<div className={`orion-map skeleton ${props.className ?? ''}`} style={props.style} />}>
      <Lazy {...props} />
    </Suspense>
  );
}
export type { MapPin, MapZone, MapTrack, MapStyleId, OrionMapProps } from './OrionMap';
