//go:build linux

package updater

import (
        "fmt"
        "os"
        "path/filepath"

        "backup-agent/internal/logger"
)

// IsInstalled always returns true on Linux (no self-install logic).
func IsInstalled() bool {
        return true
}

// SelfInstall is a no-op on Linux.
func SelfInstall() (bool, error) {
        return false, nil
}

// GetInstallDir returns a config directory on Linux.
func GetInstallDir() string {
        home, _ := os.UserHomeDir()
        return filepath.Join(home, ".backup-agent")
}

// GetInstallExePath returns the current exe path on Linux.
func GetInstallExePath() string {
        exe, _ := os.Executable()
        return exe
}

func installPlatformAutoStart(exePath string) error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}

func uninstallPlatformAutoStart() error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}
