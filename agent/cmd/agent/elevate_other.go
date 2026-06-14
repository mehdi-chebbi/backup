//go:build !windows

package main

import (
        "fmt"
        "os"
        "runtime"
)

// isElevated returns true on non-Windows platforms if running as root.
func isElevated() bool {
        return os.Getuid() == 0
}

// ensureElevated checks for root on macOS and exits if not elevated.
// On Linux it's a no-op.
func ensureElevated() {
        if runtime.GOOS == "darwin" && !isElevated() {
                fmt.Fprintln(os.Stderr, "❌ This command must be run as root — re-run with sudo")
                os.Exit(1)
        }
}
