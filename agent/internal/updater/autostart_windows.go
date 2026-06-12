//go:build windows

package updater

import (
        "fmt"

        "backup-agent/internal/logger"

        "golang.org/x/sys/windows/registry"
)

const autoStartRegKey = `Software\Microsoft\Windows\CurrentVersion\Run`
const autoStartRegName = "NASBackupAgent"

func installPlatformAutoStart(exePath string) error {
        key, _, err := registry.CreateKey(registry.CURRENT_USER, autoStartRegKey, registry.SET_VALUE)
        if err != nil {
                return fmt.Errorf("open registry key: %w", err)
        }
        defer key.Close()

        value := `"` + exePath + `" --quiet`
        if err := key.SetStringValue(autoStartRegName, value); err != nil {
                return fmt.Errorf("set registry value: %w", err)
        }

        logger.Info("Auto-start registered in Windows registry ✅")
        return nil
}

func uninstallPlatformAutoStart() error {
        key, err := registry.OpenKey(registry.CURRENT_USER, autoStartRegKey, registry.SET_VALUE)
        if err != nil {
                return fmt.Errorf("open registry key: %w", err)
        }
        defer key.Close()

        if err := key.DeleteValue(autoStartRegName); err != nil {
                logger.Warn("Could not delete auto-start registry value: %v", err)
        }

        logger.Info("Auto-start removed from Windows registry ✅")
        return nil
}
