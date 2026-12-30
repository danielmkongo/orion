import { useEffect, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { create } from 'zustand';
import { useAuthStore } from '@/store/auth.store';
import { refreshSession } from '@/api/client';
import type { RealtimeEventType } from '@orion/shared';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? '';

type Handler = (data: any) => void;

/** Whether live updates are flowing, for the indicator in the header. */
export const useLiveStatus = create<{ connected: boolean }>(() => ({ connected: false }));

// Handlers and device subscriptions live here rather than on the socket, so they survive reconnects and
// components may register before the connection exists.
let socket: Socket | null = null;
const handlers = new Map<string, Set<Handler>>();
const watched = new Map<string, number>();

function connect() {
  if (socket) return;
  const s = io(SOCKET_URL, {
    // Read at every attempt, so a reconnect always uses the current token.
    auth: cb => cb({ token: useAuthStore.getState().accessToken }),
    transports: ['websocket', 'polling'],
    path: '/socket.io',
    reconnectionDelay: 1000,
    reconnectionDelayMax: 20_000,
  });
  s.onAny((event: string, data: unknown) => handlers.get(event)?.forEach(h => h(data)));
  s.on('connect', () => {
    useLiveStatus.setState({ connected: true });
    watched.forEach((_, id) => s.emit('subscribe:device', id));
  });
  s.on('disconnect', reason => {
    useLiveStatus.setState({ connected: false });
    // The server closed it (session revoked or expired): it only comes back if we ask again.
    if (reason === 'io server disconnect') void renew(s);
  });
  s.on('connect_error', () => {
    // `active` is false when the server refused the token, true when it will retry by itself.
    if (!s.active) void renew(s);
  });
  socket = s;
}

async function renew(s: Socket) {
  const token = await refreshSession();
  if (token && socket === s) setTimeout(() => socket === s && s.connect(), 1000);
}

function disconnect() {
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  useLiveStatus.setState({ connected: false });
}

useAuthStore.subscribe(state => (state.isAuthenticated ? connect() : disconnect()));

export function useSocket() {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  useEffect(() => { if (isAuthenticated) connect(); }, [isAuthenticated]);

  const on = useCallback(<T,>(event: RealtimeEventType | string, handler: (data: T) => void) => {
    let set = handlers.get(event);
    if (!set) handlers.set(event, (set = new Set()));
    set.add(handler as Handler);
    return () => { set!.delete(handler as Handler); };
  }, []);

  const subscribeDevice = useCallback((deviceId: string) => {
    const count = watched.get(deviceId) ?? 0;
    watched.set(deviceId, count + 1);
    if (!count && socket?.connected) socket.emit('subscribe:device', deviceId);
    return () => {
      const left = (watched.get(deviceId) ?? 1) - 1;
      if (left > 0) { watched.set(deviceId, left); return; }
      watched.delete(deviceId);
      if (socket?.connected) socket.emit('unsubscribe:device', deviceId);
    };
  }, []);

  return { on, subscribeDevice };
}
