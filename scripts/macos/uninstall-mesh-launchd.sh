#!/bin/bash
# Remove the boot-time Pegboard tinc LaunchDaemon (com.pegboard.tincd).
#
# Usage:  bash scripts/macos/uninstall-mesh-launchd.sh
#
# This also stops the currently running daemon (launchd kills the job's
# processes on bootout). Start it again manually with:
#   sudo /opt/homebrew/sbin/tincd -n Addy -c ~/.config/tinc/Addy
# or re-run install-mesh-launchd.sh.
set -euo pipefail

LABEL="com.pegboard.tincd"
PLIST="/Library/LaunchDaemons/${LABEL}.plist"

if [ "$(id -u)" -ne 0 ]; then
  echo "This uninstaller needs sudo."
  exec sudo bash "$0" "$@"
fi

if launchctl print system "$LABEL" >/dev/null 2>&1; then
  launchctl bootout system "$PLIST" 2>/dev/null || true
  echo "Stopped the $LABEL job (the tinc daemon is no longer running)."
fi

if [ -f "$PLIST" ]; then
  rm -f "$PLIST"
  echo "Removed $PLIST"
fi

echo "Done. tincd will no longer start at boot."
