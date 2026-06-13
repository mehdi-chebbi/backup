import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config';
import { initDb, closeDb } from './db';
import { router as authRouter } from './routes/auth';
import { router as dashboardRouter } from './routes/dashboard';
import { router as agentRouter } from './routes/agent';
import { router as usersRouter } from './routes/users';
import { router as updatesRouter } from './routes/updates';
import { router as settingsRouter } from './routes/settings';
import { router as dnsRouter } from './routes/dns';
import { startNasSync, stopNasSync } from './services/nas-sync';

const app = express();

// ─── Middleware ─────────────────────────────────────────────────────

app.use(cors({
  origin: true,
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

// ─── Routes ────────────────────────────────────────────────────────

app.use('/api/auth', authRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/agent', agentRouter);
app.use('/api/users', usersRouter);
app.use('/api/updates', updatesRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/dns', dnsRouter);

// Serve uploaded binaries for agent downloads
app.use('/uploads', express.static('uploads'));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Start server ──────────────────────────────────────────────────

async function start() {
  try {
    // Initialize database
    await initDb();
    console.log('[Server] Database initialized');

    // Start NAS sync cron jobs
    startNasSync();

    // Start Express
    app.listen(config.port, () => {
      console.log(`[Server] NAS Backup Dashboard API running on port ${config.port}`);
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Server] Failed to start:', msg);
    process.exit(1);
  }
}

// ─── Graceful shutdown ─────────────────────────────────────────────

async function shutdown() {
  console.log('[Server] Shutting down...');
  stopNasSync();
  await closeDb();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start();
