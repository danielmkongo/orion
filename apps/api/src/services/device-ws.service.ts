import type { FastifyInstance } from 'fastify';
import { deviceService } from './device.service.js';
import { commandService, ackStatus } from './command.service.js';
import { ingestFromDevice } from './ingest.service.js';
import { commandBus } from './command-bus.js';

/** Map deviceId → live WebSocket connection. */
const connections = new Map<string, any>();

function sendCommand(socket: any, command: any) {
  socket.send(JSON.stringify({ type: 'command', commandId: String(command._id), name: command.name, payload: command.payload ?? {} }));
}

export async function registerDeviceWs(app: FastifyInstance) {
  // GET /ws?apiKey=… (outside the /api/v1 prefix)
  app.get('/ws', { websocket: true }, (socket: any, req) => {
    const key = (req.query as any)?.apiKey ?? req.headers['x-api-key'];
    if (typeof key !== 'string' || !key) { socket.close(4001, 'API key required'); return; }

    let deviceId: string | undefined;
    // Handlers attach right away; the first messages wait for the key check.
    const ready = deviceService.getByApiKey(key).then((device: any) => {
      if (!device) { socket.close(4003, 'Invalid API key'); return null; }
      deviceId = String(device._id);
      connections.set(deviceId, socket);
      void commandService.deliverPending(deviceId, command => sendCommand(socket, command)).catch(err => console.error('[ws]', err.message));
      return device;
    }).catch(() => { socket.close(1011); return null; });

    let queue: Promise<unknown> = ready;
    socket.on('message', (raw: Buffer) => {
      queue = queue.then(async () => {
        if (!(await ready)) return;
        // Read again each time: the key may have been replaced, or the device's clock settings changed.
        const device = await deviceService.getByApiKey(key);
        if (!device) { socket.close(4003, 'Invalid API key'); return; }
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'telemetry') {
          const { type: _type, data, ...rest } = msg;
          await ingestFromDevice(device, { ...(data ?? rest), timestamp: msg.timestamp ?? data?.timestamp });
        } else if (msg.type === 'ack') {
          await commandService.acknowledge(msg.commandId, String(device._id), ackStatus(msg.status), msg.response, msg.errorMessage);
        }
      }).catch(() => { /* ignore malformed frames */ });
    });

    const forget = () => { if (deviceId && connections.get(deviceId) === socket) connections.delete(deviceId); };
    socket.on('close', forget);
    socket.on('error', forget);
  });

  commandBus.on('command.created', ({ deviceId, command }: any) => {
    const ws = connections.get(deviceId);
    if (!ws || ws.readyState !== 1 /* OPEN */) return;
    commandService.markSent(command._id).then(ok => { if (ok) sendCommand(ws, command); }).catch(err => console.error('[ws]', err.message));
  });

  commandBus.on('device.revoked', (deviceId: string) => connections.get(deviceId)?.close(4003, 'Device key replaced'));
}
