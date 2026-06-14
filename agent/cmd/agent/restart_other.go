//go:build !windows

package main

import "os/exec"

func setDetachFlags(cmd *exec.Cmd) {
	// No special flags needed on non-Windows
}
