#!/bin/sh
# Pegboard Mesh Console launcher (macOS .app entry point).
#
# This stub is deliberately a /bin/sh script: it must run even on a Mac that
# has no Node.js installed, because finding a working Node runtime is its job.
# It then hands off to launcher.mjs (Contents/Resources/launcher.mjs).
set -u

MACOS_DIR="$(cd "$(dirname "$0")" && pwd)"
CONTENTS_DIR="$(cd "$MACOS_DIR/.." && pwd)"
RESOURCES_DIR="$CONTENTS_DIR/Resources"
LAUNCHER="$RESOURCES_DIR/launcher.mjs"

alert() {
  /usr/bin/osascript -e "display alert \"$1\" message \"$2\" as critical" >/dev/null 2>&1 || true
}

# A candidate is usable only if it actually executes — this catches both
# "missing" and "wrong CPU architecture" (Bad CPU type in executable).
node_usable() {
  [ -n "$1" ] && [ -x "$1" ] && "$1" -e '' >/dev/null 2>&1
}

NODE=""
for candidate in \
  "$RESOURCES_DIR/node/node-$(uname -m)" \
  "$RESOURCES_DIR/node/node" \
  "$RESOURCES_DIR/node/node-x86_64" \
  "$RESOURCES_DIR/node/node-arm64" \
  /opt/homebrew/bin/node \
  /usr/local/bin/node \
  "$(command -v node 2>/dev/null)"
do
  if node_usable "$candidate"; then
    NODE="$candidate"
    break
  fi
done

if [ -z "$NODE" ]; then
  alert "Pegboard can't start" \
    "No compatible Node.js runtime was found. Install Node.js from https://nodejs.org and launch Pegboard again."
  exit 1
fi

if [ ! -f "$LAUNCHER" ]; then
  alert "Pegboard can't start" "The app bundle is incomplete (launcher missing). Reinstall from the DMG."
  exit 1
fi

exec "$NODE" "$LAUNCHER"
