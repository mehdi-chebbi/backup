package config

import (
        "encoding/json"
        "fmt"
        "os"
        "path/filepath"
        "runtime"
)

// AgentVersion is the current version of the agent binary.
// Overridden at build time via: -ldflags "-X config.AgentVersion=X.Y.Z"
var AgentVersion = "1.0.0"

// NAS connection settings (single shared service account for all agents).
// All overridden at build time via ldflags.
var (
        NASHost    = "10.1.60.200"
        NASPort    = 22
        NASUser       = "backup-service"
        SSHPrivateKey = "" // base64-encoded SSH private key PEM, embedded via ldflags at build time
        NASHostKey    = "" // raw SSH public key string for host pinning, e.g. "ssh-ed25519 AAAA..."
)

// DefaultDashboardURL is the default dashboard API endpoint.
// Overridden at build time via: -ldflags "-X config.DefaultDashboardURL=http://..."
var DefaultDashboardURL = "http://10.1.60.200:3000"

// Config is the agent's local configuration, persisted to disk.
type Config struct {
        UUID              string   `json:"uuid"`
        DashboardURL      string   `json:"dashboard_url"`
        NASHost           string   `json:"nas_host"`
        NASPort           int      `json:"nas_port"`
        NASUser           string   `json:"nas_user"`
        SSHPrivateKey     string   `json:"-"` // never written to config.json (embedded in binary)
        AgentVersion      string   `json:"agent_version"`
        Approved          bool     `json:"approved"`
        ScheduleGroup     int      `json:"schedule_group,omitempty"`
        ScheduleTime      string   `json:"schedule_time,omitempty"`
        BackupFolder      string   `json:"backup_folder,omitempty"`
        FirstBackup       bool     `json:"first_backup,omitempty"`          // true until first backup completes
        BackupFolders     []string `json:"backup_folders,omitempty"`        // folders to back up (from dashboard)
        Username          string   `json:"username,omitempty"`              // saved during install for service (which runs as SYSTEM)
        LastScheduledSlot string   `json:"last_scheduled_slot,omitempty"`   // "YYYY-MM-DD_HH:MM" — dedup: one scheduled backup per slot per day
}

// IsFirstBackup returns true if the agent hasn't completed its first backup yet.
func (c *Config) IsFirstBackup() bool {
        return c.FirstBackup
}

// Paths returns OS-specific paths for config, state, and log files.
type Paths struct {
        ConfigDir string
        ConfigFile string
        StateFile  string
        LogFile    string
}

// GetPaths returns the platform-specific paths.
func GetPaths() Paths {
        var baseDir string
        switch runtime.GOOS {
        case "windows":
                baseDir = filepath.Join(os.Getenv("ProgramData"), "BackupAgent")
        case "darwin":
                baseDir = "/usr/local/etc/backup-agent"
        default:
                // Linux fallback
                home, _ := os.UserHomeDir()
                baseDir = filepath.Join(home, ".backup-agent")
        }

        return Paths{
                ConfigDir:  baseDir,
                ConfigFile: filepath.Join(baseDir, "config.json"),
                StateFile:  filepath.Join(baseDir, "state.json"),
                LogFile:    filepath.Join(baseDir, "agent.log"),
        }
}

// Load reads the config from disk. Returns a default config if file doesn't exist.
func Load() (*Config, error) {
        paths := GetPaths()

        data, err := os.ReadFile(paths.ConfigFile)
        if err != nil {
                if os.IsNotExist(err) {
                        return nil, nil // No config yet — first run
                }
                return nil, fmt.Errorf("read config: %w", err)
        }

        var cfg Config
        if err := json.Unmarshal(data, &cfg); err != nil {
                return nil, fmt.Errorf("parse config: %w", err)
        }

        return &cfg, nil
}

// Save writes the config to disk atomically (write to .tmp, then rename).
// This prevents corruption if the PC crashes or loses power during write.
func (c *Config) Save() error {
        paths := GetPaths()

        if err := os.MkdirAll(paths.ConfigDir, 0755); err != nil {
                return fmt.Errorf("create config dir: %w", err)
        }

        data, err := json.MarshalIndent(c, "", "  ")
        if err != nil {
                return fmt.Errorf("marshal config: %w", err)
        }

        // Write to temp file first, then rename atomically
        tmpFile := paths.ConfigFile + ".tmp"
        if err := os.WriteFile(tmpFile, data, 0644); err != nil {
                return fmt.Errorf("write temp config: %w", err)
        }

        // Rename is atomic on the same volume
        if err := os.Rename(tmpFile, paths.ConfigFile); err != nil {
                os.Remove(tmpFile) //nolint:errcheck
                return fmt.Errorf("rename config file: %w", err)
        }

        return nil
}

// DefaultConfig creates a new config with a fresh UUID and default values.
func DefaultConfig() (*Config, error) {
        return &Config{
                DashboardURL: DefaultDashboardURL,
                NASHost:      NASHost,
                NASPort:      NASPort,
                NASUser:      NASUser,
                SSHPrivateKey: SSHPrivateKey,
                AgentVersion: AgentVersion,
                Approved:     false,
        }, nil
}

// EnsureConfig loads existing config or creates a new one with a UUID.
func EnsureConfig() (*Config, error) {
        cfg, err := Load()
        if err != nil {
                return nil, err
        }

        if cfg != nil {
                // Fill in any missing fields
                if cfg.NASHost == "" {
                        cfg.NASHost = NASHost
                }
                if cfg.NASPort == 0 {
                        cfg.NASPort = NASPort
                }
                if cfg.NASUser == "" {
                        cfg.NASUser = NASUser
                }
                if cfg.SSHPrivateKey == "" {
                        cfg.SSHPrivateKey = SSHPrivateKey
                }
                if cfg.DashboardURL == "" {
                        cfg.DashboardURL = DefaultDashboardURL
                }
                return cfg, nil
        }

        // First run — generate new config
        cfg, err = DefaultConfig()
        if err != nil {
                return nil, err
        }

        if err := cfg.Save(); err != nil {
                return nil, fmt.Errorf("save new config: %w", err)
        }

        return cfg, nil
}

// SetUUID generates and saves a UUID if one doesn't exist yet.
func (c *Config) SetUUID(uuidStr string) error {
        c.UUID = uuidStr
        return c.Save()
}
