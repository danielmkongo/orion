// @ts-ignore — coap ships no TS declarations; types are 'any'
import coap from 'coap';
import { config } from '../config/index.js';
import { deviceService } from './device.service.js';
import { commandService, ackStatus } from './command.service.js';
import { ingestFromDevice, parsePayload } from './ingest.service.js';

export function startCoapServer() {
  const server = coap.createServer();

  server.on('request', async (req: any, res: any) => {
    const reply = (code: string, body?: object) => { res.code = code; res.end(body ? JSON.stringify(body) : undefined); };
    try {
      const [pathname, qs] = String(req.url).split('?');
      const route = `${req.method} ${pathname}`;
      if (!['POST /telemetry', 'GET /commands/pending', 'POST /commands/ack'].includes(route)) return reply('4.04');

      const apiKey = (req.headers?.['x-api-key'] as string) ?? new URLSearchParams(qs ?? '').get('apiKey');
      if (!apiKey) return reply('4.01');
      const device = await deviceService.getByApiKey(apiKey) as any;
      if (!device) return reply('4.03');
      const raw = req.payload?.toString() || '{}';

      if (route === 'POST /telemetry') {
        await ingestFromDevice(device, parsePayload(raw, device.payloadFormat));
        return reply('2.04', { ok: true });
      }
      if (route === 'GET /commands/pending') {
        return reply('2.05', { commands: await commandService.getPending(String(device._id)) });
      }
      const body = parsePayload(raw) as any;
      await commandService.acknowledge(body.commandId, String(device._id), ackStatus(body.status), body.response, body.errorMessage);
      return reply('2.04', { ok: true });
    } catch (err: any) {
      console.error('[coap]', err.message);
      reply('5.00');
    }
  });

  server.on('error', (err: Error) => console.error('[coap] server error:', err.message));
  server.listen(config.coapPort, config.rawHost, () => console.log(`🌐 CoAP server listening on UDP port ${config.coapPort}`));
  return server;
}
