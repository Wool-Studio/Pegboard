#!/usr/bin/env bash
# Build Pegboard Mesh Console.app and package it as a DMG.
# Usage: ./packaging/macos/build-dmg.sh [output-dir]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="${1:-$PROJECT_ROOT/dist}"
APP_NAME="Pegboard Mesh Console"
VERSION="$(node -p "require('$PROJECT_ROOT/package.json').version")"

BUILD="$OUT_DIR/build"
APP="$BUILD/$APP_NAME.app"
DMG="$OUT_DIR/Pegboard-MeshConsole-$VERSION.dmg"

echo "==> Cleaning $BUILD"
rm -rf "$BUILD"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "==> Assembling app bundle"
# Copy the project (source of truth for agents + GUI), excluding junk.
rsync -a \
  --exclude 'node_modules' --exclude '.git' --exclude 'dist' \
  --exclude 'config/sync/' --exclude 'config/plugins.d/' \
  --exclude 'config/forwards/' --exclude 'config/hosts/' \
  --exclude 'config/plugins.json' --exclude 'config/vnc-quality.json' \
  --exclude 'config/.first-run-setup-done' \
  --exclude 'config/host.conf' \
  "$PROJECT_ROOT/" "$APP/Contents/Resources/app/"

# macOS entry point: a /bin/sh stub that finds a working Node runtime even on
# a Mac without Node installed, then hands off to the node-side launcher.
cp "$SCRIPT_DIR/launcher.sh" "$APP/Contents/MacOS/PegboardLauncher"
chmod +x "$APP/Contents/MacOS/PegboardLauncher"
cp "$SCRIPT_DIR/launcher.mjs" "$APP/Contents/Resources/launcher.mjs"

# Info.plist
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>studio.pegboard.meshconsole</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>PegboardLauncher</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# Bundle self-contained Node runtimes so the app needs nothing installed —
# for BOTH architectures, so one DMG works on Apple Silicon and Intel Macs.
# The launcher stub picks the binary that actually executes on this machine.
# Override with WOOL_NODE=/path/to/node to skip downloads (single arch).
NODE_DIR="$APP/Contents/Resources/node"
mkdir -p "$NODE_DIR"
NODE_VER="${WOOL_NODE_VERSION:-v26.13.1}"
# Persistent tarball cache so repeat builds don't re-download ~50MB per arch.
NODE_CACHE="${WOOL_NODE_CACHE:-$HOME/.cache/pegboard-node}"
mkdir -p "$NODE_CACHE"

bundle_node() {
  # bundle_node <nodejs-arch> <output-name>
  local node_arch="$1" out_name="$2"
  local tarball="node-$NODE_VER-$node_arch.tar.xz"
  local cache="$NODE_CACHE/$tarball"
  if [ ! -f "$cache" ]; then
    echo "==> Downloading Node runtime ($node_arch): https://nodejs.org/dist/$NODE_VER/$tarball"
    curl -sL --fail --connect-timeout 15 --max-time 600 -o "$cache.part" "https://nodejs.org/dist/$NODE_VER/$tarball" || {
      rm -f "$cache.part"
      echo "    WARNING: download failed for $node_arch; users without a system Node will need to install it manually" >&2
      return 1
    }
    mv "$cache.part" "$cache"
  else
    echo "==> Using cached Node runtime tarball ($node_arch)"
  fi
  tar -xf "$cache" -C "$BUILD"
  cp "$BUILD/node-$NODE_VER-$node_arch/bin/node" "$NODE_DIR/$out_name"
  chmod +x "$NODE_DIR/$out_name"
}

if [ -n "${WOOL_NODE:-}" ] && [ -x "${WOOL_NODE:-}" ]; then
  echo "==> Bundling Node runtime from $WOOL_NODE"
  cp "$WOOL_NODE" "$NODE_DIR/node"
  chmod +x "$NODE_DIR/node"
else
  bundle_node darwin-arm64 node-arm64 || true
  bundle_node darwin-x64 node-x86_64 || true
fi

# Ad-hoc codesign so Gatekeeper treats it as a local build (no notarization).
echo "==> Codesigning (ad-hoc)"
codesign --force --deep --sign - "$APP" 2>/dev/null || echo "    (codesign skipped/failed; app still runs locally)"

echo "==> Building DMG"
STAGING="$BUILD/dmg-staging"
mkdir -p "$STAGING"
cp -R "$APP" "$STAGING/"
ln -s /Applications "$STAGING/Applications"

rm -f "$DMG"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGING" -ov -format UDZO "$DMG"

echo ""
echo "Done: $DMG"