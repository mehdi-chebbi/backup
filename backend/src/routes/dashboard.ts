import { Router, Response } from 'express';
import { query, queryOne, queryAll, parseJsonField } from '../db';
import { requireAuth } from '../middleware/auth';
import { KpiData, RecentActivity, Settings } from '../types';

export const router = Router();

// All dashboard routes require authentication
router.use(requireAuth);

// ─── KPIs ──────────────────────────────────────────────────────────

router.get('/kpis', async (_req, res: Response) => {
  try {
    // Get settings for NAS status
    const settings = await queryOne<Settings>(
      "SELECT nas_online, nas_last_check FROM settings WHERE id = 'main'"
    );

    // Get total storage from NAS volumes
    const volumeStats = await queryOne<{
      total_capacity: string;
      total_used: string;
    }>('SELECT COALESCE(SUM(capacity_gb), 0) as total_capacity, COALESCE(SUM(used_size_gb), 0) as total_used FROM nas_volumes');

    const totalCapacity = parseFloat(volumeStats?.total_capacity || '0');
    const totalUsed = parseFloat(volumeStats?.total_used || '0');

    // Get agent counts by computed status
    const warningDays = (await queryOne<{ heartbeat_warning_days: number }>(
      "SELECT heartbeat_warning_days FROM settings WHERE id = 'main'"
    ))?.heartbeat_warning_days ?? 1;

    const inactiveDays = (await queryOne<{ heartbeat_inactive_days: number }>(
      "SELECT heartbeat_inactive_days FROM settings WHERE id = 'main'"
    ))?.heartbeat_inactive_days ?? 7;

    const totalAgents = await queryOne<{ count: string }>(
      "SELECT COUNT(*) as count FROM agents WHERE status != 'pending'"
    );

    const activeAgents = await queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM agents
       WHERE status = 'approved'
       AND last_heartbeat > NOW() - INTERVAL '1 day' * $1`,
      [warningDays]
    );

    const warningAgents = await queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM agents
       WHERE status = 'approved'
       AND last_heartbeat <= NOW() - INTERVAL '1 day' * $1
       AND last_heartbeat > NOW() - INTERVAL '1 day' * $2`,
      [warningDays, inactiveDays]
    );

    const inactiveAgents = await queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM agents
       WHERE status = 'approved'
       AND (last_heartbeat <= NOW() - INTERVAL '1 day' * $1 OR last_heartbeat IS NULL)`,
      [inactiveDays]
    );

    const pendingAgents = await queryOne<{ count: string }>(
      "SELECT COUNT(*) as count FROM agents WHERE status = 'pending'"
    );

    // Total files backed up
    const totalFiles = await queryOne<{ sum: string }>(
      "SELECT COALESCE(SUM(nas_file_count), 0) as sum FROM agents WHERE status = 'approved'"
    );

    // Growth this week (bytes uploaded in last 7 days)
    const growthThisWeek = await queryOne<{ sum: string }>(
      `SELECT COALESCE(SUM(bytes_uploaded), 0) as sum FROM backup_logs
       WHERE created_at > NOW() - INTERVAL '7 days'`
    );

    // Projected full date
    const growthBytes = parseInt(growthThisWeek?.sum || '0', 10);
    let projectedFullDate: string | null = null;
    if (growthBytes > 0 && totalCapacity > 0) {
      const freeGb = totalCapacity - totalUsed;
      const growthPerWeekGb = growthBytes / (1024 * 1024 * 1024);
      const weeksRemaining = freeGb / growthPerWeekGb;
      if (weeksRemaining > 0 && weeksRemaining < 520) { // Cap at 10 years
        const date = new Date();
        date.setDate(date.getDate() + Math.round(weeksRemaining * 7));
        projectedFullDate = date.toISOString();
      }
    }

    const kpis: KpiData = {
      totalStorageUsed: totalUsed,
      totalStorageCapacity: totalCapacity,
      activeAgents: parseInt(activeAgents?.count || '0', 10),
      totalAgents: parseInt(totalAgents?.count || '0', 10),
      warningAgents: parseInt(warningAgents?.count || '0', 10),
      inactiveAgents: parseInt(inactiveAgents?.count || '0', 10),
      pendingAgents: parseInt(pendingAgents?.count || '0', 10),
      totalFilesBackedUp: parseInt(totalFiles?.sum || '0', 10),
      growthThisWeek: parseInt(growthThisWeek?.sum || '0', 10),
      projectedFullDate,
      nasOnline: settings?.nas_online ?? false,
      nasLastCheck: settings?.nas_last_check ?? null,
    };

    res.json(kpis);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] KPIs error:', msg);
    res.status(500).json({ error: 'Failed to fetch KPIs' });
  }
});

// ─── Recent Activity ───────────────────────────────────────────────

router.get('/recent-activity', async (_req, res: Response) => {
  try {
    const limit = parseInt(_req.query.limit as string) || 50;
    const activities: RecentActivity[] = [];

    // Recent backup logs (completed, partial, failed)
    const recentLogs = await queryAll<{
      id: number;
      agent_uuid: string;
      status: string;
      files_uploaded: number;
      bytes_uploaded: string;
      files_locked: number;
      created_at: Date;
      display_name: string;
    }>(
      `SELECT bl.id, bl.agent_uuid, bl.status, bl.files_uploaded, bl.bytes_uploaded,
              bl.files_locked, bl.created_at, a.display_name
       FROM backup_logs bl
       JOIN agents a ON a.uuid = bl.agent_uuid
       ORDER BY bl.created_at DESC
       LIMIT $1`,
      [limit]
    );

    for (const log of recentLogs) {
      const bytesNum = parseInt(log.bytes_uploaded, 10);
      const sizeStr = formatSize(bytesNum);

      if (log.status === 'completed' && log.files_locked > 0) {
        activities.push({
          id: `log-${log.id}-warn`,
          type: 'backup_warning',
          agentUuid: log.agent_uuid,
          agentName: log.display_name || log.agent_uuid,
          message: `Backup completed with warnings (${log.files_locked} file${log.files_locked > 1 ? 's' : ''} locked)`,
          timestamp: log.created_at,
        });
      } else if (log.status === 'completed') {
        activities.push({
          id: `log-${log.id}`,
          type: 'backup_completed',
          agentUuid: log.agent_uuid,
          agentName: log.display_name || log.agent_uuid,
          message: `Backup completed (${log.files_uploaded} files, ${sizeStr})`,
          timestamp: log.created_at,
        });
      } else if (log.status === 'partial') {
        activities.push({
          id: `log-${log.id}`,
          type: 'backup_warning',
          agentUuid: log.agent_uuid,
          agentName: log.display_name || log.agent_uuid,
          message: `Backup partially completed (${log.files_uploaded} files, ${sizeStr})`,
          timestamp: log.created_at,
        });
      } else if (log.status === 'failed') {
        activities.push({
          id: `log-${log.id}`,
          type: 'backup_failed',
          agentUuid: log.agent_uuid,
          agentName: log.display_name || log.agent_uuid,
          message: 'Backup failed',
          timestamp: log.created_at,
        });
      }
    }

    // New pending devices
    const pendingDevices = await queryAll<{
      uuid: string;
      hostname: string;
      created_at: Date;
    }>(
      `SELECT uuid, hostname, created_at FROM agents
       WHERE status = 'pending'
       ORDER BY created_at DESC
       LIMIT 10`
    );

    for (const device of pendingDevices) {
      activities.push({
        id: `pending-${device.uuid}`,
        type: 'new_device',
        agentUuid: device.uuid,
        message: `New device: ${device.hostname} — Pending approval`,
        timestamp: device.created_at,
      });
    }

    // Recent agent events (startup, DNS, updates, backup failures)
    const recentEvents = await queryAll<{
      id: number;
      agent_uuid: string;
      event_type: string;
      message: string;
      created_at: Date;
      display_name: string;
    }>(
      `SELECT ae.id, ae.agent_uuid, ae.event_type, ae.message, ae.created_at, a.display_name
       FROM agent_events ae
       JOIN agents a ON a.uuid = ae.agent_uuid
       WHERE ae.event_type NOT IN ('backup.completed', 'backup.started')
       ORDER BY ae.created_at DESC
       LIMIT $1`,
      [limit]
    );

    for (const event of recentEvents) {
      const typeMap: Record<string, string> = {
        'agent.started': 'agent_updated',
        'backup.failed': 'backup_failed',
        'backup.partial': 'backup_warning',
        'dns.applied': 'agent_updated',
        'dns.failed': 'backup_failed',
        'update.started': 'agent_updated',
        'update.applied': 'agent_updated',
        'update.failed': 'backup_failed',
      };
      activities.push({
        id: `event-${event.id}`,
        type: (typeMap[event.event_type] || 'agent_updated') as RecentActivity['type'],
        agentUuid: event.agent_uuid,
        agentName: event.display_name || event.agent_uuid,
        message: event.message,
        timestamp: event.created_at,
      });
    }

    // Sort by timestamp descending
    activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    res.json(activities.slice(0, limit));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] Recent activity error:', msg);
    res.status(500).json({ error: 'Failed to fetch recent activity' });
  }
});

// ─── NAS Status ────────────────────────────────────────────────────

router.get('/nas-status', async (_req, res: Response) => {
  try {
    const settings = await queryOne<{
      nas_online: boolean;
      nas_last_check: Date;
      nas_url: string;
    }>(
      "SELECT nas_online, nas_last_check, nas_url FROM settings WHERE id = 'main'"
    );

    const volumes = await queryAll<{
      volume_name: string;
      capacity_gb: number;
      free_size_gb: number;
      used_size_gb: number;
      last_synced: Date;
    }>('SELECT volume_name, capacity_gb, free_size_gb, used_size_gb, last_synced FROM nas_volumes');

    res.json({
      online: settings?.nas_online ?? false,
      lastCheck: settings?.nas_last_check ?? null,
      url: settings?.nas_url ?? '',
      volumes,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] NAS status error:', msg);
    res.status(500).json({ error: 'Failed to fetch NAS status' });
  }
});

// ─── Daily uploads chart data ──────────────────────────────────────

router.get('/chart/daily-uploads', async (_req, res: Response) => {
  try {
    const days = parseInt(_req.query.days as string) || 30;

    const data = await queryAll<{
      date: string;
      total_bytes: string;
      total_files: string;
    }>(
      `SELECT
         DATE(created_at) as date,
         COALESCE(SUM(bytes_uploaded), 0) as total_bytes,
         COALESCE(SUM(files_uploaded), 0) as total_files
       FROM backup_logs
       WHERE created_at > NOW() - INTERVAL '1 day' * $1
       GROUP BY DATE(created_at)
       ORDER BY date ASC`,
      [days]
    );

    res.json(data.map(d => ({
      date: d.date,
      bytes: parseInt(d.total_bytes, 10),
      files: parseInt(d.total_files, 10),
    })));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] Daily uploads chart error:', msg);
    res.status(500).json({ error: 'Failed to fetch chart data' });
  }
});

// ─── Per-user usage ────────────────────────────────────────────────

router.get('/chart/per-user-usage', async (_req, res: Response) => {
  try {
    const limit = parseInt(_req.query.limit as string) || 20;

    const data = await queryAll<{
      display_name: string;
      username: string;
      nas_storage_used_bytes: string;
    }>(
      `SELECT display_name, username, nas_storage_used_bytes
       FROM agents
       WHERE status = 'approved'
       ORDER BY nas_storage_used_bytes DESC
       LIMIT $1`,
      [limit]
    );

    res.json(data.map(d => ({
      name: d.display_name || d.username,
      bytes: parseInt(d.nas_storage_used_bytes, 10),
    })));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] Per-user usage chart error:', msg);
    res.status(500).json({ error: 'Failed to fetch chart data' });
  }
});

// ─── Backup success/fail chart ─────────────────────────────────────

router.get('/chart/backup-success-fail', async (_req, res: Response) => {
  try {
    const days = parseInt(_req.query.days as string) || 30;

    const data = await queryAll<{
      date: string;
      completed: string;
      partial: string;
      failed: string;
    }>(
      `SELECT
         DATE(created_at) as date,
         COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) as completed,
         COALESCE(SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END), 0) as partial,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) as failed
       FROM backup_logs
       WHERE created_at > NOW() - INTERVAL '1 day' * $1
       GROUP BY DATE(created_at)
       ORDER BY date ASC`,
      [days]
    );

    res.json(data);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Dashboard] Backup success/fail chart error:', msg);
    res.status(500).json({ error: 'Failed to fetch chart data' });
  }
});

// ─── Helper ────────────────────────────────────────────────────────

function formatSize(bytes: number): string {
  if (bytes >= 1e12) return (bytes / 1e12).toFixed(2) + ' TB';
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(2) + ' MB';
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(2) + ' KB';
  return bytes + ' B';
}
