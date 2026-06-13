import { useState, useEffect, useCallback } from 'react';
import { dnsApi, DnsRecord, DnsCommandStatus } from '@/lib/api';
import { formatRelativeTime } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Globe,
  Plus,
  Pencil,
  Trash2,
  CheckCircle2,
  Clock,
  XCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

export function DnsPage() {
  const [records, setRecords] = useState<DnsRecord[]>([]);
  const [commands, setCommands] = useState<DnsCommandStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [editRecord, setEditRecord] = useState<DnsRecord | null>(null);
  const [deleteRecord, setDeleteRecord] = useState<DnsRecord | null>(null);
  const [formHostname, setFormHostname] = useState('');
  const [formIp, setFormIp] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showCommands, setShowCommands] = useState(false);

  const fetchRecords = useCallback(async () => {
    try {
      const data = await dnsApi.listRecords();
      setRecords(data);
    } catch (err) {
      console.error('Failed to fetch DNS records:', err);
    }
  }, []);

  const fetchCommands = useCallback(async () => {
    try {
      const data = await dnsApi.getStatus();
      setCommands(data);
    } catch (err) {
      console.error('Failed to fetch DNS commands:', err);
    }
  }, []);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      await Promise.all([fetchRecords(), fetchCommands()]);
      setLoading(false);
    };
    load();
    const interval = setInterval(fetchRecords, 30000);
    return () => clearInterval(interval);
  }, [fetchRecords, fetchCommands]);

  const handleAdd = () => {
    setFormHostname('');
    setFormIp('');
    setFormError('');
    setEditRecord(null);
    setShowAddDialog(true);
  };

  const handleEdit = (record: DnsRecord) => {
    setFormHostname(record.hostname);
    setFormIp(record.ip_address);
    setFormError('');
    setEditRecord(record);
    setShowAddDialog(true);
  };

  const handleSubmit = async () => {
    setFormError('');
    if (!formHostname.trim() || !formIp.trim()) {
      setFormError('Hostname and IP address are required');
      return;
    }

    setSubmitting(true);
    try {
      if (editRecord) {
        await dnsApi.updateRecord(editRecord.id, {
          hostname: formHostname.trim(),
          ip_address: formIp.trim(),
        });
      } else {
        await dnsApi.createRecord(formHostname.trim(), formIp.trim());
      }
      setShowAddDialog(false);
      await fetchRecords();
      await fetchCommands();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteRecord) return;
    try {
      await dnsApi.deleteRecord(deleteRecord.id);
      setDeleteRecord(null);
      await fetchRecords();
      await fetchCommands();
    } catch (err) {
      console.error('Failed to delete DNS record:', err);
    }
  };

  const getStatusBadge = (record: DnsRecord) => {
    if (record.failed_count > 0) {
      return (
        <div className="flex items-center gap-1.5">
          <Badge variant="destructive" className="gap-1">
            <XCircle className="h-3 w-3" />
            {record.failed_count} failed
          </Badge>
          {record.applied_count > 0 && (
            <Badge variant="default" className="gap-1 bg-green-600">
              <CheckCircle2 className="h-3 w-3" />
              {record.applied_count} applied
            </Badge>
          )}
          {record.pending_count > 0 && (
            <Badge variant="secondary" className="gap-1">
              <Clock className="h-3 w-3" />
              {record.pending_count} pending
            </Badge>
          )}
        </div>
      );
    }

    if (record.pending_count > 0) {
      return (
        <div className="flex items-center gap-1.5">
          <Badge variant="secondary" className="gap-1">
            <Clock className="h-3 w-3" />
            {record.pending_count} pending
          </Badge>
          {record.applied_count > 0 && (
            <Badge variant="default" className="gap-1 bg-green-600">
              <CheckCircle2 className="h-3 w-3" />
              {record.applied_count} applied
            </Badge>
          )}
        </div>
      );
    }

    if (record.applied_count > 0) {
      return (
        <Badge variant="default" className="gap-1 bg-green-600">
          <CheckCircle2 className="h-3 w-3" />
          Applied on all agents
        </Badge>
      );
    }

    return <Badge variant="outline">No agents</Badge>;
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="text-muted-foreground">Loading DNS records...</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">DNS Records</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Manage internal DNS entries pushed to all agent PCs via hosts file
          </p>
        </div>
        <Button onClick={handleAdd} className="gap-2">
          <Plus className="h-4 w-4" />
          Add Record
        </Button>
      </div>

      {/* Records Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5" />
            Hostnames
          </CardTitle>
        </CardHeader>
        <CardContent>
          {records.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
              <Globe className="h-12 w-12 mb-4 opacity-50" />
              <p className="text-lg font-medium">No DNS records yet</p>
              <p className="text-sm mt-1">Add a record to make internal apps accessible by hostname</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="pb-3 text-left font-medium text-muted-foreground">Hostname</th>
                    <th className="pb-3 text-left font-medium text-muted-foreground">IP Address</th>
                    <th className="pb-3 text-left font-medium text-muted-foreground">Status</th>
                    <th className="pb-3 text-left font-medium text-muted-foreground">Created</th>
                    <th className="pb-3 text-right font-medium text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => (
                    <tr key={record.id} className="border-b last:border-0">
                      <td className="py-3 font-mono font-medium">{record.hostname}</td>
                      <td className="py-3 font-mono text-muted-foreground">{record.ip_address}</td>
                      <td className="py-3">{getStatusBadge(record)}</td>
                      <td className="py-3 text-muted-foreground">{formatRelativeTime(record.created_at)}</td>
                      <td className="py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleEdit(record)}
                            className="h-8 w-8 p-0"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeleteRecord(record)}
                            className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Command Status Section */}
      <Card>
        <CardHeader
          className="cursor-pointer"
          onClick={() => {
            setShowCommands(!showCommands);
            if (!showCommands) fetchCommands();
          }}
        >
          <CardTitle className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5" />
              Deployment Status
            </span>
            {showCommands ? (
              <ChevronUp className="h-5 w-5" />
            ) : (
              <ChevronDown className="h-5 w-5" />
            )}
          </CardTitle>
        </CardHeader>
        {showCommands && (
          <CardContent>
            {commands.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No deployment activity yet
              </p>
            ) : (
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-card">
                    <tr className="border-b">
                      <th className="pb-3 text-left font-medium text-muted-foreground">Agent</th>
                      <th className="pb-3 text-left font-medium text-muted-foreground">Action</th>
                      <th className="pb-3 text-left font-medium text-muted-foreground">Hostname</th>
                      <th className="pb-3 text-left font-medium text-muted-foreground">IP</th>
                      <th className="pb-3 text-left font-medium text-muted-foreground">Status</th>
                      <th className="pb-3 text-left font-medium text-muted-foreground">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {commands.map((cmd) => (
                      <tr key={cmd.id} className="border-b last:border-0">
                        <td className="py-2">
                          <div className="font-medium">{cmd.display_name || cmd.agent_hostname}</div>
                        </td>
                        <td className="py-2">
                          <Badge variant={cmd.action === 'add' ? 'default' : 'destructive'} className="text-xs">
                            {cmd.action}
                          </Badge>
                        </td>
                        <td className="py-2 font-mono">{cmd.hostname}</td>
                        <td className="py-2 font-mono text-muted-foreground">{cmd.ip_address}</td>
                        <td className="py-2">
                          {cmd.status === 'applied' && (
                            <Badge variant="default" className="gap-1 bg-green-600 text-xs">
                              <CheckCircle2 className="h-3 w-3" />
                              Applied
                            </Badge>
                          )}
                          {cmd.status === 'pending' && (
                            <Badge variant="secondary" className="gap-1 text-xs">
                              <Clock className="h-3 w-3" />
                              Pending
                            </Badge>
                          )}
                          {cmd.status === 'failed' && (
                            <Badge variant="destructive" className="gap-1 text-xs">
                              <XCircle className="h-3 w-3" />
                              Failed
                            </Badge>
                          )}
                        </td>
                        <td className="py-2 text-muted-foreground text-xs">
                          {cmd.applied_at ? formatRelativeTime(cmd.applied_at) : formatRelativeTime(cmd.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        )}
      </Card>

      {/* Add/Edit Dialog */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent className="sm:max-w-md" onCloseClick={() => setShowAddDialog(false)}>
          <DialogHeader>
            <DialogTitle>{editRecord ? 'Edit DNS Record' : 'Add DNS Record'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="hostname">Hostname</Label>
              <Input
                id="hostname"
                placeholder="e.g. app.example"
                value={formHostname}
                onChange={(e) => setFormHostname(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ip">IP Address</Label>
              <Input
                id="ip"
                placeholder="e.g. 192.168.2.44"
                value={formIp}
                onChange={(e) => setFormIp(e.target.value)}
              />
            </div>
            {formError && (
              <p className="text-sm text-destructive">{formError}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleSubmit} disabled={submitting}>
              {submitting ? 'Saving...' : editRecord ? 'Update' : 'Add Record'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={!!deleteRecord} onOpenChange={() => setDeleteRecord(null)}>
        <DialogContent className="sm:max-w-md" onCloseClick={() => setDeleteRecord(null)}>
          <DialogHeader>
            <DialogTitle>Delete DNS Record</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Remove <span className="font-mono font-bold">{deleteRecord?.hostname}</span> ({deleteRecord?.ip_address})?
            This will also remove the entry from all agent hosts files.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteRecord(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
