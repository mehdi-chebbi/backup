import React, { useState, useEffect, useCallback } from 'react';
import { settingsApi, type Settings, type DashboardUser } from '@/lib/api';
import { useAuth } from '@/contexts/auth';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Settings as SettingsIcon, Wifi, Save, Plus, Trash2, Shield, Eye,
  CheckCircle, XCircle, Clock, Mail, FolderOpen, Calendar,
} from 'lucide-react';

export function SettingsPage() {
  const { isAdmin } = useAuth();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [dashboardUsers, setDashboardUsers] = useState<DashboardUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [activeTab, setActiveTab] = useState('nas');

  // NAS config
  const [nasUrl, setNasUrl] = useState('');
  const [nasUser, setNasUser] = useState('');
  const [nasPassword, setNasPassword] = useState('');
  const [nasSyncInterval, setNasSyncInterval] = useState(30);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // Backup defaults
  const [defaultFolders, setDefaultFolders] = useState<string[]>([]);
  const [scheduleGroups, setScheduleGroups] = useState<string[]>([]);

  // Heartbeat thresholds
  const [warningDays, setWarningDays] = useState(1);
  const [inactiveDays, setInactiveDays] = useState(7);

  // Email notifications
  const [emailRecipients, setEmailRecipients] = useState<string[]>([]);
  const [emailTriggers, setEmailTriggers] = useState({
    nas_offline: true,
    storage_80: true,
    storage_90: true,
    storage_95: true,
    agent_offline: true,
    backup_failed: true,
    new_device: true,
  });
  const [newEmail, setNewEmail] = useState('');
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [testEmailResult, setTestEmailResult] = useState<{ success: boolean; message: string } | null>(null);

  // Dashboard users
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState('auditor');
  const [addingUser, setAddingUser] = useState(false);
  const [changePasswordId, setChangePasswordId] = useState<number | null>(null);
  const [changePasswordValue, setChangePasswordValue] = useState('');

  const fetchData = useCallback(async () => {
    try {
      const [s, u] = await Promise.all([
        settingsApi.get(),
        settingsApi.getDashboardUsers(),
      ]);
      setSettings(s);
      setDashboardUsers(u);

      // Populate form fields
      setNasUrl(s.nas_url);
      setNasUser(s.nas_dashboard_user);
      setNasPassword(''); // Don't populate password
      setNasSyncInterval(s.nas_sync_interval_min);
      setDefaultFolders(s.default_backup_folders || []);
      setScheduleGroups(s.schedule_groups || []);
      setWarningDays(s.heartbeat_warning_days);
      setInactiveDays(s.heartbeat_inactive_days);
      setEmailRecipients(s.email_recipients || []);
      setEmailTriggers(s.email_triggers || { nas_offline: true, storage_80: true, storage_90: true, storage_95: true, agent_offline: true, backup_failed: true, new_device: true });
      setEmailConfigured(s.email_configured || false);
    } catch (err) {
      console.error('Settings fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleSave = async (section: string) => {
    setSaving(true);
    setSaveMessage('');
    try {
      const data: Partial<Settings> = {};

      if (section === 'nas') {
        data.nas_url = nasUrl;
        data.nas_dashboard_user = nasUser;
        data.nas_sync_interval_min = nasSyncInterval;
        if (nasPassword) data.nas_dashboard_password = nasPassword;
      } else if (section === 'defaults') {
        data.default_backup_folders = defaultFolders;
        data.schedule_groups = scheduleGroups;
      } else if (section === 'thresholds') {
        data.heartbeat_warning_days = warningDays;
        data.heartbeat_inactive_days = inactiveDays;
      } else if (section === 'email') {
        data.email_recipients = emailRecipients;
        data.email_triggers = emailTriggers;
      }

      await settingsApi.update(data);
      setSaveMessage('Settings saved successfully');
      setTimeout(() => setSaveMessage(''), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save';
      setSaveMessage(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    setTestResult(null);
    try {
      const result = await settingsApi.testConnection(
        nasUrl || undefined,
        nasUser || undefined,
        nasPassword || undefined,
      );
      setTestResult(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Test failed';
      setTestResult({ success: false, message: msg });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleTestEmail = async () => {
    setTestingEmail(true);
    setTestEmailResult(null);
    try {
      const result = await settingsApi.testEmail();
      setTestEmailResult(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Test failed';
      setTestEmailResult({ success: false, message: msg });
    } finally {
      setTestingEmail(false);
    }
  };

  const handleAddEmail = () => {
    if (newEmail && !emailRecipients.includes(newEmail)) {
      setEmailRecipients([...emailRecipients, newEmail]);
      setNewEmail('');
    }
  };

  const handleRemoveEmail = (email: string) => {
    setEmailRecipients(emailRecipients.filter(e => e !== email));
  };

  const handleAddDashboardUser = async () => {
    if (!newUsername || !newPassword) return;
    setAddingUser(true);
    try {
      await settingsApi.addDashboardUser(newUsername, newPassword, newRole);
      setNewUsername('');
      setNewPassword('');
      setNewRole('auditor');
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add user';
      alert(msg);
    } finally {
      setAddingUser(false);
    }
  };

  const handleDeleteDashboardUser = async (id: number) => {
    if (!confirm('Delete this user?')) return;
    try {
      await settingsApi.deleteDashboardUser(id);
      await fetchData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete user';
      alert(msg);
    }
  };

  const handleChangePassword = async (id: number) => {
    if (!changePasswordValue || changePasswordValue.length < 6) return;
    try {
      await settingsApi.updateDashboardUserPassword(id, changePasswordValue);
      setChangePasswordId(null);
      setChangePasswordValue('');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to change password';
      alert(msg);
    }
  };

  const toggleDefaultFolder = (folder: string) => {
    if (defaultFolders.includes(folder)) {
      setDefaultFolders(defaultFolders.filter(f => f !== folder));
    } else {
      setDefaultFolders([...defaultFolders, folder]);
    }
  };

  const updateScheduleGroup = (index: number, value: string) => {
    const updated = [...scheduleGroups];
    updated[index] = value;
    setScheduleGroups(updated);
  };

  const addScheduleGroup = () => {
    setScheduleGroups([...scheduleGroups, '']);
  };

  const removeScheduleGroup = (index: number) => {
    setScheduleGroups(scheduleGroups.filter((_, i) => i !== index));
  };

  if (loading) {
    return <div className="text-muted-foreground">Loading settings...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">Settings</h1>
        {saveMessage && (
          <div className={`text-sm px-3 py-1.5 rounded-md ${
            saveMessage.includes('success') ? 'bg-emerald-50 text-emerald-700' : 'bg-destructive/10 text-destructive'
          }`}>
            {saveMessage}
          </div>
        )}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="nas">NAS Configuration</TabsTrigger>
          <TabsTrigger value="defaults">Backup Defaults</TabsTrigger>
          <TabsTrigger value="thresholds">Heartbeat & Schedule</TabsTrigger>
          <TabsTrigger value="email">Email Notifications</TabsTrigger>
          <TabsTrigger value="users">Dashboard Users</TabsTrigger>
        </TabsList>

        {/* ─── NAS Configuration ─────────────────────────────────── */}
        <TabsContent value="nas">
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Wifi className="h-4 w-4" />
                NAS Configuration
              </CardTitle>
              <CardDescription>
                Dashboard uses this account to read storage data from the NAS.
                All agents use the same NAS account.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="nas-url">NAS URL</Label>
                <Input
                  id="nas-url"
                  value={nasUrl}
                  onChange={(e) => setNasUrl(e.target.value)}
                  placeholder="http://10.1.60.200:8080"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="nas-user">Dashboard NAS Account</Label>
                <Input
                  id="nas-user"
                  value={nasUser}
                  onChange={(e) => setNasUser(e.target.value)}
                  placeholder="backup-dashboard"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="nas-password">NAS Password</Label>
                <Input
                  id="nas-password"
                  type="password"
                  value={nasPassword}
                  onChange={(e) => setNasPassword(e.target.value)}
                  placeholder="Leave blank to keep current"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sync-interval">NAS Sync Interval (minutes)</Label>
                <Input
                  id="sync-interval"
                  type="number"
                  value={nasSyncInterval}
                  onChange={(e) => setNasSyncInterval(parseInt(e.target.value) || 30)}
                  min={5}
                />
              </div>

              {testResult && (
                <div className={`rounded-md p-3 text-sm flex items-center gap-2 ${
                  testResult.success
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-destructive/10 text-destructive'
                }`}>
                  {testResult.success ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {testResult.message}
                </div>
              )}

              <div className="flex gap-2">
                <Button onClick={() => handleSave('nas')} disabled={saving}>
                  <Save className="mr-2 h-4 w-4" />
                  {saving ? 'Saving...' : 'Save'}
                </Button>
                <Button variant="outline" onClick={handleTestConnection} disabled={testingConnection}>
                  <Wifi className="mr-2 h-4 w-4" />
                  {testingConnection ? 'Testing...' : 'Test Connection'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ─── Backup Defaults ────────────────────────────────────── */}
        <TabsContent value="defaults">
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <FolderOpen className="h-4 w-4" />
                Default Backup Folders
              </CardTitle>
              <CardDescription>
                These folders are pre-ticked when a new agent is pending approval.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {['Documents', 'Desktop', 'Downloads', 'Pictures'].map((folder) => (
                <label key={folder} className="flex items-center gap-3 cursor-pointer">
                  <Checkbox
                    checked={defaultFolders.includes(folder)}
                    onCheckedChange={() => toggleDefaultFolder(folder)}
                  />
                  <span className="text-sm">{folder}</span>
                </label>
              ))}

              <Button onClick={() => handleSave('defaults')} disabled={saving}>
                <Save className="mr-2 h-4 w-4" />
                {saving ? 'Saving...' : 'Save'}
              </Button>
            </CardContent>
          </Card>

          <Card className="max-w-lg mt-6">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                Schedule Groups
              </CardTitle>
              <CardDescription>
                Agents are assigned round-robin to these groups on approval.
                Each group backs up twice daily — morning and afternoon.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {scheduleGroups.map((time, i) => {
                const parts = time.split(',');
                const morning = parts[0]?.trim() || '';
                const afternoon = parts[1]?.trim() || '';
                return (
                  <div key={i} className="flex items-center gap-3">
                    <span className="text-sm text-muted-foreground w-24">Group {i + 1}:</span>
                    <div className="flex items-center gap-2">
                      <Input
                        type="time"
                        value={morning}
                        onChange={(e) => {
                          const val = afternoon ? `${e.target.value},${afternoon}` : e.target.value;
                          updateScheduleGroup(i, val);
                        }}
                        className="h-9 w-32"
                      />
                      <span className="text-xs text-muted-foreground">+</span>
                      <Input
                        type="time"
                        value={afternoon}
                        onChange={(e) => {
                          const val = morning ? `${morning},${e.target.value}` : e.target.value;
                          updateScheduleGroup(i, val);
                        }}
                        className="h-9 w-32"
                      />
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => removeScheduleGroup(i)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                );
              })}
              <Button variant="outline" size="sm" onClick={addScheduleGroup}>
                <Plus className="mr-1 h-3 w-3" />
                Add Group
              </Button>

              <div className="pt-2">
                <Button onClick={() => handleSave('defaults')} disabled={saving}>
                  <Save className="mr-2 h-4 w-4" />
                  {saving ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ─── Heartbeat Thresholds ───────────────────────────────── */}
        <TabsContent value="thresholds">
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Clock className="h-4 w-4" />
                Heartbeat Thresholds
              </CardTitle>
              <CardDescription>
                Agent status is automatically determined by heartbeat timing.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="warning-days">Warning status after</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="warning-days"
                    type="number"
                    value={warningDays}
                    onChange={(e) => setWarningDays(parseInt(e.target.value) || 1)}
                    min={1}
                    className="w-24"
                  />
                  <span className="text-sm text-muted-foreground">day(s) without heartbeat</span>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="inactive-days">Inactive status after</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="inactive-days"
                    type="number"
                    value={inactiveDays}
                    onChange={(e) => setInactiveDays(parseInt(e.target.value) || 7)}
                    min={1}
                    className="w-24"
                  />
                  <span className="text-sm text-muted-foreground">day(s) without heartbeat</span>
                </div>
              </div>

              <div className="rounded-md bg-muted p-4 text-sm space-y-1">
                <p>🟢 <strong>Active</strong> — heartbeat within {warningDays} day(s)</p>
                <p>🟡 <strong>Warning</strong> — no heartbeat for {warningDays}–{inactiveDays} day(s)</p>
                <p>🔴 <strong>Inactive</strong> — no heartbeat for {inactiveDays}+ day(s)</p>
              </div>

              <Button onClick={() => handleSave('thresholds')} disabled={saving}>
                <Save className="mr-2 h-4 w-4" />
                {saving ? 'Saving...' : 'Save'}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ─── Email Notifications ────────────────────────────────── */}
        <TabsContent value="email">
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Mail className="h-4 w-4" />
                Email Notifications
                {emailConfigured ? (
                  <Badge variant="default" className="bg-green-600 text-xs">OAuth2 Configured</Badge>
                ) : (
                  <Badge variant="destructive" className="text-xs">Not Configured</Badge>
                )}
              </CardTitle>
              <CardDescription>
                Email alerts via Outlook OAuth2 (Microsoft Graph API).
                {!emailConfigured && ' Set EMAIL_CLIENT_ID, EMAIL_CLIENT_SECRET, EMAIL_TENANT_ID, and EMAIL_SENDER in your environment to enable.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!emailConfigured && (
                <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
                  <strong>OAuth2 not configured.</strong> Add the following environment variables to your docker-compose.yml or .env file:
                  <ul className="mt-1 ml-4 list-disc text-xs space-y-0.5">
                    <li><code>EMAIL_CLIENT_ID</code> — Azure AD App Client ID</li>
                    <li><code>EMAIL_CLIENT_SECRET</code> — Azure AD App Client Secret</li>
                    <li><code>EMAIL_TENANT_ID</code> — Azure AD Tenant ID</li>
                    <li><code>EMAIL_SENDER</code> — Microsoft 365 email address to send from</li>
                  </ul>
                </div>
              )}

              <div className="space-y-2">
                <Label>Recipient Emails</Label>
                {emailRecipients.map((email) => (
                  <div key={email} className="flex items-center gap-2">
                    <span className="text-sm flex-1">{email}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemoveEmail(email)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
                <div className="flex gap-2">
                  <Input
                    placeholder="email@example.com"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="flex-1"
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddEmail())}
                  />
                  <Button variant="outline" size="sm" onClick={handleAddEmail}>
                    <Plus className="h-3 w-3" />
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Triggers</Label>
                {[
                  { key: 'nas_offline' as const, label: 'NAS offline (unreachable)' },
                  { key: 'storage_80' as const, label: 'NAS storage above 80%' },
                  { key: 'storage_90' as const, label: 'NAS storage above 90%' },
                  { key: 'storage_95' as const, label: 'NAS storage above 95%' },
                  { key: 'agent_offline' as const, label: 'Agent offline (no heartbeat)' },
                  { key: 'backup_failed' as const, label: 'Backup failed' },
                  { key: 'new_device' as const, label: 'New device pending approval' },
                ].map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-3 cursor-pointer">
                    <Checkbox
                      checked={emailTriggers[key]}
                      onCheckedChange={(checked: boolean) =>
                        setEmailTriggers({ ...emailTriggers, [key]: checked })
                      }
                    />
                    <span className="text-sm">{label}</span>
                  </label>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <Button onClick={() => handleSave('email')} disabled={saving}>
                  <Save className="mr-2 h-4 w-4" />
                  {saving ? 'Saving...' : 'Save'}
                </Button>
                {emailConfigured && (
                  <Button variant="outline" onClick={handleTestEmail} disabled={testingEmail || emailRecipients.length === 0}>
                    {testingEmail ? 'Sending...' : 'Send Test Email'}
                  </Button>
                )}
              </div>
              {testEmailResult && (
                <p className={`text-sm ${testEmailResult.success ? 'text-green-600' : 'text-destructive'}`}>
                  {testEmailResult.message}
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ─── Dashboard Users ────────────────────────────────────── */}
        <TabsContent value="users">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Shield className="h-4 w-4" />
                Dashboard Users
              </CardTitle>
              <CardDescription>
                Manage who can access the dashboard. Admins have full control, auditors have read-only access.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Username</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dashboardUsers.map((user) => (
                    <TableRow key={user.id}>
                      <TableCell className="font-medium">{user.username}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          {user.role === 'admin' ? (
                            <Shield className="h-3 w-3 text-primary" />
                          ) : (
                            <Eye className="h-3 w-3 text-muted-foreground" />
                          )}
                          <span className="capitalize">{user.role}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {new Date(user.created_at).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          {changePasswordId === user.id ? (
                            <div className="flex items-center gap-1">
                              <Input
                                type="password"
                                placeholder="New password"
                                value={changePasswordValue}
                                onChange={(e) => setChangePasswordValue(e.target.value)}
                                className="h-8 w-36"
                                min={6}
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleChangePassword(user.id)}
                                disabled={changePasswordValue.length < 6}
                              >
                                Save
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setChangePasswordId(null);
                                  setChangePasswordValue('');
                                }}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setChangePasswordId(user.id)}
                            >
                              Change Password
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDeleteDashboardUser(user.id)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              {/* Add new user */}
              <div className="mt-6 border-t pt-6">
                <h3 className="text-sm font-medium mb-3">Add New User</h3>
                <div className="flex items-end gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Username</Label>
                    <Input
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      placeholder="username"
                      className="h-9 w-40"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Password</Label>
                    <Input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="••••••••"
                      className="h-9 w-40"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Role</Label>
                    <Select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value)}
                      className="h-9 w-32"
                    >
                      <option value="admin">Admin</option>
                      <option value="auditor">Auditor</option>
                    </Select>
                  </div>
                  <Button
                    size="sm"
                    onClick={handleAddDashboardUser}
                    disabled={!newUsername || !newPassword || newPassword.length < 6 || addingUser}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    {addingUser ? 'Adding...' : 'Add'}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
