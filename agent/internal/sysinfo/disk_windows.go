//go:build windows

package sysinfo

import (
	"os"
	"syscall"
	"unsafe"
)

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	getDiskFreeSpace = kernel32.NewProc("GetDiskFreeSpaceExW")
)

func getDiskInfo() (totalGB int, freeGB int) {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "C:\\"
	}

	// Convert to UTF16 pointer for Windows API
	pathPtr, err := syscall.UTF16PtrFromString(home)
	if err != nil {
		return 0, 0
	}

	var freeBytesAvailable int64
	var totalBytes int64
	var totalFreeBytes int64

	// GetDiskFreeSpaceExW returns non-zero on success, 0 on failure.
	// The "err" from Call() is the Windows errno — often non-nil even on success,
	// so we check the return value instead.
	ret, _, _ := getDiskFreeSpace.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		uintptr(unsafe.Pointer(&freeBytesAvailable)),
		uintptr(unsafe.Pointer(&totalBytes)),
		uintptr(unsafe.Pointer(&totalFreeBytes)),
	)

	if ret == 0 {
		// API call failed
		return 0, 0
	}

	const gb = 1024 * 1024 * 1024
	return int(totalBytes / gb), int(freeBytesAvailable / gb)
}
