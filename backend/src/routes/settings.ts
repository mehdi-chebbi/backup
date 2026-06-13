import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { query, queryOne, queryAll, parseJsonField } from '../db';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { testConnection } from '../services/nas';
import { isEmailConfigured, sendTestEmail } from '../services/email';
import { Settings } from '../types';

export const router = Router();

// Expose uploads dir constant
export const UPLOADS_DIR = 'uploads';

router.use(requireAuth);

// ─── Get settings ──────────────────────────────────────────────────

router.get('/', async (_req: Request, res: Response) => {
  try {
    const settings = await queryOne<Settings>(
      "SELECT * FROM settings WHERE id = 'main'"
    );

    if (!settings) {
      res.status(404).json({ error: 'Settings not found' });
      return;
    }

    // Parse JSON fields
    res.json({
      ...settings,
      default_backup_folders: parseJsonField<string[]>(settings.default_backup_folders),
      schedule_groups: parseJsonField<string[]>(settings.schedule_groups),
      email_recipients: parseJsonField<string[]>(settings.email_recipients),
      email_triggers: parseJsonField<Settings['email_triggers']>(settings.email_triggers),
      email_configured: isEmailConfigured(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Get error:', msg);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

// ─── Update settings (admin only) ──────────────────────────────────

router.put('/', requireAdmin, async (req: Request, res: Response) => {
  try {
    const {
      nas_url,
      nas_dashboard_user,
      nas_dashboard_password,
      nas_sync_interval_min,
      default_backup_folders,
      schedule_groups,
      heartbeat_warning_days,
      heartbeat_inactive_days,
      email_recipients,
      email_triggers,
    } = req.body;

    const updates: string[] = [];
    const params: unknown[] = [];
    let paramIdx = 1;

    if (nas_url !== undefined) {
      updates.push(`nas_url = $${paramIdx}`);
      params.push(nas_url);
      paramIdx++;
    }

    if (nas_dashboard_user !== undefined) {
      updates.push(`nas_dashboard_user = $${paramIdx}`);
      params.push(nas_dashboard_user);
      paramIdx++;
    }

    if (nas_dashboard_password !== undefined) {
      updates.push(`nas_dashboard_password = $${paramIdx}`);
      params.push(nas_dashboard_password);
      paramIdx++;
    }

    if (nas_sync_interval_min !== undefined) {
      updates.push(`nas_sync_interval_min = $${paramIdx}`);
      params.push(nas_sync_interval_min);
      paramIdx++;
    }

    if (default_backup_folders !== undefined) {
      updates.push(`default_backup_folders = $${paramIdx}`);
      params.push(JSON.stringify(default_backup_folders));
      paramIdx++;
    }

    if (schedule_groups !== undefined) {
      updates.push(`schedule_groups = $${paramIdx}`);
      params.push(JSON.stringify(schedule_groups));
      paramIdx++;
    }

    if (heartbeat_warning_days !== undefined) {
      updates.push(`heartbeat_warning_days = $${paramIdx}`);
      params.push(heartbeat_warning_days);
      paramIdx++;
    }

    if (heartbeat_inactive_days !== undefined) {
      updates.push(`heartbeat_inactive_days = $${paramIdx}`);
      params.push(heartbeat_inactive_days);
      paramIdx++;
    }

    if (email_recipients !== undefined) {
      updates.push(`email_recipients = $${paramIdx}`);
      params.push(JSON.stringify(email_recipients));
      paramIdx++;
    }

    if (email_triggers !== undefined) {
      updates.push(`email_triggers = $${paramIdx}`);
      params.push(JSON.stringify(email_triggers));
      paramIdx++;
    }

    if (updates.length === 0) {
      res.status(400).json({ error: 'No fields to update' });
      return;
    }

    params.push('main');

    await query(
      `UPDATE settings SET ${updates.join(', ')} WHERE id = $${paramIdx}`,
      params
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Update error:', msg);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// ─── Test email configuration ────────────────────────────────────────

router.post('/test-email', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const result = await sendTestEmail();
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Test email error:', msg);
    res.status(500).json({ success: false, message: `Email test failed: ${msg}` });
  }
});

// ─── Test NAS connection ───────────────────────────────────────────

router.post('/test-connection', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { url, user, password } = req.body;

    const testUrl = url || (await queryOne<{ nas_url: string }>("SELECT nas_url FROM settings WHERE id = 'main'"))?.nas_url;
    const testUser = user || (await queryOne<{ nas_dashboard_user: string }>("SELECT nas_dashboard_user FROM settings WHERE id = 'main'"))?.nas_dashboard_user;
    const testPassword = password || (await queryOne<{ nas_dashboard_password: string }>("SELECT nas_dashboard_password FROM settings WHERE id = 'main'"))?.nas_dashboard_password;

    if (!testUrl || !testUser || !testPassword) {
      res.status(400).json({ error: 'NAS URL, user, and password are required' });
      return;
    }

    const result = await testConnection(testUrl, testUser, testPassword);
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Test connection error:', msg);
    res.status(500).json({ success: false, message: `Connection test failed: ${msg}` });
  }
});

// ─── Dashboard Users ───────────────────────────────────────────────

// List dashboard users
router.get('/dashboard-users', requireAuth, async (_req: Request, res: Response) => {
  try {
    const users = await queryAll<{
      id: number;
      username: string;
      role: string;
      created_at: Date;
    }>('SELECT id, username, role, created_at FROM dashboard_users ORDER BY created_at');

    res.json(users);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Dashboard users list error:', msg);
    res.status(500).json({ error: 'Failed to fetch dashboard users' });
  }
});

// Add dashboard user (admin only)
router.post('/dashboard-users', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { username, password, role } = req.body;

    if (!username || !password || !role) {
      res.status(400).json({ error: 'Username, password, and role are required' });
      return;
    }

    if (!['admin', 'auditor'].includes(role)) {
      res.status(400).json({ error: 'Role must be admin or auditor' });
      return;
    }

    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }

    // Check if username exists
    const existing = await queryOne<{ id: number }>(
      'SELECT id FROM dashboard_users WHERE username = $1',
      [username]
    );

    if (existing) {
      res.status(409).json({ error: 'Username already exists' });
      return;
    }

    const hashed = await bcrypt.hash(password, 10);

    const result = await queryOne<{ id: number }>(
      'INSERT INTO dashboard_users (username, password, role) VALUES ($1, $2, $3) RETURNING id',
      [username, hashed, role]
    );

    res.json({ success: true, id: result?.id });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Add dashboard user error:', msg);
    res.status(500).json({ error: 'Failed to add dashboard user' });
  }
});

// Update dashboard user password (admin only)
router.put('/dashboard-users/:id/password', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { password } = req.body;

    if (!password || password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }

    const hashed = await bcrypt.hash(password, 10);

    await query(
      'UPDATE dashboard_users SET password = $1 WHERE id = $2',
      [hashed, id]
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Update password error:', msg);
    res.status(500).json({ error: 'Failed to update password' });
  }
});

// Update dashboard user role (admin only)
router.put('/dashboard-users/:id/role', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { role } = req.body;

    if (!['admin', 'auditor'].includes(role)) {
      res.status(400).json({ error: 'Role must be admin or auditor' });
      return;
    }

    // Don't allow removing the last admin
    if (role === 'auditor') {
      const user = await queryOne<{ role: string }>(
        'SELECT role FROM dashboard_users WHERE id = $1',
        [id]
      );

      if (user?.role === 'admin') {
        const adminCount = await queryOne<{ count: string }>(
          "SELECT COUNT(*) as count FROM dashboard_users WHERE role = 'admin'"
        );

        if (parseInt(adminCount?.count || '0', 10) <= 1) {
          res.status(400).json({ error: 'Cannot remove the last admin' });
          return;
        }
      }
    }

    await query(
      'UPDATE dashboard_users SET role = $1 WHERE id = $2',
      [role, id]
    );

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Update role error:', msg);
    res.status(500).json({ error: 'Failed to update role' });
  }
});

// Delete dashboard user (admin only)
router.delete('/dashboard-users/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Don't allow deleting the last admin
    const user = await queryOne<{ role: string }>(
      'SELECT role FROM dashboard_users WHERE id = $1',
      [id]
    );

    if (user?.role === 'admin') {
      const adminCount = await queryOne<{ count: string }>(
        "SELECT COUNT(*) as count FROM dashboard_users WHERE role = 'admin'"
      );

      if (parseInt(adminCount?.count || '0', 10) <= 1) {
        res.status(400).json({ error: 'Cannot delete the last admin' });
        return;
      }
    }

    // Don't allow self-deletion
    if (req.user?.id === parseInt(id, 10)) {
      res.status(400).json({ error: 'Cannot delete your own account' });
      return;
    }

    await query('DELETE FROM dashboard_users WHERE id = $1', [id]);

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Settings] Delete dashboard user error:', msg);
    res.status(500).json({ error: 'Failed to delete dashboard user' });
  }
});
