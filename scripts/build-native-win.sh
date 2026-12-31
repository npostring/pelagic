#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

# 1. Ensure dist/ is built & generate Win32 RCDATA manifest for single-file EXE
if [ ! -f "$REPO_ROOT/dist/index.html" ] || [ "${1:-}" = "--rebuild" ]; then
  echo "[1/4] Building Web UI (dist/)..."
  npm run build
fi
node "$REPO_ROOT/scripts/gen-embedded-ui.mjs"

# 2. Locate Windows cmake.exe
CMAKE_EXE=""
for p in \
  "/mnt/c/Program Files/CMake/bin/cmake.exe" \
  "/mnt/c/Users/"*"/AppData/Local/Microsoft/WinGet/Packages/Kitware.CMake"*"/"*"/bin/cmake.exe" \
  "/mnt/c/Program Files/Microsoft Visual Studio/"*"/"*"/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe"; do
  if [ -f "$p" ]; then
    CMAKE_EXE="$p"
    break
  fi
done

if [ -z "$CMAKE_EXE" ]; then
  echo "[ERROR] Windows cmake.exe not found."
  exit 1
fi
echo "[2/4] Using CMake: $CMAKE_EXE"

# 3. Stage sources onto fast Windows NTFS temp directory (keep build/ cache for fast incremental rebuilds)
WIN_USER_DIR=""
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

STAGE_DIR="${WIN_USER_DIR:-/mnt/c/Temp}/AppData/Local/Temp/pelagic-win-build"
if [ -z "$WIN_USER_DIR" ]; then
  STAGE_DIR="/mnt/c/Temp/pelagic-win-build"
fi

echo "[3/4] Syncing native C++ sources & UI bundle to Windows NTFS..."
rm -rf "$STAGE_DIR/src/native/generated" "$STAGE_DIR/src/dist"
mkdir -p "$STAGE_DIR/src/native" "$STAGE_DIR/src/build" "$STAGE_DIR/src/dist"
cp -f "$REPO_ROOT/CMakeLists.txt" "$STAGE_DIR/src/CMakeLists.txt"
cp -rf "$REPO_ROOT/native/." "$STAGE_DIR/src/native/"
cp -f "$REPO_ROOT/build/icon.ico" "$STAGE_DIR/src/build/icon.ico"
cp -rf "$REPO_ROOT/dist/." "$STAGE_DIR/src/dist/"

WIN_SRC="$(wslpath -w "$STAGE_DIR/src")"
WIN_BLD="$(wslpath -w "$STAGE_DIR/build")"

echo "[4/4] Configuring & building Pelagic.exe (Release x64)..."
(
  cd "$STAGE_DIR"
  "$CMAKE_EXE" -S "$WIN_SRC" -B "$WIN_BLD" -A x64 < /dev/null
  "$CMAKE_EXE" --build "$WIN_BLD" --config Release --target Pelagic -- /m < /dev/null
)

OUT_DIR="$REPO_ROOT/release/win-native"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
cp "$STAGE_DIR/build/Release/Pelagic.exe" "$OUT_DIR/Pelagic.exe"

echo ""
echo "=== SINGLE-FILE NATIVE BUILD COMPLETE ==="
ls -lh "$OUT_DIR/Pelagic.exe"
