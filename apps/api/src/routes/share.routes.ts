import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { authenticate, can } from '../middleware/auth.js';
import { deviceSchemasFor, publicDevice, widgetDataFor } from '../services/widget-data.service.js';
import { expiryFrom, isFieldKey, isObjectId, pick, str } from '../lib/input.js';
import { Share } from '../models/Share.js';
import { Page } from '../models/Page.js';
import { Organization } from '../models/Organization.js';
import { deviceService } from '../services/device.service.js';
import { telemetryService } from '../services/telemetry.service.js';
import { commandService } from '../services/command.service.js';

export async function shareRoutes(app: FastifyInstance) {

  /* ── Authenticated: create a share ──────────────────────────── */
  app.post('/share', { preHandler: authenticate }, async (req, reply) => {
    const { type, resourceId, sections, label, expiresSeconds } = (req.body ?? {}) as any;
    if (!['device', 'page'].includes(type) || !isObjectId(resourceId)) return reply.code(400).send({ error: 'type and resourceId required' });
    // A share link makes data public, so it needs the right to manage what is being shared.
    if (!can(req.user, type === 'device' ? 'devices:write' : 'dashboards:write')) return reply.code(403).send({ error: 'You cannot share this' });
    const owned = type === 'device'
      ? await deviceService.getById(resourceId, req.user.orgId)
      : await Page.exists({ _id: resourceId, orgId: req.user.orgId });
    if (!owned) return reply.code(404).send({ error: 'Not found' });

    const expiresAt = expiryFrom(expiresSeconds);
    const token = nanoid(21);
    const share = await Share.create({
      orgId: req.user.orgId,
      type,
      resourceId,
      sections: Array.isArray(sections) ? sections.filter(s => typeof s === 'string').slice(0, 20) : [],
      token,
      label: str(label, 100),
      createdBy: req.user.sub,
      expiresAt,
    });
    return reply.code(201).send({ token, id: share._id, expiresAt });
  });

  /* ── Authenticated: list org shares ─────────────────────────── */
  app.get('/share', { preHandler: authenticate }, async (req, reply) => {
    const shares = await Share.find({ orgId: req.user.orgId }).sort({ createdAt: -1 }).lean();
    return reply.send({ data: shares });
  });

  /* ── Authenticated: revoke a share ──────────────────────────── */
  app.delete('/share/:token', { preHandler: authenticate }, async (req, reply) => {
    const { token } = req.params as any;
    if (!can(req.user, 'devices:write') && !can(req.user, 'dashboards:write')) return reply.code(403).send({ error: 'Forbidden' });
    const result = await Share.deleteOne({ token, orgId: req.user.orgId });
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Not found' });
    return reply.send({ ok: true });
  });

  /* ── Authenticated: extend/update share expiry ───────────────── */
  app.patch('/share/:token', { preHandler: authenticate }, async (req, reply) => {
    const { token } = req.params as any;
    if (!can(req.user, 'devices:write') && !can(req.user, 'dashboards:write')) return reply.code(403).send({ error: 'Forbidden' });
    const expiresAt = expiryFrom((req.body as any)?.expiresSeconds);
    const result = await Share.findOneAndUpdate(
      { token, orgId: req.user.orgId },
      { $set: { expiresAt } },
      { new: true }
    );
    if (!result) return reply.code(404).send({ error: 'Not found' });
    return reply.send({ ok: true, expiresAt: result.expiresAt });
  });

  /* ── Public: resolve share token → device data ───────────────── */
  app.get('/public/device/:token', async (req, reply) => {
    const { token } = req.params as any;
    const share = await Share.findOne({ token, type: 'device' }).lean();
    if (!share) return reply.code(404).send({ error: 'Share not found' });
    if (share.expiresAt && new Date() > share.expiresAt) {
      return reply.code(410).send({ error: 'Share link has expired', expired: true });
    }

    const device = await deviceService.getById(String(share.resourceId), String(share.orgId));
    if (!device) return reply.code(404).send({ error: 'Device not found' });

    const result: Record<string, unknown> = { device: publicDevice(device), sections: share.sections };

    if (share.sections.includes('metrics') || share.sections.includes('chart')) {
      result.latest = await telemetryService.getLatest(String(share.resourceId), String(share.orgId));
    }

    if (share.sections.includes('history')) {
      const cmds = await commandService.list(String(share.orgId), String(share.resourceId), 50);
      result.commandHistory = (cmds as any[]).slice(0, 50).map(c => ({
        _id: c._id, name: c.name, status: c.status,
        createdAt: c.createdAt, completedAt: c.completedAt,
      }));
    }

    return reply.send(result);
  });

  /* ── Public: telemetry series for shared device ──────────────── */
  app.get('/public/device/:token/series', async (req, reply) => {
    const { token } = req.params as any;
    const { field, from, to, limit } = req.query as any;

    const share = await Share.findOne({ token, type: 'device' }).lean();
    if (!share) return reply.code(404).send({ error: 'Share not found' });
    if (share.expiresAt && new Date() > share.expiresAt) {
      return reply.code(410).send({ error: 'Share link has expired', expired: true });
    }
    if (!share.sections.includes('chart')) return reply.code(403).send({ error: 'Chart not shared' });
    if (!isFieldKey(field)) return reply.code(400).send({ error: 'field required' });

    const series = await telemetryService.points(
      String(share.resourceId), String(share.orgId), field,
      from, to, limit ?? 500
    );
    return reply.send({ field, data: series });
  });

  /* ── Public: resolve share token → page data ─────────────────── */
  app.get('/public/page/:token', async (req, reply) => {
    const { token } = req.params as any;

    // The share record is the only authority: deleting it revokes the link, whatever the page still says.
    const share = await Share.findOne({ token, type: 'page' }).lean();
    if (share?.expiresAt && new Date() > share.expiresAt) {
      return reply.code(410).send({ error: 'Share link has expired', expired: true });
    }
    const page = share
      ? await Page.findOne({ _id: share.resourceId, orgId: share.orgId }).lean()
      : null;

    if (!page) return reply.code(404).send({ error: 'Page not found' });

    // Fetch org info for branding
    const org = await Organization.findById(page.orgId).select('name logoUrl').lean().catch(() => null);

    const [widgetData, deviceSchemas] = await Promise.all([widgetDataFor(page), deviceSchemasFor(page)]);

    return reply.send({
      page: pick(page, ['_id', 'name', 'description', 'widgets', 'allowExports', 'brandTitle', 'brandLogoUrl', 'updatedAt']),
      widgetData,
      deviceSchemas,
      org: org ? { name: org.name, logoUrl: org.logoUrl } : null,
    });
  });
}
