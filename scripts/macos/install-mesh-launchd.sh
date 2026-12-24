#!/bin/bash
# One-time installer: run the Pegboard tinc daemon at boot as root, via launchd.
#
# tincd needs root (the utun tunnel interface), so this installs a *system*
# LaunchDaemon — it starts at boot, before anyone logs in, and launchd keeps
# it alive. No more admin prompts.
#
# Usage:  bash scripts/macos/install-mesh-launchd.sh [network]
#         (re-invokes itself under sudo; default network: Addy)
#
# Remove again with: bash scripts/macos/uninstall-mesh-launchd.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.pegboard.tincd"
PLIST="/Library/LaunchDaemons/${LABEL}.plist"
TMPL="$HERE/com.pegboard.tincd.plist.tmpl"

# Re-invoke under sudo, preserving the invoking user's home explicitly
# (sudo resets $HOME to root's, and the mesh config lives in the user's home).
if [ "$(id -u)" -ne 0 ]; then
  echo "This installer needs sudo (writes $PLIST and loads the job as root)."
  exec sudo bash "$0" "$@" --owner-home "$HOME"
fi

# --- parse args -------------------------------------------------------------
NETWORK="Addy"
OWNER_HOME="${SUDO_USER_HOME:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --owner-home) OWNER_HOME="$2"; shift 2 ;;
    *)            NETWORK="$1"; shift ;;
  esac
done
# Fallback: resolve the invoking user's home from the login database.
if [ -z "$OWNER_HOME" ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  OWNER_HOME="$(dscl . -read "/Users/$SUDO_USER" NFSHomeDirectory 2>/dev/null | awk '{print $2}')"
fi
if [ -z "$OWNER_HOME" ]; then
  OWNER_HOME="$HOME"
fi

# Resolve tincd's absolute path: sudo's secure_path usually lacks
# /opt/homebrew/sbin, so a bare "tincd" would not be found.
TINC_D="$(command -v tincd || true)"
if [ -z "$TINC_D" ]; then TINC_D="/opt/homebrew/sbin/tincd"; fi
if [ ! -x "$TINC_D" ]; then
  echo "tincd not found (looked at: $TINC_D). Install tinc first (brew install tinc)." >&2
  exit 1
fi

CONFIG_DIR="$OWNER_HOME/.config/tinc/$NETWORK"
if [ ! -d "$CONFIG_DIR" ]; then
  # Running as root without a sudo context (e.g. an automation tool): the
  # invoking user's home is unknown, so look for the mesh config under any
  # local user's home instead of failing.
  for h in /Users/*; do
    d="$h/.config/tinc/$NETWORK"
    if [ -d "$d" ]; then OWNER_HOME="$h"; CONFIG_DIR="$d"; break; fi
  done
fi
if [ ! -d "$CONFIG_DIR" ]; then
  echo "Mesh config dir not found: $CONFIG_DIR" >&2
  echo "Create it first (the app's Connect tab does this), then re-run." >&2
  exit 1
fi

# --- stop any manually-started daemon ---------------------------------------
# A manual instance would hold the tunnel port and the utun slot, so the
# LaunchDaemon's copy could never come up (KeepAlive would crash-loop it).
if pgrep -f "tincd .*-n $NETWORK" >/dev/null 2>&1; then
  echo "Stopping the manually-started tincd for '$NETWORK'..."
  pkill -f "tincd .*-n $NETWORK" || true
  sleep 2
fi

# --- render + validate the plist --------------------------------------------
TMPL_FILE="$(mktemp -t com.pegboard.tincd.XXXXXX)"
trap 'rm -f "$TMPL_FILE"' EXIT
sed -e "s|@TINC_D@|$TINC_D|g" \
    -e "s|@NETWORK@|$NETWORK|g" \
    -e "s|@CONFIG_DIR@|$CONFIG_DIR|g" \
    "$TMPL" > "$TMPL_FILE"
plutil -lint "$TMPL_FILE" >/dev/null

# --- replace any previous version of the job --------------------------------
if launchctl print system "$LABEL" >/dev/null 2>&1; then
  echo "Replacing the existing $LABEL job..."
  launchctl bootout system "$PLIST" 2>/dev/null || true
fi

cp "$TMPL_FILE" "$PLIST"
chown root:wheel "$PLIST"
chmod 644 "$PLIST"

launchctl bootstrap system "$PLIST"
sleep 3

# --- verify ------------------------------------------------------------------
if pgrep -f "tincd .*-n $NETWORK" >/dev/null 2>&1; then
  echo "OK: tincd for '$NETWORK' is running (and will start at every boot)."
  echo "Job:    $LABEL"
  echo "Logs:   /var/log/pegboard-tincd.log"
  echo "Config: $CONFIG_DIR"
else
  echo "Job loaded but tincd is not running — check /var/log/pegboard-tincd-stderr.log" >&2
  exit 1
fi
