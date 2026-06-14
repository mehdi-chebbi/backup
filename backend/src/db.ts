import { Pool, PoolConfig, QueryResult } from 'pg';
import { config } from './config';

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    throw new Error('Database not initialized. Call initDb() first.');
  }
  return pool;
}

export async function query(text: string, params?: unknown[]): Promise<QueryResult> {
  return getPool().query(text, params);
}

export async function queryOne<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T | null> {
  const result = await query(text, params);
  return (result.rows[0] as T) ?? null;
}

export async function queryAll<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> {
  const result = await query(text, params);
  return result.rows as T[];
}

// ─── Schema ────────────────────────────────────────────────────────

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS dashboard_users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  role VARCHAR(50) NOT NULL DEFAULT 'auditor',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agents (
  uuid UUID PRIMARY KEY,
  display_name VARCHAR(255),
  hostname VARCHAR(255) NOT NULL,
  username VARCHAR(255) NOT NULL,
  os VARCHAR(50) NOT NULL,
  os_version VARCHAR(255),
  ip_address VARCHAR(50),
  mac_address VARCHAR(50),
  agent_version VARCHAR(50) NOT NULL DEFAULT '1.0.0',
  cpu VARCHAR(255),
  ram_gb INTEGER,
  disk_total_gb INTEGER,
  disk_free_gb INTEGER,
  status VARCHAR(50) DEFAULT 'pending',
  schedule_group INTEGER,
  backup_folder VARCHAR(500),
  backup_folders JSONB,
  nas_storage_used_bytes BIGINT DEFAULT 0,
  nas_file_count INTEGER DEFAULT 0,
  nas_storage_last_sync TIMESTAMPTZ,
  last_heartbeat TIMESTAMPTZ,
  last_backup TIMESTAMPTZ,
  first_backup TIMESTAMPTZ,
  is_first_backup BOOLEAN DEFAULT TRUE,
  force_backup BOOLEAN DEFAULT FALSE,
  approved_at TIMESTAMPTZ,
  approved_by INTEGER REFERENCES dashboard_users(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS backup_logs (
  id SERIAL PRIMARY KEY,
  agent_uuid UUID REFERENCES agents(uuid) ON DELETE CASCADE,
  session_id VARCHAR(255) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  status VARCHAR(50) NOT NULL,
  files_scanned INTEGER DEFAULT 0,
  files_uploaded INTEGER DEFAULT 0,
  files_skipped INTEGER DEFAULT 0,
  files_locked INTEGER DEFAULT 0,
  files_too_large INTEGER DEFAULT 0,
  bytes_uploaded BIGINT DEFAULT 0,
  errors_json JSONB,
  log_text TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS alerts (
  id SERIAL PRIMARY KEY,
  agent_uuid UUID REFERENCES agents(uuid) ON DELETE CASCADE,
  type VARCHAR(100) NOT NULL,
  message TEXT NOT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS nas_volumes (
  id SERIAL PRIMARY KEY,
  volume_name VARCHAR(255) UNIQUE NOT NULL,
  capacity_gb DOUBLE PRECISION,
  free_size_gb DOUBLE PRECISION,
  used_size_gb DOUBLE PRECISION,
  last_synced TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_updates (
  id SERIAL PRIMARY KEY,
  version VARCHAR(50) NOT NULL,
  windows_binary VARCHAR(500),
  macos_binary VARCHAR(500),
  macos_arm_binary VARCHAR(500),
  windows_checksum VARCHAR(255),
  macos_checksum VARCHAR(255),
  macos_arm_checksum VARCHAR(255),
  released_at TIMESTAMPTZ DEFAULT NOW(),
  pushed_at TIMESTAMPTZ,
  pushed_by INTEGER REFERENCES dashboard_users(id)
);

CREATE TABLE IF NOT EXISTS agent_update_statuses (
  id SERIAL PRIMARY KEY,
  agent_uuid UUID REFERENCES agents(uuid) ON DELETE CASCADE,
  update_id INTEGER REFERENCES agent_updates(id) ON DELETE CASCADE,
  status VARCHAR(50) DEFAULT 'pending',
  attempted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  id VARCHAR(50) PRIMARY KEY DEFAULT 'main',
  nas_url VARCHAR(500) DEFAULT 'http://10.1.60.200:8080',
  nas_dashboard_user VARCHAR(255) DEFAULT 'mehdi',
  nas_dashboard_password VARCHAR(255) DEFAULT 'azeqsdwxc123',
  nas_sync_interval_min INTEGER DEFAULT 30,
  default_backup_folders JSONB DEFAULT '["Documents","Desktop","Downloads","Pictures"]',
  schedule_groups JSONB DEFAULT '["09:00,13:00","09:15,13:15","09:30,13:30","09:45,13:45","10:00,14:00","10:15,14:15"]',
  heartbeat_warning_days INTEGER DEFAULT 1,
  heartbeat_inactive_days INTEGER DEFAULT 7,
  email_recipients JSONB DEFAULT '[]',
  email_triggers JSONB DEFAULT '{"nas_offline":true,"storage_80":true,"storage_90":true,"storage_95":true,"agent_offline":true,"backup_failed":true,"new_device":true}',
  nas_online BOOLEAN DEFAULT TRUE,
  nas_last_check TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS dns_records (
  id SERIAL PRIMARY KEY,
  hostname VARCHAR(255) UNIQUE NOT NULL,
  ip_address VARCHAR(50) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dns_commands (
  id SERIAL PRIMARY KEY,
  agent_uuid UUID REFERENCES agents(uuid) ON DELETE CASCADE,
  record_id INTEGER REFERENCES dns_records(id) ON DELETE CASCADE,
  action VARCHAR(20) NOT NULL,
  hostname VARCHAR(255) NOT NULL,
  ip_address VARCHAR(50) NOT NULL,
  status VARCHAR(50) DEFAULT 'pending',
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  applied_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS agent_events (
  id SERIAL PRIMARY KEY,
  agent_uuid UUID REFERENCES agents(uuid) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
`;

// ─── Indexes ───────────────────────────────────────────────────────

const INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);
CREATE INDEX IF NOT EXISTS idx_agents_username ON agents(username);
CREATE INDEX IF NOT EXISTS idx_agents_last_heartbeat ON agents(last_heartbeat);
CREATE INDEX IF NOT EXISTS idx_backup_logs_agent_uuid ON backup_logs(agent_uuid);
CREATE INDEX IF NOT EXISTS idx_backup_logs_created_at ON backup_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_backup_logs_status ON backup_logs(status);
CREATE INDEX IF NOT EXISTS idx_alerts_agent_uuid ON alerts(agent_uuid);
CREATE INDEX IF NOT EXISTS idx_alerts_is_active ON alerts(is_active);
CREATE INDEX IF NOT EXISTS idx_agent_update_statuses_agent_uuid ON agent_update_statuses(agent_uuid);
CREATE INDEX IF NOT EXISTS idx_agent_update_statuses_update_id ON agent_update_statuses(update_id);
CREATE INDEX IF NOT EXISTS idx_dns_commands_agent_uuid ON dns_commands(agent_uuid);
CREATE INDEX IF NOT EXISTS idx_dns_commands_status ON dns_commands(status);
CREATE INDEX IF NOT EXISTS idx_dns_records_hostname ON dns_records(hostname);
CREATE INDEX IF NOT EXISTS idx_agent_events_agent_uuid ON agent_events(agent_uuid);
CREATE INDEX IF NOT EXISTS idx_agent_events_created_at ON agent_events(created_at);
CREATE INDEX IF NOT EXISTS idx_agent_events_event_type ON agent_events(event_type);
`;

// ─── Default settings row ──────────────────────────────────────────

const DEFAULT_SETTINGS_SQL = `
INSERT INTO settings (id, nas_dashboard_user, nas_dashboard_password)
VALUES ('main', 'mehdi', 'azeqsdwxc123')
ON CONFLICT (id) DO NOTHING;
`;

// ─── Seed first admin ──────────────────────────────────────────────

const SEED_ADMIN_SQL = `
INSERT INTO dashboard_users (username, password, role)
VALUES ('admin', '$2a$12$ldr1qcyKZbMMo31q5gYjK.5YXtmBNEM4x.ZvRUiBEzSJU.b.Ym4XO', 'admin')
ON CONFLICT (username) DO NOTHING;
`;

// ─── DB Init ───────────────────────────────────────────────────────

export async function initDb(poolConfig?: Partial<PoolConfig>): Promise<void> {
  const pgConfig: PoolConfig = {
    host: poolConfig?.host ?? config.pg.host,
    port: poolConfig?.port ?? config.pg.port,
    user: poolConfig?.user ?? config.pg.user,
    password: poolConfig?.password ?? config.pg.password,
    database: poolConfig?.database ?? config.pg.database,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  };

  pool = new Pool(pgConfig);

  pool.on('error', (err) => {
    console.error('[DB] Unexpected pool error:', err.message);
  });

  // Test connection
  try {
    const client = await pool.connect();
    console.log('[DB] Connected to PostgreSQL');
    client.release();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DB] Failed to connect to PostgreSQL:', msg);
    throw err;
  }

  // Create database if it doesn't exist
  try {
    await pool.query(`CREATE DATABASE ${pgConfig.database}`);
    console.log(`[DB] Database "${pgConfig.database}" created`);
  } catch {
    // Database already exists — that's fine
  }

  // Apply schema
  try {
    await pool.query(SCHEMA_SQL);
    console.log('[DB] Schema applied');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DB] Schema apply error:', msg);
    throw err;
  }

  // Apply indexes
  try {
    await pool.query(INDEXES_SQL);
    console.log('[DB] Indexes applied');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DB] Index apply error:', msg);
    throw err;
  }

  // Seed default settings
  try {
    await pool.query(DEFAULT_SETTINGS_SQL);
    console.log('[DB] Default settings seeded');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DB] Settings seed error:', msg);
  }

  // Seed first admin user
  try {
    await pool.query(SEED_ADMIN_SQL);
    console.log('[DB] First admin user seeded');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[DB] Admin seed error:', msg);
  }

  console.log('[DB] Initialization complete');
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    console.log('[DB] Connection pool closed');
  }
}

// ─── Helpers ───────────────────────────────────────────────────────

export function parseJsonField<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}
