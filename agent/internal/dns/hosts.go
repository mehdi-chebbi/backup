package dns

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"backup-agent/internal/logger"
)

const (
	// Markers that wrap our managed DNS entries in the hosts file
	MarkerStart = "# >>> NAS-BACKUP-DNS >>>"
	MarkerEnd   = "# <<< NAS-BACKUP-DNS <<<"
)

// DnsCommand represents a single DNS command from the dashboard.
type DnsCommand struct {
	ID        int    `json:"id"`
	Action    string `json:"action"`    // "add" or "remove"
	Hostname  string `json:"hostname"`
	IPAddress string `json:"ip_address"`
}

// CommandResult is the result of applying a single command.
type CommandResult struct {
	CommandID int
	Success   bool
	Error     string
}

// getHostsPath returns the OS-specific hosts file path.
func getHostsPath() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("SystemRoot"), "System32", "drivers", "etc", "hosts")
	}
	return "/etc/hosts"
}

// ApplyCommands applies a batch of DNS commands to the hosts file.
// Returns a result for each command.
func ApplyCommands(commands []DnsCommand) []CommandResult {
	results := make([]CommandResult, 0, len(commands))

	if len(commands) == 0 {
		return results
	}

	hostsPath := getHostsPath()
	logger.Info("[DNS] Applying %d DNS commands to %s", len(commands), hostsPath)

	// Read current hosts file
	content, err := os.ReadFile(hostsPath)
	if err != nil {
		if os.IsNotExist(err) {
			content = []byte{}
		} else {
			for _, cmd := range commands {
				results = append(results, CommandResult{
					CommandID: cmd.ID,
					Success:   false,
					Error:     fmt.Sprintf("failed to read hosts file: %v", err),
				})
			}
			return results
		}
	}

	// Parse the file into three sections: before marker, managed section, after marker
	beforeStr, managed, afterStr := parseHostsFile(string(content))

	// Build a set of existing managed entries
	managedSet := make(map[string]string) // hostname -> ip
	for _, entry := range managed {
		parts := strings.Fields(entry)
		if len(parts) >= 2 {
			managedSet[parts[1]] = parts[0]
		}
	}

	// Apply commands
	for _, cmd := range commands {
		switch cmd.Action {
		case "add":
			managedSet[cmd.Hostname] = cmd.IPAddress
			logger.Info("[DNS] ADD: %s -> %s", cmd.Hostname, cmd.IPAddress)
			results = append(results, CommandResult{
				CommandID: cmd.ID,
				Success:   true,
			})

		case "remove":
			if _, exists := managedSet[cmd.Hostname]; exists {
				delete(managedSet, cmd.Hostname)
				logger.Info("[DNS] REMOVE: %s", cmd.Hostname)
			} else {
				logger.Info("[DNS] REMOVE (not found): %s", cmd.Hostname)
			}
			results = append(results, CommandResult{
				CommandID: cmd.ID,
				Success:   true,
			})

		default:
			results = append(results, CommandResult{
				CommandID: cmd.ID,
				Success:   false,
				Error:     fmt.Sprintf("unknown action: %s", cmd.Action),
			})
		}
	}

	// Rebuild the managed section
	var newManaged []string
	for hostname, ip := range managedSet {
		newManaged = append(newManaged, fmt.Sprintf("%s\t%s", ip, hostname))
	}

	// Rebuild the entire hosts file
	var sb strings.Builder
	sb.WriteString(beforeStr)
	if len(newManaged) > 0 {
		sb.WriteString(MarkerStart + "\n")
		for _, entry := range newManaged {
			sb.WriteString(entry + "\n")
		}
		sb.WriteString(MarkerEnd + "\n")
	}
	sb.WriteString(afterStr)

	// Write back
	if err := os.WriteFile(hostsPath, []byte(sb.String()), 0644); err != nil {
		logger.Error("[DNS] Failed to write hosts file: %v", err)
		for i := range results {
			results[i].Success = false
			results[i].Error = fmt.Sprintf("failed to write hosts file: %v", err)
		}
		return results
	}

	logger.Info("[DNS] Hosts file updated successfully — %d managed entries", len(newManaged))
	return results
}

// parseHostsFile splits the hosts file content into three string sections:
// before the marker (string), managed entries ([]string), and after the marker (string).
func parseHostsFile(content string) (before string, managed []string, after string) {
	lines := strings.Split(content, "\n")

	var beforeLines []string
	var afterLines []string
	inManaged := false
	managedStarted := false
	inAfter := false

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)

		if trimmed == MarkerStart {
			inManaged = true
			managedStarted = true
			continue
		}

		if trimmed == MarkerEnd {
			inManaged = false
			inAfter = true
			continue
		}

		if inManaged {
			if trimmed != "" && !strings.HasPrefix(trimmed, "#") {
				managed = append(managed, trimmed)
			}
			continue
		}

		if inAfter {
			afterLines = append(afterLines, line)
		} else {
			beforeLines = append(beforeLines, line)
		}
	}

	beforeStr := strings.Join(beforeLines, "\n")
	if managedStarted && len(beforeLines) > 0 {
		beforeStr += "\n"
	}

	afterStr := strings.Join(afterLines, "\n")

	return beforeStr, managed, afterStr
}

// GetCurrentManagedEntries reads the hosts file and returns currently managed entries.
func GetCurrentManagedEntries() ([]string, error) {
	hostsPath := getHostsPath()
	content, err := os.ReadFile(hostsPath)
	if err != nil {
		return nil, err
	}

	_, managed, _ := parseHostsFile(string(content))
	return managed, nil
}
