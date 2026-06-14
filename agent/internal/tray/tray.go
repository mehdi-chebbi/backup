package tray

import (
        "fmt"
        "sync"
        "time"

        "backup-agent/internal/config"
        "backup-agent/internal/ipc"
        "backup-agent/internal/logger"

        "github.com/getlantern/systray"
)

// Status represents the agent's current tray display status.
type Status int

const (
        StatusIdle      Status = iota // Green — backup up to date
        StatusBackingUp               // Yellow — backup in progress
        StatusError                   // Red — backup failed / error
        StatusOffline                 // Gray — not on network / waiting for approval
)

// TrayInfo holds dynamic info shown in the tray tooltip.
type TrayInfo struct {
        Status     Status
        LastBackup string // e.g. "2:34 PM"
        NextBackup string // e.g. "6:00 PM"
        Progress   string // e.g. "14 of 23 files"
        ErrorMsg   string // e.g. "Network unavailable"
}

// Tray manages the system tray icon and tooltip.
// Used directly when running in the same process as the agent (non-service mode).
type Tray struct {
        mu   sync.Mutex
        info TrayInfo
}

var defaultTray *Tray

// NewTray creates a new tray manager.
func NewTray() *Tray {
        t := &Tray{
                info: TrayInfo{
                        Status: StatusOffline,
                },
        }
        defaultTray = t
        return t
}

// Update updates the tray display with new info.
func (t *Tray) Update(info TrayInfo) {
        t.mu.Lock()
        defer t.mu.Unlock()
        t.info = info
        t.refresh()
}

// SetStatus updates just the status icon.
func (t *Tray) SetStatus(status Status) {
        t.mu.Lock()
        defer t.mu.Unlock()
        t.info.Status = status
        t.refresh()
}

// SetProgress updates the backup progress text.
func (t *Tray) SetProgress(current, total int) {
        t.mu.Lock()
        defer t.mu.Unlock()
        t.info.Progress = fmt.Sprintf("%d of %d files", current, total)
        t.info.Status = StatusBackingUp
        t.refresh()
}

// SetError updates the tray to show an error state.
func (t *Tray) SetError(msg string) {
        t.mu.Lock()
        defer t.mu.Unlock()
        t.info.Status = StatusError
        t.info.ErrorMsg = msg
        t.refresh()
}

// SetLastBackup updates the last backup time display.
func (tr *Tray) SetLastBackup(backupTime time.Time) {
        tr.mu.Lock()
        defer tr.mu.Unlock()
        tr.info.LastBackup = backupTime.Format("3:04 PM")
        tr.info.Status = StatusIdle
        tr.refresh()
}

// ready tracks whether the systray has been initialized.
var ready bool

// SetReady marks the systray as ready (called from onReady).
func SetReady() {
        ready = true
}

// refresh updates the systray icon and tooltip based on current info.
func (t *Tray) refresh() {
        if !ready {
                return
        }
        switch t.info.Status {
        case StatusIdle:
                systray.SetTitle("✅")
                systray.SetTooltip(fmt.Sprintf("NAS Backup v%s - Up to date", config.AgentVersion))
        case StatusBackingUp:
                systray.SetTitle("🔄")
                systray.SetTooltip(fmt.Sprintf("NAS Backup v%s - Backing up... %s", config.AgentVersion, t.info.Progress))
        case StatusError:
                systray.SetTitle("⚠️")
                systray.SetTooltip(fmt.Sprintf("NAS Backup v%s - Backup delayed: %s", config.AgentVersion, t.info.ErrorMsg))
        case StatusOffline:
                systray.SetTitle("⏳")
                systray.SetTooltip(fmt.Sprintf("NAS Backup v%s - Waiting for connection...", config.AgentVersion))
        }
}

// Run starts the system tray on the Tray instance. This blocks until the tray is closed.
func (t *Tray) Run() {
        systray.Run(onReady, onExit)
}

// GetTray returns the global tray instance.
func GetTray() *Tray {
        return defaultTray
}

// Run starts the system tray. This blocks until the tray is closed.
func Run() {
        systray.Run(onReady, onExit)
}

// Quit terminates the system tray.
func Quit() {
        systray.Quit()
}

// onReady is called when the systray is ready.
func onReady() {
        SetReady()
        systray.SetTitle("⏳")
        systray.SetTooltip("NAS Backup Agent starting...")

        // Status item (read-only display)
        statusItem := systray.AddMenuItem("Status: Starting...", "")
        statusItem.Disable()

        // Version
        versionItem := systray.AddMenuItem(fmt.Sprintf("Version: v%s", config.AgentVersion), "")
        versionItem.Disable()

        systray.AddSeparator()

        // Last backup
        lastBackupItem := systray.AddMenuItem("Last backup: —", "")
        lastBackupItem.Disable()

        // Next backup
        nextBackupItem := systray.AddMenuItem("Next backup: —", "")
        nextBackupItem.Disable()

        systray.AddSeparator()

        // About
        aboutItem := systray.AddMenuItem("About", "")

        // Update loop — refresh menu items periodically
        go func() {
                ticker := time.NewTicker(5 * time.Second)
                defer ticker.Stop()
                for range ticker.C {
                        if t := GetTray(); t != nil {
                                t.mu.Lock()
                                info := t.info
                                t.mu.Unlock()

                                switch info.Status {
                                case StatusIdle:
                                        statusItem.SetTitle("Status: ✅ Up to date")
                                case StatusBackingUp:
                                        statusItem.SetTitle("Status: 🔄 Backing up...")
                                case StatusError:
                                        statusItem.SetTitle("Status: ⚠️ " + info.ErrorMsg)
                                case StatusOffline:
                                        statusItem.SetTitle("Status: ⏳ Waiting...")
                                }

                                if info.LastBackup != "" {
                                        lastBackupItem.SetTitle("Last backup: " + info.LastBackup)
                                }
                                if info.NextBackup != "" {
                                        nextBackupItem.SetTitle("Next backup: " + info.NextBackup)
                                }
                        }
                }
        }()

        // Handle about click
        go func() {
                <-aboutItem.ClickedCh
                logger.Info("About: NAS Backup Agent")
        }()
}

// onExit is called when the systray is exiting.
func onExit() {
        logger.Info("System tray exiting")
}

// ─── Tray Mode (used by --tray flag, connects to service via status file) ───

// RunTrayMode runs the tray icon as a separate process, polling the status file
// written by the service. This is used when the agent runs as a Windows Service
// (Session 0) and the tray needs to run in the user's session.
func RunTrayMode() {
        statusPath := ipc.StatusFilePath()

        systray.Run(func() {
                systray.SetTitle("⏳")
                systray.SetTooltip("NAS Backup Agent — connecting to service...")

                statusItem := systray.AddMenuItem("Status: Connecting...", "")
                statusItem.Disable()

                versionItem := systray.AddMenuItem("Version: —", "")
                versionItem.Disable()

                systray.AddSeparator()

                lastBackupItem := systray.AddMenuItem("Last backup: —", "")
                lastBackupItem.Disable()

                nextBackupItem := systray.AddMenuItem("Next backup: —", "")
                nextBackupItem.Disable()

                systray.AddSeparator()

                aboutItem := systray.AddMenuItem("About", "")

                // Poll status file every 3 seconds
                go func() {
                        ticker := time.NewTicker(3 * time.Second)
                        defer ticker.Stop()

                        for range ticker.C {
                                st, err := ipc.ReadStatus(statusPath)
                                if err != nil {
                                        // Service not running or status file not found
                                        systray.SetTitle("⏳")
                                        systray.SetTooltip("NAS Backup Agent — service not running")
                                        statusItem.SetTitle("Status: ⏳ Service not running")
                                        continue
                                }

                                // Update icon and tooltip based on status
                                switch st.Status {
                                case "idle":
                                        systray.SetTitle("✅")
                                        systray.SetTooltip(fmt.Sprintf("NAS Backup v%s — Up to date", st.Version))
                                        statusItem.SetTitle("Status: ✅ Up to date")
                                case "backing_up":
                                        systray.SetTitle("🔄")
                                        progress := st.Progress
                                        if progress == "" {
                                                progress = "in progress..."
                                        }
                                        systray.SetTooltip(fmt.Sprintf("NAS Backup v%s — Backing up: %s", st.Version, progress))
                                        statusItem.SetTitle("Status: 🔄 Backing up...")
                                case "error":
                                        systray.SetTitle("⚠️")
                                        systray.SetTooltip(fmt.Sprintf("NAS Backup v%s — Error: %s", st.Version, st.Error))
                                        statusItem.SetTitle("Status: ⚠️ " + st.Error)
                                default: // offline
                                        systray.SetTitle("⏳")
                                        systray.SetTooltip(fmt.Sprintf("NAS Backup v%s — Waiting for connection...", st.Version))
                                        statusItem.SetTitle("Status: ⏳ Waiting...")
                                }

                                if st.Version != "" {
                                        versionItem.SetTitle("Version: v" + st.Version)
                                }

                                if st.LastBackup != "" {
                                        lastBackupItem.SetTitle("Last backup: " + st.LastBackup)
                                } else {
                                        lastBackupItem.SetTitle("Last backup: —")
                                }

                                if st.NextBackup != "" {
                                        nextBackupItem.SetTitle("Next backup: " + st.NextBackup)
                                } else {
                                        nextBackupItem.SetTitle("Next backup: —")
                                }
                        }
                }()

                go func() {
                        <-aboutItem.ClickedCh
                        logger.Info("About: NAS Backup Agent")
                }()
        }, func() {
                logger.Info("System tray exiting")
        })
}
