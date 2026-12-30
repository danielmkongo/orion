import dgram from 'node:dgram';
import { config } from '../config/index.js';
import { deviceService } from './device.service.js';
import { ingestFromDevice, parseLoose } from './ingest.service.js';

async function handle(text: string): Promise<void> {
  // Packet format: {apiKey}|{payload}
  const sep = text.indexOf('|');
  if (sep < 1) return;
  const device = await deviceService.getByApiKey(text.slice(0, sep).trim());
  if (device) await ingestFromDevice(device, parseLoose(text.slice(sep + 1).trim()));
}

export function startUdpServer(): dgram.Socket {
  const server = dgram.createSocket('udp4');
  server.on('message', msg => {
    handle(msg.toString().trim()).catch(err => console.error('[udp]', err.message));
  });
  server.on('error', err => console.error('[udp] server error:', err.message));
  server.bind(config.udpPort, config.rawHost, () => console.log(`📻 UDP server listening on port ${config.udpPort}`));
  return server;
}
