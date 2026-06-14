//go:build darwin

package sysinfo

import (
	"os"
	"os/exec"
	"strings"
)

// GetConsoleUser returns the currently logged-in macOS console user
// by checking /dev/console ownership. Returns empty string if no user
// is logged in (at boot, at login screen).
func GetConsoleUser() string {
	out, err := exec.Command("stat", "-f", "%Su", "/dev/console").Output()
	if err != nil {
		return ""
	}
	user := strings.TrimSpace(string(out))
	if user == "root" || user == "" {
		return ""
	}
	return user
}

// GetSudoUser returns the username of the user who invoked sudo.
// Useful during --install to capture the real user.
func GetSudoUser() string {
	return os.Getenv("SUDO_USER")
}

// DetectUsername returns the best guess at the real macOS username.
// Priority: console user > SUDO_USER > USER env var.
func DetectUsername() string {
	// 1. Check console user (most reliable at runtime)
	if user := GetConsoleUser(); user != "" {
		return user
	}
	// 2. Check SUDO_USER (set during sudo install)
	if user := GetSudoUser(); user != "" {
		return user
	}
	// 3. Fallback to USER env var
	if user := os.Getenv("USER"); user != "" && user != "root" {
		return user
	}
	return ""
}

// GetHomeDir resolves the home directory for a given macOS username
// using dscl (more reliable than constructing /Users/<name> since
// users can relocate their home folder).
func GetHomeDir(username string) string {
	out, err := exec.Command("dscl", ".", "-read", "/Users/"+username, "NFSHomeDirectory").Output()
	if err != nil {
		// Fallback: conventional path
		return "/Users/" + username
	}
	// Output: "NFSHomeDirectory: /Users/mehdi"
	parts := strings.SplitN(strings.TrimSpace(string(out)), ": ", 2)
	if len(parts) == 2 && parts[1] != "" {
		return strings.TrimSpace(parts[1])
	}
	return "/Users/" + username
}
