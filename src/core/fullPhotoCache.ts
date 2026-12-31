// LRU cache & polite prefetcher for full-resolution (/photo?p=...) HTMLImageElements.
// Pre-fetches and pre-decodes images on catalog hover / selection and for adjacent photos
// in single-view so switching or opening photos feels instant (0ms).

interface FullPhotoEntry {
  img: HTMLImageElement;
  blobUrl?: string;
}

const MAX_FULL_CACHE = 8;
const cache = new Map<string, FullPhotoEntry>();
const inFlight = new Map<string, Promise<HTMLImageElement>>();

function touchLru(url: string, entry: FullPhotoEntry): void {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_FULL_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest?.blobUrl) {
      URL.revokeObjectURL(oldest.blobUrl);
    }
  }
}

async function fetchAndDecodeFull(url: string): Promise<HTMLImageElement> {
  let blobUrl: string | undefined;
  let imgSrc = url;

  if (url.startsWith('https://pelagic.app/')) {
    const res = await fetch(url, { cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    if (!blob || blob.size === 0) throw new Error('Empty full photo blob');
    blobUrl = URL.createObjectURL(blob);
    imgSrc = blobUrl;
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Full photo decode error'));
      img.src = imgSrc;
    });
  } catch (err) {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    throw err;
  }

  if (typeof img.decode === 'function') {
    try {
      await img.decode();
    } catch {
      // ignore decode() hint errors when onload already succeeded
    }
  }

  touchLru(url, { img, blobUrl });
  return img;
}

export function getCachedFullPhoto(url: string): HTMLImageElement | null {
  const hit = cache.get(url);
  if (!hit) return null;
  touchLru(url, hit);
  return hit.img;
}

export function loadFullPhoto(url: string): Promise<HTMLImageElement> {
  const hit = getCachedFullPhoto(url);
  if (hit) return Promise.resolve(hit);
  const existing = inFlight.get(url);
  if (existing) return existing;

  const promise = fetchAndDecodeFull(url).finally(() => {
    inFlight.delete(url);
  });
  inFlight.set(url, promise);
  return promise;
}
