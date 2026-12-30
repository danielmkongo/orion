import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { requirePermission } from '../middleware/auth.js';
import { Page } from '../models/Page.js';
import { Share } from '../models/Share.js';
import { Organization } from '../models/Organization.js';
import { deviceSchemasFor, widgetDataFor } from '../services/widget-data.service.js';
import { expiryFrom, pick, str } from '../lib/input.js';

export async function pageRoutes(app: FastifyInstance) {

  /* ── List org pages ──────────────────────────────────────────── */
  app.get('/pages', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const pages = await Page.find({ orgId: req.user.orgId }).sort({ createdAt: -1 }).lean();
    return reply.send({ data: pages });
  });

  /* ── Create page ─────────────────────────────────────────────── */
  app.post('/pages', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const name = str((req.body as any)?.name, 200);
    const description = str((req.body as any)?.description, 1000);
    if (!name) return reply.code(400).send({ error: 'name required' });
    const page = await Page.create({
      orgId: req.user.orgId,
      name,
      description,
      widgets: [],
      createdBy: req.user.sub,
    });
    return reply.code(201).send(page);
  });

  /* ── Get single page ─────────────────────────────────────────── */
  app.get('/pages/:id', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const page = await Page.findOne({ _id: (req.params as any).id, orgId: req.user.orgId }).lean();
    if (!page) return reply.code(404).send({ error: 'Not found' });
    return reply.send(page);
  });

  /* ── Update page (name, description, widgets) ────────────────── */
  app.patch('/pages/:id', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const page = await Page.findOneAndUpdate(
      { _id: (req.params as any).id, orgId: req.user.orgId },
      { $set: pick(req.body, ['name', 'description', 'widgets', 'allowExports', 'brandTitle', 'brandLogoUrl']) },
      { new: true, runValidators: true }
    );
    if (!page) return reply.code(404).send({ error: 'Not found' });
    return reply.send(page);
  });

  /* ── Delete page ─────────────────────────────────────────────── */
  app.delete('/pages/:id', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const page = await Page.findOneAndDelete({ _id: (req.params as any).id, orgId: req.user.orgId });
    if (!page) return reply.code(404).send({ error: 'Not found' });
    // Clean up any share record
    if (page.shareToken) await Share.deleteOne({ token: page.shareToken });
    return reply.send({ ok: true });
  });

  /* ── Publish page → generate share token ─────────────────────── */
  app.post('/pages/:id/publish', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const existing = await Page.findOne({ _id: (req.params as any).id, orgId: req.user.orgId });
    if (!existing) return reply.code(404).send({ error: 'Not found' });

    const { expiresSeconds } = (req.body as any) ?? {};
    const expiresAt = expiryFrom(expiresSeconds);

    // If already published, update the expiry on the existing share record
    if (existing.shareToken) {
      if (expiresSeconds !== undefined) {
        await Share.findOneAndUpdate({ token: existing.shareToken }, { $set: { expiresAt } });
      }
      const share = await Share.findOne({ token: existing.shareToken }).lean();
      return reply.send({ token: existing.shareToken, expiresAt: share?.expiresAt ?? null });
    }

    const token = nanoid(21);
    await Share.create({
      orgId: req.user.orgId,
      type: 'page',
      resourceId: existing._id,
      sections: [],
      token,
      createdBy: req.user.sub,
      expiresAt,
    });
    existing.shareToken = token;
    await existing.save();
    return reply.send({ token, expiresAt });
  });

  /* ── Live preview data (authenticated) — same shape as public endpoint ── */
  app.get('/pages/:id/preview', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const page = await Page.findOne({ _id: (req.params as any).id, orgId: req.user.orgId }).lean();
    if (!page) return reply.code(404).send({ error: 'Not found' });

    const org = await Organization.findById(page.orgId).select('name logoUrl').lean().catch(() => null);
    const [widgetData, deviceSchemas] = await Promise.all([widgetDataFor(page), deviceSchemasFor(page)]);

    return reply.send({
      page,
      widgetData,
      org: org ? { name: org.name, logoUrl: org.logoUrl } : null,
      deviceSchemas,
    });
  });

  /* ── Unpublish page → revoke share token ─────────────────────── */
  app.delete('/pages/:id/publish', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const page = await Page.findOne({ _id: (req.params as any).id, orgId: req.user.orgId });
    if (!page) return reply.code(404).send({ error: 'Not found' });
    if (page.shareToken) {
      await Share.deleteOne({ token: page.shareToken });
      page.shareToken = undefined;
      await page.save();
    }
    return reply.send({ ok: true });
  });
}
