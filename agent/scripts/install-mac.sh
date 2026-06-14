#!/bin/bash
# ─── NAS Backup Agent — macOS Installer ─────────────────────────────
# Usage: sudo bash install-mac.sh
# Or remote: sudo bash -c "$(curl -fsSL https://your-server/releases/install-mac.sh)"
#
# This script:
#   1. Downloads the backup-agent binary (or uses a local copy)
#   2. Removes macOS quarantine (Gatekeeper) attributes
#   3. Installs it as a macOS LaunchDaemon (auto-starts on boot)
#   4. Opens Full Disk Access settings for the employee to grant permission
# ─────────────────────────────────────────────────────────────────────

set -e

# ─── Configuration ──────────────────────────────────────────────────
# Change this to your actual download URL
DOWNLOAD_URL="${DOWNLOAD_URL:-}"
BINARY_PATH="/usr/local/bin/backup-agent"
CONFIG_DIR="/usr/local/etc/backup-agent"
LOG_DIR="/Library/Logs/backup-agent"
PLIST_PATH="/Library/LaunchDaemons/com.nas-backup.agent.plist"

# ─── Pre-flight checks ─────────────────────────────────────────────
echo "═══════════════════════════════════════════"
echo "  NAS Backup Agent — macOS Installer"
echo "═══════════════════════════════════════════"
echo ""

if [ "$(id -u)" -ne 0 ]; then
    echo "❌ This script must be run as root."
    echo "   Re-run with: sudo bash install-mac.sh"
    exit 1
fi

# Check macOS version
if ! sw_vers &>/dev/null; then
    echo "❌ This script is only for macOS."
    exit 1
fi

MACOS_VERSION=$(sw_vers -productVersion)
echo "✓ macOS $MACOS_VERSION detected"

# ─── Step 1: Get the binary ────────────────────────────────────────
if [ -n "$DOWNLOAD_URL" ]; then
    echo ""
    echo "Downloading backup-agent from $DOWNLOAD_URL..."
    mkdir -p /usr/local/bin
    curl -fsSL "$DOWNLOAD_URL" -o "$BINARY_PATH"
    chmod +x "$BINARY_PATH"
    xattr -cr "$BINARY_PATH" 2>/dev/null || true
    echo "✓ Downloaded to $BINARY_PATH"
elif [ -f "./backup-agent" ]; then
    echo ""
    echo "Installing from local binary..."
    mkdir -p /usr/local/bin
    cp ./backup-agent "$BINARY_PATH"
    chmod +x "$BINARY_PATH"
    xattr -cr "$BINARY_PATH" 2>/dev/null || true
    echo "✓ Copied to $BINARY_PATH"
elif [ -f "$BINARY_PATH" ]; then
    echo ""
    echo "✓ Binary already exists at $BINARY_PATH"
else
    echo ""
    echo "❌ No backup-agent binary found."
    echo "   Either:"
    echo "   1. Set DOWNLOAD_URL environment variable"
    echo "   2. Place backup-agent in the current directory"
    echo "   3. Copy it to $BINARY_PATH manually"
    exit 1
fi

# ─── Step 1.5: Remove quarantine ──────────────────────────────────
# macOS applies com.apple.quarantine to binaries from USB, curl, etc.
# This prevents Gatekeeper from blocking execution.
# We run as root so this always succeeds.
if xattr "$BINARY_PATH" 2>/dev/null | grep -q "com.apple.quarantine"; then
    echo "Removing macOS quarantine attribute..."
    xattr -cr "$BINARY_PATH"
    echo "✓ Quarantine removed"
fi

# ─── Step 2: Create directories ────────────────────────────────────
echo ""
echo "Creating directories..."
mkdir -p "$CONFIG_DIR"
mkdir -p "$LOG_DIR"
echo "✓ $CONFIG_DIR"
echo "✓ $LOG_DIR"

# ─── Step 3: Install as LaunchDaemon ───────────────────────────────
echo ""
echo "Installing as LaunchDaemon..."
"$BINARY_PATH" install

# ─── Step 4: Verify ────────────────────────────────────────────────
echo ""
echo "Verifying installation..."

if [ -f "$PLIST_PATH" ]; then
    echo "✓ LaunchDaemon plist installed"
else
    echo "⚠ LaunchDaemon plist not found at $PLIST_PATH"
fi

if launchctl print "system/com.nas-backup.agent" &>/dev/null; then
    echo "✓ Service is running"
else
    echo "⚠ Service may not be running yet (it starts at next boot)"
fi

# ─── Step 5: Full Disk Access instructions ─────────────────────────
echo ""
echo "═══════════════════════════════════════════"
echo ""
echo "⚠️  ONE MORE STEP REQUIRED:"
echo ""
echo "   The agent needs Full Disk Access to back up your files."
echo ""
echo "   1. Open: System Settings → Privacy & Security → Full Disk Access"
echo "   2. Click the '+' button"
echo "   3. Navigate to: /usr/local/bin/backup-agent"
echo "   4. Click Open, then click 'Enable'"
echo ""
echo "   Opening the settings pane now..."
echo ""

# Open the Full Disk Access pane
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"

echo "═══════════════════════════════════════════"
echo ""
echo "✅ Installation complete!"
echo ""
echo "The agent will:"
echo "  • Start automatically on boot"
echo "  • Restart automatically if it crashes"
echo "  • Back up your files on schedule"
echo "  • Appear in System Settings → General → Login Items"
echo "    (do NOT disable it there)"
echo ""
