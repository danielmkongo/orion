import { Server as SocketIOServer, Socket } from 'socket.io';
import { Device } from '../models/Device.js';
import { authService } from './auth.service.js';
import { isObjectId } from '../lib/input.js';
import type { JwtPayload, RealtimeEvent } from '@orion/shared';

export class RealtimeService {
  private io: SocketIOServer | null = null;

  setIO(io: SocketIOServer): void {
    this.io = io;
    this.setupMiddleware();
    this.setupEvents();
    // A signed-out or disabled user must stop receiving live data at once.
    authService.onRevoked(userId => this.io?.in(`user:${userId}`).disconnectSockets(true));
  }

  private setupMiddleware(): void {
    if (!this.io) return;
    this.io.use(async (socket: Socket, next) => {
      const token = socket.handshake.auth?.token ?? socket.handshake.headers?.authorization?.replace('Bearer ', '');
      if (!token) return next(new Error('Authentication required'));

      try {
        (socket as any).user = await authService.verifyAccess(String(token));
        next();
      } catch {
        next(new Error('Invalid token'));
      }
    });
  }

  private setupEvents(): void {
    if (!this.io) return;
    this.io.on('connection', (socket: Socket) => {
      const user = (socket as any).user as JwtPayload;
      const orgRoom = `org:${user.orgId}`;

      socket.join([orgRoom, `user:${user.sub}`]);
      socket.emit('connected', { userId: user.sub, orgId: user.orgId });

      socket.on('subscribe:device', async (deviceId: unknown) => {
        if (!isObjectId(deviceId)) return;
        const owned = await Device.exists({ _id: deviceId, orgId: user.orgId }).catch(() => null);
        if (owned) socket.join(`device:${deviceId}`);
      });

      socket.on('unsubscribe:device', (deviceId: unknown) => {
        socket.leave(`device:${deviceId}`);
      });
    });
  }

  emit<T>(event: RealtimeEvent<T>): void {
    if (!this.io) return;

    // One call for both rooms, so a browser in both gets the event once.
    const rooms = [`org:${event.orgId}`];
    if (event.deviceId) rooms.push(`device:${event.deviceId}`);
    this.io.to(rooms).emit(event.type, event);
  }

  emitTelemetry(orgId: string, deviceId: string, fields: Record<string, unknown>, location?: object, timestamp?: string): void {
    this.emit({
      type: 'telemetry.update',
      orgId,
      deviceId,
      timestamp: timestamp ?? new Date().toISOString(),
      data: { deviceId, fields, location, timestamp },
    });
  }

  emitDeviceStatus(orgId: string, deviceId: string, status: 'online' | 'offline' | 'error'): void {
    this.emit({
      type: status === 'online' ? 'device.online' : 'device.offline',
      orgId,
      deviceId,
      timestamp: new Date().toISOString(),
      data: { deviceId, status },
    });
  }

  emitAlert(orgId: string, alertData: object): void {
    this.emit({
      type: 'alert.created',
      orgId,
      timestamp: new Date().toISOString(),
      data: alertData,
    });
  }

  emitLocationUpdate(orgId: string, deviceId: string, location: object, timestamp?: string): void {
    this.emit({
      type: 'location.update',
      orgId,
      deviceId,
      timestamp: timestamp ?? new Date().toISOString(),
      data: { deviceId, ...location, timestamp },
    });
  }
}

export const realtimeService = new RealtimeService();
