//go:build !darwin

package backup

// resolveDarwinHomeDir is not needed on non-darwin platforms.
// This stub exists so ResolveBackupFolders compiles on all platforms.
func resolveDarwinHomeDir(username string) string {
	return ""
}
