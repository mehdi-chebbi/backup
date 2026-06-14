//go:build windows

package updater

import (
        "fmt"
        "os"
        "os/exec"
        "path/filepath"
        "syscall"

        "backup-agent/internal/logger"
)

const taskName = "NASBackupAgent"
const DETACHED_PROCESS = 0x00000008

// GetInstallDir returns the ProgramData install directory for the agent.
func GetInstallDir() string {
        return filepath.Join(os.Getenv("ProgramData"), "BackupAgent")
}

// GetInstallExePath returns the full path where the agent exe should live.
func GetInstallExePath() string {
        return filepath.Join(GetInstallDir(), "backup-agent.exe")
}

// IsInstalled returns true if the agent is running from the install directory.
func IsInstalled() bool {
        exe, err := os.Executable()
        if err != nil {
                return false
        }
        exe, _ = filepath.EvalSymlinks(exe)
        return filepath.Clean(exe) == filepath.Clean(GetInstallExePath())
}

// SelfInstall copies the current exe to the install directory and relaunches from there.
// Returns true if the agent was relaunched (caller should exit).
func SelfInstall() (bool, error) {
        currentExe, err := os.Executable()
        if err != nil {
                return false, fmt.Errorf("get current exe: %w", err)
        }
        currentExe, _ = filepath.EvalSymlinks(currentExe)

        installDir := GetInstallDir()
        installExe := GetInstallExePath()

        // Already installed — nothing to do
        if filepath.Clean(currentExe) == filepath.Clean(installExe) {
                return false, nil
        }

        // Create install directory
        if err := os.MkdirAll(installDir, 0755); err != nil {
                return false, fmt.Errorf("create install dir: %w", err)
        }

        // Read current binary
        data, err := os.ReadFile(currentExe)
        if err != nil {
                return false, fmt.Errorf("read current exe: %w", err)
        }

        // Write to install location
        if err := os.WriteFile(installExe, data, 0755); err != nil {
                return false, fmt.Errorf("write installed exe: %w", err)
        }

        fmt.Printf("Agent copied to %s\n", installExe)

        // Relaunch from install location
        cmd := exec.Command(installExe, os.Args[1:]...)
        cmd.Stdin = nil
        cmd.Stdout = nil
        cmd.Stderr = nil
        // Launch as detached process so it survives the parent exiting
        cmd.SysProcAttr = &syscall.SysProcAttr{
                CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS,
        }

        if err := cmd.Start(); err != nil {
                return false, fmt.Errorf("relaunch from install dir: %w", err)
        }

        fmt.Println("Relaunched from install directory — exiting original")
        return true, nil
}

func installPlatformAutoStart(exePath string) error {
        // Delete existing task if any (ignore errors)
        exec.Command("schtasks", "/delete", "/tn", taskName, "/f").CombinedOutput()

        // Create scheduled task that runs at logon with highest privileges
        cmd := exec.Command("schtasks", "/create",
                "/tn", taskName,
                "/tr", `"`+exePath+`" --quiet`,
                "/sc", "onlogon",
                "/rl", "highest",
                "/f",
        )

        output, err := cmd.CombinedOutput()
        if err != nil {
                return fmt.Errorf("create scheduled task: %w — %s", err, string(output))
        }

        logger.Info("Auto-start registered as Windows Task Scheduler task (elevated) ✅")
        return nil
}

func uninstallPlatformAutoStart() error {
        output, err := exec.Command("schtasks", "/delete", "/tn", taskName, "/f").CombinedOutput()
        if err != nil {
                logger.Warn("Could not delete scheduled task: %v — %s", err, string(output))
        } else {
                logger.Info("Auto-start removed from Windows Task Scheduler ✅")
        }

        // Also remove old registry key if it exists (migration)
        removeOldRegistryKey()

        return nil
}

// removeOldRegistryKey cleans up the old HKCU\...\Run entry from previous versions.
func removeOldRegistryKey() {
        // Best effort — use reg command
        exec.Command("reg", "delete",
                `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`,
                "/v", "NASBackupAgent", "/f").CombinedOutput()
}
