<div align="center">

<img src="build/icon.png" width="96" height="96" alt="Pelagic Logo" />

# Pelagic

**Native Windows photo catalog, RAW developer, and on-device AI semantic search.**

[![License: MIT](https://img.shields.io/badge/License-MIT-2f6fb5.svg?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/npostring/pelagic?style=flat-square&color=1f4e82)](https://github.com/npostring/pelagic/releases)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0d2238.svg?style=flat-square)](#requirements--supported-formats)
[![C++20](https://img.shields.io/badge/Native-C%2B%2B20%20%2F%20WebView2-1b3a5c.svg?style=flat-square)](#architecture)
[![WebGL2](https://img.shields.io/badge/GPU-WebGL2-1b3a5c.svg?style=flat-square)](#architecture)
[![LibRaw](https://img.shields.io/badge/RAW-LibRaw-1b3a5c.svg?style=flat-square)](#architecture)

[Features](#features) · [Architecture](#architecture) · [Building from Source](#building-from-source) · [License](#license)

<br />

<img src="docs/edit.png" alt="Pelagic Darkroom — WebGL2 Film Profile & Preset Editing" width="100%" />

</div>

---

## Overview

**Pelagic** is a Windows desktop photo catalog and RAW developer built for large local and NAS photo libraries. It combines a statically linked **C++20 + LibRaw + SQLite3** native host with a **WebGL2** development pipeline and on-device **ONNX** semantic image search, packaged as a single portable `Pelagic.exe` or a standard Windows installer.

| Photo Catalog & EXIF Inspector | Map View |
| :---: | :---: |
| ![Photo Catalog](docs/catalog.png) | ![Map View](docs/map.png) |

---

## Requirements & Supported Formats

- **OS**: Windows (x64) with the Microsoft Edge **WebView2 Runtime**
- **Import formats**: RAW (`.RAF`, `.ARW`, `.CR2`, `.CR3`, `.NEF`, `.NRW`, `.ORF`, `.RW2`, `.DNG`, `.PEF`, `.SRW`), JPEG, PNG, WebP
- **Export formats**: JPEG, PNG, WebP
- **Data location**: the catalog database and caches are stored in `%LocalAppData%\Pelagic\`. Original files are never modified or moved — edits are non-destructive, and "Move to Trash" only hides photos inside the catalog.
- **Network**: used only for map tiles, reverse geocoding, and the one-time download of the AI search model. Photo analysis runs on-device.

---

## Features

### Catalog, Map & Search
- **Photo Catalog** — Virtualized date-grouped grid with adjustable thumbnail sizes, timeline scrubber, location summaries, file-type filters, albums, and a non-destructive Trash.
- **Map View** — Clustered display of geotagged photos with standard and satellite layers and a location photo drawer.
- **Natural-Language & AI Search** — Combines metadata queries (dates, places, cameras, lenses, exposure settings) with on-device semantic image search and Find Similar Photos.
- **NAS-Friendly Caching** — SQLite catalog index and local thumbnail cache keep startup and scrolling responsive on network drives. Background caching shows progress in the footer, and cached data is kept when a NAS is offline.
- **Camera Profile Info** — Shows the in-camera picture profile recorded in the file when supported metadata is present.

### WebGL2 Darkroom
- **Film Profiles & LUTs** — Original color and monochrome film profiles, grain, and `.cube` 3D LUT support.
- **Lens Corrections** — Distortion and vignetting correction based on Lensfun data, with automatic lens detection from EXIF.
- **Tone, Color & Detail** — White balance, exposure, tone curves, HSL, color grading, sharpening, clarity, dehaze, noise reduction, crop/rotate, local masks, and vignette.
- **Non-Destructive Workflow** — Built-in and custom presets, per-adjustment edit list with individual reset, undo/redo history, before/after comparison, and copy/paste edits.

### Export & Localization
- **Single & Batch Export** — JPEG, PNG, and WebP with resizing, border frames, and watermarks.
- **Japanese / English UI** — Follows the OS language automatically, with manual switching in Settings.

Press `?` in the app to see all keyboard shortcuts.

---

## Architecture

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Native Shell** | C++20, Win32, WebView2 | Single-file executable with an embedded UI bundle |
| **RAW Engine** | LibRaw (static) | Multi-camera RAW decoding for preview and full-resolution export |
| **Persistence** | SQLite3, local thumbnail cache | Catalog index, EXIF/GPS cache, edits, albums |
| **GPU Pipeline** | WebGL2 | Real-time tone, film, lens, detail, mask, and LUT rendering |
| **Local AI** | Transformers.js, ONNX Runtime Web | On-device semantic and visual similarity search |
| **UI** | React, TypeScript, Tailwind CSS | Darkroom-style workspace |

---

## Building from Source

### Prerequisites
- **Node.js** 20+
- **Visual Studio** (C++ desktop workload) and **CMake** 3.20+
- **Inno Setup 6** (optional, for the installer)

### Build on Windows
```bat
npm install
installer\build-installer.bat --rebuild
```

### Build from WSL2
```bash
npm install
npm run dist:installer
```

Build outputs:
- **Portable**: `build-native/Release/Pelagic.exe` (Windows) or `release/win-native/Pelagic.exe` (WSL2)
- **Installer**: `installer/output/Pelagic-Setup-<version>-x64.exe`

### Frontend Dev Server
```bash
npm run dev
```

---

## License

Pelagic is licensed under the **[MIT License](LICENSE)** — Copyright © 2026 DOZING WHALE.

Third-party libraries and datasets are listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
