#!/usr/bin/env bash
# Build the desktop debug binary and launch it as a real macOS app bundle.
#
# Why: macOS decides Bluetooth permission by the "responsible" app. A binary started from an
# editor, an agent or any tool without a Bluetooth usage description is killed by TCC the first
# time it touches Bluetooth (crash reports say "attempted to access privacy-sensitive data
# without a usage description"). Launched through LaunchServices from a bundle, the app is
# responsible for itself, macOS asks once, and the answer sticks.
#
# Usage: apps/desktop/scripts/dev-app.sh [DEV_URL]   (default http://localhost:5173)
# The web dev server for DEV_URL must already be running.
set -euo pipefail
DEV_URL="${1:-http://localhost:5173}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
TAURI="$HERE/src-tauri"
APP="$TAURI/target/debug/Swarm Dev.app"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "macOS only; elsewhere use: bunx tauri dev" >&2
  exit 1
fi

( cd "$TAURI" && TAURI_CONFIG="{\"build\":{\"devUrl\":\"$DEV_URL\",\"beforeDevCommand\":\"\"}}" cargo build )

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$TAURI/target/debug/swarm-desktop" "$APP/Contents/MacOS/swarm-desktop"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>swarm-desktop</string>
  <key>CFBundleIdentifier</key><string>app.swarmspeaker.desktop.dev</string>
  <key>CFBundleName</key><string>Swarm Dev</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSBluetoothAlwaysUsageDescription</key>
  <string>Swarm Speaker uses Bluetooth so nearby phones can join your room without Wi-Fi.</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
open -n "$APP"
echo "launched $APP against $DEV_URL"
