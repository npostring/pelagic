import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Columns2,
  Copy,
  Download,
  Eye,
  FolderOpen,
  HelpCircle,
  History,
  Info,
  Loader2,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Sliders,
  SlidersHorizontal,
  Undo2,
  X,
} from 'lucide-react';
import {
  CATALOG_THUMB_SIZES,
  CatalogView,
  type CatalogFilter,
  type CatalogThumbSize,
} from './components/CatalogView';
import { CropOverlay } from './components/CropOverlay';
import { EditToolsPanel } from './components/EditToolsPanel';
import {
  composeFinalExportCanvas,
  ExportModal,
  type ExportOptions,
} from './components/ExportModal';
import { HistogramView } from './components/HistogramView';
import { PelagicLogo } from './components/PelagicLogo';
import { PresetsView } from './components/PresetsView';
import { SearchBar } from './components/SearchBar';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { isRawFilePath, RAW_EXT_SET } from './core/catalogQuery';
import { copyCanvasToClipboard, copyPhotoToClipboard } from './core/clipboardImage';
import {
  captureEditedThumbFromCanvas,
  clearEditedThumb,
  computeEditsSignature,
  getEditedThumb,
  getLatestEditedThumb,
  hydrateEditedThumbs,
  setActiveEditingPhotoKey,
  subscribeAllEditedThumbs,
} from './core/editedThumbCache';
import { parseCubeLut } from './core/cubeLutParser';
import { FILM_SIMULATION_MAP } from './core/filmSimulations';
import { BUILTIN_PRESETS } from './core/presets';
import { parseFujifilmRafBuffer, parseExifFromTiffHeader } from './core/rafParser';
import {
  clearAiEmbeddings,
  getAiSearchState,
  hasPhotoAiEmbedding,
  startAiIndexing,
  stopAiIndexing,
  subscribeAiSearch,
} from './core/aiSearch';
import { getCachedFullPhoto, loadFullPhoto } from './core/fullPhotoCache';
import {
  SHARED_DEFAULT_EDITS,
  SHARED_DEFAULT_HISTORY,
  SHARED_EMPTY_ALBUMS,
  hasNonDefaultEdits,
  loadCustomPresets,
  loadPelagicSettings,
  loadSavedPhotoEditsMap,
  patchPelagicSettings,
  persistCustomPresets,
  persistPhotoEditsBatchForPaths,
  persistPhotoEditsForPath,
  savePelagicSettings,
  type CatalogSortBy,
  type CatalogSortOrder,
} from './core/storage';
import { getCachedAspect, getCachedThumb } from './core/thumbCache';
import { applyDisabledToolsForRender, buildToolResetPatch } from './core/toolMeta';
import { tLang, useI18n } from './core/i18n';
import { useCatalogQuery } from './core/useCatalogQuery';
import { WebGLProcessor, type HistogramData } from './engine/WebGLProcessor';
import {
  createDefaultEdits,
  type AlbumItem,
  type EditParams,
  type ExifMetadata,
  type PhotoItem,
  type PresetItem,
} from './types/photo';

const EMPTY_HIST: HistogramData = {
  r: new Array(64).fill(0),
  g: new Array(64).fill(0),
  b: new Array(64).fill(0),
  luma: new Array(64).fill(0),
};

function parseExifDateMs(dt?: string): number | null {
  if (!dt) return null;
  const m = dt.match(
    /(\d{4})[:\-/](\d{1,2})[:\-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/
  );
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  const hh = m[4] ? Number(m[4]) : 0;
  const mm = m[5] ? Number(m[5]) : 0;
  const ss = m[6] ? Number(m[6]) : 0;
  if (y < 1970 || mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  const ts = new Date(y, mo - 1, da, hh, mm, ss).getTime();
  return Number.isNaN(ts) ? null : ts;
}

type RightInspectorTab = 'presets' | 'tools' | 'edits' | 'info';

async function createLightweightThumbnailUrl(srcUrl: string, maxSide = 420): Promise<string> {
  try {
    const img = await loadImgElement(srcUrl);
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (Math.max(w0, h0) <= maxSide) return srcUrl;
    const s = maxSide / Math.max(w0, h0);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s));
    c.height = Math.max(1, Math.round(h0 * s));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.78);
  } catch {
    return srcUrl;
  }
}

function computeRelativeFolderName(filePath: string, rootFolderPath?: string): string {
  const normFile = filePath.replace(/\\/g, '/');
  const fileDir = normFile.slice(0, Math.max(0, normFile.lastIndexOf('/')));
  if (!rootFolderPath) {
    return fileDir.split('/').pop() || 'フォルダ';
  }
  const normRoot = rootFolderPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const rootName = normRoot.split('/').pop() || 'フォルダ';
  if (fileDir.toLowerCase().startsWith(normRoot.toLowerCase())) {
    const rel = fileDir.slice(normRoot.length).replace(/^\/+/, '');
    return rel ? `${rootName}/${rel}` : rootName;
  }
  return rootName;
}

function loadImgElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

interface FlipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Zero-gap GPU compositor FLIP overlay using Web Animations API.
 * Starts animating in useLayoutEffect BEFORE the first paint frame so there is zero pause on double-click / Esc.
 */
const FlipZoomOverlay: React.FC<{
  src: string;
  from: FlipRect;
  to: FlipRect;
  durationMs: number;
  onFinish: () => void;
}> = ({ src, from, to, durationMs, onFinish }) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (!el) return;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / Math.max(1, to.width);
    const sy = from.height / Math.max(1, to.height);
    const anim = el.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})` },
        { transform: 'translate3d(0px, 0px, 0) scale(1, 1)' },
      ],
      {
        duration: durationMs,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      onFinishRef.current();
    };
    anim.onfinish = finish;
    const fallback = window.setTimeout(finish, durationMs + 40);
    return () => {
      window.clearTimeout(fallback);
      anim.cancel();
    };
  }, [from, to, durationMs]);

  return (
    <div className="fixed inset-0 z-50 pointer-events-none">
      <img
        ref={imgRef}
        src={src}
        alt=""
        crossOrigin="anonymous"
        decoding="sync"
        className="fixed object-contain will-change-transform"
        style={{
          left: to.left,
          top: to.top,
          width: to.width,
          height: to.height,
          transformOrigin: 'top left',
        }}
      />
    </div>
  );
};

export const App: React.FC = () => {
  const { t, tr } = useI18n();
  // Workspace structure: View (catalog | single) + Far-Right Rail (presets | tools | edits | assistant | more | info)
  const [viewMode, setViewMode] = useState<'catalog' | 'single'>('catalog');
  const [inspectorTab, setInspectorTab] = useState<RightInspectorTab>('tools');
  const [showEditLeftPanel, setShowEditLeftPanel] = useState(true);
  const [editLeftPanelWidth, setEditLeftPanelWidth] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('pelagic_edit_left_width_v1'));
      if (Number.isFinite(raw) && raw >= 200 && raw <= 460) return Math.round(raw);
    } catch {
      // ignore
    }
    return 252;
  });

  const initialSettings = useMemo(() => loadPelagicSettings(), []);

  // Panels visibility (persisted)
  const [showFilmstrip, setShowFilmstrip] = useState<boolean>(
    () => initialSettings.showFilmstrip ?? true
  );
  const [filmstripHeight, setFilmstripHeight] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('pelagic_filmstrip_height_v2'));
      if (Number.isFinite(raw) && raw >= 84 && raw <= 260) return Math.round(raw);
    } catch {
      // ignore
    }
    return 148;
  });
  const [resizingFilmstrip, setResizingFilmstrip] = useState(false);

  const handleFilmstripDrawerMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startY = e.clientY;
      const wasOpen = showFilmstrip;
      const initialH = wasOpen ? filmstripHeight : 0;
      let dragged = false;
      let currentH = initialH;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'row-resize';

      const onMove = (ev: MouseEvent) => {
        const dy = startY - ev.clientY; // positive = dragging UP
        if (!dragged && Math.abs(dy) >= 4) {
          dragged = true;
          setResizingFilmstrip(true);
        }
        if (!dragged) return;
        const rawH = Math.max(0, Math.min(260, Math.round(initialH + dy)));
        currentH = rawH;
        if (rawH < 44) {
          setShowFilmstrip(false);
        } else {
          setShowFilmstrip(true);
          setFilmstripHeight(Math.max(84, rawH));
        }
      };

      const onUp = () => {
        setResizingFilmstrip(false);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        if (!dragged) {
          setShowFilmstrip((v) => !v);
        } else if (currentH >= 44) {
          const finalH = Math.max(84, Math.min(260, currentH));
          setFilmstripHeight(finalH);
          try {
            localStorage.setItem('pelagic_filmstrip_height_v2', String(finalH));
          } catch {
            // ignore
          }
        }
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [showFilmstrip, filmstripHeight]
  );

  // Catalog state (persisted)
  const [thumbSize, setThumbSize] = useState<CatalogThumbSize>(
    () => initialSettings.thumbSize ?? 'md'
  );
  const lastCatalogWheelRef = useRef<number>(0);
  const [sortBy, setSortBy] = useState<CatalogSortBy>(() =>
    initialSettings.sortBy === 'name' ? 'name' : 'date'
  );
  const [sortOrder, setSortOrder] = useState<CatalogSortOrder>(() =>
    initialSettings.sortOrder === 'asc' ? 'asc' : 'desc'
  );
  const [savedFolderPaths, setSavedFolderPaths] = useState<string[]>(
    () => (Array.isArray(initialSettings.savedFolderPaths) ? initialSettings.savedFolderPaths : [])
  );
  const [zoomAnim, setZoomAnim] = useState<{
    mode: 'in' | 'out';
    photoId: string;
    src: string;
    from: FlipRect;
    to: FlipRect | null;
    settled: boolean;
    aspect?: number;
  } | null>(null);
  const lastThumbRectRef = useRef<{ photoId: string; rect: FlipRect } | null>(null);
  const editLayerRef = useRef<HTMLDivElement | null>(null);
  const catalogScrollByFilterRef = useRef<Record<string, number>>(
    initialSettings.catalogScrollByFilter && typeof initialSettings.catalogScrollByFilter === 'object'
      ? { ...initialSettings.catalogScrollByFilter }
      : {}
  );
  const scrollSaveTimerRef = useRef<number | null>(null);
  const getFilterStorageKey = (f: CatalogFilter): string =>
    f.type === 'folder' ? `folder:${f.name}` : f.type === 'album' ? `album:${f.id}` : f.type;
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [albums, setAlbums] = useState<AlbumItem[]>(
    () => (Array.isArray(initialSettings.albums) ? initialSettings.albums : [])
  );
  const [albumPhotoPaths, setAlbumPhotoPaths] = useState<Record<string, string[]>>(() =>
    initialSettings.albumPhotoPaths && typeof initialSettings.albumPhotoPaths === 'object'
      ? initialSettings.albumPhotoPaths
      : {}
  );
  const albumPhotoPathsRef = useRef(albumPhotoPaths);
  albumPhotoPathsRef.current = albumPhotoPaths;
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>(() => {
    const saved = initialSettings.lastCatalogFilter;
    if (saved && typeof saved === 'object') {
      if (saved.type === 'folder' && typeof saved.name === 'string') {
        return { type: 'folder', name: saved.name };
      }
      if (saved.type === 'album' && typeof saved.id === 'string') {
        const albumName =
          typeof saved.name === 'string'
            ? saved.name
            : (Array.isArray(initialSettings.albums)
                ? initialSettings.albums.find((a) => a.id === saved.id)?.name
                : undefined) || '';
        return { type: 'album', id: saved.id, name: albumName };
      }
      if (
        saved.type === 'all' ||
        saved.type === 'recent' ||
        saved.type === 'edited' ||
        saved.type === 'map' ||
        saved.type === 'trash'
      ) {
        return { type: saved.type };
      }
    }
    return { type: 'all' };
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [similarSourcePhoto, setSimilarSourcePhoto] = useState<PhotoItem | null>(null);
  const [toast, setToast] = useState<{
    id: number;
    text: string;
    tone: 'info' | 'warning';
    leaving: boolean;
  } | null>(null);
  const toastSeqRef = useRef(0);
  const toastHideTimerRef = useRef<number | null>(null);
  const toastRemoveTimerRef = useRef<number | null>(null);
  const flashStatus = useCallback(
    (msg: string, tone: 'info' | 'warning' = 'info', durationMs = 3000) => {
      if (toastHideTimerRef.current !== null) window.clearTimeout(toastHideTimerRef.current);
      if (toastRemoveTimerRef.current !== null) window.clearTimeout(toastRemoveTimerRef.current);
      const id = ++toastSeqRef.current;
      setToast({ id, text: msg, tone, leaving: false });
      toastHideTimerRef.current = window.setTimeout(() => {
        setToast((prev) => (prev && prev.id === id ? { ...prev, leaving: true } : prev));
        toastRemoveTimerRef.current = window.setTimeout(() => {
          setToast((prev) => (prev && prev.id === id ? null : prev));
        }, 190);
      }, durationMs);
    },
    []
  );
  const commitSearch = useCallback((raw: string) => {
    const next = raw.trim();
    setSearchQuery(next);
    if (next) {
      setSimilarSourcePhoto(null);
      setViewMode((prev) => (prev === 'single' ? 'catalog' : prev));
      if (getAiSearchState().indexedCount === 0) {
        flashStatus(
          tLang(
            'AIインデックス未作成（ファイル名・撮影情報のみ検索）— 検索欄右のDBアイコンから作成できます',
            'AI index not built (filename & EXIF only) — click the DB icon in the search bar to create it'
          ),
          'warning',
          4500
        );
      }
    }
  }, [flashStatus]);
  const clearSearch = useCallback(() => {
    setSearchQuery('');
  }, []);
  const handleFindSimilar = useCallback((photo: PhotoItem) => {
    setSearchQuery('');
    setSimilarSourcePhoto(photo);
    setCatalogFilter({ type: 'all' });
    setViewMode('catalog');
  }, []);
  const [selectedExts, setSelectedExts] = useState<Set<string>>(() =>
    Array.isArray(initialSettings.selectedExts)
      ? new Set(initialSettings.selectedExts.filter((x): x is string => typeof x === 'string'))
      : new Set()
  );
  const toggleExtFilter = useCallback((ext: string) => {
    setSelectedExts((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  }, []);
  const clearExtFilter = useCallback(() => setSelectedExts(new Set()), []);
  const [editedThumbTick, setEditedThumbTick] = useState(0);

  useEffect(() => {
    void hydrateEditedThumbs();
    return subscribeAllEditedThumbs(() => setEditedThumbTick((v) => v + 1));
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isInitialCatalogLoading, setIsInitialCatalogLoading] = useState<boolean>(() => {
    const hasSavedFolders =
      Array.isArray(initialSettings.savedFolderPaths) &&
      initialSettings.savedFolderPaths.length > 0;
    return Boolean(hasSavedFolders && window.pelagicApi?.scanFolder);
  });
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const hasSavedFolders =
      Array.isArray(initialSettings.savedFolderPaths) &&
      initialSettings.savedFolderPaths.length > 0;
    return hasSavedFolders && window.pelagicApi ? [] : ['sample-photo-001'];
  });
  const [exportTargets, setExportTargets] = useState<PhotoItem[] | null>(null);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  useEffect(() => {
    if (!window.pelagicApi?.isNativeShell) return;
    window.pelagicApi.windowIsMaximized?.().then((v) => setIsWindowMaximized(Boolean(v))).catch(() => {});
    const onMax = (e: Event) => {
      const ce = e as CustomEvent<boolean>;
      setIsWindowMaximized(Boolean(ce.detail));
    };
    window.addEventListener('pelagic-maximized', onMax);
    return () => window.removeEventListener('pelagic-maximized', onMax);
  }, []);

  // Presets & Copy/Paste
  const [presets, setPresets] = useState<PresetItem[]>(() => [
    ...BUILTIN_PRESETS,
    ...loadCustomPresets(),
  ]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetAmount, setPresetAmount] = useState<number>(100);
  const prePresetEditsRef = useRef<EditParams | null>(null);
  const [copiedEdits, setCopiedEdits] = useState<EditParams | null>(null);

  // Viewport & Dropdowns & Modals
  const [zoomScale, setZoomScale] = useState<number>(1); // 1 = Fit, up to 4 = 400%
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [cropEditing, setCropEditing] = useState(false);
  const [disabledTools, setDisabledTools] = useState<string[]>([]);
  const [imageAspect, setImageAspect] = useState(1.5);
  const [fullscreenPreview, setFullscreenPreview] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [splitCompare, setSplitCompare] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [showOriginalHold, setShowOriginalHold] = useState(false);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [showMaskOverlay, setShowMaskOverlay] = useState(true);
  const [openMenu, setOpenMenu] = useState<'app' | null>(null);
  const [histogram, setHistogram] = useState<HistogramData>(EMPTY_HIST);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const processorRef = useRef<WebGLProcessor | null>(null);
  const loadedImageRef = useRef<HTMLImageElement | null>(null);
  const histTimerRef = useRef<number | null>(null);
  const renderRafRef = useRef<number | null>(null);
  const [singleContextMenu, setSingleContextMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!singleContextMenu) return;
    const dismiss = () => setSingleContextMenu(null);
    window.addEventListener('mousedown', dismiss);
    return () => window.removeEventListener('mousedown', dismiss);
  }, [singleContextMenu]);
  const addPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const addFolderInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const filmstripWasVisibleRef = useRef(false);

  const {
    activePhotos,
    filteredPhotos,
    baseFilteredCount,
    extCounts,
    isSearching,
    searchStatusText,
    searchError,
    parsedChips,
    retryAiSearch,
  } = useCatalogQuery({
    photos,
    activeFilter: catalogFilter,
    searchQuery,
    similarToPhotoKey: similarSourcePhoto ? similarSourcePhoto.filePath || similarSourcePhoto.id : null,
    sortBy,
    sortOrder,
    selectedExts,
  });

  // O(1) lookup map so selection & editing never linearly scan 17,000+ photos
  const photoById = useMemo(() => {
    const map = new Map<string, PhotoItem>();
    for (let i = 0; i < photos.length; i++) {
      map.set(photos[i].id, photos[i]);
    }
    return map;
  }, [photos]);
  const photoByIdRef = useRef(photoById);
  photoByIdRef.current = photoById;

  const [mapDrawerPhotoIds, setMapDrawerPhotoIds] = useState<string[] | null>(null);

  // Active navigation sequence matches the exact visible list (Map drawer order when open, else filtered & sorted catalog)!
  const navPhotos = useMemo(() => {
    if (catalogFilter.type === 'map' && mapDrawerPhotoIds && mapDrawerPhotoIds.length > 0) {
      const out: PhotoItem[] = [];
      for (let i = 0; i < mapDrawerPhotoIds.length; i++) {
        const p = photoById.get(mapDrawerPhotoIds[i]);
        if (p && !p.trashed) out.push(p);
      }
      if (out.length > 0) return out;
    }
    return catalogFilter.type !== 'trash' && filteredPhotos.length > 0
      ? filteredPhotos
      : activePhotos;
  }, [catalogFilter.type, mapDrawerPhotoIds, photoById, filteredPhotos, activePhotos]);

  // O(1) live slider draft edits: keeps 17,000-photo array immutable during 60fps slider drags
  // so useCatalogQuery (filter/sort) & CatalogView do ZERO work until commitHistory()!
  const [draftEdits, setDraftEdits] = useState<{ photoId: string; edits: EditParams } | null>(null);
  const draftEditsRef = useRef<{ photoId: string; edits: EditParams } | null>(null);
  draftEditsRef.current = draftEdits;

  const selectedPhoto = useMemo(() => {
    const base = selectedId
      ? (photoById.get(selectedId) ?? null)
      : viewMode === 'single'
        ? (navPhotos[0] ?? null)
        : null;
    if (base && draftEdits && draftEdits.photoId === base.id) {
      return { ...base, edits: draftEdits.edits };
    }
    return base;
  }, [photoById, navPhotos, selectedId, viewMode, draftEdits]);

  const selectedPhotoIdForFilmstrip = selectedPhoto?.id ?? null;

  // Windowed filmstrip slice (±60 items around active photo) so 20,000+ NAS libraries render in <1ms!
  const filmstripPhotos = useMemo(() => {
    if (!showFilmstrip || navPhotos.length === 0) return [];
    if (navPhotos.length <= 120) return navPhotos;
    const idx = selectedPhotoIdForFilmstrip
      ? navPhotos.findIndex((p) => p.id === selectedPhotoIdForFilmstrip)
      : 0;
    const center = idx >= 0 ? idx : 0;
    const start = Math.max(0, Math.min(navPhotos.length - 120, center - 60));
    return navPhotos.slice(start, start + 120);
  }, [showFilmstrip, navPhotos, selectedPhotoIdForFilmstrip]);

  const isSingleView = viewMode === 'single';
  // Defer heavy WebGL shader compile, full-res decode, and 120-tile filmstrip mount until
  // the 200ms zoom-in GPU FLIP flight finishes so zoom-in is just as smooth as zoom-out!
  const isZoomingIn = Boolean(zoomAnim && zoomAnim.mode === 'in' && !zoomAnim.settled);

  // On initial open, center the active photo once; afterward, only scroll minimally if it moves off-screen
  // (never recenter when clicking an already-visible thumbnail, preventing distracting jumps/flicker)
  useLayoutEffect(() => {
    const visible = Boolean(isSingleView && !isZoomingIn && showFilmstrip && selectedPhoto?.id);
    if (!visible) {
      filmstripWasVisibleRef.current = false;
      return;
    }
    const container = filmstripRef.current;
    if (!container || container.clientWidth === 0) return;
    const activeEl = container.querySelector<HTMLElement>('[data-filmstrip-active="1"]');
    if (!activeEl) return;
    const elLeft = activeEl.offsetLeft;
    const elWidth = activeEl.offsetWidth;
    if (!filmstripWasVisibleRef.current) {
      const targetLeft = Math.max(0, elLeft - container.clientWidth / 2 + elWidth / 2);
      container.scrollTo({ left: targetLeft, behavior: 'auto' });
      filmstripWasVisibleRef.current = true;
      return;
    }
    const pad = 16;
    const elRight = elLeft + elWidth;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    if (elLeft < viewLeft + pad) {
      container.scrollTo({ left: Math.max(0, elLeft - pad), behavior: 'smooth' });
    } else if (elRight > viewRight - pad) {
      container.scrollTo({
        left: Math.max(0, elRight - container.clientWidth + pad),
        behavior: 'smooth',
      });
    }
  }, [isSingleView, isZoomingIn, showFilmstrip, selectedPhoto?.id, filmstripPhotos]);

  // Persist user settings (folders, albums, thumbnail size, sort, extension filter, panel preferences)
  useEffect(() => {
    savePelagicSettings({
      thumbSize,
      sortBy: sortBy === 'relevance' ? 'date' : sortBy,
      sortOrder,
      showFilmstrip,
      albums,
      albumPhotoPaths,
      savedFolderPaths,
      selectedExts: Array.from(selectedExts),
      lastCatalogFilter: catalogFilter,
      catalogScrollByFilter: catalogScrollByFilterRef.current,
    });
  }, [thumbSize, sortBy, sortOrder, showFilmstrip, albums, albumPhotoPaths, savedFolderPaths, selectedExts, catalogFilter]);

  useEffect(() => {
    const flushScroll = () => {
      patchPelagicSettings({
        lastCatalogFilter: catalogFilter,
        catalogScrollByFilter: catalogScrollByFilterRef.current,
      });
    };
    window.addEventListener('beforeunload', flushScroll);
    return () => window.removeEventListener('beforeunload', flushScroll);
  }, [catalogFilter]);

  // Synchronize persisted album memberships onto loaded photos whenever photos or albumPhotoPaths update
  useEffect(() => {
    const entries = Object.entries(albumPhotoPaths);
    if (entries.length === 0) return;
    const keyToAlbums = new Map<string, string[]>();
    for (const [albumId, keys] of entries) {
      if (!Array.isArray(keys)) continue;
      for (const k of keys) {
        const list = keyToAlbums.get(k);
        if (list) list.push(albumId);
        else keyToAlbums.set(k, [albumId]);
      }
    }
    setPhotos((prev) => {
      let changed = false;
      const next = prev.map((p) => {
        const k = p.filePath || p.id;
        const desired = keyToAlbums.get(k) ?? SHARED_EMPTY_ALBUMS;
        const cur = p.albumIds ?? SHARED_EMPTY_ALBUMS;
        if (cur.length === desired.length && cur.every((id, idx) => id === desired[idx])) {
          return p;
        }
        changed = true;
        return { ...p, albumIds: desired };
      });
      return changed ? next : prev;
    });
  }, [albumPhotoPaths, photos.length]);

  // Reset transient per-photo UI state when switching photos (never leak disabled tools)
  useEffect(() => {
    setCropEditing(false);
    setZoomScale(1);
    setPan({ x: 0, y: 0 });
    setDisabledTools([]);
    setSelectedMaskId(null);
    setActivePresetId(null);
    prePresetEditsRef.current = null;
    setSingleContextMenu(null);
  }, [selectedId]);

  // Effective edits (respects per-tool Eye OFF toggles)
  const effectiveEdits = useMemo(() => {
    if (!selectedPhoto) return null;
    return applyDisabledToolsForRender(selectedPhoto.edits, disabledTools);
  }, [selectedPhoto, disabledTools]);

  // Initialize WebGL2 processor 1 frame after entering single view so GPU FLIP animation starts with 0ms stall
  const loadedPhotoIdRef = useRef<string | null>(null);
  const activeSelectedIdRef = useRef<string | null>(selectedId);
  activeSelectedIdRef.current = selectedId;
  const [renderedPhotoId, setRenderedPhotoId] = useState<string | null>(null);
  const [webglContextVersion, setWebglContextVersion] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !isSingleView) return;
    const onLost = (e: Event) => {
      e.preventDefault();
    };
    const onRestored = () => {
      setWebglContextVersion((v) => v + 1);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    };
  }, [isSingleView]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !isSingleView) {
      loadedImageRef.current = null;
      loadedPhotoIdRef.current = null;
      setRenderedPhotoId(null);
      return;
    }
    if (isZoomingIn) return;
    let disposed = false;
    let proc: WebGLProcessor | null = null;
    const rafId = requestAnimationFrame(() => {
      if (disposed || !canvasRef.current) return;
      try {
        proc = new WebGLProcessor(canvasRef.current);
      } catch (err) {
        console.error('WebGL init failed:', err);
        return;
      }
      if (selectedPhoto?.edits.lutCubeText) {
        try {
          proc.setCubeLut(
            parseCubeLut(selectedPhoto.edits.lutCubeText, selectedPhoto.edits.lutName || 'LUT'),
            true
          );
        } catch {
          proc.setCubeLut(null, false);
        }
      }
      processorRef.current = proc;
      if (
        loadedImageRef.current &&
        loadedPhotoIdRef.current === activeSelectedIdRef.current &&
        effectiveEdits
      ) {
        proc.setImage(loadedImageRef.current, 2048);
        proc.render(effectiveEdits, {
          exif: selectedPhoto?.exif,
          splitPos: splitCompare && !cropEditing ? splitPos : -1,
          showOriginal: showOriginalHold,
          highlightMaskId: showMaskOverlay ? selectedMaskId : null,
          cropEditing,
        });
        setRenderedPhotoId(loadedPhotoIdRef.current);
      }
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (proc) {
        proc.dispose();
        processorRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSingleView, isZoomingIn, webglContextVersion]);

  const [isLoadingFullRes, setIsLoadingFullRes] = useState(false);
  const editViewportRef = useRef<HTMLDivElement | null>(null);
  const [editViewportSize, setEditViewportSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });

  useEffect(() => {
    const el = editViewportRef.current;
    if (!el || !isSingleView) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setEditViewportSize({ w: rect.width, h: rect.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isSingleView, fullscreenPreview, inspectorTab, showFilmstrip]);

  // Compute exact viewport-fit CSS dimensions so 420px thumb and 2048px full-res never jump in size
  const editCanvasFitSize = useMemo(() => {
    const availW = Math.max(200, editViewportSize.w - 32);
    const availH = Math.max(160, editViewportSize.h - 32);
    if (editViewportSize.w === 0 || editViewportSize.h === 0) return null;
    const cachedAspect = selectedPhoto?.thumbnailUrl
      ? getCachedAspect(selectedPhoto.thumbnailUrl)
      : null;
    const rawAspect =
      renderedPhotoId === selectedPhoto?.id && imageAspect > 0
        ? imageAspect
        : cachedAspect ??
          (selectedPhoto?.exif.width && selectedPhoto?.exif.height
            ? selectedPhoto.exif.width / selectedPhoto.exif.height
            : 1.5);
    const rot90 = effectiveEdits?.rotate90 ?? selectedPhoto?.edits.rotate90 ?? 0;
    const baseAspect = rot90 === 90 || rot90 === 270 ? 1 / Math.max(0.05, rawAspect) : rawAspect;
    let displayAspect = baseAspect;
    if (selectedPhoto && !cropEditing) {
      const cr = selectedPhoto.edits.cropRect;
      if (cr && (cr.w < 0.999 || cr.h < 0.999)) {
        displayAspect = baseAspect * (cr.w / Math.max(0.01, cr.h));
      }
    }
    if (availW / availH > displayAspect) {
      return { w: Math.round(availH * displayAspect), h: Math.round(availH) };
    }
    return { w: Math.round(availW), h: Math.round(availW / Math.max(0.1, displayAspect)) };
  }, [editViewportSize, selectedPhoto, effectiveEdits?.rotate90, renderedPhotoId, imageAspect, cropEditing]);

  // Instant 2-phase WebGL image loader:
  // Phase 1: Render cached thumbnailUrl IMMEDIATELY (0ms, never cancelled!) so Edit canvas is never blank.
  // Phase 2: In parallel, stream full-res /photo?p=... and seamlessly upgrade WebGL texture when ready!
  useEffect(() => {
    if (!selectedPhoto || !effectiveEdits || !isSingleView || isZoomingIn) return;
    let cancelled = false;
    let fullLoaded = false;
    const photoId = selectedPhoto.id;

    // Immediately drop reference to any previous photo so it can never linger while the new photo loads
    if (loadedPhotoIdRef.current !== photoId) {
      loadedImageRef.current = null;
      loadedPhotoIdRef.current = null;
      setRenderedPhotoId(null);
    }

    const thumbSrc =
      (selectedPhoto.thumbnailUrl ? getCachedThumb(selectedPhoto.thumbnailUrl)?.blobUrl : null) ||
      selectedPhoto.thumbnailUrl ||
      selectedPhoto.objectUrl;
    const fullSrc =
      selectedPhoto.filePath && window.pelagicApi?.getPhotoUrl
        ? window.pelagicApi.getPhotoUrl(selectedPhoto.filePath)
        : selectedPhoto.objectUrl;

    const applyToWebGL = (img: HTMLImageElement, isFull: boolean) => {
      if (cancelled) return;
      if (!isFull && fullLoaded) return;
      if (isFull) fullLoaded = true;
      loadedImageRef.current = img;
      loadedPhotoIdRef.current = photoId;
      setImageAspect(img.naturalWidth / Math.max(1, img.naturalHeight));
      // Heal missing or thumbnail-sized stored dimensions when the full-resolution image loads
      if (isFull && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const curW = selectedPhoto.exif.width ?? 0;
        const curH = selectedPhoto.exif.height ?? 0;
        const shouldUpdateDims = !selectedPhoto.exif.isRaw
          ? curW !== img.naturalWidth || curH !== img.naturalHeight
          : img.naturalWidth > curW || img.naturalHeight > curH;
        if (shouldUpdateDims) {
          const nw = img.naturalWidth;
          const nh = img.naturalHeight;
          setPhotos((prev) =>
            prev.map((p) => {
              if (p.id !== photoId) return p;
              const updatedExif: ExifMetadata = { ...p.exif, width: nw, height: nh };
              if (p.filePath) {
                const dtMs = parseExifDateMs(updatedExif.dateTime) ?? 0;
                window.pelagicApi?.savePhotoMeta?.(
                  p.filePath,
                  nw,
                  nh,
                  dtMs,
                  JSON.stringify(updatedExif)
                );
              }
              return { ...p, exif: updatedExif };
            })
          );
        }
      }
      if (processorRef.current) {
        processorRef.current.setImage(img, 2048);
        processorRef.current.render(effectiveEdits, {
          exif: selectedPhoto.exif,
          splitPos: splitCompare && !cropEditing ? splitPos : -1,
          showOriginal: showOriginalHold,
          highlightMaskId: showMaskOverlay ? selectedMaskId : null,
          cropEditing,
        });
        setRenderedPhotoId(photoId);
        if (inspectorTab === 'tools' || inspectorTab === 'info') {
          setHistogram(processorRef.current.computeHistogram());
        }
      }
    };

    const cachedFull = fullSrc ? getCachedFullPhoto(fullSrc) : null;
    if (cachedFull) {
      setIsLoadingFullRes(false);
      applyToWebGL(cachedFull, true);
      return () => {
        cancelled = true;
      };
    }

    const needsFullUpgrade = Boolean(fullSrc && fullSrc !== thumbSrc);

    if (thumbSrc && needsFullUpgrade) {
      // Phase 1: show cached 420px thumb immediately
      loadImgElement(thumbSrc)
        .then((img) => applyToWebGL(img, false))
        .catch(() => {});
      // Phase 2: stream full-res for the active photo only (dedicated NAS bandwidth)
      setIsLoadingFullRes(true);
      loadFullPhoto(fullSrc)
        .then((fullImg) => {
          if (cancelled) return;
          applyToWebGL(fullImg, true);
          setIsLoadingFullRes(false);
          setPhotos((prev) =>
            prev.map((p) =>
              p.id === photoId ? { ...p, objectUrl: fullSrc, fullResLoaded: true } : p
            )
          );
        })
        .catch((err) => {
          console.error('Full-res load error:', err);
          if (!cancelled) {
            setIsLoadingFullRes(false);
            flashStatus(
              tLang(
                `画像を読み込めませんでした（ファイルが移動・削除された可能性があります）: ${selectedPhoto.name}`,
                `Failed to load photo (file may have been moved or deleted): ${selectedPhoto.name}`
              ),
              'warning',
              4000
            );
          }
        });
    } else if (fullSrc || thumbSrc) {
      setIsLoadingFullRes(false);
      (fullSrc ? loadFullPhoto(fullSrc) : loadImgElement(thumbSrc))
        .then((img) => applyToWebGL(img, true))
        .catch((err) => {
          console.error('Photo load error:', err);
          if (!cancelled) {
            flashStatus(
              tLang(
                `画像を読み込めませんでした（ファイルが移動・削除された可能性があります）: ${selectedPhoto.name}`,
                `Failed to load photo (file may have been moved or deleted): ${selectedPhoto.name}`
              ),
              'warning',
              4000
            );
          }
        });
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPhoto?.id, isSingleView, isZoomingIn]);

  // On-demand EXIF hydration for the selected photo + persist to SQLite catalog.db
  const exifFetchedSetRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (
      !selectedPhoto ||
      !selectedPhoto.filePath ||
      !window.pelagicApi?.supportsBinaryMedia ||
      !window.pelagicApi.loadPhotoMeta
    ) {
      return;
    }
    const fp = selectedPhoto.filePath;
    const needsEmbeddedRafLens =
      fp.toLowerCase().endsWith('.raf') && !selectedPhoto.exif.embeddedLens;
    const needsCameraProfile =
      Boolean(
        selectedPhoto.exif.make &&
          /fuji|sony|nikon|canon|panasonic/i.test(selectedPhoto.exif.make)
      ) && !selectedPhoto.exif.filmSimulationTag;
    const maxStoredDim = Math.max(selectedPhoto.exif.width ?? 0, selectedPhoto.exif.height ?? 0);
    const needsRealDims = maxStoredDim === 0 || maxStoredDim <= 800;
    const hasBasicExif = Boolean(selectedPhoto.exif.dateTime || selectedPhoto.exif.iso);
    if (
      exifFetchedSetRef.current.has(fp) ||
      (hasBasicExif && !needsEmbeddedRafLens && !needsCameraProfile && !needsRealDims)
    ) {
      return;
    }
    exifFetchedSetRef.current.add(fp);
    const targetId = selectedPhoto.id;
    let cancelled = false;
    window.pelagicApi
      .loadPhotoMeta(fp)
      .then((meta) => {
        if (cancelled) return;
        let parsedExif: Partial<ExifMetadata> = {};
        if (meta.nativeExif) {
          parsedExif = meta.nativeExif as Partial<ExifMetadata>;
          if (meta.exifBase64) {
            const bin = atob(meta.exifBase64);
            const head = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) head[j] = bin.charCodeAt(j);
            const profile = parseExifFromTiffHeader(head).filmSimulationTag;
            if (profile) parsedExif = { ...parsedExif, filmSimulationTag: profile };
          }
        } else if (meta.exifBase64) {
          const bin = atob(meta.exifBase64);
          const bytes = new Uint8Array(bin.length);
          for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
          parsedExif = parseFujifilmRafBuffer(bytes.buffer, meta.name).exif;
        } else {
          return;
        }
        const exif: ExifMetadata = {
          ...parsedExif,
          width: meta.width ?? parsedExif.width,
          height: meta.height ?? parsedExif.height,
          isRaw: isRawFilePath(fp) || Boolean(parsedExif.isRaw),
          rawEngine: meta.rawEngine ?? parsedExif.rawEngine ?? 'standard',
          embeddedLens: meta.embeddedLens ?? parsedExif.embeddedLens,
        };
        const dtMs = parseExifDateMs(exif.dateTime) ?? 0;
        window.pelagicApi?.savePhotoMeta?.(
          fp,
          exif.width ?? 0,
          exif.height ?? 0,
          dtMs,
          JSON.stringify(exif)
        );
        setPhotos((prev) =>
          prev.map((p) => {
            if (p.id !== targetId) return p;
            const validNewGps =
              typeof exif.gpsLat === 'number' &&
              typeof exif.gpsLon === 'number' &&
              Number.isFinite(exif.gpsLat) &&
              Number.isFinite(exif.gpsLon) &&
              (exif.gpsLat !== 0 || exif.gpsLon !== 0);
            return {
              ...p,
              // Keep current list position stable on click (dtMs is persisted to SQLite for future loads,
              // avoiding sudden teleportation/disappearance under the user's cursor!)
              addedAt: p.addedAt > 0 ? p.addedAt : dtMs > 0 ? dtMs : p.addedAt,
              exif: {
                ...exif,
                width: exif.width ?? p.exif.width,
                height: exif.height ?? p.exif.height,
                gpsLat: validNewGps ? exif.gpsLat : p.exif.gpsLat,
                gpsLon: validNewGps ? exif.gpsLon : p.exif.gpsLon,
                locationName: p.exif.locationName,
              },
            };
          })
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedPhoto?.id, selectedPhoto?.filePath]);

  // Sync auxiliary textures & per-photo .cube LUT (never leaks Photo A's LUT onto Photo B!)
  useEffect(() => {
    const proc = processorRef.current;
    if (!proc || !selectedPhoto || !effectiveEdits || !isSingleView) return;
    let cancelled = false;
    if (selectedPhoto.edits.lutCubeText) {
      try {
        proc.setCubeLut(
          parseCubeLut(selectedPhoto.edits.lutCubeText, selectedPhoto.edits.lutName || 'LUT'),
          true
        );
      } catch {
        proc.setCubeLut(null, false);
      }
    } else {
      proc.setCubeLut(null, false);
    }
    if (!cancelled && loadedImageRef.current) {
      proc.render(effectiveEdits, {
        exif: selectedPhoto.exif,
        splitPos: splitCompare && !cropEditing ? splitPos : -1,
        showOriginal: showOriginalHold,
        highlightMaskId: showMaskOverlay ? selectedMaskId : null,
        cropEditing,
      });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedPhoto?.id,
    selectedPhoto?.edits.lutCubeText,
    isSingleView,
  ]);

  // 2-stage preview render: fast 0.625x (1280px) during slider drag -> crisp 1.0x (2048px) 140ms after release!
  const fullRefineTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!effectiveEdits || !processorRef.current || !loadedImageRef.current || !isSingleView) {
      return;
    }
    if (renderRafRef.current) cancelAnimationFrame(renderRafRef.current);
    if (fullRefineTimerRef.current) window.clearTimeout(fullRefineTimerRef.current);

    const optsBase = {
      exif: selectedPhoto?.exif,
      splitPos: splitCompare && !cropEditing ? splitPos : -1,
      showOriginal: showOriginalHold,
      highlightMaskId: showMaskOverlay ? selectedMaskId : null,
      cropEditing,
    };

    renderRafRef.current = requestAnimationFrame(() => {
      if (!processorRef.current) return;
      processorRef.current.render(effectiveEdits, { ...optsBase, draftScale: 0.625 });
    });

    fullRefineTimerRef.current = window.setTimeout(() => {
      if (!processorRef.current) return;
      processorRef.current.render(effectiveEdits, { ...optsBase, draftScale: 1.0 });
    }, 140);

    if (inspectorTab === 'tools' || inspectorTab === 'info') {
      if (histTimerRef.current) window.clearTimeout(histTimerRef.current);
      histTimerRef.current = window.setTimeout(() => {
        if (processorRef.current) setHistogram(processorRef.current.computeHistogram());
      }, 260);
    }
  }, [
    effectiveEdits,
    selectedPhoto?.exif,
    splitCompare,
    splitPos,
    showOriginalHold,
    selectedMaskId,
    showMaskOverlay,
    cropEditing,
    inspectorTab,
    isSingleView,
  ]);

  // Capture a crisp 420px edited preview thumbnail (persisted in IndexedDB) shortly after edits settle
  useEffect(() => {
    const activeKey =
      isSingleView && selectedPhoto ? selectedPhoto.filePath || selectedPhoto.id : null;
    setActiveEditingPhotoKey(activeKey);
    return () => {
      setActiveEditingPhotoKey(null);
    };
  }, [isSingleView, selectedPhoto?.filePath, selectedPhoto?.id]);

  useEffect(() => {
    if (!isSingleView || !selectedPhoto || renderedPhotoId !== selectedPhoto.id) return;
    const photoKey = selectedPhoto.filePath || selectedPhoto.id;
    const edits = selectedPhoto.edits;
    if (!hasNonDefaultEdits(edits)) {
      clearEditedThumb(photoKey);
      return;
    }
    const timer = window.setTimeout(() => {
      const proc = processorRef.current;
      const canvas = canvasRef.current;
      if (!proc || !canvas) return;
      if (splitCompare || showOriginalHold || cropEditing) {
        // Render clean final frame briefly for snapshot, then restore preview overlay state
        proc.render(edits, {
          exif: selectedPhoto.exif,
          splitPos: -1,
          showOriginal: false,
          highlightMaskId: null,
          cropEditing: false,
        });
        captureEditedThumbFromCanvas(photoKey, edits, canvas);
        proc.render(effectiveEdits ?? edits, {
          exif: selectedPhoto.exif,
          splitPos: splitCompare && !cropEditing ? splitPos : -1,
          showOriginal: showOriginalHold,
          highlightMaskId: showMaskOverlay ? selectedMaskId : null,
          cropEditing,
        });
      } else {
        captureEditedThumbFromCanvas(photoKey, edits, canvas);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    isSingleView,
    selectedPhoto,
    renderedPhotoId,
    effectiveEdits,
    splitCompare,
    splitPos,
    showOriginalHold,
    cropEditing,
    showMaskOverlay,
    selectedMaskId,
  ]);

  const updateEdits = useCallback(
    (patch: Partial<EditParams>, preservePreset = false) => {
      const targetId = activeSelectedIdRef.current;
      if (!targetId) return;
      if (!preservePreset) {
        setActivePresetId(null);
        prePresetEditsRef.current = null;
      }
      const baseEdits =
        draftEditsRef.current?.photoId === targetId
          ? draftEditsRef.current.edits
          : photoByIdRef.current.get(targetId)?.edits;
      if (!baseEdits) return;
      const next = { photoId: targetId, edits: { ...baseEdits, ...patch } };
      draftEditsRef.current = next;
      setDraftEdits(next);
    },
    []
  );

  // Commit history & persist the LATEST edits (even when called synchronously right after updateEdits!)
  const commitHistory = useCallback(() => {
    const targetId = activeSelectedIdRef.current;
    if (!targetId) return;
    const pending = draftEditsRef.current;
    const committedEdits = pending && pending.photoId === targetId ? pending.edits : null;
    if (pending && pending.photoId === targetId) {
      draftEditsRef.current = null;
      setDraftEdits(null);
    }
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id !== targetId) return p;
        const latestEdits = committedEdits ?? p.edits;
        if (p.filePath) {
          persistPhotoEditsForPath(p.filePath, latestEdits);
        }
        const nextHistory = [
          ...p.history.slice(0, p.historyIndex + 1),
          structuredClone(latestEdits),
        ].slice(-40);
        return { ...p, edits: latestEdits, history: nextHistory, historyIndex: nextHistory.length - 1 };
      })
    );
  }, []);

  // Auto-flush any uncommitted draft edits when switching photos or leaving Single Edit View
  useEffect(() => {
    const pending = draftEditsRef.current;
    if (!pending) return;
    if (viewMode !== 'single' || pending.photoId !== selectedId) {
      draftEditsRef.current = null;
      setDraftEdits(null);
      setPhotos((prev) =>
        prev.map((p) => {
          if (p.id !== pending.photoId) return p;
          if (p.filePath) persistPhotoEditsForPath(p.filePath, pending.edits);
          const nextHistory = [
            ...p.history.slice(0, p.historyIndex + 1),
            structuredClone(pending.edits),
          ].slice(-40);
          return { ...p, edits: pending.edits, history: nextHistory, historyIndex: nextHistory.length - 1 };
        })
      );
    }
  }, [selectedId, viewMode]);

  const handleUndo = useCallback(() => {
    if (!selectedPhoto || selectedPhoto.historyIndex <= 0) return;
    draftEditsRef.current = null;
    setDraftEdits(null);
    const targetId = selectedPhoto.id;
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id !== targetId || p.historyIndex <= 0) return p;
        const idx = p.historyIndex - 1;
        const restored = structuredClone(p.history[idx]);
        if (p.filePath) {
          persistPhotoEditsForPath(p.filePath, restored);
        }
        return { ...p, historyIndex: idx, edits: restored };
      })
    );
  }, [selectedPhoto]);

  const handleRedo = useCallback(() => {
    if (!selectedPhoto || selectedPhoto.historyIndex >= selectedPhoto.history.length - 1) return;
    draftEditsRef.current = null;
    setDraftEdits(null);
    const targetId = selectedPhoto.id;
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id !== targetId || p.historyIndex >= p.history.length - 1) return p;
        const idx = p.historyIndex + 1;
        const restored = structuredClone(p.history[idx]);
        if (p.filePath) {
          persistPhotoEditsForPath(p.filePath, restored);
        }
        return { ...p, historyIndex: idx, edits: restored };
      })
    );
  }, [selectedPhoto]);

  const handleResetAll = useCallback(() => {
    if (!selectedPhoto) return;
    draftEditsRef.current = null;
    setDraftEdits(null);
    const fresh = createDefaultEdits();
    if (selectedPhoto.filePath) {
      persistPhotoEditsForPath(selectedPhoto.filePath, fresh);
    }
    processorRef.current?.setCubeLut(null, false);
    setActivePresetId(null);
    prePresetEditsRef.current = null;
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id !== selectedPhoto.id) return p;
        const nextHistory = [
          ...p.history.slice(0, p.historyIndex + 1),
          structuredClone(fresh),
        ].slice(-40);
        return { ...p, edits: fresh, history: nextHistory, historyIndex: nextHistory.length - 1 };
      })
    );
    setSelectedMaskId(null);
    setDisabledTools([]);
    flashStatus(tLang('すべての調整をデフォルト値にリセットしました', 'All edits reset'));
  }, [selectedPhoto, flashStatus]);

  const clearActivePreset = useCallback(() => {
    if (!selectedPhoto || !activePresetId) return;
    const base = prePresetEditsRef.current
      ? structuredClone(prePresetEditsRef.current)
      : createDefaultEdits();
    // Preserve current crop/rotation geometry when removing a preset
    base.cropRect = selectedPhoto.edits.cropRect;
    base.rotation = selectedPhoto.edits.rotation;
    base.rotate90 = selectedPhoto.edits.rotate90;
    base.flipH = selectedPhoto.edits.flipH;
    base.flipV = selectedPhoto.edits.flipV;
    base.aspectRatio = selectedPhoto.edits.aspectRatio;
    prePresetEditsRef.current = null;
    setActivePresetId(null);
    setPresetAmount(100);
    updateEdits(base, false);
    commitHistory();
  }, [selectedPhoto, activePresetId, updateEdits, commitHistory]);

  const handleMoveToTrash = useCallback(
    (targetIds?: string[]) => {
      const ids =
        targetIds && targetIds.length > 0
          ? targetIds
          : selectedIds.length > 0
            ? selectedIds
            : selectedPhoto
              ? [selectedPhoto.id]
              : [];
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const curIdx = selectedPhoto ? navPhotos.findIndex((p) => p.id === selectedPhoto.id) : -1;
      let nextId: string | null = null;
      if (curIdx >= 0) {
        for (let i = curIdx + 1; i < navPhotos.length; i++) {
          if (!idSet.has(navPhotos[i].id)) {
            nextId = navPhotos[i].id;
            break;
          }
        }
        if (!nextId) {
          for (let i = curIdx - 1; i >= 0; i--) {
            if (!idSet.has(navPhotos[i].id)) {
              nextId = navPhotos[i].id;
              break;
            }
          }
        }
      }
      if (!nextId) {
        nextId = navPhotos.find((p) => !idSet.has(p.id))?.id ?? null;
      }

      const trashedPaths: string[] = [];
      for (const p of photosRef.current) {
        if (idSet.has(p.id) && p.filePath) trashedPaths.push(p.filePath);
      }
      if (trashedPaths.length > 0 && window.pelagicApi?.setPhotosTrashed) {
        void window.pelagicApi.setPhotosTrashed(trashedPaths, 1);
      }

      setPhotos((prev) =>
        prev.map((p) => (idSet.has(p.id) ? { ...p, trashed: true } : p))
      );
      setSelectedId(nextId);
      setSelectedIds(nextId ? [nextId] : []);
      if (!nextId && viewMode === 'single') {
        setViewMode('catalog');
      }
      flashStatus(
        ids.length > 1 ? tLang(`${ids.length} 枚をゴミ箱へ移動しました`, `Moved ${ids.length} photos to Trash`) : tLang('写真をゴミ箱へ移動しました', 'Moved to Trash')
      );
    },
    [selectedIds, selectedPhoto, navPhotos, viewMode, flashStatus]
  );

  const handleRestorePhotos = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const paths: string[] = [];
      for (const p of photosRef.current) {
        if (idSet.has(p.id) && p.filePath) paths.push(p.filePath);
      }
      if (paths.length > 0 && window.pelagicApi?.setPhotosTrashed) {
        void window.pelagicApi.setPhotosTrashed(paths, 0);
      }
      setPhotos((prev) => prev.map((p) => (idSet.has(p.id) ? { ...p, trashed: false } : p)));
      flashStatus(ids.length > 1 ? tLang(`${ids.length} 枚の写真を復元しました`, `Restored ${ids.length} photos`) : tLang('写真を復元しました', 'Photo restored'));
    },
    [flashStatus]
  );

  const handleRestorePhoto = useCallback(
    (id: string) => {
      handleRestorePhotos([id]);
    },
    [handleRestorePhotos]
  );

  const handleRestoreAllTrash = useCallback(() => {
    const paths = photosRef.current
      .filter((p) => p.trashed && p.filePath)
      .map((p) => p.filePath!);
    if (paths.length > 0 && window.pelagicApi?.setPhotosTrashed) {
      void window.pelagicApi.setPhotosTrashed(paths, 0);
    }
    setPhotos((prev) => prev.map((p) => (p.trashed ? { ...p, trashed: false } : p)));
    flashStatus(tLang('ゴミ箱の写真をすべて復元しました', 'Restored all photos from Trash'));
  }, [flashStatus]);

  // Resolve zoom-in destination rect synchronously from actual editViewportRef DOM bounds before first paint
  // (exact match with editCanvasFitSize regardless of filmstrip height, drawer handle, sidebar width, or fullscreen)
  useLayoutEffect(() => {
    if (!zoomAnim || zoomAnim.mode !== 'in' || zoomAnim.to || viewMode !== 'single') return;
    const vpEl = editViewportRef.current;
    const vpRect = vpEl?.getBoundingClientRect();
    if (vpRect && vpRect.width >= 40 && vpRect.height >= 40) {
      const availW = Math.max(40, vpRect.width - 32);
      const availH = Math.max(40, vpRect.height - 32);
      const aspect = Math.max(0.05, zoomAnim.aspect ?? 1.5);
      let w = availW;
      let h = availW / aspect;
      if (h > availH) {
        h = availH;
        w = availH * aspect;
      }
      setEditViewportSize({ w: vpRect.width, h: vpRect.height });
      setZoomAnim((prev) =>
        prev && prev.mode === 'in'
          ? {
              ...prev,
              to: {
                left: vpRect.left + (vpRect.width - w) / 2,
                top: vpRect.top + (vpRect.height - h) / 2,
                width: w,
                height: h,
              },
            }
          : prev
      );
    } else {
      setZoomAnim(null);
    }
  }, [zoomAnim, viewMode]);

  // Resolve return target thumbnail rect synchronously before first paint when zooming out to catalog
  useLayoutEffect(() => {
    if (!zoomAnim || zoomAnim.mode !== 'out' || zoomAnim.to || viewMode !== 'catalog') return;
    const thumbEl = document.querySelector(
      `img[data-photo-id="${CSS.escape(zoomAnim.photoId)}"]`
    ) as HTMLElement | null;
    const rect = thumbEl?.getBoundingClientRect();
    if (rect && rect.width >= 8 && rect.height >= 8) {
      setZoomAnim((prev) =>
        prev && prev.mode === 'out'
          ? {
              ...prev,
              to: {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
              },
            }
          : prev
      );
    } else {
      setZoomAnim(null);
    }
  }, [zoomAnim, viewMode]);

  // Synchronize direct Edit <-> Catalog GPU crossfade with FlipZoomOverlay (zero dark flash!)
  useLayoutEffect(() => {
    const el = editLayerRef.current;
    if (!el || !zoomAnim || zoomAnim.settled) return;
    const duration = zoomAnim.mode === 'in' ? 200 : 180;
    const anim = el.animate(
      zoomAnim.mode === 'in'
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 1 }, { opacity: 0 }],
      {
        duration,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );
    return () => {
      anim.cancel();
    };
  }, [zoomAnim?.mode, zoomAnim?.photoId, zoomAnim?.settled]);

  // Dismiss settled zoom-in overlay as soon as WebGL paints its first frame (with 220ms fallback)
  useEffect(() => {
    if (!zoomAnim || zoomAnim.mode !== 'in' || !zoomAnim.settled) return;
    if (renderedPhotoId === zoomAnim.photoId) {
      const rafId = requestAnimationFrame(() => setZoomAnim(null));
      return () => cancelAnimationFrame(rafId);
    }
    const timer = window.setTimeout(() => setZoomAnim(null), 220);
    return () => window.clearTimeout(timer);
  }, [zoomAnim, renderedPhotoId]);

  const openPhotoWithZoom = useCallback(
    (id: string, sourceRect?: DOMRect, naturalAspect?: number) => {
      const target = photos.find((p) => p.id === id);
      if (target?.trashed) {
        flashStatus(tLang('ゴミ箱内の写真は復元してから編集してください', 'Restore photo from Trash before editing'));
        return;
      }
      setSelectedId(id);
      setSelectedIds([id]);
      let resolvedRect = sourceRect;
      let resolvedAspect = naturalAspect;
      if (!resolvedRect) {
        try {
          const escapedId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"');
          const imgEl = document.querySelector<HTMLImageElement>(`img[data-photo-id="${escapedId}"]`);
          if (imgEl) {
            const r = imgEl.getBoundingClientRect();
            if (r.width >= 8 && r.height >= 8) {
              resolvedRect = r;
              if (!resolvedAspect && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
                resolvedAspect = imgEl.naturalWidth / imgEl.naturalHeight;
              }
            }
          }
        } catch {
          // ignore selector errors
        }
      }
      if (!target || !resolvedRect || resolvedRect.width < 8 || resolvedRect.height < 8) {
        setViewMode('single');
        return;
      }

      const fromRect: FlipRect = {
        left: resolvedRect.left,
        top: resolvedRect.top,
        width: resolvedRect.width,
        height: resolvedRect.height,
      };
      lastThumbRectRef.current = { photoId: id, rect: fromRect };

      const cr = target.edits.cropRect || { x: 0, y: 0, w: 1, h: 1 };
      const rawBaseAspect =
        resolvedAspect && resolvedAspect > 0
          ? resolvedAspect
          : resolvedRect.width / Math.max(1, resolvedRect.height);
      const rot90 = target.edits.rotate90 ?? 0;
      const baseAspect =
        rot90 === 90 || rot90 === 270 ? 1 / Math.max(0.05, rawBaseAspect) : rawBaseAspect;
      const effectiveAspect = baseAspect * (Math.max(0.05, cr.w) / Math.max(0.05, cr.h));

      const targetKey = target.filePath || target.id;
      const editedZoomUrl = hasNonDefaultEdits(target.edits)
        ? getEditedThumb(targetKey, computeEditsSignature(target.edits))?.blobUrl
        : null;
      const zoomSrc =
        editedZoomUrl ||
        (target.thumbnailUrl ? getCachedThumb(target.thumbnailUrl)?.blobUrl : null) ||
        target.thumbnailUrl;
      // Direct GPU crossfade of Edit view over Catalog view synchronized with photo FLIP zoom!
      // Destination rect (`to`) is resolved synchronously in useLayoutEffect from actual editViewportRef bounds.
      setZoomAnim({
        mode: 'in',
        photoId: id,
        src: zoomSrc,
        from: fromRect,
        to: null,
        settled: false,
        aspect: effectiveAspect,
      });
      setViewMode('single');
    },
    [photos, flashStatus]
  );

  const closeToCatalogWithZoom = useCallback(() => {
    setCropEditing(false);
    setFullscreenPreview(false);
    if (viewMode !== 'single' || !selectedPhoto) {
      setViewMode('catalog');
      return;
    }
    const canvas = canvasRef.current;
    const fromRect = canvas?.getBoundingClientRect();
    if (!canvas || !fromRect || fromRect.width < 16 || fromRect.height < 16) {
      setViewMode('catalog');
      return;
    }

    // Ultra-fast snapshot: reuse cached Blob URL if unedited (0ms), or tiny 480px copy if edited (~1ms vs 60ms)
    let snapshotSrc =
      (selectedPhoto.thumbnailUrl ? getCachedThumb(selectedPhoto.thumbnailUrl)?.blobUrl : null) ||
      selectedPhoto.thumbnailUrl;
    if (selectedPhoto.historyIndex > 0 || hasNonDefaultEdits(selectedPhoto.edits)) {
      try {
        const s = Math.min(1, 480 / Math.max(canvas.width, canvas.height));
        const tmp = document.createElement('canvas');
        tmp.width = Math.max(1, Math.round(canvas.width * s));
        tmp.height = Math.max(1, Math.round(canvas.height * s));
        tmp.getContext('2d')!.drawImage(canvas, 0, 0, tmp.width, tmp.height);
        snapshotSrc = tmp.toDataURL('image/jpeg', 0.85);
      } catch {
        // fallback to thumbnailUrl
      }
    }

    const photoId = selectedPhoto.id;
    // CatalogView stays mounted behind Edit view, so we can query the live thumbnail rect immediately!
    const thumbEl = document.querySelector(
      `img[data-photo-id="${CSS.escape(photoId)}"]`
    ) as HTMLElement | null;
    const liveRect = thumbEl?.getBoundingClientRect();
    const targetTo: FlipRect | null =
      liveRect && liveRect.width >= 8 && liveRect.height >= 8
        ? {
            left: liveRect.left,
            top: liveRect.top,
            width: liveRect.width,
            height: liveRect.height,
          }
        : lastThumbRectRef.current?.photoId === photoId
          ? lastThumbRectRef.current.rect
          : null;

    if (!targetTo) {
      setViewMode('catalog');
      return;
    }

    setZoomAnim({
      mode: 'out',
      photoId,
      src: snapshotSrc,
      from: {
        left: fromRect.left,
        top: fromRect.top,
        width: fromRect.width,
        height: fromRect.height,
      },
      to: targetTo,
      settled: false,
    });
  }, [viewMode, selectedPhoto]);

  const navigatePhoto = useCallback(
    (delta: number) => {
      if (!navPhotos.length) return;
      const idx = navPhotos.findIndex((p) => p.id === selectedPhoto?.id);
      const nextIdx =
        idx >= 0
          ? (idx + delta + navPhotos.length) % navPhotos.length
          : delta >= 0
            ? 0
            : navPhotos.length - 1;
      const nextId = navPhotos[nextIdx].id;
      setSelectedId(nextId);
      setSelectedIds([nextId]);
    },
    [navPhotos, selectedPhoto?.id]
  );

  // Comprehensive Keyboard Shortcuts
  useEffect(() => {
    const isTyping = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type.toLowerCase();
        // Range sliders & checkboxes/buttons are NOT text-entry fields (so / and Ctrl+Z work right after dragging Exposure!)
        if (
          type === 'range' ||
          type === 'checkbox' ||
          type === 'radio' ||
          type === 'button' ||
          type === 'submit' ||
          type === 'file'
        ) {
          return false;
        }
        return true;
      }
      return tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && (key === 'f' || key === 'k')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (isTyping(e.target)) return;

      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (mod && (key === 'y' || (e.shiftKey && key === 'z'))) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod && e.key === 'Enter') {
        e.preventDefault();
        handleResetAll();
        return;
      }
      if (mod && key === 'r' && isSingleView && selectedPhoto && !selectedPhoto.trashed) {
        e.preventDefault();
        const cur = selectedPhoto.edits.rotate90 ?? 0;
        const delta = e.shiftKey ? -90 : 90;
        const next = (((cur + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
        updateEdits({ rotate90: next });
        commitHistory();
        return;
      }
      if (mod && key === 'e') {
        e.preventDefault();
        if (selectedPhoto) setExportTargets([selectedPhoto]);
        return;
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoomScale((z) => Math.min(4, +(z + 0.25).toFixed(2)));
        return;
      }
      if (mod && e.key === '-') {
        e.preventDefault();
        setZoomScale((z) => {
          const nz = Math.max(0.5, +(z - 0.25).toFixed(2));
          if (nz <= 1) setPan({ x: 0, y: 0 });
          return nz;
        });
        return;
      }
      if (mod && e.key === ',') {
        e.preventDefault();
        setShowSettings((prev) => !prev);
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        setZoomScale(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      if (mod && e.key === '1') {
        e.preventDefault();
        setZoomScale(2);
        return;
      }

      if (isTyping(e.target)) return;

      if (mod && key === 'c' && selectedPhoto && hasNonDefaultEdits(selectedPhoto.edits)) {
        e.preventDefault();
        setCopiedEdits(structuredClone(selectedPhoto.edits));
        flashStatus(tLang('調整をコピーしました', 'Edits copied'));
        return;
      }
      if (mod && key === 'v' && selectedPhoto && copiedEdits) {
        e.preventDefault();
        const pasted = structuredClone(copiedEdits);
        updateEdits(pasted);
        commitHistory();
        flashStatus(tLang('調整をペーストしました', 'Edits pasted'));
        return;
      }

      if (e.key === 'Escape') {
        if (showSettings) setShowSettings(false);
        else if (showShortcuts) setShowShortcuts(false);
        else if (exportTargets) setExportTargets(null);
        else if (singleContextMenu) setSingleContextMenu(null);
        else if (viewMode === 'catalog' && selectedIds.length > 1) {
          setSelectedIds([]);
          setSelectedId(null);
        } else if (similarSourcePhoto && viewMode === 'catalog') setSimilarSourcePhoto(null);
        else if (cropEditing) setCropEditing(false);
        else if (fullscreenPreview) setFullscreenPreview(false);
        else if (viewMode === 'single') closeToCatalogWithZoom();
      } else if (
        e.key === '\\' ||
        ((e.key === '/' || e.code === 'Slash') && !e.shiftKey) ||
        e.code === 'Backslash' ||
        e.code === 'IntlYen'
      ) {
        e.preventDefault();
        setShowOriginalHold(true);
      } else if (e.key === ';') {
        e.preventDefault();
        setSplitCompare((s) => !s);
      } else if (key === 'c') {
        e.preventDefault();
        if (selectedPhoto?.trashed) {
          flashStatus(tLang('ゴミ箱内の写真は復元してから編集してください', 'Restore photo from Trash before editing'));
          return;
        }
        if (viewMode === 'catalog') setViewMode('single');
        setInspectorTab('tools');
        setCropEditing((v) => !v);
      } else if (e.key === 'Enter' && cropEditing) {
        e.preventDefault();
        setCropEditing(false);
      } else if (e.key === 'Enter' && viewMode === 'catalog' && selectedPhoto && !selectedPhoto.trashed && !selectedPhoto.loading) {
        e.preventDefault();
        openPhotoWithZoom(selectedPhoto.id);
      } else if (key === 'x' && cropEditing && selectedPhoto) {
        e.preventDefault();
        const cr = selectedPhoto.edits.cropRect;
        const nextW = Math.min(1, cr.h / Math.max(0.2, imageAspect));
        const nextH = Math.min(1, cr.w * imageAspect);
        updateEdits({
          cropRect: { x: (1 - nextW) / 2, y: (1 - nextH) / 2, w: nextW, h: nextH },
        });
        commitHistory();
      } else if (key === 'f') {
        e.preventDefault();
        setFullscreenPreview((v) => !v);
      } else if (key === 'g') {
        closeToCatalogWithZoom();
      } else if (key === 'e') {
        if (selectedPhoto?.trashed) {
          flashStatus(tLang('ゴミ箱内の写真は復元してから編集してください', 'Restore photo from Trash before editing'));
          return;
        }
        setViewMode('single');
        setInspectorTab('tools');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigatePhoto(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigatePhoto(-1);
      } else if (e.key === '+' || e.key === '=') {
        setZoomScale((z) => Math.min(4, +(z + 0.25).toFixed(2)));
      } else if (e.key === '-') {
        setZoomScale((z) => {
          const nz = Math.max(0.5, +(z - 0.25).toFixed(2));
          if (nz <= 1) setPan({ x: 0, y: 0 });
          return nz;
        });
      } else if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        setShowShortcuts((v) => !v);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !(viewMode === 'catalog' && catalogFilter.type === 'trash')
      ) {
        e.preventDefault();
        handleMoveToTrash();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.key === '\\' ||
        e.key === '/' ||
        e.code === 'Slash' ||
        e.code === 'Backslash' ||
        e.code === 'IntlYen'
      ) {
        setShowOriginalHold(false);
      }
    };
    const onBlur = () => setShowOriginalHold(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    handleUndo,
    handleRedo,
    handleResetAll,
    selectedPhoto,
    selectedIds,
    copiedEdits,
    cropEditing,
    imageAspect,
    viewMode,
    navigatePhoto,
    showShortcuts,
    exportTargets,
    singleContextMenu,
    fullscreenPreview,
    closeToCatalogWithZoom,
    catalogFilter,
    handleMoveToTrash,
    updateEdits,
    commitHistory,
    flashStatus,
  ]);

  // Per-Photo LUT & Overlay
  const handleLoadCubeLut = async (file: File) => {
    try {
      const cubeText = await file.text();
      const parsed = parseCubeLut(cubeText, file.name);
      processorRef.current?.setCubeLut(parsed, true);
      updateEdits({ lutName: parsed.title, lutCubeText: cubeText, lutAmount: 80 });
      commitHistory();
    } catch (e) {
      flashStatus(tLang(`LUT エラー: ${String(e)}`, `LUT error: ${String(e)}`));
    }
  };

  const handleClearCubeLut = () => {
    processorRef.current?.setCubeLut(null, false);
    updateEdits({ lutName: null, lutCubeText: null });
    commitHistory();
  };

  // Import files: streams photos 1-by-1 asynchronously so UI stays 60fps responsive even for 100+ photos
  const handleImportFiles = useCallback(
    async (fileList: FileList | File[], folderLabel?: string) => {
      const supported = new Set([...RAW_EXT_SET, '.jpg', '.jpeg', '.png', '.webp']);
      const files = Array.from(fileList).filter((f) => {
        const dot = f.name.lastIndexOf('.');
        const ext = dot >= 0 ? f.name.slice(dot).toLowerCase() : '';
        return supported.has(ext) || f.type.startsWith('image/');
      });
      if (!files.length) {
        flashStatus(tLang('対応する画像ファイル（RAW / JPG / PNG / WebP）が見つかりませんでした', 'No supported image files (RAW / JPG / PNG / WebP) found'));
        return;
      }
      let addedCount = 0;
      const total = files.length;
      for (let i = 0; i < total; i++) {
        const file = files[i];
        flashStatus(tLang(`読み込み中 (${i + 1} / ${total}): ${file.name}`, `Loading (${i + 1} / ${total}): ${file.name}`));
        try {
          const buf = await file.arrayBuffer();
          const parsed = parseFujifilmRafBuffer(buf, file.name);
          let objectUrl: string;
          if (parsed.isRaf && parsed.jpegBytes) {
            const copy = new Uint8Array(parsed.jpegBytes.byteLength);
            copy.set(parsed.jpegBytes);
            objectUrl = URL.createObjectURL(new Blob([copy], { type: 'image/jpeg' }));
          } else {
            objectUrl = URL.createObjectURL(file);
          }
          const thumbUrl = await createLightweightThumbnailUrl(objectUrl, 420);
          const edits = createDefaultEdits();
          const item: PhotoItem = {
            id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            folderName: folderLabel || tLang('インポート済み', 'Imported'),
            fullResLoaded: true,
            objectUrl,
            thumbnailUrl: thumbUrl,
            exif: parsed.exif,
            rating: 0,
            flag: 'none',
            trashed: false,
            albumIds: [],
            colorLabel: 'none',
            edits,
            history: [structuredClone(edits)],
            historyIndex: 0,
            addedAt: Date.now() - i,
          };
          addedCount++;
          setPhotos((prev) => [item, ...prev]);
          if (addedCount === 1) {
            setSelectedId(item.id);
            setSelectedIds([item.id]);
          }
        } catch (err) {
          console.error('Import error:', file.name, err);
        }
        // Yield 1 frame to keep UI smooth while streaming thumbnails
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
      }
      if (addedCount > 0) {
        flashStatus(tLang(`${addedCount} 枚の写真を追加しました`, `Imported ${addedCount} photos`));
      } else {
        flashStatus(tLang('写真の読み込みに失敗しました', 'Failed to load photo'));
      }
    },
    [flashStatus]
  );

  const photosRef = useRef<PhotoItem[]>(photos);
  photosRef.current = photos;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;

  // Register native paths instantly (uses zero-Base64 binary /thumb?p=... streaming + SQLite DB metadata!)
  const importNativePaths = useCallback(
    async (
      entries: (
        | string
        | {
            path: string;
            mtimeMs?: number;
            width?: number;
            height?: number;
            dateTakenMs?: number;
            gpsLat?: number;
            gpsLon?: number;
            locationName?: string;
            trashed?: boolean;
            exif?: Record<string, unknown>;
            edits?: Record<string, unknown>;
          }
      )[],
      rootFolderPath?: string,
      silent = false
    ) => {
      if (!window.pelagicApi) return;
      if (!entries.length) {
        if (!silent) flashStatus(tLang('フォルダ内に対応する写真が見つかりませんでした', 'No supported photos found in folder'));
        return;
      }
      const useBinary = Boolean(
        window.pelagicApi.supportsBinaryMedia && window.pelagicApi.getThumbUrl
      );
      const savedMap = loadSavedPhotoEditsMap();
      const now = Date.now();
      const existingPaths = new Set(photosRef.current.map((p) => p.filePath).filter(Boolean));
      const fresh: PhotoItem[] = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const isObj = typeof entry !== 'string';
        const fp = isObj ? entry.path : entry;
        if (existingPaths.has(fp)) continue;
        existingPaths.add(fp);
        const mtimeMs = isObj ? entry.mtimeMs : undefined;
        const dateTakenMs = isObj ? entry.dateTakenMs : undefined;
        const dbExif = isObj && entry.exif ? (entry.exif as Partial<ExifMetadata>) : undefined;
        const dbEdits = isObj && entry.edits ? (entry.edits as Partial<EditParams>) : undefined;
        const slashIdx = Math.max(fp.lastIndexOf('/'), fp.lastIndexOf('\\'));
        const name = slashIdx >= 0 ? fp.slice(slashIdx + 1) : fp;
        const folderName = computeRelativeFolderName(fp, rootFolderPath);
        const savedEdit = dbEdits ?? savedMap[fp];
        const candidateEdits = savedEdit
          ? { ...SHARED_DEFAULT_EDITS, ...savedEdit }
          : SHARED_DEFAULT_EDITS;
        const isEdited = Boolean(savedEdit && hasNonDefaultEdits(candidateEdits));
        const edits = isEdited ? candidateEdits : SHARED_DEFAULT_EDITS;
        const history = isEdited ? [SHARED_DEFAULT_EDITS, edits] : SHARED_DEFAULT_HISTORY;
        const historyIndex = isEdited ? 1 : 0;
        const isRaf = fp.length >= 4 && fp.slice(-4).toLowerCase() === '.raf';
        const isRaw = isRaf || isRawFilePath(fp);
        const thumbUrl = useBinary ? window.pelagicApi.getThumbUrl!(fp) : '';
        const ts =
          dateTakenMs && dateTakenMs > 0
            ? dateTakenMs
            : mtimeMs && mtimeMs > 0
              ? mtimeMs
              : now - i;
        fresh.push({
          id: `n-${now}-${i}`,
          name,
          filePath: fp,
          folderName,
          rootFolderPath,
          loading: !useBinary,
          fullResLoaded: false,
          objectUrl: thumbUrl,
          thumbnailUrl: thumbUrl,
          exif: {
            ...(isRaf ? { make: 'FUJIFILM' } : {}),
            ...dbExif,
            width: (isObj && entry.width) || dbExif?.width,
            height: (isObj && entry.height) || dbExif?.height,
            gpsLat: (isObj && typeof entry.gpsLat === 'number' ? entry.gpsLat : undefined) ?? dbExif?.gpsLat,
            gpsLon: (isObj && typeof entry.gpsLon === 'number' ? entry.gpsLon : undefined) ?? dbExif?.gpsLon,
            locationName: (isObj && entry.locationName) || dbExif?.locationName,
            isRaw,
            rawEngine: isRaw ? (isRaf ? 'raf-embedded' : 'rawpy-16bit') : 'standard',
          },
          rating: 0,
          flag: 'none',
          trashed: Boolean(isObj && entry.trashed),
          albumIds: SHARED_EMPTY_ALBUMS,
          colorLabel: 'none',
          edits,
          history,
          historyIndex,
          addedAt: ts,
        });
      }

      if (fresh.length === 0) {
        if (!silent) flashStatus(tLang('このフォルダの写真はすでに読み込み済みです', 'All photos in this folder are already imported'));
        return;
      }

      setPhotos((prev) => (prev.length === 0 ? fresh : [...fresh, ...prev]));
      if (!silent) {
        setSelectedId(fresh[0].id);
        setSelectedIds([fresh[0].id]);
        flashStatus(tLang(`${fresh.length} 枚の写真を登録しました`, `Added ${fresh.length} photos`));
      }
    },
    [flashStatus]
  );

  // Receive 500-photo streaming batches during parallel NAS folder scans!
  useEffect(() => {
    const onScanBatch = (e: Event) => {
      // Ignore stale batches that arrive after a DB reset or folder removal cancelled active scans
      if (bgScanningCountRef.current <= 0) return;
      const ce = e as CustomEvent<{
        folderPath: string;
        files: { path: string; mtimeMs?: number }[];
      }>;
      if (ce.detail?.folderPath) {
        const fp = ce.detail.folderPath;
        setSavedFolderPaths((prev) => (prev.includes(fp) ? prev : [...prev, fp]));
      }
      if (ce.detail?.files?.length) {
        void importNativePaths(ce.detail.files, ce.detail.folderPath, true);
      }
    };
    window.addEventListener('pelagic-scan-batch', onScanBatch);
    return () => window.removeEventListener('pelagic-scan-batch', onScanBatch);
  }, [importNativePaths]);

  // Receive real-time GPS coordinates discovered by the native idle background scanner (batched)
  useEffect(() => {
    const pendingGps = new Map<string, { lat: number; lon: number }>();
    let flushTimer: number | null = null;
    const flush = () => {
      flushTimer = null;
      if (pendingGps.size === 0) return;
      const batch = new Map(pendingGps);
      pendingGps.clear();
      setPhotos((prev) => {
        let changed = false;
        const next = prev.map((p) => {
          if (!p.filePath) return p;
          const hit = batch.get(p.filePath);
          if (!hit) return p;
          if (p.exif.gpsLat === hit.lat && p.exif.gpsLon === hit.lon) return p;
          changed = true;
          return { ...p, exif: { ...p.exif, gpsLat: hit.lat, gpsLon: hit.lon } };
        });
        return changed ? next : prev;
      });
    };
    const onGpsFound = (ev: Event) => {
      const detail = (ev as CustomEvent<{ path?: string; lat?: number; lon?: number }>).detail;
      if (!detail?.path || typeof detail.lat !== 'number' || typeof detail.lon !== 'number') return;
      pendingGps.set(detail.path, { lat: detail.lat, lon: detail.lon });
      if (flushTimer === null) {
        flushTimer = window.setTimeout(flush, 250);
      }
    };
    window.addEventListener('pelagic-gps-found', onGpsFound);
    return () => {
      window.removeEventListener('pelagic-gps-found', onGpsFound);
      if (flushTimer !== null) window.clearTimeout(flushTimer);
    };
  }, []);

  const catalogResetEpochRef = useRef(0);
  const userPausedAiIndexingRef = useRef(false);
  const isSyncingFoldersRef = useRef(false);
  const bgScanningCountRef = useRef(0);
  const [bgScanningCount, setBgScanningCount] = useState(0);
  bgScanningCountRef.current = bgScanningCount;
  const [bgPrewarmProgress, setBgPrewarmProgress] = useState<{
    active: boolean;
    done: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    const onPrewarm = (ev: Event) => {
      const d = (ev as CustomEvent<{ active?: boolean; done?: number; total?: number }>).detail;
      if (!d) return;
      if (!d.active || !d.total) {
        setBgPrewarmProgress(null);
      } else {
        setBgPrewarmProgress({
          active: true,
          done: Math.min(d.done ?? 0, d.total),
          total: d.total,
        });
      }
    };
    window.addEventListener('pelagic-prewarm-progress', onPrewarm);
    return () => window.removeEventListener('pelagic-prewarm-progress', onPrewarm);
  }, []);

  const handleOpenNativeFiles = useCallback(async () => {
    if (!window.pelagicApi?.openFilesDialog) return;
    try {
      const files = await window.pelagicApi.openFilesDialog();
      if (files.length > 0) {
        await importNativePaths(files);
      }
    } catch (err) {
      console.error('Open files error:', err);
      flashStatus(tLang('写真の読み込みに失敗しました', 'Failed to load photo'));
    }
  }, [importNativePaths, flashStatus]);

  const handleOpenNativeFolder = useCallback(async () => {
    if (!window.pelagicApi) return;
    const myEpoch = catalogResetEpochRef.current;
    setBgScanningCount((c) => c + 1);
    try {
      const res = await window.pelagicApi.openFolderDialog();
      if (!res || catalogResetEpochRef.current !== myEpoch) return;
      setSavedFolderPaths((prev) =>
        prev.includes(res.folderPath) ? prev : [...prev, res.folderPath]
      );
      await importNativePaths(res.files, res.folderPath);
    } catch (err) {
      if (catalogResetEpochRef.current === myEpoch) {
        console.error('Open folder error:', err);
        flashStatus(tLang('フォルダの読み込みに失敗しました', 'Failed to load folder'));
      }
    } finally {
      if (catalogResetEpochRef.current === myEpoch) {
        setBgScanningCount((c) => Math.max(0, c - 1));
      }
    }
  }, [importNativePaths, flashStatus]);

  const handleDropNativeFiles = useCallback(
    async (fileList: FileList) => {
      if (!window.pelagicApi?.handleDropFiles) return;
      const myEpoch = catalogResetEpochRef.current;
      flashStatus(tLang('フォルダをスキャンしています...', 'Scanning folders...'));
      setBgScanningCount((c) => c + 1);
      try {
        const res = await window.pelagicApi.handleDropFiles(fileList);
        if (catalogResetEpochRef.current !== myEpoch) return;
        if (res.folders.length === 0 && res.files.length === 0) {
          flashStatus(tLang('対応する写真またはフォルダが見つかりませんでした', 'No supported photos or folders found'));
          return;
        }
        if (res.folders.length > 0) {
          setSavedFolderPaths((prev) => {
            const next = [...prev];
            for (const f of res.folders) {
              if (!next.includes(f.folderPath)) next.push(f.folderPath);
            }
            return next;
          });
          for (const f of res.folders) {
            if (catalogResetEpochRef.current !== myEpoch) return;
            await importNativePaths(f.files, f.folderPath);
          }
        }
        if (res.files.length > 0 && catalogResetEpochRef.current === myEpoch) {
          await importNativePaths(res.files);
        }
      } catch (err) {
        if (catalogResetEpochRef.current === myEpoch) {
          console.error('Drop files error:', err);
          flashStatus(tLang('ドロップされた項目の読み込みに失敗しました', 'Failed to load dropped items'));
        }
      } finally {
        if (catalogResetEpochRef.current === myEpoch) {
          setBgScanningCount((c) => Math.max(0, c - 1));
        }
      }
    },
    [importNativePaths, flashStatus]
  );

  const handleRemoveFolder = useCallback(
    (folderName: string) => {
      // Cancel any in-flight scan so removed folder entries cannot be resurrected
      catalogResetEpochRef.current += 1;
      isSyncingFoldersRef.current = false;
      setBgScanningCount(0);
      const rootsToRemove = new Set<string>();
      setPhotos((prev) => {
        const keep: PhotoItem[] = [];
        for (const p of prev) {
          const fn = p.folderName || 'RAW';
          const matches = fn === folderName || fn.startsWith(`${folderName}/`);
          if (matches) {
            if (p.rootFolderPath && fn === folderName) {
              rootsToRemove.add(p.rootFolderPath);
            }
            if (p.objectUrl.startsWith('blob:')) URL.revokeObjectURL(p.objectUrl);
            if (p.thumbnailUrl.startsWith('blob:') && p.thumbnailUrl !== p.objectUrl) {
              URL.revokeObjectURL(p.thumbnailUrl);
            }
          } else {
            keep.push(p);
          }
        }
        return keep;
      });
      if (rootsToRemove.size > 0) {
        rootsToRemove.forEach((r) => window.pelagicApi?.deleteRootFolder?.(r));
        setSavedFolderPaths((prev) => prev.filter((r) => !rootsToRemove.has(r)));
      } else {
        // Also remove if folderName matches the basename of any savedFolderPath
        setSavedFolderPaths((prev) =>
          prev.filter((r) => {
            const base = r.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop();
            if (base === folderName) {
              window.pelagicApi?.deleteRootFolder?.(r);
              return false;
            }
            return true;
          })
        );
      }
      if (
        catalogFilter.type === 'folder' &&
        (catalogFilter.name === folderName || catalogFilter.name.startsWith(`${folderName}/`))
      ) {
        setCatalogFilter({ type: 'all' });
      }
      flashStatus(tLang(`フォルダ「${folderName}」をカタログから解除しました`, `Removed folder "${folderName}" from catalog`));
    },
    [catalogFilter, flashStatus]
  );

  const syncSavedFoldersWithNas = useCallback(
    async (foldersToSync: string[], showToast: boolean) => {
      if (!window.pelagicApi?.scanFolder || foldersToSync.length === 0) return;
      if (isSyncingFoldersRef.current) return;
      isSyncingFoldersRef.current = true;
      const myEpoch = catalogResetEpochRef.current;
      if (showToast) {
        flashStatus(tLang('フォルダをスキャンしています...', 'Scanning folders...'));
      }
      setBgScanningCount((c) => c + 1);
      let totalAdded = 0;
      let unreachableCount = 0;
      try {
        for (const folderPath of foldersToSync) {
          if (catalogResetEpochRef.current !== myEpoch) return;
          try {
            const freshEntries = await window.pelagicApi.scanFolder(folderPath);
            if (catalogResetEpochRef.current !== myEpoch) return;
            const freshPathSet = new Set(
              freshEntries.map((e) => (typeof e === 'string' ? e : e.path))
            );
            const existingPaths = new Set(photosRef.current.map((p) => p.filePath).filter(Boolean));
            const addedCount = freshEntries.filter(
              (e) => !existingPaths.has(typeof e === 'string' ? e : e.path)
            ).length;
            totalAdded += addedCount;
            if (freshEntries.length > 0) {
              await importNativePaths(freshEntries, folderPath, true);
              if (catalogResetEpochRef.current !== myEpoch) return;
            }
            // Prune files removed from NAS/disk under this rootFolderPath
            setPhotos((prev) => {
              let changed = false;
              const kept = prev.filter((p) => {
                if (p.rootFolderPath === folderPath && p.filePath && !freshPathSet.has(p.filePath)) {
                  changed = true;
                  return false;
                }
                return true;
              });
              return changed ? kept : prev;
            });
          } catch (err) {
            if (catalogResetEpochRef.current === myEpoch) {
              const msg = err instanceof Error ? err.message : String(err);
              if (msg.includes('FOLDER_UNREACHABLE')) {
                unreachableCount += 1;
              } else {
                console.error('Background folder sync error:', folderPath, err);
              }
            }
          }
        }
      } finally {
        if (catalogResetEpochRef.current === myEpoch) {
          isSyncingFoldersRef.current = false;
          setBgScanningCount((c) => Math.max(0, c - 1));
        }
      }
      if (showToast && catalogResetEpochRef.current === myEpoch) {
        if (unreachableCount > 0) {
          flashStatus(
            tLang(
              '一部のフォルダに接続できませんでした（オフラインキャッシュを表示中）',
              'Could not reach some folders (showing offline cache)'
            ),
            'warning',
            4500
          );
        } else {
          flashStatus(
            totalAdded > 0
              ? tLang(`フォルダ同期完了（新規 ${totalAdded} 枚を追加）`, `Folder sync complete (${totalAdded} new photos added)`)
              : tLang('フォルダ同期完了（最新の状態です）', 'Folder sync complete (up to date)')
          );
        }
      }
    },
    [importNativePaths, flashStatus]
  );

  // Instant startup: hydrate NAS folders from local SSD index cache (~20ms), then diff-sync NAS in background!
  const autoLoadedFoldersRef = useRef(false);
  useEffect(() => {
    if (autoLoadedFoldersRef.current || !window.pelagicApi?.scanFolder) return;
    autoLoadedFoldersRef.current = true;
    if (savedFolderPaths.length === 0) return;
    (async () => {
      // Phase 1: Instant hydration from local SSD folder-index cache (zero NAS latency!)
      let loadedAnyFromCache = false;
      if (window.pelagicApi?.getCachedFolderIndex) {
        await Promise.all(
          savedFolderPaths.map(async (folderPath) => {
            try {
              const cached = await window.pelagicApi!.getCachedFolderIndex!(folderPath);
              if (cached.length > 0) {
                loadedAnyFromCache = true;
                await importNativePaths(cached, folderPath, true);
              }
            } catch {
              // ignore cache miss
            }
          })
        );
      }
      if (loadedAnyFromCache) {
        setIsInitialCatalogLoading(false);
        // Phase 2: Quietly sync with actual NAS/disk in background to pick up new/deleted photos
        void syncSavedFoldersWithNas(savedFolderPaths, false);
      } else {
        await syncSavedFoldersWithNas(savedFolderPaths, false);
        setIsInitialCatalogLoading(false);
      }
    })();
  }, [savedFolderPaths, importNativePaths, syncSavedFoldersWithNas]);

  // Auto-index newly added photos in the background once the user has opted into AI search
  // (only runs when indexedCount > 0 so fresh users never get unexpected model downloads)
  const [aiStateTick, setAiStateTick] = useState(0);
  useEffect(() => subscribeAiSearch(() => setAiStateTick((v) => v + 1)), []);
  useEffect(() => {
    if (bgScanningCount > 0 || userPausedAiIndexingRef.current) return;
    if (loadPelagicSettings().aiAutoIndex === false) return;
    if (activePhotos.length === 0) return;
    const st = getAiSearchState();
    if (st.indexedCount <= 0 || st.indexing || st.loadingModel) return;
    const hasUnindexed = activePhotos.some((p) => {
      if (p.trashed || !p.thumbnailUrl) return false;
      return !hasPhotoAiEmbedding(p.filePath || p.id);
    });
    if (!hasUnindexed) return;
    const timer = window.setTimeout(() => {
      if (userPausedAiIndexingRef.current || bgScanningCountRef.current > 0) return;
      if (loadPelagicSettings().aiAutoIndex === false) return;
      const latest = getAiSearchState();
      if (latest.indexedCount <= 0 || latest.indexing || latest.loadingModel) return;
      void startAiIndexing(activePhotos);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [activePhotos, bgScanningCount, aiStateTick, showSettings]);

  // Full-Resolution Export (true 40MP X-Trans RAW demosaic on export + single-folder picker for multi-photo batch!)
  const handleExportBatch = async (
    targets: PhotoItem[],
    opts: ExportOptions,
    onProgress: (done: number, total: number) => void
  ): Promise<boolean> => {
    if (targets.length === 0) return false;

    const isMulti = targets.length > 1;
    let exportDir: string | null = opts.exportDir?.trim() || null;
    if (!exportDir && isMulti && window.pelagicApi?.pickExportFolderDialog) {
      exportDir = await window.pelagicApi.pickExportFolderDialog();
      if (!exportDir) {
        return false;
      }
      patchPelagicSettings({ defaultExportDir: exportDir });
    }

    const ext =
      opts.format === 'image/jpeg' ? '.jpg' : opts.format === 'image/png' ? '.png' : '.webp';
    const customPrefix = opts.fileName.replace(/\.[^.]+$/, '').trim();
    const firstStem = (targets[0].name || 'export').replace(/\.[^.]+$/, '');
    const useCustomPrefix = isMulti && customPrefix.length > 0 && customPrefix !== firstStem;

    let savedCount = 0;
    let failedCount = 0;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const srcUrl =
        target.filePath && window.pelagicApi?.getPhotoExportUrl
          ? window.pelagicApi.getPhotoExportUrl(target.filePath)
          : target.filePath && window.pelagicApi?.getPhotoUrl
            ? window.pelagicApi.getPhotoUrl(target.filePath)
            : target.objectUrl;
      let dataUrl: string;
      try {
        const img = await loadImgElement(srcUrl);
        const glCanvas = document.createElement('canvas');
        const proc = new WebGLProcessor(glCanvas);
        try {
          proc.setImage(img);
          if (target.edits.lutCubeText) {
            try {
              proc.setCubeLut(
                parseCubeLut(target.edits.lutCubeText, target.edits.lutName || 'LUT'),
                true
              );
            } catch {
              // ignore malformed LUT
            }
          }
          const cr = target.edits.cropRect || { x: 0, y: 0, w: 1, h: 1 };
          const rot90 = target.edits.rotate90 ?? 0;
          const baseW = rot90 === 90 || rot90 === 270 ? img.naturalHeight : img.naturalWidth;
          const baseH = rot90 === 90 || rot90 === 270 ? img.naturalWidth : img.naturalHeight;
          let outW = Math.max(1, Math.round(baseW * Math.max(0.05, cr.w)));
          let outH = Math.max(1, Math.round(baseH * Math.max(0.05, cr.h)));
          // Pre-apply requested resize BEFORE WebGL render so we never exceed WebGL framebuffer limits!
          if (opts.resizeMode !== 'original' && opts.resizePx > 0) {
            const ref = opts.resizeMode === 'long' ? Math.max(outW, outH) : Math.min(outW, outH);
            if (ref > opts.resizePx) {
              const s = opts.resizePx / ref;
              outW = Math.max(1, Math.round(outW * s));
              outH = Math.max(1, Math.round(outH * s));
            }
          }
          proc.render(target.edits, { exif: target.exif, outputWidth: outW, outputHeight: outH });
          const composed = composeFinalExportCanvas(
            glCanvas,
            { ...opts, resizeMode: 'original' },
            target
          );
          dataUrl = composed.toDataURL(opts.format, opts.quality);
        } finally {
          proc.dispose();
        }
      } catch (err) {
        console.error('Export photo failed:', target.name, err);
        failedCount++;
        onProgress(i + 1, targets.length);
        continue;
      }

      const origStem = target.name.replace(/\.[^.]+$/, '');
      const outName = isMulti
        ? useCustomPrefix
          ? `${customPrefix}_${String(i + 1).padStart(3, '0')}${ext}`
          : `${origStem}_export${ext}`
        : opts.fileName;

      if (exportDir && window.pelagicApi?.writeExportFileToDir) {
        const res = await window.pelagicApi.writeExportFileToDir(exportDir, outName, dataUrl);
        if (res.saved) savedCount++;
        else failedCount++;
      } else if (window.pelagicApi?.isElectron) {
        const res = await window.pelagicApi.saveExportFile(outName, dataUrl);
        if (!res.saved) {
          if (!isMulti) return false;
          failedCount++;
        } else {
          savedCount++;
          if (res.filePath) {
            const sep = Math.max(res.filePath.lastIndexOf('\\'), res.filePath.lastIndexOf('/'));
            if (sep > 0) {
              patchPelagicSettings({ defaultExportDir: res.filePath.slice(0, sep) });
            }
          }
        }
      } else {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = outName;
        a.click();
        savedCount++;
      }
      onProgress(i + 1, targets.length);
    }

    if (savedCount === 0) {
      if (failedCount > 0) {
        flashStatus(
          tLang(
            'エクスポートに失敗しました（元ファイルにアクセスできません）',
            'Export failed (could not access source files)'
          ),
          'warning',
          4000
        );
      }
      return false;
    }
    flashStatus(
      failedCount > 0
        ? tLang(
            `${savedCount} 枚をエクスポートしました（${failedCount} 枚失敗）`,
            `Exported ${savedCount} photos (${failedCount} failed)`
          )
        : savedCount === 1
          ? tLang(`エクスポート完了: ${opts.fileName}`, `Exported: ${opts.fileName}`)
          : tLang(`${savedCount} 枚のエクスポートが完了しました`, `Exported ${savedCount} photos`)
    );
    return true;
  };

  const handleSelectPhoto = (id: string, multiToggle = false, rangeSelect = false) => {
    if (rangeSelect && selectedId) {
      const list = filteredPhotos.length > 0 ? filteredPhotos : activePhotos;
      const a = list.findIndex((p) => p.id === selectedId);
      const b = list.findIndex((p) => p.id === id);
      if (a >= 0 && b >= 0) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const rangeIds = list.slice(lo, hi + 1).map((p) => p.id);
        setSelectedIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
        setSelectedId(id);
        return;
      }
    }
    setSelectedId(id);
    if (multiToggle) {
      setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    } else {
      setSelectedIds([id]);
    }
  };

  const handleBatchPasteEdits = (targetIds: string[]) => {
    if (!copiedEdits || targetIds.length === 0) return;
    const idSet = new Set(targetIds);
    const pastedPaths: string[] = [];
    for (const p of photosRef.current) {
      if (idSet.has(p.id) && p.filePath) {
        pastedPaths.push(p.filePath);
      }
    }
    if (pastedPaths.length > 0) {
      persistPhotoEditsBatchForPaths(pastedPaths, copiedEdits);
    }
    setPhotos((prev) =>
      prev.map((p) => {
        if (!idSet.has(p.id)) return p;
        const pasted = structuredClone(copiedEdits);
        const nextHistory = [
          ...p.history.slice(0, p.historyIndex + 1),
          structuredClone(pasted),
        ].slice(-40);
        return { ...p, edits: pasted, history: nextHistory, historyIndex: nextHistory.length - 1 };
      })
    );
      flashStatus(tLang(`${targetIds.length} 枚に調整を一括適用しました`, `Applied edits to ${targetIds.length} photos`));
  };

  const handleAddPhotosToAlbum = useCallback(
    (albumId: string, photoIds: string[]) => {
      if (!albumId || photoIds.length === 0) return;
      const idSet = new Set(photoIds);
      const keysToAdd: string[] = [];
      for (const p of photosRef.current) {
        if (idSet.has(p.id)) keysToAdd.push(p.filePath || p.id);
      }
      if (keysToAdd.length === 0) return;
      setAlbumPhotoPaths((prev) => {
        const existing = prev[albumId] ?? [];
        const merged = Array.from(new Set([...existing, ...keysToAdd]));
        if (merged.length === existing.length) return prev;
        return { ...prev, [albumId]: merged };
      });
      const albName = albums.find((a) => a.id === albumId)?.name || tLang('アルバム', 'Album');
      flashStatus(
        keysToAdd.length === 1
          ? tLang(`「${albName}」に追加しました`, `Added to "${albName}"`)
          : tLang(`${keysToAdd.length} 枚を「${albName}」に追加しました`, `Added ${keysToAdd.length} photos to "${albName}"`)
      );
    },
    [albums, flashStatus]
  );

  const handleRemovePhotosFromAlbum = useCallback(
    (albumId: string, photoIds: string[]) => {
      if (!albumId || photoIds.length === 0) return;
      const idSet = new Set(photoIds);
      const keysToRemove = new Set<string>();
      for (const p of photosRef.current) {
        if (idSet.has(p.id)) keysToRemove.add(p.filePath || p.id);
      }
      if (keysToRemove.size === 0) return;
      setAlbumPhotoPaths((prev) => {
        const existing = prev[albumId] ?? [];
        const filtered = existing.filter((k) => !keysToRemove.has(k));
        if (filtered.length === existing.length) return prev;
        return { ...prev, [albumId]: filtered };
      });
      const albName = albums.find((a) => a.id === albumId)?.name || tLang('アルバム', 'Album');
      flashStatus(tLang(`「${albName}」から外しました`, `Removed from "${albName}"`));
    },
    [albums, flashStatus]
  );

  const handleDeleteAlbum = useCallback(
    (albumId: string) => {
      setAlbums((prev) => prev.filter((a) => a.id !== albumId));
      setAlbumPhotoPaths((prev) => {
        if (!(albumId in prev)) return prev;
        const next = { ...prev };
        delete next[albumId];
        return next;
      });
      setCatalogFilter((prev) =>
        prev.type === 'album' && prev.id === albumId ? { type: 'all' } : prev
      );
    },
    []
  );

  const handleBatchResetEdits = (targetIds: string[]) => {
    if (targetIds.length === 0) return;
    const idSet = new Set(targetIds);
    const resetPaths: string[] = [];
    for (const p of photosRef.current) {
      if (idSet.has(p.id) && p.filePath) {
        resetPaths.push(p.filePath);
        clearEditedThumb(p.filePath);
      }
    }
    const freshDefaults = createDefaultEdits();
    if (resetPaths.length > 0) {
      persistPhotoEditsBatchForPaths(resetPaths, freshDefaults);
    }
    setPhotos((prev) =>
      prev.map((p) => {
        if (!idSet.has(p.id)) return p;
        const reset = createDefaultEdits();
        const nextHistory = [
          ...p.history.slice(0, p.historyIndex + 1),
          structuredClone(reset),
        ].slice(-40);
        return { ...p, edits: reset, history: nextHistory, historyIndex: nextHistory.length - 1 };
      })
    );
    flashStatus(
      targetIds.length === 1
        ? tLang('調整をリセットしました', 'Edits reset')
        : tLang(`${targetIds.length} 枚の調整をリセットしました`, `Reset edits on ${targetIds.length} photos`)
    );
  };

function describeHistoryStep(prev: EditParams, curr: EditParams): string {
  if (!hasNonDefaultEdits(curr)) return tLang('すべてリセット', 'Reset All');
  const fmtSigned = (v: number, digits = 0) =>
    `${v > 0 ? '+' : ''}${digits > 0 ? v.toFixed(digits) : Math.round(v)}`;
  const changes: string[] = [];

  if (prev.filmSimulation !== curr.filmSimulation) {
    changes.push(
      curr.filmSimulation === 'none'
        ? tLang('フィルム解除', 'Film Off')
        : `${tLang('フィルム', 'Film')}: ${FILM_SIMULATION_MAP[curr.filmSimulation]?.name || curr.filmSimulation}`
    );
  } else if (prev.filmStrength !== curr.filmStrength) {
    changes.push(`${tLang('フィルム強度', 'Film Strength')} ${curr.filmStrength}%`);
  }
  if (prev.dynamicRange !== curr.dynamicRange) changes.push(`DR${curr.dynamicRange}`);
  if (prev.colorChromeEffect !== curr.colorChromeEffect)
    changes.push(`${tLang('色の深み', 'Color Depth')} ${curr.colorChromeEffect}`);
  if (prev.colorChromeBlue !== curr.colorChromeBlue)
    changes.push(`${tLang('青の深み', 'Blue Depth')} ${curr.colorChromeBlue}`);
  if (prev.grainEffect !== curr.grainEffect) changes.push(`${tLang('グレイン', 'Grain')} ${curr.grainEffect}`);
  if (prev.grainSize !== curr.grainSize) changes.push(`${tLang('グレイン粒度', 'Grain Size')} ${curr.grainSize}`);
  if (prev.wbShiftR !== curr.wbShiftR) changes.push(`${tLang('WBシフト R', 'WB Shift R')} ${fmtSigned(curr.wbShiftR)}`);
  if (prev.wbShiftB !== curr.wbShiftB) changes.push(`${tLang('WBシフト B', 'WB Shift B')} ${fmtSigned(curr.wbShiftB)}`);
  if ((prev.monoWc ?? 0) !== (curr.monoWc ?? 0))
    changes.push(`${tLang('モノクロ寒暖', 'Mono Cool/Warm')} ${fmtSigned(curr.monoWc ?? 0)}`);
  if ((prev.monoMg ?? 0) !== (curr.monoMg ?? 0))
    changes.push(`${tLang('モノクロ緑/マゼンタ', 'Mono Green/Magenta')} ${fmtSigned(curr.monoMg ?? 0)}`);

  if (prev.exposure !== curr.exposure) changes.push(`${tLang('露出', 'Exposure')} ${fmtSigned(curr.exposure, 2)} EV`);
  if (prev.contrast !== curr.contrast) changes.push(`${tLang('コントラスト', 'Contrast')} ${fmtSigned(curr.contrast)}`);
  if (prev.highlights !== curr.highlights)
    changes.push(`${tLang('ハイライト', 'Highlights')} ${fmtSigned(curr.highlights)}`);
  if (prev.shadows !== curr.shadows) changes.push(`${tLang('シャドウ', 'Shadows')} ${fmtSigned(curr.shadows)}`);
  if (prev.whites !== curr.whites) changes.push(`${tLang('白レベル', 'Whites')} ${fmtSigned(curr.whites)}`);
  if (prev.blacks !== curr.blacks) changes.push(`${tLang('黒レベル', 'Blacks')} ${fmtSigned(curr.blacks)}`);
  if (prev.temperature !== curr.temperature) changes.push(`${tLang('色温度', 'Temperature')} ${fmtSigned(curr.temperature)}`);
  if (prev.tint !== curr.tint) changes.push(`${tLang('色かぶり', 'Tint')} ${fmtSigned(curr.tint)}`);
  if (prev.dehaze !== curr.dehaze) changes.push(`${tLang('かすみ除去', 'Dehaze')} ${fmtSigned(curr.dehaze)}`);
  if (JSON.stringify(prev.curves) !== JSON.stringify(curr.curves)) changes.push(tLang('トーンカーブ', 'Tone Curve'));

  if (prev.saturation !== curr.saturation) changes.push(`${tLang('彩度', 'Saturation')} ${fmtSigned(curr.saturation)}`);
  if (prev.vibrance !== curr.vibrance) changes.push(`${tLang('自然な彩度', 'Vibrance')} ${fmtSigned(curr.vibrance)}`);
  if (JSON.stringify(prev.hsl) !== JSON.stringify(curr.hsl)) changes.push(tLang('HSL 調整', 'HSL'));

  if (
    prev.toningHighlightSat !== curr.toningHighlightSat ||
    prev.toningHighlightHue !== curr.toningHighlightHue
  ) {
    changes.push(tLang('ハイライト トーニング', 'Highlight Toning'));
  }
  if (
    prev.toningShadowSat !== curr.toningShadowSat ||
    prev.toningShadowHue !== curr.toningShadowHue
  ) {
    changes.push(tLang('シャドウ トーニング', 'Shadow Toning'));
  }

  if (prev.sharpness !== curr.sharpness) changes.push(`${tLang('シャープ', 'Sharpness')} ${curr.sharpness}`);
  if (prev.structureAI !== curr.structureAI) changes.push(`${tLang('明瞭度', 'Clarity')} ${fmtSigned(curr.structureAI)}`);
  if (
    prev.detailsSmall !== curr.detailsSmall ||
    prev.detailsMedium !== curr.detailsMedium ||
    prev.detailsLarge !== curr.detailsLarge
  ) {
    changes.push(tLang('ディテール', 'Details'));
  }
  if (prev.denoise !== curr.denoise) changes.push(`${tLang('ノイズ軽減', 'Noise Reduction')} ${curr.denoise}`);

  if (prev.lensProfileEnabled !== curr.lensProfileEnabled) {
    changes.push(`${tLang('プロファイル補正', 'Profile Corrections')} ${curr.lensProfileEnabled ? 'ON' : 'OFF'}`);
  } else if (
    prev.lensProfileId !== curr.lensProfileId ||
    prev.lensProfileDistortion !== curr.lensProfileDistortion ||
    prev.lensProfileVignette !== curr.lensProfileVignette
  ) {
    changes.push(tLang('レンズプロファイル調整', 'Lens Profile'));
  }
  if (prev.lensDistortion !== curr.lensDistortion)
    changes.push(`${tLang('歪曲収差', 'Distortion')} ${fmtSigned(curr.lensDistortion)}`);
  if (prev.lensChromaticAberration !== curr.lensChromaticAberration)
    changes.push(`${tLang('色収差', 'Chromatic Aberration')} ${curr.lensChromaticAberration}`);
  if (
    prev.vignetteAmount !== curr.vignetteAmount ||
    prev.vignetteSize !== curr.vignetteSize ||
    prev.vignetteFeather !== curr.vignetteFeather
  ) {
    changes.push(`${tLang('周辺光量', 'Vignette')} ${fmtSigned(curr.vignetteAmount)}`);
  }

  if (
    JSON.stringify(prev.cropRect) !== JSON.stringify(curr.cropRect) ||
    prev.aspectRatio !== curr.aspectRatio
  ) {
    changes.push(tLang('クロップ', 'Crop'));
  }
  if ((prev.rotate90 ?? 0) !== (curr.rotate90 ?? 0)) {
    changes.push(`${tLang('90°回転', 'Rotate')} (${(curr.rotate90 ?? 0) * 90}°)`);
  }
  if (Math.abs(prev.rotation - curr.rotation) > 0.05) {
    changes.push(`${tLang('傾き', 'Straighten')} ${fmtSigned(curr.rotation, 1)}°`);
  }
  if (prev.flipH !== curr.flipH) changes.push(tLang('左右反転', 'Flip Horizontal'));
  if (prev.flipV !== curr.flipV) changes.push(tLang('上下反転', 'Flip Vertical'));
  if (prev.lutName !== curr.lutName || prev.lutAmount !== curr.lutAmount) {
    changes.push(curr.lutName ? `LUT: ${curr.lutName}` : tLang('LUT 解除', 'LUT Off'));
  }

  if (changes.length === 0) return tLang('調整', 'Edit');
  if (changes.length === 1) return changes[0];
  if (changes.length === 2) return tLang(`${changes[0]}・${changes[1]}`, `${changes[0]}, ${changes[1]}`);
  return tLang(`${changes[0]} 他${changes.length - 1}件`, `${changes[0]} +${changes.length - 1}`);
}

  const appliedEditsSummary = useMemo(() => {
    if (!selectedPhoto) return [];
    const e = selectedPhoto.edits;
    const list: Array<{
      key: string;
      label: string;
      detail: string;
      resetPatch: Partial<EditParams>;
    }> = [];

    const fmtSigned = (v: number, digits = 0, suffix = '') =>
      `${v > 0 ? '+' : ''}${digits > 0 ? v.toFixed(digits) : Math.round(v)}${suffix}`;

    // Crop & Rotate
    const hasCrop =
      e.cropRect.x > 0.001 ||
      e.cropRect.y > 0.001 ||
      e.cropRect.w < 0.999 ||
      e.cropRect.h < 0.999;
    if (hasCrop) {
      list.push({
        key: 'cropRect',
        label: 'クロップ',
        detail: e.aspectRatio !== 'original' ? e.aspectRatio : 'カスタム',
        resetPatch: { cropRect: { x: 0, y: 0, w: 1, h: 1 }, aspectRatio: 'original' },
      });
    }
    const rot90 = e.rotate90 ?? 0;
    if (rot90 !== 0) {
      list.push({
        key: 'rotate90',
        label: '90°回転',
        detail: `${rot90 * 90}°`,
        resetPatch: { rotate90: 0 },
      });
    }
    if (Math.abs(e.rotation) > 0.05) {
      list.push({
        key: 'rotation',
        label: '傾き補正',
        detail: `${fmtSigned(e.rotation, 1)}°`,
        resetPatch: { rotation: 0 },
      });
    }
    if (e.flipH) {
      list.push({ key: 'flipH', label: '左右反転', detail: 'ON', resetPatch: { flipH: false } });
    }
    if (e.flipV) {
      list.push({ key: 'flipV', label: '上下反転', detail: 'ON', resetPatch: { flipV: false } });
    }

    // Film Profile & Monochrome
    const isMonoSim =
      e.filmSimulation.startsWith('fine_bw') ||
      e.filmSimulation.startsWith('bw') ||
      e.filmSimulation === 'sepia';
    if (e.filmSimulation !== 'none') {
      list.push({
        key: 'filmSimulation',
        label: isMonoSim ? 'モノクロ' : 'フィルムプロファイル',
        detail: `${FILM_SIMULATION_MAP[e.filmSimulation]?.name || e.filmSimulation}${
          e.filmStrength < 100 ? ` (${e.filmStrength}%)` : ''
        }`,
        resetPatch: { filmSimulation: 'none', filmStrength: 100 },
      });
    }
    if (e.dynamicRange !== 100) {
      list.push({
        key: 'dynamicRange',
        label: 'ダイナミックレンジ',
        detail: `DR${e.dynamicRange}`,
        resetPatch: { dynamicRange: 100 },
      });
    }
    if (e.colorChromeEffect > 0) {
      list.push({
        key: 'colorChromeEffect',
        label: '色の深み',
        detail: `${e.colorChromeEffect}`,
        resetPatch: { colorChromeEffect: 0 },
      });
    }
    if (e.colorChromeBlue > 0) {
      list.push({
        key: 'colorChromeBlue',
        label: '青の深み',
        detail: `${e.colorChromeBlue}`,
        resetPatch: { colorChromeBlue: 0 },
      });
    }
    if (e.grainEffect > 0) {
      list.push({
        key: 'grainEffect',
        label: 'グレイン',
        detail: `${e.grainEffect}`,
        resetPatch: { grainEffect: 0 },
      });
    }
    if (e.wbShiftR !== 0) {
      list.push({
        key: 'wbShiftR',
        label: 'WBシフト R',
        detail: fmtSigned(e.wbShiftR),
        resetPatch: { wbShiftR: 0 },
      });
    }
    if (e.wbShiftB !== 0) {
      list.push({
        key: 'wbShiftB',
        label: 'WBシフト B',
        detail: fmtSigned(e.wbShiftB),
        resetPatch: { wbShiftB: 0 },
      });
    }
    if ((e.monoWc ?? 0) !== 0) {
      list.push({
        key: 'monoWc',
        label: 'モノクロ色調（寒暖）',
        detail: fmtSigned(e.monoWc ?? 0),
        resetPatch: { monoWc: 0 },
      });
    }
    if ((e.monoMg ?? 0) !== 0) {
      list.push({
        key: 'monoMg',
        label: 'モノクロ色調（緑/マゼンタ）',
        detail: fmtSigned(e.monoMg ?? 0),
        resetPatch: { monoMg: 0 },
      });
    }

    // 3D LUT
    if (e.lutName || e.lutCubeText) {
      list.push({
        key: 'mood',
        label: '3D LUT (.cube)',
        detail: `${e.lutName || 'LUT'} (${e.lutAmount}%)`,
        resetPatch: buildToolResetPatch('mood'),
      });
    }

    // Basic Adjustments
    if (e.exposure !== 0) {
      list.push({
        key: 'exposure',
        label: '露出',
        detail: `${fmtSigned(e.exposure, 2)} EV`,
        resetPatch: { exposure: 0 },
      });
    }
    if (e.contrast !== 0) {
      list.push({
        key: 'contrast',
        label: 'コントラスト',
        detail: fmtSigned(e.contrast),
        resetPatch: { contrast: 0 },
      });
    }
    if (e.highlights !== 0) {
      list.push({
        key: 'highlights',
        label: 'ハイライトトーン',
        detail: fmtSigned(e.highlights),
        resetPatch: { highlights: 0 },
      });
    }
    if (e.shadows !== 0) {
      list.push({
        key: 'shadows',
        label: 'シャドウトーン',
        detail: fmtSigned(e.shadows),
        resetPatch: { shadows: 0 },
      });
    }
    if (e.whites !== 0) {
      list.push({
        key: 'whites',
        label: '白レベル',
        detail: fmtSigned(e.whites),
        resetPatch: { whites: 0 },
      });
    }
    if (e.blacks !== 0) {
      list.push({
        key: 'blacks',
        label: '黒レベル',
        detail: fmtSigned(e.blacks),
        resetPatch: { blacks: 0 },
      });
    }
    if (e.temperature !== 0) {
      list.push({
        key: 'temperature',
        label: '色温度',
        detail: fmtSigned(e.temperature),
        resetPatch: { temperature: 0 },
      });
    }
    if (e.tint !== 0) {
      list.push({
        key: 'tint',
        label: '色かぶり補正',
        detail: fmtSigned(e.tint),
        resetPatch: { tint: 0 },
      });
    }
    if (e.dehaze !== 0) {
      list.push({
        key: 'dehaze',
        label: 'かすみ除去',
        detail: fmtSigned(e.dehaze),
        resetPatch: { dehaze: 0 },
      });
    }
    const hasCurve = Object.values(e.curves).some(
      (pts) => pts.length !== 2 || pts[0].x !== 0 || pts[0].y !== 0 || pts[1].x !== 1 || pts[1].y !== 1
    );
    if (hasCurve) {
      list.push({
        key: 'curves',
        label: 'トーンカーブ',
        detail: '調整済み',
        resetPatch: { curves: createDefaultEdits().curves },
      });
    }

    // Color / HSL
    if (e.saturation !== 0) {
      list.push({
        key: 'saturation',
        label: '彩度',
        detail: fmtSigned(e.saturation),
        resetPatch: { saturation: 0 },
      });
    }
    if (e.vibrance !== 0) {
      list.push({
        key: 'vibrance',
        label: '自然な彩度',
        detail: fmtSigned(e.vibrance),
        resetPatch: { vibrance: 0 },
      });
    }
    const hslLabels: Array<[keyof EditParams['hsl'], string]> = [
      ['red', '赤'],
      ['orange', '橙'],
      ['yellow', '黄'],
      ['green', '緑'],
      ['aqua', '水色'],
      ['blue', '青'],
      ['purple', '紫'],
      ['magenta', 'マゼンタ'],
    ];
    for (const [k, jp] of hslLabels) {
      const ch = e.hsl[k];
      if (ch.hue !== 0 || ch.saturation !== 0 || ch.luminance !== 0) {
        const parts: string[] = [];
        if (ch.hue !== 0) parts.push(`H ${fmtSigned(ch.hue)}`);
        if (ch.saturation !== 0) parts.push(`S ${fmtSigned(ch.saturation)}`);
        if (ch.luminance !== 0) parts.push(`L ${fmtSigned(ch.luminance)}`);
        list.push({
          key: `hsl_${k}`,
          label: `HSL (${jp})`,
          detail: parts.join(' '),
          resetPatch: {
            hsl: { ...e.hsl, [k]: { hue: 0, saturation: 0, luminance: 0 } },
          },
        });
      }
    }

    // Color Grading
    if (e.toningHighlightSat > 0) {
      list.push({
        key: 'toningHighlight',
        label: 'ハイライト トーニング',
        detail: `${e.toningHighlightHue}° / ${e.toningHighlightSat}%`,
        resetPatch: { toningHighlightSat: 0 },
      });
    }
    if (e.toningShadowSat > 0) {
      list.push({
        key: 'toningShadow',
        label: 'シャドウ トーニング',
        detail: `${e.toningShadowHue}° / ${e.toningShadowSat}%`,
        resetPatch: { toningShadowSat: 0 },
      });
    }

    // Sharpness, Clarity & Details
    if (e.sharpness > 0) {
      list.push({
        key: 'sharpness',
        label: 'シャープネス',
        detail: `${e.sharpness}`,
        resetPatch: { sharpness: 0 },
      });
    }
    if (e.structureAI !== 0) {
      list.push({
        key: 'structureAI',
        label: '明瞭度',
        detail: fmtSigned(e.structureAI),
        resetPatch: { structureAI: 0 },
      });
    }
    if (e.detailsSmall !== 0) {
      list.push({
        key: 'detailsSmall',
        label: 'ディテール (小)',
        detail: fmtSigned(e.detailsSmall),
        resetPatch: { detailsSmall: 0 },
      });
    }
    if (e.detailsMedium !== 0) {
      list.push({
        key: 'detailsMedium',
        label: 'ディテール (中)',
        detail: fmtSigned(e.detailsMedium),
        resetPatch: { detailsMedium: 0 },
      });
    }
    if (e.detailsLarge !== 0) {
      list.push({
        key: 'detailsLarge',
        label: 'ディテール (大)',
        detail: fmtSigned(e.detailsLarge),
        resetPatch: { detailsLarge: 0 },
      });
    }

    // Noise Reduction
    if (e.denoise > 0) {
      list.push({
        key: 'denoise',
        label: 'ノイズ軽減',
        detail: `${e.denoise}`,
        resetPatch: { denoise: 0 },
      });
    }

    // Lens Corrections
    if (e.lensProfileEnabled) {
      list.push({
        key: 'lensProfile',
        label: 'プロファイル補正',
        detail: tLang(
          `歪曲 ${e.lensProfileDistortion ?? 100}% / 光量 ${e.lensProfileVignette ?? 100}%`,
          `Dist ${e.lensProfileDistortion ?? 100}% / Vig ${e.lensProfileVignette ?? 100}%`
        ),
        resetPatch: {
          lensProfileEnabled: false,
          lensProfileId: 'auto',
          lensProfileDistortion: 100,
          lensProfileVignette: 100,
          lensProfileCA: 100,
        },
      });
    }
    if (e.lensDistortion !== 0) {
      list.push({
        key: 'lensDistortion',
        label: '歪曲収差 (手動)',
        detail: fmtSigned(e.lensDistortion),
        resetPatch: { lensDistortion: 0 },
      });
    }
    if (e.lensChromaticAberration !== 0) {
      list.push({
        key: 'lensChromaticAberration',
        label: '色収差 (手動)',
        detail: `${e.lensChromaticAberration}`,
        resetPatch: { lensChromaticAberration: 0 },
      });
    }

    // Vignette
    if (e.vignetteAmount !== 0) {
      list.push({
        key: 'vignetteAmount',
        label: '周辺光量',
        detail: fmtSigned(e.vignetteAmount),
        resetPatch: { vignetteAmount: 0 },
      });
    }

    return list;
  }, [selectedPhoto]);

  // Catalog Ctrl+Wheel (5-step thumbnail resize, preventing browser page zoom)
  useEffect(() => {
    if (viewMode !== 'catalog') return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const now = performance.now();
      if (now - lastCatalogWheelRef.current < 90) return;
      if (Math.abs(e.deltaY) < 4) return;
      lastCatalogWheelRef.current = now;
      const step = e.deltaY < 0 ? 1 : -1;
      setThumbSize((prev) => {
        const idx = CATALOG_THUMB_SIZES.indexOf(prev);
        const nextIdx = Math.max(0, Math.min(CATALOG_THUMB_SIZES.length - 1, idx + step));
        return CATALOG_THUMB_SIZES[nextIdx];
      });
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [viewMode]);

  const handleCopyPhotoImage = useCallback(
    async (photo: PhotoItem, useLiveCanvas = false) => {
      try {
        if (useLiveCanvas && canvasRef.current && processorRef.current && effectiveEdits) {
          processorRef.current.render(effectiveEdits, {
            exif: photo.exif,
            splitPos: -1,
            showOriginal: false,
            highlightMaskId: null,
            cropEditing: false,
          });
          await copyCanvasToClipboard(canvasRef.current);
        } else {
          await copyPhotoToClipboard(photo);
        }
        flashStatus(tLang('画像をクリップボードにコピーしました', 'Image copied to clipboard'));
      } catch (err) {
        console.error('Copy image to clipboard failed:', err);
        flashStatus(tLang('クリップボードへのコピーに失敗しました', 'Failed to copy image'));
      }
    },
    [effectiveEdits, flashStatus]
  );

  // Shared Center-Pane Footer (fits cleanly within the center grid / canvas column)
  const centerFooterBar = (
    <footer className="h-[38px] shrink-0 bg-[#0d1219] border-t border-white/[0.06] px-3 flex items-center justify-between text-[11px] text-slate-300">
      <div className="flex items-center gap-2 min-w-0">
        {bgScanningCount > 0 ? (
          <div
            className="flex items-center gap-2 text-[10.5px] text-slate-400 select-none pelagic-panel-fade min-w-0"
            title={t(
              'フォルダ内の写真ファイルをスキャンしています',
              'Scanning photo files in folders'
            )}
          >
            <Loader2 className="w-3 h-3 text-[#5b9bd5] animate-spin shrink-0" />
            <span className="truncate">{t('フォルダをスキャン中...', 'Scanning folders...')}</span>
          </div>
        ) : (
          bgPrewarmProgress &&
          bgPrewarmProgress.active &&
          bgPrewarmProgress.total > 0 && (
            <div
              className="flex items-center gap-2 text-[10.5px] text-slate-400 select-none pelagic-panel-fade min-w-0"
              title={t(
                'サムネイルと位置情報をバックグラウンドでキャッシュしています',
                'Caching thumbnails and location metadata in the background'
              )}
            >
              <Loader2 className="w-3 h-3 text-[#5b9bd5] animate-spin shrink-0" />
              <div className="w-[72px] h-[3px] rounded-full bg-white/[0.08] overflow-hidden shrink-0">
                <div
                  className="h-full bg-[#5b9bd5] transition-[width] duration-300 ease-out"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.max(2, Math.round((bgPrewarmProgress.done / bgPrewarmProgress.total) * 100))
                    )}%`,
                  }}
                />
              </div>
              <span className="tabular-nums truncate">
                {t('キャッシュ作成中', 'Caching')}{' '}
                {bgPrewarmProgress.done.toLocaleString()} / {bgPrewarmProgress.total.toLocaleString()}
              </span>
            </div>
          )
        )}
      </div>

      {/* Right: Catalog Size (5 steps: XS..XL) & Sort OR Single Zoom/Compare */}
      <div className="flex items-center gap-2">
        {viewMode === 'catalog' ? (
          <>
            <select
              value={thumbSize}
              onChange={(e) => setThumbSize(e.target.value as CatalogThumbSize)}
              className="bg-transparent text-slate-300 text-[11px] outline-none cursor-pointer"
              title={t('サムネイルサイズ (Ctrl+ホイールで5段階変更)', 'Thumbnail size (Ctrl+Wheel)')}
            >
              <option value="xs" className="bg-[#141c2a]">{t('極小', 'XS')}</option>
              <option value="sm" className="bg-[#141c2a]">{t('小', 'S')}</option>
              <option value="md" className="bg-[#141c2a]">{t('中', 'M')}</option>
              <option value="lg" className="bg-[#141c2a]">{t('大', 'L')}</option>
              <option value="xl" className="bg-[#141c2a]">{t('特大', 'XL')}</option>
            </select>
            <select
              value={sortBy === 'relevance' && !searchQuery.trim() ? 'date' : sortBy}
              onChange={(e) => setSortBy(e.target.value as CatalogSortBy)}
              className="bg-transparent text-slate-400 text-[11px] outline-none cursor-pointer"
              title={t('並び替え', 'Sort')}
            >
              <option value="date" className="bg-[#141c2a]">{t('撮影日順', 'Date Taken')}</option>
              <option value="name" className="bg-[#141c2a]">{t('名前順', 'Filename')}</option>
              {searchQuery.trim() && (
                <option value="relevance" className="bg-[#141c2a]">{t('関連度順', 'Relevance')}</option>
              )}
            </select>
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
              className="p-1 rounded text-slate-400 hover:bg-[#162030] hover:text-[#7fb2ec] cursor-pointer transition-colors"
              title={
                sortBy === 'date'
                  ? sortOrder === 'desc'
                    ? t('降順（新しい順）— クリックで昇順', 'Newest first — click to reverse')
                    : t('昇順（古い順）— クリックで降順', 'Oldest first — click to reverse')
                  : sortOrder === 'desc'
                    ? t('降順 — クリックで昇順', 'Descending — click to reverse')
                    : t('昇順 — クリックで降順', 'Ascending — click to reverse')
              }
            >
              {sortOrder === 'desc' ? (
                <ArrowDown className="w-3.5 h-3.5" />
              ) : (
                <ArrowUp className="w-3.5 h-3.5 text-[#7fb2ec]" />
              )}
            </button>
          </>
        ) : (
          <>
            <select
              value={String(zoomScale)}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                setZoomScale(val);
                if (val <= 1) setPan({ x: 0, y: 0 });
              }}
              className="bg-transparent text-slate-200 text-[11px] outline-none cursor-pointer tabular-nums"
              title={t('表示倍率 (ホイールで拡大・Ctrl+0でFit)', 'Zoom level (Wheel to zoom, Ctrl+0 to fit)')}
            >
              <option value="1" className="bg-[#141c2a]">
                {zoomScale === 1 ? 'Fit' : `${Math.round(zoomScale * 100)}%`}
              </option>
              <option value="0.5" className="bg-[#141c2a]">50%</option>
              <option value="0.75" className="bg-[#141c2a]">75%</option>
              <option value="1.5" className="bg-[#141c2a]">150%</option>
              <option value="2" className="bg-[#141c2a]">200%</option>
              <option value="3" className="bg-[#141c2a]">300%</option>
              <option value="4" className="bg-[#141c2a]">400%</option>
            </select>

            <button
              onClick={() => setSplitCompare((s) => !s)}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[10.5px] cursor-pointer transition-colors ${
                splitCompare
                  ? 'bg-[#22334c] text-[#9ac6f5] ring-1 ring-[#5b9bd5]/60'
                  : 'bg-[#162030] text-slate-200 hover:bg-[#202e46]'
              }`}
              title={t('調整前 / 調整後 分割バー比較 (;)', 'Before / After split view (;)')}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>{t('比較', 'Compare')}</span>
            </button>

            <button
              onMouseDown={() => setShowOriginalHold(true)}
              onMouseUp={() => setShowOriginalHold(false)}
              onMouseLeave={() => setShowOriginalHold(false)}
              className={`p-1.5 rounded cursor-pointer ${
                showOriginalHold
                  ? 'bg-[#22334c] text-[#9ac6f5]'
                  : 'text-slate-300 hover:bg-[#192436] hover:text-white'
              }`}
              title={t('長押しで調整前を表示 (\\)', 'Hold to preview original (\\)')}
            >
              <Eye className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => setShowShortcuts(true)}
              className="p-1.5 rounded text-slate-400 hover:bg-[#192436] hover:text-white cursor-pointer"
              title={t('ショートカット一覧 (?)', 'Keyboard shortcuts (?)')}
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    </footer>
  );

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#080c14] text-[#f0f4f8] overflow-hidden"
      onClick={() => openMenu && setOpenMenu(null)}
    >
      {/* Hidden global file/folder inputs */}
      <input
        ref={addPhotoInputRef}
        type="file"
        multiple
        accept=".raf,.RAF,.arw,.ARW,.cr2,.CR2,.cr3,.CR3,.nef,.NEF,.nrw,.NRW,.orf,.ORF,.rw2,.RW2,.dng,.DNG,.pef,.PEF,.srw,.SRW,image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleImportFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={addFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            const rel = (e.target.files[0] as File & { webkitRelativePath?: string })
              .webkitRelativePath;
            handleImportFiles(e.target.files, rel ? rel.split('/')[0] : 'フォルダ');
          }
          e.target.value = '';
        }}
      />

      {/* Frameless Integrated Top Bar (40px — native Windows controls integrated seamlessly) */}
      <header
        onMouseDown={(e) => {
          if (e.button !== 0 || !window.pelagicApi?.isNativeShell) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select, .pelagic-no-drag')) return;
          window.pelagicApi.windowStartDrag?.();
        }}
        onDoubleClick={(e) => {
          if (!window.pelagicApi?.isNativeShell) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select, .pelagic-no-drag')) return;
          window.pelagicApi.windowToggleMaximize?.();
        }}
        className={`relative h-[40px] shrink-0 flex items-center justify-between pl-3 bg-[#0d1219] border-b border-white/[0.06] text-[12px] select-none pelagic-drag ${
          window.pelagicApi?.isNativeShell
            ? 'pr-0'
            : window.pelagicApi?.isElectron
              ? 'pr-[144px]'
              : 'pr-3'
        }`}
      >
        {/* Left: App Menu + Prev/Next + Breadcrumbs */}
        <div className="flex items-center gap-2 min-w-0 pelagic-no-drag">
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setOpenMenu(openMenu === 'app' ? null : 'app')}
              className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-[#162030] font-semibold text-white cursor-pointer"
            >
              <PelagicLogo className="w-[18px] h-[18px] shrink-0" />
              <span className="tracking-wide text-[12.5px]">Pelagic</span>
              <ChevronDown className="w-3 h-3 text-slate-400" />
            </button>
            {openMenu === 'app' && (
              <div className="absolute left-0 mt-1 w-[212px] p-1.5 rounded-lg bg-[#101722]/98 border border-white/12 shadow-2xl z-50 text-[11.5px] text-slate-200 space-y-0.5">
                <button
                  onClick={() => {
                    if (window.pelagicApi?.openFilesDialog) {
                      void handleOpenNativeFiles();
                    } else {
                      addPhotoInputRef.current?.click();
                    }
                    setOpenMenu(null);
                  }}
                  className="w-full pl-5 pr-3 py-1.5 rounded-[5px] text-left hover:bg-[#2f6fb5] hover:text-white cursor-pointer transition-colors"
                >
                  {t('写真を追加...', 'Import Photos...')}
                </button>
                <button
                  onClick={() => {
                    if (window.pelagicApi?.isElectron) {
                      handleOpenNativeFolder();
                    } else {
                      addFolderInputRef.current?.click();
                    }
                    setOpenMenu(null);
                  }}
                  className="w-full pl-5 pr-3 py-1.5 rounded-[5px] text-left hover:bg-[#2f6fb5] hover:text-white cursor-pointer transition-colors"
                >
                  {t('フォルダを追加...', 'Add Folder...')}
                </button>
                <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                <button
                  onClick={() => {
                    if (selectedPhoto) setExportTargets([selectedPhoto]);
                    setOpenMenu(null);
                  }}
                  disabled={!selectedPhoto}
                  className="w-full pl-5 pr-3 py-1.5 rounded-[5px] flex items-center justify-between text-left hover:bg-[#2f6fb5] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default cursor-pointer transition-colors group"
                >
                  <span>{t('エクスポート...', 'Export...')}</span>
                  <span className="text-[10.5px] text-slate-500 group-hover:text-white/80">Ctrl+E</span>
                </button>
                <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                <button
                  onClick={() => {
                    setShowSettings(true);
                    setOpenMenu(null);
                  }}
                  className="w-full pl-5 pr-3 py-1.5 rounded-[5px] flex items-center justify-between text-left hover:bg-[#2f6fb5] hover:text-white cursor-pointer transition-colors group"
                >
                  <span>{t('設定...', 'Settings...')}</span>
                  <span className="text-[10.5px] text-slate-500 group-hover:text-white/80">Ctrl+,</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center text-slate-500">
            <button
              onClick={() => navigatePhoto(-1)}
              className="p-1 rounded hover:bg-[#162030] hover:text-white cursor-pointer"
              title={t('前の写真 (←)', 'Previous photo (←)')}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => navigatePhoto(1)}
              className="p-1 rounded hover:bg-[#162030] hover:text-white cursor-pointer"
              title={t('次の写真 (→)', 'Next photo (→)')}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2 text-[11.5px] text-slate-400 min-w-0">
            {(() => {
              const filterLabel =
                catalogFilter.type === 'folder'
                  ? catalogFilter.name
                  : catalogFilter.type === 'recent'
                    ? t('最近の追加', 'Recently Added')
                    : catalogFilter.type === 'edited'
                      ? t('最近の編集', 'Recently Edited')
                      : catalogFilter.type === 'album'
                        ? albums.find((a) => a.id === catalogFilter.id)?.name ||
                          t('アルバム', 'Album')
                        : catalogFilter.type === 'map'
                          ? t('地図', 'Map')
                          : catalogFilter.type === 'trash'
                            ? t('ごみ箱', 'Trash')
                            : t('すべての写真', 'All Photos');
              return (
                <span
                  className="text-slate-200 truncate max-w-[24vw] text-[12px] font-medium"
                  title={
                    selectedPhoto
                      ? selectedPhoto.filePath ||
                        (selectedPhoto.folderName
                          ? `${selectedPhoto.folderName}/${selectedPhoto.name}`
                          : selectedPhoto.name)
                      : filterLabel
                  }
                >
                  {selectedPhoto ? selectedPhoto.name : filterLabel}
                </span>
              );
            })()}
            {isSingleView && selectedPhoto && (
              <div className="flex items-center text-slate-500 shrink-0 pl-1">
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={selectedPhoto.historyIndex <= 0}
                  className="p-1 rounded hover:bg-[#162030] hover:text-white disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                  title={t('元に戻す (Ctrl+Z)', 'Undo (Ctrl+Z)')}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={selectedPhoto.historyIndex >= selectedPhoto.history.length - 1}
                  className="p-1 rounded hover:bg-[#162030] hover:text-white disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                  title={t('やり直す (Ctrl+Y)', 'Redo (Ctrl+Y)')}
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Center: Clean Titlebar Search (Enter to commit, Ctrl+F to focus, history & autocomplete) */}
        <SearchBar
          inputRef={searchInputRef}
          committedQuery={searchQuery}
          isSearching={isSearching}
          totalPhotoCount={activePhotos.length}
          hasPhotos={activePhotos.length > 0}
          onCommit={commitSearch}
          onClear={clearSearch}
          onToggleAiIndexing={(isIndexing) => {
            if (isIndexing) {
              userPausedAiIndexingRef.current = true;
              stopAiIndexing();
            } else {
              userPausedAiIndexingRef.current = false;
              void startAiIndexing(activePhotos);
            }
          }}
        />

        {/* Right: Unified EXIF + Export */}
        <div className="flex items-center gap-3 pelagic-no-drag">
          {selectedPhoto && (
            <div className="hidden md:flex items-center gap-2.5 text-[11px] text-slate-400 tabular-nums">
              {selectedPhoto.exif.iso && <span>ISO {selectedPhoto.exif.iso}</span>}
              {selectedPhoto.exif.focalLength && <span>{selectedPhoto.exif.focalLength}</span>}
              {selectedPhoto.exif.aperture && (
                <span>{selectedPhoto.exif.aperture.replace(/^f\//i, 'ƒ/')}</span>
              )}
              {selectedPhoto.exif.shutterSpeed && <span>{selectedPhoto.exif.shutterSpeed}</span>}
            </div>
          )}

          <button
            onClick={() => {
              const targets =
                selectedIds.length > 1
                  ? activePhotos.filter((p) => selectedIds.includes(p.id))
                  : selectedPhoto
                    ? [selectedPhoto]
                    : [];
              if (targets.length && !selectedPhoto?.trashed) setExportTargets(targets);
            }}
            disabled={!selectedPhoto || selectedPhoto.trashed}
            className="px-3 py-1 rounded bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[11px] font-medium text-[#f5f9ff] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            {t('エクスポート', 'Export')}
          </button>

          {window.pelagicApi?.isNativeShell && (
            <div className="flex items-stretch h-[40px] ml-1 border-l border-white/[0.05]">
              <button
                type="button"
                onClick={() => window.pelagicApi?.windowMinimize?.()}
                title={t('最小化', 'Minimize')}
                className="w-[44px] h-full flex items-center justify-center text-[#94a8c5] hover:bg-white/[0.07] hover:text-white transition-colors cursor-pointer"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M1 5.5H9" stroke="currentColor" strokeWidth="1.1" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => window.pelagicApi?.windowToggleMaximize?.()}
                title={isWindowMaximized ? t('元に戻す', 'Restore') : t('最大化', 'Maximize')}
                className="w-[44px] h-full flex items-center justify-center text-[#94a8c5] hover:bg-white/[0.07] hover:text-white transition-colors cursor-pointer"
              >
                {isWindowMaximized ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <path d="M2.5 3.5V1.5H8.5V7.5H6.5" stroke="currentColor" strokeWidth="1.05" />
                    <rect x="1.5" y="3.5" width="5" height="5" stroke="currentColor" strokeWidth="1.05" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1.1" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                onClick={() => window.pelagicApi?.windowClose?.()}
                title={t('閉じる', 'Close')}
                className="w-[46px] h-full flex items-center justify-center text-[#94a8c5] hover:bg-[#e81123] hover:text-white transition-colors cursor-pointer"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" strokeWidth="1.15" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <div className="relative flex-1 flex min-h-0 min-w-0 overflow-hidden">
        <div
          className={`relative z-0 isolate flex-1 flex min-h-0 min-w-0 overflow-hidden ${
            viewMode === 'single' && !zoomAnim ? 'invisible pointer-events-none' : ''
          }`}
        >
          <CatalogView
            photos={photos}
            filteredPhotos={filteredPhotos}
            baseFilteredCount={baseFilteredCount}
            extCounts={extCounts}
            selectedExts={selectedExts}
            onToggleExtFilter={toggleExtFilter}
            onClearExtFilter={clearExtFilter}
            onClearSearchQuery={clearSearch}
            similarSourceName={similarSourcePhoto?.name ?? null}
            onFindSimilar={handleFindSimilar}
            onClearSimilar={() => setSimilarSourcePhoto(null)}
            albums={albums}
            activeFilter={catalogFilter}
            searchQuery={searchQuery}
            isLoadingCatalog={isInitialCatalogLoading}
            isSearching={isSearching}
            searchStatusText={searchStatusText}
            parsedSearchChips={parsedChips}
            searchError={searchError}
            onRetrySearch={retryAiSearch}
            selectedPhotoId={selectedId}
            selectedIds={selectedIds}
            hasCopiedEdits={Boolean(copiedEdits)}
            thumbSize={thumbSize}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onChangeFilter={(f) => {
              setSimilarSourcePhoto(null);
              setCatalogFilter((prev) => {
                if (JSON.stringify(prev) !== JSON.stringify(f)) {
                  setSelectedId(null);
                  setSelectedIds([]);
                }
                return f;
              });
            }}
            onSelectPhoto={handleSelectPhoto}
            onClearSelection={() => setSelectedIds(selectedId ? [selectedId] : [])}
            onDeselectAll={() => {
              setSelectedId(null);
              setSelectedIds([]);
            }}
            onOpenEdit={(id, sourceRect, naturalAspect) =>
              openPhotoWithZoom(id, sourceRect, naturalAspect)
            }
            initialScrollTop={
              catalogScrollByFilterRef.current[getFilterStorageKey(catalogFilter)] ?? 0
            }
            onScrollTopChange={(top) => {
              const key = getFilterStorageKey(catalogFilter);
              catalogScrollByFilterRef.current[key] = Math.round(top);
              if (scrollSaveTimerRef.current !== null) {
                window.clearTimeout(scrollSaveTimerRef.current);
              }
              scrollSaveTimerRef.current = window.setTimeout(() => {
                scrollSaveTimerRef.current = null;
                patchPelagicSettings({
                  catalogScrollByFilter: catalogScrollByFilterRef.current,
                });
              }, 400);
            }}
            isHidden={viewMode === 'single'}
            hiddenPhotoId={
              zoomAnim && !zoomAnim.settled ? zoomAnim.photoId : null
            }
            onMapDrawerPhotoIdsChange={setMapDrawerPhotoIds}
            onCreateAlbum={(name) =>
              setAlbums((prev) => [...prev, { id: `alb-${Date.now()}`, name }])
            }
            onAddPhotosToAlbum={handleAddPhotosToAlbum}
            onRemovePhotosFromAlbum={handleRemovePhotosFromAlbum}
            onDeleteAlbum={handleDeleteAlbum}
            onImportFiles={handleImportFiles}
            onOpenNativeFiles={window.pelagicApi?.openFilesDialog ? handleOpenNativeFiles : undefined}
            onDropNativeFiles={window.pelagicApi?.handleDropFiles ? handleDropNativeFiles : undefined}
            onOpenNativeFolder={window.pelagicApi?.isElectron ? handleOpenNativeFolder : undefined}
            onRescanFolders={
              window.pelagicApi?.scanFolder && savedFolderPaths.length > 0
                ? () => void syncSavedFoldersWithNas(savedFolderPaths, true)
                : undefined
            }
            onRemoveFolder={handleRemoveFolder}
            onCopyEditsFromSelected={() => {
              if (selectedPhoto) {
                setCopiedEdits(structuredClone(selectedPhoto.edits));
                flashStatus(tLang('調整をコピーしました', 'Edits copied'));
              }
            }}
            onCopyEditsFromPhoto={(p) => {
              setCopiedEdits(structuredClone(p.edits));
              flashStatus(tLang('調整をコピーしました', 'Edits copied'));
            }}
            onCopyPhotoImage={(p) => void handleCopyPhotoImage(p, false)}
            onBatchPasteEdits={handleBatchPasteEdits}
            onBatchResetEdits={handleBatchResetEdits}
            onBatchExport={(targets) => setExportTargets(targets)}
            onMoveToTrash={(ids) => handleMoveToTrash(ids)}
            onRestorePhoto={handleRestorePhoto}
            onRestorePhotos={handleRestorePhotos}
            onRestoreAllTrash={handleRestoreAllTrash}
            centerFooter={centerFooterBar}
          />
        </div>
        {viewMode === 'single' && (
          <div
            ref={editLayerRef}
            onClick={() => singleContextMenu && setSingleContextMenu(null)}
            className="absolute inset-0 z-20 flex min-h-0 min-w-0 overflow-hidden bg-[#070b12] will-change-[opacity]"
          >
            {/* Left Collapsible Sidebar (Navigator + Presets) */}
            {!fullscreenPreview && selectedPhoto && (
              <div className="relative flex shrink-0 min-h-0">
                {showEditLeftPanel && (
                  <aside
                    style={{ width: `${editLeftPanelWidth}px` }}
                    className="shrink-0 bg-[#0d1219] border-r border-white/[0.08] flex flex-col min-h-0"
                  >
                    {/* Navigator */}
                    {(() => {
                      void editedThumbTick;
                      const pKey = selectedPhoto.filePath || selectedPhoto.id;
                      const navImg =
                        (hasNonDefaultEdits(selectedPhoto.edits)
                          ? (
                              getEditedThumb(pKey, computeEditsSignature(selectedPhoto.edits)) ??
                              getLatestEditedThumb(pKey)
                            )?.blobUrl
                          : null) ||
                        (selectedPhoto.thumbnailUrl
                          ? getCachedThumb(selectedPhoto.thumbnailUrl)?.blobUrl
                          : null) ||
                        selectedPhoto.thumbnailUrl;
                      const fitW = editCanvasFitSize?.w || 400;
                      const fitH = editCanvasFitSize?.h || 300;
                      const stageW = editViewportSize.w || fitW;
                      const stageH = editViewportSize.h || fitH;
                      const scaledW = Math.max(1, fitW * zoomScale);
                      const scaledH = Math.max(1, fitH * zoomScale);
                      const boxFracW = Math.min(1, stageW / scaledW);
                      const boxFracH = Math.min(1, stageH / scaledH);
                      const isViewportCropped = boxFracW < 0.995 || boxFracH < 0.995;
                      const leftFrac = Math.max(
                        0,
                        Math.min(1 - boxFracW, 0.5 - pan.x / scaledW - boxFracW / 2)
                      );
                      const topFrac = Math.max(
                        0,
                        Math.min(1 - boxFracH, 0.5 - pan.y / scaledH - boxFracH / 2)
                      );
                      // Compute exact inner thumbnail dimensions inside the Navigator preview box
                      const navMaxW = Math.max(80, editLeftPanelWidth - 20);
                      const navMaxH = 126;
                      const imgAsp = fitW / Math.max(1, fitH);
                      const navImgW =
                        navMaxW / navMaxH > imgAsp
                          ? Math.round(navMaxH * imgAsp)
                          : navMaxW;
                      const navImgH =
                        navMaxW / navMaxH > imgAsp
                          ? navMaxH
                          : Math.round(navMaxW / Math.max(0.1, imgAsp));

                      const updatePanFromNav = (ev: React.PointerEvent<HTMLDivElement>) => {
                        if (!isViewportCropped) return;
                        const rect = ev.currentTarget.getBoundingClientRect();
                        const rx = (ev.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
                        const ry = (ev.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
                        const maxX = Math.max(0, (scaledW - stageW) / 2);
                        const maxY = Math.max(0, (scaledH - stageH) / 2);
                        setPan({
                          x: Math.max(-maxX, Math.min(maxX, -rx * scaledW)),
                          y: Math.max(-maxY, Math.min(maxY, -ry * scaledH)),
                        });
                      };
                      return (
                        <div className="shrink-0 p-2.5 border-b border-white/[0.08] space-y-2">
                          <div className="flex items-center justify-between text-[10.5px]">
                            <span className="font-medium text-slate-300">
                              {t('ナビゲーター', 'Navigator')}
                            </span>
                            <div className="flex items-center gap-1">
                              {(
                                [
                                  { label: 'FIT', val: 1 },
                                  { label: '200%', val: 2 },
                                  { label: '300%', val: 3 },
                                ] as const
                              ).map((z) => {
                                const active =
                                  z.val === 1
                                    ? Math.abs(zoomScale - 1) < 0.05
                                    : Math.abs(zoomScale - z.val) < 0.15;
                                return (
                                  <button
                                    key={z.label}
                                    type="button"
                                    onClick={() => {
                                      setZoomScale(z.val);
                                      if (z.val === 1) setPan({ x: 0, y: 0 });
                                    }}
                                    className={`px-1.5 py-0.5 rounded text-[9.5px] cursor-pointer transition-colors ${
                                      active
                                        ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                                        : 'text-slate-400 hover:text-white hover:bg-[#162030]'
                                    }`}
                                  >
                                    {z.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          <div className="h-[126px] rounded bg-[#080c14] overflow-hidden flex items-center justify-center">
                            <div
                              style={{ width: `${navImgW}px`, height: `${navImgH}px` }}
                              onPointerDown={(ev) => {
                                if (!isViewportCropped) return;
                                ev.currentTarget.setPointerCapture(ev.pointerId);
                                updatePanFromNav(ev);
                              }}
                              onPointerMove={(ev) => {
                                if (ev.buttons !== 1 || !isViewportCropped) return;
                                updatePanFromNav(ev);
                              }}
                              className={`relative overflow-hidden ${
                                isViewportCropped ? 'cursor-move' : 'cursor-default'
                              }`}
                            >
                              {navImg && (
                                <img
                                  src={navImg}
                                  alt={selectedPhoto.name}
                                  draggable={false}
                                  className="w-full h-full object-cover pointer-events-none select-none"
                                />
                              )}
                              {isViewportCropped && (
                                <div
                                  className="absolute border border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] pointer-events-none"
                                  style={{
                                    width: `${boxFracW * 100}%`,
                                    height: `${boxFracH * 100}%`,
                                    left: `${leftFrac * 100}%`,
                                    top: `${topFrac * 100}%`,
                                  }}
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Presets List */}
                    <div className="flex-1 min-h-0 p-2.5 flex flex-col">
                      <PresetsView
                        presets={presets}
                        previewImageUrl={
                          (selectedPhoto.thumbnailUrl
                            ? getCachedThumb(selectedPhoto.thumbnailUrl)?.blobUrl
                            : null) || selectedPhoto.thumbnailUrl
                        }
                        exif={selectedPhoto.exif}
                        currentEdits={selectedPhoto.edits}
                        activePresetId={activePresetId}
                        presetAmount={presetAmount}
                        onChangePresetAmount={(amt) => {
                          setPresetAmount(amt);
                          const p = presets.find((x) => x.id === activePresetId);
                          if (!p) return;
                          const def = createDefaultEdits();
                          const scale = amt / 100;
                          const nonScaledKeys = new Set<keyof EditParams>([
                            'toningHighlightHue',
                            'toningShadowHue',
                            'grainSize',
                            'vignetteSize',
                            'vignetteFeather',
                            'bokehFocusX',
                            'bokehFocusY',
                            'bokehFocusRadius',
                            'relightDepth',
                            'relightLightX',
                            'relightLightY',
                            'sunraysX',
                            'sunraysY',
                            'sunraysWarmth',
                            'atmosphereDepth',
                            'atmosphereLightness',
                            'waterDepth',
                            'magicLightSize',
                            'studioLightX',
                            'studioLightY',
                          ]);
                          const scaled: EditParams = {
                            ...def,
                            cropRect: selectedPhoto.edits.cropRect,
                            rotation: selectedPhoto.edits.rotation,
                            rotate90: selectedPhoto.edits.rotate90,
                            flipH: selectedPhoto.edits.flipH,
                            flipV: selectedPhoto.edits.flipV,
                            aspectRatio: selectedPhoto.edits.aspectRatio,
                            ...p.edits,
                          };
                          (Object.keys(p.edits) as Array<keyof EditParams>).forEach((k) => {
                            if (nonScaledKeys.has(k)) return;
                            const pv = p.edits[k];
                            const dv = def[k];
                            if (typeof pv === 'number' && typeof dv === 'number') {
                              (scaled as unknown as Record<string, number>)[k] =
                                dv + (pv - dv) * scale;
                            }
                          });
                          if (p.edits.hsl) {
                            const nextHsl = createDefaultEdits().hsl;
                            (Object.keys(nextHsl) as Array<keyof typeof nextHsl>).forEach((ck) => {
                              const src = p.edits.hsl?.[ck];
                              if (src) {
                                nextHsl[ck] = {
                                  hue: Math.round(src.hue * scale),
                                  saturation: Math.round(src.saturation * scale),
                                  luminance: Math.round(src.luminance * scale),
                                };
                              }
                            });
                            scaled.hsl = nextHsl;
                          }
                          if (p.edits.curves) {
                            const scaleCurve = (pts: EditParams['curves']['rgb']) =>
                              pts.map((pt) => ({ x: pt.x, y: pt.x + (pt.y - pt.x) * scale }));
                            scaled.curves = {
                              rgb: scaleCurve(p.edits.curves.rgb),
                              red: scaleCurve(p.edits.curves.red),
                              green: scaleCurve(p.edits.curves.green),
                              blue: scaleCurve(p.edits.curves.blue),
                            };
                          }
                          scaled.filmStrength = Math.round((p.edits.filmStrength ?? 100) * scale);
                          updateEdits(scaled, true);
                        }}
                        onCommitPresetAmount={commitHistory}
                        onApplyPreset={(preset) => {
                          if (activePresetId === preset.id) {
                            clearActivePreset();
                            return;
                          }
                          if (!activePresetId) {
                            prePresetEditsRef.current = structuredClone(selectedPhoto.edits);
                          }
                          const merged: EditParams = {
                            ...createDefaultEdits(),
                            cropRect: selectedPhoto.edits.cropRect,
                            rotation: selectedPhoto.edits.rotation,
                            rotate90: selectedPhoto.edits.rotate90,
                            flipH: selectedPhoto.edits.flipH,
                            flipV: selectedPhoto.edits.flipV,
                            aspectRatio: selectedPhoto.edits.aspectRatio,
                            ...preset.edits,
                          };
                          setActivePresetId(preset.id);
                          setPresetAmount(100);
                          updateEdits(merged, true);
                          commitHistory();
                        }}
                        onSaveCustomPreset={(name) => {
                          const savedEdits = structuredClone(selectedPhoto.edits);
                          savedEdits.cropRect = { x: 0, y: 0, w: 1, h: 1 };
                          savedEdits.rotation = 0;
                          savedEdits.rotate90 = 0;
                          savedEdits.flipH = false;
                          savedEdits.flipV = false;
                          savedEdits.aspectRatio = 'original';
                          const custom: PresetItem = {
                            id: `custom-${Date.now()}`,
                            name,
                            category: 'カスタム',
                            description: '',
                            isBuiltIn: false,
                            edits: savedEdits,
                          };
                          const next = [...presets, custom];
                          setPresets(next);
                          persistCustomPresets(next);
                          setActivePresetId(custom.id);
                        }}
                        onRenamePreset={(id, name) => {
                          const next = presets.map((p) => (p.id === id ? { ...p, name } : p));
                          setPresets(next);
                          persistCustomPresets(next);
                        }}
                        onDuplicatePreset={(preset) => {
                          const copy: PresetItem = {
                            ...structuredClone(preset),
                            id: `custom-${Date.now()}`,
                            name: `${preset.name} コピー`,
                            category: 'カスタム',
                            isBuiltIn: false,
                          };
                          const next = [...presets, copy];
                          setPresets(next);
                          persistCustomPresets(next);
                        }}
                        onDeletePreset={(id) => {
                          const next = presets.filter((p) => p.id !== id);
                          setPresets(next);
                          persistCustomPresets(next);
                          if (activePresetId === id) setActivePresetId(null);
                        }}
                      />
                    </div>
                  </aside>
                )}
                {showEditLeftPanel && (
                  <div
                    onPointerDown={(e) => {
                      e.preventDefault();
                      const startX = e.clientX;
                      const startW = editLeftPanelWidth;
                      const onMove = (ev: PointerEvent) => {
                        const next = Math.max(200, Math.min(460, Math.round(startW + (ev.clientX - startX))));
                        setEditLeftPanelWidth(next);
                      };
                      const onUp = (ev: PointerEvent) => {
                        window.removeEventListener('pointermove', onMove);
                        window.removeEventListener('pointerup', onUp);
                        const finalW = Math.max(200, Math.min(460, Math.round(startW + (ev.clientX - startX))));
                        setEditLeftPanelWidth(finalW);
                        try {
                          localStorage.setItem('pelagic_edit_left_width_v1', String(finalW));
                        } catch {
                          // ignore
                        }
                      };
                      window.addEventListener('pointermove', onMove);
                      window.addEventListener('pointerup', onUp);
                    }}
                    className="w-1.5 -ml-0.5 cursor-col-resize hover:bg-[#3b7fc4]/45 active:bg-[#3b7fc4]/70 transition-colors shrink-0 z-20"
                    title={t('ドラッグで幅を調整', 'Drag to resize')}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setShowEditLeftPanel((v) => !v)}
                  className="absolute top-1/2 -translate-y-1/2 -right-3.5 z-30 w-3.5 h-12 rounded-r bg-[#131b29] hover:bg-[#1e2c42] border border-l-0 border-white/10 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
                  title={showEditLeftPanel ? t('左パネルを閉じる', 'Hide left panel') : t('左パネルを開く', 'Show left panel')}
                >
                  {showEditLeftPanel ? (
                    <ChevronLeft className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                </button>
              </div>
            )}

            {/* Center Pure Dark Canvas Viewport (Fullscreen Zoom + Drag Pan + CropOverlay!) */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#080c14]">
              <div
                ref={editViewportRef}
                className={`flex-1 min-h-0 relative flex items-center justify-center overflow-hidden p-4 ${
                  zoomScale > 1 && !cropEditing ? 'cursor-grab active:cursor-grabbing' : ''
                }`}
                onWheel={(e) => {
                  if (cropEditing) return;
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 0.15 : -0.15;
                  setZoomScale((prev) => {
                    const next = Math.max(0.5, Math.min(4, +(prev + delta).toFixed(2)));
                    if (next <= 1) setPan({ x: 0, y: 0 });
                    return next;
                  });
                }}
                onPointerDown={(e) => {
                  if (zoomScale <= 1 || cropEditing || splitCompare) return;
                  const sx = e.clientX;
                  const sy = e.clientY;
                  const orig = { ...pan };
                  const onMove = (ev: PointerEvent) => {
                    setPan({ x: orig.x + (ev.clientX - sx), y: orig.y + (ev.clientY - sy) });
                  };
                  const onUp = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                  };
                  window.addEventListener('pointermove', onMove);
                  window.addEventListener('pointerup', onUp);
                }}
                onDoubleClick={() => {
                  if (cropEditing) return;
                  if (zoomScale !== 1) {
                    setZoomScale(1);
                    setPan({ x: 0, y: 0 });
                  } else {
                    setZoomScale(2);
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.files?.length) handleImportFiles(e.dataTransfer.files);
                }}
              >
                {selectedPhoto ? (
                  <div
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const menuW = 210;
                      const menuH = 184;
                      setSingleContextMenu({
                        x: Math.min(e.clientX, window.innerWidth - menuW),
                        y: Math.min(e.clientY, window.innerHeight - menuH),
                      });
                    }}
                    className="relative flex items-center justify-center max-w-full max-h-full"
                    style={{
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoomScale})`,
                      transformOrigin: 'center center',
                    }}
                  >
                    <canvas
                      ref={canvasRef}
                      style={
                        editCanvasFitSize
                          ? {
                              width: `${editCanvasFitSize.w}px`,
                              height: `${editCanvasFitSize.h}px`,
                            }
                          : undefined
                      }
                      className={`block shadow-2xl shadow-black/70 ${
                        editCanvasFitSize
                          ? ''
                          : fullscreenPreview
                            ? 'max-w-full max-h-[calc(100vh-90px)] w-auto h-auto'
                            : 'max-w-full max-h-[calc(100vh-112px)] w-auto h-auto'
                      } ${(zoomAnim && !zoomAnim.settled) || renderedPhotoId !== selectedPhoto.id ? 'opacity-0' : 'opacity-100'}`}
                    />

                    {/* Centered icon-only HD loading spinner (no text) */}
                    {isLoadingFullRes && (!zoomAnim || zoomAnim.settled) && (
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                        <div className="w-10 h-10 rounded-full bg-[#080c14]/70 border border-white/12 backdrop-blur-md shadow-2xl flex items-center justify-center">
                          <Loader2 className="w-5 h-5 animate-spin text-[#7fb2ec]" />
                        </div>
                      </div>
                    )}

                    {/* Crop Overlay (Rule of Thirds + 4 Corner Handles) */}
                    {cropEditing && (
                      <CropOverlay
                        cropRect={selectedPhoto.edits.cropRect}
                        onChange={(cropRect) => updateEdits({ cropRect })}
                        onCommit={commitHistory}
                      />
                    )}

                    {splitCompare && !cropEditing && (
                      <div
                        className="absolute inset-0 cursor-ew-resize"
                        onPointerDown={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const update = (clientX: number) => {
                            setSplitPos(
                              Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width))
                            );
                          };
                          update(e.clientX);
                          const onMove = (ev: PointerEvent) => update(ev.clientX);
                          const onUp = () => {
                            window.removeEventListener('pointermove', onMove);
                            window.removeEventListener('pointerup', onUp);
                          };
                          window.addEventListener('pointermove', onMove);
                          window.addEventListener('pointerup', onUp);
                        }}
                      >
                        <div
                          className="absolute top-0 bottom-0 w-px bg-white/85"
                          style={{ left: `${splitPos * 100}%` }}
                        >
                          <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/60 text-[10px] text-slate-200 whitespace-nowrap">
                            {t('調整前', 'Before')}
                          </div>
                          <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/60 text-[10px] text-slate-200 whitespace-nowrap">
                            {t('調整後', 'After')}
                          </div>
                          <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-white text-[#080c14] flex items-center justify-center text-[9px] font-bold shadow">
                            ◂▸
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-slate-500 text-xs">{t('写真を選択してください', 'Select a photo')}</div>
                )}

                {singleContextMenu && selectedPhoto && (
                  <div
                    style={{ left: `${singleContextMenu.x}px`, top: `${singleContextMenu.y}px` }}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className="fixed z-50 w-[212px] p-1.5 rounded-lg bg-[#101722]/98 border border-white/12 shadow-2xl text-[11.5px] text-slate-200 space-y-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSingleContextMenu(null);
                        void handleCopyPhotoImage(selectedPhoto, true);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                    >
                      <Copy className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                      <span>{t('画像をコピー', 'Copy Image')}</span>
                    </button>
                    {!selectedPhoto.trashed && (
                      <>
                        <button
                          type="button"
                          disabled={!hasPhotoAiEmbedding(selectedPhoto.filePath || selectedPhoto.id)}
                          onClick={() => {
                            setSingleContextMenu(null);
                            handleFindSimilar(selectedPhoto);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
                        >
                          <Search className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                          <span>
                            {hasPhotoAiEmbedding(selectedPhoto.filePath || selectedPhoto.id)
                              ? t('似た写真を探す', 'Find Similar Photos')
                              : t('似た写真を探す (未解析)', 'Find Similar Photos (Unindexed)')}
                          </span>
                        </button>
                        <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                        <button
                          type="button"
                          disabled={!hasNonDefaultEdits(selectedPhoto.edits)}
                          onClick={() => {
                            setSingleContextMenu(null);
                            setCopiedEdits(structuredClone(selectedPhoto.edits));
                            flashStatus(tLang('調整をコピーしました', 'Edits copied'));
                          }}
                          className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
                        >
                          <ClipboardCopy className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                          <span>{t('調整をコピー', 'Copy Edits')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!copiedEdits}
                          onClick={() => {
                            setSingleContextMenu(null);
                            if (copiedEdits) {
                              const pasted = structuredClone(copiedEdits);
                              updateEdits(pasted);
                              commitHistory();
                              flashStatus(tLang('調整をペーストしました', 'Edits pasted'));
                            }
                          }}
                          className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
                        >
                          <ClipboardPaste className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                          <span>{t('調整をペースト', 'Paste Edits')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!hasNonDefaultEdits(selectedPhoto.edits)}
                          onClick={() => {
                            setSingleContextMenu(null);
                            handleResetAll();
                          }}
                          className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-rose-500/25 text-rose-300 text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-default transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                          <span>{t('調整をリセット', 'Reset Edits')}</span>
                        </button>
                        <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                        <button
                          type="button"
                          onClick={() => {
                            setSingleContextMenu(null);
                            setExportTargets([selectedPhoto]);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                          <span>{t('エクスポート...', 'Export...')}</span>
                        </button>
                        {selectedPhoto.filePath && window.pelagicApi?.revealInExplorer && (
                          <button
                            type="button"
                            onClick={() => {
                              const fp = selectedPhoto.filePath!;
                              setSingleContextMenu(null);
                              void window.pelagicApi?.revealInExplorer?.(fp);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                          >
                            <FolderOpen className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                            <span>{t('エクスプローラーで開く', 'Reveal in Explorer')}</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {(() => {
                const thumbH = Math.max(54, filmstripHeight - 18);
                const thumbW = Math.round(thumbH * 1.5);
                return (
                  <div className="shrink-0 flex flex-col bg-[#0d1219]">
                    {/* Upward Drawer Handle: click to toggle, drag up/down to open, resize, or close */}
                    <div
                      onMouseDown={handleFilmstripDrawerMouseDown}
                      className={`h-[12px] cursor-row-resize z-20 flex items-center justify-center border-t transition-colors group/fsdrawer select-none ${
                        resizingFilmstrip
                          ? 'bg-[#162234] border-[#5b9bd5]/55'
                          : 'bg-[#0b1018] border-white/[0.06] hover:bg-[#131d2c] hover:border-white/[0.14]'
                      }`}
                      title={
                        showFilmstrip
                          ? t('クリックで閉じる / 上下ドラッグで高さ変更', 'Click to close / drag to resize')
                          : t('クリックまたは上へドラッグしてフィルムストリップを開く', 'Click or drag up to open filmstrip')
                      }
                    >
                      <div
                        className={`w-10 h-[3px] rounded-full transition-colors ${
                          resizingFilmstrip
                            ? 'bg-[#5b9bd5]'
                            : 'bg-slate-500/45 group-hover/fsdrawer:bg-slate-300/80'
                        }`}
                      />
                    </div>
                    <div
                      ref={filmstripRef}
                      style={{ height: showFilmstrip ? `${filmstripHeight}px` : '0px' }}
                      onWheel={(e) => {
                        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                          e.currentTarget.scrollLeft += e.deltaY;
                        }
                      }}
                      className={`relative overflow-x-auto overflow-y-hidden flex items-center gap-2 ${
                        showFilmstrip ? 'px-3 py-2' : 'px-3 py-0 pointer-events-none'
                      } ${resizingFilmstrip ? '' : 'transition-[height] duration-150 ease-out'}`}
                    >
                      {showFilmstrip &&
                        !isZoomingIn &&
                        filmstripPhotos.map((p) => {
                          void editedThumbTick;
                          const isActive = p.id === selectedPhoto?.id;
                          const pKey = p.filePath || p.id;
                          const isEdited = hasNonDefaultEdits(p.edits);
                          const editedUrl = isEdited
                            ? (
                                getEditedThumb(pKey, computeEditsSignature(p.edits)) ??
                                getLatestEditedThumb(pKey)
                              )?.blobUrl
                            : null;
                          const imgSrc =
                            editedUrl ||
                            (p.thumbnailUrl ? getCachedThumb(p.thumbnailUrl)?.blobUrl : null) ||
                            p.thumbnailUrl;
                          return (
                            <button
                              key={p.id}
                              data-filmstrip-active={isActive ? '1' : undefined}
                              title={p.name}
                              onClick={() => {
                                setSelectedId(p.id);
                                setSelectedIds([p.id]);
                              }}
                              style={{ height: `${thumbH}px`, width: `${thumbW}px` }}
                              className={`relative shrink-0 rounded overflow-hidden cursor-pointer ${
                                isActive
                                  ? 'ring-2 ring-[#5b9bd5]'
                                  : 'hover:ring-1 hover:ring-white/40'
                              }`}
                            >
                              <img
                                src={imgSrc}
                                alt={p.name}
                                className="w-full h-full object-cover"
                              />
                              {(p.exif.isRaw || (isEdited && !p.trashed)) && (
                                <div className="absolute top-1 right-1 flex items-center gap-0.5 pointer-events-none">
                                  {isEdited && !p.trashed && (
                                    <span className="p-0.5 rounded-[2px] bg-black/60 text-[#7fb2ec]">
                                      <SlidersHorizontal className="w-2.5 h-2.5" />
                                    </span>
                                  )}
                                  {p.exif.isRaw && (
                                    <span className="px-1 py-0.5 rounded-[2px] bg-black/60 text-[8.5px] font-medium text-slate-200/95 leading-none tracking-wider">
                                      RAW
                                    </span>
                                  )}
                                </div>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                );
              })()}

              {centerFooterBar}
            </div>

            {/* Right Panel (276px): Controlled solely by Far-Right Vertical Rail */}
            {!fullscreenPreview && (
            <>
            <aside className="w-[276px] shrink-0 bg-[#0d1219] border-l border-white/[0.06] flex flex-col min-h-0">
              {selectedPhoto && inspectorTab === 'tools' && (
                <>
                  <div className="px-3 pt-2.5 pb-1.5 shrink-0">
                    <div className="text-[11.5px] font-medium text-slate-200 mb-2">{t('ツール', 'Tools')}</div>
                    <div className="h-[54px] w-full overflow-hidden border-b border-white/[0.08]">
                      <svg viewBox="0 0 240 54" className="w-full h-full" preserveAspectRatio="none">
                        {[
                          { vals: histogram.luma, fill: 'rgba(200,205,215,0.22)' },
                          { vals: histogram.r, fill: 'rgba(239,68,68,0.34)' },
                          { vals: histogram.g, fill: 'rgba(34,197,94,0.32)' },
                          { vals: histogram.b, fill: 'rgba(59,130,246,0.36)' },
                        ].map((ch, idx) => {
                          const step = 240 / Math.max(1, ch.vals.length - 1);
                          let d = 'M 0 54';
                          ch.vals.forEach((v, i) => {
                            d += ` L ${(i * step).toFixed(1)} ${(54 - Math.min(1, v) * 50).toFixed(1)}`;
                          });
                          d += ' L 240 54 Z';
                          return <path key={idx} d={d} fill={ch.fill} />;
                        })}
                      </svg>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0">
                    <EditToolsPanel
                      edits={selectedPhoto.edits}
                      exif={selectedPhoto.exif}
                      disabledTools={disabledTools}
                      onToggleToolEnabled={(toolId) =>
                        setDisabledTools((prev) =>
                          prev.includes(toolId)
                            ? prev.filter((x) => x !== toolId)
                            : [...prev, toolId]
                        )
                      }
                      imageAspect={imageAspect}
                      cropEditing={cropEditing}
                      onSetCropEditing={setCropEditing}
                      selectedMaskId={selectedMaskId}
                      showMaskOverlay={showMaskOverlay}
                      onSelectMask={setSelectedMaskId}
                      onToggleMaskOverlay={() => setShowMaskOverlay((v) => !v)}
                      onChange={updateEdits}
                      onCommit={commitHistory}
                      onLoadCubeLut={handleLoadCubeLut}
                      onClearCubeLut={handleClearCubeLut}
                    />
                  </div>
                </>
              )}

              {selectedPhoto && inspectorTab === 'edits' && (
                <div
                  key="tab-edits"
                  className="flex-1 min-h-0 p-3 flex flex-col gap-3 overflow-hidden pelagic-panel-fade"
                >
                  <div className="flex-1 min-h-0 flex flex-col gap-2">
                    <div className="flex items-center justify-between shrink-0">
                      <span className="text-[11.5px] font-medium text-[#e4edf8]">
                        {t('適用中の編集', 'Active Edits')}
                      </span>
                      {appliedEditsSummary.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetAll}
                          className="flex items-center gap-1 text-[10.5px] text-slate-400 hover:text-white cursor-pointer"
                          title={t('すべての調整をリセット', 'Reset all edits')}
                        >
                          <RotateCcw className="w-3 h-3" />
                          {t('すべてリセット', 'Reset All')}
                        </button>
                      )}
                    </div>
                    {appliedEditsSummary.length === 0 ? (
                      <div className="text-[11px] text-slate-500 py-6 text-center">
                        {t('適用中の編集はありません', 'No active edits')}
                      </div>
                    ) : (
                      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-1">
                        {appliedEditsSummary.map((item) => (
                          <div
                            key={item.key}
                            className="px-2.5 py-1.5 rounded-[4px] bg-[#131b29] flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[#dce6f4] truncate">{tr(item.label)}</div>
                              <div className="text-[10px] text-[#7e93ad] truncate tabular-nums">
                                {tr(item.detail)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                updateEdits(item.resetPatch);
                                commitHistory();
                              }}
                              className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-[#1e2a3e] shrink-0 cursor-pointer"
                              title={t(`${item.label} をリセット`, `Reset ${tr(item.label)}`)}
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {selectedPhoto.history.length > 1 && (
                    <div className="shrink-0 max-h-[42%] flex flex-col gap-1.5 pt-2 border-t border-[#1c283b]">
                      <div className="flex items-center justify-between shrink-0">
                        <span className="text-[11px] font-medium text-[#7e92ad]">
                          {t('操作履歴', 'History')}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={handleUndo}
                            disabled={selectedPhoto.historyIndex <= 0}
                            className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-[#1e2a3e] disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                            title={t('元に戻す (Ctrl+Z)', 'Undo (Ctrl+Z)')}
                          >
                            <Undo2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={handleRedo}
                            disabled={selectedPhoto.historyIndex >= selectedPhoto.history.length - 1}
                            className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-[#1e2a3e] disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                            title={t('やり直す (Ctrl+Y)', 'Redo (Ctrl+Y)')}
                          >
                            <Redo2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-0.5">
                        {[...selectedPhoto.history]
                          .map((snap, idx) => ({
                            snap,
                            idx,
                            label:
                              idx === 0
                                ? t('読み込み時', 'Original')
                                : describeHistoryStep(selectedPhoto.history[idx - 1], snap),
                          }))
                          .reverse()
                          .map(({ snap, idx, label }) => {
                            const isCurrent = idx === selectedPhoto.historyIndex;
                            const isFuture = idx > selectedPhoto.historyIndex;
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => {
                                  draftEditsRef.current = null;
                                  setDraftEdits(null);
                                  const targetId = selectedPhoto.id;
                                  const restored = structuredClone(snap);
                                  setPhotos((prev) =>
                                    prev.map((p) => {
                                      if (p.id !== targetId) return p;
                                      if (p.filePath) persistPhotoEditsForPath(p.filePath, restored);
                                      return { ...p, historyIndex: idx, edits: restored };
                                    })
                                  );
                                }}
                                className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[11px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                  isCurrent
                                    ? 'bg-[#1c2a3f] text-[#f0f5fc] font-medium'
                                    : isFuture
                                      ? 'text-slate-500 hover:bg-[#131b29] hover:text-slate-300'
                                      : 'text-slate-300 hover:bg-[#131b29] hover:text-white'
                                }`}
                              >
                                <span className="truncate">{label}</span>
                                {isCurrent && (
                                  <span className="text-[9.5px] text-[#7fb2ec] shrink-0">
                                    {t('現在', 'Current')}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selectedPhoto && inspectorTab === 'info' && (
                <div key="tab-info" className="p-3 overflow-y-auto pelagic-panel-fade">
                  <HistogramView
                    histogram={histogram}
                    exif={selectedPhoto.exif}
                    fileName={selectedPhoto.name}
                  />
                </div>
              )}
            </aside>

            {/* Far-Right Vertical Rail */}
            <aside className="w-[54px] shrink-0 bg-[#0d1219] border-l border-white/[0.08] flex flex-col items-center py-2 gap-1">
              {(
                [
                  { id: 'tools', label: t('ツール', 'Tools'), icon: <Sliders className="w-4 h-4" /> },
                  { id: 'edits', label: t('編集', 'Edits'), icon: <History className="w-4 h-4" /> },
                  { id: 'info', label: t('情報', 'Info'), icon: <Info className="w-4 h-4" /> },
                ] as const
              ).map((item) => {
                const active = inspectorTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      if (item.id !== 'tools') setCropEditing(false);
                      setInspectorTab(item.id);
                    }}
                    className={`relative w-11 py-2 rounded-md flex flex-col items-center gap-1 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#1c283d] text-white font-medium'
                        : 'text-slate-300/80 hover:text-white hover:bg-[#141c2a]'
                    }`}
                  >
                    {active && (
                      <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[#5b9bd5]" />
                    )}
                    {item.icon}
                    <span className="text-[9.5px] leading-none">{item.label}</span>
                  </button>
                );
              })}
            </aside>
            </>
            )}
          </div>
        )}
      </div>

      {toast && (
        <div
          key={toast.id}
          className={`fixed top-[48px] left-1/2 -translate-x-1/2 z-[60] max-w-[min(92vw,640px)] px-4 py-2 rounded-md border text-[12px] shadow-xl pointer-events-none flex items-center gap-2 ${
            toast.tone === 'warning'
              ? 'bg-[#211a0e]/96 border-[#c48a2e]/55 text-[#fde8c3]'
              : 'bg-[#111927]/96 border-[#2a3c56] text-[#eaf2fa]'
          } ${toast.leaving ? 'pelagic-toast-out' : 'pelagic-toast-in'}`}
        >
          {toast.tone === 'warning' && (
            <AlertTriangle className="w-3.5 h-3.5 text-[#f0b44c] shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}

      {showSettings && (
        <SettingsModal
          totalPhotoCount={activePhotos.length}
          onClose={() => setShowSettings(false)}
          onRebuildIndex={() => {
            userPausedAiIndexingRef.current = false;
            void startAiIndexing(activePhotos);
          }}
          onResetDatabase={async () => {
            userPausedAiIndexingRef.current = false;
            stopAiIndexing();
            catalogResetEpochRef.current += 1;
            isSyncingFoldersRef.current = false;
            setBgScanningCount(0);
            setBgPrewarmProgress(null);
            await window.pelagicApi?.resetCatalogDb?.();
            await clearAiEmbeddings().catch(() => {});
            try {
              localStorage.removeItem('pelagic_photo_edits_v2');
            } catch {
              // ignore
            }
            exifFetchedSetRef.current.clear();
            catalogScrollByFilterRef.current = {};
            setPhotos([]);
            setSavedFolderPaths([]);
            setAlbums([]);
            setAlbumPhotoPaths({});
            setSelectedId(null);
            setSelectedIds([]);
            setCatalogFilter({ type: 'all' });
            setViewMode('catalog');
            flashStatus(t('データベースをリセットしました', 'Database reset'));
          }}
          onNotify={flashStatus}
        />
      )}

      {/* Zero-Gap GPU FLIP Zoom Transition Overlay (Web Animations API) */}
      {zoomAnim && zoomAnim.to && (
        <FlipZoomOverlay
          src={zoomAnim.src}
          from={zoomAnim.from}
          to={zoomAnim.to}
          durationMs={zoomAnim.mode === 'in' ? 200 : 180}
          onFinish={() => {
            if (zoomAnim.mode === 'out') {
              setViewMode('catalog');
              setZoomAnim((prev) => (prev ? { ...prev, settled: true } : null));
              requestAnimationFrame(() => {
                requestAnimationFrame(() => setZoomAnim(null));
              });
            } else {
              // Mark settled so WebGL initializes underneath; overlay clears once first WebGL frame paints
              setZoomAnim((prev) => (prev ? { ...prev, settled: true } : null));
            }
          }}
        />
      )}

      {exportTargets && exportTargets.length > 0 && (
        <ExportModal
          photos={exportTargets}
          onClose={() => setExportTargets(null)}
          onExportBatch={handleExportBatch}
        />
      )}
    </div>
  );
};

export default App;
