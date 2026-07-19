const API_BASE = '/api';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (res.status === 401) {
    throw new Error('Not authenticated');
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(data.error || `HTTP ${res.status}`);
  }

  return res.json();
}

// ─── Auth ──────────────────────────────────────────────────────────

export interface LoginResponse {
  user: { id: number; username: string; role: string };
}

export interface MeResponse {
  user: { id: number; username: string; role: string };
}

export const authApi = {
  login: (username: string, password: string) =>
    request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () =>
    request<{ success: boolean }>('/auth/logout', { method: 'POST' }),

  me: () => request<MeResponse>('/auth/me'),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ success: boolean }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
};

// ─── Dashboard ─────────────────────────────────────────────────────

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
  nasLastCheck: string | null;
}

export interface RecentActivity {
  id: string;
  type: 'backup_completed' | 'backup_warning' | 'backup_failed' | 'new_device' | 'agent_updated' | 'nas_offline' | 'nas_online';
  agentUuid?: string;
  agentName?: string;
  message: string;
  timestamp: string;
}

export interface NasStatus {
  online: boolean;
  lastCheck: string | null;
  url: string;
  volumes: Array<{
    volume_name: string;
    capacity_gb: number;
    free_size_gb: number;
    used_size_gb: number;
    last_synced: string;
  }>;
}

export interface ChartData {
  date: string;
  bytes: number;
  files: number;
  gb?: number; // computed client-side
}

export interface PerUserUsage {
  name: string;
  bytes: number;
  gb?: number; // computed client-side
}

export interface BackupSuccessFail {
  date: string;
  completed: number;
  partial: number;
  failed: number;
}

export const dashboardApi = {
  getKpis: () => request<KpiData>('/dashboard/kpis'),
  getRecentActivity: (limit = 50) => request<RecentActivity[]>(`/dashboard/recent-activity?limit=${limit}`),
  getNasStatus: () => request<NasStatus>('/dashboard/nas-status'),
  getDailyUploads: (days = 30) => request<ChartData[]>(`/dashboard/chart/daily-uploads?days=${days}`),
  getPerUserUsage: (limit = 20) => request<PerUserUsage[]>(`/dashboard/chart/per-user-usage?limit=${limit}`),
  getBackupSuccessFail: (days = 30) => request<BackupSuccessFail[]>(`/dashboard/chart/backup-success-fail?days=${days}`),
};

// ─── Users / Agents ────────────────────────────────────────────────

export interface Agent {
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
  status: string;
  computed_status?: string;
  schedule_group: number | null;
  backup_folder: string | null;
  backup_folders: string[] | null;
  nas_storage_used_bytes: number;
  nas_file_count: number;
  nas_storage_last_sync: string | null;
  last_heartbeat: string | null;
  last_backup: string | null;
  first_backup: string | null;
  is_first_backup: boolean;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  // Live backup runtime state (in-memory on backend, reported via heartbeat)
  backup_running?: boolean;
  backup_files_backed?: number;
  backup_files_total?: number;
}

export interface AgentDetail {
  agent: Agent;
  alerts: Alert[];
  logs: BackupLog[];
  events: AgentEvent[];
  backupHistory: Array<{ date: string; bytes: number; files: number }>;
}

export interface AgentEvent {
  id: number;
  agent_uuid: string;
  event_type: string;
  message: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface Alert {
  id: number;
  agent_uuid: string;
  type: string;
  message: string;
  is_active: boolean;
  created_at: string;
  resolved_at: string | null;
}

export interface BackupLog {
  id: number;
  agent_uuid: string;
  session_id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  files_scanned: number;
  files_uploaded: number;
  files_skipped: number;
  files_locked: number;
  files_too_large: number;
  bytes_uploaded: number;
  errors_json: Array<{ file: string; error: string; retries: number }> | null;
  log_text: string | null;
  created_at: string;
}

export const usersApi = {
  list: (params?: { search?: string; status?: string; os?: string; sort?: string; dir?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.os && params.os !== 'all') qs.set('os', params.os);
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.dir) qs.set('dir', params.dir);
    const query = qs.toString();
    return request<Agent[]>(`/users${query ? '?' + query : ''}`);
  },

  getPending: () => request<Agent[]>('/users/pending'),

  getDetail: (uuid: string) => request<AgentDetail>(`/users/${uuid}`),

  approve: (uuid: string, data?: { display_name?: string; backup_folder?: string; backup_folders?: string[]; schedule_group?: number }) =>
    request<{ success: boolean }>(`/users/${uuid}/approve`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  approveAll: () =>
    request<{ success: boolean; approved: number }>('/users/approve-all', { method: 'POST' }),

  reject: (uuid: string) =>
    request<{ success: boolean }>(`/users/${uuid}/reject`, { method: 'POST' }),

  update: (uuid: string, data: Partial<Agent>) =>
    request<{ success: boolean }>(`/users/${uuid}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  delete: (uuid: string) =>
    request<{ success: boolean }>(`/users/${uuid}`, { method: 'DELETE' }),

  getLogs: (uuid: string, limit = 50, offset = 0) =>
    request<{ logs: BackupLog[]; total: number }>(`/users/${uuid}/logs?limit=${limit}&offset=${offset}`),

  deleteLog: (uuid: string, logId: number) =>
    request<{ success: boolean }>(`/users/${uuid}/logs/${logId}`, { method: 'DELETE' }),

  cleanupLogs: (olderThanDays: number) =>
    request<{ success: boolean; deleted: number }>('/users/logs/cleanup', {
      method: 'POST',
      body: JSON.stringify({ older_than_days: olderThanDays }),
    }),

  triggerBackup: (uuid: string) =>
    request<{ success: boolean; message: string }>(`/users/${uuid}/trigger-backup`, {
      method: 'POST',
    }),

  cancelBackup: (uuid: string) =>
    request<{ success: boolean; message: string }>(`/users/${uuid}/cancel-backup`, {
      method: 'POST',
    }),

  triggerBackupAll: () =>
    request<{ success: boolean; agentsTriggered: number }>('/users/trigger-backup-all', {
      method: 'POST',
    }),
};

// ─── Updates ───────────────────────────────────────────────────────

export interface AgentUpdate {
  id: number;
  version: string;
  windows_binary: string | null;
  macos_binary: string | null;
  macos_arm_binary: string | null;
  windows_checksum: string | null;
  macos_checksum: string | null;
  macos_arm_checksum: string | null;
  released_at: string;
  pushed_at: string | null;
  pushed_by: number | null;
  updated_count?: number;
  downloading_count?: number;
  pending_count?: number;
  failed_count?: number;
}

export interface UpdateStatus {
  agent_uuid: string;
  status: string;
  attempted_at: string | null;
  completed_at: string | null;
  error_message: string | null;
  display_name: string;
  hostname: string;
  agent_version: string;
  os?: string;
}

export const updatesApi = {
  list: () => request<AgentUpdate[]>('/updates'),
  getLatest: () => request<AgentUpdate>('/updates/latest'),
  upload: (formData: FormData) =>
    fetch('/api/updates', {
      method: 'POST',
      credentials: 'include',
      body: formData,
    }).then(res => {
      if (!res.ok) return res.json().then(d => { throw new Error(d.error || 'Upload failed'); });
      return res.json();
    }),
  pushAll: (id: number, os?: string) =>
    request<{ success: boolean; agentsNotified: number }>(`/updates/${id}/push-all`, {
      method: 'POST',
      body: JSON.stringify(os ? { os } : {}),
    }),
  pushSelected: (id: number, agentUuids: string[]) =>
    request<{ success: boolean; agentsNotified: number }>(`/updates/${id}/push-selected`, {
      method: 'POST',
      body: JSON.stringify({ agent_uuids: agentUuids }),
    }),
  getStatus: (id: number, os?: string) =>
    request<UpdateStatus[]>(`/updates/${id}/status${os ? '?os=' + os : ''}`),
  delete: (id: number) =>
    request<{ success: boolean }>(`/updates/${id}`, { method: 'DELETE' }),
};

// ─── Settings ──────────────────────────────────────────────────────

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
  nas_last_check: string | null;
  email_configured: boolean;
}

export interface DashboardUser {
  id: number;
  username: string;
  role: string;
  created_at: string;
}

export const settingsApi = {
  get: () => request<Settings>('/settings'),
  update: (data: Partial<Settings>) =>
    request<{ success: boolean }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  testConnection: (url?: string, user?: string, password?: string) =>
    request<{ success: boolean; message: string }>('/settings/test-connection', {
      method: 'POST',
      body: JSON.stringify({ url, user, password }),
    }),
  testEmail: () =>
    request<{ success: boolean; message: string }>('/settings/test-email', {
      method: 'POST',
    }),
  getDashboardUsers: () => request<DashboardUser[]>('/settings/dashboard-users'),
  addDashboardUser: (username: string, password: string, role: string) =>
    request<{ success: boolean }>('/settings/dashboard-users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    }),
  updateDashboardUserPassword: (id: number, password: string) =>
    request<{ success: boolean }>(`/settings/dashboard-users/${id}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password }),
    }),
  updateDashboardUserRole: (id: number, role: string) =>
    request<{ success: boolean }>(`/settings/dashboard-users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  deleteDashboardUser: (id: number) =>
    request<{ success: boolean }>(`/settings/dashboard-users/${id}`, { method: 'DELETE' }),
};

// ─── DNS ───────────────────────────────────────────────────────────

export interface DnsRecord {
  id: number;
  hostname: string;
  ip_address: string;
  created_at: string;
  updated_at: string;
  pending_count: number;
  applied_count: number;
  failed_count: number;
}

export interface DnsCommandStatus {
  id: number;
  agent_uuid: string;
  record_id: number;
  action: string;
  hostname: string;
  ip_address: string;
  status: string;
  error_message: string | null;
  created_at: string;
  applied_at: string | null;
  display_name: string | null;
  agent_hostname: string;
}

export const dnsApi = {
  listRecords: () => request<DnsRecord[]>('/dns/records'),

  createRecord: (hostname: string, ip_address: string) =>
    request<DnsRecord & { agents_notified: number }>('/dns/records', {
      method: 'POST',
      body: JSON.stringify({ hostname, ip_address }),
    }),

  updateRecord: (id: number, data: { hostname?: string; ip_address?: string }) =>
    request<DnsRecord>(`/dns/records/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteRecord: (id: number) =>
    request<{ success: boolean; agents_notified_for_removal: number }>(`/dns/records/${id}`, {
      method: 'DELETE',
    }),

  getStatus: () => request<DnsCommandStatus[]>('/dns/status'),
};

// ─── Helpers ───────────────────────────────────────────────────────

export function formatSize(bytes: number): string {
  if (bytes >= 1e12) return (bytes / 1e12).toFixed(2) + ' TB';
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(2) + ' MB';
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(2) + ' KB';
  return bytes + ' B';
}

export function formatGb(gb: number): string {
  if (gb >= 1024) return (gb / 1024).toFixed(2) + ' TB';
  return gb.toFixed(1) + ' GB';
}

export function formatRelativeTime(dateStr: string | null): string {
  if (!dateStr) return 'Never';
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString();
}

export function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleString();
}
