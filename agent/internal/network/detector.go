package network

import (
	"net/http"
	"sync"
	"time"

	"backup-agent/internal/logger"
)

// Detector checks if the NAS is reachable on the office network.
type Detector struct {
	nasURL    string
	reachable bool
	mu        sync.RWMutex
	stopCh    chan struct{}
}

// NewDetector creates a new network detector.
func NewDetector(nasURL string) *Detector {
	return &Detector{
		nasURL:    nasURL,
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
	reachable := checkNASReachable(d.nasURL)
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

// checkNASReachable tries to reach the NAS HTTP endpoint.
// If we get ANY response (even an error page), we're on the office network.
// Only a connection timeout/unreachable means we're off network.
func checkNASReachable(nasURL string) bool {
	client := &http.Client{
		Timeout: 5 * time.Second,
	}

	// Hit a lightweight QNAP endpoint — just checking connectivity
	url := nasURL + "/cgi-bin/filemanager/utilRequest.cgi?func=check_sid&sid=test"

	resp, err := client.Get(url)
	if err != nil {
		return false // Connection failed — not on office network
	}
	defer resp.Body.Close()

	// Any response (even 401, 403, 500) means we can reach the NAS
	return true
}
