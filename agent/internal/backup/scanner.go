package backup

import (
        "fmt"
        "os"
        "path/filepath"
        "runtime"
        "strings"
        "time"

        "backup-agent/internal/logger"
)

// ScannedFile represents a local file found during scanning.
type ScannedFile struct {
        RelPath  string    // Relative path from the base folder (e.g. "Documents/report.docx")
        AbsPath  string    // Absolute local path
        Size     int64     // File size in bytes
        ModTime  time.Time // Last modification time
        Priority int       // Upload priority (1=high, 2=medium, 3=low)
        IsLocked bool      // True if file couldn't be opened for reading
}

// ScanResult holds the result of scanning all backup folders.
type ScanResult struct {
        Files       []ScannedFile
        TotalSize   int64
        ScanTime    time.Time
        SkippedDirs int
        LockedFiles int
}

// priorityOrder maps file extensions to upload priority.
// Priority 1 = small/important docs first, 2 = medium, 3 = large files last.
var priorityOrder = map[string]int{
        // Priority 1: Documents, small important files
        ".doc": 1, ".docx": 1, ".xls": 1, ".xlsx": 1, ".ppt": 1, ".pptx": 1,
        ".txt": 1, ".rtf": 1, ".csv": 1, ".md": 1, ".pdf": 1,
        ".odt": 1, ".ods": 1, ".odp": 1, ".pages": 1, ".numbers": 1, ".key": 1,
        ".json": 1, ".xml": 1, ".yaml": 1, ".yml": 1, ".ini": 1, ".cfg": 1,
        ".html": 1, ".css": 1, ".js": 1, ".ts": 1, ".py": 1, ".go": 1,
        ".java": 1, ".c": 1, ".cpp": 1, ".h": 1, ".sh": 1, ".bat": 1,
        ".sql": 1, ".log": 1, ".env": 1,

        // Priority 2: Images, presentations, medium files
        ".jpg": 2, ".jpeg": 2, ".png": 2, ".gif": 2, ".bmp": 2, ".tiff": 2, ".tif": 2,
        ".svg": 2, ".webp": 2, ".ico": 2, ".psd": 2, ".ai": 2,
        ".mp3": 2, ".wav": 2, ".flac": 2, ".aac": 2, ".ogg": 2,
        ".zip": 2, ".rar": 2, ".7z": 2, ".tar": 2, ".gz": 2,
        ".dmg": 2, ".iso": 2, ".exe": 2, ".msi": 2,

        // Priority 3: Videos, large project files
        ".mp4": 3, ".avi": 3, ".mkv": 3, ".mov": 3, ".wmv": 3, ".flv": 3,
        ".webm": 3, ".m4v": 3, ".mpeg": 3, ".mpg": 3,
        ".vmdk": 3, ".vdi": 3, ".raw": 3, ".cr2": 3, ".nef": 3,
}

// getPriority returns the upload priority for a file based on extension and size.
func getPriority(filePath string, size int64) int {
        ext := strings.ToLower(filepath.Ext(filePath))

        if p, ok := priorityOrder[ext]; ok {
                return p
        }

        // Default: small files get higher priority
        if size < 10*1024*1024 { // < 10 MB
                return 1
        } else if size < 100*1024*1024 { // < 100 MB
                return 2
        }
        return 3
}

// ResolveBackupFolders converts folder names (like "Documents", "Music")
// to actual OS-specific paths. Also handles full paths (like "C:\Users\name\Folder").
func ResolveBackupFolders(folderNames []string, username string) []string {
        var resolved []string

        for _, name := range folderNames {
                // If it's an absolute path, use it as-is
                if filepath.IsAbs(name) {
                        resolved = append(resolved, name)
                        continue
                }

                // Try to resolve as a Windows known folder
                if runtime.GOOS == "windows" {
                        resolved = append(resolved, resolveWindowsFolder(name, username))
                } else {
                        // macOS / Linux: resolve from home directory
                        var home string
                        if runtime.GOOS == "darwin" && username != "" {
                                // macOS: use dscl to resolve home directory
                                // (more reliable — users can relocate their home folder)
                                home = resolveDarwinHomeDir(username)
                        } else {
                                var err error
                                home, err = os.UserHomeDir()
                                if err != nil {
                                        logger.Warn("Could not resolve home dir for folder %s: %v", name, err)
                                        continue
                                }
                        }
                        resolved = append(resolved, filepath.Join(home, name))
                }
        }

        return resolved
}

// resolveWindowsFolder resolves a folder name to its Windows path.
func resolveWindowsFolder(name, username string) string {
        // Common Windows known folders
        knownFolders := map[string]string{
                "Documents":  filepath.Join("C:", "Users", username, "Documents"),
                "Desktop":    filepath.Join("C:", "Users", username, "Desktop"),
                "Downloads":  filepath.Join("C:", "Users", username, "Downloads"),
                "Pictures":   filepath.Join("C:", "Users", username, "Pictures"),
                "Music":      filepath.Join("C:", "Users", username, "Music"),
                "Videos":     filepath.Join("C:", "Users", username, "Videos"),
                "Favorites":  filepath.Join("C:", "Users", username, "Favorites"),
                "Contacts":   filepath.Join("C:", "Users", username, "Contacts"),
                "Links":      filepath.Join("C:", "Users", username, "Links"),
                "SavedGames": filepath.Join("C:", "Users", username, "Saved Games"),
                "Searches":   filepath.Join("C:", "Users", username, "Searches"),
        }

        if path, ok := knownFolders[name]; ok {
                return path
        }

        // Fallback: treat as relative to user profile
        return filepath.Join("C:", "Users", username, name)
}

// ScanFolder walks a local folder and returns all files found.
func ScanFolder(localPath string, baseFolderName string) ([]ScannedFile, int64, int, error) {
        var files []ScannedFile
        var totalSize int64
        var lockedFiles int

        err := filepath.Walk(localPath, func(path string, info os.FileInfo, err error) error {
                if err != nil {
                        // Can't access this path — skip it
                        logger.Warn("Scan: cannot access %s: %v", path, err)
                        return nil
                }

                // Skip directories
                if info.IsDir() {
                        return nil
                }

                // Skip hidden files and folders (starting with .)
                relPath, err := filepath.Rel(localPath, path)
                if err != nil {
                        return nil
                }

                // Skip any path component starting with .
                parts := strings.Split(relPath, string(filepath.Separator))
                skipHidden := false
                for _, part := range parts {
                        if strings.HasPrefix(part, ".") {
                                skipHidden = true
                                break
                        }
                }
                if skipHidden {
                        return nil
                }

                // Skip files > 4 GB (QNAP API limitation for single upload)
                if info.Size() > 4*1024*1024*1024 {
                        logger.Warn("Scan: skipping large file (>4GB): %s (%d bytes)", relPath, info.Size())
                        return nil
                }

                // Check if file is locked by trying to open it
                isLocked := false
                f, err := os.Open(path)
                if err != nil {
                        // File is likely locked/in use
                        isLocked = true
                        lockedFiles++
                        logger.Warn("Scan: file locked: %s", relPath)
                } else {
                        f.Close()
                }

                // Build the relative path including the base folder name
                // e.g. "Documents/report.docx" (not just "report.docx")
                fullRelPath := filepath.Join(baseFolderName, relPath)

                file := ScannedFile{
                        RelPath:  filepath.ToSlash(fullRelPath), // Normalize to forward slashes
                        AbsPath:  path,
                        Size:     info.Size(),
                        ModTime:  info.ModTime(),
                        Priority: getPriority(path, info.Size()),
                        IsLocked: isLocked,
                }

                files = append(files, file)
                totalSize += info.Size()
                return nil
        })

        if err != nil {
                return nil, 0, 0, fmt.Errorf("scan folder %s: %w", localPath, err)
        }

        return files, totalSize, lockedFiles, nil
}

// ScanAllFolders scans all configured backup folders and returns aggregated results.
func ScanAllFolders(folderNames []string, username string) *ScanResult {
        result := &ScanResult{
                ScanTime: time.Now(),
        }

        resolvedPaths := ResolveBackupFolders(folderNames, username)
        logger.Info("Scanning %d folders: %v", len(resolvedPaths), folderNames)

        for i, folderName := range folderNames {
                localPath := resolvedPaths[i]

                // Check if the folder exists
                if _, err := os.Stat(localPath); os.IsNotExist(err) {
                        logger.Warn("Scan: folder does not exist: %s (%s)", folderName, localPath)
                        result.SkippedDirs++
                        continue
                }

                // Determine the base folder name for NAS path construction.
                // For named folders like "Documents", use the name directly.
                // For absolute paths like "C:\Users\mehdi\Projects", extract just the
                // last component ("Projects") so the NAS path is /Backups/user/Projects/
                // instead of /Backups/user/C:/Users/mehdi/Projects/
                baseName := folderName
                if filepath.IsAbs(folderName) {
                        baseName = filepath.Base(folderName)
                }

                files, size, locked, _ := ScanFolder(localPath, baseName)
                result.Files = append(result.Files, files...)
                result.TotalSize += size
                result.LockedFiles += locked
        }

        logger.Info("Scan complete: %d files found, %s total, %d locked, %d dirs skipped",
                len(result.Files), formatBytes(result.TotalSize), result.LockedFiles, result.SkippedDirs)

        return result
}

// SortByPriority sorts files by upload priority (1 first, then 2, then 3).
// Within the same priority, smaller files go first.
func SortByPriority(files []ScannedFile) []ScannedFile {
        // Simple insertion sort — good enough for typical file counts
        sorted := make([]ScannedFile, len(files))
        copy(sorted, files)

        for i := 1; i < len(sorted); i++ {
                for j := i; j > 0; j-- {
                        if sorted[j].Priority < sorted[j-1].Priority ||
                                (sorted[j].Priority == sorted[j-1].Priority && sorted[j].Size < sorted[j-1].Size) {
                                sorted[j], sorted[j-1] = sorted[j-1], sorted[j]
                        }
                }
        }

        return sorted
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
