#!/bin/bash
# Build script for NAS Backup Agent
# Produces Windows executable with asInvoker manifest (UAC only on install)
#
# Usage:
#   ./build.sh 8.0
#   ./build.sh
#
# After building, copy backup-agent.exe to employee PC.
# First double-click triggers UAC prompt → installs as Windows Service.

set -e

VERSION=${1:-"1.0.0"}
AGENT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="$AGENT_DIR/build"

# Dashboard URL and NAS settings are injected via ldflags
DASHBOARD_URL=${DASHBOARD_URL:-"http://10.1.60.200:3001"}
NAS_HOST=${NAS_HOST:-"10.1.60.200"}
NAS_PORT=${NAS_PORT:-22}
NAS_USER=${NAS_USER:-"backup-service"}
SSH_KEY_PATH=${SSH_KEY_PATH:-""}
NAS_HOST_KEY=${NAS_HOST_KEY:-""}

echo "Building NAS Backup Agent v$VERSION..."

mkdir -p "$BUILD_DIR"

# ─── Windows amd64 ──────────────────────────────────────────────────
echo ""
echo "→ Windows amd64"

# Build with rsrc to embed the manifest
# First, check if rsrc is installed
if ! command -v rsrc &> /dev/null; then
    echo "  Installing rsrc for manifest embedding..."
    go install github.com/akavel/rsrc@latest
fi

# Generate .syso file from manifest (Windows resource)
cd "$AGENT_DIR/cmd/agent"
rsrc -manifest backup-agent.manifest -o rsrc.syso

# Build Windows binary with embedded manifest
# -H windowsgui: no console window (service + tray don't need it)
LDFLAGS="-H windowsgui -s -w \
    -X backup-agent/internal/config.AgentVersion=$VERSION \
    -X backup-agent/internal/config.DefaultDashboardURL=$DASHBOARD_URL \
    -X backup-agent/internal/config.NASHost=$NAS_HOST \
    -X backup-agent/internal/config.NASPort=$NAS_PORT \
    -X backup-agent/internal/config.NASUser=$NAS_USER \
    -X backup-agent/internal/config.SSHKeyPath='$SSH_KEY_PATH' \
    -X backup-agent/internal/config.NASHostKey='$NAS_HOST_KEY'"
GOOS=windows GOARCH=amd64 go build \
    -ldflags="$LDFLAGS" \
    -o "$BUILD_DIR/backup-agent.exe" \
    ./cmd/agent

# Clean up .syso
rm -f rsrc.syso

echo "  ✅ $BUILD_DIR/backup-agent.exe"

# ─── macOS amd64 ────────────────────────────────────────────────────
echo ""
echo "→ macOS amd64"
GOOS=darwin GOARCH=amd64 go build \
    -ldflags="-s -w -X backup-agent/internal/config.AgentVersion=$VERSION" \
    -o "$BUILD_DIR/backup-agent-macos" \
    ./cmd/agent
echo "  ✅ $BUILD_DIR/backup-agent-macos"

# ─── macOS arm64 ────────────────────────────────────────────────────
echo ""
echo "→ macOS arm64 (Apple Silicon)"
GOOS=darwin GOARCH=arm64 go build \
    -ldflags="-s -w -X backup-agent/internal/config.AgentVersion=$VERSION" \
    -o "$BUILD_DIR/backup-agent-macos-arm" \
    ./cmd/agent
echo "  ✅ $BUILD_DIR/backup-agent-macos-arm"

# ─── Summary ────────────────────────────────────────────────────────
echo ""
echo "═══════════════════════════════════════════"
echo "  Build complete! v$VERSION"
echo "═══════════════════════════════════════════"
echo ""
ls -lh "$BUILD_DIR/"
echo ""
echo "Windows:  Double-click backup-agent.exe → UAC prompt → installs as service"
echo "macOS:    sudo ./backup-agent-macos install"
