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

// IsRunningFromInstallDir always returns true on Linux.
func IsRunningFromInstallDir() bool {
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

// InstallService is not implemented on Linux.
func InstallService() error {
        return fmt.Errorf("service install not implemented for Linux — use systemd")
}

// UninstallService is not implemented on Linux.
func UninstallService() error {
        return fmt.Errorf("service uninstall not implemented for Linux — use systemd")
}

// RestartService is not implemented on Linux.
func RestartService() error {
        return fmt.Errorf("service restart not implemented for Linux — use systemd")
}

// IsRelaunchExit returns false on Linux (no relaunch logic).
func IsRelaunchExit(err error) bool {
        return false
}

func InstallAutoStart(exePath string) error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}

func UninstallAutoStart() error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}

// OpenFullDiskAccessPane is a no-op on Linux (not needed).
func OpenFullDiskAccessPane() {}
