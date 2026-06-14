package updater

import (
        "crypto/sha256"
        "encoding/hex"
        "fmt"
        "io"
        "net/http"
        "os"
        "os/exec"
        "path/filepath"
        "runtime"
        "time"

        "backup-agent/internal/dashboard"
        "backup-agent/internal/logger"
)

// Updater handles auto-updating the agent binary.
type Updater struct {
        dashClient *dashboard.Client
}

// NewUpdater creates a new auto-updater.
func NewUpdater(dashClient *dashboard.Client) *Updater {
        return &Updater{
                dashClient: dashClient,
        }
}

// CheckAndUpdate checks if an update is available and performs the update.
// Returns true if an update was applied (agent should restart via SCM).
func (u *Updater) CheckAndUpdate(uuid string, updateAvailable bool, downloadURL *string, checksum *string, latestVersion *string) bool {
        if !updateAvailable || downloadURL == nil || latestVersion == nil {
                return false
        }

        logger.Info("Update available: v%s — starting download", *latestVersion)

        // Download the new binary
        tmpFile, err := u.downloadFile(*downloadURL)
        if err != nil {
                logger.Error("Update download failed: %v", err)
                u.reportResult(uuid, *latestVersion, false, fmt.Sprintf("Download failed: %v", err))
                _ = u.dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      uuid,
                        EventType: "update.failed",
                        Message:   fmt.Sprintf("Update to v%s failed: %v", *latestVersion, err),
                        Metadata:  map[string]interface{}{"new_version": *latestVersion, "error": fmt.Sprintf("Download failed: %v", err)},
                })
                return false
        }
        defer os.Remove(tmpFile) // Clean up temp file

        // Verify checksum
        if checksum != nil && *checksum != "" {
                if err := u.verifyChecksum(tmpFile, *checksum); err != nil {
                        logger.Error("Update checksum verification failed: %v", err)
                        u.reportResult(uuid, *latestVersion, false, fmt.Sprintf("Checksum failed: %v", err))
                        _ = u.dashClient.SendEvent(dashboard.EventPayload{
                                UUID:      uuid,
                                EventType: "update.failed",
                                Message:   fmt.Sprintf("Update to v%s failed: %v", *latestVersion, err),
                                Metadata:  map[string]interface{}{"new_version": *latestVersion, "error": fmt.Sprintf("Checksum failed: %v", err)},
                        })
                        return false
                }
                logger.Info("Update checksum verified ✅")
        }

        // Apply the update (swap binaries)
        if err := u.applyUpdate(tmpFile); err != nil {
                logger.Error("Update apply failed: %v", err)
                u.reportResult(uuid, *latestVersion, false, fmt.Sprintf("Apply failed: %v", err))
                _ = u.dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      uuid,
                        EventType: "update.failed",
                        Message:   fmt.Sprintf("Update to v%s failed: %v", *latestVersion, err),
                        Metadata:  map[string]interface{}{"new_version": *latestVersion, "error": fmt.Sprintf("Apply failed: %v", err)},
                })
                return false
        }

        // Report success
        u.reportResult(uuid, *latestVersion, true, "")
        logger.Info("Update to v%s applied successfully — service will restart via SCM", *latestVersion)
        return true
}

// downloadFile downloads a file from the given URL to a temp file.
func (u *Updater) downloadFile(url string) (string, error) {
        client := &http.Client{
                Timeout: 10 * time.Minute,
        }

        resp, err := client.Get(url)
        if err != nil {
                return "", fmt.Errorf("download request: %w", err)
        }
        defer resp.Body.Close()

        if resp.StatusCode != 200 {
                return "", fmt.Errorf("download HTTP %d", resp.StatusCode)
        }

        // Create temp file — use platform-appropriate extension
        ext := ""
        if runtime.GOOS == "windows" {
                ext = ".exe"
        }
        tmpFile, err := os.CreateTemp("", "backup-agent-update-*"+ext)
        if err != nil {
                return "", fmt.Errorf("create temp file: %w", err)
        }
        defer tmpFile.Close()

        // Download with progress logging
        written, err := io.Copy(tmpFile, resp.Body)
        if err != nil {
                os.Remove(tmpFile.Name())
                return "", fmt.Errorf("download write: %w", err)
        }

        logger.Info("Downloaded %d bytes", written)

        // Strip quarantine on the downloaded temp file (macOS)
        // This ensures the binary is clean even before we copy it to the install path.
        if runtime.GOOS == "darwin" {
                _ = exec.Command("xattr", "-cr", tmpFile.Name()).Run()
        }

        return tmpFile.Name(), nil
}

// verifyChecksum verifies the SHA256 checksum of a file.
func (u *Updater) verifyChecksum(filePath, expectedChecksum string) error {
        file, err := os.Open(filePath)
        if err != nil {
                return fmt.Errorf("open for checksum: %w", err)
        }
        defer file.Close()

        hash := sha256.New()
        if _, err := io.Copy(hash, file); err != nil {
                return fmt.Errorf("checksum read: %w", err)
        }

        actualChecksum := hex.EncodeToString(hash.Sum(nil))

        // The dashboard may send "sha256:abc123..." format
        expected := expectedChecksum
        if len(expected) > 7 && expected[:7] == "sha256:" {
                expected = expected[7:]
        }

        if actualChecksum != expected {
                return fmt.Errorf("checksum mismatch: expected %s, got %s", expected, actualChecksum)
        }

        return nil
}

// applyUpdate replaces the current binary with the new one.
func (u *Updater) applyUpdate(newBinaryPath string) error {
        // Get current executable path
        currentExe, err := os.Executable()
        if err != nil {
                return fmt.Errorf("get current exe path: %w", err)
        }

        // Resolve symlinks
        currentExe, err = filepath.EvalSymlinks(currentExe)
        if err != nil {
                return fmt.Errorf("resolve symlinks: %w", err)
        }

        // Read the new binary
        newData, err := os.ReadFile(newBinaryPath)
        if err != nil {
                return fmt.Errorf("read new binary: %w", err)
        }

        // Step 1: Rename current exe to .old (backup for rollback)
        oldExe := currentExe + ".old"
        if err := os.Rename(currentExe, oldExe); err != nil {
                return fmt.Errorf("rename current to old: %w", err)
        }

        // Step 2: Write new exe to the original path
        if err := os.WriteFile(currentExe, newData, 0755); err != nil {
                // ROLLBACK: restore old binary
                logger.Error("Failed to write new binary — rolling back: %v", err)
                if rbErr := os.Rename(oldExe, currentExe); rbErr != nil {
                        logger.Error("ROLLBACK FAILED: %v (old binary at %s)", rbErr, oldExe)
                }
                return fmt.Errorf("write new binary: %w", err)
        }

        // Step 2.5: Strip macOS quarantine attribute on the new binary
        // macOS tags downloaded binaries with com.apple.quarantine, which causes
        // Gatekeeper to block execution. Since the agent runs as root (LaunchDaemon),
        // we can strip it. If we don't, the next launch will fail silently.
        if runtime.GOOS == "darwin" {
                if err := exec.Command("xattr", "-cr", currentExe).Run(); err != nil {
                        // Log but don't fail — the binary might still work if
                        // the quarantine wasn't applied (e.g. local network download)
                        logger.Warn("Failed to strip quarantine on new binary: %v", err)
                } else {
                        logger.Info("Stripped quarantine attribute from new binary ✅")
                }
        }

        // Step 3: Clean up old binary (best effort)
        // On Windows, we can't delete the old file while it might still be in use,
        // so we just leave it. It'll be cleaned up on next startup.
        if runtime.GOOS != "windows" {
                os.Remove(oldExe) //nolint:errcheck
        } else {
                logger.Info("Old binary kept at %s (will be cleaned on next update)", oldExe)
        }

        return nil
}

// reportResult sends the update result to the dashboard.
func (u *Updater) reportResult(uuid, version string, success bool, errMsg string) {
        if err := u.dashClient.SendUpdateResult(dashboard.UpdateResultPayload{
                UUID:         uuid,
                Version:      version,
                Success:      success,
                ErrorMessage: errMsg,
        }); err != nil {
                logger.Error("Failed to report update result: %v", err)
        }
}

// CleanupOldBinary removes the .old binary from a previous update.
// Call this on startup.
func CleanupOldBinary() {
        currentExe, err := os.Executable()
        if err != nil {
                return
        }
        currentExe, _ = filepath.EvalSymlinks(currentExe)
        oldExe := currentExe + ".old"

        if _, err := os.Stat(oldExe); err == nil {
                if err := os.Remove(oldExe); err != nil {
                        logger.Warn("Could not remove old binary: %v", err)
                } else {
                        logger.Info("Cleaned up old binary: %s", oldExe)
                }
        }
}
