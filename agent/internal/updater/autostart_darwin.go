//go:build darwin

package updater

import (
        "fmt"
        "os"
        "path/filepath"

        "backup-agent/internal/logger"
)

const launchAgentPlist = `<?xml version="1.0" encoding="UTF-8"?>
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

func installPlatformAutoStart(exePath string) error {
        homeDir, err := os.UserHomeDir()
        if err != nil {
                return fmt.Errorf("get home dir: %w", err)
        }

        launchAgentsDir := filepath.Join(homeDir, "Library", "LaunchAgents")
        if err := os.MkdirAll(launchAgentsDir, 0755); err != nil {
                return fmt.Errorf("create LaunchAgents dir: %w", err)
        }

        plistPath := filepath.Join(launchAgentsDir, "com.nas-backup.agent.plist")
        plistContent := fmt.Sprintf(launchAgentPlist, exePath)

        if err := os.WriteFile(plistPath, []byte(plistContent), 0644); err != nil {
                return fmt.Errorf("write plist: %w", err)
        }

        logger.Info("Auto-start registered as macOS LaunchAgent ✅")
        return nil
}

func uninstallPlatformAutoStart() error {
        homeDir, err := os.UserHomeDir()
        if err != nil {
                return fmt.Errorf("get home dir: %w", err)
        }

        plistPath := filepath.Join(homeDir, "Library", "LaunchAgents", "com.nas-backup.agent.plist")
        if _, err := os.Stat(plistPath); os.IsNotExist(err) {
                return nil // Already removed
        }

        if err := os.Remove(plistPath); err != nil {
                return fmt.Errorf("remove plist: %w", err)
        }

        logger.Info("Auto-start removed from macOS LaunchAgents ✅")
        return nil
}
