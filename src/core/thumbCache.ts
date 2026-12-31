// Persistent in-memory thumbnail cache & strict viewport-ordered loader.
// Keeps decoded Blob URLs & natural aspect ratios in memory so scrolling or
// switching views never loses loaded thumbnails or flashes placeholders.

export interface CachedThumb {
  blobUrl: string;
  width: number;
  height: number;
  aspect: number;
}

const MAX_CACHE_ENTRIES = 4000;
const MAX_CONCURRENT = 6;
const MAX_RETRIES = 2;

const cache = new Map<string, CachedThumb>();
const failedSet = new Set<string>();
const inFlight = new Set<string>();
const inFlightStartedAt = new Map<string, number>();
const stagedReady = new Map<string, CachedThumb>();
const listeners = new Map<string, Set<() => void>>();
const aspectListeners = new Set<() => void>();

// Exact display order of the active Catalog viewport (top-to-bottom, left-to-right)
let displayOrder: string[] = [];
// Ordered queue of URLs currently desired by the active Catalog viewport
let pendingQueue: string[] = [];
let aspectNotifyTimer: number | null = null;
let stallFlushTimer: number | null = null;

const MAX_REORDER_WAIT_MS = 220;

function notifyUrl(url: string): void {
  const subs = listeners.get(url);
  if (!subs) return;
  for (const fn of subs) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

function scheduleAspectNotify(): void {
  if (aspectNotifyTimer !== null) return;
  aspectNotifyTimer = window.setTimeout(() => {
    aspectNotifyTimer = null;
    for (const fn of aspectListeners) {
      try {
        fn();
      } catch {
        // ignore subscriber errors
      }
    }
  }, 80);
}

function touchLru(url: string, entry: CachedThumb): void {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest && oldest.blobUrl.startsWith('blob:') && oldest.blobUrl !== oldestKey) {
      URL.revokeObjectURL(oldest.blobUrl);
    }
  }
}

function measureImage(srcUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      } else {
        reject(new Error('Empty image dimensions'));
      }
    };
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = srcUrl;
  });
}

async function fetchWithRetry(url: string): Promise<{ blobUrl: string; width: number; height: number }> {
  // Non-native URLs (blob:, data:, etc.) don't need fetch -> blob conversion
  if (!url.startsWith('https://pelagic.app/')) {
    const dims = await measureImage(url);
    return { blobUrl: url, width: dims.width, height: dims.height };
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error('Empty blob');
      const blobUrl = URL.createObjectURL(blob);
      try {
        const dims = await measureImage(blobUrl);
        return { blobUrl, width: dims.width, height: dims.height };
      } catch (decodeErr) {
        URL.revokeObjectURL(blobUrl);
        throw decodeErr;
      }
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => window.setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }
  throw lastErr ?? new Error('Thumbnail load failed');
}

function commitEntry(url: string, entry: CachedThumb): void {
  touchLru(url, entry);
  failedSet.delete(url);
  notifyUrl(url);
  scheduleAspectNotify();
}

function flushOrderedReady(): void {
  if (stallFlushTimer !== null) {
    window.clearTimeout(stallFlushTimer);
    stallFlushTimer = null;
  }
  if (stagedReady.size === 0) return;

  const now = performance.now();
  const orderSet = new Set(displayOrder);
  let nextWakeDelay: number | null = null;

  for (let i = 0; i < displayOrder.length; i++) {
    const url = displayOrder[i];
    if (cache.has(url) || failedSet.has(url)) continue;

    const ready = stagedReady.get(url);
    if (ready) {
      stagedReady.delete(url);
      commitEntry(url, ready);
      continue;
    }

    if (inFlight.has(url)) {
      const started = inFlightStartedAt.get(url) ?? now;
      const elapsed = now - started;
      if (elapsed < MAX_REORDER_WAIT_MS) {
        // Hold subsequent ready tiles briefly so thumbnails reveal strictly left-to-right, top-to-bottom
        nextWakeDelay = Math.max(20, MAX_REORDER_WAIT_MS - elapsed);
        break;
      }
      // This tile is unusually slow (e.g. cold NAS read); skip past it so the rest of the grid never stalls
      continue;
    }
    // Not in-flight yet (still in pendingQueue): wait for earlier items to start/finish
    break;
  }

  // Commit any staged tiles that scrolled out of the current viewport so they're cached for return
  for (const [url, entry] of Array.from(stagedReady.entries())) {
    if (!orderSet.has(url)) {
      stagedReady.delete(url);
      commitEntry(url, entry);
    }
  }

  if (stagedReady.size > 0 && nextWakeDelay !== null) {
    stallFlushTimer = window.setTimeout(() => {
      stallFlushTimer = null;
      flushOrderedReady();
    }, nextWakeDelay);
  }
}

function pumpQueue(): void {
  while (inFlight.size < MAX_CONCURRENT && pendingQueue.length > 0) {
    const nextUrl = pendingQueue.shift();
    if (!nextUrl) break;
    if (
      cache.has(nextUrl) ||
      stagedReady.has(nextUrl) ||
      failedSet.has(nextUrl) ||
      inFlight.has(nextUrl)
    ) {
      continue;
    }

    inFlight.add(nextUrl);
    inFlightStartedAt.set(nextUrl, performance.now());
    void fetchWithRetry(nextUrl)
      .then(({ blobUrl, width, height }) => {
        const aspect = Math.min(2.4, Math.max(0.45, width / height));
        stagedReady.set(nextUrl, { blobUrl, width, height, aspect });
      })
      .catch(() => {
        failedSet.add(nextUrl);
        notifyUrl(nextUrl);
      })
      .finally(() => {
        inFlight.delete(nextUrl);
        inFlightStartedAt.delete(nextUrl);
        flushOrderedReady();
        pumpQueue();
      });
  }
}

export function getCachedThumb(url: string): CachedThumb | null {
  const entry = cache.get(url);
  if (!entry) return null;
  // Refresh LRU order on read
  cache.delete(url);
  cache.set(url, entry);
  return entry;
}

export function getCachedAspect(url: string): number | null {
  return cache.get(url)?.aspect ?? null;
}

export function isThumbFailed(url: string): boolean {
  return failedSet.has(url);
}

export function subscribeThumb(url: string, listener: () => void): () => void {
  let set = listeners.get(url);
  if (!set) {
    set = new Set();
    listeners.set(url, set);
  }
  set.add(listener);
  return () => {
    const cur = listeners.get(url);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) listeners.delete(url);
  };
}

export function subscribeAspectUpdates(listener: () => void): () => void {
  aspectListeners.add(listener);
  return () => {
    aspectListeners.delete(listener);
  };
}

/**
 * Replace the pending thumbnail load queue with the exact display-ordered URLs
 * currently visible in the viewport (top-to-bottom, left-to-right).
 * Already-cached URLs are skipped immediately; in-flight fetches finish and populate cache.
 */
export function setVisibleThumbQueue(orderedUrls: string[]): void {
  const seen = new Set<string>();
  const order: string[] = [];
  const next: string[] = [];
  for (let i = 0; i < orderedUrls.length; i++) {
    const url = orderedUrls[i];
    if (!url || seen.has(url)) continue;
    seen.add(url);
    order.push(url);
    if (cache.has(url) || stagedReady.has(url) || failedSet.has(url) || inFlight.has(url)) {
      continue;
    }
    next.push(url);
  }
  displayOrder = order;
  pendingQueue = next;
  flushOrderedReady();
  pumpQueue();
}

export function retryFailedThumb(url: string): void {
  if (!failedSet.has(url)) return;
  failedSet.delete(url);
  if (!cache.has(url) && !inFlight.has(url)) {
    pendingQueue.unshift(url);
    notifyUrl(url);
    pumpQueue();
  }
}
