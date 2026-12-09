#!/usr/bin/env bash
set -euo pipefail

# ZeroBreak — Public HTTPS Exposure via Tailscale Funnel (port 8443 -> 127.0.0.1:3001).
# Keeps existing port 443 services untouched while giving hackathon judges
# zero-Docker HTTPS access to the live CKB Public Pudge Testnet demo.

TARGET_URL="${FUNNEL_TARGET_URL:-http://127.0.0.1:3001}"
HTTPS_PORT="${FUNNEL_HTTPS_PORT:-8443}"

echo "Enabling Tailscale Funnel on :$HTTPS_PORT -> $TARGET_URL ..."
sudo tailscale funnel --bg --https="$HTTPS_PORT" "$TARGET_URL"

echo ""
tailscale funnel status
