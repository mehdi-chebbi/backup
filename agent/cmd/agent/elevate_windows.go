//go:build windows

package main

import (
	"fmt"
	"os"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// isElevated returns true if the current process is running with admin privileges.
func isElevated() bool {
	var token windows.Token
	currentProcess := windows.CurrentProcess()

	err := windows.OpenProcessToken(currentProcess, windows.TOKEN_QUERY, &token)
	if err != nil {
		return false
	}
	defer token.Close()

	return token.IsElevated()
}

// ensureElevated checks if the process is elevated. If not, it re-launches
// itself with the "runas" verb (which triggers the UAC prompt) and exits.
func ensureElevated() {
	if isElevated() {
		return
	}

	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Cannot get exe path: %v\n", err)
		os.Exit(1)
	}

	// Build the arguments string (skip the program name)
	var args string
	if len(os.Args) > 1 {
		args = ""
		for _, a := range os.Args[1:] {
			if args != "" {
				args += " "
			}
			args += syscall.EscapeArg(a)
		}
	}

	verbPtr, _ := syscall.UTF16PtrFromString("runas")
	exePtr, _ := syscall.UTF16PtrFromString(exe)
	argsPtr, _ := syscall.UTF16PtrFromString(args)

	// ShellExecute with "runas" verb triggers the UAC prompt
	shell32 := windows.NewLazyDLL("shell32.dll")
	shellExecute := shell32.NewProc("ShellExecuteW")

	ret, _, _ := shellExecute.Call(
		0,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(exePtr)),
		uintptr(unsafe.Pointer(argsPtr)),
		0,
		windows.SW_NORMAL,
	)

	// ShellExecuteW returns > 32 on success
	if ret <= 32 {
		fmt.Fprintf(os.Stderr, "Failed to elevate (ShellExecute returned %d)\n", ret)
		os.Exit(1)
	}

	// Parent process exits — the elevated child takes over
	os.Exit(0)
}
