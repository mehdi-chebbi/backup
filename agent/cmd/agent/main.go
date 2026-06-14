package main

import (
        "flag"
        "fmt"
        "os"
        "os/exec"
        "runtime"
        "strings"
        "sync"
        "time"

        "backup-agent/internal/backup"
        "backup-agent/internal/config"
        "backup-agent/internal/dashboard"
        "backup-agent/internal/dns"
        "backup-agent/internal/logger"
        "backup-agent/internal/network"
        "backup-agent/internal/nas"
        "backup-agent/internal/sysinfo"
        "backup-agent/internal/tray"
        "backup-agent/internal/updater"

        "github.com/google/uuid"
)

// agentState holds the agent's runtime state (thread-safe).
type agentState struct {
        mu            sync.RWMutex
        registered    bool
        approved      bool
        backupRunning bool
}

func (s *agentState) IsRegistered() bool {
        s.mu.RLock()
        defer s.mu.RUnlock()
        return s.registered
}

func (s *agentState) IsApproved() bool {
        s.mu.RLock()
        defer s.mu.RUnlock()
        return s.approved
}

func (s *agentState) Set(registered, approved bool) {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.registered = registered
        s.approved = approved
}

func (s *agentState) IsBackupRunning() bool {
        s.mu.RLock()
        defer s.mu.RUnlock()
        return s.backupRunning
}

func (s *agentState) SetBackupRunning(running bool) {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.backupRunning = running
}

func main() {
        install := flag.Bool("install", false, "Install agent (set auto-start, register with dashboard)")
        uninstall := flag.Bool("uninstall", false, "Uninstall agent (remove auto-start)")
        quiet := flag.Bool("quiet", false, "Run quietly (no console window, used by auto-start)")
        noTray := flag.Bool("no-tray", false, "Run without system tray icon")
        dashboardURL := flag.String("dashboard", "", "Dashboard API URL")
        nasURL := flag.String("nas", "", "NAS URL for connectivity checks")
        flag.Parse()

        // ─── Uninstall mode ─────────────────────────────────────────
        if *uninstall {
                if err := updater.UninstallAutoStart(); err != nil {
                        fmt.Fprintf(os.Stderr, "Uninstall failed: %v\n", err)
                        os.Exit(1)
                }
                fmt.Println("Agent uninstalled successfully")
                return
        }

        // ─── Self-install: on Windows, copy exe to ProgramData and relaunch ──
        if !updater.IsInstalled() {
                fmt.Println("First run — installing to ProgramData...")
                relaunched, err := updater.SelfInstall()
                if err != nil {
                        fmt.Fprintf(os.Stderr, "Self-install failed: %v\n", err)
                        // Continue running from current location as fallback
                } else if relaunched {
                        // Successfully relaunched from install dir — exit this instance
                        os.Exit(0)
                }
        }

        // ─── Cleanup old binary from previous update ────────────────
        updater.CleanupOldBinary()

        // Initialize logger
        if err := logger.Init(); err != nil {
                fmt.Fprintf(os.Stderr, "Failed to init logger: %v\n", err)
                os.Exit(1)
        }
        defer logger.Close()

        logger.Info("═══════════════════════════════════════════")
        logger.Info("  NAS Backup Agent v%s starting...", config.AgentVersion)
        logger.Info("═══════════════════════════════════════════")

        // Load or create config
        cfg, err := config.EnsureConfig()
        if err != nil {
                logger.Error("Failed to load config: %v", err)
                os.Exit(1)
        }

        // ─── First-run setup: if no dashboard URL configured, ask for it ───
        isFirstRun := cfg.DashboardURL == "" || cfg.UUID == ""

        // Override URLs from command line if provided
        urlChanged := false
        if *dashboardURL != "" {
                cfg.DashboardURL = *dashboardURL
                urlChanged = true
        } else if cfg.DashboardURL == "" {
                cfg.DashboardURL = config.DefaultDashboardURL
                urlChanged = true
        }
        if *nasURL != "" {
                cfg.NASURL = *nasURL
                urlChanged = true
        } else if cfg.NASURL == "" {
                cfg.NASURL = config.NASURL
                urlChanged = true
        }

        // Auto-install on first run (double-click scenario)
        if isFirstRun && !*install {
                logger.Info("First run detected — auto-installing...")
                if err := updater.InstallAutoStart(); err != nil {
                        logger.Warn("Failed to install auto-start: %v", err)
                } else {
                        logger.Info("Auto-start installed — agent will start on boot")
                }
        }

        if urlChanged {
                cfg.Save()
        }

        // Generate UUID if this is first run
        if cfg.UUID == "" {
                newUUID := uuid.New().String()
                if err := cfg.SetUUID(newUUID); err != nil {
                        logger.Error("Failed to save UUID: %v", err)
                        os.Exit(1)
                }
                logger.Info("Generated new UUID: %s", newUUID)
        }

        logger.Info("UUID: %s", cfg.UUID)
        logger.Info("Dashboard: %s", cfg.DashboardURL)
        logger.Info("NAS: %s", cfg.NASURL)

        // ─── Install mode ─────────────────────────────────────────
        if *install {
                logger.Info("Install mode — registering auto-start...")
                if err := updater.InstallAutoStart(); err != nil {
                        logger.Error("Failed to install auto-start: %v", err)
                } else {
                        logger.Info("Auto-start installed ✅ — agent will start on boot")
                }
                // Continue running after install (don't exit)
        }

        // ─── Quiet mode (suppress console on Windows) ──────────────
        if *quiet {
                // On Windows, the console is already attached.
                // For true hidden console, the binary should be built with
                // -ldflags="-H windowsgui" or use a .bat wrapper.
                logger.Info("Running in quiet mode")
        }

        // ─── System tray ──────────────────────────────────────────
        trayInstance := tray.NewTray()
        if !*noTray {
                go trayInstance.Run()
        }

        // Gather system info
        sys := sysinfo.Collect(config.AgentVersion)
        logger.Info("Host: %s | User: %s | OS: %s %s", sys.Hostname, sys.Username, sys.OS, sys.OSVersion)
        logger.Info("IP: %s | Disk: %d/%d GB free/total", sys.IPAddress, sys.DiskFreeGB, sys.DiskTotalGB)

        // Create dashboard client
        dashClient := dashboard.NewClient(cfg.DashboardURL)

        // Start network detector
        detector := network.NewDetector(cfg.NASURL)
        detector.Start()
        defer detector.Stop()

        // ─── Register with dashboard ────────────────────────────────────
        // Note: Registration goes to the Dashboard API, NOT the NAS.
        // NAS reachability is only needed for backup operations.
        state := &agentState{}

        for attempt := 1; attempt <= 5; attempt++ {
                resp, err := dashClient.Register(cfg, dashboard.RegisterPayload{
                        Hostname:    sys.Hostname,
                        Username:    sys.Username,
                        OS:          sys.OS,
                        OSVersion:   sys.OSVersion,
                        IPAddress:   sys.IPAddress,
                        CPU:         sys.CPU,
                        RAMGB:       sys.RAMGB,
                        DiskTotalGB: sys.DiskTotalGB,
                        DiskFreeGB:  sys.DiskFreeGB,
                })

                if err != nil {
                        logger.Error("Registration attempt %d failed: %v", attempt, err)
                        time.Sleep(10 * time.Second)
                        continue
                }

                state.Set(true, resp.Approved)
                if resp.Approved {
                        logger.Info("Agent registered and APPROVED ✅")
                } else {
                        logger.Info("Agent registered — PENDING admin approval ⏳")
                }
                break
        }

        if !state.IsRegistered() {
                logger.Warn("Could not register with dashboard — will retry in main loop")
        }

        // Send initial metadata
        if state.IsRegistered() {
                if err := dashClient.SendMetadata(dashboard.MetadataPayload{
                        UUID:         cfg.UUID,
                        Hostname:     sys.Hostname,
                        Username:     sys.Username,
                        OS:           sys.OS,
                        OSVersion:    sys.OSVersion,
                        AgentVersion: config.AgentVersion,
                        CPU:          sys.CPU,
                        RAMGB:        sys.RAMGB,
                        DiskTotalGB:  sys.DiskTotalGB,
                        DiskFreeGB:   sys.DiskFreeGB,
                        IPAddress:    sys.IPAddress,
                        MACAddress:   sys.MACAddress,
                }); err != nil {
                        logger.Warn("Failed to send metadata: %v", err)
                }

                // Send startup event
                if err := dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "agent.started",
                        Message:   fmt.Sprintf("Agent v%s started on %s", config.AgentVersion, sys.Hostname),
                        Metadata: map[string]interface{}{
                                "version":  config.AgentVersion,
                                "hostname": sys.Hostname,
                                "os":       sys.OS,
                                "username": sys.Username,
                        },
                }); err != nil {
                        logger.Warn("Failed to send startup event: %v", err)
                }
        }

        // ─── Main Loop ──────────────────────────────────────────────────
        logger.Info("Entering main loop...")

        heartbeatInterval := 10 * time.Second
        metadataInterval := 24 * time.Hour
        lastMetadata := time.Now()

        heartbeatTicker := time.NewTicker(heartbeatInterval)
        defer heartbeatTicker.Stop()

        triggerHeartbeat := make(chan struct{}, 1)

        // Retry registration in background if it failed initially
        if !state.IsRegistered() {
                go func() {
                        for {
                                time.Sleep(30 * time.Second)

                                resp, err := dashClient.Register(cfg, dashboard.RegisterPayload{
                                        Hostname:    sys.Hostname,
                                        Username:    sys.Username,
                                        OS:          sys.OS,
                                        OSVersion:   sys.OSVersion,
                                        IPAddress:   sys.IPAddress,
                                        CPU:         sys.CPU,
                                        RAMGB:       sys.RAMGB,
                                        DiskTotalGB: sys.DiskTotalGB,
                                        DiskFreeGB:  sys.DiskFreeGB,
                                })
                                if err != nil {
                                        logger.Warn("Registration retry failed: %v", err)
                                        continue
                                }

                                state.Set(true, resp.Approved)
                                if resp.Approved {
                                        logger.Info("Agent APPROVED ✅")
                                        select {
                                        case triggerHeartbeat <- struct{}{}:
                                        default:
                                        }
                                } else {
                                        logger.Info("Agent registered — still PENDING approval ⏳")
                                }
                                return
                        }
                }()
        }

        // Also check for approval if registered but not yet approved
        // Poll every 15 seconds — it's a tiny GET request and we want near-instant approval.
        if state.IsRegistered() && !state.IsApproved() {
                go func() {
                        // Check immediately, then every 15 seconds
                        checkApproval := func() bool {
                                configResp, err := dashClient.GetConfig(cfg.UUID)
                                if err != nil {
                                        logger.Warn("Approval check failed: %v", err)
                                        return false
                                }

                                if configResp.Approved {
                                        state.Set(true, true)
                                        logger.Info("Agent APPROVED ✅ (detected via config check)")
                                        select {
                                        case triggerHeartbeat <- struct{}{}:
                                        default:
                                        }
                                        return true
                                }
                                return false
                        }

                        // Immediate first check
                        if checkApproval() {
                                return
                        }

                        ticker := time.NewTicker(15 * time.Second)
                        defer ticker.Stop()
                        for range ticker.C {
                                if checkApproval() {
                                        return
                                }
                                logger.Info("Still waiting for admin approval...")
                        }
                }()
        }

        for {
                select {
                case <-heartbeatTicker.C:
                case <-triggerHeartbeat:
                        heartbeatTicker.Reset(heartbeatInterval)
                }
                // ─── Heartbeat ───────────────────────────────────────────
                // Heartbeat goes to the Dashboard API — not gated by NAS reachability.
                // NAS reachability only gates backup operations (Phase 2).
                if !state.IsRegistered() {
                        continue // Still waiting for registration
                }

                // Refresh disk info for heartbeat
                _, diskFree := sysinfo.GetDiskInfo()

                hbResp, err := dashClient.Heartbeat(dashboard.HeartbeatPayload{
                        UUID:             cfg.UUID,
                        Status:           getAgentStatus(state),
                        AgentVersion:     config.AgentVersion,
                        OS:               sys.OS,
                        Arch:             runtime.GOARCH,
                        OSVersion:        sys.OSVersion,
                        PCName:           sys.Hostname,
                        Username:         sys.Username,
                        IPAddress:        sys.IPAddress,
                        LocalDiskFreeGB:  diskFree,
                        LocalDiskTotalGB: sys.DiskTotalGB,
                })

                if err != nil {
                        logger.Warn("Heartbeat failed: %v", err)
                        continue
                }

                // Update approval state from heartbeat response
                if hbResp.Approved && !state.IsApproved() {
                        state.Set(true, true)
                        logger.Info("Agent APPROVED ✅ (via heartbeat)")
                }

                // Update config from heartbeat response
                if hbResp.BackupFolder != "" {
                        cfg.BackupFolder = hbResp.BackupFolder
                        cfg.ScheduleGroup = hbResp.ScheduleGroup
                        cfg.ScheduleTime = hbResp.ScheduleTime
                        if len(hbResp.BackupFoldersLocal) > 0 {
                                cfg.BackupFolders = hbResp.BackupFoldersLocal
                        }
                        cfg.Save()
                }

                // Log heartbeat status
                if state.IsApproved() {
                        logger.Info("Heartbeat OK — status: idle, next backup: %s", hbResp.ScheduleTime)
                        // Update tray
                        if trayInstance != nil {
                                trayInstance.Update(tray.TrayInfo{
                                        Status:     tray.StatusIdle,
                                        NextBackup: hbResp.ScheduleTime,
                                })
                        }
                } else {
                        logger.Info("Heartbeat OK — still pending approval")
                        if trayInstance != nil {
                                trayInstance.SetStatus(tray.StatusOffline)
                        }
                }

                // ─── Force backup (triggered from dashboard) ─────────
                if hbResp.ForceBackup && state.IsApproved() && !state.IsBackupRunning() {
                        logger.Info("🔴 Force backup triggered from dashboard — starting backup NOW")
                        go runBackup(cfg, dashClient, detector, state, trayInstance)
                }

                // ─── Scheduled backup ───────────────────────────────
                if state.IsApproved() && hbResp.ScheduleTime != "" && !state.IsBackupRunning() && detector.IsReachable() {
                        if isTimeForBackup(hbResp.ScheduleTime) {
                                logger.Info("📅 Scheduled backup time reached: %s — starting backup", hbResp.ScheduleTime)
                                go runBackup(cfg, dashClient, detector, state, trayInstance)
                        }
                }

                // ─── Metadata (daily) ───────────────────────────────────
                if time.Since(lastMetadata) >= metadataInterval {
                        sys = sysinfo.Collect(config.AgentVersion)
                        if err := dashClient.SendMetadata(dashboard.MetadataPayload{
                                UUID:         cfg.UUID,
                                Hostname:     sys.Hostname,
                                Username:     sys.Username,
                                OS:           sys.OS,
                                OSVersion:    sys.OSVersion,
                                AgentVersion: config.AgentVersion,
                                CPU:          sys.CPU,
                                RAMGB:        sys.RAMGB,
                                DiskTotalGB:  sys.DiskTotalGB,
                                DiskFreeGB:   sys.DiskFreeGB,
                                IPAddress:    sys.IPAddress,
                                MACAddress:   sys.MACAddress,
                        }); err != nil {
                                logger.Warn("Failed to send daily metadata: %v", err)
                        } else {
                                lastMetadata = time.Now()
                                logger.Info("Daily metadata sent ✅")
                        }
                }

                // ─── Check for updates ──────────────────────────────────
                if hbResp.UpdateAvailable && hbResp.UpdateDownloadURL != nil {
                        logger.Info("Update available: v%s — downloading and applying...", stringValue(hbResp.LatestVersion))

                        // Send update started event
                        _ = dashClient.SendEvent(dashboard.EventPayload{
                                UUID:      cfg.UUID,
                                EventType: "update.started",
                                Message:   fmt.Sprintf("Update to v%s started", stringValue(hbResp.LatestVersion)),
                                Metadata: map[string]interface{}{
                                        "new_version": stringValue(hbResp.LatestVersion),
                                },
                        })

                        u := updater.NewUpdater(dashClient)
                        if u.CheckAndUpdate(cfg.UUID, hbResp.UpdateAvailable, hbResp.UpdateDownloadURL, hbResp.UpdateChecksum, hbResp.LatestVersion) {
                                // Send update applied event (best effort before restart)
                                _ = dashClient.SendEvent(dashboard.EventPayload{
                                        UUID:      cfg.UUID,
                                        EventType: "update.applied",
                                        Message:   fmt.Sprintf("Agent updated to v%s", stringValue(hbResp.LatestVersion)),
                                        Metadata: map[string]interface{}{
                                                "new_version": stringValue(hbResp.LatestVersion),
                                        },
                                })

                                logger.Info("Update applied — restarting agent...")
                                // Start the new binary as a detached process, then exit
                                exe, err := os.Executable()
                                if err != nil {
                                        logger.Error("Failed to get exe path for restart: %v", err)
                                        os.Exit(0)
                                }
                                cmd := exec.Command(exe)
                                cmd.Stdin = nil
                                cmd.Stdout = nil
                                cmd.Stderr = nil
                                setDetachFlags(cmd)
                                if err := cmd.Start(); err != nil {
                                        logger.Error("Failed to start new binary: %v", err)
                                }
                                os.Exit(0)
                        }
                }

                // ─── DNS commands ──────────────────────────────────────
                if len(hbResp.DnsCommands) > 0 {
                        logger.Info("Received %d DNS commands from dashboard", len(hbResp.DnsCommands))
                        go func() {
                                // Convert dashboard commands to dns package commands
                                cmds := make([]dns.DnsCommand, len(hbResp.DnsCommands))
                                for i, c := range hbResp.DnsCommands {
                                        cmds[i] = dns.DnsCommand{
                                                ID:        c.ID,
                                                Action:    c.Action,
                                                Hostname:  c.Hostname,
                                                IPAddress: c.IPAddress,
                                        }
                                }
                                results := dns.ApplyCommands(cmds)
                                // Report results back to dashboard
                                var payloads []dashboard.DnsCommandResultPayload
                                for _, r := range results {
                                        payloads = append(payloads, dashboard.DnsCommandResultPayload{
                                                CommandID:    r.CommandID,
                                                Success:      r.Success,
                                                ErrorMessage: r.Error,
                                        })
                                }
                                if err := dashClient.SendDnsCommandResult(cfg.UUID, payloads); err != nil {
                                        logger.Warn("[DNS] Failed to report command results: %v", err)
                                } else {
                                        applied := 0
                                        failed := 0
                                        for _, r := range results {
                                                if r.Success {
                                                        applied++
                                                } else {
                                                        failed++
                                                }
                                        }
                                        logger.Info("[DNS] Results reported: %d applied, %d failed", applied, failed)

                                        // Send DNS event
                                        if failed > 0 {
                                                var errMsgs []string
                                                for _, r := range results {
                                                        if !r.Success {
                                                                errMsgs = append(errMsgs, r.Error)
                                                        }
                                                }
                                                _ = dashClient.SendEvent(dashboard.EventPayload{
                                                        UUID:      cfg.UUID,
                                                        EventType: "dns.failed",
                                                        Message:   fmt.Sprintf("DNS update failed: %s", strings.Join(errMsgs, "; ")),
                                                        Metadata: map[string]interface{}{
                                                                "applied": applied,
                                                                "failed":  failed,
                                                        },
                                                })
                                        } else {
                                                _ = dashClient.SendEvent(dashboard.EventPayload{
                                                        UUID:      cfg.UUID,
                                                        EventType: "dns.applied",
                                                        Message:   fmt.Sprintf("DNS hosts updated: %d entries applied", applied),
                                                        Metadata: map[string]interface{}{
                                                                "applied": applied,
                                                        },
                                                })
                                        }
                                }
                        }()
                }
        }
}

// getAgentStatus returns the agent's current status string.
func getAgentStatus(state *agentState) string {
        if !state.IsRegistered() {
                return "pending"
        }
        if !state.IsApproved() {
                return "pending_approval"
        }
        return "idle"
}

// stringValue safely dereferences a *string.
func stringValue(s *string) string {
        if s == nil {
                return ""
        }
        return *s
}

// isTimeForBackup checks if it's time to run the scheduled backup.
// The schedule is a time like "09:00" — we run if we're within a 5-minute window.
func isTimeForBackup(scheduleTime string) bool {
        now := time.Now()
        scheduled, err := time.Parse("15:04", scheduleTime)
        if err != nil {
                return false
        }

        // Create today's scheduled time
        target := time.Date(now.Year(), now.Month(), now.Day(), scheduled.Hour(), scheduled.Minute(), 0, 0, now.Location())

        // Run if we're within 5 minutes of the scheduled time
        diff := now.Sub(target)
        if diff >= 0 && diff < 5*time.Minute {
                return true
        }

        return false
}

// runBackup executes a backup cycle in a goroutine.
func runBackup(cfg *config.Config, dashClient *dashboard.Client, detector *network.Detector, state *agentState, trayInstance *tray.Tray) {
        if state.IsBackupRunning() {
                logger.Warn("Backup already running — skipping")
                return
        }

        state.SetBackupRunning(true)
        defer state.SetBackupRunning(false)

        logger.Info("───────── Starting backup cycle ─────────")

        // Update tray
        if trayInstance != nil {
                trayInstance.SetStatus(tray.StatusBackingUp)
        }

        // Check NAS reachability
        if !detector.IsReachable() {
                logger.Warn("NAS not reachable — skipping backup")
                if trayInstance != nil {
                        trayInstance.SetError("NAS unreachable")
                }
                // Send event: NAS unreachable
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.failed",
                        Message:   "Backup skipped: NAS unreachable",
                        Metadata: map[string]interface{}{
                                "reason": "nas_unreachable",
                        },
                })
                return
        }

        // Send event: backup started
        _ = dashClient.SendEvent(dashboard.EventPayload{
                UUID:      cfg.UUID,
                EventType: "backup.started",
                Message:   "Backup session started",
        })

        // Load backup state
        backupState, err := backup.LoadState()
        if err != nil {
                logger.Error("Failed to load backup state: %v", err)
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.failed",
                        Message:   fmt.Sprintf("Backup failed: could not load state (%v)", err),
                        Metadata:  map[string]interface{}{"reason": "state_load_error"},
                })
                return
        }

        // Create NAS client
        nasClient := nas.NewClient(cfg.NASURL, cfg.NASUser, cfg.NASPassword)

        // Determine folders to back up
        folders := cfg.BackupFolders
        if len(folders) == 0 {
                folders = []string{"Documents", "Desktop", "Downloads", "Pictures"}
        }

        // Get username for path resolution
        sys := sysinfo.Collect(config.AgentVersion)

        // Create and run the backup engine
        engine := backup.NewEngine(nasClient, dashClient, backupState, cfg.BackupFolder, folders, sys.Username, cfg.UUID)
        result := engine.Run(false) // false = not forced (this is called from scheduled/force, engine doesn't care)

        // Send event based on result
        if result.Status == "completed" {
                logger.Info("Backup completed ✅ — %d files uploaded (%s)", result.FilesUploaded, formatBytes(result.BytesUploaded))
                if trayInstance != nil {
                        trayInstance.SetLastBackup(time.Now())
                }
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.completed",
                        Message:   fmt.Sprintf("Backup completed: %d files uploaded, %s transferred", result.FilesUploaded, formatBytes(result.BytesUploaded)),
                        Metadata: map[string]interface{}{
                                "files_uploaded": result.FilesUploaded,
                                "bytes_uploaded": result.BytesUploaded,
                                "files_scanned":  result.FilesScanned,
                                "files_skipped":  result.FilesSkipped,
                                "duration_sec":   int(result.FinishedAt.Sub(result.StartedAt).Seconds()),
                        },
                })
        } else if result.Status == "partial" {
                logger.Warn("Backup partial ⚠️ — %d uploaded, %d errors", result.FilesUploaded, len(result.Errors))
                if trayInstance != nil {
                        trayInstance.SetError("Partial backup")
                }
                var partialErrs []string
                for i, e := range result.Errors {
                        if i >= 5 {
                                partialErrs = append(partialErrs, fmt.Sprintf("... and %d more", len(result.Errors)-5))
                                break
                        }
                        partialErrs = append(partialErrs, fmt.Sprintf("%s: %s", e.File, e.Error))
                }
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.partial",
                        Message:   fmt.Sprintf("Backup partial (%d uploaded, %d errors): %s", result.FilesUploaded, len(result.Errors), strings.Join(partialErrs, "; ")),
                        Metadata: map[string]interface{}{
                                "files_uploaded": result.FilesUploaded,
                                "error_count":    len(result.Errors),
                                "bytes_uploaded": result.BytesUploaded,
                        },
                })
        } else {
                logger.Error("Backup failed ❌")
                if trayInstance != nil {
                        trayInstance.SetError("Backup failed")
                }
                failMsg := ""
                if result.FatalError != "" {
                        failMsg = fmt.Sprintf("Backup failed: %s", result.FatalError)
                } else {
                        var failErrs []string
                        for i, e := range result.Errors {
                                if i >= 5 {
                                        failErrs = append(failErrs, fmt.Sprintf("... and %d more", len(result.Errors)-5))
                                        break
                                }
                                failErrs = append(failErrs, fmt.Sprintf("%s: %s", e.File, e.Error))
                        }
                        failMsg = fmt.Sprintf("Backup failed (%d errors): %s", len(result.Errors), strings.Join(failErrs, "; "))
                }
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.failed",
                        Message:   failMsg,
                        Metadata: map[string]interface{}{
                                "error_count":    len(result.Errors),
                                "files_uploaded": result.FilesUploaded,
                                "bytes_uploaded": result.BytesUploaded,
                                "fatal_error":    result.FatalError,
                        },
                })
        }
}

func formatBytes(b int64) string {
        const (
                KB = 1024
                MB = KB * 1024
                GB = MB * 1024
        )
        switch {
        case b >= GB:
                return fmt.Sprintf("%.2f GB", float64(b)/float64(GB))
        case b >= MB:
                return fmt.Sprintf("%.2f MB", float64(b)/float64(MB))
        case b >= KB:
                return fmt.Sprintf("%.2f KB", float64(b)/float64(KB))
        default:
                return fmt.Sprintf("%d B", b)
        }
}
