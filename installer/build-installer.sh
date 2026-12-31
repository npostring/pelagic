#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

if [ ! -f "$REPO_ROOT/release/win-native/Pelagic.exe" ] || [ "${1:-}" = "--rebuild" ]; then
  echo "[1/3] Building native C++ Pelagic.exe + Web UI..."
  bash "$REPO_ROOT/scripts/build-native-win.sh" --rebuild
fi

ISCC=""
WIN_USER_DIR=""
for p in \
  "/mnt/c/Users/"*"/AppData/Local/Programs/Inno Setup 6/ISCC.exe" \
  "/mnt/c/Program Files (x86)/Inno Setup 6/ISCC.exe" \
  "/mnt/c/Program Files/Inno Setup 6/ISCC.exe"; do
  if [ -f "$p" ]; then
    ISCC="$p"
    break
  fi
done

if [ -z "$ISCC" ]; then
  echo "[ERROR] Inno Setup 6 (ISCC.exe) not found on /mnt/c"
  exit 1
fi

for u in /mnt/c/Users/*; do
  base="$(basename "$u")"
  if [[ "$base" == "Default"* || "$base" == "Public" || "$base" == "All Users" ]]; then
    continue
  fi
  if [ -d "$u/AppData/Local/Temp" ] && [ -w "$u/AppData/Local/Temp" ]; then
    WIN_USER_DIR="$u"
    break
  fi
done

STAGE_DIR="${WIN_USER_DIR:-/mnt/c/Temp}/AppData/Local/Temp/pelagic-installer-stage-$$"
if [ -z "$WIN_USER_DIR" ]; then
  STAGE_DIR="/mnt/c/Temp/pelagic-installer-stage-$$"
fi

echo "[2/3] Staging native C++ app to Windows NTFS..."
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/app" "$STAGE_DIR/out"
cp -r "$REPO_ROOT/release/win-native/." "$STAGE_DIR/app/"
cp "$REPO_ROOT/LICENSE" "$STAGE_DIR/app/LICENSE"
cp "$REPO_ROOT/THIRD_PARTY_LICENSES.txt" "$STAGE_DIR/app/THIRD_PARTY_LICENSES.txt"
cp "$REPO_ROOT/build/icon.ico" "$STAGE_DIR/icon.ico"
cp "$REPO_ROOT/installer/PelagicSetup.iss" "$STAGE_DIR/PelagicSetup.iss"

WIN_STAGE="$(wslpath -w "$STAGE_DIR")"

echo "[3/3] Compiling PelagicSetup.iss with: $ISCC"
(
  cd "$STAGE_DIR"
  "$ISCC" \
    "/DBuildDir=$WIN_STAGE\\app" \
    "/DIconPath=$WIN_STAGE\\icon.ico" \
    "/DOutDir=$WIN_STAGE\\out" \
    "/DLicenseDir=$WIN_STAGE\\app" \
    "$WIN_STAGE\\PelagicSetup.iss" < /dev/null
)

mkdir -p "$REPO_ROOT/installer/output"
cp "$STAGE_DIR/out/"*.exe "$REPO_ROOT/installer/output/"
rm -rf "$STAGE_DIR" 2>/dev/null || true 2>/dev/null || true

echo ""
echo "=== INSTALLER COMPLETE ==="
ls -lh "$REPO_ROOT/installer/output/"*.exe
