import { Request, Response, NextFunction } from 'express';
import { SessionUser, UserRole } from '../types';
import { sessions } from '../routes/auth';

// Extend the session store to be importable
export { sessions };

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.nas_dashboard_sid;

  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const user = sessions.get(token);
  if (!user) {
    res.clearCookie('nas_dashboard_sid');
    res.status(401).json({ error: 'Session expired' });
    return;
  }

  req.user = user;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }

    next();
  };
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireRole('admin')(req, res, next);
}
