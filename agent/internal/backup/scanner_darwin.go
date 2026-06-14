//go:build darwin

package backup

import (
	"os/exec"
	"strings"
)

// resolveDarwinHomeDir resolves the home directory for a given macOS username
// using dscl. This is more reliable than constructing /Users/<name> because
// users with admin rights can move their home folder to a non-default location.
func resolveDarwinHomeDir(username string) string {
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
