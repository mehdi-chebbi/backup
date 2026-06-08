# NAS Backup Agent — Complete Specification

> A cross-platform backup agent (Go) that silently backs up employee files to a QNAP NAS over LAN.

---

## 1. Overview

### What It Is
A small, silent background application installed on every employee PC (Windows & macOS) that automatically backs up specified folders to the company QNAP NAS.

### What It Is NOT
- It is NOT a user application — employees have zero control over it
- It is NOT a sync tool — it's one-way (PC → NAS), never the reverse
- It is NOT a file browser — employees never interact with the NAS
- It is NOT configurable by the employee — all config comes from the dashboard

### Key Principles
| # | Principle |
|---|---|
| 1 | Never delete from NAS — ever |
| 2 | Simple > clever — prefer re-upload over complex dedup |
| 3 | Zero employee control — read-only tray icon only |
| 4 | LAN-only — agent only works when connected to office network |
| 5 | Forever retention — old file versions are never deleted |
| 6 | Server timestamps — dashboard clock is the source of truth |
| 7 | Max file upload size: 4 GB per file — QNAP API limitation |
| 8 | All agent-to-dashboard communication goes through the Dashboard API (HTTP REST) — metadata, logs, heartbeats, config, updates |

---

## 2. Technology

| Choice | Decision | Why |
|---|---|---|
| Language | **Go** | Single binary per OS, no dependencies, fast startup, low memory |
| Distribution | One `.exe` for Windows, one binary for macOS | Zero install dependencies, IT just copies the file |
| Deployment | System tray application (EXE) | Simpler than a service, heartbeat is the safety net |
| Communication | HTTP REST to Dashboard API + QNAP NAS API | All metadata, logs, heartbeats go through Dashboard API. File uploads go directly to NAS API. |

---

## 3. Architecture

```
Employee PC
┌──────────────────────────────────┐
│           Backup Agent           │
│                                  │
│  ┌────────────┐  ┌────────────┐ │
│  │  Scanner    │  │  Uploader  │ │
│  │ (local FS) │  │  (to NAS)  │ │
│  └─────┬──────┘  └──────┬─────┘ │
│        │                │       │
│  ┌─────┴────────────────┴─────┐ │
│  │        State Manager       │ │
│  │  (what's backed up, what's │ │
│  │   new, what failed, etc.)  │ │
│  └─────────────┬──────────────┘ │
│                │                 │
│  ┌─────────────┴──────────────┐ │
│  │     Dashboard Reporter     │ │
│  │  (heartbeat, logs, status) │ │
│  └─────────────┬──────────────┘ │
│                │                 │
└────────────────┼─────────────────┘
                 │ LAN
    ┌────────────┴────────────┐
    │                         │
    ▼                         ▼
Dashboard API           QNAP NAS API
(K8s cluster)           10.1.60.200:8080
- Auth & approval       - File uploads
- Config distribution   - File storage (20 TB)
- Heartbeats            - Folder management
- Backup logs           - Volume/storage info
- Agent metadata        - File size limits (4 GB)
- Auto-update binary
- KPIs & history
```

---

## 4. Agent Lifecycle

### Step-by-Step Flow

```
Agent starts (on boot / user login)
    │
    ├─→ 1. AM I ON THE OFFICE NETWORK?
    │     Try to reach NAS at 10.1.60.200:8080
    │     No → sleep 15 min, try again
    │     Yes ↓
    │
    ├─→ 2. REPORT HEARTBEAT TO DASHBOARD
    │     "I'm alive. UUID: a7f3b2c1..., PC: MEHDI-PC"
    │     Dashboard registers: agent is online
    │
    ├─→ 3. AM I APPROVED?
    │     First time: send PC info, wait for admin approval
    │     If not approved → sleep 30 min, check again
    │     If approved ↓
    │
    ├─→ 4. GET MY CONFIG FROM DASHBOARD
    │     - Which folders to back up (Documents, Desktop, Pictures)
    │     - My backup folder on NAS (/Backups/mehdi/)
    │     - My schedule slot (Group 2 = 9:15 AM)
    │     - NAS credentials (per-employee account, e.g., backup-mehdi)
    │     - Latest agent version (for auto-update check)
    │
    ├─→ 5. IS IT MY TURN TO BACK UP?
    │     Check current time vs my assigned schedule slot
    │     Not my time → sleep, check again later
    │     My time ↓
    │
    ├─→ 6. SCAN LOCAL FOLDERS
    │     Walk through each configured folder
    │     For each file: get path, size, last modified time
    │     Build a list of all files
    │
    ├─→ 7. COMPARE WITH LAST BACKUP STATE
    │     Load local state file (what was previously backed up)
    │     Compare: which files are new, changed, or missing
    │     Skip files that haven't changed (incremental)
    │
    ├─→ 8. UPLOAD CHANGED/NEW FILES TO NAS (PRIORITY ORDER)
    │     Priority queue:
    │       1st: Documents, spreadsheets, small files (< 10 MB)
    │       2nd: Images, presentations, medium files
    │       3rd: Videos, project files, large files
    │     No file size limit — just priority ordering
    │     For each file:
    │       - If file already exists on NAS with same size → skip
    │       - If file exists on NAS but different size → archive old to .history/, upload new
    │       - If file is new → create folders on NAS as needed, upload
    │     Handle locked files: skip, add to retry queue
    │
    ├─→ 9. SEND BACKUP LOG TO DASHBOARD
    │     "Backup complete. 23 files uploaded, 1 skipped (locked), 450 MB total."
    │     Dashboard stores this in history
    │
    ├─→ 10. WAIT UNTIL NEXT SCHEDULE
    │      Sleep until next backup slot
    │      Continue sending heartbeats every 5 minutes
    │
    └─→ LOOP back to step 1
```

---

## 5. Network Detection

### How the Agent Knows It's on the Office Network

```
Every 15 minutes:
  Try HTTP GET to http://10.1.60.200:8080/cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid=test
  If reachable (even with error) → on office network
  If timeout/unreachable → not on office network, go to sleep
```

### Behavior by Network Status

| Status | Agent Behavior |
|---|---|
| On network | Normal operation: heartbeat + backup |
| Off network | Stop all NAS communication, sleep 15 min, retry |
| Network drops mid-backup | Stop, save state, wait for network to return, resume |

---

## 6. Authentication & Identity

### UUID — Agent Identity

On first install, the agent generates a random UUID (v4) and saves it locally. This UUID is the agent's permanent identity.

```
Agent config file (stored locally on PC):
{
  "uuid": "a7f3b2c1-4d5e-8f9a-b0c1-d2e3f4a5b6c7",
  "dashboard_url": "http://10.1.60.XXX:3000",
  "nas_url": "http://10.1.60.200:8080"
}
```

The UUID never changes unless the agent is uninstalled and reinstalled.

### NAS Authentication — Per-Employee Accounts

Each agent uses a **dedicated NAS account** unique to that employee:
- **Per-employee NAS accounts**: `backup-mehdi`, `backup-sarah`, `backup-john`, etc.
- Dashboard **auto-creates** the NAS account when admin approves a new agent
- Dashboard **auto-creates** the backup folder `/Backups/{username}/` and sets permissions so that account can only access its own folder
- Agent receives its NAS credentials from the dashboard after approval
- Agent stores credentials in a **local config file** (separate from the binary — survives updates)
- Agent uses these credentials to authenticate to the NAS API
- Agent handles SID lifecycle: login → use SID → check SID validity → re-login if expired → logout on exit

**Why per-employee accounts (not a single shared account):**
| | Per-Employee Accounts | Single Shared Account |
|---|---|---|
| Isolation | One account breaks = one agent affected | One account breaks = all 60 agents affected |
| Audit trail | NAS logs show exactly who did what | All logs show "backup-service" |
| Revoking access | Disable one NAS account | Can't revoke one user without affecting all |
| Password change | Change one agent's config | All 60 agents break simultaneously |
| Account lockout | One agent locked out = one problem | Account locked = everyone down |

**Dashboard uses a separate read-only NAS account** (`backup-dashboard`) for checking folder sizes and volume info. This account only has read access — no write permissions.

### Dashboard Authentication

- Agent authenticates to dashboard using its UUID
- UUID is registered in dashboard when admin approves the device
- If UUID is not recognized → agent is rejected, goes into "waiting for approval" mode

---

## 7. First-Time Setup (New Device Approval)

### What the Agent Sends to Dashboard

```json
{
  "uuid": "a7f3b2c1-4d5e-...",
  "hostname": "MEHDI-PC",
  "username": "mehdi",
  "os": "windows",
  "os_version": "Windows 11 Pro",
  "ip_address": "10.1.60.45",
  "agent_version": "1.0.0"
}
```

### What the Dashboard Auto-Fills

| Field | Auto-Generated From |
|---|---|
| Backup folder | `/Backups/{username}/` |
| Schedule group | Round-robin assignment across 6 groups |
| Default folders | Documents, Desktop, Pictures (per OS) |
| NAS account | Dashboard auto-creates `backup-{username}` on the NAS |
| NAS folder permissions | Dashboard sets permissions: `backup-mehdi` can only access `/Backups/mehdi/` |

### Admin Action

Admin sees a list of pending devices with everything pre-filled and clicks **Approve** (or **Approve All** for bulk). 2 seconds per employee.

### Username Conflicts

If two PCs have the same username, dashboard auto-renames:
```
First "mehdi" → /Backups/mehdi/
Second "mehdi" → /Backups/mehdi2/ (admin can change this)
```

---

## 8. File Backup Logic

### Folders Backed Up (Default by OS)

| Default Folder | Windows Path | macOS Path |
|---|---|---|
| Documents | `C:\Users\{name}\Documents` | `/Users/{name}/Documents` |
| Desktop | `C:\Users\{name}\Desktop` | `/Users/{name}/Desktop` |
| Downloads | `C:\Users\{name}\Downloads` | `/Users/{name}/Downloads` |
| Pictures | `C:\Users\{name}\Pictures` | `/Users/{name}/Pictures` |

Additional folders can be configured per agent from the dashboard by admin only.

### Incremental Backup

The agent maintains a local **state file** that tracks what was previously backed up:

```json
{
  "last_backup": "2026-06-02T14:32:20Z",
  "files": {
    "Documents/report.docx": {
      "size": 45000,
      "mod_time": "2026-06-02T10:15:00Z",
      "uploaded": true,
      "nas_path": "/Backups/mehdi/Documents/report.docx"
    },
    "Documents/budget.xlsx": {
      "size": 120000,
      "mod_time": "2026-06-01T09:30:00Z",
      "uploaded": true,
      "nas_path": "/Backups/mehdi/Documents/budget.xlsx"
    }
  }
}
```

On each scan:
- **New file** → add to upload queue
- **Changed file** (different size or mod time) → add to upload queue, archive old version on NAS
- **Unchanged file** → skip
- **Missing file** (deleted locally) → do NOTHING (never delete from NAS)

### Priority Queue for Uploads

Files are uploaded in priority order, not file order:

| Priority | File Types | Criteria |
|---|---|---|
| 1 (first) | Documents, spreadsheets, text files | Small, important |
| 2 | Images, presentations, PDFs | Medium size |
| 3 (last) | Videos, project files, archives | Large, can wait |

**Max file size: 4 GB** per single HTTP upload — QNAP API limitation.
- Files ≤ 4 GB → normal upload via priority queue
- Files > 4 GB → use **chunked upload** (split into ≤ 4 GB chunks, upload sequentially, NAS reassembles). Chunked upload has no practical size limit and supports resuming failed chunks.
- If chunked upload fails entirely → report to dashboard as alert: "Upload failed: video.mov (6.2 GB)"
- Dashboard shows failed-large-files count in user's detail page

### Handling File Already on NAS

| Scenario | Action |
|---|---|
| File on NAS with same size and mod time | Skip — already backed up |
| File on NAS with different size or mod time | Move old to `.history/`, upload new |
| File not on NAS | Create folder structure if needed, upload |

---

## 9. NAS Folder Structure

### Dedicated Share: `/Backups`

On the QNAP, create one dedicated shared folder called **Backups**. All employee backups live inside it:

```
/Backups/                          ← Dedicated NAS share (one share, one set of permissions)
  mehdi/                           ← Per-user folder (set during approval)
    Documents/
      report.docx                  ← latest version
      budget.xlsx                  ← latest version
      presentation.pptx            ← latest version
      .history/
        report_20260601.docx       ← old version from June 1
        report_20260530.docx       ← old version from May 30
        budget_20260515.xlsx       ← old version from May 15
    Desktop/
      notes.txt                    ← latest version
      .history/
        notes_20260528.txt         ← old version
    Downloads/
      invoice.pdf                  ← latest version
    Pictures/
      vacation.jpg                 ← latest version
      .history/
        vacation_20260520.jpg      ← old version (if photo was edited)
  sarah/
    Documents/
    Desktop/
    Downloads/
    Pictures/
  john/
    Documents/
    ...
```

### Why a Dedicated Share?

| | Dedicated `/Backups` share | Inside existing share (e.g., `/Public`) |
|---|---|---|
| Permissions | Easy — one share, one set of permissions | Mixed with other stuff, messy |
| Access control | Can restrict who can browse this share | Anyone with `/Public` access sees backups |
| Quota | Can set a quota per share if needed | Shares quota with everything else |
| Clean | Only backups, nothing else | Cluttered |
| Volume info | Dashboard can check this share's size specifically | Harder to isolate backup storage |

### Rules

| Rule | Detail |
|---|---|
| Dedicated share | All backups go into the `/Backups` share on the NAS |
| Per-user folder | Each employee gets their own folder: `/Backups/{username}/` |
| Latest version | Always at the expected path — easy to find |
| Old versions | Moved to `.history/` with date suffix (`_YYYYMMDD`) |
| Never delete | `.history/` files are kept forever |
| Renamed/moved files | If user moves file from Documents to Desktop, agent uploads it to Desktop on NAS. Old copy in Documents stays (never delete). Simpler than hash dedup. |
| Deleted files | If user deletes file locally, NAS copy stays untouched |

---

## 10. NAS API Usage

### Authentication

```
Login:    GET /cgi-bin/authLogin.cgi?user=backup-mehdi&pwd={base64_password}&serviceKey=1
          → Parse XML response for authSid
          (Each agent uses its own per-employee NAS account)
Check:    GET /cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid={sid}
Re-login: If SID expired, login again
Logout:   GET /cgi-bin/authLogin.cgi?logout=1&sid={sid}
```

### Folder Operations

```
Create folder: GET /cgi-bin/filemanager/utilRequest.cgi?func=createdir&sid={sid}&dest_folder={name}&dest_path={path}
List folder:   GET /cgi-bin/filemanager/utilRequest.cgi?func=get_list&sid={sid}&path={path}&limit=10000&start=0&show_hidden=1
Check file:    GET /cgi-bin/filemanager/utilRequest.cgi?func=stat&sid={sid}&path={parent}&file_name={name}&file_total=1
```

### File Upload

```
POST /cgi-bin/filemanager/utilRequest.cgi?func=upload_file&sid={sid}&dest_path={/Backups/mehdi/Documents}
Content-Type: multipart/form-data
Body: file attached

⚠️ MAX FILE SIZE: 4 GB per single HTTP upload — QNAP API limitation.
  - Files ≤ 4 GB: upload normally
  - Files > 4 GB: use chunked upload (split into ≤ 4 GB chunks, upload sequentially, NAS reassembles)
  - Chunked upload has no practical size limit and supports resuming failed chunks

⚠️ This endpoint needs to be verified on the actual NAS before building.
If HTTP upload doesn't work reliably, fallback options:
  - WebDAV (QNAP supports this natively, Go has WebDAV client libraries)
  - SMB/CIFS (native file sharing, Go has `smb` libraries)
```

### Volume / Storage Info

```
GET /cgi-bin/filemanager/utilRequest.cgi?func=get_tree&sid={sid}&is_iso=0&node=vol_root
→ Returns capacity, free_size, used_size per volume in GB
```

---

## 11. Staggered Backup Schedule

60 employees split into 6 groups of 10:

| Group | Backup Start | PCs |
|---|---|---|
| 1 | 9:00 AM | PCs 1-10 |
| 2 | 9:15 AM | PCs 11-20 |
| 3 | 9:30 AM | PCs 21-30 |
| 4 | 9:45 AM | PCs 31-40 |
| 5 | 10:00 AM | PCs 41-50 |
| 6 | 10:15 AM | PCs 51-60 |

Each group's backup typically finishes in 5-10 minutes (incremental = only changed files). By the time group 2 starts, group 1 is done. NAS never handles more than ~10 concurrent uploads.

Schedule is assigned automatically on approval (round-robin). Admin can change if needed.

---

## 12. First-Time Backup (Initial Bulk Upload)

### The Challenge

- 60 employees, first time backing up
- Average admin employee: ~2-5 GB of documents
- Media team (5-10 people): ~20-50 GB each
- Total estimated: 300-500 GB

### Phased Rollout Plan

```
Week 1: Install agent on PCs 1-15, staggered over the week
  → Monday: PCs 1-5 (initial backup runs all day)
  → Tuesday: PCs 6-10
  → Wednesday: PCs 11-15

Week 2: Install agent on PCs 16-30
Week 3: Install agent on PCs 31-45
Week 4: Install agent on PCs 46-60
```

After initial backup, each employee is on tiny incremental backups forever (~few MB per day).

### First Backup Mode

- Throttled bandwidth during initial backup (10 MB/s per agent)
- Dashboard shows progress: "Mehdi — Initial: 12/45 GB (27%)"
- Agent sends notification to dashboard when first backup is complete
- Then switches to normal incremental mode automatically

---

## 13. Edge Cases & Error Handling

### Mid-Backup Failure

| Scenario | Handling |
|---|---|
| Network drops mid-upload | Stop, save state, wait for network, resume from checkpoint |
| Agent crashes mid-backup | On restart, check state file, resume from last checkpoint |
| Partial file on NAS | Compare size: if NAS file size ≠ local file size, re-upload |
| Power loss | State file persists on disk, resume on reboot |

Agent maintains a **state file** tracking exactly which files were successfully uploaded. On restart, it picks up where it left off — never re-uploading files already confirmed on the NAS.

### File Locked / In Use

| OS | Behavior |
|---|---|
| Windows | File may be locked (Access Denied). Skip, add to retry queue. Try again next backup cycle. After 3 consecutive failures, report to dashboard as alert. |
| macOS | Files are usually readable even when open. If locked, same retry logic. |

Future improvement: Use VSS (Volume Shadow Copy Service) on Windows to read locked files.

### Laptop Sleeps Mid-Backup

- Agent stops, state is saved
- On wake: agent detects "I was mid-backup", resumes from checkpoint
- Re-verifies the last file that was uploading (might be partial on NAS)

### NAS Out of Space

- Pre-check: agent asks dashboard for available space before starting
- If not enough space → report to dashboard, skip this backup
- If space runs out mid-upload → stop, report what failed
- Dashboard alerts admin at 80%, 90%, 95% capacity thresholds
- With 20 TB, this is unlikely but should be handled

### Huge Files (Media Team)

- **4 GB max per single HTTP upload** — QNAP API limitation
- Files > 4 GB use **chunked upload** (split into chunks, upload sequentially, NAS reassembles). No practical size limit with chunked upload.
- Priority queue ensures small docs are uploaded first
- Large files (including chunked) upload after everything else
- No file type exclusions by default (admin can configure if needed)

### Clock Drift

- Agent never uses its own clock for timestamps
- All timestamps come from the dashboard server
- Agent says "I just backed up" → dashboard timestamps it

### Two Employees Same Username

- Dashboard detects duplicate username on approval
- Auto-renames second user's folder (e.g., `mehdi2`)
- Admin can change the folder name during approval

### Employee Renames/Moves a File

- Agent sees "new file" in destination folder → upload it
- Agent sees "missing file" in source folder → do nothing (never delete from NAS)
- Result: NAS has both copies
- Slightly wasteful on storage, but with 20 TB it's fine
- Simple > clever — no hash dedup complexity

---

## 14. Retry Logic

```
For any failed operation:

1. Immediate retry → wait 5 seconds, try once more
2. If still fails → add to retry queue, continue with next file
3. Retry queue items → attempted on next backup cycle
4. After 3 consecutive failures for the same file → report to dashboard as alert
5. File is never abandoned — it stays in the retry queue indefinitely
```

---

## 15. System Tray Interface

### What the Employee Sees

A small tray icon with a popup on hover:

```
┌─────────────────────┐
│  ✅ Backup up to date │
│  Last: 2:34 PM       │
│  Next: 6:00 PM       │
└─────────────────────┘
```

Or during backup:

```
┌─────────────────────┐
│  🔄 Backing up...    │
│  14 of 23 files      │
└─────────────────────┘
```

Or if there's an error:

```
┌─────────────────────┐
│  ⚠️ Backup delayed   │
│  Network unavailable │
└─────────────────────┘
```

### Right-Click Menu

```
┌─────────────────────┐
│  Status: Up to date  │
│  Last: 2:34 PM       │
│─────────────────────│
│  About               │
└─────────────────────┘
```

**No pause button. No settings. No configuration. No exit option.** The employee can see status and that's it.

### Icon States

| Icon | Meaning |
|---|---|
| 🟢 Green | Backup up to date |
| 🟡 Yellow | Backup in progress |
| 🔴 Red | Backup failed / error |
| ⚪ Gray | Not on office network / waiting for approval |

---

## 16. Auto-Update

### How It Works

```
1. Admin uploads new agent binary to dashboard
   - backup-agent-v1.2.0-windows.exe
   - backup-agent-v1.2.0-macos

2. Admin clicks [ Push to All ] or [ Push to Selected ]

3. Next agent heartbeat:
   Dashboard response includes:
   "new_version": "1.2.0",
   "download_url": "http://dashboard:3000/api/updates/backup-agent-v1.2.0-windows.exe",
   "checksum": "sha256:abc123..."

4. Agent downloads new binary in the background (while continuing to run)

5. Agent verifies checksum

6. Agent replaces itself:
   a. Rename current exe → backup-agent-old.exe
   b. Write new exe → backup-agent.exe
   c. Restart
   d. If startup fails → auto-rollback to backup-agent-old.exe

7. Agent reports to dashboard: "Updated to v1.2.0 ✅"
```

### Rollback Safety

If the new version fails to start:
- Old version is still on disk as `backup-agent-old.exe`
- A tiny watcher process detects the crash and renames old version back
- Agent boots into old version and reports: "Update to v1.2.0 failed, rolled back to v1.1.0"

### Dashboard Update View

```
🔄 Agent Updates
  Current: v1.2.0  |  Latest: v1.2.0

  Deployment status:
  ✅ v1.2.0 — 55/60 agents updated
  ⏳ v1.2.0 — 3 agents downloading
  ⚠️ v1.2.0 — 2 agents failed (will retry)

  [ Push New Version ]
```

---

## 17. Auto-Start on Boot

| OS | Method |
|---|---|
| Windows | Registry key: `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run` or Startup folder shortcut |
| macOS | LaunchAgent plist in `~/Library/LaunchAgents/` |

Agent starts silently on boot/login. No window, no splash screen. Just the tray icon.

### Crash Recovery

| OS | Method |
|---|---|
| Windows | Agent registers itself as restartable — Windows auto-restarts on crash |
| macOS | LaunchAgent `KeepAlive = true` — macOS auto-restarts on crash |

If the agent crashes repeatedly, the dashboard will notice missing heartbeats and flag it.

---

## 18. Logging

### Local Log File

Agent writes a log file locally on the employee's PC:

| OS | Log Path |
|---|---|
| Windows | `C:\ProgramData\BackupAgent\agent.log` |
| macOS | `/usr/local/var/log/backup-agent.log` |

### Log Format

```
[2026-06-02 14:32:01] INFO  Backup started
[2026-06-02 14:32:02] INFO  Scanning /Documents... found 12 changes
[2026-06-02 14:32:05] INFO  Uploading report.docx (45 KB) ✅
[2026-06-02 14:32:06] INFO  Uploading budget.xlsx (120 KB) ✅
[2026-06-02 14:32:15] WARN  File locked: presentation.pptx — skipping
[2026-06-02 14:32:16] INFO  Scanning /Desktop... found 3 changes
[2026-06-02 14:32:18] INFO  Uploading notes.txt (2 KB) ✅
[2026-06-02 14:32:20] INFO  Backup complete: 14 uploaded, 1 skipped, 3.2 MB total
[2026-06-02 14:32:20] INFO  Sending log to dashboard...
[2026-06-02 14:32:20] INFO  Log sent ✅
```

### Sending Logs to Dashboard

- After each backup session (success or failure), agent sends the log content to the dashboard in one HTTP POST
- NOT live streaming — batch send after backup is done
- Dashboard stores the log and displays it on the user's detail page
- If dashboard is unreachable, agent keeps the log locally and sends it next time

### Log Rotation

- Local log file rotates at 10 MB
- Keep last 5 log files locally
- Full history is on the dashboard

---

## 19. Dashboard API Communication

All agent-to-dashboard communication goes through the **Dashboard REST API** (HTTP). The dashboard is the central hub — the agent never stores anything in the dashboard's database directly; it sends data via API endpoints and the dashboard handles persistence.

### API Endpoints (Agent → Dashboard)

| Endpoint | Method | Purpose | When |
|---|---|---|---|
| `/api/agent/register` | POST | New device registration | First install |
| `/api/agent/heartbeat` | POST | Heartbeat + status | Every 5 minutes |
| `/api/agent/backup-log` | POST | Send backup session log | After each backup |
| `/api/agent/backup-result` | POST | Backup summary (files uploaded, size, errors) | After each backup |
| `/api/agent/metadata` | POST | PC specs, OS info, disk space | On startup + daily |
| `/api/agent/config` | GET | Fetch current config (folders, schedule, NAS creds) | On startup + each heartbeat |
| `/api/agent/update-check` | GET | Check for new agent version | Each heartbeat |
| `/api/agent/update-download` | GET | Download new agent binary | When update available |

### Heartbeat Payload

Agent sends a heartbeat to the dashboard every **5 minutes** while on the office network:

```json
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
```

### Registration Payload (First Install)

```json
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
```

### Backup Log Payload

```json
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
  "log_text": "[2026-06-02 14:32:01] INFO  Backup started\n[2026-06-02 14:32:02] INFO  Scanning /Documents... found 12 changes\n..."
}
```

### Backup Result Summary Payload

```json
{
  "uuid": "a7f3b2c1-4d5e-...",
  "session_id": "backup-20260602-143201",
  "status": "completed",
  "files_uploaded": 23,
  "bytes_uploaded": 4500000,
  "duration_seconds": 19,
  "is_first_backup": false
}
```

### Metadata Payload

```json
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
```

### Config Response (Dashboard → Agent)

When agent calls `GET /api/agent/config`, dashboard returns:

```json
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

If `approved: false`, the agent goes into waiting mode and retries later.

### Dashboard Auto-Status (Based on Heartbeat)

| Heartbeat | Dashboard Status |
|---|---|
| Within 24 hours | 🟢 Active |
| 1-7 days missing | 🟡 Warning |
| 7+ days missing | 🔴 Inactive |

All automatic. No manual action needed. If agent comes back online, status goes back to 🟢 automatically.

---

## 20. Employee Offboarding

When an employee leaves the company:

1. IT resets their PC → agent is gone → heartbeat stops
2. Dashboard automatically shows: 🔴 MEHDI-PC — Inactive
3. Agent UUID is effectively revoked (if it ever reconnects, it's rejected — PC was wiped)
4. Backup folder `/Backups/mehdi/` stays on NAS forever
5. History, logs, everything — preserved in dashboard
6. Mehdi's storage still counts in KPIs
7. No manual "mark inactive" action needed — it's automatic based on heartbeat

---

## 21. Agent Configuration (Received from Dashboard)

After approval, the agent receives its configuration from the dashboard:

```json
{
  "uuid": "a7f3b2c1-4d5e-...",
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
  "dashboard_url": "http://10.1.60.XXX:3000",
  "latest_version": "1.0.0"
}
```

Agent saves this locally and refreshes it on each heartbeat. If admin changes config in dashboard, agent picks it up automatically.

---

## 22. Build & Distribution

### Build Commands

```bash
# Windows binary
GOOS=windows GOARCH=amd64 go build -o backup-agent.exe ./cmd/agent

# macOS binary
GOOS=darwin GOARCH=amd64 go build -o backup-agent ./cmd/agent

# macOS (Apple Silicon)
GOOS=darwin GOARCH=arm64 go build -o backup-agent-arm64 ./cmd/agent
```

### Distribution

| File | Target | Size (estimated) |
|---|---|---|
| `backup-agent.exe` | Windows PCs | ~10 MB |
| `backup-agent` | macOS Intel | ~10 MB |
| `backup-agent-arm64` | macOS Apple Silicon | ~10 MB |

Zero dependencies. Just copy and run.

### Installation (by IT)

1. Copy binary to PC
2. Run once with `--install` flag (sets up auto-start, generates UUID, registers with dashboard)
3. Agent starts, admin approves on dashboard
4. First backup begins

---

## 23. Pending Verification

| # | Item | Status |
|---|---|---|
| 1 | QNAP upload API endpoint — needs testing on actual NAS | ⏳ Mehdi checking |
| 2 | QNAP 4 GB file size limit — confirmed, but chunked upload available (no size limit) | ✅ Confirmed |
| 3 | QNAP allows multiple concurrent sessions per user — no hard limit, SIDs don't invalidate each other | ✅ Confirmed |
| 4 | QNAP no API rate limiting — no requests-per-minute cap | ✅ Confirmed |
| 5 | Per-employee NAS accounts — dashboard auto-creates `backup-{username}` on approval | ✅ Confirmed |
| 6 | QNAP user management API — needs verification (dashboard must create NAS accounts programmatically) | ⏳ To verify |
| 7 | Dashboard uses separate read-only NAS account (`backup-dashboard`) for storage queries | ✅ Confirmed |
| 8 | All other API endpoints documented in QNAP_API_Guide.md | ✅ Confirmed |
| 9 | Dashboard API endpoints — will be defined in Dashboard specification | 📝 Pending |

If HTTP upload doesn't work reliably:
- **Fallback A:** WebDAV (QNAP supports natively, Go has WebDAV client libraries)
- **Fallback B:** SMB/CIFS (native file sharing, Go has `smb` libraries)

For files larger than 4 GB:
- Use chunked upload (split into ≤ 4 GB chunks, upload sequentially, NAS reassembles)
- Chunked upload supports resuming failed chunks
- No practical size limit with chunked upload

---

*This specification covers the backup agent only. Dashboard specification will be created separately.*
*Based on QNAP QTS File Station HTTP API v5 — NAS: http://10.1.60.200:8080*
