import React, { useState, useEffect, useCallback } from 'react';
import { dashboardApi, usersApi, formatSize, formatGb, formatRelativeTime, type KpiData, type RecentActivity, type NasStatus, type ChartData, type PerUserUsage, type BackupSuccessFail } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  HardDrive, Monitor, AlertTriangle, MonitorOff, FileCheck,
  TrendingUp, Clock, Wifi, WifiOff, Play,
} from 'lucide-react';
import { useAuth } from '@/contexts/auth';
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, TooltipProps,
} from 'recharts';

// ─── KPI Card ──────────────────────────────────────────────────────

function KpiCard({
  title, value, subtitle, icon: Icon, trend, color,
}: {
  title: string; value: string; subtitle?: string;
  icon: React.ElementType; trend?: string; color?: string;
}) {
  return (
    <Card>
      <CardContent className="p-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted-foreground">{title}</p>
            <p className="text-2xl font-bold mt-1">{value}</p>
            {subtitle && <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>}
            {trend && <p className="text-xs text-emerald-600 mt-1">{trend}</p>}
          </div>
          <div className={`flex h-12 w-12 items-center justify-center rounded-lg ${color || 'bg-primary/10'}`}>
            <Icon className={`h-6 w-6 ${color ? 'text-white' : 'text-primary'}`} />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Custom Tooltip ────────────────────────────────────────────────

function ChartTooltip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-background p-3 shadow-md">
      <p className="text-sm font-medium mb-1">{label}</p>
      {payload.map((entry, i) => (
        <p key={i} className="text-xs" style={{ color: entry.color }}>
          {entry.name}: {typeof entry.value === 'number' && entry.name?.includes('GB')
            ? entry.value.toFixed(2) + ' GB'
            : entry.value?.toLocaleString()}
        </p>
      ))}
    </div>
  );
}

// ─── Activity Item ─────────────────────────────────────────────────

function ActivityItem({ activity }: { activity: RecentActivity }) {
  const icons: Record<string, string> = {
    backup_completed: '🟢',
    backup_warning: '🟡',
    backup_failed: '🔴',
    new_device: '🆕',
    agent_updated: '🔄',
    nas_offline: '⚠️',
    nas_online: '✅',
  };

  return (
    <div className="flex items-start gap-3 py-3 border-b last:border-0">
      <span className="text-lg">{icons[activity.type] || '•'}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{activity.message}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{formatRelativeTime(activity.timestamp)}</p>
      </div>
    </div>
  );
}

// ─── Main Dashboard Page ───────────────────────────────────────────

export function DashboardPage() {
  const [kpis, setKpis] = useState<KpiData | null>(null);
  const [activity, setActivity] = useState<RecentActivity[]>([]);
  const [nasStatus, setNasStatus] = useState<NasStatus | null>(null);
  const [dailyUploads, setDailyUploads] = useState<ChartData[]>([]);
  const [perUserUsage, setPerUserUsage] = useState<PerUserUsage[]>([]);
  const [backupStats, setBackupStats] = useState<BackupSuccessFail[]>([]);
  const [loading, setLoading] = useState(true);
  const [backupTriggering, setBackupTriggering] = useState(false);
  const [backupTriggered, setBackupTriggered] = useState(false);
  const { isAdmin } = useAuth();

  const fetchData = useCallback(async () => {
    try {
      const [k, a, n, d, u, b] = await Promise.all([
        dashboardApi.getKpis(),
        dashboardApi.getRecentActivity(20),
        dashboardApi.getNasStatus(),
        dashboardApi.getDailyUploads(30),
        dashboardApi.getPerUserUsage(15),
        dashboardApi.getBackupSuccessFail(30),
      ]);
      setKpis(k);
      setActivity(a);
      setNasStatus(n);
      setDailyUploads(d.map(item => ({ ...item, gb: +(item.bytes / 1e9).toFixed(2) })));
      setPerUserUsage(u.map(item => ({ ...item, gb: +(item.bytes / 1e9).toFixed(2) })));
      setBackupStats(b);
    } catch (err) {
      console.error('Dashboard fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 30000); // Auto-refresh every 30s
    return () => clearInterval(interval);
  }, [fetchData]);

  const handleBackupNow = async () => {
    try {
      setBackupTriggering(true);
      setBackupTriggered(false);
      const result = await usersApi.triggerBackupAll();
      if (result.success) {
        setBackupTriggered(true);
        setTimeout(() => setBackupTriggered(false), 5000);
      }
    } catch (err) {
      console.error('Trigger backup error:', err);
    } finally {
      setBackupTriggering(false);
    }
  };

  if (loading) {
    return <div className="text-muted-foreground">Loading dashboard...</div>;
  }

  const storagePercent = kpis && kpis.totalStorageCapacity > 0
    ? (kpis.totalStorageUsed / kpis.totalStorageCapacity) * 100 : 0;

  // Projected full date
  let projectedText = 'N/A';
  if (kpis?.projectedFullDate) {
    const date = new Date(kpis.projectedFullDate);
    const years = (date.getTime() - Date.now()) / (365.25 * 24 * 60 * 60 * 1000);
    if (years > 1) projectedText = `${years.toFixed(1)} years`;
    else projectedText = `${Math.round(years * 365)} days`;
  }

  return (
    <div className="space-y-6">
      {/* NAS Offline Banner */}
      {nasStatus && !nasStatus.online && (
        <div className="rounded-lg bg-destructive/10 border border-destructive/20 p-4 flex items-center gap-3">
          <WifiOff className="h-5 w-5 text-destructive" />
          <div>
            <p className="font-medium text-destructive">NAS is offline</p>
            <p className="text-sm text-muted-foreground">Data may be outdated. Last check: {formatRelativeTime(nasStatus.lastCheck)}</p>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">Dashboard</h1>
        {isAdmin && (
          <Button
            onClick={handleBackupNow}
            disabled={backupTriggering || backupTriggered}
            size="lg"
            className="gap-2"
          >
            <Play className="h-4 w-4" />
            {backupTriggering ? 'Triggering...' : backupTriggered ? 'Backup Triggered!' : 'Backup Now'}
          </Button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-4 gap-4">
        <KpiCard
          title="Storage Used"
          value={kpis ? `${formatGb(kpis.totalStorageUsed)} / ${formatGb(kpis.totalStorageCapacity)}` : '—'}
          subtitle={`${storagePercent.toFixed(1)}% used`}
          icon={HardDrive}
          color="bg-emerald-600"
        />
        <KpiCard
          title="Active Agents"
          value={kpis ? `${kpis.activeAgents} / ${kpis.totalAgents}` : '—'}
          subtitle={`${kpis?.warningAgents || 0} warning`}
          icon={Monitor}
          color="bg-blue-600"
        />
        <KpiCard
          title="Inactive Agents"
          value={String(kpis?.inactiveAgents || 0)}
          subtitle={`${kpis?.pendingAgents || 0} pending approval`}
          icon={MonitorOff}
          color="bg-red-600"
        />
        <KpiCard
          title="Total Files"
          value={kpis?.totalFilesBackedUp?.toLocaleString() || '—'}
          subtitle="backed up"
          icon={FileCheck}
          color="bg-purple-600"
        />
      </div>

      {/* Second row */}
      <div className="grid grid-cols-4 gap-4">
        <KpiCard
          title="Growth This Week"
          value={kpis ? formatSize(kpis.growthThisWeek) : '—'}
          icon={TrendingUp}
          color="bg-amber-600"
        />
        <KpiCard
          title="NAS Status"
          value={nasStatus?.online ? 'Online' : 'Offline'}
          subtitle={nasStatus?.online ? `Last check: ${formatRelativeTime(nasStatus.lastCheck)}` : undefined}
          icon={nasStatus?.online ? Wifi : WifiOff}
          color={nasStatus?.online ? 'bg-emerald-600' : 'bg-red-600'}
        />
        <KpiCard
          title="Warning Agents"
          value={String(kpis?.warningAgents || 0)}
          subtitle="No heartbeat 1-7 days"
          icon={AlertTriangle}
          color="bg-amber-600"
        />
        <KpiCard
          title="Projected Full"
          value={projectedText}
          subtitle="Based on growth rate"
          icon={Clock}
          color="bg-slate-600"
        />
      </div>

      {/* Storage Progress Bar */}
      {kpis && kpis.totalStorageCapacity > 0 && (
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium">Total Storage</span>
              <span className="text-sm text-muted-foreground">
                {formatGb(kpis.totalStorageUsed)} / {formatGb(kpis.totalStorageCapacity)} ({storagePercent.toFixed(1)}%)
              </span>
            </div>
            <Progress
              value={kpis.totalStorageUsed}
              max={kpis.totalStorageCapacity * 1024} // convert GB to same unit
              indicatorClassName={
                storagePercent > 95 ? 'bg-red-500' :
                storagePercent > 90 ? 'bg-amber-500' :
                storagePercent > 80 ? 'bg-yellow-500' :
                'bg-primary'
              }
            />
            <div className="flex justify-between mt-2 text-xs text-muted-foreground">
              <span>{formatGb(kpis.totalStorageCapacity - kpis.totalStorageUsed)} free</span>
              <span>{formatGb(kpis.totalStorageUsed)} used</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Charts Row */}
      <div className="grid grid-cols-2 gap-6">
        {/* Daily Uploads Chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Daily Uploads (GB)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyUploads}>
                  <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="gb" name="GB uploaded" fill="hsl(222.2, 47.4%, 11.2%)" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Backup Success/Fail Chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Backup Results (Last 30 Days)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={backupStats}>
                  <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip content={<ChartTooltip />} />
                  <Bar dataKey="completed" name="Completed" stackId="a" fill="hsl(142, 71%, 45%)" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="partial" name="Partial" stackId="a" fill="hsl(45, 93%, 47%)" />
                  <Bar dataKey="failed" name="Failed" stackId="a" fill="hsl(0, 84%, 60%)" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Per-user usage + Recent Activity */}
      <div className="grid grid-cols-2 gap-6">
        {/* Per-User Usage */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Storage by User</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64 overflow-y-auto">
              {perUserUsage.length === 0 ? (
                <p className="text-sm text-muted-foreground">No data yet</p>
              ) : (
                <div className="space-y-2">
                  {perUserUsage.map((user, i) => (
                    <div key={i} className="flex items-center gap-3">
                      <span className="text-sm w-32 truncate">{user.name}</span>
                      <div className="flex-1">
                        <Progress
                          value={user.gb ?? 0}
                          max={perUserUsage[0]?.gb ?? 1}
                          className="h-3"
                        />
                      </div>
                      <span className="text-xs text-muted-foreground w-20 text-right">
{(user.gb ?? 0).toFixed(2)} GB
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Recent Activity */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="max-h-64 overflow-y-auto">
              {activity.length === 0 ? (
                <p className="text-sm text-muted-foreground">No recent activity</p>
              ) : (
                activity.map((a) => <ActivityItem key={a.id} activity={a} />)
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
