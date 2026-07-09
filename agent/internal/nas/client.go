package nas

import (
        "encoding/base64"
        "fmt"
        "io"
        "os"
        "path"
        "strings"
        "sync"
        "time"

        "backup-agent/internal/logger"

        "github.com/pkg/sftp"
        "golang.org/x/crypto/ssh"
)

// Client communicates with the NAS via SFTP over SSH.
type Client struct {
        host      string
        port      int
        user      string
        keyB64    string // base64-encoded SSH private key PEM (embedded in binary)
        hostKey   string // raw SSH public key string for pinning

        sshClient  *ssh.Client
        sftpClient *sftp.Client
        mu         sync.Mutex
}

// NewClient creates a new NAS SFTP client.
// Connect() must be called before any file operations.
// keyB64 is the base64-encoded PEM private key, embedded in the binary at build time.
func NewClient(host string, port int, user string, keyB64 string, hostKey string) *Client {
        return &Client{
                host:    host,
                port:    port,
                user:    user,
                keyB64:  keyB64,
                hostKey: hostKey,
        }
}

// ─── Connection Lifecycle ────────────────────────────────────────────

// Connect establishes an SSH connection and opens an SFTP session.
// Replaces the old HTTP-based Login().
func (c *Client) Connect() error {
        c.mu.Lock()
        defer c.mu.Unlock()

        // Decode the embedded base64 private key
        keyPEM, err := base64.StdEncoding.DecodeString(c.keyB64)
        if err != nil {
                return fmt.Errorf("decode embedded SSH key (base64): %w", err)
        }

        signer, err := ssh.ParsePrivateKey(keyPEM)
        if err != nil {
                return fmt.Errorf("parse SSH private key: %w", err)
        }

        // Set up host key verification
        var hostKeyCallback ssh.HostKeyCallback
        if c.hostKey != "" {
                pk, err := ssh.ParsePublicKey([]byte(c.hostKey))
                if err != nil {
                        return fmt.Errorf("parse pinned host key: %w", err)
                }
                hostKeyCallback = ssh.FixedHostKey(pk)
        } else {
                logger.Warn("No SSH host key pinned — using InsecureIgnoreHostKey")
                hostKeyCallback = ssh.InsecureIgnoreHostKey()
        }

        sshConfig := &ssh.ClientConfig{
                User:            c.user,
                Auth:            []ssh.AuthMethod{ssh.PublicKeys(signer)},
                HostKeyCallback: hostKeyCallback,
                Timeout:         15 * time.Second,
        }

        addr := fmt.Sprintf("%s:%d", c.host, c.port)
        sshConn, err := ssh.Dial("tcp", addr, sshConfig)
        if err != nil {
                return fmt.Errorf("SSH dial %s: %w", addr, err)
        }

        sftpClient, err := sftp.NewClient(sshConn)
        if err != nil {
                sshConn.Close()
                return fmt.Errorf("open SFTP session on %s: %w", addr, err)
        }

        c.sshClient = sshConn
        c.sftpClient = sftpClient
        logger.Info("SFTP connected to %s", addr)
        return nil
}

// Close closes the SFTP session and SSH connection.
// Replaces the old HTTP-based Logout().
func (c *Client) Close() {
        c.mu.Lock()
        defer c.mu.Unlock()

        if c.sftpClient != nil {
                c.sftpClient.Close()
                c.sftpClient = nil
        }
        if c.sshClient != nil {
                c.sshClient.Close()
                c.sshClient = nil
        }
        logger.Info("SFTP disconnected")
}

// ─── Folder Operations ───────────────────────────────────────────────

// EnsureFolderPath creates all directories in a path recursively.
// e.g. "/Backups/mehdi/Documents/Projects" creates each level if needed.
// Treats "already exists" as success (same behavior as the old QNAP HTTP client).
func (c *Client) EnsureFolderPath(nasPath string) error {
        parts := strings.Split(strings.Trim(nasPath, "/"), "/")
        if len(parts) < 2 {
                return nil // Root-level share, nothing to create
        }

        currentPath := "/" + parts[0]
        for i := 1; i < len(parts); i++ {
                currentPath = currentPath + "/" + parts[i]
                if err := c.mkdir(currentPath); err != nil {
                        return fmt.Errorf("ensure path %s: %w", nasPath, err)
                }
        }

        return nil
}

// mkdir creates a single directory. Returns nil if it already exists.
func (c *Client) mkdir(p string) error {
        err := c.sftpClient.Mkdir(p)
        if err == nil {
                return nil
        }

        // SFTP returns an error if the directory already exists.
        // Check whether it actually exists — if so, that's fine.
        if _, statErr := c.sftpClient.Stat(p); statErr == nil {
                return nil // already exists, treat as success
        }

        return fmt.Errorf("mkdir %s: %w", p, err)
}

// ─── File Existence Check ────────────────────────────────────────────

// FileExists checks if a file exists on the NAS and returns its size.
// Returns (false, 0, nil) if the file doesn't exist (never errors on not-found),
// matching the old HTTP client's behavior.
func (c *Client) FileExists(nasPath string, filename string) (bool, int64, error) {
        fullPath := toSFTPPath(nasPath, filename)

        info, err := c.sftpClient.Stat(fullPath)
        if err != nil {
                // Any error (including not-found) → treat as not existing.
                // This matches the old HTTP behavior where unparseable responses
                // were treated as "probably not found."
                return false, 0, nil
        }

        return true, info.Size(), nil
}

// ─── File Upload ─────────────────────────────────────────────────────

// UploadFile uploads a local file to the NAS via SFTP.
// Streams directly from disk to the SSH connection — does NOT buffer the
// entire file in memory (this is the key improvement over the old HTTP client).
func (c *Client) UploadFile(localPath string, nasDestPath string, overwrite bool) error {
        remotePath := toSFTPPath(nasDestPath, filepathBase(localPath))

        // Open the local file
        localFile, err := os.Open(localPath)
        if err != nil {
                return fmt.Errorf("open local file: %w", err)
        }
        defer localFile.Close()

        // Create or overwrite the remote file
        var remoteFile *sftp.File
        if overwrite {
                // Create truncates existing files (O_TRUNC|O_CREATE)
                remoteFile, err = c.sftpClient.Create(remotePath)
        } else {
                // Fail if the file already exists (O_EXCL)
                remoteFile, err = c.sftpClient.OpenFile(remotePath, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
        }
        if err != nil {
                return fmt.Errorf("create remote file %s: %w", remotePath, err)
        }
        defer remoteFile.Close()

        // Stream from local disk → SFTP → SSH → NAS
        // No in-memory buffering of the entire file.
        written, err := io.Copy(remoteFile, localFile)
        if err != nil {
                return fmt.Errorf("upload %s: %w", localPath, err)
        }

        logger.Info("Uploaded %s → %s (%s)", localPath, remotePath, formatBytes(written))
        return nil
}

// ─── File Move (for .history/ versioning) ───────────────────────────

// MoveFile moves a file on the NAS (server-side, no download/reupload).
// sourcePath + sourceName = full source path (e.g. "/Backups/mehdi" + "report.docx")
// destPath + destFilename = full destination path (e.g. "/Backups/mehdi/.history" + "report_20250601.docx")
//
// Note: The destFilename parameter was added to fix the .history/ versioning bug.
// The old HTTP MoveFile always used the original filename, meaning only one
// historical version per file was ever kept. With this parameter, the caller
// can pass a date-suffixed filename so multiple versions accumulate correctly.
func (c *Client) MoveFile(sourcePath, sourceName, destPath, destFilename string) error {
        src := toSFTPPath(sourcePath, sourceName)
        dst := toSFTPPath(destPath, destFilename)

        if err := c.sftpClient.Rename(src, dst); err != nil {
                return fmt.Errorf("move %s → %s: %w", src, dst, err)
        }

        logger.Info("Moved %s → %s", src, dst)
        return nil
}

// ─── Helpers ─────────────────────────────────────────────────────────

// toSFTPPath joins a NAS directory and filename using forward slashes.
// SFTP always uses / as the path separator, regardless of the local OS.
func toSFTPPath(nasDir, filename string) string {
        return path.Join(nasDir, filename)
}

// filepathBase returns the base name of a file path.
// Uses filepath.Base to correctly handle backslash-separated Windows paths.
func filepathBase(p string) string {
        return path.Base(strings.ReplaceAll(p, "\\", "/"))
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