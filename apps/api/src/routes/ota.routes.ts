import type { FastifyInstance } from 'fastify';
import { Firmware } from '../models/Firmware.js';
import { otaService } from '../services/ota.service.js';
import { authenticateDevice, requirePermission } from '../middleware/auth.js';
import { pick } from '../lib/input.js';
import { createWriteStream, mkdirSync } from 'fs';
import { unlink } from 'fs/promises';
import { createHash } from 'crypto';
import { pipeline } from 'stream/promises';
import path from 'path';
import { nanoid } from 'nanoid';

export const UPLOADS_DIR = process.env.UPLOADS_DIR ?? path.join(process.cwd(), 'uploads', 'firmware');
mkdirSync(UPLOADS_DIR, { recursive: true });

/** Only firmware images. Anything a browser could run (html, svg, js…) would be served from our own domain. */
const FIRMWARE_EXT = new Set(['.bin', '.hex', '.elf', '.uf2', '.img', '.fw', '.zip', '.gz', '.tgz']);
const EDITABLE = ['name', 'version', 'category', 'size', 'status', 'changelog', 'fileUrl', 'checksum', 'sha256'] as const;

function validUrl(value: unknown): boolean {
  if (value === undefined || value === '') return true;
  try { return /^https?:$/.test(new URL(String(value), 'https://local.invalid').protocol); } catch { return false; }
}

export async function otaRoutes(app: FastifyInstance) {
  /* ── Firmware list ── */
  app.get('/firmware', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    return reply.send({ data: await otaService.list(req.user.orgId, (req.query as any).status) });
  });

  /* ── Create firmware (JSON or multipart) ── */
  app.post('/firmware', { preHandler: requirePermission('ota:write') }, async (req, reply) => {
    const contentType = req.headers['content-type'] ?? '';

    if (contentType.includes('multipart/form-data')) {
      const parts = req.parts();
      const fields: Record<string, string> = {};
      let fileUrl: string | undefined;
      let checksum: string | undefined;
      let sha256: string | undefined;
      let size = 0;

      for await (const part of parts) {
        if (part.type === 'file') {
          const ext = path.extname(part.filename || 'firmware.bin').toLowerCase();
          if (!FIRMWARE_EXT.has(ext)) {
            return reply.code(400).send({ error: `Firmware must be one of: ${[...FIRMWARE_EXT].join(' ')}` });
          }
          const filename = `${req.user.orgId}-${nanoid(8)}${ext}`;
          const dest = path.join(UPLOADS_DIR, filename);
          const hash = createHash('md5');       // what deployed device firmware checks
          const strong = createHash('sha256');
          const ws = createWriteStream(dest);

          await pipeline(
            part.file,
            async function* (source) {
              for await (const chunk of source) {
                hash.update(chunk);
                strong.update(chunk);
                size += chunk.length;
                yield chunk;
              }
            },
            ws
          );

          if (part.file.truncated) {
            await unlink(dest).catch(() => {});
            return reply.code(413).send({ error: 'Firmware file is too large (50 MB maximum)' });
          }

          const publicPath = process.env.API_BASE_URL ?? '';
          fileUrl = `${publicPath}/uploads/firmware/${filename}`;
          checksum = hash.digest('hex');
          sha256 = strong.digest('hex');
          fields.size = `${Math.round(size / 1024)} KB`;
        } else {
          fields[(part as any).fieldname] = (part as any).value;
        }
      }

      const fw = await Firmware.create({ ...pick(fields, EDITABLE), status: 'ready', orgId: req.user.orgId, fileUrl, checksum, sha256 });
      return reply.code(201).send(fw);
    }

    // Plain JSON (external fileUrl provided)
    const body = pick(req.body, EDITABLE);
    if (!validUrl(body.fileUrl)) return reply.code(400).send({ error: 'fileUrl must be an http(s) address' });
    if (body.status === 'active') return reply.code(400).send({ error: 'Deploy a version to make it active' });
    const fw = await Firmware.create({ ...body, orgId: req.user.orgId });
    return reply.code(201).send(fw);
  });

  app.patch('/firmware/:id', { preHandler: requirePermission('ota:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const changes = pick(req.body, EDITABLE);
    if (!validUrl(changes.fileUrl)) return reply.code(400).send({ error: 'fileUrl must be an http(s) address' });
    // Only a rollout, which says for which devices, may start offering a version.
    if (changes.status === 'active') return reply.code(400).send({ error: 'Deploy a version to make it active' });
    const fw = await Firmware.findOneAndUpdate(
      { _id: id, orgId: req.user.orgId },
      { $set: changes },
      { new: true, runValidators: true }
    );
    if (!fw) return reply.code(404).send({ error: 'Firmware not found' });
    return reply.send(fw);
  });

  app.delete('/firmware/:id', { preHandler: requirePermission('ota:write') }, async (req, reply) => {
    const { id } = req.params as any;
    await Firmware.findOneAndDelete({ _id: id, orgId: req.user.orgId });
    return reply.send({ ok: true });
  });

  /* ── Device version-check (no auth — device uses apiKey) ── */
  app.get('/ota/check', async (req, reply) => {
    const { serialNumber, version } = req.query as any;
    if (!serialNumber || !version) return reply.code(400).send({ error: 'serialNumber, version, and apiKey required' });
    const device = await authenticateDevice(req, reply);
    if (!device) return reply;
    if (device.serialNumber !== serialNumber) return reply.code(401).send({ error: 'Invalid credentials' });

    const update = await otaService.updateFor(device, String(version).slice(0, 40));
    return reply.send(update ? { update: true, ...update } : { update: false });
  });

  /* ── Rollouts ── */
  app.get('/ota-jobs', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    return reply.send({ data: await otaService.jobs(req.user.orgId) });
  });

  app.post('/ota-jobs', { preHandler: requirePermission('ota:write') }, async (req, reply) => {
    const { job, error, status } = await otaService.deploy(req.user.orgId, (req.body ?? {}) as any);
    return error ? reply.code(status!).send({ error }) : reply.code(201).send(job);
  });

  app.post('/ota-jobs/:id/stop', { preHandler: requirePermission('ota:write') }, async (req, reply) => {
    const job = await otaService.stop(req.user.orgId, (req.params as any).id);
    if (!job) return reply.code(404).send({ error: 'Rollout not found' });
    return reply.send(job);
  });
}
