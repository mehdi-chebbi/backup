//go:build darwin

package updater

import (
        "fmt"
        "os"
        "os/exec"
        "path/filepath"

        "backup-agent/internal/logger"
)

// IsInstalled always returns true on macOS (no self-install logic — LaunchDaemon handles it).
func IsInstalled() bool {
        return true
}

// SelfInstall is a no-op on macOS.
func SelfInstall() (bool, error) {
        return false, nil
}

// GetInstallDir returns the config directory on macOS.
func GetInstallDir() string {
        return "/usr/local/etc/backup-agent"
}

// GetInstallExePath returns the current exe path on macOS.
func GetInstallExePath() string {
        exe, _ := os.Executable()
        return exe
}

// LaunchDaemon plist template — runs as root, so the agent can write /etc/hosts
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
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/usr/local/var/log/backup-agent-launchd.log</string>
    <key>StandardErrorPath</key>
    <string>/usr/local/var/log/backup-agent-launchd.err</string>
</dict>
</plist>`

const daemonPlistPath = "/Library/LaunchDaemons/com.nas-backup.agent.plist"

func installPlatformAutoStart(exePath string) error {
        plistContent := fmt.Sprintf(launchDaemonPlist, exePath)

        // Write plist to a temp file first
        tmpFile, err := os.CreateTemp("", "com.nas-backup.agent.plist")
        if err != nil {
                return fmt.Errorf("create temp plist: %w", err)
        }
        defer os.Remove(tmpFile.Name())

        if _, err := tmpFile.WriteString(plistContent); err != nil {
                tmpFile.Close()
                return fmt.Errorf("write temp plist: %w", err)
        }
        tmpFile.Close()

        // Copy to /Library/LaunchDaemons (requires sudo)
        // First try: direct write (if we're already root)
        if os.Getuid() == 0 {
                if err := os.WriteFile(daemonPlistPath, []byte(plistContent), 0644); err != nil {
                        return fmt.Errorf("write daemon plist: %w", err)
                }
        } else {
                // Use osascript to prompt for admin credentials and copy the file
                // This avoids requiring the user to manually run sudo
                cpCmd := exec.Command("osascript", "-e",
                        fmt.Sprintf(`do shell script "cp %s %s && chmod 644 %s" with administrator privileges`,
                                tmpFile.Name(), daemonPlistPath, daemonPlistPath))
                if output, err := cpCmd.CombinedOutput(); err != nil {
                        return fmt.Errorf("install daemon plist (needs admin): %w — %s", err, string(output))
                }
        }

        // Load the daemon
        loadCmd := exec.Command("launchctl", "load", daemonPlistPath)
        if output, err := loadCmd.CombinedOutput(); err != nil {
                logger.Warn("launchctl load failed (may already be loaded): %v — %s", err, string(output))
        }

        // Also remove any old LaunchAgent plist (migration from previous version)
        homeDir, _ := os.UserHomeDir()
        if homeDir != "" {
                oldPlist := filepath.Join(homeDir, "Library", "LaunchAgents", "com.nas-backup.agent.plist")
                if _, err := os.Stat(oldPlist); err == nil {
                        // Unload old agent
                        exec.Command("launchctl", "unload", oldPlist).CombinedOutput()
                        os.Remove(oldPlist)
                        logger.Info("Removed old LaunchAgent plist (migrated to LaunchDaemon)")
                }
        }

        logger.Info("Auto-start registered as macOS LaunchDaemon (root) ✅")
        return nil
}

func uninstallPlatformAutoStart() error {
        // Unload the daemon
        unloadCmd := exec.Command("launchctl", "unload", daemonPlistPath)
        if output, err := unloadCmd.CombinedOutput(); err != nil {
                logger.Warn("launchctl unload failed: %v — %s", err, string(output))
        }

        // Remove the plist
        if os.Getuid() == 0 {
                if err := os.Remove(daemonPlistPath); err != nil && !os.IsNotExist(err) {
                        return fmt.Errorf("remove daemon plist: %w", err)
                }
        } else {
                rmCmd := exec.Command("osascript", "-e",
                        fmt.Sprintf(`do shell script "rm -f %s" with administrator privileges`, daemonPlistPath))
                if output, err := rmCmd.CombinedOutput(); err != nil {
                        logger.Warn("Failed to remove daemon plist (needs admin): %v — %s", err, string(output))
                }
        }

        logger.Info("Auto-start removed from macOS LaunchDaemons ✅")
        return nil
}
