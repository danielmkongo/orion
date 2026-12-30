import { Rule } from '../models/Rule.js';
import { Alert } from '../models/Alert.js';
import { Organization } from '../models/Organization.js';
import { emailService } from './email.service.js';
import { smsService } from './sms.service.js';
import { webhookService } from './webhook.service.js';
import { mqttService } from './mqtt.service.js';
import { commandService } from './command.service.js';
import { realtimeService } from './realtime.service.js';

import { isObjectId } from '../lib/input.js';

/** The rule editor stores the payload as text. */
function commandPayload(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return value ? { value } : {}; }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : value === undefined || value === null || value === '' ? {} : { value };
}

/** Rules use low/medium/high/critical; alerts use info/warning/error/critical. */
const SEVERITY: Record<string, string> = {
  low: 'info', medium: 'warning', high: 'error', critical: 'critical',
  info: 'info', warning: 'warning', error: 'error',
};

function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_, key) => vars[key] ?? '');
}

function evalCondition(field: string, operator: string, ruleValue: unknown, fieldValue: unknown): boolean {
  const fv = typeof fieldValue === 'number' ? fieldValue : parseFloat(String(fieldValue));
  const rv = typeof ruleValue === 'number' ? ruleValue : parseFloat(String(ruleValue));

  switch (operator) {
    case 'gt':  return !isNaN(fv) && !isNaN(rv) && fv > rv;
    case 'gte': return !isNaN(fv) && !isNaN(rv) && fv >= rv;
    case 'lt':  return !isNaN(fv) && !isNaN(rv) && fv < rv;
    case 'lte': return !isNaN(fv) && !isNaN(rv) && fv <= rv;
    case 'eq':  return String(fieldValue) === String(ruleValue);
    case 'neq': return String(fieldValue) !== String(ruleValue);
    case 'contains': return String(fieldValue).toLowerCase().includes(String(ruleValue).toLowerCase());
    default:    return false;
  }
}

export class RuleEngineService {
  async evaluate(
    orgId: string,
    deviceId: string,
    fields: Record<string, unknown>,
    device: { name?: string; serialNumber?: string } & Record<string, unknown>,
    trigger: 'telemetry' | 'device_status' = 'telemetry',
    /** Lowest and highest sample of each fast parameter: "above" looks at the highest, "below" at the lowest. */
    ranges: Record<string, { min: number; max: number }> = {},
  ): Promise<void> {
    const rules = await Rule.find({
      orgId,
      isEnabled: true,
      triggerType: trigger,
      $or: [
        { deviceIds: { $size: 0 } },
        { deviceIds: deviceId },
      ],
    }).lean();

    if (!rules.length) return;

    for (const rule of rules) {
      // Nothing to test must never mean "always true".
      if (!rule.conditions.length) continue;

      // Evaluate conditions
      const results = rule.conditions.map(c => {
        const range = ranges[c.field];
        const fieldValue = range ? (/^gt/.test(c.operator) ? range.max : range.min) : (fields as any)[c.field];
        if (fieldValue === undefined) return false;
        return evalCondition(c.field, c.operator, c.value, fieldValue);
      });

      const triggered = rule.conditionLogic === 'or'
        ? results.some(Boolean)
        : results.every(Boolean);

      if (!triggered) continue;

      const field = rule.conditions[0].field;
      const first = ranges[field];
      const value = first ? (/^gt/.test(rule.conditions[0].operator) ? first.max : first.min) : (fields as any)[field];
      await this.fire(rule, orgId, deviceId, device, fields, { field, value: String(value ?? '') });
    }
  }

  /** Run a rule's actions, unless this device set it off too recently. */
  async fire(
    rule: any,
    orgId: string,
    deviceId: string,
    device: { name?: string },
    fields: Record<string, unknown>,
    subject: { field: string; value: string },
  ): Promise<void> {
    // One conditional write, so two readings arriving together trigger it once.
    const now = new Date();
    const quietSince = new Date(+now - (rule.cooldownSeconds ?? 300) * 1000);
    const claimed = await Rule.updateOne(
      { _id: rule._id, [`firedAt.${deviceId}`]: { $not: { $gt: quietSince } } },
      { $inc: { fireCount: 1 }, $set: { lastFiredAt: now, [`firedAt.${deviceId}`]: now } },
    );
    if (!claimed.modifiedCount) return;

    const org = await Organization.findById(orgId).select('name').lean();
    const vars: Record<string, string> = {
      'device.name': device.name ?? '',
      'device.id':   deviceId,
      'org.name':    org?.name ?? '',
      'rule.name':   rule.name ?? '',
      timestamp:     new Date().toISOString(),
      ...subject,
    };
    const problems: string[] = [];
    for (const action of rule.actions) {
      try {
        await this.fireAction(action.type, (action.config ?? {}) as Record<string, unknown>, vars, rule, orgId, deviceId, fields);
      } catch (err: any) {
        console.error(`[rule-engine] action "${action.type}" failed for rule ${rule._id}: ${err.message}`);
        // Provider errors can name our mail server or account; those stay in the server log.
        const mine = !['email', 'sms'].includes(action.type) || /not set up/.test(err.message);
        problems.push(`${action.type}: ${mine ? String(err.message).slice(0, 200) : 'the provider refused it or could not be reached'}`);
      }
    }
    // Shown on the rule, so a warning that never went out does not look like one that did.
    if (problems.length || rule.lastError) await Rule.updateOne({ _id: rule._id }, { $set: { lastError: problems.join('; ') || null } });
  }

  private async fireAction(
    type: string,
    config: Record<string, unknown>,
    vars: Record<string, string>,
    rule: any,
    orgId: string,
    deviceId: string,
    fields: Record<string, unknown>
  ): Promise<void> {
    switch (type) {
      case 'email':
        await emailService.send(
          {
            to:      interpolate(String(config.to ?? ''), vars),
            subject: interpolate(String(config.subject || rule.name), vars),
            body:    interpolate(String(config.body || '{{device.name}}: {{field}} is {{value}} ({{timestamp}})'), vars),
          },
          vars
        );
        break;

      case 'sms':
        await smsService.send(
          interpolate(String(config.phone ?? config.to ?? ''), vars),
          interpolate(String(config.message || config.body || '{{rule.name}}: {{device.name}}, {{field}} is {{value}}'), vars),
          vars
        );
        break;

      case 'webhook':
        await webhookService.dispatch(
          {
            url:     String(config.url ?? ''),
            method:  String(config.method ?? 'POST'),
            headers: (config.headers as Record<string, string>) ?? {},
            body:    String(config.body || JSON.stringify({ rule: rule.name, ...vars })),
          },
          vars
        );
        break;

      case 'mqtt_publish':
        mqttService.publish(
          interpolate(String(config.topic ?? ''), vars),
          interpolate(String(config.payload || JSON.stringify(vars)), vars)
        );
        break;

      case 'alert':
      case 'notification': {
        const alert = await Alert.create({
          orgId,
          deviceId,
          ruleId: rule._id,
          severity: SEVERITY[String(config.severity ?? rule.priority)] ?? 'warning',
          title:   interpolate(String(config.title || rule.name), vars),
          message: interpolate(String(config.message || '{{device.name}}: {{field}} is {{value}}'), vars),
          context: { fields, rule: rule.name },
        });
        realtimeService.emitAlert(orgId, alert.toObject());
        break;
      }

      case 'command':
        if (!(await commandService.create(orgId, String(rule.createdBy), {
          // The rule may act on another device, e.g. a tank sensor that starts a pump.
          deviceId: isObjectId(config.deviceId) ? config.deviceId : deviceId,
          name:    interpolate(String(config.name ?? ''), vars),
          payload: commandPayload(config.payload),
        }))) throw new Error('the device or the command name is missing');
        break;
    }
  }
}

export const ruleEngineService = new RuleEngineService();
