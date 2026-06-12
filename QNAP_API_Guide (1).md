# QNAP QTS File Station API — Complete Developer Guide
> Tailored for building a folder-size dashboard app
> Base URL: `http://10.1.60.200:8080`

---

## 1. Authentication

All API calls require a **session ID (sid)**. You get it by logging in.

### Login
```
GET /cgi-bin/authLogin.cgi?user={username}&pwd={base64_password}&serviceKey=1
```

The password must be **base64-encoded**.

**PowerShell:**
```powershell
$pass = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes("yourpassword"))
$resp = Invoke-WebRequest -Uri "http://10.1.60.200:8080/cgi-bin/authLogin.cgi?user=mehdi&pwd=$pass&serviceKey=1"
[xml]$xml = $resp.Content
$sid = $xml.QDocRoot.authSid
```

**JavaScript (fetch):**
```javascript
const pass = btoa("yourpassword");
const resp = await fetch(`http://10.1.60.200:8080/cgi-bin/authLogin.cgi?user=mehdi&pwd=${pass}&serviceKey=1`);
const text = await resp.text();
const parser = new DOMParser();
const xml = parser.parseFromString(text, "text/xml");
const sid = xml.querySelector("authSid").textContent;
```

**Response fields to check:**
| Field | Meaning |
|-------|---------|
| `authPassed` | `1` = success, `0` = fail |
| `authSid` | Your session token — save this! |
| `isAdmin` | `1` = admin user |
| `username` | Logged-in username |

> ⚠️ **SID expires** after inactivity. Re-login or call `check_sid` to validate before requests.

---

### Check if SID is still valid
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid={sid}
```

Returns server info + status. If `status != 1`, the session expired — re-login.

---

### Logout
```
GET /cgi-bin/authLogin.cgi?logout=1&sid={sid}
```

Always logout when done to free the session on the NAS.

---

## 2. Base URL Pattern

All File Station operations go through:
```
http://IP:8080/cgi-bin/filemanager/utilRequest.cgi?func={FUNCTION}&sid={SID}&...params
```

All responses are **JSON**.

---

## 3. Browsing & Listing

### List all top-level shares (root)
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=get_tree&sid={sid}&is_iso=0&node=share_root
```

Returns an array of shares like `/home`, `/Multimedia`, `/Public`.

**node options:**
| node value | What it lists |
|------------|--------------|
| `share_root` | All shared folders |
| `vol_root` | Volume list with capacity info |
| `recycle_root` | Recycle bin |
| `/Multimedia` | Subfolders inside Multimedia |

---

### List files and folders inside a path
```
GET /cgi-bin/filemanager/utilRequest.cgi
  ?func=get_list
  &sid={sid}
  &path={/share/subfolder}
  &limit=100
  &start=0
  &sort=filename
  &dir=ASC
  &show_hidden=1
```

**Parameters:**
| Param | Options | Notes |
|-------|---------|-------|
| `path` | `/Multimedia/test-mehdi` | Full path from share root |
| `limit` | any int | Max items to return. Use `10000` to get all |
| `start` | `0` | Offset for pagination |
| `sort` | `filename`, `filesize`, `mt` | Sort field |
| `dir` | `ASC`, `DESC` | Sort direction |
| `show_hidden` | `0` or `1` | Include hidden files |

**Response:**
```json
{
  "total": 5,
  "real_total": 5,
  "datas": [
    {
      "filename": "myfile.tar",
      "isfolder": 0,
      "filesize": "45941545",
      "owner": "mehdi",
      "group": "everyone",
      "mt": "2026/04/30 13:21:34",
      "privilege": "666"
    }
  ]
}
```

> `filesize` is always a **string** in bytes. Parse it to int before doing math.
> `isfolder: 1` = directory, `isfolder: 0` = file.

---

### Get file/folder metadata (stat)
```
GET /cgi-bin/filemanager/utilRequest.cgi
  ?func=stat
  &sid={sid}
  &path={parent_path}
  &file_name={name}
  &file_total=1
```

**Example** — stat on `/Multimedia/test-mehdi`:
```
?func=stat&sid=xxx&path=/Multimedia&file_name=test-mehdi&file_total=1
```

> ⚠️ `filesize` on a folder returns `4096` (Linux directory entry), NOT the real content size.
> To get real folder size: use `get_list` and sum the `filesize` of all items.

---

## 4. Getting Folder Sizes (The Key Part for Your Dashboard)

### Method A — Sum direct children
Fast, one API call, only counts direct children (not recursive).

```javascript
async function getFolderSize(sid, path) {
  const url = `http://10.1.60.200:8080/cgi-bin/filemanager/utilRequest.cgi` +
    `?func=get_list&sid=${sid}&path=${encodeURIComponent(path)}&limit=10000&start=0&show_hidden=1`;
  const resp = await fetch(url);
  const data = await resp.json();
  const totalBytes = data.datas.reduce((sum, item) => sum + parseInt(item.filesize || 0), 0);
  return { bytes: totalBytes, count: data.total };
}
```

### Method B — Recursive (for deeply nested folders)
Call `get_list` on each subfolder recursively. Slower but accurate for nested structures.

```javascript
async function getFolderSizeRecursive(sid, path) {
  const url = `http://10.1.60.200:8080/cgi-bin/filemanager/utilRequest.cgi` +
    `?func=get_list&sid=${sid}&path=${encodeURIComponent(path)}&limit=10000&start=0&show_hidden=1`;
  const resp = await fetch(url);
  const data = await resp.json();

  let total = 0;
  for (const item of data.datas) {
    if (item.isfolder === 1) {
      // Recurse into subfolder
      total += await getFolderSizeRecursive(sid, `${path}/${item.filename}`);
    } else {
      total += parseInt(item.filesize || 0);
    }
  }
  return total;
}
```

### Formatting sizes
```javascript
function formatSize(bytes) {
  if (bytes >= 1e12) return (bytes / 1e12).toFixed(2) + " TB";
  if (bytes >= 1e9)  return (bytes / 1e9).toFixed(2) + " GB";
  if (bytes >= 1e6)  return (bytes / 1e6).toFixed(2) + " MB";
  if (bytes >= 1e3)  return (bytes / 1e3).toFixed(2) + " KB";
  return bytes + " B";
}
```

---

## 5. Volume / Disk Info

To show disk usage (total vs free) in your dashboard:

### Get volume list with capacity
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=get_tree&sid={sid}&is_iso=0&node=vol_root
```

Returns capacity, free_size, used_size per volume in GB.

**Response example:**
```json
[{
  "volume_name": "DataVol2",
  "capacity": 644,
  "free_size": 300,
  "used_size": 344,
  "volume_unit": "GB",
  "volume_status": 0
}]
```

Use this for the overall disk usage bar in your dashboard.

---

## 6. Other Useful Operations

### Create a folder
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=createdir&sid={sid}&dest_folder={name}&dest_path={path}
```

### Rename
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=rename&sid={sid}&path={path}&source_name={old}&dest_name={new}
```

### Delete
```
GET /cgi-bin/filemanager/utilRequest.cgi?func=delete&sid={sid}&path={path}&file_name={name}&file_total=1
```

### Copy
```
GET /cgi-bin/filemanager/utilRequest.cgi
  ?func=copy
  &sid={sid}
  &source_file={name}
  &source_total=1
  &source_path={from_path}
  &dest_path={to_path}
  &mode=1
```
`mode`: `0` = overwrite, `1` = skip if exists, `2` = auto-rename

### Move
```
GET /cgi-bin/filemanager/utilRequest.cgi
  ?func=move&sid={sid}
  &source_file={name}&source_total=1
  &source_path={from}&dest_path={to}&mode=1
```

---

## 7. Upload a File

### Upload endpoint
```
POST /cgi-bin/filemanager/utilRequest.cgi?func=upload&type=standard&sid={sid}&dest_path={dest_path}&overwrite=1&progress=-{ShareName}-{filename}
```

**Parameters:**
| Param | Value | Notes |
|-------|-------|-------|
| `func` | `upload` | Upload function |
| `type` | `standard` | Upload type |
| `sid` | session ID | From login |
| `dest_path` | `/Multimedia/test-mehdi` | Target folder on NAS |
| `overwrite` | `1` | Overwrite if file exists, `0` to skip |
| `progress` | `-Multimedia-ta.html` | Format: `-{ShareName}-{filename}` (share name only, no subfolder path) |

**Request body:** multipart/form-data with a `file` field containing the file binary.

**Python example:**
```python
filename = "ta.html"
dest_path = "/Multimedia/test-mehdi"
progress = "-Multimedia-" + filename  # Share name only, no subfolder

url = f"http://10.1.60.200:8080/cgi-bin/filemanager/utilRequest.cgi?func=upload&type=standard&sid={sid}&dest_path={dest_path}&overwrite=1&progress={progress}"

with open("ta.html", "rb") as f:
    resp = requests.post(url, files={"file": (filename, f, "application/octet-stream")})
    print(resp.json())
```

**JavaScript (fetch) example:**
```javascript
async function uploadFile(sid, file, destPath) {
  const filename = file.name;
  // Extract share name from destPath (e.g. "/Multimedia/test-mehdi" → "Multimedia")
  const shareName = destPath.split("/").filter(Boolean)[0];
  const progress = `-${shareName}-${filename}`;

  const url = `${baseUrl}/cgi-bin/filemanager/utilRequest.cgi?func=upload&type=standard&sid=${sid}&dest_path=${encodeURIComponent(destPath)}&overwrite=1&progress=${progress}`;

  const formData = new FormData();
  formData.append("file", file);

  const resp = await fetch(url, { method: "POST", body: formData });
  return resp.json();
}
```

> ⚠️ The `progress` parameter uses only the **share name** (top-level folder), not the full subfolder path. For example, uploading to `/Multimedia/test-mehdi/ta.html` uses `progress=-Multimedia-ta.html`.

---

## 8. Status Codes

All responses include a `status` field:

| Status | Meaning |
|--------|---------|
| `1` | Success |
| `0` | Unknown error |
| `2` | File/folder already exists |
| `4` | Permission denied |
| `5` | File not found |
| `33` | Duplicate name |
| `64` | Remote login failed |

---

## 9. Session Management Tips for Your Dashboard

Since SIDs expire, here's a clean pattern for your app:

```javascript
class QNAPClient {
  constructor(baseUrl, username, password) {
    this.baseUrl = baseUrl;
    this.username = username;
    this.password = password;
    this.sid = null;
  }

  async login() {
    const pass = btoa(this.password);
    const resp = await fetch(
      `${this.baseUrl}/cgi-bin/authLogin.cgi?user=${this.username}&pwd=${pass}&serviceKey=1`
    );
    const text = await resp.text();
    const xml = new DOMParser().parseFromString(text, "text/xml");
    const authPassed = xml.querySelector("authPassed")?.textContent;
    if (authPassed !== "1") throw new Error("Login failed");
    this.sid = xml.querySelector("authSid")?.textContent;
    return this.sid;
  }

  async ensureSession() {
    if (!this.sid) await this.login();
    // Optionally: call check_sid here and re-login if expired
  }

  async getList(path) {
    await this.ensureSession();
    const url = `${this.baseUrl}/cgi-bin/filemanager/utilRequest.cgi` +
      `?func=get_list&sid=${this.sid}&path=${encodeURIComponent(path)}&limit=10000&start=0&show_hidden=1`;
    const resp = await fetch(url);
    return resp.json();
  }

  async getShares() {
    await this.ensureSession();
    const url = `${this.baseUrl}/cgi-bin/filemanager/utilRequest.cgi` +
      `?func=get_tree&sid=${this.sid}&is_iso=0&node=share_root`;
    const resp = await fetch(url);
    return resp.json();
  }

  async logout() {
    if (this.sid) {
      await fetch(`${this.baseUrl}/cgi-bin/authLogin.cgi?logout=1&sid=${this.sid}`);
      this.sid = null;
    }
  }
}

// Usage
const nas = new QNAPClient("http://10.1.60.200:8080", "mehdi", "azeqsdwxc123");
await nas.login();
const shares = await nas.getShares();
```

---

## 10. CORS Warning

If you're building a **browser-based** dashboard that calls the QNAP directly, you'll likely hit **CORS errors** because the NAS doesn't send CORS headers by default.

**Solutions:**
- Build the app as an **Electron app** or **local HTML file** (no CORS restriction)
- Run a small **Node.js/Python proxy** on your machine that forwards requests to the NAS
- Or use a browser extension that disables CORS (dev only)

The safest approach for a local dashboard: serve it from the NAS itself via the Web Server app, or use a proxy.

---

## 11. Quick Reference Cheat Sheet

| What | URL pattern |
|------|-------------|
| Login | `authLogin.cgi?user=X&pwd=base64(pass)&serviceKey=1` |
| Logout | `authLogin.cgi?logout=1&sid=X` |
| Check session | `utilRequest.cgi?func=check_sid&sid=X` |
| List shares | `utilRequest.cgi?func=get_tree&node=share_root&sid=X` |
| List volumes | `utilRequest.cgi?func=get_tree&node=vol_root&sid=X` |
| List folder | `utilRequest.cgi?func=get_list&path=/Share/Sub&sid=X` |
| Stat a file/folder | `utilRequest.cgi?func=stat&path=/Share&file_name=F&file_total=1&sid=X` |
| Create folder | `utilRequest.cgi?func=createdir&dest_path=/Share&dest_folder=new&sid=X` |
| Delete | `utilRequest.cgi?func=delete&path=/Share&file_name=F&file_total=1&sid=X` |
| Copy | `utilRequest.cgi?func=copy&source_path=X&dest_path=Y&source_file=F&source_total=1&mode=1&sid=X` |
| Move | `utilRequest.cgi?func=move&source_path=X&dest_path=Y&source_file=F&source_total=1&mode=1&sid=X` |
| Upload | `POST utilRequest.cgi?func=upload&type=standard&dest_path=X&overwrite=1&progress=-ShareName-file&sid=X` |

---

*Based on QNAP QTS File Station HTTP API v5 — Official QNAP documentation*
*Your NAS: http://10.1.60.200:8080*
