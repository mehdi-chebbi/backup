#!/bin/bash
# Build script for NAS Backup Agent
# Produces Windows executable with UAC manifest (auto-elevation)

set -e

VERSION=${1:-"1.0.0"}
AGENT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="$AGENT_DIR/build"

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
GOOS=windows GOARCH=amd64 go build \
    -ldflags="-H windowsgui -s -w -X backup-agent/internal/config.AgentVersion=$VERSION" \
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
echo "Windows:  Double-click backup-agent.exe → UAC prompt → auto-installs"
echo "macOS:    sudo ./backup-agent-macos --install --dashboard http://YOUR_SERVER:3001"
