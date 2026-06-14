//go:build !darwin

package sysinfo

// GetConsoleUser returns empty string on non-darwin platforms.
func GetConsoleUser() string {
	return ""
}

// DetectUsername falls back to env vars on non-darwin platforms.
func DetectUsername() string {
	return ""
}

// GetHomeDir returns the conventional home path on non-darwin platforms.
func GetHomeDir(username string) string {
	return ""
}
