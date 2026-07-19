import { Router, Request, Response } from 'express';
import { query, queryOne, queryAll, parseJsonField } from '../db';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { createFolder } from '../services/nas';
import { getBackupRuntime, requestCancel } from '../services/backup-runtime';
import crypto from 'crypto';

export const router = Router();

router.use(requireAuth);

// ─── List all agents (with computed status) ────────────────────────

router.get('/', async (req: Request, res: Response) => {
  try {
    const { search, status, os: osFilter, sort, dir } = req.query;

    let whereClauses: string[] = [];
    let params: unknown[] = [];
    let paramIdx = 1;

    // Search
    if (search) {
      whereClauses.push(`(a.display_name ILIKE $${paramIdx} OR a.hostname ILIKE $${paramIdx} OR a.username ILIKE $${paramIdx})`);
      params.push(`%${search}%`);
      paramIdx++;
    }

    // DB status filter (pending/approved/inactive)
    if (status && status !== 'all') {
      whereClauses.push(`a.status = $${paramIdx}`);
      params.push(status);
      paramIdx++;
    }

    // OS filter
    if (osFilter && osFilter !== 'all') {
      whereClauses.push(`a.os = $${paramIdx}`);
      params.push(osFilter);
      paramIdx++;
    }

    const where = whereClauses.length > 0 ? 'WHERE ' + whereClauses.join(' AND ') : '';

    // Sorting
    const sortCol = (sort as string) || 'created_at';
    const sortDir = (dir as string) === 'ASC' ? 'ASC' : 'DESC';
    const allowedSortCols = ['display_name', 'hostname', 'os', 'status', 'last_heartbeat', 'last_backup', 'nas_storage_used_bytes', 'agent_version', 'created_at'];
    const safeSort = allowedSortCols.includes(sortCol) ? sortCol : 'created_at';

    const agents = await queryAll(
      `SELECT a.*,
        CASE
          WHEN a.status = 'pending' THEN 'pending'
          WHEN a.status = 'approved' AND a.last_heartbeat > NOW() - INTERVAL '1 day' * (SELECT heartbeat_warning_days FROM settings WHERE id = 'main') THEN 'active'
          WHEN a.status = 'approved' AND a.last_heartbeat > NOW() - INTERVAL '1 day' * (SELECT heartbeat_inactive_days FROM settings WHERE id = 'main') THEN 'warning'
          WHEN a.status = 'approved' THEN 'inactive'
          ELSE a.status
        END as computed_status
       FROM agents a
       ${where}
       ORDER BY a.${safeSort} ${sortDir}`,
      params
    );

    // Merge live backup runtime state (running flag + file progress) from the
    // in-memory store into each agent row.
    const agentsWithRuntime = agents.map((a: Record<string, unknown>) => {
      const rt = getBackupRuntime(a.uuid as string);
      return {
        ...a,
        backup_running: rt.running,
        backup_files_backed: rt.filesBacked,
        backup_files_total: rt.filesTotal,
      };
    });

    res.json(agentsWithRuntime);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] List error:', msg);
    res.status(500).json({ error: 'Failed to fetch agents' });
  }
});

// ─── Get pending agents ────────────────────────────────────────────

router.get('/pending', async (_req: Request, res: Response) => {
  try {
    const agents = await queryAll(
      "SELECT * FROM agents WHERE status = 'pending' ORDER BY created_at DESC"
    );

    // Parse backup_folders JSON for each
    const parsed = agents.map(a => ({
      ...a,
      backup_folders: parseJsonField(a.backup_folders),
    }));

    res.json(parsed);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Pending list error:', msg);
    res.status(500).json({ error: 'Failed to fetch pending agents' });
  }
});

// ─── Get single agent ──────────────────────────────────────────────

router.get('/:uuid', async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;

    const agent = await queryOne('SELECT * FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    // Get alerts
    const alerts = await queryAll(
      'SELECT * FROM alerts WHERE agent_uuid = $1 AND is_active = TRUE ORDER BY created_at DESC',
      [uuid]
    );

    // Get recent backup logs
    const logs = await queryAll(
      'SELECT * FROM backup_logs WHERE agent_uuid = $1 ORDER BY created_at DESC LIMIT 50',
      [uuid]
    );

    // Get recent agent events (activity timeline)
    const events = await queryAll(
      'SELECT * FROM agent_events WHERE agent_uuid = $1 ORDER BY created_at DESC LIMIT 100',
      [uuid]
    );

    // Get backup history chart data (last 30 days)
    const backupHistory = await queryAll<{
      date: string;
      bytes: string;
      files: string;
    }>(
      `SELECT DATE(created_at) as date,
              COALESCE(SUM(bytes_uploaded), 0) as bytes,
              COALESCE(SUM(files_uploaded), 0) as files
       FROM backup_logs
       WHERE agent_uuid = $1 AND created_at > NOW() - INTERVAL '30 days'
       GROUP BY DATE(created_at)
       ORDER BY date ASC`,
      [uuid]
    );

    res.json({
      agent: {
        ...agent,
        backup_folders: parseJsonField(agent.backup_folders),
        // Live backup runtime state from the in-memory store
        backup_running: getBackupRuntime(uuid).running,
        backup_files_backed: getBackupRuntime(uuid).filesBacked,
        backup_files_total: getBackupRuntime(uuid).filesTotal,
      },
      alerts,
      logs: logs.map(l => ({
        ...l,
        errors_json: parseJsonField(l.errors_json),
      })),
      events: events.map(e => ({
        ...e,
        metadata: parseJsonField(e.metadata),
      })),
      backupHistory: backupHistory.map(h => ({
        date: h.date,
        bytes: parseInt(h.bytes, 10),
        files: parseInt(h.files, 10),
      })),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Get agent error:', msg);
    res.status(500).json({ error: 'Failed to fetch agent' });
  }
});

// ─── Approve agent (admin only) ────────────────────────────────────

router.post('/:uuid/approve', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;
    const { display_name, backup_folder, backup_folders, schedule_group } = req.body;

    const agent = await queryOne<{ status: string; username: string }>(
      'SELECT status, username FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    if (agent.status !== 'pending') {
      res.status(400).json({ error: 'Agent is not pending approval' });
      return;
    }

    // Sanitize username for NAS folder creation (strip $, invalid chars)
    const sanitizedUsername = agent.username.replace(/\$+$/, '').replace(/[^a-zA-Z0-9_.\-]/g, '_') || 'unknown';

    // Resolve display name
    const resolvedDisplayName = display_name || agent.username;

    // Resolve backup folder
    const resolvedBackupFolder = backup_folder || `/Backups/${sanitizedUsername}/`;

    // Resolve backup folders
    const defaultFolders = await queryOne<{ default_backup_folders: string }>(
      "SELECT default_backup_folders FROM settings WHERE id = 'main'"
    );
    const resolvedBackupFolders = backup_folders || parseJsonField<string[]>(defaultFolders?.default_backup_folders) || ['Documents', 'Desktop', 'Downloads', 'Pictures'];

    // Resolve schedule group (round-robin)
    let resolvedScheduleGroup = schedule_group;
    if (!resolvedScheduleGroup) {
      const lastGroup = await queryOne<{ max_group: string }>(
        "SELECT MAX(schedule_group) as max_group FROM agents WHERE status = 'approved'"
      );
      const maxGroup = parseInt(lastGroup?.max_group || '0', 10);
      const settings = await queryOne<{ schedule_groups: string }>(
        "SELECT schedule_groups FROM settings WHERE id = 'main'"
      );
      const groups: string[] = parseJsonField<string[]>(settings?.schedule_groups) || ['09:00,13:00', '09:15,13:15', '09:30,13:30', '09:45,13:45', '10:00,14:00', '10:15,14:15'];
      resolvedScheduleGroup = (maxGroup % groups.length) + 1;
    }

    // Generate NAS password for this agent
    const nasPassword = crypto.randomBytes(16).toString('base64url');

    // Try to create backup folder on NAS
    try {
      // Create /Backups if not exists
      await createFolder('/', 'Backups');
      // Create /Backups/{sanitizedUsername}/
      await createFolder('/Backups', sanitizedUsername);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[Users] Could not create NAS folder:', msg);
    }

    // Update agent
    await query(
      `UPDATE agents SET
        status = 'approved',
        display_name = $2,
        backup_folder = $3,
        backup_folders = $4,
        schedule_group = $5,
        approved_at = NOW(),
        approved_by = $6,
        updated_at = NOW()
      WHERE uuid = $1`,
      [uuid, resolvedDisplayName, resolvedBackupFolder, JSON.stringify(resolvedBackupFolders), resolvedScheduleGroup, req.user!.id]
    );

    // Sync existing DNS records to the newly approved agent
    try {
      const existingDnsRecords = await queryAll<{ id: number; hostname: string; ip_address: string }>(
        'SELECT id, hostname, ip_address FROM dns_records'
      );
      for (const record of existingDnsRecords) {
        await query(
          'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
          [uuid, record.id, 'add', record.hostname, record.ip_address]
        );
      }
      if (existingDnsRecords.length > 0) {
        console.log(`[Users] Synced ${existingDnsRecords.length} DNS records to newly approved agent ${uuid}`);
      }
    } catch (dnsErr: unknown) {
      // Don't fail approval if DNS sync fails
      const dnsMsg = dnsErr instanceof Error ? dnsErr.message : String(dnsErr);
      console.error('[Users] DNS sync error during approval:', dnsMsg);
    }

    res.json({ success: true, message: 'Agent approved' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Approve error:', msg);
    res.status(500).json({ error: 'Failed to approve agent' });
  }
});

// ─── Approve all pending (admin only) ──────────────────────────────

router.post('/approve-all', requireAdmin, async (req: Request, res: Response) => {
  try {
    const pendingAgents = await queryAll<{ uuid: string }>(
      "SELECT uuid FROM agents WHERE status = 'pending' ORDER BY created_at ASC"
    );

    let approved = 0;
    for (const agent of pendingAgents) {
      // Use the same logic as individual approve, but with defaults
      const agentData = await queryOne<{ username: string }>(
        'SELECT username FROM agents WHERE uuid = $1',
        [agent.uuid]
      );

      if (!agentData) continue;

      // Sanitize username for NAS folder creation (strip $, invalid chars)
      const sanitizedUsername = agentData.username.replace(/\$+$/, '').replace(/[^a-zA-Z0-9_.\-]/g, '_') || 'unknown';

      const defaultFolders = await queryOne<{ default_backup_folders: string }>(
        "SELECT default_backup_folders FROM settings WHERE id = 'main'"
      );
      const backupFolders = parseJsonField<string[]>(defaultFolders?.default_backup_folders) || ['Documents', 'Desktop', 'Downloads', 'Pictures'];

      // Round-robin schedule
      const lastGroup = await queryOne<{ max_group: string }>(
        "SELECT MAX(schedule_group) as max_group FROM agents WHERE status = 'approved'"
      );
      const maxGroup = parseInt(lastGroup?.max_group || '0', 10);
      const settings = await queryOne<{ schedule_groups: string }>(
        "SELECT schedule_groups FROM settings WHERE id = 'main'"
      );
      const groups: string[] = parseJsonField<string[]>(settings?.schedule_groups) || ['09:00,13:00', '09:15,13:15', '09:30,13:30', '09:45,13:45', '10:00,14:00', '10:15,14:15'];
      const scheduleGroup = (maxGroup + approved) % groups.length + 1;

      await query(
        `UPDATE agents SET
          status = 'approved',
          display_name = COALESCE(display_name, $2),
          backup_folder = $3,
          backup_folders = $4,
          schedule_group = $5,
          approved_at = NOW(),
          approved_by = $6,
          updated_at = NOW()
        WHERE uuid = $1`,
        [agent.uuid, agentData.username, `/Backups/${sanitizedUsername}/`, JSON.stringify(backupFolders), scheduleGroup, req.user!.id]
      );

      // Create NAS folder
      try {
        await createFolder('/', 'Backups');
        await createFolder('/Backups', sanitizedUsername);
      } catch {
        // Ignore NAS errors during bulk approve
      }

      // Sync existing DNS records to the newly approved agent
      try {
        const existingDnsRecords = await queryAll<{ id: number; hostname: string; ip_address: string }>(
          'SELECT id, hostname, ip_address FROM dns_records'
        );
        for (const record of existingDnsRecords) {
          await query(
            'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
            [agent.uuid, record.id, 'add', record.hostname, record.ip_address]
          );
        }
      } catch {
        // Don't fail bulk approval if DNS sync fails
      }

      approved++;
    }

    res.json({ success: true, approved });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Approve all error:', msg);
    res.status(500).json({ error: 'Failed to approve agents' });
  }
});

// ─── Reject agent (admin only) ─────────────────────────────────────

router.post('/:uuid/reject', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;

    const agent = await queryOne<{ status: string }>(
      'SELECT status FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    // Delete the agent record
    await query('DELETE FROM agents WHERE uuid = $1', [uuid]);

    res.json({ success: true, message: 'Agent rejected and removed' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Reject error:', msg);
    res.status(500).json({ error: 'Failed to reject agent' });
  }
});

// ─── Update agent (admin only) ─────────────────────────────────────

router.put('/:uuid', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;
    const { display_name, backup_folder, backup_folders, schedule_group } = req.body;

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    const updates: string[] = [];
    const params: unknown[] = [];
    let paramIdx = 1;

    if (display_name !== undefined) {
      updates.push(`display_name = $${paramIdx}`);
      params.push(display_name);
      paramIdx++;
    }

    if (backup_folder !== undefined) {
      updates.push(`backup_folder = $${paramIdx}`);
      params.push(backup_folder);
      paramIdx++;
    }

    if (backup_folders !== undefined) {
      updates.push(`backup_folders = $${paramIdx}`);
      params.push(JSON.stringify(backup_folders));
      paramIdx++;
    }

    if (schedule_group !== undefined) {
      updates.push(`schedule_group = $${paramIdx}`);
      params.push(schedule_group);
      paramIdx++;
    }

    if (updates.length === 0) {
      res.status(400).json({ error: 'No fields to update' });
      return;
    }

    updates.push(`updated_at = NOW()`);
    params.push(uuid);

    await query(
      `UPDATE agents SET ${updates.join(', ')} WHERE uuid = $${paramIdx}`,
      params
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Update error:', msg);
    res.status(500).json({ error: 'Failed to update agent' });
  }
});

// ─── Delete agent (admin only) ─────────────────────────────────────

router.delete('/:uuid', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;

    await query('DELETE FROM agents WHERE uuid = $1', [uuid]);

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Delete error:', msg);
    res.status(500).json({ error: 'Failed to delete agent' });
  }
});

// ─── Get agent backup logs ─────────────────────────────────────────

router.get('/:uuid/logs', async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;
    const { limit, offset } = req.query;

    const limitNum = parseInt(limit as string) || 50;
    const offsetNum = parseInt(offset as string) || 0;

    const logs = await queryAll(
      'SELECT * FROM backup_logs WHERE agent_uuid = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
      [uuid, limitNum, offsetNum]
    );

    const total = await queryOne<{ count: string }>(
      'SELECT COUNT(*) as count FROM backup_logs WHERE agent_uuid = $1',
      [uuid]
    );

    res.json({
      logs: logs.map(l => ({
        ...l,
        errors_json: parseJsonField(l.errors_json),
      })),
      total: parseInt(total?.count || '0', 10),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Agent logs error:', msg);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// ─── Delete backup log (admin only) ────────────────────────────────

router.delete('/:uuid/logs/:logId', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { logId } = req.params;

    await query('DELETE FROM backup_logs WHERE id = $1', [logId]);

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Delete log error:', msg);
    res.status(500).json({ error: 'Failed to delete log' });
  }
});

// ─── Trigger backup for single agent (admin only) ──────────────────

router.post('/:uuid/trigger-backup', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;

    const agent = await queryOne<{ uuid: string; status: string }>(
      'SELECT uuid, status FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    if (agent.status !== 'approved') {
      res.status(400).json({ error: 'Agent must be approved to trigger backup' });
      return;
    }

    await query(
      'UPDATE agents SET force_backup = TRUE, updated_at = NOW() WHERE uuid = $1',
      [uuid]
    );

    res.json({ success: true, message: 'Backup triggered for agent' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Trigger backup error:', msg);
    res.status(500).json({ error: 'Failed to trigger backup' });
  }
});

// ─── Trigger backup for all active agents (admin only) ─────────────

router.post('/trigger-backup-all', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const result = await query(
      `UPDATE agents SET force_backup = TRUE, updated_at = NOW()
       WHERE status = 'approved' AND last_heartbeat > NOW() - INTERVAL '1 day' * (SELECT heartbeat_warning_days FROM settings WHERE id = 'main')`
    );

    res.json({ success: true, agentsTriggered: result.rowCount });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Trigger backup all error:', msg);
    res.status(500).json({ error: 'Failed to trigger backups' });
  }
});

// ─── Cancel a running backup for a single agent (admin only) ───────

router.post('/:uuid/cancel-backup', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uuid } = req.params;

    const agent = await queryOne<{ uuid: string; status: string }>(
      'SELECT uuid, status FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }

    if (agent.status !== 'approved') {
      res.status(400).json({ error: 'Agent must be approved to cancel a backup' });
      return;
    }

    // Set the in-memory cancel flag. The agent will receive it as
    // `cancel_backup: true` on its next heartbeat and stop the running session.
    requestCancel(uuid);

    res.json({ success: true, message: 'Cancel requested for running backup' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Cancel backup error:', msg);
    res.status(500).json({ error: 'Failed to cancel backup' });
  }
});

// ─── Delete all logs older than X days (admin only) ────────────────

router.post('/logs/cleanup', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { older_than_days } = req.body;

    if (!older_than_days || older_than_days < 1) {
      res.status(400).json({ error: 'older_than_days must be >= 1' });
      return;
    }

    const result = await query(
      `DELETE FROM backup_logs WHERE created_at < NOW() - INTERVAL '1 day' * $1`,
      [older_than_days]
    );

    res.json({ success: true, deleted: result.rowCount });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Users] Log cleanup error:', msg);
    res.status(500).json({ error: 'Failed to cleanup logs' });
  }
});
