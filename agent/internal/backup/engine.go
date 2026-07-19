package backup

import (
        "context"
        "fmt"
        "path"
        "path/filepath"
        "strings"
        "time"

        "backup-agent/internal/dashboard"
        "backup-agent/internal/logger"
        "backup-agent/internal/nas"
)

// BackupResult holds the summary of a backup session.
type BackupResult struct {
        SessionID      string
        StartedAt      time.Time
        FinishedAt     time.Time
        Status         string // "completed", "partial", "failed"
        FatalError     string // Root cause when status is "failed" (e.g. "NAS login failed: 401 Unauthorized")
        FilesScanned   int
        FilesUploaded  int
        FilesSkipped   int
        FilesLocked    int
        FilesTooLarge  int
        BytesUploaded  int64
        Errors         []dashboard.BackupError
        LogLines       []string
}

// Engine orchestrates the backup process.
type Engine struct {
        nasClient    *nas.Client
        dashClient   *dashboard.Client
        state        *State
        nasBasePath  string   // e.g. "/Backups/mehdi"
        folderNames  []string
        username     string
        uuid         string
        onProgress   func(backed, total int) // optional live progress callback
}

// NewEngine creates a new backup engine.
// onProgress is called (backed, total) after each file is processed; pass nil to disable.
func NewEngine(nasClient *nas.Client, dashClient *dashboard.Client, state *State, nasBasePath string, folderNames []string, username string, uuid string, onProgress func(backed, total int)) *Engine {
        return &Engine{
                nasClient:   nasClient,
                dashClient:  dashClient,
                state:       state,
                nasBasePath: strings.TrimRight(nasBasePath, "/"),
                folderNames: folderNames,
                username:    username,
                uuid:        uuid,
                onProgress:  onProgress,
        }
}

// Run executes a full backup cycle.
// ctx is checked between file uploads so a cancel request from the dashboard
// can stop the session gracefully (already-uploaded files are kept).
func (e *Engine) Run(ctx context.Context, forced bool) *BackupResult {
        sessionID := fmt.Sprintf("%d", time.Now().UnixMilli())
        result := &BackupResult{
                SessionID: sessionID,
                StartedAt: time.Now(),
                Status:    "completed",
        }

        e.log(result, "═══ Backup session %s started ═══", sessionID)
        if forced {
                e.log(result, "Triggered by: dashboard force-backup")
        }

        // 1. Scan local folders
        scanResult := ScanAllFolders(e.folderNames, e.username)
        result.FilesScanned = len(scanResult.Files)
        result.FilesLocked = scanResult.LockedFiles

        // Prune state entries for files that no longer exist on disk
        existingPaths := make(map[string]bool, len(scanResult.Files))
        for _, f := range scanResult.Files {
                existingPaths[f.RelPath] = true
        }
        if pruned := e.state.PruneMissing(existingPaths); pruned > 0 {
                e.log(result, "Pruned %d deleted files from state", pruned)
        }

        if len(scanResult.Files) == 0 {
                e.log(result, "No files found — nothing to back up")
                result.Status = "completed"
                result.FinishedAt = time.Now()
                e.reportToDashboard(result)
                return result
        }

        // 2. Filter: only upload new/changed files
        var toUpload []ScannedFile
        var skipped int
        for _, file := range scanResult.Files {
                if file.IsLocked {
                        e.state.MarkLocked(file.RelPath, file.Size, file.ModTime)
                        e.log(result, "LOCKED: %s (retry later)", file.RelPath)
                        continue
                }

                if !e.state.NeedsUpload(file.RelPath, file.Size, file.ModTime) {
                        skipped++
                        continue
                }

                toUpload = append(toUpload, file)
        }
        result.FilesSkipped = skipped

        // 3. Sort by priority (docs first, videos last)
        toUpload = SortByPriority(toUpload)

        e.log(result, "Upload queue: %d files (%s), %d skipped (unchanged), %d locked",
                len(toUpload), formatBytes(scanResult.TotalSize), skipped, result.FilesLocked)

        // Report initial progress (0 / total) so the dashboard sees the backup start
        if e.onProgress != nil {
                e.onProgress(0, len(toUpload))
        }

        if len(toUpload) == 0 {
                e.log(result, "All files up to date — nothing to upload")
                result.Status = "completed"
                result.FinishedAt = time.Now()
                e.state.SetLastBackup(time.Now())
                e.state.Save()
                e.reportToDashboard(result)
                return result
        }

        // 4. Connect to NAS via SFTP
        if err := e.nasClient.Connect(); err != nil {
                e.log(result, "FATAL: SFTP connect failed: %v", err)
                result.Status = "failed"
                result.FatalError = fmt.Sprintf("SFTP connect failed: %v", err)
                result.FinishedAt = time.Now()
                e.reportToDashboard(result)
                return result
        }
        defer e.nasClient.Close()

        // 5. Upload files
        for i, file := range toUpload {
                // Check for cancellation before starting each file.
                // Already-uploaded files are kept; the remaining queue is abandoned.
                select {
                case <-ctx.Done():
                        e.log(result, "⛔ Backup cancelled by user at file %d/%d", i+1, len(toUpload))
                        result.Status = "cancelled"
                        result.FatalError = "Backup cancelled by user"
                        result.FinishedAt = time.Now()
                        e.state.SetLastBackup(time.Now())
                        e.state.Save()
                        e.reportToDashboard(result)
                        return result
                default:
                }

                e.log(result, "[%d/%d] Uploading: %s (%s)",
                        i+1, len(toUpload), file.RelPath, formatBytes(file.Size))

                if err := e.uploadFile(file, result); err != nil {
                        e.log(result, "ERROR: Failed to upload %s: %v", file.RelPath, err)
                        e.state.MarkFailed(file.RelPath, file.Size, file.ModTime)
                        result.Errors = append(result.Errors, dashboard.BackupError{
                                File:    file.RelPath,
                                Error:   err.Error(),
                                Retries: e.state.GetExistingFile(file.RelPath).Retries,
                        })
                        result.Status = "partial" // At least partial success
                } else {
                        nasPath := e.localRelPathToNAS(file.RelPath)
                        e.state.MarkUploaded(file.RelPath, nasPath, file.Size, file.ModTime)
                        result.FilesUploaded++
                        result.BytesUploaded += file.Size
                }

                // Report live progress to the dashboard
                if e.onProgress != nil {
                        e.onProgress(i+1, len(toUpload))
                }

                // Save state periodically (every 50 files) to not lose progress on crash
                if (i+1)%50 == 0 {
                        e.state.Save()
                }
        }

        // 6. Finalize
        result.FinishedAt = time.Now()
        if result.FilesUploaded == 0 && len(toUpload) > 0 {
                result.Status = "failed"
                result.FatalError = fmt.Sprintf("All %d file uploads failed", len(toUpload))
        } else if len(result.Errors) > 0 {
                result.Status = "partial"
        } else {
                result.Status = "completed"
        }

        e.state.SetLastBackup(time.Now())
        e.state.Save()

        e.log(result, "═══ Backup %s: %d uploaded, %d skipped, %d errors, %s transferred ═══",
                result.Status, result.FilesUploaded, result.FilesSkipped, len(result.Errors), formatBytes(result.BytesUploaded))

        // 7. Report to dashboard
        e.reportToDashboard(result)

        return result
}

// uploadFile handles the upload of a single file, including .history/ versioning.
func (e *Engine) uploadFile(file ScannedFile, result *BackupResult) error {
        // Compute the NAS destination path
        nasDir := e.localRelPathToNASDir(file.RelPath)
        nasFileName := filepath.Base(file.RelPath)

        // Ensure the destination folder exists on the NAS
        if err := e.nasClient.EnsureFolderPath(nasDir); err != nil {
                return fmt.Errorf("create NAS folder %s: %w", nasDir, err)
        }

        // Check if file already exists on NAS
        exists, nasSize, err := e.nasClient.FileExists(nasDir, nasFileName)
        if err != nil {
                logger.Warn("Could not check NAS file existence: %v", err)
                // Proceed with upload anyway
        }

        if exists && nasSize == file.Size {
                // File exists with same size — likely already backed up
                // Mark as uploaded to update state
                logger.Info("File already on NAS with same size, skipping: %s", file.RelPath)
                return nil
        }

        if exists && nasSize != file.Size {
                // File exists but different size — archive old version to .history/
                e.log(result, "Archiving old version: %s (NAS: %d bytes, local: %d bytes)", file.RelPath, nasSize, file.Size)
                if err := e.archiveToHistory(nasDir, nasFileName, result); err != nil {
                        // Don't fail the upload if archiving fails — just log it
                        logger.Warn("Failed to archive old file to .history/: %v", err)
                }
        }

        // Upload the file
        if err := e.nasClient.UploadFile(file.AbsPath, nasDir, true); err != nil {
                return fmt.Errorf("upload %s: %w", file.RelPath, err)
        }

        return nil
}

// archiveToHistory moves an existing NAS file to a .history/ folder with a date suffix.
func (e *Engine) archiveToHistory(nasDir, filename string, result *BackupResult) error {
        // Create .history/ folder
        historyDir := path.Join(nasDir, ".history")
        if err := e.nasClient.EnsureFolderPath(historyDir); err != nil {
                return fmt.Errorf("create .history folder: %w", err)
        }

        // Build archived filename with date suffix: report_20260601.docx
        now := time.Now()
        dateSuffix := now.Format("20060102")
        ext := filepath.Ext(filename)
        nameWithoutExt := strings.TrimSuffix(filename, ext)
        archivedName := fmt.Sprintf("%s_%s%s", nameWithoutExt, dateSuffix, ext)

        // Move the file to .history/ using the date-suffixed filename
        if err := e.nasClient.MoveFile(nasDir, filename, historyDir, archivedName); err != nil {
                // Date-suffixed name already exists (same file edited twice in one day)
                // Fall back to a time-suffixed name
                timeSuffix := now.Format("20060102_150405")
                archivedName = fmt.Sprintf("%s_%s%s", nameWithoutExt, timeSuffix, ext)
                if err2 := e.nasClient.MoveFile(nasDir, filename, historyDir, archivedName); err2 != nil {
                        return fmt.Errorf("move to .history/: %w (retry: %w)", err, err2)
                }
        }

        e.log(result, "Archived: %s → .history/%s", filename, archivedName)
        return nil
}

// localRelPathToNAS converts a local relative path to a NAS path.
// e.g. "Documents/report.docx" → "/Backups/mehdi/Documents/report.docx"
func (e *Engine) localRelPathToNAS(relPath string) string {
        return path.Join(e.nasBasePath, filepath.ToSlash(relPath))
}

// localRelPathToNASDir converts a local relative path to the NAS directory (without filename).
// e.g. "Documents/sub/report.docx" → "/Backups/mehdi/Documents/sub"
func (e *Engine) localRelPathToNASDir(relPath string) string {
        nasPath := e.localRelPathToNAS(relPath)
        return path.Dir(nasPath)
}

// log appends a log line to the result.
func (e *Engine) log(result *BackupResult, format string, args ...interface{}) {
        msg := fmt.Sprintf(format, args...)
        logger.Info(msg)
        result.LogLines = append(result.LogLines, fmt.Sprintf("[%s] %s", time.Now().Format("15:04:05"), msg))
}

// reportToDashboard sends the backup log and result to the dashboard.
func (e *Engine) reportToDashboard(result *BackupResult) {
        // Send backup log
        logText := strings.Join(result.LogLines, "\n")
        if len(logText) > 100000 {
                logText = logText[:100000] + "\n... [TRUNCATED]"
        }

        if err := e.dashClient.SendBackupLog(dashboard.BackupLogPayload{
                UUID:          e.uuid,
                SessionID:     result.SessionID,
                StartedAt:     result.StartedAt.Format(time.RFC3339),
                FinishedAt:    result.FinishedAt.Format(time.RFC3339),
                Status:        result.Status,
                FilesScanned:  result.FilesScanned,
                FilesUploaded: result.FilesUploaded,
                FilesSkipped:  result.FilesSkipped,
                FilesLocked:   result.FilesLocked,
                FilesTooLarge: result.FilesTooLarge,
                BytesUploaded: result.BytesUploaded,
                Errors:        result.Errors,
                LogText:       logText,
        }); err != nil {
                logger.Error("Failed to send backup log: %v", err)
        }

        // Send backup result
        if err := e.dashClient.SendBackupResult(dashboard.BackupResultPayload{
                UUID:            e.uuid,
                SessionID:       result.SessionID,
                Status:          result.Status,
                FilesUploaded:   result.FilesUploaded,
                BytesUploaded:   result.BytesUploaded,
                DurationSeconds: int(result.FinishedAt.Sub(result.StartedAt).Seconds()),
                IsFirstBackup:   false, // TODO: track this properly
        }); err != nil {
                logger.Error("Failed to send backup result: %v", err)
        }
}
