# NAS Backup Dashboard — Complete Specification

> A web-based admin dashboard for managing the NAS backup system. Runs on K8s cluster, LAN-only access.

---

## 1. Overview

### What It Is
A Next.js web application that serves as the central management hub for the backup system. Admins approve new agents, monitor backup status, view KPIs, push updates, and configure the system. Auditors can view all data but cannot make changes.

### What It Is NOT
- It is NOT a file browser — cannot browse, add, delete, or update NAS files
- It is NOT accessible to employees — admin and auditor roles only
- It is NOT mobile responsive — desktop only
- It is NOT a backup tool — it manages and monitors, agents do the actual backup
- It is NOT publicly accessible — LAN-only (domain/TLS handled externally)

### Key Principles
| # | Principle |
|---|---|
| 1 | Dashboard only READS NAS sizes/metadata — never modifies NAS files |
| 2 | All agent communication goes through Dashboard API |
| 3 | Two roles: Admin (full power) + Auditor (read-only) |
| 4 | Desktop only — no mobile responsive design |
| 5 | LAN-only — no public internet access |
| 6 | Server timestamps — dashboard clock is truth, never trust agent clocks |
| 7 | Auto-status based on heartbeat — no manual status changes |
| 8 | Log retention: forever unless admin deletes |

---

## 2. Technology

| Choice | Decision | Why |
|---|---|---|
| Framework | **Next.js 16 (App Router)** | Full-stack, API routes, SSR |
| Language | **TypeScript** | Type safety, better DX |
| Styling | **Tailwind CSS + shadcn/ui** | Fast, consistent, professional |
| Database | **Prisma ORM (SQLite)** | Simple, embedded, no external DB needed |
| Deployment | **K8s cluster** on LAN | Always online, same network as NAS |
| Authentication | **Username/password** (session-based) | Simple, LAN-only, no OAuth needed |

---

## 3. Architecture

```
┌─────────────────────────────────────────────────────┐
│                Dashboard (Next.js)                   │
│                                                      │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐          │
│  │  UI Pages │  │ API Routes│  │  Cron Jobs│          │
│  │ (React)  │  │ (Backend) │  │ (NAS sync)│          │
│  └─────┬────┘  └─────┬────┘  └─────┬────┘          │
│        │             │              │                 │
│  ┌─────┴─────────────┴──────────────┴─────┐         │
│  │           Prisma (SQLite DB)            │         │
│  │  - Users, Agents, BackupLogs           │         │
│  │  - KPIs, Config, Updates               │         │
│  └────────────────────────────────────────┘         │
│                      │                               │
└──────────────────────┼───────────────────────────────┘
                       │ LAN
          ┌────────────┴────────────┐
          │                         │
          ▼                         ▼
   60 Backup Agents          QNAP NAS API
   (UUID auth)              (backup-dashboard account)
   - Heartbeats             - Folder sizes (every 30 min)
   - Backup logs            - Volume capacity
   - Metadata               - Per-user storage
   - Registration
```

---

## 4. Authentication & Roles

### Login

Simple username/password login. No OAuth, no SSO — LAN-only app.

```
POST /api/auth/login
Body: { "username": "admin", "password": "..." }
Response: { "token": "...", "role": "admin" }
```

### Roles

| | Admin | Auditor |
|---|---|---|
| View dashboard/KPIs | ✅ | ✅ |
| View users & details | ✅ | ✅ |
| View agent logs | ✅ | ✅ |
| Approve new agents | ✅ | ❌ |
| Edit user config (folders, schedule) | ✅ | ❌ |
| Push agent updates | ✅ | ❌ |
| Change settings | ✅ | ❌ |
| Delete logs/history | ✅ | ❌ |
| Manage dashboard users | ✅ | ❌ |

### Session Management

- Session-based auth (HTTP-only cookie)
- Session expires after 24 hours
- Single session per user (no concurrent logins)

---

## 5. Layout

### Sidebar Navigation

```
┌─────────────────────┐
│  📊 Dashboard        │  ← KPIs, charts, overview
│  👥 Users            │  ← Employee list, per-user detail
│  🔄 Updates          │  ← Push agent updates
│  ⚙️ Settings         │  ← NAS config, defaults, schedule
│                      │
│──────────────────────│
│  👤 Admin            │
│  [ Logout ]          │
└─────────────────────┘
```

### Main Content Area

Each sidebar item loads its corresponding page. No tabs within pages — each page is focused.

---

## 6. Dashboard Page (📊)

The landing page. Shows overall system health at a glance.

### KPI Cards (top row)

| KPI | Display | Example |
|---|---|---|
| Total storage used | `2.4 TB / 20 TB` | Progress bar + percentage |
| Active agents | `52 / 60` | Number + percentage |
| Warning agents | `5` | Yellow count |
| Inactive agents | `3` | Red count |
| Total files backed up | `142,847` | Count |
| Growth this week | `+15 GB` | Trend indicator |
| Projected full date | `3.2 years` | Based on growth rate |

### Charts

| Chart | Type | Data |
|---|---|---|
| Daily uploads | Line chart | GB uploaded per day, last 30 days |
| Total used vs capacity | Bar/Gauge chart | Current used vs 20 TB |
| Per-user usage | Horizontal bar chart | Top users by storage, sorted descending |
| Backup success/fail | Stacked bar chart | Successful vs failed backups per day, last 30 days |

### Recent Activity (bottom section)

A feed of the latest events:

```
🟢 Mehdi — Backup completed (23 files, 3.2 MB) — 2 min ago
🟡 John — Backup completed with warnings (1 file locked) — 15 min ago
🔴 Sarah — Backup failed (NAS unreachable) — 1 hour ago
🆕 New device: AMINA-PC — Pending approval — 2 hours ago
🔄 Agent updated: 45/60 on v1.2.0 — 3 hours ago
```

Auto-refreshes every 30 seconds.

---

## 7. Users Page (👥)

### User List

A table of all employees with their backup status:

| Column | Example | Sortable? |
|---|---|---|
| Display Name | Mehdi Benali | ✅ |
| PC Name | MEHDI-PC | ✅ |
| OS | Windows 11 | ✅ |
| Status | 🟢 Active | ✅ |
| Last Backup | Today 2:34 PM | ✅ |
| Storage Used | 12.4 GB | ✅ |
| Agent Version | v1.0.0 | ✅ |
| Schedule | Group 2 (9:15 AM) | — |

### Filters & Search

- **Search by name**: text input, filters display name and PC name
- **Status filter**: All / Active / Warning / Inactive
- **OS filter**: All / Windows / macOS

### Pending Devices Section (at top of page)

When new agents register and await approval, they appear at the top:

```
┌──────────────────────────────────────────────────────────────────┐
│  🆕 Pending Devices (2)                               [ Approve All ] │
│                                                                   │
│  ☑ MEHDI-PC (mehdi) — Windows 11 — IP: 10.1.60.45              │
│    Display name: [ Mehdi Benali          ]                       │
│    Backup folder: [ /Backups/mehdi/     ]                        │
│    Folders: ☑ Documents ☑ Desktop ☑ Downloads ☑ Pictures       │
│    Schedule: Group 2 (9:15 AM)                                   │
│    [ Approve ]  [ Edit ]  [ Reject ]                             │
│                                                                   │
│  ☑ SARAH-MAC (sarah) — macOS 14 — IP: 10.1.60.67               │
│    Display name: [ Sarah Dupont         ]                        │
│    Backup folder: [ /Backups/sarah/     ]                        │
│    Folders: ☑ Documents ☑ Desktop ☑ Downloads ☑ Pictures       │
│    Schedule: Group 3 (9:30 AM)                                   │
│    [ Approve ]  [ Edit ]  [ Reject ]                             │
└──────────────────────────────────────────────────────────────────┘
```

### On Approval, Dashboard Auto-Creates:

1. NAS account: `backup-{username}` (with random password)
2. NAS folder: `/Backups/{username}/`
3. NAS folder permissions: `backup-{username}` can only access `/Backups/{username}/`
4. Database record for the agent
5. Schedule group assignment (round-robin)
6. Sends config to agent on next heartbeat

### Username Conflicts

If two agents have the same `username`, dashboard auto-renames:
```
First "mehdi"  → /Backups/mehdi/   + backup-mehdi
Second "mehdi" → /Backups/mehdi2/  + backup-mehdi2
```
Admin can change during approval.

---

## 8. User Detail Page

Click on any user from the Users list → opens their detail page.

### Header Section

```
┌─────────────────────────────────────────────────────┐
│  Mehdi Benali                                        │
│  MEHDI-PC — Windows 11 Pro — UUID: a7f3b2c1...     │
│  Status: 🟢 Active — Last heartbeat: 5 min ago      │
│  Last backup: Today 2:34 PM                          │
│  Schedule: Group 2 (9:15 AM)                         │
│  Agent version: v1.0.0                               │
└─────────────────────────────────────────────────────┘
```

### PC Specs & Metadata

| Field | Value |
|---|---|
| OS | Windows 11 Pro 23H2 |
| CPU | Intel Core i7-12700 |
| RAM | 16 GB |
| Disk | 500 GB total, 120 GB free |
| IP Address | 10.1.60.45 |
| MAC Address | AA:BB:CC:DD:EE:FF |
| Agent installed | 2026-05-15 |

All of this comes from the agent's metadata payload (sent on startup + daily).

### Storage Info

| Field | Value |
|---|---|
| NAS storage used | 12.4 GB |
| Files backed up | 1,450 |
| Last backup size | 3.2 MB (incremental) |
| First backup date | 2026-05-15 |

### Backed Up Folders (with Edit button for Admin)

```
┌──────────────────────────────────────────────────────┐
│  Backed Up Folders                          [ Edit ] │
│                                                       │
│  ☑ Documents  C:\Users\mehdi\Documents               │
│  ☑ Desktop     C:\Users\mehdi\Desktop                │
│  ☑ Downloads   C:\Users\mehdi\Downloads              │
│  ☑ Pictures    C:\Users\mehdi\Pictures               │
│                                                       │
│  [+ Add Custom Folder]                                │
└──────────────────────────────────────────────────────┘
```

#### Edit Mode (Admin only)

When admin clicks [ Edit ]:

```
┌──────────────────────────────────────────────────────┐
│  Edit Backup Folders                                  │
│                                                       │
│  ☑ Documents  (default)                               │
│  ☑ Desktop     (default)                              │
│  ☑ Downloads   (default)                              │
│  ☑ Pictures    (default)                              │
│                                                       │
│  Custom folders:                                      │
│  ☑ Project Files   Relative: /Project Files           │
│    → Windows: C:\Users\mehdi\Project Files            │
│    → macOS:   /Users/mehdi/Project Files              │
│                                                       │
│  [+ Add Custom Folder]                                │
│                                                       │
│  ┌──────────────────────────────────────────┐        │
│  │  Add Custom Backup Folder                 │        │
│  │                                            │        │
│  │  Folder name: [ Project Files   ]          │        │
│  │  Path type:   ⚪ Relative to user home     │        │
│  │                🔘 Absolute path             │        │
│  │  Path:        [ /Project Files  ]          │        │
│  │                                            │        │
│  │  ℹ️ This will back up:                     │        │
│  │     Windows: C:\Users\mehdi\Project Files  │        │
│  │     macOS:   /Users/mehdi/Project Files    │        │
│  │                                            │        │
│  │  [ Add ]  [ Cancel ]                       │        │
│  └──────────────────────────────────────────┘        │
│                                                       │
│  [ Save Changes ]  [ Cancel ]                         │
└──────────────────────────────────────────────────────┘
```

**Custom folder rules:**
- Default folders (Documents, Desktop, Downloads, Pictures) can be toggled on/off
- Admin can add custom folders via:
  - **Relative path**: e.g., `/Project Files` → agent resolves to `{home}/Project Files` based on OS
  - **Absolute path**: e.g., `D:\Projects\` → used as-is, OS-specific, only works on that OS
- Changes are saved to dashboard database and pushed to agent on next heartbeat/config fetch
- When a folder is **unchecked** (disabled): agent stops backing it up, but existing NAS files are NEVER deleted

### Agent Log

Scrollable log display showing the agent's backup session history:

```
┌──────────────────────────────────────────────────────┐
│  Agent Log                                            │
│                                                       │
│  Session: 2026-06-02 14:32  ✅ Completed              │
│  ┌──────────────────────────────────────────────────┐│
│  │ [14:32:01] INFO  Backup started                   ││
│  │ [14:32:02] INFO  Scanning /Documents... 12 changes││
│  │ [14:32:05] INFO  Uploading report.docx (45 KB) ✅ ││
│  │ [14:32:06] INFO  Uploading budget.xlsx (120 KB) ✅││
│  │ [14:32:15] WARN  File locked: presentation.pptx   ││
│  │ [14:32:16] INFO  Scanning /Desktop... 3 changes   ││
│  │ [14:32:18] INFO  Uploading notes.txt (2 KB) ✅    ││
│  │ [14:32:20] INFO  Complete: 14 up, 1 skip, 3.2 MB ││
│  └──────────────────────────────────────────────────┘│
│                                                       │
│  Session: 2026-06-02 09:15  ✅ Completed              │
│  ┌──────────────────────────────────────────────────┐│
│  │ [09:15:01] INFO  Backup started                   ││
│  │ [09:15:08] INFO  No changes found, skipping       ││
│  └──────────────────────────────────────────────────┘│
│                                                       │
│  [ Load More ]                                        │
└──────────────────────────────────────────────────────┘
```

- Shows one log per backup session, newest first
- Each session is collapsible/expandable
- Logs are loaded from dashboard database (agent sends them after each backup)
- Admin can delete old logs if desired
- Auditor can view but not delete

### Backup History Chart

A chart showing this user's backup activity over time:

| Chart | Type | Data |
|---|---|---|
| Backup size per day | Bar chart | MB uploaded per day, last 30 days |
| Cumulative storage | Line chart | Total storage used over time |

### Alerts Section

Any ongoing issues for this user:

```
⚠️ Alerts
├── presentation.pptx — skipped 3 consecutive backups (file locked)
└── video.mov (6.2 GB) — exceeds 4 GB limit, chunked upload pending
```

---

## 9. Updates Page (🔄)

### Current Version Info

```
Current agent version: v1.2.0
Released: 2026-06-01
```

### Deployment Status

```
┌──────────────────────────────────────────────────────┐
│  Agent Deployment Status                              │
│                                                       │
│  v1.2.0 — Current                                    │
│  ✅ 55 agents updated                                │
│  ⏳ 3 agents downloading                             │
│  ⚠️ 2 agents failed (will retry on next heartbeat)  │
│                                                       │
│  v1.1.0 — Previous                                   │
│  2 agents still on this version (failed update)      │
└──────────────────────────────────────────────────────┘
```

### Upload New Version

```
┌──────────────────────────────────────────────────────┐
│  Upload New Agent Version                             │
│                                                       │
│  Version: [ 1.3.0              ]                     │
│                                                       │
│  Windows binary:  [ Choose File ] backup-agent.exe   │
│  macOS binary:    [ Choose File ] backup-agent       │
│  macOS (ARM):     [ Choose File ] backup-agent-arm64 │
│                                                       │
│  [ Upload ]                                          │
└──────────────────────────────────────────────────────┘
```

### Push Controls

After uploading, admin can push the update:

```
┌──────────────────────────────────────────────────────┐
│  Push Update v1.3.0                                   │
│                                                       │
│  [ Push to All ]  [ Push to Selected ]               │
│                                                       │
│  ⚠️ Agents will auto-update on next heartbeat.       │
│  Current heartbeat interval: 5 minutes.              │
│  Estimated full rollout: ~30 minutes                 │
└──────────────────────────────────────────────────────┘
```

After pushing:
- Dashboard marks `update_available: true` in config
- Next time each agent sends a heartbeat, it sees the update
- Agent downloads, verifies checksum, replaces itself, restarts
- Agent reports back: "Updated to v1.3.0 ✅" or "Update failed, rolled back"

### Per-Agent Update Status

A table showing each agent's update status:

| Agent | Current Version | Update Status | Last Attempt |
|---|---|---|---|
| Mehdi Benali | v1.3.0 | ✅ Updated | 2 min ago |
| Sarah Dupont | v1.3.0 | ✅ Updated | 8 min ago |
| John Smith | v1.2.0 | ⏳ Downloading | 5 min ago |
| Amina Kaci | v1.2.0 | ⚠️ Failed | 15 min ago |

---

## 10. Settings Page (⚙️)

### NAS Configuration

```
┌──────────────────────────────────────────────────────┐
│  NAS Configuration                                    │
│                                                       │
│  NAS URL:         [ http://10.1.60.200:8080       ]  │
│  Dashboard NAS account: [ backup-dashboard       ]   │
│  Dashboard NAS password: [ •••••••• ]  [ Change ]    │
│                                                       │
│  NAS sync interval: [ 30 ] minutes                   │
│                                                       │
│  [ Test Connection ]  [ Save ]                        │
└──────────────────────────────────────────────────────┘
```

- **Test Connection**: verifies the NAS is reachable and credentials work
- **Changing NAS URL**: pushes new URL to all agents on next heartbeat
- **Changing password**: pushes new credentials to all agents on next heartbeat
- **Dashboard account** is read-only on NAS — only needs `get_list`, `stat`, `get_tree` access

### Default Backup Folders

```
┌──────────────────────────────────────────────────────┐
│  Default Backup Folders (for new agents)              │
│                                                       │
│  ☑ Documents                                         │
│  ☑ Desktop                                           │
│  ☑ Downloads                                         │
│  ☑ Pictures                                          │
│                                                       │
│  [ Save ]                                            │
└──────────────────────────────────────────────────────┘
```

These are the folders that are pre-ticked when a new agent is pending approval. Admin can still change them per-agent during approval.

### Schedule Groups

```
┌──────────────────────────────────────────────────────┐
│  Schedule Groups                                      │
│                                                       │
│  Group 1: [ 09:00 ] — 10 PCs                         │
│  Group 2: [ 09:15 ] — 10 PCs                         │
│  Group 3: [ 09:30 ] — 10 PCs                         │
│  Group 4: [ 09:45 ] — 10 PCs                         │
│  Group 5: [ 10:00 ] — 10 PCs                         │
│  Group 6: [ 10:15 ] — 10 PCs                         │
│                                                       │
│  [ Save ]                                            │
└──────────────────────────────────────────────────────┘
```

- Groups auto-assign in round-robin when new agents are approved
- Admin can reassign individual agents to different groups from the user detail page
- Changing a group time pushes the new schedule to affected agents

### Heartbeat Thresholds

```
┌──────────────────────────────────────────────────────┐
│  Heartbeat Thresholds                                 │
│                                                       │
│  Warning status:  No heartbeat for [ 1 ] day(s)      │
│  Inactive status: No heartbeat for [ 7 ] day(s)      │
│                                                       │
│  [ Save ]                                            │
└──────────────────────────────────────────────────────┘
```

### Email Notifications

```
┌──────────────────────────────────────────────────────┐
│  Email Notifications                                  │
│                                                       │
│  Recipient emails:                                    │
│  [ admin@company.com      ]  [ Remove ]              │
│  [ it-team@company.com    ]  [ Remove ]              │
│  [ + Add Email ]                                      │
│                                                       │
│  Triggers:                                            │
│  ☑ NAS offline (unreachable for 15+ minutes)         │
│  ☑ NAS storage above 80%                             │
│  ☑ NAS storage above 90%                             │
│  ☑ NAS storage above 95%                             │
│                                                       │
│  [ Save ]                                            │
└──────────────────────────────────────────────────────┘
```

Dashboard only stores these settings and triggers the emails. The actual email sending mechanism is configured separately.

### Dashboard Users

```
┌──────────────────────────────────────────────────────┐
│  Dashboard Users                                      │
│                                                       │
│  admin     — Admin    [ Change Password ] [ Remove ] │
│  auditor1  — Auditor  [ Change Password ] [ Remove ] │
│                                                       │
│  [ + Add User ]                                       │
│                                                       │
│  ┌──────────────────────────────────────────┐        │
│  │  Add Dashboard User                       │        │
│  │  Username: [              ]               │        │
│  │  Password: [              ]               │        │
│  │  Role:     [ Admin ▼ ]                    │        │
│  │  [ Add ]  [ Cancel ]                      │        │
│  └──────────────────────────────────────────┘        │
└──────────────────────────────────────────────────────┘
```

---

## 11. NAS Data Synchronization

The dashboard periodically queries the NAS API to get storage data for KPIs.

### Sync Schedule

| Task | Frequency | API Call |
|---|---|---|
| Volume capacity | Every 30 min | `get_tree` with `node=vol_root` |
| Per-user folder size | Every 30 min | `get_list` on `/Backups/{username}/` + recursive sum |
| NAS availability check | Every 5 min | `check_sid` or simple HTTP ping |

### How Per-User Folder Size Is Calculated

```
For each approved agent:
1. Call get_list on /Backups/{username}/ with limit=10000
2. Sum all filesize values for immediate children (Method A — direct children only)
3. For subfolders, call get_list recursively and sum (Method B — recursive)
4. Store result in database: { username, total_bytes, file_count, last_calculated }
```

This is run as a background cron job every 30 minutes. Results are cached in the database so the UI loads fast.

### NAS Availability

Every 5 minutes, the dashboard pings the NAS. If unreachable:
1. Flag NAS as offline in database
2. If offline for 15+ minutes → trigger email notification
3. Dashboard shows a banner: "⚠️ NAS is offline — backups may fail"
4. When NAS comes back → clear flag, remove banner

---

## 12. Agent API Endpoints (Dashboard → Agent Communication)

These are the API routes the dashboard exposes for agents to communicate with it.

### Agent Registration

```
POST /api/agent/register

Request:
{
  "uuid": "a7f3b2c1-4d5e-...",
  "hostname": "MEHDI-PC",
  "username": "mehdi",
  "os": "windows",
  "os_version": "Windows 11 Pro",
  "ip_address": "10.1.60.45",
  "agent_version": "1.0.0",
  "cpu": "Intel Core i7-12700",
  "ram_gb": 16,
  "disk_total_gb": 500,
  "disk_free_gb": 120
}

Response (if not yet approved):
{
  "approved": false,
  "message": "Device pending admin approval"
}

Response (if approved):
{
  "approved": true,
  "nas_url": "http://10.1.60.200:8080",
  "nas_user": "backup-mehdi",
  "nas_password": "...",
  "backup_folder": "/Backups/mehdi/",
  "backup_folders_local": [
    "C:\\Users\\mehdi\\Documents",
    "C:\\Users\\mehdi\\Desktop",
    "C:\\Users\\mehdi\\Downloads",
    "C:\\Users\\mehdi\\Pictures"
  ],
  "schedule_group": 2,
  "schedule_time": "09:15",
  "heartbeat_interval": 300,
  "latest_version": "1.0.0",
  "update_available": false,
  "update_download_url": null,
  "update_checksum": null
}
```

### Agent Heartbeat

```
POST /api/agent/heartbeat

Request:
{
  "uuid": "a7f3b2c1-4d5e-...",
  "status": "idle",
  "last_backup": "2026-06-02T14:32:20Z",
  "agent_version": "1.0.0",
  "os": "windows",
  "os_version": "Windows 11 Pro",
  "pc_name": "MEHDI-PC",
  "username": "mehdi",
  "ip_address": "10.1.60.45",
  "local_disk_free_gb": 120,
  "local_disk_total_gb": 500
}

Response:
{
  "approved": true,
  "config_updated": false,
  "update_available": false,
  "update_download_url": null,
  "update_checksum": null
}
```

If `config_updated: true`, agent should fetch new config via `GET /api/agent/config`.

### Agent Config Fetch

```
GET /api/agent/config?uuid=a7f3b2c1-4d5e-...

Response:
{
  "approved": true,
  "nas_url": "http://10.1.60.200:8080",
  "nas_user": "backup-mehdi",
  "nas_password": "...",
  "backup_folder": "/Backups/mehdi/",
  "backup_folders_local": [
    "C:\\Users\\mehdi\\Documents",
    "C:\\Users\\mehdi\\Desktop",
    "C:\\Users\\mehdi\\Downloads",
    "C:\\Users\\mehdi\\Pictures"
  ],
  "schedule_group": 2,
  "schedule_time": "09:15",
  "heartbeat_interval": 300,
  "latest_version": "1.0.0",
  "update_available": false,
  "update_download_url": null,
  "update_checksum": null
}
```

### Agent Backup Log

```
POST /api/agent/backup-log

Request:
{
  "uuid": "a7f3b2c1-4d5e-...",
  "session_id": "backup-20260602-143201",
  "started_at": "2026-06-02T14:32:01Z",
  "finished_at": "2026-06-02T14:32:20Z",
  "status": "completed",
  "files_scanned": 1450,
  "files_uploaded": 23,
  "files_skipped": 1425,
  "files_locked": 1,
  "files_too_large": 0,
  "bytes_uploaded": 4500000,
  "errors": [
    {
      "file": "Documents/presentation.pptx",
      "error": "file_locked",
      "retries": 1
    }
  ],
  "log_text": "[2026-06-02 14:32:01] INFO  Backup started\n..."
}

Response:
{ "success": true }
```

### Agent Backup Result

```
POST /api/agent/backup-result

Request:
{
  "uuid": "a7f3b2c1-4d5e-...",
  "session_id": "backup-20260602-143201",
  "status": "completed",
  "files_uploaded": 23,
  "bytes_uploaded": 4500000,
  "duration_seconds": 19,
  "is_first_backup": false
}

Response:
{ "success": true }
```

### Agent Metadata

```
POST /api/agent/metadata

Request:
{
  "uuid": "a7f3b2c1-4d5e-...",
  "hostname": "MEHDI-PC",
  "username": "mehdi",
  "os": "windows",
  "os_version": "Windows 11 Pro 23H2",
  "agent_version": "1.0.0",
  "cpu": "Intel Core i7-12700",
  "ram_gb": 16,
  "disk_total_gb": 500,
  "disk_free_gb": 120,
  "ip_address": "10.1.60.45",
  "mac_address": "AA:BB:CC:DD:EE:FF"
}

Response:
{ "success": true }
```

### Agent Update Download

```
GET /api/agent/update-download?uuid=a7f3b2c1-4d5e-...&os=windows

Response:
Binary file download (backup-agent.exe)
Content-Length header included
```

### Security on Agent Endpoints

- All agent endpoints require a valid UUID in the request
- UUID must exist in the database (registered agent)
- Rate limit: max 1 heartbeat per 30 seconds per UUID (prevent flooding)
- Unknown UUIDs → rejected with 403

---

## 13. Database Schema

### Tables

```prisma
model DashboardUser {
  id        String   @id @default(cuid())
  username  String   @unique
  password  String   // hashed
  role      String   // "admin" | "auditor"
  createdAt DateTime @default(now())
}

model Agent {
  uuid            String   @id
  display_name    String
  hostname        String
  username        String
  os              String   // "windows" | "macos"
  os_version      String?
  ip_address      String?
  mac_address     String?
  agent_version   String
  cpu             String?
  ram_gb          Int?
  disk_total_gb   Int?
  disk_free_gb    Int?
  status          String   @default("pending") // "pending" | "approved" | "inactive"
  schedule_group  Int?
  backup_folder   String?  // e.g., "/Backups/mehdi/"
  nas_user        String?  // e.g., "backup-mehdi"
  nas_password    String?  // encrypted
  backup_folders  String?  // JSON array of folder paths
  nas_storage_used_bytes  BigInt? @default(0)
  nas_file_count          Int?    @default(0)
  nas_storage_last_sync   DateTime?
  last_heartbeat  DateTime?
  last_backup     DateTime?
  first_backup    DateTime?
  is_first_backup Boolean  @default(true)
  approved_at     DateTime?
  approved_by     String?  // dashboard user id
  created_at      DateTime @default(now())
  updated_at      DateTime @updatedAt

  backup_logs     BackupLog[]
  alerts          Alert[]
  update_status   AgentUpdateStatus?
}

model BackupLog {
  id              String   @id @default(cuid())
  agent_uuid      String
  session_id      String
  started_at      DateTime
  finished_at     DateTime?
  status          String   // "completed" | "partial" | "failed"
  files_scanned   Int      @default(0)
  files_uploaded  Int      @default(0)
  files_skipped   Int      @default(0)
  files_locked    Int      @default(0)
  files_too_large Int      @default(0)
  bytes_uploaded  BigInt   @default(0)
  errors_json     String?  // JSON array of errors
  log_text        String?  // full log text
  created_at      DateTime @default(now())

  agent           Agent    @relation(fields: [agent_uuid], references: [uuid])
}

model Alert {
  id          String   @id @default(cuid())
  agent_uuid  String
  type        String   // "file_locked" | "file_too_large" | "backup_failed" | "nas_unreachable"
  message     String
  is_active   Boolean  @default(true)
  created_at  DateTime @default(now())
  resolved_at DateTime?

  agent       Agent    @relation(fields: [agent_uuid], references: [uuid])
}

model NasVolume {
  id            String   @id @default(cuid())
  volume_name   String
  capacity_gb   Float
  free_size_gb  Float
  used_size_gb  Float
  last_synced   DateTime @default(now())
}

model AgentUpdate {
  id              String   @id @default(cuid())
  version         String
  windows_binary  String?  // path to stored binary
  macos_binary    String?  // path to stored binary
  macos_arm_binary String? // path to stored binary
  windows_checksum String?
  macos_checksum   String?
  macos_arm_checksum String?
  released_at     DateTime @default(now())
  pushed_at       DateTime?
  pushed_by       String?  // dashboard user id

  agent_statuses  AgentUpdateStatus[]
}

model AgentUpdateStatus {
  id              String   @id @default(cuid())
  agent_uuid      String
  update_id       String
  status          String   @default("pending") // "pending" | "downloading" | "updated" | "failed"
  attempted_at    DateTime?
  completed_at    DateTime?
  error_message   String?

  agent           Agent        @relation(fields: [agent_uuid], references: [uuid])
  update          AgentUpdate  @relation(fields: [update_id], references: [id])
}

model Settings {
  id                      String @id @default("main")
  nas_url                 String @default("http://10.1.60.200:8080")
  nas_dashboard_user      String @default("backup-dashboard")
  nas_dashboard_password  String // encrypted
  nas_sync_interval_min   Int    @default(30)
  default_backup_folders  String @default("[\"Documents\",\"Desktop\",\"Downloads\",\"Pictures\"]")
  schedule_groups         String @default("[\"09:00\",\"09:15\",\"09:30\",\"09:45\",\"10:00\",\"10:15\"]")
  heartbeat_warning_days  Int    @default(1)
  heartbeat_inactive_days Int    @default(7)
  email_recipients        String @default("[]") // JSON array of emails
  email_triggers          String @default("{\"nas_offline\":true,\"storage_80\":true,\"storage_90\":true,\"storage_95\":true}")
}
```

---

## 14. Email Notifications

The dashboard triggers email alerts for NAS-level events only. Not per-agent events.

### Triggers

| Trigger | Condition | Email Content |
|---|---|---|
| NAS offline | Unreachable for 15+ minutes | "⚠️ NAS (10.1.60.200) is offline since [time]" |
| Storage 80% | Used space crosses 80% | "📊 NAS storage at 80% — [X] TB used of 20 TB" |
| Storage 90% | Used space crosses 90% | "🔴 NAS storage at 90% — [X] TB used of 20 TB" |
| Storage 95% | Used space crosses 95% | "🚨 NAS storage at 95% — [X] TB used of 20 TB — ACTION REQUIRED" |

### Configuration

- Recipient emails configured in Settings page
- Triggers can be enabled/disabled individually
- No per-agent email alerts — those are visible on the dashboard

---

## 15. Auto-Status Logic

Agent status is determined automatically based on heartbeat timestamps. No manual status changes.

| Status | Condition | Dashboard Display |
|---|---|---|
| **Pending** | Agent registered but not yet approved by admin | 🆕 Yellow — appears in Pending Devices |
| **Active** | Last heartbeat within threshold (default: 24 hours) | 🟢 Green |
| **Warning** | Last heartbeat between 1-7 days ago | 🟡 Yellow |
| **Inactive** | Last heartbeat more than 7 days ago | 🔴 Red |

When an agent comes back online (heartbeat received after being inactive/warning):
- Status automatically goes back to Active
- No manual action needed
- The gap is visible in the backup history

Thresholds are configurable in Settings (heartbeat_warning_days, heartbeat_inactive_days).

---

## 16. Log Retention

| Rule | Detail |
|---|---|
| Backup logs | Kept forever unless admin deletes |
| Admin can delete | Per-session, or bulk delete older than X |
| Auditor can view | Yes, but cannot delete |
| Log text limit | Each session log max 100 KB (agent truncates if larger) |

---

## 17. Real-Time Updates

The dashboard does NOT use WebSocket or live streaming for data. All updates are:

1. **Agent pushes** → HTTP POST to dashboard API → stored in database
2. **Dashboard UI polls** → refreshes every 30 seconds on Dashboard page
3. **NAS sync** → background cron job every 30 minutes
4. **Manual refresh** → user can click refresh on any page

This keeps the architecture simple. No WebSocket complexity needed.

---

## 18. Security

### Dashboard Access
- LAN-only — not exposed to the internet
- Username/password authentication
- HTTP-only session cookies
- 24-hour session expiry

### Agent API Security
- All agent endpoints require valid UUID
- Unknown UUIDs → 403 Forbidden
- Rate limiting: max 1 heartbeat per 30 seconds per UUID
- NAS credentials are encrypted in the database
- NAS credentials are only sent to approved agents over LAN

### NAS Security
- Dashboard uses read-only account (`backup-dashboard`)
- Each agent uses its own per-employee account (`backup-mehdi`, etc.)
- Per-employee accounts can only access their own `/Backups/{username}/` folder
- NAS admin account is never stored in the dashboard

### Data Security
- Passwords are hashed (bcrypt) or encrypted (AES for NAS credentials)
- No sensitive data in URL parameters
- No sensitive data in client-side JavaScript

---

## 19. Error Handling

### NAS Unreachable
- Dashboard shows a banner: "⚠️ NAS is offline — data may be outdated"
- Last known KPIs are still displayed with a "last synced" timestamp
- Agents continue to send heartbeats (stored in DB)
- Email notification triggered if offline > 15 minutes

### Agent Sends Invalid Data
- Dashboard validates all incoming payloads
- Invalid JSON → 400 Bad Request
- Missing required fields → 400 Bad Request with error message
- Agent must fix and retry

### Database Errors
- Dashboard shows generic error message
- Logs the error server-side
- Retries on next request/cron cycle

---

## 20. Performance Considerations

| Concern | Solution |
|---|---|
| 60 agents sending heartbeats every 5 min | 12 requests/minute — trivial load |
| 60 agents sending backup logs | ~60 log writes per day — trivial |
| NAS sync every 30 min | 1 API call per user per sync — manageable |
| Per-user folder size calculation | Can be slow for deep folders — run in background, cache results |
| Dashboard page loading | Cache KPIs in database, don't recalculate on every page load |
| Log text storage | Could grow large — consider compressing old logs |

---

## 21. Future Considerations

These are NOT in scope for v1, but the architecture should not prevent them:

| Feature | Note |
|---|---|
| Manual backup trigger | "Force backup now" button on user detail page |
| Mobile responsive | If needed later, sidebar collapses to hamburger |
| Public access with TLS | Mehdi will handle domain/TLS externally |
| Multiple NAS support | Settings could support an array of NAS configs |
| API for external reports | Mehdi wants to build custom reports from KPI data |
| File restore via dashboard | Currently restore is IT-only via NAS directly |

---

*This specification covers the dashboard only. Agent specification is in BACKUP_AGENT_SPEC.md.*
*Based on QNAP QTS File Station HTTP API v5 — NAS: http://10.1.60.200:8080*
