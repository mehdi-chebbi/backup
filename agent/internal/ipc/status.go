package ipc

import (
        "encoding/json"
        "os"
        "path/filepath"
        "runtime"
        "sync"
)

// AgentStatus represents the current status of the agent, shared between
// the service (writer) and the tray process (reader) via a JSON file.
type AgentStatus struct {
        Status     string `json:"status"`              // idle, backing_up, error, offline
        LastBackup string `json:"last_backup,omitempty"`
        NextBackup string `json:"next_backup,omitempty"`
        Progress   string `json:"progress,omitempty"`
        Error      string `json:"error,omitempty"`
        Version    string `json:"version"`
}

// StatusServer is used by the service to maintain and persist the current status.
// It is concurrency-safe.
type StatusServer struct {
        mu     sync.Mutex
        status AgentStatus
        path   string
}

// NewStatusServer creates a new StatusServer that writes to the given file path.
func NewStatusServer(path string) *StatusServer {
        return &StatusServer{
                path: path,
                status: AgentStatus{
                        Status:  "offline",
                        Version: "",
                },
        }
}

// Update updates the current status and writes it to disk.
func (s *StatusServer) Update(st AgentStatus) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status = st
        return s.writeToFile()
}

// SetStatus updates only the status field and writes to disk.
func (s *StatusServer) SetStatus(status string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.Status = status
        return s.writeToFile()
}

// SetError updates the status to error with the given message.
func (s *StatusServer) SetError(msg string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.Status = "error"
        s.status.Error = msg
        return s.writeToFile()
}

// SetLastBackup updates the last backup time and sets status to idle.
func (s *StatusServer) SetLastBackup(timeStr string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.Status = "idle"
        s.status.LastBackup = timeStr
        s.status.Error = ""
        s.status.Progress = ""
        return s.writeToFile()
}

// SetProgress updates the backup progress and sets status to backing_up.
func (s *StatusServer) SetProgress(progress string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.Status = "backing_up"
        s.status.Progress = progress
        return s.writeToFile()
}

// SetNextBackup updates the next backup time.
func (s *StatusServer) SetNextBackup(timeStr string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.NextBackup = timeStr
        return s.writeToFile()
}

// SetVersion updates the agent version.
func (s *StatusServer) SetVersion(v string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.status.Version = v
        return s.writeToFile()
}

// GetStatus returns the current status (thread-safe read).
func (s *StatusServer) GetStatus() AgentStatus {
        s.mu.Lock()
        defer s.mu.Unlock()
        return s.status
}

// writeToFile writes the current status to the JSON file.
// Caller must hold the mutex.
func (s *StatusServer) writeToFile() error {
        if s.path == "" {
                return nil
        }

        data, err := json.Marshal(s.status)
        if err != nil {
                return err
        }

        // Write atomically: write to temp file, then rename
        tmpFile := s.path + ".tmp"
        if err := os.WriteFile(tmpFile, data, 0644); err != nil {
                return err
        }

        // Rename is atomic on the same volume
        if err := os.Rename(tmpFile, s.path); err != nil {
                os.Remove(tmpFile) //nolint:errcheck
                return err
        }

        return nil
}

// ReadStatus reads the agent status from the JSON file.
// Used by the tray process to poll the service's status.
func ReadStatus(path string) (*AgentStatus, error) {
        data, err := os.ReadFile(path)
        if err != nil {
                return nil, err
        }

        var st AgentStatus
        if err := json.Unmarshal(data, &st); err != nil {
                return nil, err
        }

        return &st, nil
}

// StatusFilePath returns the path to the status file.
func StatusFilePath() string {
        switch runtime.GOOS {
        case "windows":
                return filepath.Join(os.Getenv("ProgramData"), "BackupAgent", "status.json")
        case "darwin":
                return "/usr/local/etc/backup-agent/status.json"
        default:
                home, _ := os.UserHomeDir()
                return filepath.Join(home, ".backup-agent", "status.json")
        }
}
