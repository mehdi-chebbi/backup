import { queryOne, query } from '../db';

// ─── Types ─────────────────────────────────────────────────────────

interface NasConfig {
  url: string;
  user: string;
  password: string;
}

interface NasSid {
  sid: string;
  obtainedAt: number;
}

// ─── In-memory SID cache ───────────────────────────────────────────

let cachedSid: NasSid | null = null;
const SID_TTL_MS = 10 * 60 * 1000; // 10 minutes (QNAP SIDs expire after inactivity)

// ─── Get NAS config from DB ────────────────────────────────────────

export async function getNasConfig(): Promise<NasConfig> {
  const settings = await queryOne<{
    nas_url: string;
    nas_dashboard_user: string;
    nas_dashboard_password: string;
  }>("SELECT nas_url, nas_dashboard_user, nas_dashboard_password FROM settings WHERE id = 'main'");

  return {
    url: settings?.nas_url || 'http://10.1.60.200:8080',
    user: settings?.nas_dashboard_user || 'mehdi',
    password: settings?.nas_dashboard_password || 'azeqsdwxc123',
  };
}

// ─── Login to NAS ──────────────────────────────────────────────────

export async function nasLogin(config?: NasConfig): Promise<string> {
  const cfg = config || (await getNasConfig());
  const pass = Buffer.from(cfg.password).toString('base64');

  const url = `${cfg.url}/cgi-bin/authLogin.cgi?user=${encodeURIComponent(cfg.user)}&pwd=${encodeURIComponent(pass)}&serviceKey=1`;

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`NAS login HTTP error: ${resp.status}`);
  }

  const text = await resp.text();

  // Parse XML response
  const authPassedMatch = text.match(/<authPassed>(?:<!\[CDATA\[)?(\d+)(?:\]\]>)?<\/authPassed>/);
  const authSidMatch = text.match(/<authSid>(?:<!\[CDATA\[)?([^<]+?)(?:\]\]>)?<\/authSid>/);

  if (!authPassedMatch || authPassedMatch[1] !== '1') {
    throw new Error('NAS login failed: invalid credentials');
  }

  if (!authSidMatch) {
    throw new Error('NAS login failed: no SID in response');
  }

  const sid = authSidMatch[1];
  cachedSid = { sid, obtainedAt: Date.now() };

  return sid;
}

// ─── Get valid SID (login if needed) ───────────────────────────────

export async function getSid(): Promise<string> {
  // Check cached SID
  if (cachedSid && Date.now() - cachedSid.obtainedAt < SID_TTL_MS) {
    // Validate it
    const valid = await checkSid(cachedSid.sid);
    if (valid) {
      return cachedSid.sid;
    }
    // Expired, re-login
  }

  return nasLogin();
}

// ─── Check if SID is valid ─────────────────────────────────────────

export async function checkSid(sid: string): Promise<boolean> {
  try {
    const cfg = await getNasConfig();
    const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid=${sid}`;
    const resp = await fetch(url);
    if (!resp.ok) return false;

    const data = await resp.json() as { status?: number };
    return data.status === 1;
  } catch {
    return false;
  }
}

// ─── Check NAS availability ────────────────────────────────────────

export async function checkNasAvailability(): Promise<boolean> {
  try {
    const cfg = await getNasConfig();
    const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid=test`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    // Any response means NAS is reachable (even an error status means it's online)
    return resp.ok || resp.status === 400;
  } catch {
    return false;
  }
}

// ─── Logout from NAS ───────────────────────────────────────────────

export async function nasLogout(sid?: string): Promise<void> {
  try {
    const cfg = await getNasConfig();
    const sidToUse = sid || cachedSid?.sid;
    if (sidToUse) {
      await fetch(`${cfg.url}/cgi-bin/authLogin.cgi?logout=1&sid=${sidToUse}`);
    }
  } catch {
    // Ignore logout errors
  } finally {
    cachedSid = null;
  }
}

// ─── List shares ───────────────────────────────────────────────────

export async function listShares(): Promise<string[]> {
  const cfg = await getNasConfig();
  const sid = await getSid();
  const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=get_tree&sid=${sid}&is_iso=0&node=share_root`;

  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`NAS list shares error: ${resp.status}`);

  const data = await resp.json() as Array<{ folder?: string; text?: string }>;
  return data.map((item) => item.folder || item.text || '').filter(Boolean);
}

// ─── Get volume info ───────────────────────────────────────────────

export async function getVolumes(): Promise<Array<{
  volume_name: string;
  capacity: number;
  free_size: number;
  used_size: number;
  volume_unit: string;
}>> {
  const cfg = await getNasConfig();
  const sid = await getSid();
  const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=get_tree&sid=${sid}&is_iso=0&node=vol_root`;

  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`NAS get volumes error: ${resp.status}`);

  const data = await resp.json() as Array<{
    volume_name: string;
    capacity: number;
    free_size: number;
    used_size: number;
    volume_unit: string;
  }>;

  return data;
}

// ─── List folder contents ──────────────────────────────────────────

export async function listFolder(path: string): Promise<{
  total: number;
  datas: Array<{
    filename: string;
    isfolder: number;
    filesize: string;
    mt: string;
  }>;
}> {
  const cfg = await getNasConfig();
  const sid = await getSid();
  const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=get_list&sid=${sid}&path=${encodeURIComponent(path)}&limit=10000&start=0&show_hidden=0`;

  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`NAS list folder error: ${resp.status}`);

  return resp.json() as Promise<{
    total: number;
    datas: Array<{
      filename: string;
      isfolder: number;
      filesize: string;
      mt: string;
    }>;
  }>;
}

// ─── Get folder size (recursive) ───────────────────────────────────

export async function getFolderSize(path: string): Promise<{ bytes: number; fileCount: number }> {
  try {
    const result = await listFolder(path);

    let totalBytes = 0;
    let totalFiles = 0;

    for (const item of result.datas) {
      if (item.isfolder === 1) {
        // Recurse into subfolder
        const subResult = await getFolderSize(`${path}/${item.filename}`);
        totalBytes += subResult.bytes;
        totalFiles += subResult.fileCount;
      } else {
        totalBytes += parseInt(item.filesize || '0', 10);
        totalFiles += 1;
      }
    }

    return { bytes: totalBytes, fileCount: totalFiles };
  } catch {
    return { bytes: 0, fileCount: 0 };
  }
}

// ─── Create folder on NAS ──────────────────────────────────────────

export async function createFolder(parentPath: string, folderName: string): Promise<boolean> {
  try {
    const cfg = await getNasConfig();
    const sid = await getSid();
    const url = `${cfg.url}/cgi-bin/filemanager/utilRequest.cgi?func=createdir&sid=${sid}&dest_folder=${encodeURIComponent(folderName)}&dest_path=${encodeURIComponent(parentPath)}`;

    const resp = await fetch(url);
    if (!resp.ok) return false;

    const data = await resp.json() as { status?: number };
    return data.status === 1;
  } catch {
    return false;
  }
}

// ─── Test connection ───────────────────────────────────────────────

export async function testConnection(url: string, user: string, password: string): Promise<{
  success: boolean;
  message: string;
}> {
  try {
    const pass = Buffer.from(password).toString('base64');
    const loginUrl = `${url}/cgi-bin/authLogin.cgi?user=${encodeURIComponent(user)}&pwd=${encodeURIComponent(pass)}&serviceKey=1`;

    const resp = await fetch(loginUrl, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) {
      return { success: false, message: `HTTP error: ${resp.status}` };
    }

    const text = await resp.text();
    const authPassedMatch = text.match(/<authPassed>(?:<!\[CDATA\[)?(\d+)(?:\]\]>)?<\/authPassed>/);

    if (authPassedMatch && authPassedMatch[1] === '1') {
      // Logout immediately
      const authSidMatch = text.match(/<authSid>(?:<!\[CDATA\[)?([^<]+?)(?:\]\]>)?<\/authSid>/);
      if (authSidMatch) {
        await fetch(`${url}/cgi-bin/authLogin.cgi?logout=1&sid=${authSidMatch[1]}`);
      }
      return { success: true, message: 'Connection successful' };
    }

    return { success: false, message: 'Invalid credentials' };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, message: `Connection failed: ${msg}` };
  }
}
