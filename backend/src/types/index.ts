import { Request } from 'express';

export type UserRole = 'admin' | 'auditor';

export interface DashboardUser {
  id: number;
  username: string;
  password: string;
  role: UserRole;
  created_at: Date;
}

export interface SessionUser {
  id: number;
  username: string;
  role: UserRole;
}

export interface AgentStatus {
  uuid: string;
  display_name: string | null;
  hostname: string;
  username: string;
  os: string;
  os_version: string | null;
  ip_address: string | null;
  mac_address: string | null;
  agent_version: string;
  cpu: string | null;
  ram_gb: number | null;
  disk_total_gb: number | null;
  disk_free_gb: number | null;
  status: 'pending' | 'approved' | 'inactive';
  schedule_group: number | null;
  backup_folder: string | null;
  backup_folders: string[] | null;
  nas_storage_used_bytes: number;
  nas_file_count: number;
  nas_storage_last_sync: Date | null;
  last_heartbeat: Date | null;
  last_backup: Date | null;
  first_backup: Date | null;
  is_first_backup: boolean;
  approved_at: Date | null;
  approved_by: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface BackupLog {
  id: number;
  agent_uuid: string;
  session_id: string;
  started_at: Date;
  finished_at: Date | null;
  status: 'completed' | 'partial' | 'failed';
  files_scanned: number;
  files_uploaded: number;
  files_skipped: number;
  files_locked: number;
  files_too_large: number;
  bytes_uploaded: number;
  errors_json: BackupError[] | null;
  log_text: string | null;
  created_at: Date;
}

export interface BackupError {
  file: string;
  error: string;
  retries: number;
}

export interface Alert {
  id: number;
  agent_uuid: string;
  type: string;
  message: string;
  is_active: boolean;
  created_at: Date;
  resolved_at: Date | null;
}

export interface NasVolume {
  id: number;
  volume_name: string;
  capacity_gb: number;
  free_size_gb: number;
  used_size_gb: number;
  last_synced: Date;
}

export interface AgentUpdate {
  id: number;
  version: string;
  windows_binary: string | null;
  macos_binary: string | null;
  macos_arm_binary: string | null;
  windows_checksum: string | null;
  macos_checksum: string | null;
  macos_arm_checksum: string | null;
  released_at: Date;
  pushed_at: Date | null;
  pushed_by: number | null;
}

export interface AgentUpdateStatus {
  id: number;
  agent_uuid: string;
  update_id: number;
  status: 'pending' | 'downloading' | 'updated' | 'failed';
  attempted_at: Date | null;
  completed_at: Date | null;
  error_message: string | null;
}

export interface Settings {
  id: string;
  nas_url: string;
  nas_dashboard_user: string;
  nas_dashboard_password: string;
  nas_sync_interval_min: number;
  default_backup_folders: string[];
  schedule_groups: string[];
  heartbeat_warning_days: number;
  heartbeat_inactive_days: number;
  email_recipients: string[];
  email_triggers: {
    nas_offline: boolean;
    storage_80: boolean;
    storage_90: boolean;
    storage_95: boolean;
    agent_offline: boolean;
    backup_failed: boolean;
    new_device: boolean;
  };
  nas_online: boolean;
  nas_last_check: Date | null;
}

export interface DnsRecord {
  id: number;
  hostname: string;
  ip_address: string;
  created_at: Date;
  updated_at: Date;
}

export interface DnsCommand {
  id: number;
  agent_uuid: string;
  record_id: number;
  action: 'add' | 'remove';
  hostname: string;
  ip_address: string;
  status: 'pending' | 'applied' | 'failed';
  error_message: string | null;
  created_at: Date;
  applied_at: Date | null;
}

export interface KpiData {
  totalStorageUsed: number;
  totalStorageCapacity: number;
  activeAgents: number;
  totalAgents: number;
  warningAgents: number;
  inactiveAgents: number;
  pendingAgents: number;
  totalFilesBackedUp: number;
  growthThisWeek: number;
  projectedFullDate: string | null;
  nasOnline: boolean;
  nasLastCheck: Date | null;
}

export interface RecentActivity {
  id: string;
  type: 'backup_completed' | 'backup_warning' | 'backup_failed' | 'new_device' | 'agent_updated' | 'nas_offline' | 'nas_online';
  agentUuid?: string;
  agentName?: string;
  message: string;
  timestamp: Date;
}

// Extend Express Request type
declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}
