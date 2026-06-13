import cron from 'node-cron';
import { query, queryOne, queryAll } from '../db';
import { getNasConfig, checkNasAvailability, getVolumes, getFolderSize } from './nas';
import { notifyNasOffline, notifyStorageThreshold } from './email';

let syncRunning = false;
let volumeSyncJob: cron.ScheduledTask | null = null;
let availabilityJob: cron.ScheduledTask | null = null;

// ─── Sync NAS volumes ──────────────────────────────────────────────

async function syncVolumes(): Promise<void> {
  try {
    const volumes = await getVolumes();

    for (const vol of volumes) {
      // Convert to GB if unit is different
      let capacityGb = vol.capacity;
      let freeSizeGb = vol.free_size;
      let usedSizeGb = vol.used_size;

      if (vol.volume_unit === 'TB') {
        capacityGb *= 1024;
        freeSizeGb *= 1024;
        usedSizeGb *= 1024;
      }

      // Upsert volume
      await query(
        `INSERT INTO nas_volumes (volume_name, capacity_gb, free_size_gb, used_size_gb, last_synced)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (volume_name) DO UPDATE SET
           capacity_gb = EXCLUDED.capacity_gb,
           free_size_gb = EXCLUDED.free_size_gb,
           used_size_gb = EXCLUDED.used_size_gb,
           last_synced = NOW()`,
        [vol.volume_name, capacityGb, freeSizeGb, usedSizeGb]
      );

      // Check storage thresholds
      if (capacityGb > 0) {
        const usedPercent = Math.round((usedSizeGb / capacityGb) * 100);
        if (usedPercent >= 80) {
          notifyStorageThreshold(usedPercent, usedSizeGb, capacityGb)
            .catch(err => console.error('[Email] Storage threshold notification error:', err));
        }
      }
    }

    console.log(`[NAS Sync] Volumes synced: ${volumes.length}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[NAS Sync] Volume sync error:', msg);
  }
}

// ─── Sync per-agent folder sizes ───────────────────────────────────

async function syncAgentFolderSizes(): Promise<void> {
  try {
    const agents = await queryAll<{ uuid: string; backup_folder: string }>(
      "SELECT uuid, backup_folder FROM agents WHERE status = 'approved' AND backup_folder IS NOT NULL"
    );

    for (const agent of agents) {
      try {
        const result = await getFolderSize(agent.backup_folder);

        await query(
          `UPDATE agents SET
            nas_storage_used_bytes = $1,
            nas_file_count = $2,
            nas_storage_last_sync = NOW()
          WHERE uuid = $3`,
          [result.bytes, result.fileCount, agent.uuid]
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[NAS Sync] Folder size error for ${agent.uuid}:`, msg);
      }
    }

    console.log(`[NAS Sync] Agent folder sizes synced: ${agents.length}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[NAS Sync] Agent folder sync error:', msg);
  }
}

// ─── Full NAS sync ─────────────────────────────────────────────────

async function runFullSync(): Promise<void> {
  if (syncRunning) {
    console.log('[NAS Sync] Sync already running, skipping');
    return;
  }

  syncRunning = true;
  try {
    // Check availability first
    const online = await checkNasAvailability();
    await updateNasStatus(online);

    if (!online) {
      console.log('[NAS Sync] NAS offline, skipping sync');
      return;
    }

    await syncVolumes();
    await syncAgentFolderSizes();
  } finally {
    syncRunning = false;
  }
}

// ─── NAS availability check ────────────────────────────────────────

async function updateNasStatus(online: boolean): Promise<void> {
  try {
    const previous = await queryOne<{ nas_online: boolean }>(
      "SELECT nas_online FROM settings WHERE id = 'main'"
    );

    const wasOnline = previous?.nas_online ?? true;

    await query(
      "UPDATE settings SET nas_online = $1, nas_last_check = NOW() WHERE id = 'main'",
      [online]
    );

    // If NAS went offline
    if (wasOnline && !online) {
      console.log('[NAS Sync] ⚠️ NAS went offline');
      notifyNasOffline().catch(err => console.error('[Email] NAS offline notification error:', err));
    }

    // If NAS came back online
    if (!wasOnline && online) {
      console.log('[NAS Sync] ✅ NAS back online');
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[NAS Sync] Status update error:', msg);
  }
}

// ─── Start cron jobs ───────────────────────────────────────────────

export function startNasSync(): void {
  // Get sync interval from settings (default 30 min)
  // Volume + folder size sync: every 30 minutes
  volumeSyncJob = cron.schedule('*/30 * * * *', async () => {
    console.log('[NAS Sync] Starting scheduled sync...');
    await runFullSync();
  });

  // Availability check: every 5 minutes
  availabilityJob = cron.schedule('*/5 * * * *', async () => {
    const online = await checkNasAvailability();
    await updateNasStatus(online);
  });

  console.log('[NAS Sync] Cron jobs started (volumes: every 30min, availability: every 5min)');

  // Run initial sync after a short delay to let the server start
  setTimeout(async () => {
    console.log('[NAS Sync] Running initial sync...');
    await runFullSync();
  }, 5000);
}

// ─── Stop cron jobs ────────────────────────────────────────────────

export function stopNasSync(): void {
  if (volumeSyncJob) {
    volumeSyncJob.stop();
    volumeSyncJob = null;
  }
  if (availabilityJob) {
    availabilityJob.stop();
    availabilityJob = null;
  }
  console.log('[NAS Sync] Cron jobs stopped');
}

// ─── Manual trigger ────────────────────────────────────────────────

export async function triggerManualSync(): Promise<void> {
  await runFullSync();
}
