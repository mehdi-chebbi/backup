package dashboard

import (
        "bytes"
        "encoding/json"
        "fmt"
        "io"
        "net/http"
        "time"

        "backup-agent/internal/config"
        "backup-agent/internal/logger"
)

// Client communicates with the Dashboard API.
type Client struct {
        baseURL    string
        httpClient *http.Client
}

// NewClient creates a new dashboard API client.
func NewClient(baseURL string) *Client {
        return &Client{
                baseURL: baseURL,
                httpClient: &http.Client{
                        Timeout: 30 * time.Second,
                },
        }
}

// ─── Response Types ────────────────────────────────────────────────

// RegisterResponse is returned by POST /api/agent/register.
type RegisterResponse struct {
        Approved bool   `json:"approved"`
        Message  string `json:"message,omitempty"`
}

// HeartbeatResponse is returned by POST /api/agent/heartbeat.
type HeartbeatResponse struct {
        Approved          bool     `json:"approved"`
        ConfigUpdated     bool     `json:"config_updated"`
        ForceBackup       bool     `json:"force_backup"`
        CancelBackup      bool     `json:"cancel_backup"`
        UpdateAvailable   bool     `json:"update_available"`
        UpdateDownloadURL *string  `json:"update_download_url"`
        UpdateChecksum    *string  `json:"update_checksum"`
        LatestVersion     *string  `json:"latest_version"`

        // Config fields (returned inline with heartbeat)
        NASURL             string   `json:"nas_url,omitempty"`
        BackupFolder       string   `json:"backup_folder,omitempty"`
        BackupFoldersLocal []string `json:"backup_folders_local,omitempty"`
        ScheduleGroup      int      `json:"schedule_group,omitempty"`
        ScheduleTime       string   `json:"schedule_time,omitempty"`
        HeartbeatInterval  int      `json:"heartbeat_interval,omitempty"`
        DnsCommands        []DnsCommand `json:"dns_commands,omitempty"`
}

// ConfigResponse is returned by GET /api/agent/config.
type ConfigResponse struct {
        Approved          bool    `json:"approved"`
        NASURL            string  `json:"nas_url,omitempty"`
        BackupFolder      string  `json:"backup_folder,omitempty"`
        BackupFoldersLocal []string `json:"backup_folders_local,omitempty"`
        ScheduleGroup     int     `json:"schedule_group,omitempty"`
        ScheduleTime      string  `json:"schedule_time,omitempty"`
        HeartbeatInterval int     `json:"heartbeat_interval,omitempty"`
        LatestVersion     string  `json:"latest_version,omitempty"`
        UpdateAvailable   bool    `json:"update_available"`
        UpdateDownloadURL *string `json:"update_download_url"`
        UpdateChecksum    *string `json:"update_checksum"`
}

// DnsCommand represents a DNS command from the dashboard.
type DnsCommand struct {
        ID        int    `json:"id"`
        Action    string `json:"action"`
        Hostname  string `json:"hostname"`
        IPAddress string `json:"ip_address"`
}

// ErrorResponse represents an API error.
type ErrorResponse struct {
        Error string `json:"error"`
}

// ─── Register ──────────────────────────────────────────────────────

// RegisterPayload is sent on first install.
type RegisterPayload struct {
        UUID         string `json:"uuid"`
        Hostname     string `json:"hostname"`
        Username     string `json:"username"`
        OS           string `json:"os"`
        OSVersion    string `json:"os_version"`
        IPAddress    string `json:"ip_address,omitempty"`
        AgentVersion string `json:"agent_version"`
        CPU          string `json:"cpu,omitempty"`
        RAMGB        int    `json:"ram_gb,omitempty"`
        DiskTotalGB  int    `json:"disk_total_gb,omitempty"`
        DiskFreeGB   int    `json:"disk_free_gb,omitempty"`
}

// Register sends the initial device registration to the dashboard.
func (c *Client) Register(cfg *config.Config, payload RegisterPayload) (*RegisterResponse, error) {
        payload.UUID = cfg.UUID
        payload.AgentVersion = config.AgentVersion

        var resp RegisterResponse
        if err := c.doPost("/api/agent/register", payload, &resp); err != nil {
                return nil, fmt.Errorf("register: %w", err)
        }

        return &resp, nil
}

// ─── Heartbeat ─────────────────────────────────────────────────────

// HeartbeatPayload is sent every 5 minutes.
type HeartbeatPayload struct {
        UUID             string `json:"uuid"`
        Status           string `json:"status"`
        LastBackup       string `json:"last_backup,omitempty"`
        AgentVersion     string `json:"agent_version"`
        OS               string `json:"os,omitempty"`
        Arch             string `json:"arch,omitempty"`
        OSVersion        string `json:"os_version,omitempty"`
        PCName           string `json:"pc_name,omitempty"`
        Username         string `json:"username,omitempty"`
        IPAddress        string `json:"ip_address,omitempty"`
        LocalDiskFreeGB  int    `json:"local_disk_free_gb,omitempty"`
        LocalDiskTotalGB int    `json:"local_disk_total_gb,omitempty"`

        // Live backup runtime state (reported each heartbeat while a backup is running)
        BackupRunning bool `json:"backup_running"`
        FilesBackedUp int  `json:"files_backed_up,omitempty"`
        FilesTotal    int  `json:"files_total,omitempty"`
}

// Heartbeat sends a heartbeat to the dashboard and receives config back.
func (c *Client) Heartbeat(payload HeartbeatPayload) (*HeartbeatResponse, error) {
        var resp HeartbeatResponse
        if err := c.doPost("/api/agent/heartbeat", payload, &resp); err != nil {
                return nil, fmt.Errorf("heartbeat: %w", err)
        }

        return &resp, nil
}

// ─── Config ────────────────────────────────────────────────────────

// GetConfig fetches the current agent config from the dashboard.
func (c *Client) GetConfig(uuid string) (*ConfigResponse, error) {
        url := fmt.Sprintf("/api/agent/config?uuid=%s", uuid)

        var resp ConfigResponse
        if err := c.doGet(url, &resp); err != nil {
                return nil, fmt.Errorf("get config: %w", err)
        }

        return &resp, nil
}

// ─── Metadata ──────────────────────────────────────────────────────

// MetadataPayload is sent on startup and daily.
type MetadataPayload struct {
        UUID         string `json:"uuid"`
        Hostname     string `json:"hostname"`
        Username     string `json:"username"`
        OS           string `json:"os"`
        OSVersion    string `json:"os_version"`
        AgentVersion string `json:"agent_version"`
        CPU          string `json:"cpu,omitempty"`
        RAMGB        int    `json:"ram_gb,omitempty"`
        DiskTotalGB  int    `json:"disk_total_gb,omitempty"`
        DiskFreeGB   int    `json:"disk_free_gb,omitempty"`
        IPAddress    string `json:"ip_address,omitempty"`
        MACAddress   string `json:"mac_address,omitempty"`
}

// SendMetadata sends machine specs to the dashboard.
func (c *Client) SendMetadata(payload MetadataPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/agent/metadata", payload, &resp); err != nil {
                return fmt.Errorf("send metadata: %w", err)
        }

        return nil
}

// ─── Backup Log ────────────────────────────────────────────────────

// BackupLogPayload is sent after each backup session.
type BackupLogPayload struct {
        UUID           string         `json:"uuid"`
        SessionID      string         `json:"session_id"`
        StartedAt      string         `json:"started_at"`
        FinishedAt     string         `json:"finished_at,omitempty"`
        Status         string         `json:"status"`
        FilesScanned   int            `json:"files_scanned"`
        FilesUploaded  int            `json:"files_uploaded"`
        FilesSkipped   int            `json:"files_skipped"`
        FilesLocked    int            `json:"files_locked"`
        FilesTooLarge  int            `json:"files_too_large"`
        BytesUploaded  int64          `json:"bytes_uploaded"`
        Errors         []BackupError  `json:"errors,omitempty"`
        LogText        string         `json:"log_text,omitempty"`
}

// BackupError represents a single file error during backup.
type BackupError struct {
        File    string `json:"file"`
        Error   string `json:"error"`
        Retries int    `json:"retries"`
}

// SendBackupLog sends a backup session log to the dashboard.
func (c *Client) SendBackupLog(payload BackupLogPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/agent/backup-log", payload, &resp); err != nil {
                return fmt.Errorf("send backup log: %w", err)
        }

        logger.Info("Backup log sent to dashboard ✅")
        return nil
}

// ─── Backup Result ─────────────────────────────────────────────────

// BackupResultPayload is a summary sent after each backup.
type BackupResultPayload struct {
        UUID            string `json:"uuid"`
        SessionID       string `json:"session_id"`
        Status          string `json:"status"`
        FilesUploaded   int    `json:"files_uploaded"`
        BytesUploaded   int64  `json:"bytes_uploaded"`
        DurationSeconds int    `json:"duration_seconds"`
        IsFirstBackup   bool   `json:"is_first_backup"`
}

// SendBackupResult sends a backup summary to the dashboard.
func (c *Client) SendBackupResult(payload BackupResultPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/agent/backup-result", payload, &resp); err != nil {
                return fmt.Errorf("send backup result: %w", err)
        }

        return nil
}

// ─── Update Result ─────────────────────────────────────────────────

// UpdateResultPayload reports the outcome of an auto-update.
type UpdateResultPayload struct {
        UUID         string `json:"uuid"`
        Version      string `json:"version"`
        Success      bool   `json:"success"`
        ErrorMessage string `json:"error_message,omitempty"`
}

// SendUpdateResult reports the outcome of an auto-update attempt.
func (c *Client) SendUpdateResult(payload UpdateResultPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/agent/update-result", payload, &resp); err != nil {
                return fmt.Errorf("send update result: %w", err)
        }

        return nil
}

// ─── DNS Command Result ────────────────────────────────────────────

// DnsCommandResultPayload reports the outcome of a single DNS command.
type DnsCommandResultPayload struct {
        CommandID    int    `json:"command_id"`
        Success      bool   `json:"success"`
        ErrorMessage string `json:"error_message,omitempty"`
}

// SendDnsCommandResult reports the outcome of applying DNS commands.
func (c *Client) SendDnsCommandResult(uuid string, results []DnsCommandResultPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/dns/command-result", map[string]interface{}{
                "uuid":    uuid,
                "results": results,
        }, &resp); err != nil {
                return fmt.Errorf("send dns command result: %w", err)
        }
        return nil
}

// ─── Agent Event ───────────────────────────────────────────────────

// EventPayload is sent for any agent activity worth logging.
type EventPayload struct {
        UUID      string                 `json:"uuid"`
        EventType string                 `json:"event_type"`
        Message   string                 `json:"message"`
        Metadata  map[string]interface{} `json:"metadata,omitempty"`
}

// SendEvent logs an agent event to the dashboard.
func (c *Client) SendEvent(payload EventPayload) error {
        var resp struct {
                Success bool `json:"success"`
        }
        if err := c.doPost("/api/agent/event", payload, &resp); err != nil {
                return fmt.Errorf("send event: %w", err)
        }
        return nil
}

// ─── HTTP Helpers ──────────────────────────────────────────────────

func (c *Client) doGet(path string, result interface{}) error {
        url := c.baseURL + path

        resp, err := c.httpClient.Get(url)
        if err != nil {
                return fmt.Errorf("GET %s: %w", path, err)
        }
        defer resp.Body.Close()

        body, err := io.ReadAll(resp.Body)
        if err != nil {
                return fmt.Errorf("read response: %w", err)
        }

        if resp.StatusCode >= 400 {
                var errResp ErrorResponse
                if json.Unmarshal(body, &errResp) == nil && errResp.Error != "" {
                        return fmt.Errorf("HTTP %d: %s", resp.StatusCode, errResp.Error)
                }
                return fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(body))
        }

        if err := json.Unmarshal(body, result); err != nil {
                return fmt.Errorf("parse response: %w", err)
        }

        return nil
}

func (c *Client) doPost(path string, payload interface{}, result interface{}) error {
        url := c.baseURL + path

        data, err := json.Marshal(payload)
        if err != nil {
                return fmt.Errorf("marshal payload: %w", err)
        }

        resp, err := c.httpClient.Post(url, "application/json", bytes.NewReader(data))
        if err != nil {
                return fmt.Errorf("POST %s: %w", path, err)
        }
        defer resp.Body.Close()

        body, err := io.ReadAll(resp.Body)
        if err != nil {
                return fmt.Errorf("read response: %w", err)
        }

        if resp.StatusCode >= 400 {
                var errResp ErrorResponse
                if json.Unmarshal(body, &errResp) == nil && errResp.Error != "" {
                        return fmt.Errorf("HTTP %d: %s", resp.StatusCode, errResp.Error)
                }
                return fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(body))
        }

        if err := json.Unmarshal(body, result); err != nil {
                return fmt.Errorf("parse response: %w (body: %s)", err, string(body))
        }

        return nil
}
