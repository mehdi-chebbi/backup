package nas

import (
        "bytes"
        "encoding/base64"
        "encoding/json"
        "encoding/xml"
        "fmt"
        "io"
        "mime/multipart"
        "net/http"
        "net/url"
        "os"
        "path"
        "strconv"
        "strings"
        "sync"
        "time"

        "backup-agent/internal/logger"
)

// Client communicates with the QNAP NAS API.
type Client struct {
        baseURL    string
        username   string
        password   string
        sid        string
        sidExpiry  time.Time
        httpClient *http.Client
        mu         sync.Mutex
}

// NewClient creates a new NAS API client.
func NewClient(baseURL, username, password string) *Client {
        return &Client{
                baseURL:  strings.TrimRight(baseURL, "/"),
                username: username,
                password: password,
                httpClient: &http.Client{
                        Timeout: 60 * time.Second,
                },
        }
}

// ─── Auth ──────────────────────────────────────────────────────────

type loginResponse struct {
        XMLName    xml.Name `xml:"QDocRoot"`
        AuthPassed string   `xml:"authPassed"`
        AuthSID    string   `xml:"authSid"`
        IsAdmin    string   `xml:"isAdmin"`
        Username   string   `xml:"username"`
}

// Login authenticates to the NAS and returns the SID.
func (c *Client) Login() error {
        c.mu.Lock()
        defer c.mu.Unlock()

        encodedPwd := base64.StdEncoding.EncodeToString([]byte(c.password))
        loginURL := fmt.Sprintf("%s/cgi-bin/authLogin.cgi?user=%s&pwd=%s&serviceKey=1",
                c.baseURL, url.QueryEscape(c.username), url.QueryEscape(encodedPwd))

        resp, err := c.httpClient.Get(loginURL)
        if err != nil {
                return fmt.Errorf("NAS login request: %w", err)
        }
        defer resp.Body.Close()

        body, err := io.ReadAll(resp.Body)
        if err != nil {
                return fmt.Errorf("NAS login read: %w", err)
        }

        var loginResp loginResponse
        if err := xml.Unmarshal(body, &loginResp); err != nil {
                return fmt.Errorf("NAS login parse: %w (body: %s)", err, string(body))
        }

        if loginResp.AuthPassed != "1" {
                return fmt.Errorf("NAS login failed: authPassed=%s", loginResp.AuthPassed)
        }

        c.sid = loginResp.AuthSID
        c.sidExpiry = time.Now().Add(25 * time.Minute) // QNAP SID usually lasts ~30 min
        logger.Info("NAS login OK — SID: %s...", c.sid[:8])
        return nil
}

// EnsureSession checks if the SID is still valid and re-logins if needed.
func (c *Client) EnsureSession() error {
        c.mu.Lock()
        if c.sid != "" && time.Now().Before(c.sidExpiry) {
                c.mu.Unlock()
                return nil
        }
        c.mu.Unlock()

        // SID is expired or missing — login again
        return c.Login()
}

// Logout ends the NAS session.
func (c *Client) Logout() {
        c.mu.Lock()
        defer c.mu.Unlock()

        if c.sid != "" {
                logoutURL := fmt.Sprintf("%s/cgi-bin/authLogin.cgi?logout=1&sid=%s", c.baseURL, c.sid)
                c.httpClient.Get(logoutURL) //nolint:errcheck
                c.sid = ""
                logger.Info("NAS logged out")
        }
}

// ─── Folder Operations ────────────────────────────────────────────

// NASListResponse is the response from get_list.
type NASListResponse struct {
        Status    int            `json:"status"`
        Total     int            `json:"total"`
        RealTotal int            `json:"real_total"`
        Datas     []NASFileEntry `json:"datas"`
}

// NASFileEntry represents a file or folder on the NAS.
type NASFileEntry struct {
        Filename string `json:"filename"`
        IsFolder int    `json:"isfolder"`
        FileSize string `json:"filesize"`
        MT       string `json:"mt"` // modification time
}

// ListFolder lists files in a NAS folder.
func (c *Client) ListFolder(nasPath string) ([]NASFileEntry, error) {
        if err := c.EnsureSession(); err != nil {
                return nil, fmt.Errorf("list folder: %w", err)
        }

        apiURL := fmt.Sprintf("%s/cgi-bin/filemanager/utilRequest.cgi?func=get_list&sid=%s&path=%s&limit=10000&start=0&show_hidden=1",
                c.baseURL, c.sid, url.QueryEscape(nasPath))

        resp, err := c.httpClient.Get(apiURL)
        if err != nil {
                return nil, fmt.Errorf("list folder request: %w", err)
        }
        defer resp.Body.Close()

        body, err := io.ReadAll(resp.Body)
        if err != nil {
                return nil, fmt.Errorf("list folder read: %w", err)
        }

        var listResp NASListResponse
        if err := json.Unmarshal(body, &listResp); err != nil {
                return nil, fmt.Errorf("list folder parse: %w", err)
        }

        return listResp.Datas, nil
}

// CreateFolder creates a folder on the NAS.
func (c *Client) CreateFolder(destPath, folderName string) error {
        if err := c.EnsureSession(); err != nil {
                return fmt.Errorf("create folder: %w", err)
        }

        apiURL := fmt.Sprintf("%s/cgi-bin/filemanager/utilRequest.cgi?func=createdir&sid=%s&dest_path=%s&dest_folder=%s",
                c.baseURL, c.sid, url.QueryEscape(destPath), url.QueryEscape(folderName))

        resp, err := c.httpClient.Get(apiURL)
        if err != nil {
                return fmt.Errorf("create folder request: %w", err)
        }
        defer resp.Body.Close()

        var result map[string]interface{}
        if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
                return fmt.Errorf("create folder parse: %w", err)
        }

        // Status 1 = success, Status 33 = name duplicate (folder already exists)
        // QNAP's official API returns status=33 (not 2) when a folder already exists.
        if status, ok := result["status"].(float64); ok && status != 1 && status != 33 {
                return fmt.Errorf("create folder failed: status=%v", status)
        }

        logger.Info("NAS folder created/exists: %s/%s", destPath, folderName)
        return nil
}

// EnsureFolderPath creates all folders in a path recursively.
// e.g. "/Backups/mehdi/Documents/Projects" creates each level if needed.
func (c *Client) EnsureFolderPath(nasPath string) error {
        parts := strings.Split(strings.Trim(nasPath, "/"), "/")
        if len(parts) < 2 {
                return nil // Root-level share, nothing to create
        }

        // Build path incrementally, creating each level
        currentPath := "/" + parts[0] // e.g. "/Backups"
        for i := 1; i < len(parts); i++ {
                if err := c.CreateFolder(currentPath, parts[i]); err != nil {
                        return fmt.Errorf("ensure path %s: %w", nasPath, err)
                }
                currentPath = currentPath + "/" + parts[i]
        }

        return nil
}

// FileExists checks if a file exists on the NAS and returns its size.
func (c *Client) FileExists(nasPath string, filename string) (bool, int64, error) {
        if err := c.EnsureSession(); err != nil {
                return false, 0, fmt.Errorf("file exists check: %w", err)
        }

        apiURL := fmt.Sprintf("%s/cgi-bin/filemanager/utilRequest.cgi?func=stat&sid=%s&path=%s&file_name=%s&file_total=1",
                c.baseURL, c.sid, url.QueryEscape(nasPath), url.QueryEscape(filename))

        resp, err := c.httpClient.Get(apiURL)
        if err != nil {
                return false, 0, fmt.Errorf("file exists request: %w", err)
        }
        defer resp.Body.Close()

        var result map[string]interface{}
        if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
                return false, 0, nil // Can't parse = probably not found
        }

        if status, ok := result["status"].(float64); ok && status == 5 {
                return false, 0, nil // File not found
        }

        // Try to get filesize from the datas array
        if datas, ok := result["datas"].([]interface{}); ok && len(datas) > 0 {
                if entry, ok := datas[0].(map[string]interface{}); ok {
                        if sizeStr, ok := entry["filesize"].(string); ok {
                                size, _ := strconv.ParseInt(sizeStr, 10, 64)
                                return true, size, nil
                        }
                }
        }

        return true, 0, nil
}

// ─── File Upload ──────────────────────────────────────────────────

// UploadFile uploads a local file to the NAS via multipart POST.
func (c *Client) UploadFile(localPath string, nasDestPath string, overwrite bool) error {
        if err := c.EnsureSession(); err != nil {
                return fmt.Errorf("upload: %w", err)
        }

        filename := path.Base(localPath)
        overwriteStr := "0"
        if overwrite {
                overwriteStr = "1"
        }

        // Extract share name from nasDestPath for the progress parameter
        parts := strings.Split(strings.Trim(nasDestPath, "/"), "/")
        shareName := ""
        if len(parts) > 0 {
                shareName = parts[0]
        }
        progress := fmt.Sprintf("-%s-%s", shareName, filename)

        uploadURL := fmt.Sprintf("%s/cgi-bin/filemanager/utilRequest.cgi?func=upload&type=standard&sid=%s&dest_path=%s&overwrite=%s&progress=%s",
                c.baseURL, c.sid, url.QueryEscape(nasDestPath), overwriteStr, url.QueryEscape(progress))

        // Open the local file
        file, err := os.Open(localPath)
        if err != nil {
                return fmt.Errorf("upload open file: %w", err)
        }
        defer file.Close()

        // Create multipart form
        var requestBody bytes.Buffer
        writer := multipart.NewWriter(&requestBody)

        part, err := writer.CreateFormFile("file", filename)
        if err != nil {
                return fmt.Errorf("upload create form: %w", err)
        }

        if _, err := io.Copy(part, file); err != nil {
                return fmt.Errorf("upload copy: %w", err)
        }

        writer.Close()

        // Send request with longer timeout for large files
        client := &http.Client{
                Timeout: 30 * time.Minute, // 30 min for large file uploads
        }

        req, err := http.NewRequest("POST", uploadURL, &requestBody)
        if err != nil {
                return fmt.Errorf("upload create request: %w", err)
        }
        req.Header.Set("Content-Type", writer.FormDataContentType())

        resp, err := client.Do(req)
        if err != nil {
                return fmt.Errorf("upload request: %w", err)
        }
        defer resp.Body.Close()

        body, _ := io.ReadAll(resp.Body)

        var result map[string]interface{}
        if err := json.Unmarshal(body, &result); err != nil {
                return fmt.Errorf("upload parse response: %w", err)
        }

        if status, ok := result["status"].(float64); ok && status != 1 {
                return fmt.Errorf("upload failed: status=%v, response=%s", status, string(body))
        }

        return nil
}

// ─── File Operations (for .history/ versioning) ──────────────────

// MoveFile moves a file on the NAS (used for archiving to .history/).
func (c *Client) MoveFile(sourcePath, sourceName, destPath string) error {
        if err := c.EnsureSession(); err != nil {
                return fmt.Errorf("move file: %w", err)
        }

        apiURL := fmt.Sprintf("%s/cgi-bin/filemanager/utilRequest.cgi?func=move&sid=%s&source_path=%s&source_file=%s&source_total=1&dest_path=%s&mode=0",
                c.baseURL, c.sid, url.QueryEscape(sourcePath), url.QueryEscape(sourceName), url.QueryEscape(destPath))

        resp, err := c.httpClient.Get(apiURL)
        if err != nil {
                return fmt.Errorf("move file request: %w", err)
        }
        defer resp.Body.Close()

        var result map[string]interface{}
        if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
                return fmt.Errorf("move file parse: %w", err)
        }

        if status, ok := result["status"].(float64); ok && status != 1 {
                return fmt.Errorf("move file failed: status=%v", status)
        }

        return nil
}
