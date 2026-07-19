// In-memory store for ephemeral backup runtime state.
//
// This holds the *live* state of a backup session (is it running, how many
// files done out of how many, has the user requested a cancel). It is NOT
// persisted to the database — it is purely runtime state that is refreshed
// by every agent heartbeat (every ~10s) and is meaningless across backend
// restarts. This intentionally avoids any DB migration: the data is transient.
//
// Concurrency: the Express backend is single-threaded (Node event loop), so a
// plain Map is safe here without explicit locking.

export interface BackupRuntimeState {
  running: boolean;
  filesBacked: number;
  filesTotal: number;
  cancelRequested: boolean;
}

const EMPTY: BackupRuntimeState = {
  running: false,
  filesBacked: 0,
  filesTotal: 0,
  cancelRequested: false,
};

const store = new Map<string, BackupRuntimeState>();

function getOrCreate(uuid: string): BackupRuntimeState {
  let s = store.get(uuid);
  if (!s) {
    s = { ...EMPTY };
    store.set(uuid, s);
  }
  return s;
}

// Returns a snapshot of the runtime state for an agent.
export function getBackupRuntime(uuid: string): BackupRuntimeState {
  const s = store.get(uuid);
  return s ? { ...s } : { ...EMPTY };
}

// Called on each heartbeat: updates the live running flag + progress counters.
// When `running` is false, progress is reset to zero (no active session).
export function reportBackupRuntime(
  uuid: string,
  running: boolean,
  filesBacked: number,
  filesTotal: number,
): void {
  const s = getOrCreate(uuid);
  s.running = running;
  if (running) {
    s.filesBacked = filesBacked || 0;
    s.filesTotal = filesTotal || 0;
  } else {
    // Session ended (completed/failed/cancelled) — clear progress.
    s.filesBacked = 0;
    s.filesTotal = 0;
    // Note: we do NOT clear cancelRequested here. If a cancel was requested
    // but the session already ended on its own, the next heartbeat will still
    // consume it harmlessly (agent ignores cancel when not running).
  }
}

// Marks a cancel request for the given agent. The agent will pick it up on its
// next heartbeat (response field `cancel_backup: true`), then the flag is
// consumed via consumeCancelRequest().
export function requestCancel(uuid: string): void {
  const s = getOrCreate(uuid);
  s.cancelRequested = true;
}

// Atomically reads + clears the cancel flag. Returns true if a cancel was
// pending. Called by the heartbeat handler when building the response.
export function consumeCancelRequest(uuid: string): boolean {
  const s = store.get(uuid);
  if (!s || !s.cancelRequested) return false;
  s.cancelRequested = false;
  return true;
}
