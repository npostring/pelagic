// Persistent edited preview thumbnail cache.
// Captures 420px JPEG previews of non-destructively edited photos (rotation, crop, color, film sim, LUT)
// in memory + IndexedDB so Catalog grid, Filmstrip, and Map pins all display the exact post-edit look!

import { WebGLProcessor } from '../engine/WebGLProcessor';
import type { EditParams } from '../types/photo';
import { parseCubeLut } from './cubeLutParser';
import { hasNonDefaultEdits } from './storage';

export interface EditedThumbEntry {
  blobUrl: string;
  aspect: number;
  sig: string;
}

const DB_NAME = 'pelagic_edited_thumbs_v1';
const STORE_NAME = 'thumbs';
const MAX_SIDE = 420;

const cache = new Map<string, EditedThumbEntry>();
const listeners = new Map<string, Set<() => void>>();
const globalListeners = new Set<() => void>();
const inFlightSig = new Map<string, string>();
let activeEditingKey: string | null = null;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let hydrated = false;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function notifyKey(key: string): void {
  const set = listeners.get(key);
  if (set) {
    for (const fn of set) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }
  for (const fn of globalListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function subscribeEditedThumb(key: string, cb: () => void): () => void {
  if (!key) return () => {};
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(cb);
  return () => {
    set?.delete(cb);
    if (set && set.size === 0) listeners.delete(key);
  };
}

export function subscribeAllEditedThumbs(cb: () => void): () => void {
  globalListeners.add(cb);
  return () => {
    globalListeners.delete(cb);
  };
}

export function computeEditsSignature(edits: EditParams): string {
  // Compact deterministic key (summarize large inline LUT text by length + prefix)
  const lite = {
    ...edits,
    lutCubeText: edits.lutCubeText ? `${edits.lutCubeText.length}:${edits.lutCubeText.slice(0, 32)}` : null,
  };
  return JSON.stringify(lite);
}

export function getEditedThumb(key: string, expectedSig?: string): EditedThumbEntry | null {
  if (!key) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  if (expectedSig && hit.sig !== expectedSig) return null;
  return hit;
}

/**
 * Returns the most recently cached edited thumbnail for a photo regardless of edits signature.
 * Prevents filmstrip/catalog flicker back to the unrotated original while a slider drag is debouncing.
 */
export function getLatestEditedThumb(key: string): EditedThumbEntry | null {
  if (!key) return null;
  return cache.get(key) ?? null;
}

async function persistEntry(key: string, sig: string, aspect: number, blob: Blob): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ key, sig, aspect, blob });
  } catch {
    // ignore quota errors
  }
}

async function deletePersistedEntry(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
  } catch {
    // ignore
  }
}

function storeEntry(key: string, sig: string, aspect: number, blob: Blob): void {
  const prev = cache.get(key);
  const blobUrl = URL.createObjectURL(blob);
  cache.set(key, { blobUrl, aspect, sig });
  if (prev?.blobUrl) {
    window.setTimeout(() => URL.revokeObjectURL(prev.blobUrl), 2500);
  }
  notifyKey(key);
  void persistEntry(key, sig, aspect, blob);
}

export function clearEditedThumb(key: string): void {
  if (!key) return;
  inFlightSig.delete(key);
  const prev = cache.get(key);
  if (prev) {
    cache.delete(key);
    window.setTimeout(() => URL.revokeObjectURL(prev.blobUrl), 2500);
    notifyKey(key);
  }
  void deletePersistedEntry(key);
}

export async function hydrateEditedThumbs(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = req.result as Array<{
          key?: string;
          sig?: string;
          aspect?: number;
          blob?: Blob;
        }>;
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (!r?.key || !r.sig || !(r.blob instanceof Blob)) continue;
            if (!cache.has(r.key)) {
              const blobUrl = URL.createObjectURL(r.blob);
              cache.set(r.key, {
                blobUrl,
                aspect: typeof r.aspect === 'number' && r.aspect > 0 ? r.aspect : 1.5,
                sig: r.sig,
              });
              notifyKey(r.key);
            }
          }
        }
        resolve();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Fast 0-GPU-context snapshot directly from the active Edit canvas (< 2ms)
export function captureEditedThumbFromCanvas(
  key: string,
  edits: EditParams,
  sourceCanvas: HTMLCanvasElement
): void {
  if (!key) return;
  if (!hasNonDefaultEdits(edits)) {
    clearEditedThumb(key);
    return;
  }
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  if (srcW < 8 || srcH < 8) return;

  const sig = computeEditsSignature(edits);
  const aspect = srcW / srcH;
  const scale = Math.min(1, MAX_SIDE / Math.max(srcW, srcH));
  const outW = Math.max(16, Math.round(srcW * scale));
  const outH = Math.max(16, Math.round(srcH * scale));

  const off = document.createElement('canvas');
  off.width = outW;
  off.height = outH;
  const ctx = off.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(sourceCanvas, 0, 0, outW, outH);
  off.toBlob(
    (blob) => {
      if (blob) storeEntry(key, sig, aspect, blob);
    },
    'image/jpeg',
    0.84
  );
}

// Background offscreen WebGL2 renderer for batch-pasted / uncached edited photos
interface RenderJob {
  key: string;
  baseThumbUrl: string;
  edits: EditParams;
  sig: string;
}

const jobQueue: RenderJob[] = [];
let processing = false;
let sharedCanvas: HTMLCanvasElement | null = null;
let sharedProc: WebGLProcessor | null = null;
let idleDisposeTimer: number | null = null;

function scheduleIdleDispose(): void {
  if (idleDisposeTimer !== null) window.clearTimeout(idleDisposeTimer);
  idleDisposeTimer = window.setTimeout(() => {
    idleDisposeTimer = null;
    if (!processing && sharedProc) {
      sharedProc.dispose();
      sharedProc = null;
      sharedCanvas = null;
    }
  }, 8000);
}

function getSharedProcessor(): { canvas: HTMLCanvasElement; proc: WebGLProcessor } | null {
  if (sharedProc && sharedCanvas) return { canvas: sharedCanvas, proc: sharedProc };
  try {
    sharedCanvas = document.createElement('canvas');
    sharedCanvas.width = MAX_SIDE;
    sharedCanvas.height = MAX_SIDE;
    sharedProc = new WebGLProcessor(sharedCanvas);
    return { canvas: sharedCanvas, proc: sharedProc };
  } catch {
    return null;
  }
}

async function processQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  if (idleDisposeTimer !== null) {
    window.clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
  try {
    while (jobQueue.length > 0) {
      const job = jobQueue.shift()!;
      if (cache.get(job.key)?.sig === job.sig) {
        inFlightSig.delete(job.key);
        continue;
      }
      const pair = getSharedProcessor();
      if (!pair) {
        inFlightSig.delete(job.key);
        break;
      }
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('thumb load failed'));
          img.src = job.baseThumbUrl;
        });
        pair.proc.setImage(img, MAX_SIDE);
        if (job.edits.lutCubeText) {
          try {
            pair.proc.setCubeLut(parseCubeLut(job.edits.lutCubeText), false);
          } catch {
            pair.proc.setCubeLut(null, false);
          }
        } else {
          pair.proc.setCubeLut(null, false);
        }
        pair.proc.render(job.edits, { outputWidth: MAX_SIDE, outputHeight: MAX_SIDE });
        const aspect = pair.canvas.width / Math.max(1, pair.canvas.height);
        const blob = await new Promise<Blob | null>((resolve) =>
          pair.canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84)
        );
        if (blob && job.key !== activeEditingKey) {
          storeEntry(job.key, job.sig, aspect, blob);
        }
      } catch {
        // skip single failed thumb
      } finally {
        if (inFlightSig.get(job.key) === job.sig) {
          inFlightSig.delete(job.key);
        }
      }
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
  } finally {
    processing = false;
    scheduleIdleDispose();
  }
}

/**
 * Marks the photo currently open in Single Edit View so hidden background views (Catalog / Map)
 * never render edits onto the camera-embedded JPEG thumbnail and overwrite the live RAW canvas capture.
 */
export function setActiveEditingPhotoKey(key: string | null): void {
  activeEditingKey = key;
  if (!key) return;
  inFlightSig.delete(key);
  for (let i = jobQueue.length - 1; i >= 0; i--) {
    if (jobQueue[i].key === key) jobQueue.splice(i, 1);
  }
}

export function requestEditedThumb(
  key: string,
  baseThumbUrl: string,
  edits: EditParams
): void {
  if (!key || !baseThumbUrl) return;
  if (key === activeEditingKey) return;
  if (!hasNonDefaultEdits(edits)) {
    clearEditedThumb(key);
    return;
  }
  const sig = computeEditsSignature(edits);
  if (cache.get(key)?.sig === sig) return;
  if (inFlightSig.get(key) === sig) return;

  inFlightSig.set(key, sig);
  // Replace any older queued job for this key
  const existingIdx = jobQueue.findIndex((j) => j.key === key);
  if (existingIdx >= 0) jobQueue.splice(existingIdx, 1);
  jobQueue.push({ key, baseThumbUrl, edits: structuredClone(edits), sig });
  void processQueue();
}
