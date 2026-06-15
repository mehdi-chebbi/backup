import { Router, Request, Response } from 'express';
import { query, queryAll, queryOne } from '../db';
import { requireAuth } from '../middleware/auth';

export const router = Router();

// ─── List DNS Records ──────────────────────────────────────────────

router.get('/records', requireAuth, async (req: Request, res: Response) => {
  try {
    const records = await queryAll<{
      id: number;
      hostname: string;
      ip_address: string;
      created_at: Date;
      updated_at: Date;
    }>('SELECT * FROM dns_records ORDER BY hostname');

    // Single query to get command status counts for all records
    const statusCounts = await queryAll<{
      record_id: number;
      pending_count: string;
      applied_count: string;
      failed_count: string;
    }>(
      `SELECT record_id,
              COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
              COUNT(*) FILTER (WHERE status = 'applied') as applied_count,
              COUNT(*) FILTER (WHERE status = 'failed') as failed_count
       FROM dns_commands
       GROUP BY record_id`
    );

    const countMap = new Map(statusCounts.map(c => [c.record_id, c]));

    const recordsWithStatus = records.map(r => {
      const counts = countMap.get(r.id);
      return {
        ...r,
        pending_count: parseInt(counts?.pending_count || '0'),
        applied_count: parseInt(counts?.applied_count || '0'),
        failed_count: parseInt(counts?.failed_count || '0'),
      };
    });

    res.json(recordsWithStatus);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DNS] List records error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Create DNS Record ─────────────────────────────────────────────

router.post('/records', requireAuth, async (req: Request, res: Response) => {
  try {
    const { hostname, ip_address } = req.body;

    if (!hostname || !ip_address) {
      res.status(400).json({ error: 'hostname and ip_address are required' });
      return;
    }

    // Validate hostname format
    if (!/^[a-zA-Z0-9]([a-zA-Z0-9\-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9\-]*[a-zA-Z0-9])?)*$/.test(hostname)) {
      res.status(400).json({ error: 'Invalid hostname format' });
      return;
    }

    // Validate IP format
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip_address)) {
      res.status(400).json({ error: 'Invalid IP address format' });
      return;
    }

    // Insert record
    const record = await queryOne<{ id: number; hostname: string; ip_address: string; created_at: Date; updated_at: Date }>(
      'INSERT INTO dns_records (hostname, ip_address) VALUES ($1, $2) RETURNING *',
      [hostname, ip_address]
    );

    if (!record) {
      res.status(500).json({ error: 'Failed to create record' });
      return;
    }

    // Create 'add' commands for all approved agents
    const agents = await queryAll<{ uuid: string }>(
      "SELECT uuid FROM agents WHERE status = 'approved'"
    );

    for (const agent of agents) {
      await query(
        'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
        [agent.uuid, record.id, 'add', hostname, ip_address]
      );
    }

    res.json({ ...record, agents_notified: agents.length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('duplicate key') || msg.includes('unique')) {
      res.status(409).json({ error: 'Hostname already exists' });
      return;
    }
    console.error('[DNS] Create record error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Update DNS Record ─────────────────────────────────────────────

router.put('/records/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { hostname, ip_address } = req.body;

    const existing = await queryOne<{ id: number; hostname: string; ip_address: string }>(
      'SELECT * FROM dns_records WHERE id = $1',
      [id]
    );

    if (!existing) {
      res.status(404).json({ error: 'Record not found' });
      return;
    }

    const newHostname = hostname || existing.hostname;
    const newIp = ip_address || existing.ip_address;

    // Update record
    const record = await queryOne<{ id: number; hostname: string; ip_address: string; updated_at: Date }>(
      'UPDATE dns_records SET hostname = $1, ip_address = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [newHostname, newIp, id]
    );

    // If hostname or IP changed, remove old + add new for all approved agents
    if (newHostname !== existing.hostname || newIp !== existing.ip_address) {
      // Delete any pending commands for this record (they'll be replaced)
      await query("DELETE FROM dns_commands WHERE record_id = $1 AND status = 'pending'", [id]);

      // Mark any applied commands as needing removal (add a remove command for old hostname)
      if (newHostname !== existing.hostname) {
        // Old hostname needs to be removed from agents that already applied it
        const appliedAgents = await queryAll<{ agent_uuid: string }>(
          "SELECT DISTINCT agent_uuid FROM dns_commands WHERE record_id = $1 AND action = 'add' AND status = 'applied'",
          [id]
        );
        for (const a of appliedAgents) {
          await query(
            'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
            [a.agent_uuid, id, 'remove', existing.hostname, existing.ip_address]
          );
        }
      }

      // Create new 'add' commands for all approved agents
      const agents = await queryAll<{ uuid: string }>(
        "SELECT uuid FROM agents WHERE status = 'approved'"
      );

      for (const agent of agents) {
        await query(
          'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
          [agent.uuid, id, 'add', newHostname, newIp]
        );
      }
    }

    res.json(record);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DNS] Update record error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Delete DNS Record ─────────────────────────────────────────────

router.delete('/records/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existing = await queryOne<{ id: number; hostname: string; ip_address: string }>(
      'SELECT * FROM dns_records WHERE id = $1',
      [id]
    );

    if (!existing) {
      res.status(404).json({ error: 'Record not found' });
      return;
    }

    // Create 'remove' commands for agents that have this record applied
    const appliedAgents = await queryAll<{ agent_uuid: string }>(
      "SELECT DISTINCT agent_uuid FROM dns_commands WHERE record_id = $1 AND action = 'add' AND status = 'applied'",
      [id]
    );

    for (const a of appliedAgents) {
      await query(
        'INSERT INTO dns_commands (agent_uuid, record_id, action, hostname, ip_address) VALUES ($1, $2, $3, $4, $5)',
        [a.agent_uuid, -1, 'remove', existing.hostname, existing.ip_address] // -1 since record will be deleted
      );
    }

    // Delete pending commands for this record (no longer relevant)
    await query('DELETE FROM dns_commands WHERE record_id = $1', [id]);

    // Delete the record itself
    await query('DELETE FROM dns_records WHERE id = $1', [id]);

    res.json({ success: true, agents_notified_for_removal: appliedAgents.length });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DNS] Delete record error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Get DNS status per agent ──────────────────────────────────────

router.get('/status', requireAuth, async (req: Request, res: Response) => {
  try {
    const commands = await queryAll<{
      id: number;
      agent_uuid: string;
      record_id: number;
      action: string;
      hostname: string;
      ip_address: string;
      status: string;
      error_message: string | null;
      created_at: Date;
      applied_at: Date | null;
    }>(
      `SELECT dc.*, a.display_name, a.hostname as agent_hostname
       FROM dns_commands dc
       JOIN agents a ON a.uuid = dc.agent_uuid
       ORDER BY dc.created_at DESC
       LIMIT 200`
    );

    res.json(commands);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DNS] Status error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Agent reports DNS command result ──────────────────────────────

router.post('/command-result', async (req: Request, res: Response) => {
  try {
    const { uuid, results } = req.body;

    if (!uuid) {
      res.status(400).json({ error: 'uuid is required' });
      return;
    }

    const agent = await queryOne<{ uuid: string }>('SELECT uuid FROM agents WHERE uuid = $1', [uuid]);
    if (!agent) {
      res.status(403).json({ error: 'Unknown agent' });
      return;
    }

    const commandResults = Array.isArray(results) ? results : [];

    for (const r of commandResults) {
      if (!r.command_id) continue;

      if (r.success) {
        await query(
          "UPDATE dns_commands SET status = 'applied', applied_at = NOW() WHERE id = $1 AND agent_uuid = $2",
          [r.command_id, uuid]
        );
      } else {
        await query(
          "UPDATE dns_commands SET status = 'failed', error_message = $3 WHERE id = $1 AND agent_uuid = $2",
          [r.command_id, uuid, r.error_message || 'Unknown error']
        );
      }
    }

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DNS] Command result error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});
