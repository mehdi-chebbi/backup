import { Router, Request, Response } from 'express';
import { query, queryAll, queryOne, parseJsonField } from '../db';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import { notifyNewDevice, notifyBackupFailed } from '../services/email';
import { reportBackupRuntime, consumeCancelRequest } from '../services/backup-runtime';

export const router = Router();

// Agent endpoints use UUID auth, not session cookies

// ─── Register ──────────────────────────────────────────────────────

router.post('/register', async (req: Request, res: Response) => {
  try {
    const { uuid, hostname, username, os, os_version, ip_address, agent_version, cpu, ram_gb, disk_total_gb, disk_free_gb } = req.body;

    if (!uuid || !hostname || !username || !os) {
      res.status(400).json({ error: 'Missing required fields: uuid, hostname, username, os' });
      return;
    }

    // Check if already registered
    const existing = await queryOne<{ status: string; display_name: string }>(
      'SELECT status, display_name FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (existing) {
      // Already registered — return current status
      if (existing.status === 'approved') {
        // Return full config
        const config = await getAgentConfig(uuid);
        res.json({ approved: true, ...config });
      } else if (existing.status === 'pending') {
        res.json({ approved: false, message: 'Device pending admin approval' });
      } else {
        res.json({ approved: false, message: 'Device is inactive' });
      }
      return;
    }

    // New registration — insert as pending
    await query(
      `INSERT INTO agents (uuid, hostname, username, os, os_version, ip_address, agent_version, cpu, ram_gb, disk_total_gb, disk_free_gb, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')`,
      [uuid, hostname, username, os, os_version || null, ip_address || null, agent_version || '1.0.0', cpu || null, ram_gb || null, disk_total_gb || null, disk_free_gb || null]
    );

    // Notify admins about new device
    notifyNewDevice(hostname, username, os)
      .catch(err => console.error('[Email] New device notification error:', err));

    res.json({ approved: false, message: 'Device registered. Pending admin approval.' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Register error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Heartbeat ─────────────────────────────────────────────────────

router.post('/heartbeat', async (req: Request, res: Response) => {
  try {
    const { uuid, status, last_backup, agent_version, os, os_version, pc_name, username, ip_address, local_disk_free_gb, local_disk_total_gb, arch, backup_running, files_backed_up, files_total } = req.body;

    if (!uuid) {
      res.status(400).json({ error: 'UUID is required' });
      return;
    }

    const agent = await queryOne<{ status: string }>(
      'SELECT status FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    // Record live backup runtime state (running flag + progress) in memory.
    // This is transient state, not persisted — refreshed every heartbeat.
    reportBackupRuntime(uuid, !!backup_running, Number(files_backed_up) || 0, Number(files_total) || 0);

    // Update heartbeat timestamp and metadata
    await query(
      `UPDATE agents SET
        last_heartbeat = NOW(),
        agent_version = COALESCE($2, agent_version),
        ip_address = COALESCE($3, ip_address),
        disk_free_gb = COALESCE($4, disk_free_gb),
        disk_total_gb = COALESCE($5, disk_total_gb),
        updated_at = NOW()
      WHERE uuid = $1`,
      [uuid, agent_version || null, ip_address || null, local_disk_free_gb || null, local_disk_total_gb || null]
    );

    // If agent was inactive, auto-restore to approved
    if (agent.status === 'inactive') {
      await query("UPDATE agents SET status = 'approved' WHERE uuid = $1", [uuid]);
    }

    // Check for config updates
    const agent2 = await queryOne<{
      backup_folder: string;
      backup_folders: string;
      schedule_group: number;
      force_backup: boolean;
      updated_at: Date;
    }>(
      'SELECT backup_folder, backup_folders, schedule_group, force_backup, updated_at FROM agents WHERE uuid = $1',
      [uuid]
    );

    // Reset stuck "downloading" updates back to "pending" (if downloading for > 30 min, assume crash)
    await query(
      `UPDATE agent_update_statuses SET status = 'pending', attempted_at = NULL
       WHERE agent_uuid = $1 AND status = 'downloading' AND attempted_at < NOW() - INTERVAL '30 minutes'`,
      [uuid]
    );

    // Check for pending updates
    const pendingUpdate = await queryOne<{
      update_id: number;
      version: string;
      windows_binary: string;
      macos_binary: string;
      macos_arm_binary: string;
      windows_checksum: string;
      macos_checksum: string;
      macos_arm_checksum: string;
    }>(
      `SELECT au.id as update_id, au.version, au.windows_binary, au.macos_binary, au.macos_arm_binary,
              au.windows_checksum, au.macos_checksum, au.macos_arm_checksum
       FROM agent_update_statuses aus
       JOIN agent_updates au ON au.id = aus.update_id
       WHERE aus.agent_uuid = $1 AND aus.status = 'pending'
       ORDER BY au.released_at DESC LIMIT 1`,
      [uuid]
    );

    const updateAvailable = !!pendingUpdate;
    let updateDownloadUrl: string | null = null;
    let updateChecksum: string | null = null;
    let latestVersion: string | null = null;

    if (pendingUpdate) {
      latestVersion = pendingUpdate.version;

      // Determine the correct binary for the agent's platform
      const agentOs = (os || 'windows').toLowerCase();
      let updateOs = 'windows';
      let binaryChecksum: string | null = null;

      if (agentOs === 'macos' || agentOs === 'darwin') {
        if (arch === 'arm64') {
          updateOs = 'macos-arm';
          binaryChecksum = pendingUpdate.macos_arm_checksum;
        } else {
          updateOs = 'macos';
          binaryChecksum = pendingUpdate.macos_checksum;
        }
      } else {
        updateOs = 'windows';
        binaryChecksum = pendingUpdate.windows_checksum;
      }

      updateChecksum = binaryChecksum;

      // Build absolute URL — respect reverse-proxy headers
      const protocol = req.get('x-forwarded-proto') || req.protocol || 'http';
      const host = req.get('x-forwarded-host') || req.get('host');
      const relativePath = `/api/agent/update-download?uuid=${uuid}&os=${updateOs}`;
      updateDownloadUrl = host ? `${protocol}://${host}${relativePath}` : relativePath;
    }

    const config = await getAgentConfig(uuid);

    // If force_backup is set, include it in the response and reset the flag
    const shouldForceBackup = agent2?.force_backup || false;
    if (shouldForceBackup) {
      await query('UPDATE agents SET force_backup = FALSE WHERE uuid = $1', [uuid]);
    }

    // If a cancel was requested via the dashboard, surface it to the agent
    // and consume the flag (one-shot, like force_backup).
    const shouldCancelBackup = consumeCancelRequest(uuid);

    // Check for pending DNS commands
    const dnsCommands = await queryAll<{
      id: number;
      action: string;
      hostname: string;
      ip_address: string;
    }>(
      "SELECT id, action, hostname, ip_address FROM dns_commands WHERE agent_uuid = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 50",
      [uuid]
    );

    res.json({
      approved: agent.status === 'approved',
      config_updated: false, // Could track config version for smarter updates
      force_backup: shouldForceBackup,
      cancel_backup: shouldCancelBackup,
      update_available: updateAvailable,
      update_download_url: updateDownloadUrl,
      update_checksum: updateChecksum,
      latest_version: latestVersion,
      dns_commands: dnsCommands.map((c: { id: number; action: string; hostname: string; ip_address: string }) => ({
        id: c.id,
        action: c.action,
        hostname: c.hostname,
        ip_address: c.ip_address,
      })),
      ...config,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Heartbeat error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Backup Log ────────────────────────────────────────────────────

router.post('/backup-log', async (req: Request, res: Response) => {
  try {
    const { uuid, session_id, started_at, finished_at, status, files_scanned, files_uploaded, files_skipped, files_locked, files_too_large, bytes_uploaded, errors, log_text } = req.body;

    if (!uuid || !session_id || !started_at || !status) {
      res.status(400).json({ error: 'Missing required fields: uuid, session_id, started_at, status' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    // Truncate log_text if > 100KB
    const truncatedLog = log_text && log_text.length > 100000
      ? log_text.substring(0, 100000) + '\n... [TRUNCATED]'
      : log_text || null;

    await query(
      `INSERT INTO backup_logs (agent_uuid, session_id, started_at, finished_at, status, files_scanned, files_uploaded, files_skipped, files_locked, files_too_large, bytes_uploaded, errors_json, log_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        uuid,
        session_id,
        started_at,
        finished_at || null,
        status,
        files_scanned || 0,
        files_uploaded || 0,
        files_skipped || 0,
        files_locked || 0,
        files_too_large || 0,
        bytes_uploaded || 0,
        errors ? JSON.stringify(errors) : null,
        truncatedLog,
      ]
    );

    // Create alerts for errors
    if (errors && Array.isArray(errors)) {
      for (const err of errors) {
        if (err.file && err.error) {
          await query(
            `INSERT INTO alerts (agent_uuid, type, message) VALUES ($1, $2, $3)`,
            [uuid, err.error, `File: ${err.file} — Error: ${err.error} (retries: ${err.retries || 0})`]
          );
        }
      }
    }

    // Notify on failed backup
    if (status === 'failed') {
      const agentInfo = await queryOne<{ display_name: string; username: string }>(
        'SELECT display_name, username FROM agents WHERE uuid = $1',
        [uuid]
      );
      const agentName = agentInfo?.display_name || agentInfo?.username || uuid;
      const errorCount = Array.isArray(errors) ? errors.length : 0;
      notifyBackupFailed(agentName, files_scanned || 0, errorCount)
        .catch(err => console.error('[Email] Backup failed notification error:', err));
    }

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Backup log error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Backup Result ─────────────────────────────────────────────────

router.post('/backup-result', async (req: Request, res: Response) => {
  try {
    const { uuid, session_id, status, files_uploaded, bytes_uploaded, duration_seconds, is_first_backup } = req.body;

    if (!uuid || !session_id || !status) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    // Update agent's last_backup and is_first_backup
    if (status === 'completed') {
      await query(
        `UPDATE agents SET last_backup = NOW(), is_first_backup = FALSE WHERE uuid = $1 AND is_first_backup = TRUE`,
        [uuid]
      );
    }

    // If first backup ever, set first_backup date
    if (is_first_backup) {
      await query(
        `UPDATE agents SET first_backup = NOW() WHERE uuid = $1 AND first_backup IS NULL`,
        [uuid]
      );
    }

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Backup result error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Metadata ──────────────────────────────────────────────────────

router.post('/metadata', async (req: Request, res: Response) => {
  try {
    const { uuid, hostname, username, os, os_version, agent_version, cpu, ram_gb, disk_total_gb, disk_free_gb, ip_address, mac_address } = req.body;

    if (!uuid) {
      res.status(400).json({ error: 'UUID is required' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    await query(
      `UPDATE agents SET
        hostname = COALESCE($2, hostname),
        username = COALESCE($3, username),
        os_version = COALESCE($4, os_version),
        agent_version = COALESCE($5, agent_version),
        cpu = COALESCE($6, cpu),
        ram_gb = COALESCE($7, ram_gb),
        disk_total_gb = COALESCE($8, disk_total_gb),
        disk_free_gb = COALESCE($9, disk_free_gb),
        ip_address = COALESCE($10, ip_address),
        mac_address = COALESCE($11, mac_address),
        updated_at = NOW()
      WHERE uuid = $1`,
      [uuid, hostname || null, username || null, os_version || null, agent_version || null, cpu || null, ram_gb || null, disk_total_gb || null, disk_free_gb || null, ip_address || null, mac_address || null]
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Metadata error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Config ────────────────────────────────────────────────────────

router.get('/config', async (req: Request, res: Response) => {
  try {
    const { uuid } = req.query;

    if (!uuid) {
      res.status(400).json({ error: 'UUID is required' });
      return;
    }

    const agent = await queryOne<{ status: string }>(
      'SELECT status FROM agents WHERE uuid = $1',
      [uuid]
    );

    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    if (agent.status !== 'approved') {
      res.json({ approved: false });
      return;
    }

    const config = await getAgentConfig(uuid as string);
    res.json({ approved: true, ...config });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Config error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Update Download ───────────────────────────────────────────────

router.get('/update-download', async (req: Request, res: Response) => {
  try {
    const { uuid, os: agentOs } = req.query;

    if (!uuid) {
      res.status(400).json({ error: 'UUID is required' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    // Get pending update for this agent
    const update = await queryOne<{
      update_id: number;
      version: string;
      windows_binary: string;
      macos_binary: string;
      macos_arm_binary: string;
    }>(
      `SELECT au.id as update_id, au.version, au.windows_binary, au.macos_binary, au.macos_arm_binary
       FROM agent_update_statuses aus
       JOIN agent_updates au ON au.id = aus.update_id
       WHERE aus.agent_uuid = $1 AND aus.status = 'pending'
       ORDER BY au.released_at DESC LIMIT 1`,
      [uuid]
    );

    if (!update) {
      res.status(404).json({ error: 'No update available' });
      return;
    }

    // Determine which binary to serve
    let binaryPath: string | null = null;
    const osType = (agentOs as string) || 'windows';

    if (osType === 'windows' && update.windows_binary) {
      binaryPath = update.windows_binary;
    } else if (osType === 'macos-arm' && update.macos_arm_binary) {
      binaryPath = update.macos_arm_binary;
    } else if (osType === 'macos' && update.macos_binary) {
      binaryPath = update.macos_binary;
    }

    if (!binaryPath) {
      res.status(404).json({ error: 'No binary available for this OS' });
      return;
    }

    // Update agent update status to 'downloading'
    await query(
      `UPDATE agent_update_statuses SET status = 'downloading', attempted_at = NOW() WHERE agent_uuid = $1 AND update_id = $2`,
      [uuid, update.update_id]
    );

    // Send file
    const fullPath = path.resolve(binaryPath);
    res.download(fullPath, path.basename(fullPath));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Update download error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Agent reports update result ───────────────────────────────────

router.post('/update-result', async (req: Request, res: Response) => {
  try {
    const { uuid, version, success, error_message } = req.body;

    if (!uuid) {
      res.status(400).json({ error: 'UUID is required' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    // Find the latest update status for this agent
    const updateStatus = await queryOne<{ id: number; update_id: number }>(
      `SELECT id, update_id FROM agent_update_statuses
       WHERE agent_uuid = $1 AND status IN ('pending', 'downloading')
       ORDER BY attempted_at DESC LIMIT 1`,
      [uuid]
    );

    if (updateStatus) {
      if (success) {
        await query(
          `UPDATE agent_update_statuses SET status = 'updated', completed_at = NOW() WHERE id = $1`,
          [updateStatus.id]
        );
        // Update agent version
        await query(
          'UPDATE agents SET agent_version = $1, updated_at = NOW() WHERE uuid = $2',
          [version, uuid]
        );
      } else {
        await query(
          `UPDATE agent_update_statuses SET status = 'failed', error_message = $2 WHERE id = $1`,
          [updateStatus.id, error_message || 'Unknown error']
        );
      }
    }

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Update result error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Helper: Get agent config ──────────────────────────────────────

async function getAgentConfig(uuid: string) {
  const agent = await queryOne<{
    backup_folder: string;
    backup_folders: string;
    schedule_group: number;
    agent_version: string;
  }>(
    'SELECT backup_folder, backup_folders, schedule_group, agent_version FROM agents WHERE uuid = $1',
    [uuid]
  );

  if (!agent) return {};

  const settings = await queryOne<{
    nas_url: string;
    schedule_groups: string;
  }>("SELECT nas_url, schedule_groups FROM settings WHERE id = 'main'");

  const scheduleGroups: string[] = parseJsonField<string[]>(settings?.schedule_groups) || [
    '09:00,13:00', '09:15,13:15', '09:30,13:30', '09:45,13:45', '10:00,14:00', '10:15,14:15',
  ];

  const scheduleTime = agent.schedule_group ? scheduleGroups[agent.schedule_group - 1] || '09:00,13:00' : '09:00,13:00';

  const backupFolders: string[] = parseJsonField<string[]>(agent.backup_folders) || [];

  // Get latest update version
  const latestUpdate = await queryOne<{ version: string }>(
    'SELECT version FROM agent_updates WHERE pushed_at IS NOT NULL ORDER BY released_at DESC LIMIT 1'
  );

  return {
    nas_url: settings?.nas_url || 'http://10.1.60.200:8080',
    backup_folder: agent.backup_folder,
    backup_folders_local: backupFolders,
    schedule_group: agent.schedule_group,
    schedule_time: scheduleTime,
    heartbeat_interval: 300,
    latest_version: latestUpdate?.version || agent.agent_version,
  };
}

// ─── Agent Event ───────────────────────────────────────────────────

router.post('/event', async (req: Request, res: Response) => {
  try {
    const { uuid, event_type, message, metadata } = req.body;

    if (!uuid || !event_type || !message) {
      res.status(400).json({ error: 'Missing required fields: uuid, event_type, message' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    await query(
      `INSERT INTO agent_events (agent_uuid, event_type, message, metadata)
       VALUES ($1, $2, $3, $4)`,
      [uuid, event_type, message, metadata ? JSON.stringify(metadata) : null]
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Agent] Event error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});
