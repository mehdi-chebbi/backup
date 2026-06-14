import React, { useState, useEffect, useCallback } from 'react';
import { updatesApi, formatRelativeTime, formatDateTime, type AgentUpdate, type UpdateStatus } from '@/lib/api';
import { useAuth } from '@/contexts/auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Upload, Send, CheckCircle, Download, AlertTriangle, Trash2,
  Package, Clock, RefreshCw, Monitor, Apple,
} from 'lucide-react';

type OsTab = 'windows' | 'macos';

// Check if an update has binaries for a given OS
function hasBinaryForOs(update: AgentUpdate, os: OsTab): boolean {
  if (os === 'windows') return !!update.windows_binary;
  return !!update.macos_binary || !!update.macos_arm_binary;
}

export function UpdatesPage() {
  const { isAdmin } = useAuth();
  const [updates, setUpdates] = useState<AgentUpdate[]>([]);
  const [latest, setLatest] = useState<AgentUpdate | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedUpdate, setSelectedUpdate] = useState<number | null>(null);
  const [statuses, setStatuses] = useState<UpdateStatus[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadSuccess, setUploadSuccess] = useState('');
  const [activeTab, setActiveTab] = useState('deploy');
  const [osTab, setOsTab] = useState<OsTab>('windows');

  // Upload form
  const [version, setVersion] = useState('');
  const [windowsFile, setWindowsFile] = useState<File | null>(null);
  const [macosFile, setMacosFile] = useState<File | null>(null);
  const [macosArmFile, setMacosArmFile] = useState<File | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [list, lat] = await Promise.all([
        updatesApi.list(),
        updatesApi.getLatest(),
      ]);
      setUpdates(list);
      setLatest(lat);
    } catch (err) {
      console.error('Updates fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const fetchStatuses = useCallback(async (updateId: number, os?: OsTab) => {
    try {
      const data = await updatesApi.getStatus(updateId, os);
      setStatuses(data);
    } catch (err) {
      console.error('Status fetch error:', err);
    }
  }, []);

  useEffect(() => {
    if (selectedUpdate) {
      fetchStatuses(selectedUpdate, osTab);
    }
  }, [selectedUpdate, osTab, fetchStatuses]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!version) {
      setUploadError('Version is required');
      return;
    }

    setUploading(true);
    setUploadError('');
    setUploadSuccess('');

    try {
      const formData = new FormData();
      formData.append('version', version);
      if (windowsFile) formData.append('windows_binary', windowsFile);
      if (macosFile) formData.append('macos_binary', macosFile);
      if (macosArmFile) formData.append('macos_arm_binary', macosArmFile);

      await updatesApi.upload(formData);
      setUploadSuccess(`Version ${version} uploaded successfully`);
      setVersion('');
      setWindowsFile(null);
      setMacosFile(null);
      setMacosArmFile(null);
      await fetchData();
      setActiveTab('deploy');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setUploadError(msg);
    } finally {
      setUploading(false);
    }
  };

  const handlePushAll = async (id: number) => {
    setPushing(true);
    try {
      await updatesApi.pushAll(id, osTab);
      await fetchStatuses(id, osTab);
      await fetchData();
    } catch (err) {
      console.error('Push error:', err);
    } finally {
      setPushing(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('Delete this update? This cannot be undone.')) return;
    try {
      await updatesApi.delete(id);
      if (selectedUpdate === id) {
        setSelectedUpdate(null);
        setStatuses([]);
      }
      await fetchData();
    } catch (err) {
      console.error('Delete error:', err);
    }
  };

  if (loading) {
    return <div className="text-muted-foreground">Loading updates...</div>;
  }

  // Filter updates for current OS tab
  const filteredUpdates = updates.filter(u => hasBinaryForOs(u, osTab));
  const selectedUpdateData = updates.find(u => u.id === selectedUpdate);

  // When switching OS tab, deselect if selected update doesn't have binary for new OS
  const handleOsTabChange = (newOs: string) => {
    const os = newOs as OsTab;
    setOsTab(os);
    if (selectedUpdate) {
      const sel = updates.find(u => u.id === selectedUpdate);
      if (sel && !hasBinaryForOs(sel, os)) {
        setSelectedUpdate(null);
        setStatuses([]);
      }
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">Updates</h1>

      {/* Current version info */}
      <Card>
        <CardContent className="p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">Current Agent Version</p>
              <p className="text-2xl font-bold">{latest?.version || 'No versions uploaded'}</p>
              {latest?.released_at && (
                <p className="text-sm text-muted-foreground">Released {formatRelativeTime(latest.released_at)}</p>
              )}
            </div>
            <Package className="h-12 w-12 text-muted-foreground/30" />
          </div>
        </CardContent>
      </Card>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="deploy">Deployment Status</TabsTrigger>
          {isAdmin && <TabsTrigger value="upload">Upload New Version</TabsTrigger>}
        </TabsList>

        {/* Deployment Status Tab */}
        <TabsContent value="deploy">
          {/* OS sub-tabs */}
          <div className="mb-4">
            <div className="inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground">
              <button
                onClick={() => handleOsTabChange('windows')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                  osTab === 'windows'
                    ? 'bg-background text-foreground shadow'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                Windows
              </button>
              <button
                onClick={() => handleOsTabChange('macos')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                  osTab === 'macos'
                    ? 'bg-background text-foreground shadow'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Apple className="h-3.5 w-3.5" />
                macOS
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-6">
            {/* Updates list */}
            <div className="col-span-1 space-y-3">
              <h3 className="text-sm font-medium text-muted-foreground">
                {osTab === 'windows' ? 'Windows' : 'macOS'} Versions
              </h3>
              {filteredUpdates.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No {osTab === 'windows' ? 'Windows' : 'macOS'} versions uploaded yet
                </p>
              ) : (
                filteredUpdates.map((update) => {
                  const updated = update.updated_count || 0;
                  const downloading = update.downloading_count || 0;
                  const pending = update.pending_count || 0;
                  const failed = update.failed_count || 0;
                  const total = updated + downloading + pending + failed;

                  return (
                    <Card
                      key={update.id}
                      className={`cursor-pointer transition-colors ${
                        selectedUpdate === update.id ? 'ring-2 ring-primary' : ''
                      }`}
                      onClick={() => setSelectedUpdate(update.id)}
                    >
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-medium">v{update.version}</span>
                          <div className="flex items-center gap-1.5">
                            {osTab === 'windows' && update.windows_binary && (
                              <Badge variant="outline" className="text-xs gap-1">
                                <Monitor className="h-2.5 w-2.5" /> Win
                              </Badge>
                            )}
                            {osTab === 'macos' && update.macos_binary && (
                              <Badge variant="outline" className="text-xs gap-1">
                                Intel
                              </Badge>
                            )}
                            {osTab === 'macos' && update.macos_arm_binary && (
                              <Badge variant="outline" className="text-xs gap-1">
                                ARM
                              </Badge>
                            )}
                            {update.pushed_at ? (
                              <Badge variant="success">Pushed</Badge>
                            ) : (
                              <Badge variant="secondary">Draft</Badge>
                            )}
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground mb-2">
                          Released {formatRelativeTime(update.released_at)}
                        </p>
                        {total > 0 && (
                          <div className="space-y-1">
                            <div className="flex gap-3 text-xs">
                              <span className="text-emerald-600">✅ {updated}</span>
                              <span className="text-blue-600">⏳ {downloading}</span>
                              <span className="text-amber-600">⚠️ {failed}</span>
                            </div>
                            <Progress
                              value={updated}
                              max={total || 1}
                              className="h-1.5"
                              indicatorClassName="bg-emerald-500"
                            />
                          </div>
                        )}
                        {isAdmin && (
                          <div className="mt-2 flex gap-1" onClick={(e) => e.stopPropagation()}>
                            {!update.pushed_at && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handlePushAll(update.id)}
                                disabled={pushing}
                              >
                                <Send className="mr-1 h-3 w-3" />
                                Push to {osTab === 'windows' ? 'Windows' : 'Mac'}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDelete(update.id)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </div>

            {/* Per-agent status */}
            <div className="col-span-2">
              {selectedUpdate ? (
                <Card>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-base">
                        v{selectedUpdateData?.version} — {osTab === 'windows' ? 'Windows' : 'macOS'} Agent Status
                      </CardTitle>
                      {isAdmin && selectedUpdateData?.pushed_at && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handlePushAll(selectedUpdate)}
                          disabled={pushing}
                        >
                          <RefreshCw className="mr-1 h-3 w-3" />
                          Re-push to {osTab === 'windows' ? 'Windows' : 'Mac'}
                        </Button>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Agent</TableHead>
                          <TableHead>OS</TableHead>
                          <TableHead>Current Version</TableHead>
                          <TableHead>Update Status</TableHead>
                          <TableHead>Last Attempt</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {statuses.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                              No {osTab === 'windows' ? 'Windows' : 'macOS'} agents targeted yet
                            </TableCell>
                          </TableRow>
                        ) : (
                          statuses.map((status, i) => (
                            <TableRow key={i}>
                              <TableCell className="font-medium">
                                {status.display_name || status.hostname}
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-1">
                                  {status.os === 'windows' ? (
                                    <Monitor className="h-3.5 w-3.5 text-muted-foreground" />
                                  ) : (
                                    <Apple className="h-3.5 w-3.5 text-muted-foreground" />
                                  )}
                                  <span className="text-sm">{status.os || '—'}</span>
                                </div>
                              </TableCell>
                              <TableCell>v{status.agent_version}</TableCell>
                              <TableCell>
                                <StatusBadge status={status.status} />
                              </TableCell>
                              <TableCell className="text-sm text-muted-foreground">
                                {status.error_message || formatRelativeTime(status.attempted_at)}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardContent className="p-12 text-center text-muted-foreground">
                    <Package className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p>Select a version to see {osTab === 'windows' ? 'Windows' : 'macOS'} agent status</p>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </TabsContent>

        {/* Upload New Version Tab */}
        {isAdmin && (
          <TabsContent value="upload">
            <Card className="max-w-lg">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Upload className="h-4 w-4" />
                  Upload New Agent Version
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleUpload} className="space-y-4">
                  {uploadError && (
                    <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                      {uploadError}
                    </div>
                  )}
                  {uploadSuccess && (
                    <div className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-700">
                      {uploadSuccess}
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label htmlFor="version">Version</Label>
                    <Input
                      id="version"
                      placeholder="1.3.0"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      required
                    />
                  </div>

                  <div className="space-y-2">
                    <Label className="flex items-center gap-1.5">
                      <Monitor className="h-3.5 w-3.5" />
                      Windows Binary
                    </Label>
                    <Input
                      type="file"
                      accept=".exe"
                      onChange={(e) => setWindowsFile(e.target.files?.[0] || null)}
                    />
                    {windowsFile && (
                      <p className="text-xs text-muted-foreground">{windowsFile.name} ({(windowsFile.size / 1e6).toFixed(1)} MB)</p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label className="flex items-center gap-1.5">
                      <Apple className="h-3.5 w-3.5" />
                      macOS Binary (Intel)
                    </Label>
                    <Input
                      type="file"
                      onChange={(e) => setMacosFile(e.target.files?.[0] || null)}
                    />
                    {macosFile && (
                      <p className="text-xs text-muted-foreground">{macosFile.name} ({(macosFile.size / 1e6).toFixed(1)} MB)</p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label className="flex items-center gap-1.5">
                      <Apple className="h-3.5 w-3.5" />
                      macOS Binary (ARM / Apple Silicon)
                    </Label>
                    <Input
                      type="file"
                      onChange={(e) => setMacosArmFile(e.target.files?.[0] || null)}
                    />
                    {macosArmFile && (
                      <p className="text-xs text-muted-foreground">{macosArmFile.name} ({(macosArmFile.size / 1e6).toFixed(1)} MB)</p>
                    )}
                  </div>

                  <Button type="submit" disabled={uploading || (!windowsFile && !macosFile && !macosArmFile)}>
                    {uploading ? (
                      'Uploading...'
                    ) : (
                      <>
                        <Upload className="mr-2 h-4 w-4" />
                        Upload Version
                      </>
                    )}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

// ─── Status Badge ──────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const configs: Record<string, { variant: 'success' | 'warning' | 'destructive' | 'secondary'; label: string; icon?: React.ReactNode }> = {
    updated: { variant: 'success', label: 'Updated', icon: <CheckCircle className="h-3 w-3" /> },
    downloading: { variant: 'warning', label: 'Downloading', icon: <Download className="h-3 w-3" /> },
    pending: { variant: 'secondary', label: 'Pending', icon: <Clock className="h-3 w-3" /> },
    failed: { variant: 'destructive', label: 'Failed', icon: <AlertTriangle className="h-3 w-3" /> },
  };
  const config = configs[status] || { variant: 'secondary' as const, label: status };
  return <Badge variant={config.variant}>{config.label}</Badge>;
}
