// Cached online reverse geocoder (OpenStreetMap Nominatim) with polite rate limiting.
// Rounds coordinates to ~1.1km grid cells (0.01 deg) so hundreds of photos from the same
// city/trip share a single API call and persist across sessions in localStorage + SQLite.
// Supports both Japanese ('ja') and English ('en') place names keyed by language.

import { getResolvedLanguage, type ResolvedLanguage } from './i18n';

const GEO_STORAGE_KEY = 'pelagic_geo_cache_v1';
const MAX_CACHE_KEYS = 4000;
const REQUEST_INTERVAL_MS = 1150;

const geoCache = new Map<string, string>();
const failedKeys = new Set<string>();
const queuedKeys = new Set<string>();
const persistedFilePaths = new Set<string>();
const pendingQueue: Array<{
  key: string;
  lang: ResolvedLanguage;
  lat: number;
  lon: number;
  filePaths: Set<string>;
}> = [];
const listeners = new Set<() => void>();
let workerRunning = false;

const TOKYO_23_WARDS = new Set([
  '千代田区', '中央区', '港区', '新宿区', '文京区', '台東区', '墨田区', '江東区',
  '品川区', '目黒区', '大田区', '世田谷区', '渋谷区', '中野区', '杉並区', '豊島区',
  '北区', '荒川区', '板橋区', '練馬区', '足立区', '葛飾区', '江戸川区',
]);

export function normalizeLocationName(name: string, lat?: number, lon?: number): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (TOKYO_23_WARDS.has(trimmed)) {
    const hasCoords =
      typeof lat === 'number' &&
      typeof lon === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      (lat !== 0 || lon !== 0);
    if (!hasCoords || (lat >= 35.45 && lat <= 35.95 && lon >= 139.45 && lon <= 140.05)) {
      return `東京都${trimmed}`;
    }
  }
  return trimmed;
}

function loadCacheFromStorage(): void {
  try {
    const raw = localStorage.getItem(GEO_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) {
        if (k.startsWith('ja:') || k.startsWith('en:')) {
          const coords = k.slice(3);
          const [latStr, lonStr] = coords.split(',');
          geoCache.set(
            k,
            k.startsWith('ja:') ? normalizeLocationName(v, Number(latStr), Number(lonStr)) : v.trim()
          );
        } else {
          // Legacy unprefixed keys were fetched in Japanese
          const [latStr, lonStr] = k.split(',');
          geoCache.set(`ja:${k}`, normalizeLocationName(v, Number(latStr), Number(lonStr)));
        }
      }
    }
  } catch {
    // ignore corrupted storage
  }
}

function saveCacheToStorage(): void {
  try {
    while (geoCache.size > MAX_CACHE_KEYS) {
      const oldest = geoCache.keys().next().value;
      if (oldest === undefined) break;
      geoCache.delete(oldest);
    }
    const obj: Record<string, string> = {};
    for (const [k, v] of geoCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(GEO_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota errors
  }
}

loadCacheFromStorage();

export function geoGridKey(lat: number, lon: number, lang?: ResolvedLanguage): string {
  const l = lang ?? getResolvedLanguage();
  return `${l}:${lat.toFixed(2)},${lon.toFixed(2)}`;
}

export function getCachedLocationName(
  lat?: number,
  lon?: number,
  lang?: ResolvedLanguage
): string | null {
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  const l = lang ?? getResolvedLanguage();
  const cached = geoCache.get(geoGridKey(lat, lon, l));
  if (!cached) return null;
  return l === 'ja' ? normalizeLocationName(cached, lat, lon) : cached;
}

export function seedLocationCache(
  lat: number,
  lon: number,
  locationName: string,
  filePath?: string
): void {
  const normalized = normalizeLocationName(locationName, lat, lon);
  if (!normalized) return;
  if (filePath) persistedFilePaths.add(filePath);
  const hasJapanese = /[\u3040-\u30ff\u4e00-\u9fff]/.test(normalized);
  const lang: ResolvedLanguage = hasJapanese ? 'ja' : 'en';
  const key = geoGridKey(lat, lon, lang);
  const existing = geoCache.get(key);
  if (!existing || existing !== normalized) {
    geoCache.set(key, normalized);
  }
}

export function subscribeGeoUpdates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyAll(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function formatNominatimAddress(
  data: {
    address?: Record<string, string | undefined>;
    name?: string;
    display_name?: string;
  },
  lang: ResolvedLanguage
): string {
  const a = data.address;
  if (!a) return data.name?.trim() || '';
  const countryCode = (a.country_code || '').toLowerCase();
  let state = a.province || a.state || '';
  const city = a.city || a.ward || a.town || a.village || a.municipality || a.county || '';

  if (lang === 'ja') {
    if (countryCode === 'jp') {
      if (!state) {
        if (
          a['ISO3166-2-lvl4'] === 'JP-13' ||
          (data.display_name && data.display_name.includes('東京都'))
        ) {
          state = '東京都';
        } else if (data.display_name) {
          const m = data.display_name.match(/(北海道|東京都|京都府|大阪府|[^\s,、]+?県)/);
          if (m) state = m[1];
        }
      }
      if (state && city && city !== state) return `${state}${city}`;
      return normalizeLocationName(state || city || a.country || '');
    }
    if (city && a.country) return `${city}, ${a.country}`;
    return city || state || a.country || '';
  }

  // English formatting
  if (countryCode === 'jp') {
    if (!state && a['ISO3166-2-lvl4'] === 'JP-13') state = 'Tokyo';
    if (city && state && city.toLowerCase() !== state.toLowerCase()) {
      return `${city}, ${state}`;
    }
    return state || city || a.country || '';
  }
  if (city && a.country) return `${city}, ${a.country}`;
  if (state && a.country) return `${state}, ${a.country}`;
  return city || state || a.country || '';
}

async function runQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      if (!item) break;
      queuedKeys.delete(item.key);
      if (geoCache.has(item.key) || failedKeys.has(item.key)) continue;

      try {
        const url =
          `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${item.lat.toFixed(4)}` +
          `&lon=${item.lon.toFixed(4)}&zoom=10&accept-language=${item.lang}`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          address?: Record<string, string | undefined>;
          name?: string;
          display_name?: string;
        };
        const formatted = formatNominatimAddress(json, item.lang);
        if (formatted) {
          geoCache.set(item.key, formatted);
          saveCacheToStorage();
          if (item.lang === 'ja') {
            for (const fp of item.filePaths) {
              if (!persistedFilePaths.has(fp)) {
                persistedFilePaths.add(fp);
                void window.pelagicApi?.savePhotoLocation?.(fp, formatted);
              }
            }
          }
          notifyAll();
        } else {
          failedKeys.add(item.key);
        }
      } catch {
        failedKeys.add(item.key);
      }

      if (pendingQueue.length > 0) {
        await new Promise((r) => window.setTimeout(r, REQUEST_INTERVAL_MS));
      }
    }
  } finally {
    workerRunning = false;
  }
}

export function requestLocationName(lat?: number, lon?: number, filePath?: string): void {
  if (typeof lat !== 'number' || typeof lon !== 'number') return;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return;
  const lang = getResolvedLanguage();
  const key = geoGridKey(lat, lon, lang);
  const cached = geoCache.get(key);
  if (cached) {
    if (lang === 'ja' && filePath && !persistedFilePaths.has(filePath)) {
      persistedFilePaths.add(filePath);
      void window.pelagicApi?.savePhotoLocation?.(filePath, cached);
    }
    return;
  }
  if (failedKeys.has(key)) return;
  if (queuedKeys.has(key)) {
    if (filePath) {
      const existing = pendingQueue.find((q) => q.key === key);
      existing?.filePaths.add(filePath);
    }
    return;
  }
  queuedKeys.add(key);
  const filePaths = new Set<string>();
  if (filePath) filePaths.add(filePath);
  pendingQueue.push({ key, lang, lat, lon, filePaths });
  void runQueue();
}
