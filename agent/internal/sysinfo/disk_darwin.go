//go:build darwin

package sysinfo

import (
	"os"
	"syscall"
)

func getDiskInfo() (totalGB int, freeGB int) {
	home, err := os.UserHomeDir()
	if err != nil {
		return 0, 0
	}

	var stat syscall.Statfs_t
	if err := syscall.Statfs(home, &stat); err != nil {
		return 0, 0
	}

	totalBytes := stat.Blocks * uint64(stat.Bsize)
	freeBytes := stat.Bavail * uint64(stat.Bsize)

	const gb = 1024 * 1024 * 1024
	return int(totalBytes / gb), int(freeBytes / gb)
}
