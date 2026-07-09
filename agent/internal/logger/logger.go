package logger

import (
        "fmt"
        "io"
        "log"
        "os"
        "path/filepath"
        "runtime"
        "sort"
        "strings"
        "sync"
        "time"

        "backup-agent/internal/config"
)

const (
        maxLogSize  = 10 * 1024 * 1024 // 10 MB
        maxLogFiles = 5
)

// Logger writes to both a log file and stdout, with rotation.
type Logger struct {
        infoLog  *log.Logger
        warnLog  *log.Logger
        errorLog *log.Logger
        file     *os.File
        mu       sync.Mutex
        fileSize int64
}

var defaultLogger *Logger

// Init initializes the global logger.
func Init() error {
        paths := config.GetPaths()

        if err := os.MkdirAll(paths.ConfigDir, 0755); err != nil {
                return fmt.Errorf("create log dir: %w", err)
        }

        // Rotate existing log if needed before opening
        rotateIfNeeded(paths.LogFile)

        f, err := os.OpenFile(paths.LogFile, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
        if err != nil {
                return fmt.Errorf("open log file: %w", err)
        }

        // Get current file size
        stat, _ := f.Stat()
        fileSize := int64(0)
        if stat != nil {
                fileSize = stat.Size()
        }

        // On Windows Service, os.Stdout is broken — write to file only.
        var writers []io.Writer
        writers = append(writers, f)
        if runtime.GOOS != "windows" {
                writers = append(writers, os.Stdout)
        }
        multiWriter := io.MultiWriter(writers...)

        defaultLogger = &Logger{
                infoLog:  log.New(multiWriter, "", 0),
                warnLog:  log.New(multiWriter, "", 0),
                errorLog: log.New(multiWriter, "", 0),
                file:     f,
                fileSize: fileSize,
        }

        return nil
}

// Close closes the log file.
func Close() {
        if defaultLogger != nil && defaultLogger.file != nil {
                defaultLogger.file.Close()
        }
}

func formatMessage(level, msg string) string {
        now := time.Now().Format("2006-01-02 15:04:05")
        return fmt.Sprintf("[%s] %-5s %s", now, level, msg)
}

// Info logs an info message.
func Info(format string, args ...interface{}) {
        if defaultLogger != nil {
                defaultLogger.mu.Lock()
                defer defaultLogger.mu.Unlock()
                defaultLogger.checkRotate()
                defaultLogger.infoLog.Println(formatMessage("INFO", fmt.Sprintf(format, args...)))
                defaultLogger.fileSize += int64(len(formatMessage("INFO", fmt.Sprintf(format, args...))) + 1)
        }
}

// Warn logs a warning message.
func Warn(format string, args ...interface{}) {
        if defaultLogger != nil {
                defaultLogger.mu.Lock()
                defer defaultLogger.mu.Unlock()
                defaultLogger.checkRotate()
                defaultLogger.warnLog.Println(formatMessage("WARN", fmt.Sprintf(format, args...)))
                defaultLogger.fileSize += int64(len(formatMessage("WARN", fmt.Sprintf(format, args...))) + 1)
        }
}

// Error logs an error message.
func Error(format string, args ...interface{}) {
        if defaultLogger != nil {
                defaultLogger.mu.Lock()
                defer defaultLogger.mu.Unlock()
                defaultLogger.checkRotate()
                defaultLogger.errorLog.Println(formatMessage("ERROR", fmt.Sprintf(format, args...)))
                defaultLogger.fileSize += int64(len(formatMessage("ERROR", fmt.Sprintf(format, args...))) + 1)
        }
}

// checkRotate checks if the log file needs rotation and rotates if needed.
func (l *Logger) checkRotate() {
        if l.fileSize >= maxLogSize {
                l.rotate()
        }
}

// rotate performs log file rotation.
func (l *Logger) rotate() {
        if l.file == nil {
                return
        }

        paths := config.GetPaths()

        // Close current file
        l.file.Close()

        // Rename current log to .1, .2, etc.
        // Shift existing rotated files: .4 → .5, .3 → .4, .2 → .3, .1 → .2
        for i := maxLogFiles - 1; i >= 1; i-- {
                oldPath := fmt.Sprintf("%s.%d", paths.LogFile, i)
                newPath := fmt.Sprintf("%s.%d", paths.LogFile, i+1)
                if _, err := os.Stat(oldPath); err == nil {
                        os.Rename(oldPath, newPath) //nolint:errcheck
                }
        }

        // Rename current log to .1
        os.Rename(paths.LogFile, paths.LogFile+".1") //nolint:errcheck

        // Open new log file
        f, err := os.OpenFile(paths.LogFile, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
        if err != nil {
                // Fallback to stdout only
                l.infoLog = log.New(os.Stdout, "", 0)
                l.warnLog = log.New(os.Stdout, "", 0)
                l.errorLog = log.New(os.Stdout, "", 0)
                return
        }

        l.file = f
        l.fileSize = 0

        var writers []io.Writer
        writers = append(writers, f)
        if runtime.GOOS != "windows" {
                writers = append(writers, os.Stdout)
        }
        multiWriter := io.MultiWriter(writers...)
        l.infoLog = log.New(multiWriter, "", 0)
        l.warnLog = log.New(multiWriter, "", 0)
        l.errorLog = log.New(multiWriter, "", 0)

        // Clean up old log files beyond maxLogFiles
        cleanupOldLogs(paths.LogFile)
}

// rotateIfNeeded checks if rotation is needed before opening (for startup).
func rotateIfNeeded(logPath string) {
        stat, err := os.Stat(logPath)
        if err != nil {
                return // File doesn't exist yet
        }

        if stat.Size() >= maxLogSize {
                // Perform rotation
                for i := maxLogFiles - 1; i >= 1; i-- {
                        oldPath := fmt.Sprintf("%s.%d", logPath, i)
                        newPath := fmt.Sprintf("%s.%d", logPath, i+1)
                        if _, err := os.Stat(oldPath); err == nil {
                                os.Rename(oldPath, newPath) //nolint:errcheck
                        }
                }
                os.Rename(logPath, logPath+".1") //nolint:errcheck
        }
}

// cleanupOldLogs removes rotated log files beyond the max count.
func cleanupOldLogs(logPath string) {
        dir := filepath.Dir(logPath)
        base := filepath.Base(logPath)

        entries, err := os.ReadDir(dir)
        if err != nil {
                return
        }

        // Find all rotated log files
        var rotated []string
        for _, entry := range entries {
                if strings.HasPrefix(entry.Name(), base+".") && entry.Name() != base {
                        rotated = append(rotated, filepath.Join(dir, entry.Name()))
                }
        }

        // Sort by suffix number descending
        sort.Sort(sort.Reverse(sort.StringSlice(rotated)))

        // Remove files beyond maxLogFiles
        for i := maxLogFiles; i < len(rotated); i++ {
                os.Remove(rotated[i]) //nolint:errcheck
        }
}
