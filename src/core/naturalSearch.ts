// Hybrid Japanese natural-language query parser for Pelagic Catalog.
// Extracts structured filters (date/year/month/season, RAW/JPG, camera, F-stop, ISO, focal length,
// edited/GPS) and separates residual semantic/location terms for instant metadata + AI SigLIP search.

import type { PhotoItem } from '../types/photo';
import { isRawFilePath } from './catalogQuery';
import { getCachedLocationName, normalizeLocationName } from './geocoder';
import { hasNonDefaultEdits } from './storage';

export interface ParsedNaturalQuery {
  raw: string;
  chips: string[];
  year?: number;
  monthStart?: number; // 1..12
  monthEnd?: number;   // 1..12
  day?: number;        // 1..31
  extFilter?: 'RAW' | 'JPG' | 'PNG' | 'WEBP';
  editedOnly?: boolean;
  gpsOnly?: boolean;
  maxAperture?: number;
  minIso?: number;
  maxIso?: number;
  minFocalMm?: number;
  maxFocalMm?: number;
  textTokens: string[];
  semanticQuery: string;
}

// Only strip unambiguous multi-character Japanese query phrases (never strip single chars inside nouns!)
const NOISE_PHRASES =
  /(で撮った|に撮った|で撮影した|に撮影した|で撮影|に撮影|の写真|の画像|っぽい|みたい)/g;

export function parseNaturalQuery(input: string, now = new Date()): ParsedNaturalQuery {
  const raw = input.trim();
  const res: ParsedNaturalQuery = {
    raw,
    chips: [],
    textTokens: [],
    semanticQuery: '',
  };
  if (!raw) return res;

  let rest = raw.replace(/　/g, ' ');
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;

  // Token boundary helpers: never treat digits/letters embedded inside filenames (DSCF7770, PXL_20260304_...) as filters
  const NOT_ALNUM_BEFORE = '(?<![A-Za-z0-9_])';
  const SEASON_BEFORE = '(?<![\\u3040-\\u30ff\\u3400-\\u9fffA-Za-z0-9_])';
  const SEASON_AFTER = '(?=の|\\s|$)';

  // 1. Explicit YYYY-MM-DD, localized year/month/day, YYYY/MM, or YYYY-MM
  const ymdMatch = rest.match(
    new RegExp(
      `${NOT_ALNUM_BEFORE}(20\\d{2})\\s*[年/\\-.]\\s*(\\d{1,2})\\s*[月/\\-.]\\s*(\\d{1,2})\\s*日?(?![0-9])`
    )
  );
  const ymMatch = !ymdMatch
    ? rest.match(
        new RegExp(`${NOT_ALNUM_BEFORE}(20\\d{2})\\s*[年/\\-.]\\s*(\\d{1,2})\\s*月?(?![0-9])`)
      )
    : null;
  if (ymdMatch) {
    const yr = Number(ymdMatch[1]);
    const mo = Number(ymdMatch[2]);
    const dy = Number(ymdMatch[3]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      res.year = yr;
      res.monthStart = mo;
      res.monthEnd = mo;
      res.day = dy;
      res.chips.push(`${yr}年${mo}月${dy}日`);
      rest = rest.replace(ymdMatch[0], ' ');
    }
  } else if (ymMatch) {
    const yr = Number(ymMatch[1]);
    const mo = Number(ymMatch[2]);
    if (mo >= 1 && mo <= 12) {
      res.year = yr;
      res.monthStart = mo;
      res.monthEnd = mo;
      res.chips.push(`${yr}年${mo}月`);
      rest = rest.replace(ymMatch[0], ' ');
    }
  } else {
    // Explicit year (4 digits, with or without Japanese year suffix)
    const yMatch = rest.match(
      new RegExp(`${NOT_ALNUM_BEFORE}(20\\d{2})(?:\\s*年|(?![A-Za-z0-9_]))`)
    );
    if (yMatch) {
      res.year = Number(yMatch[1]);
      res.chips.push(`${res.year}年`);
      rest = rest.replace(yMatch[0], ' ');
    } else if (/一昨年|おととし/.test(rest)) {
      res.year = curYear - 2;
      res.chips.push(`${res.year}年`);
      rest = rest.replace(/一昨年|おととし/g, ' ');
    } else if (/去年|昨年/.test(rest)) {
      res.year = curYear - 1;
      res.chips.push(`${res.year}年`);
      rest = rest.replace(/去年|昨年/g, ' ');
    } else if (/今年/.test(rest)) {
      res.year = curYear;
      res.chips.push(`${res.year}年`);
      rest = rest.replace(/今年/g, ' ');
    }

    // Relative month
    if (/先月/.test(rest)) {
      const prevM = curMonth === 1 ? 12 : curMonth - 1;
      res.year = res.year ?? (curMonth === 1 ? curYear - 1 : curYear);
      res.monthStart = prevM;
      res.monthEnd = prevM;
      res.chips.push(`${res.year}年${prevM}月`);
      rest = rest.replace(/先月/g, ' ');
    } else if (/今月/.test(rest)) {
      res.year = res.year ?? curYear;
      res.monthStart = curMonth;
      res.monthEnd = curMonth;
      res.chips.push(`${res.year}年${curMonth}月`);
      rest = rest.replace(/今月/g, ' ');
    } else {
      // Explicit month without year (localized month suffix)
      const mMatch = rest.match(/(1[0-2]|[1-9])\s*月/);
      if (mMatch) {
        const mo = Number(mMatch[1]);
        res.monthStart = mo;
        res.monthEnd = mo;
        res.chips.push(`${mo}月`);
        rest = rest.replace(mMatch[0], ' ');
      }
    }
  }

  // Seasons (if month not explicitly set) — only standalone words, never inside place names
  if (!res.monthStart) {
    const season = (ch: string) => new RegExp(`${SEASON_BEFORE}${ch}${SEASON_AFTER}`);
    if (season('春').test(rest)) {
      res.monthStart = 3;
      res.monthEnd = 5;
      res.chips.push('春 (3〜5月)');
      rest = rest.replace(season('春'), ' ');
    } else if (season('夏').test(rest)) {
      res.monthStart = 6;
      res.monthEnd = 8;
      res.chips.push('夏 (6〜8月)');
      rest = rest.replace(season('夏'), ' ');
    } else if (season('秋').test(rest)) {
      res.monthStart = 9;
      res.monthEnd = 11;
      res.chips.push('秋 (9〜11月)');
      rest = rest.replace(season('秋'), ' ');
    } else if (season('冬').test(rest)) {
      res.monthStart = 12;
      res.monthEnd = 2;
      res.chips.push('冬 (12〜2月)');
      rest = rest.replace(season('冬'), ' ');
    }
  }

  // 2. File format
  if (/(?<![A-Za-z0-9_.])(raw|raf)\b/i.test(rest)) {
    res.extFilter = 'RAW';
    res.chips.push('RAW');
    rest = rest.replace(/(?<![A-Za-z0-9_.])(raw|raf)\b/gi, ' ');
  } else if (/(?<![A-Za-z0-9_.])(jpg|jpeg)\b/i.test(rest)) {
    res.extFilter = 'JPG';
    res.chips.push('JPG');
    rest = rest.replace(/(?<![A-Za-z0-9_.])(jpg|jpeg)\b/gi, ' ');
  } else if (/(?<![A-Za-z0-9_.])png\b/i.test(rest)) {
    res.extFilter = 'PNG';
    res.chips.push('PNG');
    rest = rest.replace(/(?<![A-Za-z0-9_.])png\b/gi, ' ');
  }

  // 3. Edited / GPS flags
  if (/編集済(み)?|現像済(み)?/.test(rest)) {
    res.editedOnly = true;
    res.chips.push('編集済み');
    rest = rest.replace(/編集済(み)?|現像済(み)?/g, ' ');
  }
  if (/位置情報|gps/i.test(rest)) {
    res.gpsOnly = true;
    res.chips.push('位置情報あり');
    rest = rest.replace(/位置情報(あり|付き)?|gps/gi, ' ');
  }

  // 4. Aperture: f/2, F1.4 or wider, wide-open (never match the "F" inside filenames like DSCF7770)
  const fMatch = rest.match(
    new RegExp(`${NOT_ALNUM_BEFORE}[fƒ]\\s*\\/?\\s*(\\d{1,2}(?:\\.\\d)?)(?![0-9A-Za-z_])\\s*(以下|未満)?`, 'i')
  );
  if (fMatch) {
    res.maxAperture = Number(fMatch[1]);
    res.chips.push(`ƒ/${res.maxAperture} 以下`);
    rest = rest.replace(fMatch[0], ' ');
  } else if (/開放/.test(rest)) {
    res.maxAperture = 2.8;
    res.chips.push('開放 (ƒ/2.8 以下)');
    rest = rest.replace(/開放/g, ' ');
  }

  // 5. ISO: ISO 1600+ / high ISO
  const isoMatch = rest.match(/iso\s*(\d{2,6})\s*(以上|以下)?/i);
  if (isoMatch) {
    const val = Number(isoMatch[1]);
    if (isoMatch[2] === '以下') {
      res.maxIso = val;
      res.chips.push(`ISO ${val} 以下`);
    } else {
      res.minIso = val;
      res.chips.push(`ISO ${val} 以上`);
    }
    rest = rest.replace(isoMatch[0], ' ');
  } else if (/高\s*iso/i.test(rest)) {
    res.minIso = 1600;
    res.chips.push('高ISO (1600+)');
    rest = rest.replace(/高\s*iso/gi, ' ');
  }

  // 6. Focal length: 50mm+ / telephoto / wide-angle
  const flMatch = rest.match(/(\d{1,3})\s*mm\s*(以上|以下)?/i);
  if (flMatch) {
    const mm = Number(flMatch[1]);
    if (flMatch[2] === '以下') {
      res.maxFocalMm = mm;
      res.chips.push(`${mm}mm 以下`);
    } else {
      res.minFocalMm = mm;
      res.chips.push(`${mm}mm 以上`);
    }
    rest = rest.replace(flMatch[0], ' ');
  } else if (/望遠/.test(rest)) {
    res.minFocalMm = 70;
    res.chips.push('望遠 (70mm+)');
    rest = rest.replace(/望遠/g, ' ');
  } else if (/広角/.test(rest)) {
    res.maxFocalMm = 28;
    res.chips.push('広角 (28mm以下)');
    rest = rest.replace(/広角/g, ' ');
  }

  // 7. Residual tokens for metadata + AI semantic search
  const cleaned = rest
    .replace(NOISE_PHRASES, ' ')
    .replace(/[、,，・/／]+/g, ' ')
    .replace(/(^|\s)の(?=\s|$)/g, ' ')
    .replace(/^\s*の\s*/, '')
    .replace(/\s*の\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) {
    res.textTokens = cleaned
      .split(' ')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    res.semanticQuery = cleaned;
  }

  return res;
}

function parseNumericFromExif(str?: string): number | null {
  if (!str) return null;
  const m = str.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

export function matchesStructuredFilter(photo: PhotoItem, parsed: ParsedNaturalQuery): boolean {
  if (parsed.year !== undefined || parsed.monthStart !== undefined || parsed.day !== undefined) {
    const d = new Date(photo.addedAt || 0);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    const dy = d.getDate();
    if (parsed.year !== undefined && yr !== parsed.year) return false;
    if (parsed.monthStart !== undefined && parsed.monthEnd !== undefined) {
      if (parsed.monthStart <= parsed.monthEnd) {
        if (mo < parsed.monthStart || mo > parsed.monthEnd) return false;
      } else {
        // Winter wrap-around (12..2)
        if (mo < parsed.monthStart && mo > parsed.monthEnd) return false;
      }
    }
    if (parsed.day !== undefined && dy !== parsed.day) return false;
  }

  if (parsed.extFilter) {
    const lower = photo.name.toLowerCase();
    if (parsed.extFilter === 'RAW' && !photo.exif.isRaw && !isRawFilePath(lower)) return false;
    if (parsed.extFilter === 'JPG' && !lower.endsWith('.jpg') && !lower.endsWith('.jpeg')) return false;
    if (parsed.extFilter === 'PNG' && !lower.endsWith('.png')) return false;
    if (parsed.extFilter === 'WEBP' && !lower.endsWith('.webp')) return false;
  }

  if (parsed.editedOnly && !hasNonDefaultEdits(photo.edits)) return false;

  if (
    parsed.gpsOnly &&
    !(
      typeof photo.exif.gpsLat === 'number' &&
      typeof photo.exif.gpsLon === 'number' &&
      (photo.exif.gpsLat !== 0 || photo.exif.gpsLon !== 0)
    )
  ) {
    return false;
  }

  if (parsed.maxAperture !== undefined) {
    const f = parseNumericFromExif(photo.exif.aperture);
    if (f === null || f > parsed.maxAperture + 0.05) return false;
  }

  if (parsed.minIso !== undefined) {
    if (!photo.exif.iso || photo.exif.iso < parsed.minIso) return false;
  }
  if (parsed.maxIso !== undefined) {
    if (!photo.exif.iso || photo.exif.iso > parsed.maxIso) return false;
  }

  if (parsed.minFocalMm !== undefined || parsed.maxFocalMm !== undefined) {
    const mm = parseNumericFromExif(photo.exif.focalLength);
    if (mm === null) return false;
    if (parsed.minFocalMm !== undefined && mm < parsed.minFocalMm) return false;
    if (parsed.maxFocalMm !== undefined && mm > parsed.maxFocalMm) return false;
  }

  return true;
}

export function matchesMetadataTokens(photo: PhotoItem, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const rawLoc =
    photo.exif.locationName ||
    getCachedLocationName(photo.exif.gpsLat, photo.exif.gpsLon) ||
    '';
  const loc = rawLoc ? normalizeLocationName(rawLoc, photo.exif.gpsLat, photo.exif.gpsLon) : '';
  const haystack = [
    photo.name,
    photo.folderName ?? '',
    photo.exif.make ?? '',
    photo.exif.model ?? '',
    photo.exif.lensModel ?? '',
    photo.exif.filmSimulationTag ?? '',
    loc,
  ]
    .join(' ')
    .toLowerCase();

  for (const tok of tokens) {
    if (!haystack.includes(tok.toLowerCase())) return false;
  }
  return true;
}
