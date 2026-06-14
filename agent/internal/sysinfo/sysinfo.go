package sysinfo

import (
        "fmt"
        "net"
        "os"
        "os/exec"
        "runtime"
        "strings"
)

// SystemInfo holds machine information sent to the dashboard.
type SystemInfo struct {
        Hostname     string `json:"hostname"`
        Username     string `json:"username"`
        OS           string `json:"os"`
        OSVersion    string `json:"os_version"`
        IPAddress    string `json:"ip_address,omitempty"`
        MACAddress   string `json:"mac_address,omitempty"`
        CPU          string `json:"cpu,omitempty"`
        RAMGB        int    `json:"ram_gb,omitempty"`
        DiskTotalGB  int    `json:"disk_total_gb,omitempty"`
        DiskFreeGB   int    `json:"disk_free_gb,omitempty"`
        AgentVersion string `json:"agent_version"`
}

// GetHostname returns the machine's hostname.
func GetHostname() string {
        hostname, err := os.Hostname()
        if err != nil {
                return "unknown"
        }
        return hostname
}

// GetUsername returns the current OS user.
// On macOS, falls back to console user detection if running as root.
func GetUsername() string {
        username := os.Getenv("USER")
        if username == "" {
                username = os.Getenv("USERNAME")
        }
        // On macOS, root means we're a LaunchDaemon — try to detect the real user
        if runtime.GOOS == "darwin" && (username == "root" || username == "") {
                if consoleUser := GetConsoleUser(); consoleUser != "" {
                        return consoleUser
                }
        }
        if username == "" {
                return "unknown"
        }
        return username
}

// GetOS returns "windows" or "macos".
func GetOS() string {
        switch runtime.GOOS {
        case "windows":
                return "windows"
        case "darwin":
                return "macos"
        default:
                return runtime.GOOS
        }
}

// GetOSVersion returns a human-readable OS version string.
func GetOSVersion() string {
        switch runtime.GOOS {
        case "windows":
                return getWindowsVersion()
        case "darwin":
                return getMacOSVersion()
        default:
                return runtime.GOOS + "/" + runtime.GOARCH
        }
}

func getWindowsVersion() string {
        out, err := exec.Command("cmd", "/c", "ver").Output()
        if err != nil {
                return "Windows"
        }
        return strings.TrimSpace(string(out))
}

func getMacOSVersion() string {
        out, err := exec.Command("sw_vers", "-productVersion").Output()
        if err != nil {
                return "macOS"
        }
        return "macOS " + strings.TrimSpace(string(out))
}

// GetIPAddress returns the first non-loopback IPv4 address.
func GetIPAddress() string {
        interfaces, err := net.Interfaces()
        if err != nil {
                return ""
        }

        for _, iface := range interfaces {
                if iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagUp == 0 {
                        continue
                }

                addrs, err := iface.Addrs()
                if err != nil {
                        continue
                }

                for _, addr := range addrs {
                        ipNet, ok := addr.(*net.IPNet)
                        if !ok {
                                continue
                        }
                        if ipNet.IP.To4() != nil && !ipNet.IP.IsLoopback() {
                                return ipNet.IP.String()
                        }
                }
        }

        return ""
}

// GetMACAddress returns the first non-loopback MAC address.
func GetMACAddress() string {
        interfaces, err := net.Interfaces()
        if err != nil {
                return ""
        }

        for _, iface := range interfaces {
                if iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagUp == 0 {
                        continue
                }
                if len(iface.HardwareAddr) > 0 {
                        return iface.HardwareAddr.String()
                }
        }

        return ""
}

// GetCPU returns CPU description.
func GetCPU() string {
        switch runtime.GOOS {
        case "windows":
                out, err := exec.Command("wmic", "cpu", "get", "name").Output()
                if err != nil {
                        return ""
                }
                lines := strings.Split(strings.TrimSpace(string(out)), "\n")
                if len(lines) >= 2 {
                        return strings.TrimSpace(lines[1])
                }
        case "darwin":
                out, err := exec.Command("sysctl", "-n", "machdep.cpu.brand_string").Output()
                if err != nil {
                        return ""
                }
                return strings.TrimSpace(string(out))
        }
        return ""
}

// GetRAM returns total RAM in GB.
func GetRAM() int {
        switch runtime.GOOS {
        case "darwin":
                out, err := exec.Command("sysctl", "-n", "hw.memsize").Output()
                if err != nil {
                        return 0
                }
                var bytes int64
                fmt.Sscanf(strings.TrimSpace(string(out)), "%d", &bytes)
                return int(bytes / 1024 / 1024 / 1024)
        case "windows":
                out, err := exec.Command("wmic", "os", "get", "TotalVisibleMemorySize").Output()
                if err != nil {
                        return 0
                }
                lines := strings.Split(strings.TrimSpace(string(out)), "\n")
                if len(lines) >= 2 {
                        var kb int
                        fmt.Sscanf(strings.TrimSpace(lines[1]), "%d", &kb)
                        return kb / 1024 / 1024
                }
        }
        return 0
}

// GetDiskInfo returns total and free disk space in GB for the home partition.
// Uses platform-specific implementation (see disk_*.go files).
func GetDiskInfo() (totalGB int, freeGB int) {
        return getDiskInfo()
}

// Collect gathers all system info.
func Collect(agentVersion string) SystemInfo {
        diskTotal, diskFree := GetDiskInfo()

        return SystemInfo{
                Hostname:     GetHostname(),
                Username:     GetUsername(),
                OS:           GetOS(),
                OSVersion:    GetOSVersion(),
                IPAddress:    GetIPAddress(),
                MACAddress:   GetMACAddress(),
                CPU:          GetCPU(),
                RAMGB:        GetRAM(),
                DiskTotalGB:  diskTotal,
                DiskFreeGB:   diskFree,
                AgentVersion: agentVersion,
        }
}
