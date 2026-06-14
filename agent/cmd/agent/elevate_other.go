//go:build !windows

package main

import (
	"os"
)

// isElevated returns true on non-Windows platforms if running as root.
func isElevated() bool {
	return os.Getuid() == 0
}

// ensureElevated is a no-op on non-Windows platforms (no UAC).
func ensureElevated() {
	// Non-Windows: check if root, warn if not
	if !isElevated() {
		// On Linux/macOS, just continue — services work differently
	}
}
