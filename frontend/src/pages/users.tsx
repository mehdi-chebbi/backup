import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { usersApi, settingsApi, formatSize, formatRelativeTime, formatDateTime, type Agent, type AgentDetail, type BackupLog, type Alert, type AgentEvent } from '@/lib/api';
import { useAuth } from '@/contexts/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Search, UserCheck, UserX, Users, ArrowLeft, Monitor,
  HardDrive, Cpu, Clock, AlertTriangle, ChevronDown, ChevronRight,
  FileText, Shield, Pencil, X, Check, Plus, Trash2, Play, Square,
  Activity, Power, RefreshCw, Globe, Zap,
} from 'lucide-react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';

// ─── Status Badge ──────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const variants: Record<string, { variant: 'success' | 'warning' | 'destructive' | 'secondary'; label: string }> = {
    active: { variant: 'success', label: 'Active' },
    warning: { variant: 'warning', label: 'Warning' },
    inactive: { variant: 'destructive', label: 'Inactive' },
    pending: { variant: 'secondary', label: 'Pending' },
  };
  const config = variants[status] || { variant: 'secondary' as const, label: status };
  return <Badge variant={config.variant}>{config.label}</Badge>;
}

// ─── Users List Page ───────────────────────────────────────────────

export function UsersPage() {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [pendingAgents, setPendingAgents] = useState<Agent[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [osFilter, setOsFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [all, pending] = await Promise.all([
        usersApi.list({ search, status: statusFilter, os: osFilter }),
        usersApi.getPending(),
      ]);
      setAgents(all);
      setPendingAgents(pending);
    } catch (err) {
      console.error('Users fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, osFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleApprove = async (uuid: string, displayName?: string) => {
    setApproving(uuid);
    try {
      await usersApi.approve(uuid, { display_name: displayName });
      await fetchData();
    } catch (err) {
      console.error('Approve error:', err);
    } finally {
      setApproving(null);
    }
  };

  const handleApproveAll = async () => {
    try {
      await usersApi.approveAll();
      await fetchData();
    } catch (err) {
      console.error('Approve all error:', err);
    }
  };

  const handleReject = async (uuid: string) => {
    try {
      await usersApi.reject(uuid);
      await fetchData();
    } catch (err) {
      console.error('Reject error:', err);
    }
  };

  if (loading) {
    return <div className="text-muted-foreground">Loading users...</div>;
  }

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">Users</h1>

      {/* Pending Devices */}
      {isAdmin && pendingAgents.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-lg flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-500" />
                Pending Devices ({pendingAgents.length})
              </CardTitle>
              <Button size="sm" onClick={handleApproveAll}>
                <UserCheck className="mr-2 h-4 w-4" />
                Approve All
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {pendingAgents.map((agent) => (
                <PendingDeviceCard
                  key={agent.uuid}
                  agent={agent}
                  onApprove={handleApprove}
                  onReject={handleReject}
                  approving={approving === agent.uuid}
                />
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <div className="flex items-center gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name or hostname..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="warning">Warning</option>
          <option value="inactive">Inactive</option>
          <option value="pending">Pending</option>
        </Select>
        <Select value={osFilter} onChange={(e) => setOsFilter(e.target.value)}>
          <option value="all">All OS</option>
          <option value="windows">Windows</option>
          <option value="macos">macOS</option>
        </Select>
      </div>

      {/* Users Table */}
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>PC Name</TableHead>
                <TableHead>OS</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last Heartbeat</TableHead>
                <TableHead>Last Backup</TableHead>
                <TableHead>Storage</TableHead>
                <TableHead>Agent Version</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                    No agents found
                  </TableCell>
                </TableRow>
              ) : (
                agents.map((agent) => (
                  <TableRow
                    key={agent.uuid}
                    className="cursor-pointer"
                    onClick={() => navigate(`/users/${agent.uuid}`)}
                  >
                    <TableCell className="font-medium">
                      {agent.display_name || agent.username}
                    </TableCell>
                    <TableCell>{agent.hostname}</TableCell>
                    <TableCell className="capitalize">{agent.os}</TableCell>
                    <TableCell>
                      <StatusBadge status={agent.computed_status || agent.status} />
                    </TableCell>
                    <TableCell>{formatRelativeTime(agent.last_heartbeat)}</TableCell>
                    <TableCell>{formatRelativeTime(agent.last_backup)}</TableCell>
                    <TableCell>{formatSize(agent.nas_storage_used_bytes)}</TableCell>
                    <TableCell>{agent.agent_version}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Pending Device Card ───────────────────────────────────────────

function PendingDeviceCard({
  agent, onApprove, onReject, approving,
}: {
  agent: Agent;
  onApprove: (uuid: string, displayName?: string) => void;
  onReject: (uuid: string) => void;
  approving: boolean;
}) {
  const [displayName, setDisplayName] = useState(agent.username);

  return (
    <div className="rounded-lg border p-4">
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Monitor className="h-4 w-4" />
            <span className="font-medium">{agent.hostname}</span>
            <span className="text-muted-foreground">({agent.username})</span>
          </div>
          <div className="text-sm text-muted-foreground">
            {agent.os === 'windows' ? 'Windows' : 'macOS'} {agent.os_version || ''} — IP: {agent.ip_address || '—'}
          </div>
        </div>
        <Badge variant="secondary">Pending</Badge>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-4 text-sm">
        <div>
          <label className="text-xs text-muted-foreground">Display Name</label>
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="h-8 mt-1"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">Backup Folder</label>
          <div className="h-8 mt-1 flex items-center text-sm text-muted-foreground">
            /Backups/{agent.username}/
          </div>
        </div>
        <div>
          <label className="text-xs text-muted-foreground">Folders</label>
          <div className="h-8 mt-1 flex items-center text-sm text-muted-foreground">
            {(agent.backup_folders as string[] || ['Documents', 'Desktop', 'Downloads', 'Pictures']).join(', ')}
          </div>
        </div>
      </div>

      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => onApprove(agent.uuid, displayName)} disabled={approving}>
          <UserCheck className="mr-1 h-3 w-3" />
          {approving ? 'Approving...' : 'Approve'}
        </Button>
        <Button size="sm" variant="destructive" onClick={() => onReject(agent.uuid)}>
          <UserX className="mr-1 h-3 w-3" />
          Reject
        </Button>
      </div>
    </div>
  );
}

// ─── User Detail Page ──────────────────────────────────────────────

export function UserDetailPage() {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedLog, setExpandedLog] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editBackupFolder, setEditBackupFolder] = useState('');
  const [editFolders, setEditFolders] = useState<string[]>([]);
  const [editScheduleGroup, setEditScheduleGroup] = useState(1);
  const [scheduleGroups, setScheduleGroups] = useState<string[]>(['09:00,13:00', '09:15,13:15', '09:30,13:30', '09:45,13:45', '10:00,14:00', '10:15,14:15']);
  const [newFolderInput, setNewFolderInput] = useState('');
  const [triggerBackupLoading, setTriggerBackupLoading] = useState(false);
  const [triggerBackupDone, setTriggerBackupDone] = useState(false);
  const [stopBackupLoading, setStopBackupLoading] = useState(false);

  const fetchDetail = useCallback(async () => {
    if (!uuid) return;
    try {
      const data = await usersApi.getDetail(uuid);
      setDetail(data);
    } catch (err) {
      console.error('User detail error:', err);
    } finally {
      setLoading(false);
    }
  }, [uuid]);

  useEffect(() => {
    fetchDetail();
    // Fetch schedule groups from settings
    settingsApi.get().then(s => {
      if (s.schedule_groups?.length) {
        setScheduleGroups(s.schedule_groups);
      }
    }).catch(() => {});
  }, [fetchDetail]);

  // Poll for live progress while a backup is running on this agent.
  // The agent reports progress every heartbeat (~10s); polling every 4s keeps
  // the progress bar fresh without hammering the backend.
  useEffect(() => {
    if (!detail?.agent.backup_running) return;
    const interval = setInterval(() => {
      fetchDetail();
    }, 4000);
    return () => clearInterval(interval);
  }, [detail?.agent.backup_running, fetchDetail]);

  const startEditing = () => {
    if (!detail) return;
    setEditDisplayName(detail.agent.display_name || detail.agent.username);
    setEditBackupFolder(detail.agent.backup_folder || `/Backups/${detail.agent.username}/`);
    setEditFolders(detail.agent.backup_folders || ['Documents', 'Desktop', 'Downloads', 'Pictures']);
    setEditScheduleGroup(detail.agent.schedule_group || 1);
    setEditing(true);
  };

  // Format schedule group time for display: "09:00,13:00" → "9:00 AM + 1:00 PM"
  const formatScheduleLabel = (timeStr: string) => {
    return timeStr.split(',').map(t => {
      const [h, m] = t.trim().split(':').map(Number);
      if (isNaN(h) || isNaN(m)) return t.trim();
      const period = h >= 12 ? 'PM' : 'AM';
      const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
      return `${hour12}:${m.toString().padStart(2, '0')} ${period}`;
    }).join(' + ');
  };

  const handleSave = async () => {
    if (!uuid) return;
    setSaving(true);
    try {
      await usersApi.update(uuid, {
        display_name: editDisplayName,
        backup_folder: editBackupFolder,
        backup_folders: editFolders,
        schedule_group: editScheduleGroup,
      });
      setEditing(false);
      await fetchDetail();
    } catch (err) {
      console.error('Save error:', err);
    } finally {
      setSaving(false);
    }
  };

  const addFolder = () => {
    const trimmed = newFolderInput.trim();
    if (trimmed && !editFolders.includes(trimmed)) {
      setEditFolders([...editFolders, trimmed]);
      setNewFolderInput('');
    }
  };

  const removeFolder = (folder: string) => {
    setEditFolders(editFolders.filter(f => f !== folder));
  };

  const handleTriggerBackup = async () => {
    if (!uuid) return;
    try {
      setTriggerBackupLoading(true);
      setTriggerBackupDone(false);
      await usersApi.triggerBackup(uuid);
      setTriggerBackupDone(true);
      setTimeout(() => setTriggerBackupDone(false), 5000);
    } catch (err) {
      console.error('Trigger backup error:', err);
    } finally {
      setTriggerBackupLoading(false);
    }
  };

  const handleStopBackup = async () => {
    if (!uuid) return;
    try {
      setStopBackupLoading(true);
      await usersApi.cancelBackup(uuid);
      // Refresh shortly after so we pick up the stopped state once the agent
      // reports backup_running=false on its next heartbeat.
      setTimeout(() => fetchDetail(), 3000);
    } catch (err) {
      console.error('Stop backup error:', err);
    } finally {
      setStopBackupLoading(false);
    }
  };

  if (loading) return <div className="text-muted-foreground">Loading...</div>;
  if (!detail) return <div className="text-muted-foreground">Agent not found</div>;

  const { agent, alerts, logs, events, backupHistory } = detail;

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        onClick={() => navigate('/users')}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Users
      </button>

      {/* Header */}
      <Card>
        <CardContent className="p-6">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-2xl font-bold">{agent.display_name || agent.username}</h2>
              <p className="text-muted-foreground mt-1">
                {agent.hostname} — {agent.os === 'windows' ? 'Windows' : 'macOS'} {agent.os_version || ''} — UUID: {agent.uuid.slice(0, 8)}...
              </p>
              <div className="flex items-center gap-3 mt-2">
                <StatusBadge status={agent.computed_status || agent.status} />
                <span className="text-sm text-muted-foreground">
                  Last heartbeat: {formatRelativeTime(agent.last_heartbeat)}
                </span>
                <span className="text-sm text-muted-foreground">
                  Last backup: {formatRelativeTime(agent.last_backup)}
                </span>
              </div>
            </div>
            {isAdmin && !editing && (
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={startEditing}>
                  <Pencil className="mr-1 h-3 w-3" />
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleTriggerBackup}
                  disabled={triggerBackupLoading || agent.backup_running}
                >
                  <Play className="mr-1 h-3 w-3" />
                  {agent.backup_running
                    ? 'Backing up…'
                    : triggerBackupLoading
                      ? 'Triggering…'
                      : triggerBackupDone
                        ? 'Triggered!'
                        : 'Backup Now'}
                </Button>
                {agent.backup_running && (
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={handleStopBackup}
                    disabled={stopBackupLoading}
                  >
                    <Square className="mr-1 h-3 w-3" />
                    {stopBackupLoading ? 'Stopping…' : 'Stop'}
                  </Button>
                )}
              </div>
            )}
            {isAdmin && editing && (
              <div className="flex gap-2">
                <Button size="sm" onClick={handleSave} disabled={saving}>
                  <Check className="mr-1 h-3 w-3" />
                  {saving ? 'Saving...' : 'Save'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                  <X className="mr-1 h-3 w-3" />
                  Cancel
                </Button>
              </div>
            )}
          </div>

          {/* Live backup progress — shown only while a backup is running */}
          {agent.backup_running && (
            <div className="mt-4 rounded-md border border-primary/30 bg-primary/5 p-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-medium text-primary flex items-center gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Backup in progress
                </span>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {agent.backup_files_backed ?? 0} / {agent.backup_files_total ?? 0} files
                  {agent.backup_files_total
                    ? ` · ${Math.round(((agent.backup_files_backed ?? 0) / agent.backup_files_total) * 100)}%`
                    : ''}
                </span>
              </div>
              <Progress
                value={agent.backup_files_backed ?? 0}
                max={agent.backup_files_total || 1}
                indicatorClassName="bg-primary"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* PC Specs & Storage */}
      <div className="grid grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Cpu className="h-4 w-4" />
              PC Specs
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <span className="text-muted-foreground">OS</span>
                <p>{agent.os === 'windows' ? 'Windows' : 'macOS'} {agent.os_version || ''}</p>
              </div>
              <div>
                <span className="text-muted-foreground">CPU</span>
                <p>{agent.cpu || '—'}</p>
              </div>
              <div>
                <span className="text-muted-foreground">RAM</span>
                <p>{agent.ram_gb ? `${agent.ram_gb} GB` : '—'}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Disk</span>
                <p>{agent.disk_total_gb ? `${agent.disk_free_gb} / ${agent.disk_total_gb} GB free` : '—'}</p>
              </div>
              <div>
                <span className="text-muted-foreground">IP</span>
                <p>{agent.ip_address || '—'}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Agent Version</span>
                <p>{agent.agent_version}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <HardDrive className="h-4 w-4" />
              Storage Info
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <span className="text-muted-foreground">NAS Storage Used</span>
                <p className="font-medium">{formatSize(agent.nas_storage_used_bytes)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Files Backed Up</span>
                <p>{agent.nas_file_count?.toLocaleString() || '0'}</p>
              </div>
              <div>
                <span className="text-muted-foreground">First Backup</span>
                <p>{formatDateTime(agent.first_backup)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Last Synced</span>
                <p>{formatRelativeTime(agent.nas_storage_last_sync)}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Agent Config — editable by admin */}
      {isAdmin && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Shield className="h-4 w-4" />
              Agent Configuration
            </CardTitle>
          </CardHeader>
          <CardContent>
            {editing ? (
              <div className="space-y-4">
                {/* Display Name / Backup Folder / Schedule */}
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <label className="text-xs text-muted-foreground">Display Name</label>
                    <Input
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value)}
                      className="h-9 mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">NAS Backup Folder</label>
                    <Input
                      value={editBackupFolder}
                      onChange={(e) => setEditBackupFolder(e.target.value)}
                      className="h-9 mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Schedule Group</label>
                    <Select
                      value={String(editScheduleGroup)}
                      onChange={(e) => setEditScheduleGroup(parseInt(e.target.value))}
                      className="h-9 mt-1"
                    >
                      {scheduleGroups.map((time, i) => (
                        <option key={i + 1} value={String(i + 1)}>Group {i + 1} — {formatScheduleLabel(time)}</option>
                      ))}
                    </Select>
                  </div>
                </div>

                {/* Backup Folders */}
                <div>
                  <label className="text-xs text-muted-foreground">Backup Folders</label>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {editFolders.map((folder) => (
                      <div key={folder} className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm">
                        {folder}
                        <button
                          onClick={() => removeFolder(folder)}
                          className="text-muted-foreground hover:text-destructive transition-colors"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2 mt-2">
                    <Input
                      placeholder="e.g. Videos or C:\Users\Name\Music"
                      value={newFolderInput}
                      onChange={(e) => setNewFolderInput(e.target.value)}
                      className="h-8 max-w-xs"
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addFolder(); } }}
                    />
                    <Button size="sm" variant="outline" onClick={addFolder}>
                      <Plus className="h-3 w-3" />
                    </Button>
                    <p className="text-xs text-muted-foreground mt-1">
                      Use folder names (Documents, Music) for Windows known folders, or full paths (C:\Users\Name\Folder) for custom locations.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-4 text-sm">
                  <div>
                    <span className="text-muted-foreground">Display Name</span>
                    <p className="font-medium">{agent.display_name || agent.username}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">NAS Backup Folder</span>
                    <p className="font-medium">{agent.backup_folder || '—'}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Schedule Group</span>
                    <p className="font-medium">Group {agent.schedule_group || '—'} — {agent.schedule_group && scheduleGroups[agent.schedule_group - 1] ? formatScheduleLabel(scheduleGroups[agent.schedule_group - 1]) : ''}</p>
                  </div>
                </div>
                <div>
                  <span className="text-sm text-muted-foreground">Backup Folders</span>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {(agent.backup_folders || []).map((folder) => (
                      <Badge key={folder} variant="outline">{folder}</Badge>
                    ))}
                    {(!agent.backup_folders || agent.backup_folders.length === 0) && (
                      <span className="text-sm text-muted-foreground">No folders configured</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Alerts */}
      {alerts.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Alerts ({alerts.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {alerts.map((alert) => (
                <div key={alert.id} className="flex items-start gap-2 text-sm">
                  <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
                  <span>{alert.message}</span>
                  <span className="text-muted-foreground ml-auto text-xs">
                    {formatRelativeTime(alert.created_at)}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Activity Timeline */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Activity className="h-4 w-4" />
            Activity Timeline
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="max-h-96 overflow-y-auto">
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">No activity yet</p>
            ) : (
              <div className="relative">
                {/* Timeline line */}
                <div className="absolute left-[15px] top-2 bottom-2 w-px bg-border" />
                <div className="space-y-0">
                  {events.map((event) => (
                    <div key={event.id} className="flex items-start gap-3 relative pb-3 last:pb-0">
                      <div className="shrink-0 w-[31px] flex items-start justify-center pt-1">
                        <EventIcon eventType={event.event_type} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                            <EventLabel eventType={event.event_type} />
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {formatRelativeTime(event.created_at)}
                          </span>
                        </div>
                        <p className="text-sm mt-0.5">{event.message}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Backup History Chart */}
      {backupHistory.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Backup History (Last 30 Days)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={backupHistory.map(h => ({ ...h, mb: +(h.bytes / 1e6).toFixed(2) }))}>
                  <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="mb" name="MB uploaded" fill="hsl(222.2, 47.4%, 11.2%)" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Agent Log */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <FileText className="h-4 w-4" />
            Agent Log
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="max-h-96 overflow-y-auto space-y-2">
            {logs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No backup logs yet</p>
            ) : (
              logs.map((log) => (
                <LogSession
                  key={log.id}
                  log={log}
                  expanded={expandedLog === log.id}
                  onToggle={() => setExpandedLog(expandedLog === log.id ? null : log.id)}
                />
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Event Helpers ──────────────────────────────────────────────────

function EventIcon({ eventType }: { eventType: string }) {
  const baseClass = "h-[10px] w-[10px] rounded-full shrink-0";

  if (eventType.startsWith('backup.')) {
    switch (eventType) {
      case 'backup.started':
        return <RefreshCw className="h-3.5 w-3.5 text-blue-500 shrink-0 animate-spin" style={{ animationDuration: '2s' }} />;
      case 'backup.completed':
        return <div className={`${baseClass} bg-green-500`} />;
      case 'backup.partial':
        return <div className={`${baseClass} bg-amber-500`} />;
      case 'backup.failed':
        return <div className={`${baseClass} bg-red-500`} />;
    }
  }

  if (eventType.startsWith('dns.')) {
    switch (eventType) {
      case 'dns.failed':
        return <Globe className="h-3.5 w-3.5 text-red-500 shrink-0" />;
      default:
        return <Globe className="h-3.5 w-3.5 text-purple-500 shrink-0" />;
    }
  }

  if (eventType.startsWith('update.')) {
    switch (eventType) {
      case 'update.started':
        return <Zap className="h-3.5 w-3.5 text-blue-500 shrink-0" />;
      case 'update.applied':
        return <Zap className="h-3.5 w-3.5 text-green-500 shrink-0" />;
      case 'update.failed':
        return <Zap className="h-3.5 w-3.5 text-red-500 shrink-0" />;
    }
  }

  if (eventType === 'agent.started') {
    return <Power className="h-3.5 w-3.5 text-emerald-500 shrink-0" />;
  }

  return <div className={`${baseClass} bg-muted-foreground`} />;
}

function EventLabel({ eventType }: { eventType: string }) {
  const labels: Record<string, string> = {
    'agent.started': 'Agent Started',
    'backup.started': 'Backup Started',
    'backup.completed': 'Backup Completed',
    'backup.partial': 'Backup Partial',
    'backup.failed': 'Backup Failed',
    'dns.applied': 'DNS Updated',
    'dns.failed': 'DNS Failed',
    'update.started': 'Update Started',
    'update.applied': 'Update Applied',
    'update.failed': 'Update Failed',
  };
  return <>{labels[eventType] || eventType}</>;
}

// ─── Log Session ───────────────────────────────────────────────────

function LogSession({
  log, expanded, onToggle,
}: {
  log: BackupLog;
  expanded: boolean;
  onToggle: () => void;
}) {
  const statusIcons: Record<string, string> = {
    completed: '✅',
    partial: '🟡',
    failed: '🔴',
  };

  return (
    <div className="border rounded-md">
      <button
        onClick={onToggle}
        className="flex w-full items-center gap-2 p-3 text-left hover:bg-accent/50 transition-colors"
      >
        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        <span className="text-sm font-medium">
          Session: {formatDateTime(log.started_at)}
        </span>
        <span className="text-sm">{statusIcons[log.status] || '•'} {log.status}</span>
        <span className="text-xs text-muted-foreground ml-auto">
          {log.files_uploaded} up, {log.files_skipped} skip, {formatSize(log.bytes_uploaded)}
        </span>
      </button>
      {expanded && log.log_text && (
        <div className="border-t bg-muted/30 p-3">
          <pre className="text-xs font-mono whitespace-pre-wrap max-h-64 overflow-y-auto">
            {log.log_text}
          </pre>
          {log.errors_json && log.errors_json.length > 0 && (
            <div className="mt-2 space-y-1">
              <p className="text-xs font-medium text-destructive">Errors:</p>
              {log.errors_json.map((err, i) => (
                <p key={i} className="text-xs text-destructive">
                  {err.file}: {err.error} (retries: {err.retries})
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
