import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Loader2, LocateFixed, MapPin, Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { PhotoItem } from '../types/photo';
import {
  computeEditsSignature,
  getEditedThumb,
  getLatestEditedThumb,
  requestEditedThumb,
  subscribeEditedThumb,
} from '../core/editedThumbCache';
import { hasNonDefaultEdits } from '../core/storage';
import { useI18n } from '../core/i18n';
import { getCachedThumb, isThumbFailed, setVisibleThumbQueue, subscribeThumb } from '../core/thumbCache';
import {
  getCachedLocationName,
  normalizeLocationName,
  requestLocationName,
  subscribeGeoUpdates,
} from '../core/geocoder';

interface PhotoMapViewProps {
  photos: PhotoItem[];
  totalGeoCount?: number;
  hasActiveSubFilter?: boolean;
  onClearExtFilter?: () => void;
  selectedPhotoId: string | null;
  isHidden?: boolean;
  onSelectPhoto: (id: string) => void;
  onOpenEdit: (id: string, sourceRect?: DOMRect, naturalAspect?: number) => void;
  onDrawerPhotoIdsChange?: (ids: string[] | null) => void;
}

const TILE_SIZE = 256;
// Keep min zoom at 4 (Japan + East Asia overview) so wheeling out never shrinks to a tiny world-wrap map
const MIN_ZOOM = 4;
const MAX_ZOOM = 18;
const DRAWER_ITEM_PITCH = 190; // 180px tile + 10px gap

type MapStyle = 'standard' | 'satellite';

interface ViewState {
  lat: number;
  lon: number;
  zoom: number;
}

interface ActiveDrawer {
  anchorLat: number;
  anchorLon: number;
  photoIds: string[];
  fallbackLocation: string;
}

const MAP_VIEW_STORAGE_KEY = 'pelagic_map_view_v1';

interface SavedMapView extends ViewState {
  mapStyle?: MapStyle;
}

function loadSavedMapView(): SavedMapView | null {
  try {
    const raw = localStorage.getItem(MAP_VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedMapView>;
    if (
      typeof parsed?.lat === 'number' &&
      typeof parsed?.lon === 'number' &&
      typeof parsed?.zoom === 'number' &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lon) &&
      Number.isFinite(parsed.zoom)
    ) {
      return {
        lat: clampLat(parsed.lat),
        lon: ((parsed.lon + 540) % 360) - 180,
        zoom: clampZoom(parsed.zoom),
        mapStyle: parsed.mapStyle === 'satellite' ? 'satellite' : 'standard',
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveMapView(v: ViewState, style: MapStyle): void {
  try {
    localStorage.setItem(
      MAP_VIEW_STORAGE_KEY,
      JSON.stringify({
        lat: clampLat(v.lat),
        lon: ((v.lon + 540) % 360) - 180,
        zoom: clampZoom(v.zoom),
        mapStyle: style,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function clampLat(lat: number): number {
  return Math.max(-85.0511, Math.min(85.0511, lat));
}

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
}

function latLonToWorldPx(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const rad = (clampLat(lat) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale;
  return { x, y };
}

function worldPxToLatLon(x: number, y: number, zoom: number): { lat: number; lon: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const lon = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat: clampLat(lat), lon: ((lon + 540) % 360) - 180 };
}

function buildTileUrl(mapStyle: MapStyle, intZoom: number, wrapX: number, ty: number): string {
  if (mapStyle === 'satellite') {
    // GSI Japan Seamless Satellite Imagery (CC-BY 4.0, AWS CDN)
    return `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${intZoom}/${wrapX}/${ty}.jpg`;
  }
  // GSI Japan Standard Map (CC-BY 4.0, AWS CDN — ultra-fast across all zoom levels z4..z18)
  return `https://cyberjapandata.gsi.go.jp/xyz/std/${intZoom}/${wrapX}/${ty}.png`;
}

function buildFallbackTileUrl(intZoom: number, wrapX: number, ty: number): string {
  // OpenStreetMap DE worldwide fallback for high-zoom overseas tiles outside Japan (ODbL 1.0)
  return `https://tile.openstreetmap.de/${intZoom}/${wrapX}/${ty}.png`;
}

function computeTileLayer(
  mapStyle: MapStyle,
  intZoom: number,
  displayZoom: number,
  centerWorld: { x: number; y: number },
  size: { w: number; h: number }
) {
  const zScale = Math.pow(2, displayZoom - intZoom);
  const scaledTile = TILE_SIZE * zScale;
  const maxTileIdx = Math.pow(2, intZoom);
  const leftWorld = centerWorld.x - size.w / 2;
  const topWorld = centerWorld.y - size.h / 2;
  const startX = Math.floor(leftWorld / scaledTile) - 1;
  const endX = Math.ceil((leftWorld + size.w) / scaledTile) + 1;
  const startY = Math.max(0, Math.floor(topWorld / scaledTile) - 1);
  const endY = Math.min(maxTileIdx - 1, Math.ceil((topWorld + size.h) / scaledTile) + 1);
  const out: Array<{
    key: string;
    url: string;
    fallbackUrl: string;
    left: number;
    top: number;
    size: number;
  }> = [];
  for (let ty = startY; ty <= endY; ty++) {
    for (let tx = startX; tx <= endX; tx++) {
      const wrapX = ((tx % maxTileIdx) + maxTileIdx) % maxTileIdx;
      out.push({
        key: `${mapStyle}-${intZoom}-${tx}-${ty}`,
        url: buildTileUrl(mapStyle, intZoom, wrapX, ty),
        fallbackUrl: buildFallbackTileUrl(intZoom, wrapX, ty),
        left: tx * scaledTile - leftWorld,
        top: ty * scaledTile - topWorld,
        size: scaledTile + 0.75,
      });
    }
  }
  return out;
}

const MapThumbImg: React.FC<{
  photo: PhotoItem;
  className?: string;
  markPhotoId?: boolean;
}> = ({ photo, className = 'w-full h-full object-cover', markPhotoId = false }) => {
  const src = photo.thumbnailUrl;
  const photoKey = photo.filePath || photo.id;
  const isEdited = hasNonDefaultEdits(photo.edits);
  const editsSig = useMemo(
    () => (isEdited ? computeEditsSignature(photo.edits) : ''),
    [isEdited, photo.edits]
  );
  const subscribe = useCallback((cb: () => void) => subscribeThumb(src, cb), [src]);
  const subscribeEdited = useCallback(
    (cb: () => void) => subscribeEditedThumb(photoKey, cb),
    [photoKey]
  );
  const cached = useSyncExternalStore(
    subscribe,
    () => getCachedThumb(src),
    () => null
  );
  const editedThumb = useSyncExternalStore(
    subscribeEdited,
    () => (isEdited ? getEditedThumb(photoKey, editsSig) : null),
    () => null
  );
  const latestEditedThumb = useSyncExternalStore(
    subscribeEdited,
    () => (isEdited ? getLatestEditedThumb(photoKey) : null),
    () => null
  );

  useEffect(() => {
    if (!isEdited || !cached || editedThumb) return;
    requestEditedThumb(photoKey, cached.blobUrl, photo.edits);
  }, [isEdited, cached, editedThumb, photoKey, photo.edits]);

  const displayUrl = editedThumb?.blobUrl || latestEditedThumb?.blobUrl || cached?.blobUrl || null;
  if (!displayUrl) {
    if (isThumbFailed(src)) {
      return <div className="w-full h-full bg-[#162133]" />;
    }
    return (
      <div className="w-full h-full bg-[#141e2e] flex items-center justify-center">
        <Loader2 className="w-3.5 h-3.5 text-slate-500 animate-spin" />
      </div>
    );
  }
  return (
    <img
      data-photo-id={markPhotoId ? photo.id : undefined}
      src={displayUrl}
      alt={photo.name}
      draggable={false}
      className={className}
    />
  );
};

interface MapCluster {
  id: string;
  lat: number;
  lon: number;
  screenX: number;
  screenY: number;
  photos: PhotoItem[];
}

export const PhotoMapView: React.FC<PhotoMapViewProps> = ({
  photos,
  selectedPhotoId,
  isHidden = false,
  onSelectPhoto,
  onOpenEdit,
  onDrawerPhotoIdsChange,
}) => {
  const { t, tr, lang } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const drawerScrollRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 900, h: 640 });
  const [geoTick, setGeoTick] = useState(0);

  const geoPhotos = useMemo(
    () =>
      photos.filter(
        (p) =>
          !p.trashed &&
          typeof p.exif.gpsLat === 'number' &&
          typeof p.exif.gpsLon === 'number' &&
          (p.exif.gpsLat !== 0 || p.exif.gpsLon !== 0)
      ),
    [photos]
  );

  const geoPhotoById = useMemo(() => {
    const m = new Map<string, PhotoItem>();
    for (const p of geoPhotos) m.set(p.id, p);
    return m;
  }, [geoPhotos]);

  // Smooth animated camera state (lat, lon, continuous fractional zoom), restored from last session
  const savedInitRef = useRef<SavedMapView | null | undefined>(undefined);
  if (savedInitRef.current === undefined) {
    savedInitRef.current = loadSavedMapView();
  }
  const initialView: ViewState = savedInitRef.current
    ? { lat: savedInitRef.current.lat, lon: savedInitRef.current.lon, zoom: savedInitRef.current.zoom }
    : { lat: 35.4, lon: 138.2, zoom: 6 };
  const initialIntZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(initialView.zoom)));

  const [view, setView] = useState<ViewState>(initialView);
  const viewRef = useRef<ViewState>(view);
  viewRef.current = view;
  const targetRef = useRef<ViewState>(view);
  const animRafRef = useRef<number | null>(null);

  const [mapStyle, setMapStyle] = useState<MapStyle>(savedInitRef.current?.mapStyle ?? 'standard');
  const mapStyleRef = useRef<MapStyle>(mapStyle);
  mapStyleRef.current = mapStyle;
  const [underlayZoom, setUnderlayZoom] = useState<number>(initialIntZoom);
  const prevIntZoomRef = useRef<number>(initialIntZoom);
  const hasAutoFittedRef = useRef(Boolean(savedInitRef.current));

  // Independent bottom drawer state so background loading or panning never closes it!
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer | null>(null);
  const [drawerLimit, setDrawerLimit] = useState<number>(120);
  const [drawerScrollLeft, setDrawerScrollLeft] = useState<number>(0);
  const [dragging, setDragging] = useState(false);

  const stopAnimation = useCallback(() => {
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
  }, []);

  const animateTo = useCallback(
    (nextTarget: ViewState) => {
      targetRef.current = {
        lat: clampLat(nextTarget.lat),
        lon: ((nextTarget.lon + 540) % 360) - 180,
        zoom: clampZoom(nextTarget.zoom),
      };
      if (animRafRef.current !== null) return;

      const step = () => {
        const cur = viewRef.current;
        const tgt = targetRef.current;
        const dz = tgt.zoom - cur.zoom;
        const dLat = tgt.lat - cur.lat;
        const dLon = tgt.lon - cur.lon;
        if (Math.abs(dz) < 0.004 && Math.abs(dLat) < 0.00001 && Math.abs(dLon) < 0.00001) {
          viewRef.current = tgt;
          setView(tgt);
          animRafRef.current = null;
          return;
        }
        const t = 0.28;
        const next: ViewState = {
          lat: cur.lat + dLat * t,
          lon: cur.lon + dLon * t,
          zoom: cur.zoom + dz * t,
        };
        viewRef.current = next;
        setView(next);
        animRafRef.current = requestAnimationFrame(step);
      };
      animRafRef.current = requestAnimationFrame(step);
    },
    []
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveMapView(viewRef.current, mapStyleRef.current);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [view, mapStyle]);

  useEffect(() => {
    return () => {
      stopAnimation();
      saveMapView(targetRef.current, mapStyleRef.current);
    };
  }, [stopAnimation]);

  // Keep previous integer zoom tiles rendered underneath while new zoom tiles fade in
  const intZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(view.zoom)));
  useEffect(() => {
    if (prevIntZoomRef.current !== intZoom) {
      setUnderlayZoom(prevIntZoomRef.current);
      prevIntZoomRef.current = intZoom;
      const timer = window.setTimeout(() => {
        setUnderlayZoom(intZoom);
      }, 420);
      return () => window.clearTimeout(timer);
    }
  }, [intZoom]);

  useEffect(() => {
    setDrawerLimit(120);
    setDrawerScrollLeft(0);
    if (drawerScrollRef.current) drawerScrollRef.current.scrollLeft = 0;
  }, [activeDrawer]);

  useEffect(() => {
    if (!activeDrawer || isHidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveDrawer(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeDrawer, isHidden]);

  useEffect(() => subscribeGeoUpdates(() => setGeoTick((v) => v + 1)), []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setSize({ w: Math.max(300, el.clientWidth), h: Math.max(240, el.clientHeight) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitAllPhotos = useCallback(
    (animate = true) => {
      if (geoPhotos.length === 0) return;
      let minLat = 90,
        maxLat = -90,
        minLon = 180,
        maxLon = -180;
      for (const p of geoPhotos) {
        const la = p.exif.gpsLat!;
        const lo = p.exif.gpsLon!;
        if (la < minLat) minLat = la;
        if (la > maxLat) maxLat = la;
        if (lo < minLon) minLon = lo;
        if (lo > maxLon) maxLon = lo;
      }
      const midLat = (minLat + maxLat) / 2;
      const midLon = (minLon + maxLon) / 2;
      const latSpan = Math.max(0.01, maxLat - minLat);
      const lonSpan = Math.max(0.01, maxLon - minLon);
      let bestZ = 13;
      for (let z = 14; z >= MIN_ZOOM; z--) {
        const p1 = latLonToWorldPx(maxLat, minLon, z);
        const p2 = latLonToWorldPx(minLat, maxLon, z);
        const spanX = Math.abs(p2.x - p1.x);
        const spanY = Math.abs(p2.y - p1.y);
        if (spanX < size.w * 0.72 && spanY < size.h * 0.65) {
          bestZ = z;
          break;
        }
        bestZ = z;
      }
      if (latSpan < 0.015 && lonSpan < 0.015) bestZ = Math.min(bestZ, 13);
      const next = { lat: midLat, lon: midLon, zoom: clampZoom(bestZ) };
      if (animate) {
        animateTo(next);
      } else {
        stopAnimation();
        targetRef.current = next;
        viewRef.current = next;
        setView(next);
      }
    },
    [geoPhotos, size.w, size.h, animateTo, stopAnimation]
  );

  useEffect(() => {
    if (!hasAutoFittedRef.current && geoPhotos.length > 0 && size.w > 300) {
      hasAutoFittedRef.current = true;
      fitAllPhotos(false);
    }
  }, [geoPhotos.length, size.w, fitAllPhotos]);

  const centerWorld = useMemo(
    () => latLonToWorldPx(view.lat, view.lon, view.zoom),
    [view.lat, view.lon, view.zoom]
  );

  // Current crisp tile layer + scaled underlay layer from previous zoom level (eliminates blue flash)
  const tiles = useMemo(
    () => computeTileLayer(mapStyle, intZoom, view.zoom, centerWorld, size),
    [mapStyle, intZoom, view.zoom, centerWorld, size]
  );

  const underlayTiles = useMemo(
    () =>
      underlayZoom !== intZoom
        ? computeTileLayer(mapStyle, underlayZoom, view.zoom, centerWorld, size)
        : [],
    [mapStyle, underlayZoom, intZoom, view.zoom, centerWorld, size]
  );

  // Pre-compute normalized Web Mercator [0..1] coordinates once per geoPhotos array
  // so pan/zoom clustering requires ZERO sin/log/tan calls per frame!
  const projectedGeoPhotos = useMemo(() => {
    const out = new Array<{ photo: PhotoItem; lat: number; lon: number; mx: number; my: number }>(
      geoPhotos.length
    );
    for (let i = 0; i < geoPhotos.length; i++) {
      const photo = geoPhotos[i];
      const lat = clampLat(photo.exif.gpsLat!);
      const lon = photo.exif.gpsLon!;
      const sin = Math.sin((lat * Math.PI) / 180);
      const mx = (lon + 180) / 360;
      const my = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
      out[i] = { photo, lat, lon, mx, my };
    }
    return out;
  }, [geoPhotos]);

  // Stable O(N) spatial-hash clustering: group photos using quantized zoom (0.5 step) so clusters
  // don't jitter mid-zoom, while projecting each cluster's pin smoothly at the exact display zoom!
  const clusterQuantZoom = Math.round(view.zoom * 2) / 2;

  const clusters = useMemo<MapCluster[]>(() => {
    const worldSize = TILE_SIZE * Math.pow(2, view.zoom);
    const qWorldSize = TILE_SIZE * Math.pow(2, clusterQuantZoom);
    const qCenterWorld = latLonToWorldPx(view.lat, view.lon, clusterQuantZoom);
    const qLeft = qCenterWorld.x - size.w / 2;
    const qTop = qCenterWorld.y - size.h / 2;
    const leftWorld = centerWorld.x - size.w / 2;
    const topWorld = centerWorld.y - size.h / 2;
    const minSx = -100;
    const maxSx = size.w + 100;
    const minSy = -100;
    const maxSy = size.h + 100;
    const cellSize = 66;
    const radiusSq = cellSize * cellSize;
    const result: Array<MapCluster & { qx: number; qy: number }> = [];
    const grid = new Map<number, number[]>();

    for (let idx = 0; idx < projectedGeoPhotos.length; idx++) {
      const item = projectedGeoPhotos[idx];
      const sx = item.mx * worldSize - leftWorld;
      if (sx < minSx || sx > maxSx) continue;
      const sy = item.my * worldSize - topWorld;
      if (sy < minSy || sy > maxSy) continue;

      const qx = item.mx * qWorldSize - qLeft;
      const qy = item.my * qWorldSize - qTop;
      const cx = Math.floor(qx / cellSize);
      const cy = Math.floor(qy / cellSize);

      let mergedIdx = -1;
      for (let ox = -1; ox <= 1 && mergedIdx < 0; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const bucket = grid.get(((cx + ox) + 32768) * 65536 + ((cy + oy) + 32768));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const ci = bucket[bi];
            const c = result[ci];
            const dx = c.qx - qx;
            const dy = c.qy - qy;
            if (dx * dx + dy * dy <= radiusSq) {
              mergedIdx = ci;
              break;
            }
          }
          if (mergedIdx >= 0) break;
        }
      }

      if (mergedIdx >= 0) {
        result[mergedIdx].photos.push(item.photo);
      } else {
        const nextIdx = result.length;
        result.push({
          id: item.photo.id,
          lat: item.lat,
          lon: item.lon,
          screenX: sx,
          screenY: sy,
          qx,
          qy,
          photos: [item.photo],
        });
        const cellKey = (cx + 32768) * 65536 + (cy + 32768);
        const bucket = grid.get(cellKey);
        if (bucket) bucket.push(nextIdx);
        else grid.set(cellKey, [nextIdx]);
      }
    }
    return result;
  }, [projectedGeoPhotos, view.lat, view.lon, view.zoom, clusterQuantZoom, centerWorld, size.w, size.h]);

  // Resolve drawer photos live from geoPhotoById (never lost when clusters recompute!)
  const drawerPhotos = useMemo(() => {
    if (!activeDrawer) return [];
    const out: PhotoItem[] = [];
    for (const id of activeDrawer.photoIds) {
      const p = geoPhotoById.get(id);
      if (p) out.push(p);
    }
    return out;
  }, [activeDrawer, geoPhotoById]);

  // Report exact drawer photo order to App so ArrowLeft/ArrowRight & Single Edit filmstrip follow it!
  useEffect(() => {
    onDrawerPhotoIdsChange?.(
      activeDrawer && drawerPhotos.length > 0 ? drawerPhotos.map((p) => p.id) : null
    );
  }, [activeDrawer, drawerPhotos, onDrawerPhotoIdsChange]);

  useEffect(() => {
    return () => {
      onDrawerPhotoIdsChange?.(null);
    };
  }, [onDrawerPhotoIdsChange]);

  // Keep keyboard-selected photo scrolled into view inside the bottom drawer
  useEffect(() => {
    if (!activeDrawer || !selectedPhotoId) return;
    const idx = drawerPhotos.findIndex((p) => p.id === selectedPhotoId);
    if (idx < 0) return;
    if (idx >= drawerLimit) {
      setDrawerLimit(idx + 60);
    }
    const container = drawerScrollRef.current;
    if (!container) return;
    const itemLeft = 12 + idx * DRAWER_ITEM_PITCH;
    const itemRight = itemLeft + 180;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    if (itemLeft < viewLeft + 24) {
      container.scrollTo({ left: Math.max(0, itemLeft - 24), behavior: 'smooth' });
    } else if (itemRight > viewRight - 24) {
      container.scrollTo({
        left: Math.max(0, itemRight - container.clientWidth + 24),
        behavior: 'smooth',
      });
    }
  }, [activeDrawer, selectedPhotoId, drawerPhotos, drawerLimit]);

  // Feed ONLY visible drawer thumbnails + visible map pin thumbnails, debounced so panning/zooming never thrashes thumbCache
  useEffect(() => {
    if (dragging) return;
    const timer = window.setTimeout(() => {
      const urls: string[] = [];
      // Always prioritize on-screen map pins first so panning between regions (e.g. Taiwan -> Japan)
      // never gets starved behind an off-screen drawer!
      for (const c of clusters) {
        const lead = c.photos[0];
        if (lead?.thumbnailUrl) urls.push(lead.thumbnailUrl);
      }
      if (drawerPhotos.length > 0) {
        const visibleCount = Math.max(6, Math.ceil(size.w / DRAWER_ITEM_PITCH) + 4);
        const startIdx = Math.max(0, Math.floor(drawerScrollLeft / DRAWER_ITEM_PITCH) - 2);
        const endIdx = Math.min(drawerPhotos.length, Math.min(drawerLimit, startIdx + visibleCount + 4));
        for (let i = startIdx; i < endIdx; i++) {
          const u = drawerPhotos[i]?.thumbnailUrl;
          if (u) urls.push(u);
        }
      }
      setVisibleThumbQueue(urls);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [clusters, drawerPhotos, drawerLimit, drawerScrollLeft, size.w, dragging]);

  // Resolve location name for active drawer (with Tokyo prefecture normalization!)
  const activeDrawerLocation = useMemo(() => {
    void geoTick;
    if (!activeDrawer) return '';
    const lead = drawerPhotos[0];
    const cachedLoc = getCachedLocationName(activeDrawer.anchorLat, activeDrawer.anchorLon, lang);
    const dbLoc = lead?.exif.locationName || activeDrawer.fallbackLocation;
    const fallbackLoc =
      lang === 'en' && dbLoc && /[\u3040-\u30ff\u4e00-\u9fff]/.test(dbLoc)
        ? null
        : dbLoc;
    const raw = cachedLoc || fallbackLoc;
    return raw
      ? lang === 'ja'
        ? normalizeLocationName(raw, activeDrawer.anchorLat, activeDrawer.anchorLon)
        : raw
      : `${activeDrawer.anchorLat.toFixed(3)}, ${activeDrawer.anchorLon.toFixed(3)}`;
  }, [activeDrawer, drawerPhotos, geoTick, lang]);

  useEffect(() => {
    if (!activeDrawer) return;
    const lead = drawerPhotos[0];
    if (!getCachedLocationName(activeDrawer.anchorLat, activeDrawer.anchorLon, lang)) {
      requestLocationName(activeDrawer.anchorLat, activeDrawer.anchorLon, lead?.filePath);
    }
  }, [activeDrawer, drawerPhotos, lang]);

  const zoomAtPoint = useCallback(
    (mx: number, my: number, zoomDelta: number) => {
      const base = targetRef.current;
      const nextZoom = clampZoom(base.zoom + zoomDelta);
      if (Math.abs(nextZoom - base.zoom) < 0.001) return;

      const baseCenterWorld = latLonToWorldPx(base.lat, base.lon, base.zoom);
      const cursorWorldX = baseCenterWorld.x - size.w / 2 + mx;
      const cursorWorldY = baseCenterWorld.y - size.h / 2 + my;
      const cursorGeo = worldPxToLatLon(cursorWorldX, cursorWorldY, base.zoom);
      const newCursorWorld = latLonToWorldPx(cursorGeo.lat, cursorGeo.lon, nextZoom);
      const newCenterWorldX = newCursorWorld.x - (mx - size.w / 2);
      const newCenterWorldY = newCursorWorld.y - (my - size.h / 2);
      const nextCenter = worldPxToLatLon(newCenterWorldX, newCenterWorldY, nextZoom);
      animateTo({ lat: nextCenter.lat, lon: nextCenter.lon, zoom: nextZoom });
    },
    [size.w, size.h, animateTo]
  );

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    // Gentle fractional zoom step (~0.35 per standard mouse wheel notch, never rockets to world view!)
    const clampedDelta = Math.max(-180, Math.min(180, -e.deltaY));
    const zoomDelta = (clampedDelta / 180) * 0.55;
    zoomAtPoint(mx, my, zoomDelta);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-map-interactive]')) return;
    e.preventDefault();
    stopAnimation();
    setDragging(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const origView = { ...viewRef.current };
    const origCenterWorld = latLonToWorldPx(origView.lat, origView.lon, origView.zoom);
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      const nextCenter = worldPxToLatLon(origCenterWorld.x - dx, origCenterWorld.y - dy, origView.zoom);
      const next: ViewState = { lat: nextCenter.lat, lon: nextCenter.lon, zoom: origView.zoom };
      targetRef.current = next;
      viewRef.current = next;
      setView(next);
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved) {
        // Explicit click on empty map area closes drawer cleanly
        setActiveDrawer(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activePhotoIdSet = useMemo(
    () => (activeDrawer ? new Set(activeDrawer.photoIds) : null),
    [activeDrawer]
  );

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      className={`relative flex-1 min-h-0 min-w-0 overflow-hidden select-none ${
        mapStyle === 'satellite' ? 'bg-[#0b1320]' : 'bg-[#d8e7ee]'
      } ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
    >
      {/* Underlay Map Tiles Layer (previous zoom level stays visible during zoom transition) */}
      {underlayTiles.length > 0 && (
        <div className="absolute inset-0 pointer-events-none">
          {underlayTiles.map((t) => (
            <img
              key={`u-${t.key}`}
              src={t.url}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
              className="absolute block"
              style={{
                left: `${t.left}px`,
                top: `${t.top}px`,
                width: `${t.size}px`,
                height: `${t.size}px`,
              }}
            />
          ))}
        </div>
      )}

      {/* Primary Map Tiles Layer (with automatic retry on transient rate-limit / network blip) */}
      <div className="absolute inset-0 pointer-events-none">
        {tiles.map((t) => (
          <img
            key={t.key}
            src={t.url}
            alt=""
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              e.currentTarget.style.display = 'block';
            }}
            onError={(e) => {
              const img = e.currentTarget;
              const stage = Number(img.dataset.retry || '0');
              if (stage === 0 && t.fallbackUrl && img.src !== t.fallbackUrl) {
                img.dataset.retry = '1';
                img.src = t.fallbackUrl;
              } else {
                img.style.display = 'none';
              }
            }}
            className="absolute block"
            style={{
              left: `${t.left}px`,
              top: `${t.top}px`,
              width: `${t.size}px`,
              height: `${t.size}px`,
            }}
          />
        ))}
      </div>

      {/* Synology Photos Style Thumbnail Cluster Pins */}
      <div className="absolute inset-0 pointer-events-none">
        {clusters.map((c) => {
          const lead = c.photos[0];
          const isActive = Boolean(activePhotoIdSet && activePhotoIdSet.has(lead.id));
          return (
            <button
              key={c.id}
              type="button"
              data-map-interactive="1"
              onClick={(e) => {
                e.stopPropagation();
                setActiveDrawer({
                  anchorLat: c.lat,
                  anchorLon: c.lon,
                  photoIds: c.photos.map((p) => p.id),
                  fallbackLocation: lead.exif.locationName || '',
                });
                onSelectPhoto(lead.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (c.photos.length === 1) {
                  const imgEl = e.currentTarget.querySelector('img');
                  const aspect =
                    imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0
                      ? imgEl.naturalWidth / imgEl.naturalHeight
                      : undefined;
                  onOpenEdit(lead.id, imgEl?.getBoundingClientRect(), aspect);
                } else {
                  animateTo({
                    lat: c.lat,
                    lon: c.lon,
                    zoom: clampZoom(viewRef.current.zoom + 1.8),
                  });
                }
              }}
              style={{
                left: `${c.screenX}px`,
                top: `${c.screenY}px`,
              }}
              className={`absolute -translate-x-1/2 -translate-y-full pointer-events-auto cursor-pointer group transition-transform hover:scale-105 ${
                isActive ? 'z-20 scale-105' : 'z-10'
              }`}
              title={t(`${c.photos.length} 枚の写真`, `${c.photos.length} photos`)}
            >
              <div
                className={`relative w-[56px] h-[56px] rounded-md overflow-hidden shadow-xl shadow-black/75 border-2 bg-[#0d1219] ${
                  isActive
                    ? 'border-[#5b9bd5] ring-2 ring-[#5b9bd5]/40'
                    : 'border-white/95 group-hover:border-[#5b9bd5]'
                }`}
              >
                <MapThumbImg photo={lead} markPhotoId={!activeDrawer} />
              </div>
              {c.photos.length > 1 && (
                <span className="absolute -top-2 -right-2 min-w-[22px] h-[20px] px-1.5 rounded-full bg-[#2f6fb5] text-white border-[1.5px] border-white/95 text-[10.5px] font-semibold flex items-center justify-center shadow-lg tabular-nums">
                  {c.photos.length}
                </span>
              )}
              <div
                className={`w-2.5 h-2.5 rotate-45 mx-auto -mt-1.5 border-r-2 border-b-2 bg-[#0d1219] ${
                  isActive ? 'border-[#5b9bd5]' : 'border-white/95 group-hover:border-[#5b9bd5]'
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Top-Left Summary Pill + Map Style Switcher */}
      <div
        data-map-interactive="1"
        className="absolute top-3 left-3 z-30 flex items-center gap-2"
      >
        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0d1219]/95 border border-white/10 text-[11.5px] text-slate-200 shadow-lg tabular-nums">
          <MapPin className="w-3.5 h-3.5 text-[#7fb2ec]" />
          <span>{t(`${geoPhotos.length} 枚`, `${geoPhotos.length} photos`)}</span>
        </div>
        <div className="flex items-center p-0.5 rounded-full bg-[#0d1219]/95 border border-white/10 shadow-lg text-[10.5px]">
          {(
            [
              { id: 'standard', label: '標準' },
              { id: 'satellite', label: '航空写真' },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setMapStyle(s.id)}
              className={`px-2.5 py-1 rounded-full cursor-pointer transition-colors ${
                mapStyle === s.id
                  ? 'bg-[#1a2c44] text-[#7fb2ec] font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tr(s.label)}
            </button>
          ))}
        </div>
      </div>

      {/* Top-Right Zoom / Fit Controls */}
      <div
        data-map-interactive="1"
        className="absolute top-3 right-3 z-30 flex flex-col gap-1 bg-[#0d1219]/95 border border-white/10 rounded-lg p-1 shadow-lg"
      >
        <button
          type="button"
          onClick={() => zoomAtPoint(size.w / 2, size.h / 2, 0.85)}
          className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#1a263b] text-slate-200 cursor-pointer"
          title={t('拡大', 'Zoom in')}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomAtPoint(size.w / 2, size.h / 2, -0.85)}
          className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#1a263b] text-slate-200 cursor-pointer"
          title={t('縮小', 'Zoom out')}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <div className="h-px bg-white/10 mx-1" />
        <button
          type="button"
          onClick={() => fitAllPhotos(true)}
          className="w-7 h-7 flex items-center justify-center rounded hover:bg-[#1a263b] text-[#7fb2ec] cursor-pointer"
          title={t('すべての写真が見える位置に合わせる', 'Fit all photos')}
        >
          <LocateFixed className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Empty State Overlay */}
      {geoPhotos.length === 0 && (
        <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
          <div className="px-5 py-4 rounded-xl bg-[#0d1219]/96 border border-white/10 text-center max-w-sm shadow-2xl space-y-1.5">
            <MapPin className="w-6 h-6 text-[#7fb2ec]/80 mx-auto" />
            <div className="text-[13px] font-medium text-slate-100">
              {t('位置情報（GPS）付きの写真が見つかりません', 'No Geotagged Photos Found')}
            </div>
            <div className="text-[11px] text-slate-400 leading-relaxed">
              {t(
                'EXIF に位置情報が含まれる写真をバックグラウンドでスキャン中です。検出され次第、自動的に地図上へ配置されます。',
                'Scanning EXIF GPS metadata in the background. Geotagged photos will appear on the map automatically.'
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottom Selected Location Drawer */}
      {activeDrawer && drawerPhotos.length > 0 && (
        <div
          data-map-interactive="1"
          onWheel={(e) => e.stopPropagation()}
          className="absolute left-3 right-3 bottom-3 z-30 rounded-xl bg-[#0d1219]/96 border border-white/12 shadow-2xl overflow-hidden"
        >
          <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <MapPin className="w-3.5 h-3.5 text-[#7fb2ec] shrink-0" />
              <span className="text-[12.5px] font-medium text-slate-100 truncate">
                {activeDrawerLocation}
              </span>
              <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                {t(`${drawerPhotos.length} 枚`, `${drawerPhotos.length} photos`)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
              title={t('閉じる', 'Close')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div
            ref={drawerScrollRef}
            onScroll={(e) => setDrawerScrollLeft(e.currentTarget.scrollLeft)}
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.currentTarget.scrollLeft += e.deltaY;
              }
            }}
            className="flex items-center gap-2.5 p-3 overflow-x-auto"
          >
            {drawerPhotos.slice(0, drawerLimit).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectPhoto(p.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  const imgEl = e.currentTarget.querySelector('img');
                  const aspect =
                    imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0
                      ? imgEl.naturalWidth / imgEl.naturalHeight
                      : undefined;
                  onOpenEdit(p.id, imgEl?.getBoundingClientRect(), aspect);
                }}
                className={`relative shrink-0 w-[180px] h-[132px] rounded-md overflow-hidden cursor-pointer transition-all bg-[#141c2a] ${
                  selectedPhotoId === p.id
                    ? 'ring-2 ring-[#5b9bd5]'
                    : 'hover:ring-1 hover:ring-white/45'
                }`}
                title={t(`${p.name}（ダブルクリックで編集）`, `${p.name} (Double-click to edit)`)}
              >
                <MapThumbImg photo={p} markPhotoId />
                {(p.exif.isRaw || (hasNonDefaultEdits(p.edits) && !p.trashed)) && (
                  <div className="absolute top-1.5 right-1.5 flex items-center gap-1 pointer-events-none">
                    {hasNonDefaultEdits(p.edits) && !p.trashed && (
                      <span className="p-0.5 rounded-[2px] bg-black/60 text-[#7fb2ec]">
                        <SlidersHorizontal className="w-2.5 h-2.5" />
                      </span>
                    )}
                    {p.exif.isRaw && (
                      <span className="px-1 py-0.5 rounded-[2px] bg-black/60 text-[9px] font-medium text-slate-200/95 leading-none tracking-wider">
                        RAW
                      </span>
                    )}
                  </div>
                )}
              </button>
            ))}
            {drawerPhotos.length > drawerLimit && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerLimit((v) => v + 200);
                }}
                className="shrink-0 w-[120px] h-[132px] rounded-md bg-[#141c2a] hover:bg-[#1c283d] border border-white/10 text-[11px] text-[#7fb2ec] flex flex-col items-center justify-center gap-1 cursor-pointer"
              >
                <span>{t('さらに表示', 'Show more')}</span>
                <span className="text-[10px] text-slate-400 tabular-nums">
                  {t(`残り ${drawerPhotos.length - drawerLimit} 枚`, `${drawerPhotos.length - drawerLimit} more`)}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Attribution */}
      <div className="absolute bottom-1 right-2 z-10 px-1.5 py-0.5 rounded bg-black/45 text-[9px] text-white/85 pointer-events-none">
        {t('出典: 国土地理院 · © OpenStreetMap contributors', 'GSI Japan · © OpenStreetMap contributors')}
      </div>
    </div>
  );
};
