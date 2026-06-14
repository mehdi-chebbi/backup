//go:build windows

package updater

import (
        "fmt"
        "os"
        "os/exec"
        "path/filepath"
        "syscall"
        "time"

        "backup-agent/internal/logger"

        "github.com/kardianos/service"
        "golang.org/x/sys/windows"
        "golang.org/x/sys/windows/registry"
)

const serviceName = "BackupAgent"
const serviceDisplayName = "NAS Backup Agent"
const serviceDescription = "Company-wide NAS backup service — backs up user files to network storage"
const DETACHED_PROCESS = 0x00000008

// GetInstallDir returns the ProgramData install directory for the agent.
func GetInstallDir() string {
        return filepath.Join(os.Getenv("ProgramData"), "BackupAgent")
}

// GetInstallExePath returns the full path where the agent exe should live.
func GetInstallExePath() string {
        return filepath.Join(GetInstallDir(), "backup-agent.exe")
}

// IsInstalled returns true if the Windows service is registered.
func IsInstalled() bool {
        s, err := getService()
        if err != nil {
                return false
        }
        _, err = s.Status()
        return err == nil
}

// IsRunningFromInstallDir returns true if the agent is running from the install directory.
func IsRunningFromInstallDir() bool {
        exe, err := os.Executable()
        if err != nil {
                return false
        }
        exe, _ = filepath.EvalSymlinks(exe)
        return filepath.Clean(exe) == filepath.Clean(GetInstallExePath())
}

// InstallService installs the agent as a Windows service.
// Must be called from an elevated process.
func InstallService() error {
        // 1. Copy self to ProgramData if not already there
        if !IsRunningFromInstallDir() {
                if err := copySelfToInstallDir(); err != nil {
                        return fmt.Errorf("copy to install dir: %w", err)
                }
                // Re-exec from the install directory with "install" arg
                return relaunchFromInstallDir("install")
        }

        // 2. Register the service via kardianos/service
        svcConfig := &service.Config{
                Name:        serviceName,
                DisplayName: serviceDisplayName,
                Description: serviceDescription,
                Option: service.KeyValue{
                        "StartType": "automatic",
                },
        }

        prg := &agentProgram{}
        s, err := service.New(prg, svcConfig)
        if err != nil {
                return fmt.Errorf("create service: %w", err)
        }

        if err := s.Install(); err != nil {
                return fmt.Errorf("install service: %w", err)
        }

        // 3. Configure recovery actions (restart on failure)
        configureRecoveryActions()

        // 4. Set HKLM Run key for tray auto-start at user logon
        if err := setTrayAutoStart(); err != nil {
                logger.Warn("Failed to set tray auto-start: %v (service will still work)", err)
        }

        // 5. Start the service
        if err := s.Start(); err != nil {
                return fmt.Errorf("start service: %w", err)
        }

        logger.Info("Service installed and started ✅")
        return nil
}

// UninstallService stops and removes the Windows service.
// Must be called from an elevated process.
func UninstallService() error {
        svcConfig := &service.Config{
                Name: serviceName,
        }

        prg := &agentProgram{}
        s, err := service.New(prg, svcConfig)
        if err != nil {
                return fmt.Errorf("create service: %w", err)
        }

        // Stop the service (ignore errors if already stopped)
        _ = s.Stop()

        // Uninstall
        if err := s.Uninstall(); err != nil {
                return fmt.Errorf("uninstall service: %w", err)
        }

        // Remove HKLM Run key for tray
        removeTrayAutoStart()

        // Remove old scheduled task if it exists (migration from pre-service versions)
        removeOldScheduledTask()

        logger.Info("Service uninstalled ✅")
        return nil
}

// RestartService stops and restarts the Windows service via the SCM.
// Used by the self-updater to apply updates.
func RestartService() error {
        mgr, err := openSCManager()
        if err != nil {
                return fmt.Errorf("open SCM: %w", err)
        }
        defer windows.CloseServiceHandle(mgr)

        svc, err := openService(mgr, serviceName)
        if err != nil {
                return fmt.Errorf("open service: %w", err)
        }
        defer windows.CloseServiceHandle(svc)

        // Stop the service
        stopService(svc)

        // Wait for it to stop (up to 10 seconds)
        for i := 0; i < 20; i++ {
                state, err := queryServiceStatus(svc)
                if err != nil {
                        break
                }
                if state == windows.SERVICE_STOPPED {
                        break
                }
                time.Sleep(500 * time.Millisecond)
        }

        // Start the service — this launches the new binary as SYSTEM via SCM
        if err := startService(svc); err != nil {
                return fmt.Errorf("start service: %w", err)
        }

        return nil
}

// ─── Internal helpers ──────────────────────────────────────────────────

// copySelfToInstallDir copies the current executable to the install directory.
func copySelfToInstallDir() error {
        currentExe, err := os.Executable()
        if err != nil {
                return fmt.Errorf("get current exe: %w", err)
        }
        currentExe, _ = filepath.EvalSymlinks(currentExe)

        installDir := GetInstallDir()
        installExe := GetInstallExePath()

        // Create install directory
        if err := os.MkdirAll(installDir, 0755); err != nil {
                return fmt.Errorf("create install dir: %w", err)
        }

        // Read current binary
        data, err := os.ReadFile(currentExe)
        if err != nil {
                return fmt.Errorf("read current exe: %w", err)
        }

        // Write to install location
        if err := os.WriteFile(installExe, data, 0755); err != nil {
                return fmt.Errorf("write installed exe: %w", err)
        }

        logger.Info("Agent copied to %s", installExe)
        return nil
}

// relaunchFromInstallDir re-executes the agent from the install directory with the given args.
// Returns a special error that signals the caller to exit.
func relaunchFromInstallDir(args ...string) error {
        installExe := GetInstallExePath()

        cmd := exec.Command(installExe, args...)
        cmd.Stdin = nil
        cmd.Stdout = nil
        cmd.Stderr = nil
        cmd.SysProcAttr = &syscall.SysProcAttr{
                CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS,
        }

        if err := cmd.Start(); err != nil {
                return fmt.Errorf("relaunch from install dir: %w", err)
        }

        logger.Info("Relaunched from install directory — exiting original")
        return errRelaunchExit
}

var errRelaunchExit = fmt.Errorf("relaunched from install dir — caller should exit")

// IsRelaunchExit returns true if the error indicates the process should exit
// because it has been relaunched from the install directory.
func IsRelaunchExit(err error) bool {
        return err == errRelaunchExit
}

// configureRecoveryActions sets the service recovery policy:
// restart after 5s on first failure, 10s on second, 30s on subsequent.
func configureRecoveryActions() {
        cmd := exec.Command("sc.exe", "failure", serviceName,
                "reset=", "300",
                "actions=", "restart/5000/restart/10000/restart/30000",
        )
        output, err := cmd.CombinedOutput()
        if err != nil {
                logger.Warn("Failed to set recovery actions: %v — %s", err, string(output))
        } else {
                logger.Info("Service recovery actions configured ✅")
        }
}

// setTrayAutoStart adds the agent tray to HKLM Run key so it starts at user logon.
func setTrayAutoStart() error {
        installExe := GetInstallExePath()

        k, err := registry.OpenKey(registry.LOCAL_MACHINE,
                `SOFTWARE\Microsoft\Windows\CurrentVersion\Run`,
                registry.SET_VALUE,
        )
        if err != nil {
                return fmt.Errorf("open HKLM Run key: %w", err)
        }
        defer k.Close()

        trayCmd := fmt.Sprintf(`"%s" --tray`, installExe)
        if err := k.SetStringValue(serviceName, trayCmd); err != nil {
                return fmt.Errorf("set Run key value: %w", err)
        }

        logger.Info("Tray auto-start registered in HKLM Run ✅")
        return nil
}

// removeTrayAutoStart removes the agent tray from HKLM Run key.
func removeTrayAutoStart() {
        k, err := registry.OpenKey(registry.LOCAL_MACHINE,
                `SOFTWARE\Microsoft\Windows\CurrentVersion\Run`,
                registry.SET_VALUE,
        )
        if err != nil {
                return
        }
        defer k.Close()

        _ = k.DeleteValue(serviceName)
}

// removeOldScheduledTask removes the old Task Scheduler entry from pre-service versions.
func removeOldScheduledTask() {
        exec.Command("schtasks", "/delete", "/tn", "NASBackupAgent", "/f").CombinedOutput()
}

// ─── SCM low-level helpers ──────────────────────────────────────────────

// agentProgram is a minimal service.Interface implementation used only
// for install/uninstall operations via kardianos/service.
type agentProgram struct{}

func (p *agentProgram) Start(s service.Service) error { return nil }
func (p *agentProgram) Stop(s service.Service) error  { return nil }

func getService() (service.Service, error) {
        svcConfig := &service.Config{
                Name: serviceName,
        }
        prg := &agentProgram{}
        return service.New(prg, svcConfig)
}

// openSCManager opens a connection to the Service Control Manager.
func openSCManager() (windows.Handle, error) {
        managerNamePtr, _ := windows.UTF16PtrFromString("")
        return windows.OpenSCManager(managerNamePtr, nil, windows.SC_MANAGER_ALL_ACCESS)
}

// openService opens an existing service.
func openService(mgr windows.Handle, name string) (windows.Handle, error) {
        namePtr, _ := windows.UTF16PtrFromString(name)
        return windows.OpenService(mgr, namePtr, windows.SERVICE_ALL_ACCESS)
}

// stopService sends a stop control to the service.
func stopService(svc windows.Handle) error {
        var status windows.SERVICE_STATUS
        return windows.ControlService(svc, windows.SERVICE_CONTROL_STOP, &status)
}

// startService starts the service.
func startService(svc windows.Handle) error {
        return windows.StartService(svc, 0, nil)
}

// queryServiceStatus queries the current status of the service.
func queryServiceStatus(svc windows.Handle) (uint32, error) {
        var status windows.SERVICE_STATUS
        err := windows.QueryServiceStatus(svc, &status)
        if err != nil {
                return 0, err
        }
        return status.CurrentState, nil
}

// ─── Old compat functions (kept for non-service autostart fallback) ─────

// SelfInstall copies the current exe to the install directory and relaunches.
// Returns true if the agent was relaunched (caller should exit).
func SelfInstall() (bool, error) {
        currentExe, err := os.Executable()
        if err != nil {
                return false, fmt.Errorf("get current exe: %w", err)
        }
        currentExe, _ = filepath.EvalSymlinks(currentExe)

        installExe := GetInstallExePath()

        // Already installed — nothing to do
        if filepath.Clean(currentExe) == filepath.Clean(installExe) {
                return false, nil
        }

        if err := copySelfToInstallDir(); err != nil {
                return false, err
        }

        cmd := exec.Command(installExe, os.Args[1:]...)
        cmd.Stdin = nil
        cmd.Stdout = nil
        cmd.Stderr = nil
        cmd.SysProcAttr = &syscall.SysProcAttr{
                CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS,
        }

        if err := cmd.Start(); err != nil {
                return false, fmt.Errorf("relaunch from install dir: %w", err)
        }

        logger.Info("Relaunched from install directory — exiting original")
        return true, nil
}

// InstallAutoStart registers the agent to start on boot.
// DEPRECATED: Use InstallService() for service-based auto-start.
func InstallAutoStart(exePath string) error {
        return InstallService()
}

// UninstallAutoStart removes the auto-start registration.
// DEPRECATED: Use UninstallService() for service-based removal.
func UninstallAutoStart() error {
        return UninstallService()
}

// OpenFullDiskAccessPane is a no-op on Windows (not needed).
func OpenFullDiskAccessPane() {}
