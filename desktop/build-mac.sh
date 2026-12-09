#!/bin/bash
# Builds dist/Odak.app from the local electron dist. Writes only inside desktop/dist.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
SRC="node_modules/electron/dist/Electron.app"
OUT="dist/Odak.app"
PLIST="$OUT/Contents/Info.plist"
[ -d "$SRC" ] || { echo "missing $SRC (npm install was not run)" >&2; exit 1; }
PYTHON="$(command -v python3)" || { echo "python3 not found" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p dist
ditto "$SRC" "$OUT"   # keeps framework symlinks intact

APP="$OUT/Contents/Resources/app"
mkdir -p "$APP"
cp main.js preload.js package.json claude-theme.css "$APP/"
printf '%s' "$ROOT" > "$APP/root.txt"
printf '%s' "$PYTHON" > "$APP/python.txt"

# --- icon: SVG -> 1024 PNG -> iconset -> icns ---
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
qlmanage -t -s 1024 -o "$TMP" assets/odak.svg >/dev/null 2>&1
BASE_PNG="$TMP/odak.svg.png"
[ -f "$BASE_PNG" ] || { echo "icon render failed" >&2; exit 1; }
SET="$TMP/odak.iconset"
mkdir "$SET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BASE_PNG" --out "$SET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$BASE_PNG" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$OUT/Contents/Resources/odak.icns"
rm -f "$OUT/Contents/Resources/electron.icns"

# --- Info.plist ---
pset() { /usr/libexec/PlistBuddy -c "Set :$1 $2" "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$1 string $2" "$PLIST"; }
pset CFBundleName Odak
pset CFBundleDisplayName Odak
pset CFBundleIdentifier local.odak.app
pset CFBundleIconFile odak.icns

codesign --force --deep --sign - "$OUT"
echo "Built: $(pwd)/$OUT"
