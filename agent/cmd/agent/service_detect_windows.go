//go:build windows

package main

import "golang.org/x/sys/windows/svc"

// isWindowsService returns true if the current process is running as a Windows service
// (started by the Service Control Manager).
func isWindowsService() bool {
	ok, err := svc.IsWindowsService()
	if err != nil {
		return false
	}
	return ok
}
