import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import apiClient, { errorMessage } from '@/api/client';
import type { SentCommand } from '@/lib/commands';
import { useSocket } from './useSocket';

const EVENTS = ['command.sent', 'command.acknowledged', 'command.executed', 'command.failed'];
const NONE: SentCommand[] = [];

/** What one device was told to do, kept current, and the way to tell it something new. */
export function useDeviceCommands(deviceId?: string, online = true) {
  const queryClient = useQueryClient();
  const { on } = useSocket();

  const { data } = useQuery({
    queryKey: ['commands', deviceId, 'state'],
    queryFn: () => apiClient.get('/commands', { params: { deviceId, limit: 100 } }).then(r => r.data.data as SentCommand[]),
    enabled: !!deviceId,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    if (!deviceId) return;
    const refresh = (e: { deviceId?: string }) => {
      if (e.deviceId === deviceId) void queryClient.invalidateQueries({ queryKey: ['commands'] });
    };
    const stops = EVENTS.map(name => on(name, refresh));
    return () => stops.forEach(stop => stop());
  }, [deviceId, on, queryClient]);

  /** True when the server accepted the command. */
  const send = useCallback(async (name: string, payload: Record<string, unknown>): Promise<boolean> => {
    if (!deviceId) return false;
    try {
      await apiClient.post('/commands', { deviceId, name, payload });
      if (online) toast.success(`Sent: ${name}`);
      else toast(`The device is offline. "${name}" waits up to a day for it.`);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, 'The command could not be sent'));
      return false;
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['commands'] });
    }
  }, [deviceId, online, queryClient]);

  return { sent: data ?? NONE, send };
}
