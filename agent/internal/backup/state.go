package backup

import (
        "encoding/json"
        "fmt"
        "os"
        "path/filepath"
        "sync"
        "time"

        "backup-agent/internal/config"
        "backup-agent/internal/logger"
)

// FileState tracks the backup state of a single file.
type FileState struct {
        Size     int64     `json:"size"`
        ModTime  time.Time `json:"mod_time"`
        Uploaded bool      `json:"uploaded"`
        NASPath  string    `json:"nas_path"`
        Retries  int       `json:"retries"` // consecutive failures
}

// State represents the incremental backup state.
type State struct {
        LastBackup time.Time           `json:"last_backup"`
        Files      map[string]*FileState `json:"files"`
        mu         sync.Mutex
}

// LoadState loads the state file from disk. Returns a new empty state if not found.
func LoadState() (*State, error) {
        paths := config.GetPaths()

        data, err := os.ReadFile(paths.StateFile)
        if err != nil {
                if os.IsNotExist(err) {
                        // First run — no state file yet
                        return &State{
                                Files: make(map[string]*FileState),
                        }, nil
                }
                return nil, fmt.Errorf("read state: %w", err)
        }

        var state State
        if err := json.Unmarshal(data, &state.Files); err != nil {
                // Try the full format
                var fullState struct {
                        LastBackup time.Time           `json:"last_backup"`
                        Files      map[string]*FileState `json:"files"`
                }
                if err2 := json.Unmarshal(data, &fullState); err2 != nil {
                        return nil, fmt.Errorf("parse state: %w", err)
                }
                state.LastBackup = fullState.LastBackup
                state.Files = fullState.Files
        }

        if state.Files == nil {
                state.Files = make(map[string]*FileState)
        }

        logger.Info("State loaded: %d files tracked, last backup: %s",
                len(state.Files), state.LastBackup.Format("2006-01-02 15:04:05"))

        return &state, nil
}

// Save writes the state file to disk atomically (write to .tmp, then rename).
// This prevents corruption if the PC crashes or loses power during write.
func (s *State) Save() error {
        paths := config.GetPaths()

        if err := os.MkdirAll(filepath.Dir(paths.StateFile), 0755); err != nil {
                return fmt.Errorf("create state dir: %w", err)
        }

        s.mu.Lock()
        defer s.mu.Unlock()

        data, err := json.MarshalIndent(s, "", "  ")
        if err != nil {
                return fmt.Errorf("marshal state: %w", err)
        }

        // Write to temp file first, then rename atomically
        tmpFile := paths.StateFile + ".tmp"
        if err := os.WriteFile(tmpFile, data, 0644); err != nil {
                return fmt.Errorf("write temp state: %w", err)
        }

        // Rename is atomic on the same volume
        if err := os.Rename(tmpFile, paths.StateFile); err != nil {
                os.Remove(tmpFile) //nolint:errcheck
                return fmt.Errorf("rename state file: %w", err)
        }

        return nil
}

// NeedsUpload checks if a file needs to be uploaded (new or changed).
func (s *State) NeedsUpload(relPath string, size int64, modTime time.Time) bool {
        s.mu.Lock()
        defer s.mu.Unlock()

        existing, ok := s.Files[relPath]
        if !ok {
                return true // New file
        }

        if !existing.Uploaded {
                return true // Previously failed
        }

        // Changed file (different size or mod time)
        if existing.Size != size || !existing.ModTime.Equal(modTime) {
                return true
        }

        return false // Already backed up and unchanged
}

// IsLockedFile checks if a file has been consistently locked.
func (s *State) IsLockedFile(relPath string) bool {
        s.mu.Lock()
        defer s.mu.Unlock()

        existing, ok := s.Files[relPath]
        if !ok {
                return false
        }

        return existing.Retries >= 3
}

// MarkUploaded marks a file as successfully uploaded.
func (s *State) MarkUploaded(relPath string, nasPath string, size int64, modTime time.Time) {
        s.mu.Lock()
        defer s.mu.Unlock()

        s.Files[relPath] = &FileState{
                Size:     size,
                ModTime:  modTime,
                Uploaded: true,
                NASPath:  nasPath,
                Retries:  0, // Reset retry counter on success
        }
}

// MarkFailed marks a file as failed to upload.
func (s *State) MarkFailed(relPath string, size int64, modTime time.Time) {
        s.mu.Lock()
        defer s.mu.Unlock()

        existing, ok := s.Files[relPath]
        retries := 1
        if ok {
                retries = existing.Retries + 1
        }

        s.Files[relPath] = &FileState{
                Size:     size,
                ModTime:  modTime,
                Uploaded: false,
                Retries:  retries,
        }

        if retries >= 3 {
                logger.Warn("File has failed %d consecutive times: %s (will report to dashboard)", retries, relPath)
        }
}

// MarkLocked marks a file as locked (couldn't read).
func (s *State) MarkLocked(relPath string, size int64, modTime time.Time) {
        s.mu.Lock()
        defer s.mu.Unlock()

        existing, ok := s.Files[relPath]
        retries := 1
        if ok {
                retries = existing.Retries + 1
        }

        s.Files[relPath] = &FileState{
                Size:     size,
                ModTime:  modTime,
                Uploaded: false,
                Retries:  retries,
        }
}

// GetFailedFiles returns files that have been failing (3+ retries) for alert reporting.
func (s *State) GetFailedFiles() []string {
        s.mu.Lock()
        defer s.mu.Unlock()

        var failed []string
        for path, state := range s.Files {
                if state.Retries >= 3 && !state.Uploaded {
                        failed = append(failed, path)
                }
        }
        return failed
}

// GetExistingFile returns the state for an existing file, or nil if not tracked.
func (s *State) GetExistingFile(relPath string) *FileState {
        s.mu.Lock()
        defer s.mu.Unlock()

        return s.Files[relPath]
}

// SetLastBackup updates the last backup timestamp.
func (s *State) SetLastBackup(t time.Time) {
        s.mu.Lock()
        defer s.mu.Unlock()
        s.LastBackup = t
}

// PruneMissing removes state entries for files that no longer exist on disk.
// This keeps the state file from growing unbounded over time.
// existingRelPaths is a set of relative paths found during the last scan.
func (s *State) PruneMissing(existingRelPaths map[string]bool) int {
        s.mu.Lock()
        defer s.mu.Unlock()

        pruned := 0
        for relPath := range s.Files {
                if !existingRelPaths[relPath] {
                        delete(s.Files, relPath)
                        pruned++
                }
        }

        if pruned > 0 {
                logger.Info("Pruned %d deleted files from state", pruned)
        }

        return pruned
}
