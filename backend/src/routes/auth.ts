import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { queryOne } from '../db';
import { config } from '../config';
import { SessionUser } from '../types';

export const router = Router();

// ─── In-memory session store (shared with middleware) ───────────────
export const sessions = new Map<string, SessionUser>();

// Track active sessions per user (enforce single session)
const userSessions = new Map<number, string>(); // userId → sessionToken

// ─── Login ─────────────────────────────────────────────────────────

router.post('/login', async (req: Request, res: Response) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const user = await queryOne<{
      id: number;
      username: string;
      password: string;
      role: string;
    }>('SELECT id, username, password, role FROM dashboard_users WHERE username = $1', [username]);

    if (!user) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    // Invalidate previous session for this user (single session per user)
    const existingToken = userSessions.get(user.id);
    if (existingToken) {
      sessions.delete(existingToken);
    }

    // Create new session
    const token = uuidv4();
    const sessionUser: SessionUser = {
      id: user.id,
      username: user.username,
      role: user.role as 'admin' | 'auditor',
    };

    sessions.set(token, sessionUser);
    userSessions.set(user.id, token);

    // Set cookie
    res.cookie(config.session.cookieName, token, {
      httpOnly: true,
      maxAge: config.session.maxAgeMs,
      sameSite: 'lax',
    });

    res.json({
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Auth] Login error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── Logout ────────────────────────────────────────────────────────

router.post('/logout', (req: Request, res: Response) => {
  const token = req.cookies?.nas_dashboard_sid;

  if (token) {
    const user = sessions.get(token);
    if (user) {
      userSessions.delete(user.id);
    }
    sessions.delete(token);
  }

  res.clearCookie(config.session.cookieName);
  res.json({ success: true });
});

// ─── Get current user ──────────────────────────────────────────────

router.get('/me', (req: Request, res: Response) => {
  const token = req.cookies?.nas_dashboard_sid;

  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const user = sessions.get(token);
  if (!user) {
    res.clearCookie(config.session.cookieName);
    res.status(401).json({ error: 'Session expired' });
    return;
  }

  res.json({ user });
});

// ─── Change password ───────────────────────────────────────────────

router.post('/change-password', async (req: Request, res: Response) => {
  try {
    const token = req.cookies?.nas_dashboard_sid;
    const user = token ? sessions.get(token) : undefined;

    if (!user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Current password and new password are required' });
      return;
    }

    if (newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters' });
      return;
    }

    const dbUser = await queryOne<{ password: string }>(
      'SELECT password FROM dashboard_users WHERE id = $1',
      [user.id]
    );

    if (!dbUser) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const valid = await bcrypt.compare(currentPassword, dbUser.password);
    if (!valid) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await queryOne('UPDATE dashboard_users SET password = $1 WHERE id = $2', [hashed, user.id]);

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Auth] Change password error:', msg);
    res.status(500).json({ error: 'Internal server error' });
  }
});
