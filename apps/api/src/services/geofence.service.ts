import { Geofence, type IGeofence } from '../models/Geofence.js';
import { Alert } from '../models/Alert.js';
import { Rule } from '../models/Rule.js';
import { ruleEngineService } from './rule-engine.service.js';
import { realtimeService } from './realtime.service.js';
import { pick } from '../lib/input.js';

const EDITABLE = ['name', 'description', 'type', 'center', 'radius', 'coordinates', 'color', 'active', 'alertOnEnter', 'alertOnExit', 'deviceIds'] as const;

interface LatLng { lat: number; lng: number; }

function haversineDistance(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const φ1 = (a.lat * Math.PI) / 180;
  const φ2 = (b.lat * Math.PI) / 180;
  const Δφ = ((b.lat - a.lat) * Math.PI) / 180;
  const Δλ = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(Δφ / 2) ** 2 +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function pointInPolygon(pt: LatLng, polygon: LatLng[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].lng, yi = polygon[i].lat;
    const xj = polygon[j].lng, yj = polygon[j].lat;
    const intersects =
      yi > pt.lat !== yj > pt.lat &&
      pt.lng < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

interface Zone { type?: string; center?: LatLng; radius?: number; coordinates?: LatLng[] }

export function insideZone(location: LatLng, zone: Zone): boolean {
  if (zone.type === 'circle' && zone.center && zone.radius) return haversineDistance(location, zone.center) <= zone.radius;
  if (zone.type === 'polygon' && (zone.coordinates?.length ?? 0) >= 3) return pointInPolygon(location, zone.coordinates!);
  return false;
}

/** Which way a move crosses the zone's edge. */
function crossing(from: LatLng, to: LatLng, zone: Zone): 'enter' | 'exit' | null {
  const inside = insideZone(to, zone);
  if (insideZone(from, zone) === inside) return null;
  return inside ? 'enter' : 'exit';
}

class GeofenceService {
  async list(orgId: string) {
    return Geofence.find({ orgId }).sort({ createdAt: -1 }).lean();
  }

  async create(orgId: string, data: Partial<IGeofence>) {
    return Geofence.create({ ...pick(data, EDITABLE), orgId });
  }

  async update(id: string, orgId: string, data: Partial<IGeofence>) {
    return Geofence.findOneAndUpdate({ _id: id, orgId }, { $set: pick(data, EDITABLE) }, { new: true, runValidators: true });
  }

  async remove(id: string, orgId: string) {
    return Geofence.findOneAndDelete({ _id: id, orgId });
  }

  async toggle(id: string, orgId: string) {
    const gf = await Geofence.findOne({ _id: id, orgId });
    if (!gf) return null;
    gf.active = !gf.active;
    return gf.save();
  }

  /** `from` is the position on record before this reading, so nothing is lost when the server restarts. */
  async checkTransitions(deviceId: string, orgId: string, from: LatLng, location: LatLng, deviceName = 'Device'): Promise<void> {
    const [geofences, rules] = await Promise.all([
      Geofence.find({ orgId, active: true }).lean(),
      Rule.find({ orgId, isEnabled: true, triggerType: 'location', $or: [{ deviceIds: { $size: 0 } }, { deviceIds: deviceId }] }).lean(),
    ]);

    for (const gf of geofences) {
      if (gf.deviceIds.length > 0 && !gf.deviceIds.includes(deviceId)) continue;
      const event = crossing(from, location, gf);
      if ((event === 'enter' && gf.alertOnEnter) || (event === 'exit' && gf.alertOnExit)) {
        await this.fireAlert(orgId, deviceId, deviceName, gf, event);
      }
    }

    for (const rule of rules) {
      const cond = rule.conditions[0];
      if (!cond) continue;
      let zone: Zone;
      try { zone = typeof cond.value === 'string' ? JSON.parse(cond.value) : cond.value as Zone; } catch { continue; }
      const event = crossing(from, location, zone);
      if (!event) continue;
      const wanted = cond.operator === 'zone_change' || cond.operator === (event === 'enter' ? 'in_zone' : 'out_zone');
      if (wanted) {
        await ruleEngineService.fire(rule, orgId, deviceId, { name: deviceName }, { ...location, event }, {
          field: 'location', value: event === 'enter' ? 'inside the zone' : 'outside the zone',
        });
      }
    }
  }

  private async fireAlert(
    orgId: string,
    deviceId: string,
    deviceName: string,
    gf: { _id: unknown; name: string },
    event: 'enter' | 'exit',
  ): Promise<void> {
    const verb = event === 'enter' ? 'entered' : 'exited';
    const alert = await Alert.create({
      orgId,
      deviceId,
      severity: 'warning',
      status: 'active',
      title: `Geofence ${verb}: ${gf.name}`,
      message: `${deviceName} ${verb} the zone "${gf.name}"`,
      context: { geofenceId: String(gf._id), geofenceName: gf.name, event },
    });
    realtimeService.emitAlert(orgId, alert.toObject());
  }
}

export const geofenceService = new GeofenceService();
