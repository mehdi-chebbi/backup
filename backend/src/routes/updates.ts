import { Router, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { query, queryOne, queryAll } from '../db';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { UPLOADS_DIR } from './settings';

export const router = Router();

router.use(requireAuth);

// ─── Multer config for binary uploads ──────────────────────────────

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const unique = crypto.randomBytes(8).toString('hex');
    cb(null, `${Date.now()}-${unique}-${file.originalname}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 }, // 500MB max per binary
});

// ─── List all updates ──────────────────────────────────────────────

router.get('/', async (_req: Request, res: Response) => {
  try {
    const updates = await queryAll(
      `SELECT au.*,
        (SELECT COUNT(*) FROM agent_update_statuses WHERE update_id = au.id AND status = 'updated') as updated_count,
        (SELECT COUNT(*) FROM agent_update_statuses WHERE update_id = au.id AND status = 'downloading') as downloading_count,
        (SELECT COUNT(*) FROM agent_update_statuses WHERE update_id = au.id AND status = 'pending') as pending_count,
        (SELECT COUNT(*) FROM agent_update_statuses WHERE update_id = au.id AND status = 'failed') as failed_count
       FROM agent_updates au
       ORDER BY au.released_at DESC`
    );

    res.json(updates);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] List error:', msg);
    res.status(500).json({ error: 'Failed to fetch updates' });
  }
});

// ─── Get latest version ────────────────────────────────────────────

router.get('/latest', async (_req: Request, res: Response) => {
  try {
    const latest = await queryOne(
      'SELECT * FROM agent_updates ORDER BY released_at DESC LIMIT 1'
    );
    res.json(latest);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Latest error:', msg);
    res.status(500).json({ error: 'Failed to fetch latest update' });
  }
});

// ─── Upload new version (admin only) ───────────────────────────────

router.post('/', requireAdmin, upload.fields([
  { name: 'windows_binary', maxCount: 1 },
  { name: 'macos_binary', maxCount: 1 },
  { name: 'macos_arm_binary', maxCount: 1 },
]), async (req: Request, res: Response) => {
  try {
    const { version } = req.body;

    if (!version) {
      res.status(400).json({ error: 'Version is required' });
      return;
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;

    const windowsBinary = files?.windows_binary?.[0]?.path || null;
    const macosBinary = files?.macos_binary?.[0]?.path || null;
    const macosArmBinary = files?.macos_arm_binary?.[0]?.path || null;

    // Compute checksums
    const windowsChecksum = windowsBinary ? computeChecksum(windowsBinary) : null;
    const macosChecksum = macosBinary ? computeChecksum(macosBinary) : null;
    const macosArmChecksum = macosArmBinary ? computeChecksum(macosArmBinary) : null;

    const result = await queryOne<{ id: number }>(
      `INSERT INTO agent_updates (version, windows_binary, macos_binary, macos_arm_binary, windows_checksum, macos_checksum, macos_arm_checksum)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [version, windowsBinary, macosBinary, macosArmBinary, windowsChecksum, macosChecksum, macosArmChecksum]
    );

    res.json({ success: true, id: result?.id });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Upload error:', msg);
    res.status(500).json({ error: 'Failed to upload update' });
  }
});

// ─── Push update to all agents (admin only) ────────────────────────

router.post('/:id/push-all', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { os: targetOs } = req.body;

    const update = await queryOne<{ id: number }>(
      'SELECT id FROM agent_updates WHERE id = $1',
      [id]
    );

    if (!update) {
      res.status(404).json({ error: 'Update not found' });
      return;
    }

    // Mark update as pushed
    await query(
      'UPDATE agent_updates SET pushed_at = NOW(), pushed_by = $2 WHERE id = $1',
      [id, req.user!.id]
    );

    // Build OS filter for agents
    let osFilter = '';
    const osParams: string[] = [];
    if (targetOs === 'windows') {
      osFilter = " AND os = 'windows'";
    } else if (targetOs === 'macos') {
      osFilter = " AND os IN ('macos', 'darwin')";
    }

    // Create update statuses for approved agents matching the target OS
    const agents = await queryAll<{ uuid: string }>(
      `SELECT uuid FROM agents WHERE status = 'approved'${osFilter}`
    );

    for (const agent of agents) {
      // Skip if already has a pending update for this version
      const existing = await queryOne<{ id: number }>(
        'SELECT id FROM agent_update_statuses WHERE agent_uuid = $1 AND update_id = $2',
        [agent.uuid, id]
      );

      if (!existing) {
        await query(
          `INSERT INTO agent_update_statuses (agent_uuid, update_id, status) VALUES ($1, $2, 'pending')`,
          [agent.uuid, id]
        );
      }
    }

    res.json({ success: true, agentsNotified: agents.length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Push all error:', msg);
    res.status(500).json({ error: 'Failed to push update' });
  }
});

// ─── Push update to selected agents (admin only) ───────────────────

router.post('/:id/push-selected', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { agent_uuids } = req.body;

    if (!agent_uuids || !Array.isArray(agent_uuids)) {
      res.status(400).json({ error: 'agent_uuids array is required' });
      return;
    }

    const update = await queryOne<{ id: number }>(
      'SELECT id FROM agent_updates WHERE id = $1',
      [id]
    );

    if (!update) {
      res.status(404).json({ error: 'Update not found' });
      return;
    }

    // Mark update as pushed if not already
    await query(
      `UPDATE agent_updates SET pushed_at = COALESCE(pushed_at, NOW()), pushed_by = COALESCE(pushed_by, $2) WHERE id = $1`,
      [id, req.user!.id]
    );

    for (const uuid of agent_uuids) {
      const existing = await queryOne<{ id: number }>(
        'SELECT id FROM agent_update_statuses WHERE agent_uuid = $1 AND update_id = $2',
        [uuid, id]
      );

      if (!existing) {
        await query(
          `INSERT INTO agent_update_statuses (agent_uuid, update_id, status) VALUES ($1, $2, 'pending')`,
          [uuid, id]
        );
      }
    }

    res.json({ success: true, agentsNotified: agent_uuids.length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Push selected error:', msg);
    res.status(500).json({ error: 'Failed to push update' });
  }
});

// ─── Get per-agent update status ────────────────────────────────────

router.get('/:id/status', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const targetOs = req.query.os as string | undefined;

    let osFilter = '';
    if (targetOs === 'windows') {
      osFilter = " AND a.os = 'windows'";
    } else if (targetOs === 'macos') {
      osFilter = " AND a.os IN ('macos', 'darwin')";
    }

    const statuses = await queryAll<{
      agent_uuid: string;
      status: string;
      attempted_at: Date;
      completed_at: Date;
      error_message: string;
      display_name: string;
      hostname: string;
      agent_version: string;
      os: string;
    }>(
      `SELECT aus.*, a.display_name, a.hostname, a.agent_version, a.os
       FROM agent_update_statuses aus
       JOIN agents a ON a.uuid = aus.agent_uuid
       WHERE aus.update_id = $1${osFilter}
       ORDER BY aus.status, a.display_name`,
      [id]
    );

    res.json(statuses);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Status error:', msg);
    res.status(500).json({ error: 'Failed to fetch update status' });
  }
});

// ─── Delete update (admin only) ────────────────────────────────────

router.delete('/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Get binary paths to delete files
    const update = await queryOne<{
      windows_binary: string;
      macos_binary: string;
      macos_arm_binary: string;
    }>('SELECT * FROM agent_updates WHERE id = $1', [id]);

    if (!update) {
      res.status(404).json({ error: 'Update not found' });
      return;
    }

    // Delete binary files
    for (const binaryPath of [update.windows_binary, update.macos_binary, update.macos_arm_binary]) {
      if (binaryPath) {
        try {
          fs.unlinkSync(binaryPath);
        } catch {
          // Ignore file deletion errors
        }
      }
    }

    // Delete from database (cascades to agent_update_statuses)
    await query('DELETE FROM agent_updates WHERE id = $1', [id]);

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Updates] Delete error:', msg);
    res.status(500).json({ error: 'Failed to delete update' });
  }
});

// ─── Helper: compute SHA256 checksum ───────────────────────────────

function computeChecksum(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return 'sha256:' + crypto.createHash('sha256').update(data).digest('hex');
}
