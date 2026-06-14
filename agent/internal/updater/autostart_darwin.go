//go:build darwin

package updater

import (
        "fmt"
        "io"
        "os"
        "os/exec"
        "path/filepath"
        "strings"

        "backup-agent/internal/logger"
)

const installBinPath = "/usr/local/bin/backup-agent"
const daemonPlistPath = "/Library/LaunchDaemons/com.nas-backup.agent.plist"

// LaunchDaemon plist template — runs as root, so the agent can write /etc/hosts
// and access all user files for backup (requires Full Disk Access).
const launchDaemonPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.nas-backup.agent</string>
    <key>ProgramArguments</key>
    <array>
        <string>%s</string>
        <string>--quiet</string>
    </array>
    <key>UserName</key>
    <string>root</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/Library/Logs/backup-agent/agent.log</string>
    <key>StandardErrorPath</key>
    <string>/Library/Logs/backup-agent/agent-error.log</string>
</dict>
</plist>`

// IsInstalled checks if the LaunchDaemon plist exists on disk.
func IsInstalled() bool {
        _, err := os.Stat(daemonPlistPath)
        return err == nil
}

// IsRunningFromInstallDir checks if the binary is running from /usr/local/bin/.
func IsRunningFromInstallDir() bool {
        exe, _ := os.Executable()
        return filepath.Dir(exe) == "/usr/local/bin"
}

// SelfInstall is a no-op on macOS — use --install instead.
func SelfInstall() (bool, error) {
        return false, nil
}

// GetInstallDir returns the config directory on macOS.
func GetInstallDir() string {
        return "/usr/local/etc/backup-agent"
}

// GetInstallExePath returns the installed binary path on macOS.
func GetInstallExePath() string {
        return installBinPath
}

// InstallService installs the agent as a LaunchDaemon on macOS.
// Must be run as root (via sudo).
func InstallService() error {
        if os.Getuid() != 0 {
                return fmt.Errorf("must run as root — re-run with sudo")
        }
        return InstallAutoStart(installBinPath)
}

// UninstallService removes the LaunchDaemon on macOS.
// Must be run as root (via sudo).
func UninstallService() error {
        if os.Getuid() != 0 {
                return fmt.Errorf("must run as root — re-run with sudo")
        }
        return UninstallAutoStart()
}

// RestartService restarts the agent via launchctl.
func RestartService() error {
        // Unload then reload
        _ = exec.Command("launchctl", "bootout", "system", daemonPlistPath).Run()
        cmd := exec.Command("launchctl", "bootstrap", "system", daemonPlistPath)
        if output, err := cmd.CombinedOutput(); err != nil {
                // Fallback to legacy unload/load
                _ = exec.Command("launchctl", "unload", "-w", daemonPlistPath).Run()
                cmd2 := exec.Command("launchctl", "load", "-w", daemonPlistPath)
                if output2, err2 := cmd2.CombinedOutput(); err2 != nil {
                        return fmt.Errorf("restart failed: %s / %s", string(output), string(output2))
                }
        }
        logger.Info("Service restarted via launchctl")
        return nil
}

// IsRelaunchExit returns false on macOS (no relaunch logic).
func IsRelaunchExit(err error) bool {
        return false
}

// OpenFullDiskAccessPane opens the macOS Full Disk Access settings pane
// so the user can grant the agent permission to read their files.
func OpenFullDiskAccessPane() {
        exec.Command("open", "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles").Run()
}

// InstallAutoStart copies the binary, writes the LaunchDaemon plist,
// creates the log directory, and bootstraps the daemon via launchctl.
func InstallAutoStart(exePath string) error {
        // 1. Copy binary to permanent location
        currentExe, err := os.Executable()
        if err != nil {
                return fmt.Errorf("get current exe path: %w", err)
        }

        // Resolve symlinks
        currentExe, err = filepath.EvalSymlinks(currentExe)
        if err != nil {
                return fmt.Errorf("resolve exe symlink: %w", err)
        }

        if currentExe != installBinPath {
                if err := copyFile(currentExe, installBinPath); err != nil {
                        return fmt.Errorf("copy binary to %s: %w", installBinPath, err)
                }
                if err := os.Chmod(installBinPath, 0755); err != nil {
                        return fmt.Errorf("chmod binary: %w", err)
                }
                logger.Info("Copied binary to %s", installBinPath)
        }

        // 2. Create log directory
        if err := os.MkdirAll("/Library/Logs/backup-agent", 0755); err != nil {
                return fmt.Errorf("create log directory: %w", err)
        }

        // 3. Create config directory
        if err := os.MkdirAll(GetInstallDir(), 0755); err != nil {
                return fmt.Errorf("create config directory: %w", err)
        }

        // 4. Write the plist
        plistContent := fmt.Sprintf(launchDaemonPlist, installBinPath)
        if err := os.WriteFile(daemonPlistPath, []byte(plistContent), 0644); err != nil {
                return fmt.Errorf("write daemon plist: %w", err)
        }

        // 5. Fix ownership — LaunchDaemons must be root:wheel 644
        if err := os.Chown(daemonPlistPath, 0, 0); err != nil {
                return fmt.Errorf("chown daemon plist: %w", err)
        }

        // 6. Bootstrap the daemon (new API, fall back to legacy)
        cmd := exec.Command("launchctl", "bootstrap", "system", daemonPlistPath)
        if output, err := cmd.CombinedOutput(); err != nil {
                // Fallback to legacy load for older macOS
                cmd2 := exec.Command("launchctl", "load", "-w", daemonPlistPath)
                if output2, err2 := cmd2.CombinedOutput(); err2 != nil {
                        // If "already loaded" that's fine
                        if !isAlreadyLoaded(string(output)) && !isAlreadyLoaded(string(output2)) {
                                return fmt.Errorf("launchctl failed: %s / %s", string(output), string(output2))
                        }
                }
        }

        logger.Info("Auto-start registered as macOS LaunchDaemon (root) ✅")
        return nil
}

// UninstallAutoStart stops and removes the LaunchDaemon.
func UninstallAutoStart() error {
        // Stop the daemon — try new API first, fall back to legacy
        bootoutCmd := exec.Command("launchctl", "bootout", "system", daemonPlistPath)
        if output, err := bootoutCmd.CombinedOutput(); err != nil {
                // Fallback to legacy unload
                unloadCmd := exec.Command("launchctl", "unload", "-w", daemonPlistPath)
                if output2, err2 := unloadCmd.CombinedOutput(); err2 != nil {
                        logger.Warn("launchctl unload failed (may not be loaded): %v — %s / %s", err, string(output), string(output2))
                }
        }

        // Remove the plist
        if err := os.Remove(daemonPlistPath); err != nil && !os.IsNotExist(err) {
                return fmt.Errorf("remove daemon plist: %w", err)
        }

        // Remove the binary
        if err := os.Remove(installBinPath); err != nil && !os.IsNotExist(err) {
                logger.Warn("Failed to remove binary: %v", err)
        }

        logger.Info("Auto-start removed from macOS LaunchDaemons ✅")
        return nil
}

// copyFile copies a file from src to dst.
func copyFile(src, dst string) error {
        srcFile, err := os.Open(src)
        if err != nil {
                return err
        }
        defer srcFile.Close()

        // Create parent directory
        if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
                return err
        }

        dstFile, err := os.Create(dst)
        if err != nil {
                return err
        }
        defer dstFile.Close()

        if _, err := io.Copy(dstFile, srcFile); err != nil {
                return err
        }

        return dstFile.Sync()
}

// isAlreadyLoaded checks if the launchctl output indicates the service is already loaded.
func isAlreadyLoaded(output string) bool {
        return strings.Contains(output, "already loaded") || strings.Contains(output, "service already loaded")
}
