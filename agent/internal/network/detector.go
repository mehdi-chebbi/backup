package network

import (
	"fmt"
	"net"
	"sync"
	"time"

	"backup-agent/internal/logger"
)

// Detector checks if the NAS is reachable on the office network.
type Detector struct {
	nasHost   string
	nasPort   int
	reachable bool
	mu        sync.RWMutex
	stopCh    chan struct{}
}

// NewDetector creates a new network detector.
func NewDetector(nasHost string, nasPort int) *Detector {
	return &Detector{
		nasHost:   nasHost,
		nasPort:   nasPort,
		reachable: false,
		stopCh:    make(chan struct{}),
	}
}

// IsReachable returns whether the NAS is currently reachable.
func (d *Detector) IsReachable() bool {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.reachable
}

// CheckOnce performs a single reachability check.
func (d *Detector) CheckOnce() bool {
	reachable := checkNASReachable(d.nasHost, d.nasPort)
	d.mu.Lock()
	wasReachable := d.reachable
	d.reachable = reachable
	d.mu.Unlock()

	if wasReachable && !reachable {
		logger.Warn("NAS unreachable — going offline")
	} else if !wasReachable && reachable {
		logger.Info("NAS reachable — back online")
	}

	return reachable
}

// Start begins periodic reachability checks every 15 minutes.
func (d *Detector) Start() {
	// Initial check immediately
	d.CheckOnce()

	ticker := time.NewTicker(15 * time.Minute)
	go func() {
		for {
			select {
			case <-ticker.C:
				d.CheckOnce()
			case <-d.stopCh:
				ticker.Stop()
				return
			}
		}
	}()
}

// Stop halts the periodic checks.
func (d *Detector) Stop() {
	close(d.stopCh)
}

// checkNASReachable tries to TCP-dial the SSH port on the NAS.
// If we can establish a TCP connection (even if SSH auth would fail),
// the NAS is on the network. Only a connection timeout means we're off network.
func checkNASReachable(nasHost string, nasPort int) bool {
	addr := fmt.Sprintf("%s:%d", nasHost, nasPort)
	conn, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		return false // Connection failed — not on office network
	}
	conn.Close()
	return true // Any TCP connection = NAS is reachable
}