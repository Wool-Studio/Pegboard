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
  --exclude 'config/sync/outbox' \
  "$PROJECT_ROOT/" "$APP/Contents/Resources/app/"

# Launcher script that macOS executes.
cp "$SCRIPT_DIR/launcher.mjs" "$APP/Contents/MacOS/PegboardLauncher"
chmod +x "$APP/Contents/MacOS/PegboardLauncher"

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

# Bundle a self-contained Node runtime (official static-ish build) so the app
# needs nothing installed. Override with WOOL_NODE=/path/to/node to skip download.
NODE_DIR="$APP/Contents/Resources/node"
mkdir -p "$NODE_DIR"
if [ -n "${WOOL_NODE:-}" ] && [ -x "$WOOL_NODE" ]; then
  echo "==> Bundling Node runtime from $WOOL_NODE"
  cp "$WOOL_NODE" "$NODE_DIR/node"
elif [ -f "$SCRIPT_DIR/node-runtime/bin/node" ]; then
  echo "==> Using cached node runtime"
  cp "$SCRIPT_DIR/node-runtime/bin/node" "$NODE_DIR/node"
else
  NODE_VER="${WOOL_NODE_VERSION:-v26.13.1}"
  ARCH="$(uname -m)" # arm64 or x86_64
  case "$ARCH" in arm64) NODE_ARCH="darwin-arm64";; x86_64) NODE_ARCH="darwin-x64";; *) NODE_ARCH="darwin-arm64";; esac
  TARBALL="node-$NODE_VER-$NODE_ARCH.tar.xz"
  CACHE="$BUILD/$TARBALL"
  if [ ! -f "$CACHE" ]; then
    URL="https://nodejs.org/dist/$NODE_VER/$TARBALL"
    echo "==> Downloading Node runtime: $URL"
    curl -sL --fail --connect-timeout 15 --max-time 600 -o "$CACHE" "$URL" || {
      rm -f "$CACHE"
      echo "ERROR: download failed; place the node binary at packaging/macos/node-runtime/bin/node or set WOOL_NODE=/path/to/node" >&2
      exit 1
    }
  else
    echo "==> Using cached Node runtime tarball"
  fi
  tar -xf "$CACHE" -C "$BUILD"
  cp "$BUILD/node-$NODE_VER-$NODE_ARCH/bin/node" "$NODE_DIR/node"
fi
chmod +x "$NODE_DIR/node"
# Rewrite launcher to prefer the bundled binary.
sed -i '' "s|const NODE_BIN = .*|const NODE_BIN = path.join(RESOURCES, 'node', 'node');|" \
  "$APP/Contents/MacOS/PegboardLauncher"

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