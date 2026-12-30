import mqtt from 'mqtt';
import { Device } from '../models/Device.js';
import { config } from '../config/index.js';
import { commandService, ackStatus } from './command.service.js';
import { ingestFromDevice, parsePayload } from './ingest.service.js';
import { commandBus } from './command-bus.js';

const MAX_MESSAGE = 2 * 1024 * 1024; // room for a block of fast samples

function formatPayload(data: Record<string, unknown>, format: string): string {
  switch (format) {
    case 'xml': return `<command>\n${Object.entries(data).map(([k, v]) => `  <${k}>${v}</${k}>`).join('\n')}\n</command>`;
    case 'csv': { const keys = Object.keys(data); return `${keys.join(',')}\n${keys.map(k => data[k]).join(',')}`; }
    case 'raw': return Object.entries(data).map(([k, v]) => `${k}=${v}`).join('&');
    default: return JSON.stringify(data);
  }
}

class MqttService {
  private client: mqtt.MqttClient | null = null;

  start() {
    if (!config.mqttBrokerUrl) {
      console.log('📡 MQTT bridge off (MQTT_BROKER_URL not set)');
      return;
    }
    this.client = mqtt.connect(config.mqttBrokerUrl, {
      username: config.mqttUsername || undefined,
      password: config.mqttPassword || undefined,
      clientId: `orion-bridge-${Math.random().toString(16).slice(2, 10)}`,
      clean: true,
      reconnectPeriod: 5_000,
      connectTimeout: 10_000,
    });

    this.client.on('connect', () => {
      console.log('📡 MQTT connected');
      // Topics: /{serial}/data and /{serial}/commands/{cmdId}/ack
      this.client!.subscribe('+/+/data', { qos: 1 });
      this.client!.subscribe('+/+/commands/+/ack', { qos: 1 });
    });

    this.client.on('message', (topic, message) => {
      if (message.length > MAX_MESSAGE) return;
      this.handleMessage(topic, message.toString()).catch(err => console.error('[mqtt]', err.message));
    });

    this.client.on('error', err => console.error('MQTT error:', err.message));
    this.client.on('reconnect', () => console.log('MQTT reconnecting…'));

    commandBus.on('command.created', ({ deviceId, command }: any) => {
      this.deliverCommand(deviceId, command).catch(() => {});
    });
  }

  private async handleMessage(topic: string, raw: string) {
    // topic format: /{serial}/data  →  split('/') = ['', serial, 'data']
    const parts = topic.split('/');

    if (parts[parts.length - 1] === 'data') {
      const serial = parts[parts.length - 2];
      await this.handleTelemetry(serial, raw);
    } else if (parts[parts.length - 1] === 'ack') {
      // /{serial}/commands/{commandId}/ack
      const serial    = parts[parts.length - 4];
      const commandId = parts[parts.length - 2];
      await this.handleAck(serial, commandId, raw);
    }
  }

  /**
   * Which device sent this? A key inside the message must match. Without one, the serial number has to
   * point to exactly one device, so a copied serial in another organisation cannot capture its data.
   */
  private async identify(serial: string, raw: string): Promise<{ device: any; body: Record<string, any> } | null> {
    if (!serial) return null;
    const candidates = await Device.find({ serialNumber: serial }).limit(10).lean() as any[];
    for (const device of candidates) {
      const body = parsePayload(raw, device.payloadFormat);
      if (body.api_key !== undefined) {
        if (body.api_key === device.apiKey) return { device, body };
      } else if (!config.mqttRequireKey && candidates.length === 1) {
        return { device, body };
      }
    }
    return null;
  }

  private async handleTelemetry(serial: string, raw: string) {
    const match = await this.identify(serial, raw);
    if (!match) return;
    await ingestFromDevice(match.device, match.body);
    // It is listening now, so hand over what was ordered while the broker was out of reach.
    if (match.device.protocol === 'mqtt' && this.client?.connected) {
      await commandService.deliverPending(String(match.device._id), command => this.publishCommand(match.device, command));
    }
  }

  private async handleAck(serial: string, commandId: string, raw: string) {
    const match = await this.identify(serial, raw);
    if (!match) return;
    const { device, body } = match;
    await commandService.acknowledge(commandId, String(device._id), ackStatus(body.status), body.response, body.errorMessage);
  }

  async deliverCommand(deviceId: string, command: any) {
    if (!this.client?.connected) return;

    const device = await Device.findById(deviceId).lean() as any;
    if (!device) return;

    // Devices on other protocols collect their commands themselves; marking them sent would hide them.
    if (device.protocol === 'mqtt' && !(await commandService.markSent(command._id))) return;
    this.publishCommand(device, command);
  }

  private publishCommand(device: any, command: any) {
    const serial = device.serialNumber ?? String(device._id).slice(-8);
    const topic = `/${serial}/commands`;
    const payload = formatPayload(
      { commandId: String(command._id), name: command.name, payload: JSON.stringify(command.payload ?? {}) },
      device.payloadFormat ?? 'json'
    );

    this.client?.publish(topic, payload, { qos: 1 });
  }

  publish(topic: string, payload: string) {
    if (!this.client?.connected) throw new Error('the MQTT broker is not connected');
    // Command topics belong to the platform; rules may not forge messages on them.
    if (/\/commands(\/|$)/.test(topic) || /[#+]/.test(topic)) throw new Error('that topic is reserved');
    this.client.publish(topic, payload, { qos: 0 });
  }

  isConnected() {
    return this.client?.connected ?? false;
  }
}

export const mqttService = new MqttService();
