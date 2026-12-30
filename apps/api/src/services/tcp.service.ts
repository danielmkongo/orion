import net from 'node:net';
import { config } from '../config/index.js';
import { deviceService } from './device.service.js';
import { commandService, ackStatus } from './command.service.js';
import { ingestFromDevice, parseLoose } from './ingest.service.js';
import { commandBus } from './command-bus.js';

const MAX_LINE = 2 * 1024 * 1024; // room for a block of fast samples
const MAX_LOGIN = 64 * 1024;
const LOGIN_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 30 * 60_000;

/** Line protocol: the first line is the device key, then readings or `ACK:{commandId}:{status}`. */
export function startTcpServer(): net.Server {
  const server = net.createServer(socket => {
    let device: any = null;
    let key = '';
    let buf = '';
    let queue = Promise.resolve();
    const loginTimer = setTimeout(() => { if (!device) socket.destroy(); }, LOGIN_TIMEOUT_MS);
    socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());

    const onCommand = ({ deviceId, command }: any) => {
      if (!device || String(device._id) !== deviceId || socket.destroyed) return;
      commandService.markSent(command._id).then(ok => { if (ok) sendCommand(command); }).catch(err => console.error('[tcp]', err.message));
    };
    const onRevoked = (deviceId: string) => { if (device && String(device._id) === deviceId) socket.destroy(); };

    const sendCommand = (command: any) => {
      socket.write(`CMD:${command._id}:${JSON.stringify({ name: command.name, payload: command.payload ?? {} })}\n`);
    };

    const handleLine = async (line: string) => {
      if (socket.destroyed) return;
      if (!device) {
        device = await deviceService.getByApiKey(line);
        key = line;
        if (!device) { socket.end('ERR:invalid_key\n'); return; }
        clearTimeout(loginTimer);
        socket.write('OK\n');
        if (socket.destroyed) return;
        commandBus.on('command.created', onCommand);
        commandBus.on('device.revoked', onRevoked);
        await commandService.deliverPending(String(device._id), sendCommand);
      } else if (line.startsWith('ACK:')) {
        const [commandId, status] = line.slice(4).split(':');
        await commandService.acknowledge(commandId, String(device._id), ackStatus(status));
      } else {
        device = await deviceService.getByApiKey(key) ?? device; // clock settings may have changed
        await ingestFromDevice(device, parseLoose(line));
      }
    };

    socket.on('data', chunk => {
      buf += chunk.toString();
      if (buf.length > (device ? MAX_LINE : MAX_LOGIN)) { socket.destroy(); return; }
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      // One line at a time: the key must be checked before the readings behind it.
      for (const line of lines.map(l => l.trim()).filter(Boolean)) {
        queue = queue.then(() => handleLine(line)).catch(err => console.error('[tcp]', err.message));
      }
    });
    socket.on('close', () => { clearTimeout(loginTimer); commandBus.off('command.created', onCommand); commandBus.off('device.revoked', onRevoked); });
    socket.on('error', () => socket.destroy());
  });

  server.maxConnections = 5000;
  server.on('error', err => console.error('[tcp] server error:', err.message));
  server.listen(config.tcpPort, config.rawHost, () => console.log(`🔌 TCP server listening on port ${config.tcpPort}`));
  return server;
}
