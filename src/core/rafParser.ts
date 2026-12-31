import type { ExifMetadata, FilmSimulationId } from '../types/photo';

// FUJIFILM MakerNote Tag 0x1401 (FilmMode) mapping
const FUJI_FILM_MODE_MAP: Record<number, { label: string; simId: FilmSimulationId }> = {
  0x000: { label: 'PROVIA / Standard', simId: 'standard' },
  0x100: { label: 'Studio Portrait', simId: 'portrait_soft' },
  0x110: { label: 'Studio Portrait Enhanced', simId: 'portrait_high' },
  0x120: { label: 'ASTIA / Soft', simId: 'soft_chrome' },
  0x130: { label: 'Studio Portrait Ex', simId: 'soft_chrome' },
  0x200: { label: 'Velvia / Vivid', simId: 'vivid_chrome' },
  0x300: { label: 'PRO Neg. Std', simId: 'portrait_soft' },
  0x400: { label: 'Velvia / Vivid', simId: 'vivid_chrome' },
  0x500: { label: 'PRO Neg. Std', simId: 'portrait_soft' },
  0x501: { label: 'PRO Neg. Hi', simId: 'portrait_high' },
  0x600: { label: 'Classic Chrome', simId: 'editorial_chrome' },
  0x700: { label: 'ETERNA / Cinema', simId: 'cinema_250d' },
  0x800: { label: 'Classic Neg.', simId: 'vintage_neg' },
  0x900: { label: 'ETERNA Bleach Bypass', simId: 'silver_bleach' },
  0xa00: { label: 'Nostalgic Neg.', simId: 'amber_neg' },
  0xb00: { label: 'REALA ACE', simId: 'true_color' },
};

// FUJIFILM MakerNote Tag 0x1003 (Saturation) monochrome/ACROS/Sepia mapping
const FUJI_MONO_SAT_MAP: Record<number, { label: string; simId: FilmSimulationId }> = {
  0x0300: { label: 'Monochrome', simId: 'bw' },
  0x0301: { label: 'Monochrome + R Filter', simId: 'bw_r' },
  0x0302: { label: 'Monochrome + Ye Filter', simId: 'bw_ye' },
  0x0303: { label: 'Monochrome + G Filter', simId: 'bw_g' },
  0x0310: { label: 'Sepia', simId: 'sepia' },
  0x0500: { label: 'ACROS', simId: 'fine_bw' },
  0x0501: { label: 'ACROS + R Filter', simId: 'fine_bw_r' },
  0x0502: { label: 'ACROS + Ye Filter', simId: 'fine_bw_ye' },
  0x0503: { label: 'ACROS + G Filter', simId: 'fine_bw_g' },
};

// Canon MakerNote ProcessingInfo (0x00a0) index 10 PictureStyle mapping
const CANON_PICTURE_STYLE_MAP: Record<number, string> = {
  0x01: 'Standard',
  0x02: 'Portrait',
  0x03: 'High Saturation',
  0x04: 'Adobe RGB',
  0x05: 'Low Saturation',
  0x21: 'User Def. 1',
  0x22: 'User Def. 2',
  0x23: 'User Def. 3',
  0x81: 'Standard',
  0x82: 'Portrait',
  0x83: 'Landscape',
  0x84: 'Neutral',
  0x85: 'Faithful',
  0x86: 'Monochrome',
  0x87: 'Auto',
  0x88: 'Fine Detail',
};

// Panasonic MakerNote Tag 0x0089 (PhotoStyle) mapping
const PANASONIC_PHOTO_STYLE_MAP: Record<number, string> = {
  0: 'Auto',
  1: 'Standard',
  2: 'Vivid',
  3: 'Natural',
  4: 'Monochrome',
  5: 'Scenery',
  6: 'Portrait',
  7: 'Custom',
  8: 'Cinelike D',
  9: 'Cinelike V',
  11: 'L.Monochrome',
  12: 'Like709',
  15: 'L.Monochrome D',
  17: 'V-Log',
  18: 'Cinelike D2',
  19: 'Cinelike V2',
  20: 'Like2100 (HLG)',
  21: 'L.ClassicNeo',
  22: 'L.Monochrome S',
  23: 'Flat',
  24: 'REAL TIME LUT',
};

function formatNikonProfileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed)) {
    return trimmed
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return trimmed;
}

export interface ParsedRafResult {
  isRaf: boolean;
  jpegBytes: Uint8Array | null;
  exif: ExifMetadata;
  detectedFilmSim?: FilmSimulationId;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  const end = Math.min(offset + length, view.byteLength);
  for (let i = offset; i < end; i++) {
    const c = view.getUint8(i);
    if (c === 0) break;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

function formatShutterSpeed(val: number): string {
  if (!val || !Number.isFinite(val)) return '';
  if (val >= 1) {
    return `${val.toFixed(val % 1 === 0 ? 0 : 1)}s`;
  }
  const denom = Math.round(1 / val);
  return `1/${denom}s`;
}

/**
 * Parse TIFF EXIF/MakerNote IFD starting at `tiffStart` inside `view`.
 */
function parseTiffExif(
  view: DataView,
  tiffStart: number,
  result: Partial<ExifMetadata>
): { orientation: number; detectedFilmSim?: FilmSimulationId } {
  let orientation = 1;
  let detectedFilmSim: FilmSimulationId | undefined;
  if (tiffStart + 8 >= view.byteLength) {
    return { orientation, detectedFilmSim };
  }
  const byteOrder = view.getUint16(tiffStart, false);
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) {
    return { orientation, detectedFilmSim };
  }
  const littleEndian = byteOrder === 0x4949;
  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);

  const readRational = (off: number): number => {
    if (off + 8 > view.byteLength) return 0;
    const num = view.getUint32(off, littleEndian);
    const den = view.getUint32(off + 4, littleEndian);
    return den === 0 ? 0 : num / den;
  };

  const readString = (count: number, valOff: number): string => {
    if (count <= 4) {
      return readAscii(view, valOff, count);
    }
    const ptr = view.getUint32(valOff, littleEndian);
    return readAscii(view, tiffStart + ptr, count);
  };

  const parseIFD = (dirOffset: number, isExifSub = false) => {
    const absDir = tiffStart + dirOffset;
    if (absDir + 2 > view.byteLength) return;
    const entryCount = view.getUint16(absDir, littleEndian);
    for (let i = 0; i < entryCount; i++) {
      const entryOff = absDir + 2 + i * 12;
      if (entryOff + 12 > view.byteLength) break;
      const tag = view.getUint16(entryOff, littleEndian);
      const type = view.getUint16(entryOff + 2, littleEndian);
      const count = view.getUint32(entryOff + 4, littleEndian);
      const valField = entryOff + 8;

      if (!isExifSub) {
        if (tag === 0x010f) result.make = readString(count, valField);
        else if (tag === 0x0110) result.model = readString(count, valField);
        else if (tag === 0x0112) orientation = view.getUint16(valField, littleEndian);
        else if (tag === 0x0132 && !result.dateTime) {
          result.dateTime = readString(count, valField);
        } else if (tag === 0x8769) {
          const exifSubOff = view.getUint32(valField, littleEndian);
          parseIFD(exifSubOff, true);
        } else if (tag === 0x8825) {
          // GPS Info IFD
          const gpsOff = tiffStart + view.getUint32(valField, littleEndian);
          if (gpsOff + 2 <= view.byteLength) {
            const gpsCount = view.getUint16(gpsOff, littleEndian);
            let latRef = '';
            let lonRef = '';
            let latVal: number | null = null;
            let lonVal: number | null = null;
            const readDms = (ptr: number): number | null => {
              const base = tiffStart + ptr;
              if (base + 24 > view.byteLength) return null;
              const d = readRational(base);
              const m = readRational(base + 8);
              const s = readRational(base + 16);
              if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
              return d + m / 60 + s / 3600;
            };
            for (let g = 0; g < gpsCount; g++) {
              const gOff = gpsOff + 2 + g * 12;
              if (gOff + 12 > view.byteLength) break;
              const gTag = view.getUint16(gOff, littleEndian);
              const gType = view.getUint16(gOff + 2, littleEndian);
              const gCnt = view.getUint32(gOff + 4, littleEndian);
              const gVal = gOff + 8;
              if (gTag === 1) latRef = readString(gCnt, gVal).toUpperCase();
              else if (gTag === 2 && gType === 5 && gCnt >= 3) {
                latVal = readDms(view.getUint32(gVal, littleEndian));
              } else if (gTag === 3) lonRef = readString(gCnt, gVal).toUpperCase();
              else if (gTag === 4 && gType === 5 && gCnt >= 3) {
                lonVal = readDms(view.getUint32(gVal, littleEndian));
              }
            }
            if (latVal !== null && lonVal !== null) {
              if (latRef.startsWith('S')) latVal = -latVal;
              if (lonRef.startsWith('W')) lonVal = -lonVal;
              if (
                Math.abs(latVal) <= 90 &&
                Math.abs(lonVal) <= 180 &&
                (latVal !== 0 || lonVal !== 0)
              ) {
                result.gpsLat = latVal;
                result.gpsLon = lonVal;
              }
            }
          }
        }
      } else {
        if (tag === 0x829a && type === 5) {
          const ptr = view.getUint32(valField, littleEndian);
          result.shutterSpeed = formatShutterSpeed(readRational(tiffStart + ptr));
        } else if (tag === 0x829d && type === 5) {
          const ptr = view.getUint32(valField, littleEndian);
          const f = readRational(tiffStart + ptr);
          if (f > 0) result.aperture = `f/${f.toFixed(1).replace(/\.0$/, '')}`;
        } else if (tag === 0x8827) {
          result.iso = view.getUint16(valField, littleEndian);
        } else if (tag === 0x9003) {
          result.dateTime = readString(count, valField);
        } else if (tag === 0x920a && type === 5) {
          const ptr = view.getUint32(valField, littleEndian);
          const fl = readRational(tiffStart + ptr);
          if (fl > 0) result.focalLength = `${Math.round(fl)}mm`;
        } else if (tag === 0xa002) {
          const w =
            type === 3
              ? view.getUint16(valField, littleEndian)
              : view.getUint32(valField, littleEndian);
          if (w > 0) result.width = w;
        } else if (tag === 0xa003) {
          const h =
            type === 3
              ? view.getUint16(valField, littleEndian)
              : view.getUint32(valField, littleEndian);
          if (h > 0) result.height = h;
        } else if (tag === 0xa434) {
          result.lensModel = readString(count, valField);
        } else if (tag === 0x927c && count > 12) {
          // Camera MakerNote parsing (FUJIFILM, Nikon, Sony, Canon, Panasonic)
          const mnPtr = tiffStart + view.getUint32(valField, littleEndian);
          if (mnPtr + 14 < view.byteLength) {
            const mnSig8 = readAscii(view, mnPtr, 8);
            const mnSig5 = readAscii(view, mnPtr, 5);
            const mnSig9 = readAscii(view, mnPtr, 9);
            const makeUpper = (result.make || '').toUpperCase();

            if (mnSig8 === 'FUJIFILM') {
              const mnIfdOff = view.getUint32(mnPtr + 8, true);
              const mnDir = mnPtr + mnIfdOff;
              if (mnDir + 2 < view.byteLength) {
                const mnCount = view.getUint16(mnDir, true);
                let colorMapped: { label: string; simId: FilmSimulationId } | undefined;
                let monoMapped: { label: string; simId: FilmSimulationId } | undefined;
                for (let j = 0; j < mnCount; j++) {
                  const eOff = mnDir + 2 + j * 12;
                  if (eOff + 12 > view.byteLength) break;
                  const mTag = view.getUint16(eOff, true);
                  if (mTag === 0x1401) {
                    const modeVal = view.getUint16(eOff + 8, true);
                    colorMapped = FUJI_FILM_MODE_MAP[modeVal];
                  } else if (mTag === 0x1003) {
                    const satVal = view.getUint16(eOff + 8, true);
                    monoMapped = FUJI_MONO_SAT_MAP[satVal];
                  }
                }
                const chosen = monoMapped ?? colorMapped;
                if (chosen) {
                  result.filmSimulationTag = chosen.label;
                  detectedFilmSim = chosen.simId;
                }
              }
            } else if (mnSig5 === 'Nikon' && mnPtr + 18 < view.byteLength) {
              // Nikon Type 3 MakerNote: "Nikon\0" + 4 bytes + embedded TIFF header
              const nBase = mnPtr + 10;
              const nOrder = view.getUint16(nBase, false);
              const nLE = nOrder === 0x4949;
              if (nOrder === 0x4949 || nOrder === 0x4d4d) {
                const nIfdOff = view.getUint32(nBase + 4, nLE);
                const nDir = nBase + nIfdOff;
                if (nDir + 2 < view.byteLength) {
                  const nCount = view.getUint16(nDir, nLE);
                  for (let j = 0; j < nCount; j++) {
                    const eOff = nDir + 2 + j * 12;
                    if (eOff + 12 > view.byteLength) break;
                    const mTag = view.getUint16(eOff, nLE);
                    const mCnt = view.getUint32(eOff + 4, nLE);
                    if (mTag === 0x0023 && mCnt >= 28) {
                      const pcPtr = nBase + view.getUint32(eOff + 8, nLE);
                      if (pcPtr + 28 <= view.byteLength) {
                        const ver = readAscii(view, pcPtr, 4);
                        const nameOff = ver.startsWith('03') ? pcPtr + 8 : pcPtr + 4;
                        const rawName = readAscii(view, nameOff, 20);
                        const formatted = formatNikonProfileName(rawName);
                        if (formatted) {
                          result.filmSimulationTag = formatted;
                          break;
                        }
                      }
                    }
                  }
                }
              }
            } else if (mnSig9 === 'Panasonic' && mnPtr + 14 < view.byteLength) {
              const pDir = mnPtr + 12;
              const pCount = view.getUint16(pDir, true);
              for (let j = 0; j < pCount; j++) {
                const eOff = pDir + 2 + j * 12;
                if (eOff + 12 > view.byteLength) break;
                const mTag = view.getUint16(eOff, true);
                if (mTag === 0x0089) {
                  const psVal = view.getUint16(eOff + 8, true);
                  const mapped = PANASONIC_PHOTO_STYLE_MAP[psVal];
                  if (mapped) {
                    result.filmSimulationTag = mapped;
                    break;
                  }
                }
              }
            } else if (makeUpper.includes('SONY') || mnSig8 === 'SONY DSC') {
              const sDir = mnSig8 === 'SONY DSC' ? mnPtr + 12 : mnPtr;
              if (sDir + 2 < view.byteLength) {
                const sCount = view.getUint16(sDir, littleEndian);
                if (sCount > 0 && sCount < 512) {
                  for (let j = 0; j < sCount; j++) {
                    const eOff = sDir + 2 + j * 12;
                    if (eOff + 12 > view.byteLength) break;
                    const mTag = view.getUint16(eOff, littleEndian);
                    const mCnt = view.getUint32(eOff + 4, littleEndian);
                    if (mTag === 0xb020 && mCnt > 0 && mCnt < 64) {
                      const csStr =
                        mCnt <= 4
                          ? readAscii(view, eOff + 8, mCnt)
                          : readAscii(
                              view,
                              tiffStart + view.getUint32(eOff + 8, littleEndian),
                              mCnt
                            );
                      if (csStr) {
                        result.filmSimulationTag = csStr;
                        break;
                      }
                    }
                  }
                }
              }
            } else if (makeUpper.includes('CANON')) {
              const cCount = view.getUint16(mnPtr, littleEndian);
              if (cCount > 0 && cCount < 512) {
                for (let j = 0; j < cCount; j++) {
                  const eOff = mnPtr + 2 + j * 12;
                  if (eOff + 12 > view.byteLength) break;
                  const mTag = view.getUint16(eOff, littleEndian);
                  const mCnt = view.getUint32(eOff + 4, littleEndian);
                  if (mTag === 0x00a0 && mCnt > 10) {
                    const piPtr = tiffStart + view.getUint32(eOff + 8, littleEndian);
                    if (piPtr + 22 <= view.byteLength) {
                      const psVal = view.getUint16(piPtr + 20, littleEndian);
                      const mapped = CANON_PICTURE_STYLE_MAP[psVal];
                      if (mapped) {
                        result.filmSimulationTag = mapped;
                        break;
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  };

  parseIFD(ifd0Offset, false);
  return { orientation, detectedFilmSim };
}

/**
 * Parse EXIF/MakerNote directly from the head of a TIFF-based RAW file (ARW, NEF, CR2, DNG, ...)
 * with zero buffer copy.
 */
export function parseExifFromTiffHeader(bytes: Uint8Array): Partial<ExifMetadata> {
  const result: Partial<ExifMetadata> = {};
  if (bytes.byteLength < 12) return result;
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    parseTiffExif(view, 0, result);
  } catch {
    // Ignore malformed TIFF headers
  }
  return result;
}

/**
 * Parse EXIF APP1 segment from a JPEG byte buffer.
 */
export function parseExifFromJpeg(bytes: Uint8Array): {
  exif: Partial<ExifMetadata>;
  detectedFilmSim?: FilmSimulationId;
} {
  const result: Partial<ExifMetadata> = {};
  let detectedFilmSim: FilmSimulationId | undefined;
  let orientation = 1;

  if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { exif: result };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2;

  while (pos + 4 <= view.byteLength) {
    if (view.getUint8(pos) !== 0xff) break;
    while (pos < view.byteLength && view.getUint8(pos) === 0xff) pos++;
    if (pos >= view.byteLength) break;
    const marker = view.getUint8(pos++);
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    if (pos + 2 > view.byteLength) break;
    const segLen = view.getUint16(pos, false);
    if (segLen < 2) break;

    // SOF0 / SOF1 / SOF2 frame header -> exact JPEG pixel dimensions
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && pos + 7 <= view.byteLength) {
      const h = view.getUint16(pos + 3, false);
      const w = view.getUint16(pos + 5, false);
      if (w > 0 && h > 0) {
        result.width = result.width ?? w;
        result.height = result.height ?? h;
      }
    }

    if (pos + segLen > view.byteLength) break;

    // APP1 EXIF
    if (marker === 0xe1) {
      const header = readAscii(view, pos + 2, 6);
      if (header === 'Exif') {
        const parsed = parseTiffExif(view, pos + 8, result);
        orientation = parsed.orientation;
        if (parsed.detectedFilmSim) detectedFilmSim = parsed.detectedFilmSim;
      }
    }
    pos += segLen;
  }

  if (orientation >= 5 && orientation <= 8 && result.width && result.height) {
    const tmp = result.width;
    result.width = result.height;
    result.height = tmp;
  }

  return { exif: result, detectedFilmSim };
}

/**
 * Parse a FUJIFILM .RAF binary file including embedded preview and EXIF metadata.
 * Extracts the embedded high-resolution JPEG preview and full EXIF/MakerNote metadata.
 */
export function parseFujifilmRafBuffer(buffer: ArrayBuffer, _fileName = ''): ParsedRafResult {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Check RAF magic header: "FUJIFILMCCD-RAW "
  const magic = buffer.byteLength >= 16 ? readAscii(view, 0, 16) : '';
  const isRaf = magic.startsWith('FUJIFILMCCD-RAW');

  if (!isRaf) {
    const { exif, detectedFilmSim } = parseExifFromJpeg(bytes);
    return {
      isRaf: false,
      jpegBytes: null,
      exif: {
        ...exif,
        isRaw: false,
        rawEngine: 'standard',
        fileSize: buffer.byteLength,
      },
      detectedFilmSim,
    };
  }

  // Camera model in RAF header sits at offset 0x1C (32 bytes)
  const headerCamera = buffer.byteLength >= 0x3c ? readAscii(view, 0x1c, 32) : '';

  // Embedded JPEG offset (0x54) & length (0x58), big-endian uint32
  let jpegBytes: Uint8Array | null = null;
  if (buffer.byteLength >= 0x5c) {
    const jpegOffset = view.getUint32(0x54, false);
    const jpegLength = view.getUint32(0x58, false);
    if (
      jpegOffset > 0 &&
      jpegLength > 100 &&
      jpegOffset + jpegLength <= buffer.byteLength
    ) {
      jpegBytes = bytes.slice(jpegOffset, jpegOffset + jpegLength);
    }
  }

  let exifPart: Partial<ExifMetadata> = {};
  let detectedFilmSim: FilmSimulationId | undefined;
  if (jpegBytes) {
    const parsed = parseExifFromJpeg(jpegBytes);
    exifPart = parsed.exif;
    detectedFilmSim = parsed.detectedFilmSim;
  }

  return {
    isRaf: true,
    jpegBytes,
    exif: {
      make: exifPart.make || 'FUJIFILM',
      model: exifPart.model || headerCamera || undefined,
      lensModel: exifPart.lensModel,
      focalLength: exifPart.focalLength,
      aperture: exifPart.aperture,
      shutterSpeed: exifPart.shutterSpeed,
      iso: exifPart.iso,
      dateTime: exifPart.dateTime,
      width: exifPart.width,
      height: exifPart.height,
      gpsLat: exifPart.gpsLat,
      gpsLon: exifPart.gpsLon,
      filmSimulationTag: exifPart.filmSimulationTag,
      isRaw: true,
      rawEngine: 'raf-embedded',
      fileSize: buffer.byteLength,
    },
    detectedFilmSim,
  };
}
