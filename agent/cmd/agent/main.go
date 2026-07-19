package main

import (
        "context"
        "flag"
        "fmt"
        "os"
        "path/filepath"
        "runtime"
        "strings"
        "sync"
        "time"

        "backup-agent/internal/backup"
        "backup-agent/internal/config"
        "backup-agent/internal/dashboard"
        "backup-agent/internal/dns"
        "backup-agent/internal/ipc"
        "backup-agent/internal/logger"
        "backup-agent/internal/network"
        "backup-agent/internal/nas"
        "backup-agent/internal/sysinfo"
        "backup-agent/internal/tray"
        "backup-agent/internal/updater"

        "github.com/kardianos/service"

        "github.com/google/uuid"
)

// agentState holds the agent's runtime state (thread-safe).
type agentState struct {
        mu             sync.RWMutex
        registered     bool
        approved       bool
        backupRunning  bool
        cancelFunc     context.CancelFunc // non-nil while a backup is running
        progressBacked int                // files processed so far in the current session
        progressTotal  int                // total files queued in the current session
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

// StartBackup marks a backup as running and returns a cancellable context.
// The returned context is cancelled when CancelRunningBackup() is called
// (e.g. when the dashboard requests a stop). The caller MUST call FinishBackup
// when done to release the running flag and clear progress.
func (s *agentState) StartBackup() context.Context {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.backupRunning = true
        ctx, cancel := context.WithCancel(context.Background())
        s.cancelFunc = cancel
        s.progressBacked = 0
        s.progressTotal = 0
        return ctx
}

// FinishBackup marks the backup as no longer running and clears cancel + progress.
func (s *agentState) FinishBackup() {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.backupRunning = false
        if s.cancelFunc != nil {
                // Always call cancel() to release the context (no-op if already
                // cancelled). This avoids a context leak per context.WithCancel docs.
                s.cancelFunc()
                s.cancelFunc = nil
        }
        s.progressBacked = 0
        s.progressTotal = 0
}

// CancelRunningBackup signals the running backup (if any) to stop.
// Safe to call when no backup is running — it's a no-op then.
func (s *agentState) CancelRunningBackup() {
        s.mu.RLock()
        cancel := s.cancelFunc
        s.mu.RUnlock()
        if cancel != nil {
                logger.Info("⛔ Cancelling running backup (requested by dashboard)")
                cancel()
        }
}

// SetBackupProgress records live progress for the current session.
func (s *agentState) SetBackupProgress(backed, total int) {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.progressBacked = backed
        s.progressTotal = total
}

// GetBackupProgress returns the live (backed, total) progress of the current session.
func (s *agentState) GetBackupProgress() (int, int) {
        s.mu.RLock()
        defer s.mu.RUnlock()
        return s.progressBacked, s.progressTotal
}

func main() {
        trayFlag := flag.Bool("tray", false, "Run as tray helper (connects to service via status file)")
        quietFlag := flag.Bool("quiet", false, "Suppress console output (used by LaunchDaemon/systemd)")
        flag.Parse()

        // ─── Quiet mode: suppress stdout ──────────────────────────────
        if *quietFlag {
                os.Stdout, _ = os.Open(os.DevNull)
        }

        // ─── Tray mode: just show tray icon, poll status file ──────────
        if *trayFlag {
                tray.RunTrayMode()
                return
        }

        // ─── Subcommand handling ───────────────────────────────────────
        args := flag.Args()
        if len(args) > 0 {
                switch args[0] {
                case "install":
                        ensureElevated()
                        // Save the current username to config before installing.
                        // The service runs as SYSTEM/root, so it won't know the real username.
                        saveUsernameToConfig()
                        if err := updater.InstallService(); err != nil {
                                if updater.IsRelaunchExit(err) {
                                        os.Exit(0)
                                }
                                fmt.Fprintf(os.Stderr, "Install failed: %v\n", err)
                                os.Exit(1)
                        }
                        fmt.Println("NAS Backup Agent installed and started successfully!")
                        if runtime.GOOS == "darwin" {
                                fmt.Println("")
                                fmt.Println("⚠️  IMPORTANT: Grant Full Disk Access")
                                fmt.Println("   System Settings → Privacy & Security → Full Disk Access")
                                fmt.Println("   Click + and add: /usr/local/bin/backup-agent")
                                fmt.Println("")
                                // Open the Full Disk Access pane automatically
                                updater.OpenFullDiskAccessPane()
                        }
                        return

                case "uninstall":
                        ensureElevated()
                        if err := updater.UninstallService(); err != nil {
                                fmt.Fprintf(os.Stderr, "Uninstall failed: %v\n", err)
                                os.Exit(1)
                        }
                        fmt.Println("NAS Backup Agent uninstalled successfully!")
                        return

                default:
                        fmt.Fprintf(os.Stderr, "Unknown command: %s\nUsage: backup-agent [install|uninstall]\n", args[0])
                        os.Exit(1)
                }
        }

        // ─── Check if running as a Windows service ─────────────────────
        if isWindowsService() {
                runAsService()
                return
        }

        // ─── Non-Windows: run agent directly (no service framework) ────
        if runtime.GOOS != "windows" {
                prg := &program{}
                prg.exit = make(chan struct{})
                prg.runAgent()
                return
        }

        // ─── Running interactively (user double-clicked or ran from terminal) ──
        // If the service is already installed, start tray mode.
        // If not installed, install the service (triggers UAC).
        if updater.IsInstalled() {
                // Service is installed — just show the tray icon
                tray.RunTrayMode()
        } else {
                // First run — install as service (will trigger UAC prompt)
                fmt.Println("NAS Backup Agent is not installed. Installing as Windows service...")
                ensureElevated()
                saveUsernameToConfig()
                if err := updater.InstallService(); err != nil {
                        if updater.IsRelaunchExit(err) {
                                os.Exit(0)
                        }
                        fmt.Fprintf(os.Stderr, "Install failed: %v\n", err)
                        os.Exit(1)
                }
                fmt.Println("Installation complete! The agent is now running as a service.")
        }
}

// ─── Service mode ──────────────────────────────────────────────────

// runAsService runs the agent as a Windows Service using kardianos/service.
func runAsService() {
        prg := &program{}
        s, err := newService(prg)
        if err != nil {
                fmt.Fprintf(os.Stderr, "Failed to create service: %v\n", err)
                os.Exit(1)
        }

        if err := s.Run(); err != nil {
                fmt.Fprintf(os.Stderr, "Service run failed: %v\n", err)
                os.Exit(1)
        }
}

// program implements service.Interface for kardianos/service.
type program struct {
        cfg        *config.Config
        dashClient *dashboard.Client
        detector   *network.Detector
        state      *agentState
        statusSrv  *ipc.StatusServer
        exit       chan struct{}
}

func (p *program) Start(s service.Service) error {
        p.exit = make(chan struct{})
        go p.runAgent()
        return nil
}

func (p *program) Stop(s service.Service) error {
        select {
        case <-p.exit:
                // already closed
        default:
                close(p.exit)
        }
        return nil
}

// runAgent contains the main agent logic (runs in a goroutine when started as a service).
func (p *program) runAgent() {
        // ─── Cleanup old binary from previous update ────────────────
        updater.CleanupOldBinary()

        // Initialize logger
        if err := logger.Init(); err != nil {
                fmt.Fprintf(os.Stderr, "Failed to init logger: %v\n", err)
                return
        }
        defer logger.Close()

        logger.Info("═══════════════════════════════════════════")
        logger.Info("  NAS Backup Agent v%s starting (service mode)", config.AgentVersion)
        logger.Info("═══════════════════════════════════════════")

        // Initialize status server (writes status.json for tray to read)
        p.statusSrv = ipc.NewStatusServer(ipc.StatusFilePath())
        p.statusSrv.SetVersion(config.AgentVersion)
        p.statusSrv.SetStatus("offline")

        // Load or create config
        cfg, err := config.EnsureConfig()
        if err != nil {
                logger.Error("Failed to load config: %v", err)
                return
        }
        p.cfg = cfg

        // Override URLs from environment or defaults if not set
        if cfg.DashboardURL == "" {
                cfg.DashboardURL = config.DefaultDashboardURL
                cfg.Save()
        }
        if cfg.NASHost == "" {
                cfg.NASHost = config.NASHost
                cfg.Save()
        }

        // Generate UUID if this is first run
        if cfg.UUID == "" {
                newUUID := uuid.New().String()
                if err := cfg.SetUUID(newUUID); err != nil {
                        logger.Error("Failed to save UUID: %v", err)
                        return
                }
                logger.Info("Generated new UUID: %s", newUUID)
        }

        // If running as SYSTEM, the username in config was saved during install.
        // Use that for backup path resolution instead of the SYSTEM account name.
        logger.Info("UUID: %s", cfg.UUID)
        logger.Info("Dashboard: %s", cfg.DashboardURL)
        logger.Info("NAS: %s:%d", cfg.NASHost, cfg.NASPort)

        // Gather system info
        sys := sysinfo.Collect(config.AgentVersion)

        // Detect and save username on first run if not already set.
        // This is critical because the service runs as SYSTEM/root and
        // os.Getenv returns "SYSTEM"/"root" — but also because USERNAME
        // can return computer account names like "MEHDI$" which are invalid.
        if cfg.Username == "" {
                detected := detectValidUsername(sys.Username)
                if detected != "" {
                        cfg.Username = detected
                        cfg.Save()
                        logger.Info("Detected and saved username: %s", detected)
                }
        }

        // Override the username with the one saved in config (if available)
        // because the service runs as SYSTEM/root, os.Getenv returns "SYSTEM"/"root"
        if cfg.Username != "" && (sys.Username == "SYSTEM" || sys.Username == "root" || strings.HasSuffix(sys.Username, "$")) {
                sys.Username = cfg.Username
                logger.Info("Using saved username from config: %s", sys.Username)
        }

        logger.Info("Host: %s | User: %s | OS: %s %s", sys.Hostname, sys.Username, sys.OS, sys.OSVersion)
        logger.Info("IP: %s | Disk: %d/%d GB free/total", sys.IPAddress, sys.DiskFreeGB, sys.DiskTotalGB)

        // Create dashboard client
        dashClient := dashboard.NewClient(cfg.DashboardURL)
        p.dashClient = dashClient

        // Start network detector
        detector := network.NewDetector(cfg.NASHost, cfg.NASPort)
        detector.Start()
        defer detector.Stop()
        p.detector = detector

        // ─── Register with dashboard ────────────────────────────────────
        state := &agentState{}
        p.state = state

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
        if state.IsRegistered() && !state.IsApproved() {
                go func() {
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
                case <-p.exit:
                        logger.Info("Service stopping...")
                        p.statusSrv.SetStatus("offline")
                        return
                }

                // ─── Heartbeat ───────────────────────────────────────────
                if !state.IsRegistered() {
                        continue
                }

                // macOS: refresh console user on each heartbeat
                // The daemon runs as root, so we need to detect the real user dynamically
                if runtime.GOOS == "darwin" {
                        if consoleUser := sysinfo.GetConsoleUser(); consoleUser != "" && consoleUser != cfg.Username {
                                logger.Info("Console user changed: %q → %q", cfg.Username, consoleUser)
                                cfg.Username = consoleUser
                                cfg.Save()
                                sys.Username = consoleUser
                        }
                }

                // Refresh disk info for heartbeat
                _, diskFree := sysinfo.GetDiskInfo()

                // Snapshot live backup state for this heartbeat
                backupRunning := state.IsBackupRunning()
                progressBacked, progressTotal := state.GetBackupProgress()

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
                        BackupRunning:    backupRunning,
                        FilesBackedUp:    progressBacked,
                        FilesTotal:       progressTotal,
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

                // Log heartbeat status + update status server
                if state.IsApproved() {
                        if backupRunning {
                                logger.Info("Heartbeat OK — backup in progress: %d/%d files", progressBacked, progressTotal)
                        } else {
                                logger.Info("Heartbeat OK — status: idle, next backup: %s", hbResp.ScheduleTime)
                        }
                        p.statusSrv.Update(ipc.AgentStatus{
                                Status:     "idle",
                                NextBackup: hbResp.ScheduleTime,
                                LastBackup: "", // Will be filled by backup result
                                Version:    config.AgentVersion,
                        })
                } else {
                        logger.Info("Heartbeat OK — still pending approval")
                        p.statusSrv.SetStatus("offline")
                }

                // ─── Cancel backup (triggered from dashboard) ─────────
                if hbResp.CancelBackup && state.IsBackupRunning() {
                        state.CancelRunningBackup()
                }

                // ─── Force backup (triggered from dashboard) ─────────
                if hbResp.ForceBackup && state.IsApproved() && !state.IsBackupRunning() {
                        logger.Info("🔴 Force backup triggered from dashboard — starting backup NOW")
                        go runBackup(cfg, dashClient, detector, state, p.statusSrv)
                }

                // ─── Scheduled backup (one per slot per day) ───────────────
                // Dedup: each (date, time) slot fires at most once. The slot key is
                // persisted to config.json so a mid-slot agent restart won't re-fire.
                if state.IsApproved() && hbResp.ScheduleTime != "" && !state.IsBackupRunning() && detector.IsReachable() {
                        slotKey := currentSlotKey(hbResp.ScheduleTime)
                        if slotKey != "" && cfg.LastScheduledSlot != slotKey {
                                logger.Info("📅 Scheduled backup slot %s reached — starting backup", slotKey)
                                cfg.LastScheduledSlot = slotKey
                                if err := cfg.Save(); err != nil {
                                        logger.Warn("Failed to persist scheduled slot key: %v", err)
                                }
                                go runBackup(cfg, dashClient, detector, state, p.statusSrv)
                        }
                }

                // ─── Metadata (daily) ───────────────────────────────────
                if time.Since(lastMetadata) >= metadataInterval {
                        sys = sysinfo.Collect(config.AgentVersion)
                        // Override username for SYSTEM/computer-account context
                        if cfg.Username != "" && (sys.Username == "SYSTEM" || sys.Username == "root" || strings.HasSuffix(sys.Username, "$")) {
                                sys.Username = cfg.Username
                        }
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

                                logger.Info("Update applied — restarting service via SCM...")

                                // Restart via SCM API — the new binary will start as SYSTEM with full privileges
                                go func() {
                                        time.Sleep(2 * time.Second) // Give the event time to be sent
                                        if err := updater.RestartService(); err != nil {
                                                logger.Error("Failed to restart service via SCM: %v", err)
                                                // Fallback: exit the process; SCM recovery actions will restart it
                                                os.Exit(1)
                                        }
                                }()

                                // Stop our service so SCM can start the new binary
                                return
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

// runBackup executes a backup cycle in a goroutine.
func runBackup(cfg *config.Config, dashClient *dashboard.Client, detector *network.Detector, state *agentState, statusSrv *ipc.StatusServer) {
        if state.IsBackupRunning() {
                logger.Warn("Backup already running — skipping")
                return
        }

        ctx := state.StartBackup()
        defer state.FinishBackup()

        logger.Info("───────── Starting backup cycle ─────────")

        // Update status
        if statusSrv != nil {
                statusSrv.SetStatus("backing_up")
        }

        // Check NAS reachability
        if !detector.IsReachable() {
                logger.Warn("NAS not reachable — skipping backup")
                if statusSrv != nil {
                        statusSrv.SetError("NAS unreachable")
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
                if statusSrv != nil {
                        statusSrv.SetError("State load failed")
                }
                return
        }

        // Create NAS client
        nasClient := nas.NewClient(cfg.NASHost, cfg.NASPort, cfg.NASUser, cfg.NASPassword, config.NASHostKey)

        // Determine folders to back up
        folders := cfg.BackupFolders
        if len(folders) == 0 {
                folders = []string{"Documents", "Desktop", "Downloads", "Pictures"}
        }

        // Get username for path resolution
        sys := sysinfo.Collect(config.AgentVersion)

        // Override username for SYSTEM/computer-account context
        if cfg.Username != "" && (sys.Username == "SYSTEM" || sys.Username == "root" || strings.HasSuffix(sys.Username, "$")) {
                sys.Username = cfg.Username
        }

        // Create and run the backup engine
        engine := backup.NewEngine(nasClient, dashClient, backupState, cfg.BackupFolder, folders, sys.Username, cfg.UUID, func(backed, total int) {
                state.SetBackupProgress(backed, total)
        })
        result := engine.Run(ctx, false)

        // Send event based on result
        if result.Status == "completed" {
                logger.Info("Backup completed ✅ — %d files uploaded (%s)", result.FilesUploaded, formatBytes(result.BytesUploaded))
                if statusSrv != nil {
                        statusSrv.SetLastBackup(time.Now().Format("3:04 PM"))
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
        } else if result.Status == "cancelled" {
                logger.Info("Backup cancelled ⛔ — %d files uploaded before cancel", result.FilesUploaded)
                if statusSrv != nil {
                        statusSrv.SetStatus("idle")
                }
                _ = dashClient.SendEvent(dashboard.EventPayload{
                        UUID:      cfg.UUID,
                        EventType: "backup.cancelled",
                        Message:   fmt.Sprintf("Backup cancelled by user: %d files uploaded before cancel", result.FilesUploaded),
                        Metadata: map[string]interface{}{
                                "files_uploaded": result.FilesUploaded,
                                "bytes_uploaded": result.BytesUploaded,
                        },
                })
        } else if result.Status == "partial" {
                logger.Warn("Backup partial ⚠️ — %d uploaded, %d errors", result.FilesUploaded, len(result.Errors))
                if statusSrv != nil {
                        statusSrv.SetError("Partial backup")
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
                if statusSrv != nil {
                        statusSrv.SetError("Backup failed")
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

// currentSlotKey returns "YYYY-MM-DD_HH:MM" if we're inside a scheduled backup
// window (within 5 minutes of a scheduled time), or "" if we're outside all windows.
// The returned key uniquely identifies a slot on a given day, so it can be persisted
// to prevent the same slot from firing more than once across heartbeats/restarts.
func currentSlotKey(scheduleTime string) string {
        now := time.Now()

        // Support comma-separated times (e.g. "09:00,13:00" for twice-a-day backup)
        for _, t := range strings.Split(scheduleTime, ",") {
                t = strings.TrimSpace(t)
                scheduled, err := time.Parse("15:04", t)
                if err != nil {
                        continue
                }

                // Create today's scheduled time
                target := time.Date(now.Year(), now.Month(), now.Day(), scheduled.Hour(), scheduled.Minute(), 0, 0, now.Location())

                // Fire if we're within 5 minutes of the scheduled time
                diff := now.Sub(target)
                if diff >= 0 && diff < 5*time.Minute {
                        return now.Format("2006-01-02") + "_" + t
                }
        }

        return ""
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

// ─── Service helpers (platform-specific, separate files) ──────────
// These are defined in:
//   - service_detect_windows.go / service_detect_other.go  (isWindowsService)
//   - elevate_windows.go / elevate_other.go                (ensureElevated, isElevated)

// saveUsernameToConfig saves the current logged-in username to the agent config.
// This is needed because the service runs as SYSTEM/root, which can't detect the real user.
func saveUsernameToConfig() {
        cfg, err := config.EnsureConfig()
        if err != nil {
                return
        }
        if cfg.Username == "" {
                var username string
                if runtime.GOOS == "darwin" {
                        username = sysinfo.DetectUsername()
                } else {
                        username = detectValidUsername(os.Getenv("USERNAME"))
                }
                if username != "" {
                        cfg.Username = username
                        cfg.Save()
                }
        }
}

// newService creates a kardianos/service instance for the Windows service.
func newService(prg *program) (service.Service, error) {
        svcConfig := &service.Config{
                Name:        "BackupAgent",
                DisplayName: "NAS Backup Agent",
                Description: "Company-wide NAS backup service — backs up user files to network storage",
                Option: service.KeyValue{
                        "StartType": "automatic",
                },
        }
        return service.New(prg, svcConfig)
}

// detectValidUsername attempts to find a valid username that has an existing user profile.
// It handles common issues:
//   - "SYSTEM" or "root" when running as a service (should use saved config username)
//   - Computer account names ending with "$" (e.g. "MEHDI$")
//   - Missing user profile directories
//
// Returns empty string if no valid username can be determined.
func detectValidUsername(envUsername string) string {
        // Strip trailing $ (computer account name, e.g. "MEHDI$" → "MEHDI")
        username := strings.TrimSuffix(envUsername, "$")

        if username == "" || username == "SYSTEM" || username == "root" {
                // Try macOS detection first
                if runtime.GOOS == "darwin" {
                        if detected := sysinfo.DetectUsername(); detected != "" {
                                return detected
                        }
                }

                // On Windows, try to find the real user by scanning C:\Users\
                if runtime.GOOS == "windows" {
                        if detected := detectWindowsUser(); detected != "" {
                                return detected
                        }
                }

                return ""
        }

        // Validate that the user profile directory exists
        if runtime.GOOS == "windows" {
                profileDir := filepath.Join("C:", "Users", username)
                if _, err := os.Stat(profileDir); err != nil {
                        logger.Warn("User profile directory does not exist: %s — trying to detect real user", profileDir)
                        if detected := detectWindowsUser(); detected != "" {
                                return detected
                        }
                }
        }

        return username
}

// detectWindowsUser scans C:\Users\ for real user profiles,
// skipping system accounts (Public, Default, Default User, All Users).
func detectWindowsUser() string {
        usersDir := filepath.Join("C:", "Users")
        entries, err := os.ReadDir(usersDir)
        if err != nil {
                logger.Warn("Could not read C:\\Users\\: %v", err)
                return ""
        }

        skipUsers := map[string]bool{
                "Public": true, "Default": true, "Default User": true,
                "All Users": true, "desktop.ini": true,
        }

        for _, entry := range entries {
                if !entry.IsDir() {
                        continue
                }
                name := entry.Name()
                if skipUsers[name] || strings.HasPrefix(name, ".") || strings.HasSuffix(name, "$") {
                        continue
                }
                // Check that it looks like a real user profile (has Documents or Desktop)
                if _, err := os.Stat(filepath.Join(usersDir, name, "Documents")); err == nil {
                        return name
                }
                if _, err := os.Stat(filepath.Join(usersDir, name, "Desktop")); err == nil {
                        return name
                }
        }
        return ""
}
