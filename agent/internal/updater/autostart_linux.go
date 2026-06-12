//go:build linux

package updater

import (
        "fmt"

        "backup-agent/internal/logger"
)

func installPlatformAutoStart(exePath string) error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}

func uninstallPlatformAutoStart() error {
        logger.Warn("Auto-start not implemented for Linux")
        return fmt.Errorf("auto-start not implemented for Linux")
}
