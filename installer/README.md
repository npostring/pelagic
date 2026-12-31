# Pelagic Windows Installer

Build configuration for the Windows installer (Inno Setup 6). The installer bundles the single-file native `Pelagic.exe` (C++20 / Win32 / WebView2) together with `LICENSE` and `THIRD_PARTY_LICENSES.txt`, and installs to `C:\Program Files\Pelagic`.

## Files
- `PelagicSetup.iss` — Inno Setup 6 script
- `build-installer.bat` — Build from Windows (cmd / PowerShell)
- `build-installer.sh` — Build from a WSL2 terminal
- `output/` — Generated `Pelagic-Setup-<version>-x64.exe` (git-ignored)

## Prerequisites
- Node.js 20+
- Visual Studio (C++ desktop workload) and CMake 3.20+
- Inno Setup 6 (`winget install JRSoftware.InnoSetup`)

## Build

### From Windows
```bat
installer\build-installer.bat --rebuild
```
Builds the Web UI, embeds it as an RCDATA resource, compiles `Pelagic.exe` (MSVC x64, Release), then compiles the installer.

### From WSL2
```bash
npm run dist:installer
```

Pass `--rebuild` to force a fresh build; without it an existing `release/win-native/Pelagic.exe` (or `build-native/Release/Pelagic.exe`) is reused.

## Outputs
- Portable: `release/win-native/Pelagic.exe` (WSL2 build) or `build-native/Release/Pelagic.exe` (Windows build)
- Installer: `installer/output/Pelagic-Setup-1.0.0-x64.exe`
