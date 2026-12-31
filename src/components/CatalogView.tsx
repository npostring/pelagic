import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowDownAZ,
  ArrowUpZA,
  ArrowDownWideNarrow,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Clock,
  Copy,
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Images,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { HistogramData } from '../engine/WebGLProcessor';
import type { AlbumItem, EditParams, PhotoItem } from '../types/photo';
import {
  computeEditsSignature,
  getEditedThumb,
  getLatestEditedThumb,
  requestEditedThumb,
  subscribeEditedThumb,
} from '../core/editedThumbCache';
import { HistogramView } from './HistogramView';
import { PhotoMapView } from './PhotoMapView';
import {
  CATALOG_THUMB_SIZES,
  type CatalogFilter,
  type CatalogThumbSize,
} from '../core/catalogQuery';
import {
  getCachedLocationName,
  normalizeLocationName,
  requestLocationName,
  seedLocationCache,
  subscribeGeoUpdates,
} from '../core/geocoder';
import { hasPhotoAiEmbedding } from '../core/aiSearch';
import { hasNonDefaultEdits, type CatalogSortBy, type CatalogSortOrder } from '../core/storage';
import { tLang, useI18n } from '../core/i18n';
import {
  getCachedAspect,
  getCachedThumb,
  isThumbFailed,
  retryFailedThumb,
  setVisibleThumbQueue,
  subscribeAspectUpdates,
  subscribeThumb,
} from '../core/thumbCache';

export { CATALOG_THUMB_SIZES, type CatalogFilter, type CatalogThumbSize };

interface CatalogViewProps {
  photos: PhotoItem[];
  filteredPhotos: PhotoItem[];
  baseFilteredCount: number;
  extCounts: Array<[string, number]>;
  selectedExts: ReadonlySet<string>;
  onToggleExtFilter: (ext: string) => void;
  onClearExtFilter: () => void;
  onClearSearchQuery?: () => void;
  similarSourceName?: string | null;
  onFindSimilar?: (photo: PhotoItem) => void;
  onClearSimilar?: () => void;
  albums: AlbumItem[];
  activeFilter: CatalogFilter;
  searchQuery?: string;
  isLoadingCatalog?: boolean;
  isSearching?: boolean;
  searchStatusText?: string;
  parsedSearchChips?: string[];
  searchError?: string | null;
  onRetrySearch?: () => void;
  selectedPhotoId: string | null;
  selectedIds: string[];
  hasCopiedEdits: boolean;
  thumbSize: CatalogThumbSize;
  sortBy: CatalogSortBy;
  sortOrder: CatalogSortOrder;
  onChangeFilter: (f: CatalogFilter) => void;
  onSelectPhoto: (id: string, multiToggle?: boolean, rangeSelect?: boolean) => void;
  onClearSelection: () => void;
  onDeselectAll?: () => void;
  onOpenEdit: (id: string, sourceRect?: DOMRect, naturalAspect?: number) => void;
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
  isHidden?: boolean;
  hiddenPhotoId?: string | null;
  onMapDrawerPhotoIdsChange?: (ids: string[] | null) => void;
  onCreateAlbum: (name: string) => void;
  onAddPhotosToAlbum?: (albumId: string, photoIds: string[]) => void;
  onRemovePhotosFromAlbum?: (albumId: string, photoIds: string[]) => void;
  onDeleteAlbum?: (albumId: string) => void;
  onImportFiles: (files: FileList | File[], folderLabel?: string) => void;
  onOpenNativeFiles?: () => void;
  onDropNativeFiles?: (files: FileList) => void;
  onOpenNativeFolder?: () => void;
  onRescanFolders?: () => void;
  onRemoveFolder?: (folderName: string) => void;
  onCopyEditsFromSelected: () => void;
  onCopyEditsFromPhoto?: (photo: PhotoItem) => void;
  onCopyPhotoImage?: (photo: PhotoItem) => void;
  onBatchPasteEdits: (targetIds: string[]) => void;
  onBatchResetEdits?: (targetIds: string[]) => void;
  onBatchExport: (targets: PhotoItem[]) => void;
  onMoveToTrash?: (ids: string[]) => void;
  onRestorePhoto?: (id: string) => void;
  onRestorePhotos?: (ids: string[]) => void;
  onRestoreAllTrash?: () => void;
  centerFooter?: React.ReactNode;
}

const EMPTY_HIST: HistogramData = {
  r: new Array(64).fill(0),
  g: new Array(64).fill(0),
  b: new Array(64).fill(0),
  luma: new Array(64).fill(0),
};

type FolderSortMode = 'name-asc' | 'name-desc' | 'count-desc';
const FOLDER_UI_STORAGE_KEY = 'pelagic_folder_ui_v2';

function loadFolderUiPrefs(): {
  expanded: string[];
  sort: FolderSortMode;
  leftWidth: number;
  rightWidth: number;
} {
  try {
    const raw = localStorage.getItem(FOLDER_UI_STORAGE_KEY);
    if (!raw) return { expanded: [], sort: 'name-asc', leftWidth: 220, rightWidth: 260 };
    const parsed = JSON.parse(raw);
    const expanded = Array.isArray(parsed.expanded)
      ? parsed.expanded.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    const sort: FolderSortMode =
      parsed.sort === 'name-desc' || parsed.sort === 'count-desc' ? parsed.sort : 'name-asc';
    const leftWidth =
      typeof parsed.leftWidth === 'number'
        ? Math.max(160, Math.min(460, parsed.leftWidth))
        : 220;
    const rightWidth =
      typeof parsed.rightWidth === 'number'
        ? Math.max(200, Math.min(440, parsed.rightWidth))
        : 260;
    return { expanded, sort, leftWidth, rightWidth };
  } catch {
    return { expanded: [], sort: 'name-asc', leftWidth: 220, rightWidth: 260 };
  }
}

const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];
const PERSISTED_DIM_PATHS = new Set<string>();

const LazyTileImage: React.FC<{
  photoId: string;
  filePath?: string;
  hasStoredDims: boolean;
  src: string;
  alt: string;
  edits: EditParams;
  isEdited: boolean;
  width: number;
  rowHeight: number;
  hidden: boolean;
}> = ({ photoId, filePath, hasStoredDims, src, alt, edits, isEdited, width, rowHeight, hidden }) => {
  const photoKey = filePath || photoId;
  const editsSig = useMemo(() => (isEdited ? computeEditsSignature(edits) : ''), [isEdited, edits]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeThumb(src, onStoreChange),
    [src]
  );
  const subscribeEdited = useCallback(
    (onStoreChange: () => void) => subscribeEditedThumb(photoKey, onStoreChange),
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
  const failed = useSyncExternalStore(
    subscribe,
    () => !getCachedThumb(src) && isThumbFailed(src),
    () => false
  );

  useEffect(() => {
    if (!cached || !filePath || hasStoredDims || PERSISTED_DIM_PATHS.has(filePath)) return;
    PERSISTED_DIM_PATHS.add(filePath);
    void window.pelagicApi?.savePhotoMeta?.(filePath, cached.width, cached.height, 0, '');
  }, [cached, filePath, hasStoredDims]);

  useEffect(() => {
    if (!isEdited || !cached || editedThumb) return;
    requestEditedThumb(photoKey, cached.blobUrl, edits);
  }, [isEdited, cached, editedThumb, photoKey, edits]);

  const displayUrl = editedThumb?.blobUrl || latestEditedThumb?.blobUrl || cached?.blobUrl || null;

  return (
    <div
      style={{
        width: `${width}px`,
        height: `${rowHeight}px`,
      }}
      className="relative flex items-center justify-center bg-[#0d1219] overflow-hidden"
    >
      {!displayUrl && !failed && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <Loader2 className="w-4 h-4 animate-spin text-[#7fb2ec]/75" />
        </div>
      )}
      {failed && !displayUrl ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            retryFailedThumb(src);
          }}
          className="flex flex-col items-center justify-center gap-1 text-slate-500 hover:text-slate-300 px-2 cursor-pointer"
          title={tLang('クリックして再読み込み', 'Click to reload')}
        >
          <ImageIcon className="w-4 h-4 opacity-60" />
          <span className="text-[9px] truncate max-w-[100px]">{alt}</span>
        </button>
      ) : displayUrl ? (
        <img
          data-photo-id={photoId}
          src={displayUrl}
          alt={alt}
          draggable={false}
          decoding="async"
          className={`block w-full h-full object-cover ${hidden ? 'opacity-0' : 'opacity-100'}`}
        />
      ) : null}
    </div>
  );
};

const CatalogViewImpl: React.FC<CatalogViewProps> = ({
  photos,
  filteredPhotos,
  baseFilteredCount,
  extCounts,
  selectedExts,
  onToggleExtFilter,
  onClearExtFilter,
  onClearSearchQuery,
  similarSourceName = null,
  onFindSimilar,
  onClearSimilar,
  albums,
  activeFilter,
  searchQuery = '',
  isLoadingCatalog = false,
  isSearching = false,
  searchStatusText = '',
  parsedSearchChips = [],
  searchError = null,
  onRetrySearch,
  selectedPhotoId,
  selectedIds,
  hasCopiedEdits,
  thumbSize,
  sortBy,
  sortOrder,
  onChangeFilter,
  onSelectPhoto,
  onClearSelection,
  onDeselectAll,
  onOpenEdit,
  initialScrollTop,
  onScrollTopChange,
  isHidden = false,
  hiddenPhotoId,
  onMapDrawerPhotoIdsChange,
  onCreateAlbum,
  onAddPhotosToAlbum,
  onRemovePhotosFromAlbum,
  onDeleteAlbum,
  onImportFiles,
  onOpenNativeFiles,
  onDropNativeFiles,
  onOpenNativeFolder,
  onRescanFolders,
  onRemoveFolder,
  onCopyEditsFromSelected,
  onCopyEditsFromPhoto,
  onCopyPhotoImage,
  onBatchPasteEdits,
  onBatchResetEdits,
  onBatchExport,
  onMoveToTrash,
  onRestorePhoto,
  onRestorePhotos,
  onRestoreAllTrash,
  centerFooter,
}) => {
  const { t, lang } = useI18n();
  const query = searchQuery;
  const [isDragging, setIsDragging] = useState(false);
  const [tileContextMenu, setTileContextMenu] = useState<{
    x: number;
    y: number;
    photo: PhotoItem;
  } | null>(null);

  useEffect(() => {
    if (!tileContextMenu) return;
    const dismiss = () => setTileContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [tileContextMenu]);
  const [addingAlbum, setAddingAlbum] = useState(false);
  const [albumInput, setAlbumInput] = useState('');
  const [dragOverAlbumId, setDragOverAlbumId] = useState<string | null>(null);
  const [albumSubmenuOpen, setAlbumSubmenuOpen] = useState(false);
  const initialFolderUi = useMemo(() => loadFolderUiPrefs(), []);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(initialFolderUi.expanded)
  );
  const [folderSort, setFolderSort] = useState<FolderSortMode>(() => initialFolderUi.sort);
  const [leftWidth, setLeftWidth] = useState<number>(() => initialFolderUi.leftWidth);
  const [rightWidth, setRightWidth] = useState<number>(() => initialFolderUi.rightWidth);
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [hist, setHist] = useState<HistogramData>(EMPTY_HIST);
  const [gridViewport, setGridViewport] = useState<{ w: number; h: number }>({ w: 960, h: 720 });
  const [scrollTop, setScrollTop] = useState<number>(() => initialScrollTop ?? 0);
  const [aspectVersion, setAspectVersion] = useState(0);
  const [geoVersion, setGeoVersion] = useState(0);
  const [scrubberHoverRatio, setScrubberHoverRatio] = useState<number | null>(null);
  const [scrubberDragging, setScrubberDragging] = useState(false);
  const [isActivelyScrolling, setIsActivelyScrolling] = useState(false);
  const scrollIdleTimerRef = useRef<number | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const prevFilterSigRef = useRef<string>('');

  useEffect(() => {
    try {
      localStorage.setItem(
        FOLDER_UI_STORAGE_KEY,
        JSON.stringify({
          expanded: Array.from(expandedFolders),
          sort: folderSort,
          leftWidth,
          rightWidth,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [expandedFolders, folderSort, leftWidth, rightWidth]);

  const startResizeSidebar = (side: 'left' | 'right', e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSide(side);
    const startX = e.clientX;
    const startW = side === 'left' ? leftWidth : rightWidth;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') {
        setLeftWidth(Math.max(160, Math.min(460, startW + dx)));
      } else {
        setRightWidth(Math.max(200, Math.min(440, startW - dx)));
      }
    };
    const onUp = () => {
      setResizingSide(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activePhotos = useMemo(() => photos.filter((p) => !p.trashed), [photos]);
  const trashedPhotos = useMemo(() => photos.filter((p) => p.trashed), [photos]);
  const geoPhotosCount = useMemo(
    () =>
      activePhotos.reduce(
        (acc, p) =>
          acc +
          (typeof p.exif.gpsLat === 'number' &&
            typeof p.exif.gpsLon === 'number' &&
            (p.exif.gpsLat !== 0 || p.exif.gpsLon !== 0)
            ? 1
            : 0),
        0
      ),
    [activePhotos]
  );

  const primaryPhoto = useMemo(
    () => (selectedPhotoId ? photos.find((p) => p.id === selectedPhotoId) ?? null : null),
    [photos, selectedPhotoId]
  );

  const selectedPhotoItems = useMemo(
    () => activePhotos.filter((p) => selectedIds.includes(p.id)),
    [activePhotos, selectedIds]
  );

  // Compute lightweight RGB histogram for the selected photo in Catalog right sidebar
  useEffect(() => {
    if (!primaryPhoto || !primaryPhoto.thumbnailUrl || primaryPhoto.loading) {
      setHist(EMPTY_HIST);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 42;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 64, 42);
      const px = ctx.getImageData(0, 0, 64, 42).data;
      const r = new Array<number>(64).fill(0);
      const g = new Array<number>(64).fill(0);
      const b = new Array<number>(64).fill(0);
      const luma = new Array<number>(64).fill(0);
      for (let i = 0; i < px.length; i += 4) {
        const rv = px[i];
        const gv = px[i + 1];
        const bv = px[i + 2];
        r[rv >> 2]++;
        g[gv >> 2]++;
        b[bv >> 2]++;
        luma[Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv) >> 2]++;
      }
      const mx = Math.max(1, ...r, ...g, ...b, ...luma);
      setHist({
        r: r.map((v) => v / mx),
        g: g.map((v) => v / mx),
        b: b.map((v) => v / mx),
        luma: luma.map((v) => v / mx),
      });
    };
    const cachedThumb = getCachedThumb(primaryPhoto.thumbnailUrl);
    img.src = cachedThumb?.blobUrl ?? primaryPhoto.thumbnailUrl;
    return () => {
      cancelled = true;
    };
  }, [primaryPhoto?.id, primaryPhoto?.thumbnailUrl]);

  interface FolderTreeNode {
    fullName: string;
    label: string;
    totalCount: number;
    children: FolderTreeNode[];
  }

  const folderTree = useMemo<FolderTreeNode[]>(() => {
    const nodeMap = new Map<string, FolderTreeNode>();
    const roots: FolderTreeNode[] = [];

    const ensureNode = (fullPath: string): FolderTreeNode => {
      const existing = nodeMap.get(fullPath);
      if (existing) return existing;
      const parts = fullPath.split('/');
      const label = parts[parts.length - 1];
      const node: FolderTreeNode = { fullName: fullPath, label, totalCount: 0, children: [] };
      nodeMap.set(fullPath, node);
      if (parts.length === 1) {
        roots.push(node);
      } else {
        const parentPath = parts.slice(0, -1).join('/');
        const parent = ensureNode(parentPath);
        parent.children.push(node);
      }
      return node;
    };

    activePhotos.forEach((p) => {
      const f = (p.folderName || 'RAW').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'RAW';
      const parts = f.split('/').filter(Boolean);
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        const node = ensureNode(acc);
        node.totalCount += 1;
      }
    });

    const sortNodes = (nodes: FolderTreeNode[]) => {
      nodes.sort((a, b) => {
        if (folderSort === 'count-desc') {
          if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
          return a.label.localeCompare(b.label, 'ja', { numeric: true });
        }
        const cmp = a.label.localeCompare(b.label, 'ja', { numeric: true });
        return folderSort === 'name-desc' ? -cmp : cmp;
      });
      nodes.forEach((n) => sortNodes(n.children));
    };
    sortNodes(roots);
    return roots;
  }, [activePhotos, folderSort]);

  const cycleFolderSort = () => {
    setFolderSort((prev) =>
      prev === 'name-asc' ? 'name-desc' : prev === 'name-desc' ? 'count-desc' : 'name-asc'
    );
  };

  const toggleFolderExpand = (fullName: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(fullName)) next.delete(fullName);
      else next.add(fullName);
      return next;
    });
  };

  const filtered = filteredPhotos;

  const rowHeightMap: Record<CatalogThumbSize, number> = {
    xs: 105,
    sm: 145,
    md: 190,
    lg: 245,
    xl: 310,
  };
  const rowHeight = rowHeightMap[thumbSize];

  // Re-pack rows smoothly when newly decoded thumbnails reveal their true aspect ratios
  useEffect(() => {
    return subscribeAspectUpdates(() => setAspectVersion((v) => v + 1));
  }, []);

  // Re-render date location headers when reverse geocoding resolves new place names
  useEffect(() => {
    return subscribeGeoUpdates(() => setGeoVersion((v) => v + 1));
  }, []);

  // Seed in-memory geocoder cache from SQLite-persisted location names
  useEffect(() => {
    for (const p of activePhotos) {
      if (p.exif.locationName && typeof p.exif.gpsLat === 'number' && typeof p.exif.gpsLon === 'number') {
        seedLocationCache(p.exif.gpsLat, p.exif.gpsLon, p.exif.locationName, p.filePath);
      }
    }
  }, [activePhotos]);

  // Track inner client size (excluding scrollbar width!) for exact zero-overflow row packing.
  // Re-attach whenever switching back from Map view, and ignore 0-size teardown measurements.
  const isMapView = activeFilter.type === 'map';
  useEffect(() => {
    if (isMapView) return;
    const el = gridScrollRef.current;
    if (!el) return;
    const update = () => {
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (cw < 100 || ch < 100) return;
      setGridViewport((prev) =>
        Math.abs(prev.w - cw) > 2 || Math.abs(prev.h - ch) > 2
          ? { w: cw, h: ch }
          : prev
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMapView]);

  // Clean up pending scroll timers/rAF on unmount
  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  interface PackedTile {
    photo: PhotoItem;
    width: number;
  }

  interface DateCluster {
    key: string;
    dateLabel: string;
    monthLabel: string;
    year: number;
    locationSummary?: string;
    count: number;
    tiles: PackedTile[];
    blockW?: number;
  }

  type VirtualRow =
    | { kind: 'clusters'; key: string; clusters: DateCluster[]; top: number; height: number }
    | { kind: 'photos'; key: string; tiles: PackedTile[]; top: number; height: number };

  // Pack all 50,000+ filtered photos into fixed-width virtual rows:
  // Short date groups pack side-by-side (Synology Photos style!), long date groups wrap cleanly
  // and NEVER overflow horizontally even while images finish loading!
  const virtualLayout = useMemo(() => {
    void geoVersion;
    // Leave exact room for horizontal padding (pl-4 + pr-12 = 64px in date mode, pl-4 + pr-4 = 32px otherwise)
    // plus tile container padding (p-[2px] = 4px) and a 4px safety margin so right edges NEVER clip!
    const availW = Math.max(240, gridViewport.w - (sortBy === 'date' ? 72 : 40));
    const tileGap = 5;
    const clusterGap = 28;
    const headerH = 28;
    const photoRowH = rowHeight + 9;
    const clusterRowH = headerH + photoRowH + 8;
    const rows: VirtualRow[] = [];
    let y = 0;

    const estTileW = (p: PhotoItem) => {
      const cachedAspect = p.thumbnailUrl ? getCachedAspect(p.thumbnailUrl) : null;
      let aspect =
        cachedAspect ??
        (p.exif.width && p.exif.height
          ? p.exif.width / p.exif.height
          : 3 / 2);
      const rot90 = p.edits.rotate90 ?? 0;
      if (rot90 === 90 || rot90 === 270) {
        aspect = 1 / Math.max(0.1, aspect);
      }
      const cr = p.edits.cropRect;
      if (cr && (cr.w < 0.999 || cr.h < 0.999)) {
        aspect = aspect * (cr.w / Math.max(0.05, cr.h));
      }
      aspect = Math.min(2.4, Math.max(0.45, aspect));
      return Math.min(availW, Math.max(48, Math.round(rowHeight * aspect)));
    };

    const packPhotoLines = (list: PhotoItem[]): PackedTile[][] => {
      const lines: PackedTile[][] = [];
      let cur: PackedTile[] = [];
      let curW = 0;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const w = estTileW(p);
        if (cur.length > 0 && curW + tileGap + w > availW) {
          lines.push(cur);
          cur = [{ photo: p, width: w }];
          curW = w;
        } else {
          cur.push({ photo: p, width: w });
          curW = cur.length === 1 ? w : curW + tileGap + w;
        }
      }
      if (cur.length > 0) lines.push(cur);
      return lines;
    };

    if (sortBy === 'date') {
      // Group consecutive sorted photos by date
      const groups: {
        dateKey: string;
        dateLabel: string;
        monthLabel: string;
        year: number;
        locationSummary?: string;
        photos: PhotoItem[];
      }[] = [];
      for (let i = 0; i < filtered.length; i++) {
        const p = filtered[i];
        const d = new Date(p.addedAt || 0);
        const yr = d.getFullYear();
        const mo = d.getMonth() + 1;
        const da = d.getDate();
        const dk = `${yr}-${mo < 10 ? '0' : ''}${mo}-${da < 10 ? '0' : ''}${da}`;
        const last = groups[groups.length - 1];
        if (last && last.dateKey === dk) {
          last.photos.push(p);
        } else {
          const weekdays =
            lang === 'en'
              ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
              : WEEKDAYS_JA;
          groups.push({
            dateKey: dk,
            dateLabel: `${dk} (${weekdays[d.getDay()]})`,
            monthLabel: lang === 'en' ? `${yr}-${String(mo).padStart(2, '0')}` : `${yr}年${mo}月`,
            year: yr,
            photos: [p],
          });
        }
      }

      // Compute compact Google Photos style location summary per date group (e.g. "Shizuoka +1 more")
      for (const g of groups) {
        const locCounts = new Map<string, number>();
        for (const p of g.photos) {
          const cachedLoc = getCachedLocationName(p.exif.gpsLat, p.exif.gpsLon, lang);
          const dbLoc = p.exif.locationName;
          const fallbackLoc =
            lang === 'en' && dbLoc && /[\u3040-\u30ff\u4e00-\u9fff]/.test(dbLoc)
              ? null
              : dbLoc;
          const rawLoc = cachedLoc || fallbackLoc;
          const loc = rawLoc
            ? lang === 'ja'
              ? normalizeLocationName(rawLoc, p.exif.gpsLat, p.exif.gpsLon)
              : rawLoc
            : null;
          if (loc) {
            locCounts.set(loc, (locCounts.get(loc) ?? 0) + 1);
          }
        }
        if (locCounts.size > 0) {
          const sortedLocs = Array.from(locCounts.entries()).sort((a, b) => b[1] - a[1]);
          g.locationSummary =
            sortedLocs.length === 1
              ? sortedLocs[0][0]
              : lang === 'en'
                ? `${sortedLocs[0][0]} +${sortedLocs.length - 1} more`
                : `${sortedLocs[0][0]} と他 ${sortedLocs.length - 1} か所`;
        }
      }

      let curClusters: DateCluster[] = [];
      let curClustersW = 0;
      let clusterRowIdx = 0;

      const flushClusters = () => {
        if (curClusters.length === 0) return;
        rows.push({
          kind: 'clusters',
          key: `crow-${clusterRowIdx++}`,
          clusters: curClusters,
          top: y,
          height: clusterRowH,
        });
        y += clusterRowH;
        curClusters = [];
        curClustersW = 0;
      };

      for (const g of groups) {
        const lines = packPhotoLines(g.photos);
        if (lines.length === 1) {
          // Single-line date group: try packing side-by-side with neighboring short date groups!
          let blockW = 0;
          for (let j = 0; j < lines[0].length; j++) {
            blockW += (j > 0 ? tileGap : 0) + lines[0][j].width;
          }
          // Account for p-[2px] (4px) and date header minimum width
          blockW = Math.min(availW, Math.max(blockW + 4, 168));
          const cluster: DateCluster = {
            key: g.dateKey,
            dateLabel: g.dateLabel,
            monthLabel: g.monthLabel,
            year: g.year,
            locationSummary: g.locationSummary,
            count: g.photos.length,
            tiles: lines[0],
            blockW,
          };
          if (curClusters.length > 0 && curClustersW + clusterGap + blockW > availW) {
            flushClusters();
          }
          curClusters.push(cluster);
          curClustersW = curClusters.length === 1 ? blockW : curClustersW + clusterGap + blockW;
        } else {
          // Multi-line date group: flush pending side-by-side clusters, then emit header+line0 and remaining lines
          flushClusters();
          rows.push({
            kind: 'clusters',
            key: `crow-${clusterRowIdx++}`,
            clusters: [
              {
                key: g.dateKey,
                dateLabel: g.dateLabel,
                monthLabel: g.monthLabel,
                year: g.year,
                locationSummary: g.locationSummary,
                count: g.photos.length,
                tiles: lines[0],
              },
            ],
            top: y,
            height: headerH + photoRowH,
          });
          y += headerH + photoRowH;
          for (let li = 1; li < lines.length; li++) {
            const isLastLine = li === lines.length - 1;
            const h = photoRowH + (isLastLine ? 10 : 0);
            rows.push({
              kind: 'photos',
              key: `d-${g.dateKey}-l${li}`,
              tiles: lines[li],
              top: y,
              height: h,
            });
            y += h;
          }
        }
      }
      flushClusters();
    } else {
      const lines = packPhotoLines(filtered);
      lines.forEach((line, idx) => {
        rows.push({
          kind: 'photos',
          key: `flat-r${idx}`,
          tiles: line,
          top: y,
          height: photoRowH,
        });
        y += photoRowH;
      });
    }

    return { rows, totalHeight: y + 16 };
  }, [filtered, sortBy, gridViewport.w, rowHeight, aspectVersion, geoVersion, lang]);

  // Restore saved scroll position for the active filter (handles both filter switches and async startup hydration)
  const activeFilterKey =
    activeFilter.type === 'folder'
      ? `folder:${activeFilter.name}`
      : activeFilter.type === 'album'
        ? `album:${activeFilter.id}`
        : activeFilter.type;
  const pendingScrollRestoreRef = useRef<{ key: string; top: number } | null>(null);
  const lastAppliedFilterKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (lastAppliedFilterKeyRef.current !== activeFilterKey) {
      lastAppliedFilterKeyRef.current = activeFilterKey;
      pendingScrollRestoreRef.current = {
        key: activeFilterKey,
        top: Math.max(0, initialScrollTop ?? 0),
      };
    }
    const pending = pendingScrollRestoreRef.current;
    const el = gridScrollRef.current;
    if (!pending || pending.key !== activeFilterKey || !el) return;
    if (pending.top === 0) {
      el.scrollTop = 0;
      setScrollTop(0);
      pendingScrollRestoreRef.current = null;
      return;
    }
    if (virtualLayout.totalHeight > gridViewport.h || filtered.length > 0) {
      const maxScroll = Math.max(0, virtualLayout.totalHeight - gridViewport.h);
      if (maxScroll >= pending.top * 0.5 || !isLoadingCatalog) {
        const clamped = Math.min(pending.top, maxScroll);
        el.scrollTop = clamped;
        setScrollTop(clamped);
        pendingScrollRestoreRef.current = null;
      }
    }
  }, [activeFilterKey, initialScrollTop, virtualLayout.totalHeight, gridViewport.h, filtered.length, isLoadingCatalog]);

  // Build Google Photos style right-edge timeline scrubber markers (years + months)
  const timelineMetrics = useMemo(() => {
    if (sortBy !== 'date' || activeFilter.type === 'map' || virtualLayout.rows.length === 0) {
      return null;
    }
    const maxScroll = Math.max(1, virtualLayout.totalHeight - gridViewport.h);
    if (virtualLayout.totalHeight <= gridViewport.h + 120) return null;

    const yearEntries: Array<{ year: number; top: number; ratio: number }> = [];
    const monthEntries: Array<{ label: string; top: number; ratio: number }> = [];
    let lastYear = -1;
    let lastMonth = '';

    for (const row of virtualLayout.rows) {
      if (row.kind !== 'clusters' || row.clusters.length === 0) continue;
      const c = row.clusters[0];
      const ratio = Math.max(0, Math.min(1, row.top / maxScroll));
      if (c.year !== lastYear) {
        yearEntries.push({ year: c.year, top: row.top, ratio });
        lastYear = c.year;
      }
      if (c.monthLabel !== lastMonth) {
        monthEntries.push({ label: c.monthLabel, top: row.top, ratio });
        lastMonth = c.monthLabel;
      }
    }

    // Filter overlapping year labels so they stay crisp & readable
    const trackH = Math.max(160, gridViewport.h - 24);
    const visibleYears: typeof yearEntries = [];
    let lastPx = -999;
    for (let i = 0; i < yearEntries.length; i++) {
      const yEntry = yearEntries[i];
      const px = yEntry.ratio * trackH;
      const isLast = i === yearEntries.length - 1;
      if (px - lastPx >= 24 || (isLast && px - lastPx >= 14)) {
        visibleYears.push(yEntry);
        lastPx = px;
      }
    }

    return { maxScroll, years: visibleYears, months: monthEntries };
  }, [sortBy, activeFilter.type, virtualLayout, gridViewport.h]);

  const getMonthLabelAtRatio = useCallback(
    (ratio: number): string => {
      if (!timelineMetrics || timelineMetrics.months.length === 0) return '';
      const clamped = Math.max(0, Math.min(1, ratio));
      let lo = 0;
      let hi = timelineMetrics.months.length - 1;
      let best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (timelineMetrics.months[mid].ratio <= clamped + 0.0005) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return timelineMetrics.months[best]?.label ?? '';
    },
    [timelineMetrics]
  );

  const jumpToScrubberRatio = useCallback(
    (ratio: number) => {
      if (!timelineMetrics || !gridScrollRef.current) return;
      const clamped = Math.max(0, Math.min(1, ratio));
      const targetTop = Math.round(clamped * timelineMetrics.maxScroll);
      gridScrollRef.current.scrollTop = targetTop;
      setScrollTop(targetTop);
      onScrollTopChange?.(targetTop);
    },
    [timelineMetrics, onScrollTopChange]
  );

  // Anchor scroll to the focused/selected photo (or nearest timestamp photo if filtered out)
  // whenever filter / extension filter / sort changes, instead of jumping blindly back to top!
  useEffect(() => {
    const sig = JSON.stringify([activeFilter, query, sortBy, sortOrder, Array.from(selectedExts)]);
    if (!prevFilterSigRef.current) {
      prevFilterSigRef.current = sig;
      return;
    }
    if (prevFilterSigRef.current === sig) return;
    prevFilterSigRef.current = sig;

    let targetTop = 0;
    const rows = virtualLayout.rows;
    if (rows.length > 0 && selectedPhotoId) {
      // 1) Try to find the exact focused photo in the new layout
      let targetPhotoId: string | null = null;
      if (filtered.some((p) => p.id === selectedPhotoId)) {
        targetPhotoId = selectedPhotoId;
      } else if (primaryPhoto && filtered.length > 0) {
        // 2) If focused photo was excluded (e.g. toggled JPG -> RAF), anchor to nearest photo by date
        const anchorTs = primaryPhoto.addedAt || 0;
        let bestId = filtered[0].id;
        let bestDiff = Math.abs((filtered[0].addedAt || 0) - anchorTs);
        for (let i = 1; i < filtered.length; i++) {
          const diff = Math.abs((filtered[i].addedAt || 0) - anchorTs);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestId = filtered[i].id;
          }
        }
        targetPhotoId = bestId;
      }

      if (targetPhotoId) {
        outer: for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          if (row.kind === 'clusters') {
            for (const c of row.clusters) {
              for (const t of c.tiles) {
                if (t.photo.id === targetPhotoId) {
                  targetTop = Math.max(0, row.top - gridViewport.h * 0.35);
                  break outer;
                }
              }
            }
          } else {
            for (const t of row.tiles) {
              if (t.photo.id === targetPhotoId) {
                targetTop = Math.max(0, row.top - gridViewport.h * 0.35);
                break outer;
              }
            }
          }
        }
      }
    }

    const maxScroll = Math.max(0, virtualLayout.totalHeight - gridViewport.h);
    const clampedTop = Math.min(maxScroll, Math.max(0, Math.round(targetTop)));
    setScrollTop(clampedTop);
    onScrollTopChange?.(clampedTop);
    if (gridScrollRef.current) gridScrollRef.current.scrollTop = clampedTop;
  }, [
    activeFilter,
    query,
    sortBy,
    sortOrder,
    selectedExts,
    selectedPhotoId,
    primaryPhoto,
    filtered,
    virtualLayout,
    gridViewport.h,
    onScrollTopChange,
  ]);

  // When returning from Single/Edit view (isHidden: true -> false), ensure the active photo
  // (e.g. navigated via the bottom filmstrip) is brought into view in the catalog grid!
  const prevIsHiddenRef = useRef<boolean>(isHidden);
  useEffect(() => {
    const wasHidden = prevIsHiddenRef.current;
    prevIsHiddenRef.current = isHidden;
    if (!wasHidden || isHidden || !selectedPhotoId) return;
    const rows = virtualLayout.rows;
    if (rows.length === 0) return;

    let foundRow: VirtualRow | null = null;
    outer: for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (row.kind === 'clusters') {
        for (const c of row.clusters) {
          for (const t of c.tiles) {
            if (t.photo.id === selectedPhotoId) {
              foundRow = row;
              break outer;
            }
          }
        }
      } else {
        for (const t of row.tiles) {
          if (t.photo.id === selectedPhotoId) {
            foundRow = row;
            break outer;
          }
        }
      }
    }
    if (!foundRow) return;
    const curTop = gridScrollRef.current?.scrollTop ?? scrollTop;
    const isInView =
      foundRow.top >= curTop + 12 &&
      foundRow.top + foundRow.height <= curTop + gridViewport.h - 12;
    if (isInView) return;

    const maxScroll = Math.max(0, virtualLayout.totalHeight - gridViewport.h);
    const nextTop = Math.min(maxScroll, Math.max(0, Math.round(foundRow.top - gridViewport.h * 0.35)));
    setScrollTop(nextTop);
    onScrollTopChange?.(nextTop);
    if (gridScrollRef.current) gridScrollRef.current.scrollTop = nextTop;
  }, [isHidden, selectedPhotoId, virtualLayout, gridViewport.h, scrollTop, onScrollTopChange]);

  // Binary search for visible rows only (unmounts BOTH above and below off-screen DOM!)
  const virtualWindow = useMemo(() => {
    const { rows, totalHeight } = virtualLayout;
    if (rows.length === 0) {
      return { visibleRows: [] as VirtualRow[], topSpacer: 0, bottomSpacer: 0 };
    }
    const overscan = Math.max(260, rowHeight * 1.5);
    const minY = Math.max(0, scrollTop - overscan);
    const maxY = scrollTop + gridViewport.h + overscan;

    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].top + rows[mid].height < minY) lo = mid + 1;
      else hi = mid;
    }
    const startIdx = lo;
    let endIdx = startIdx;
    while (endIdx < rows.length && rows[endIdx].top <= maxY) {
      endIdx++;
    }
    const visibleRows = rows.slice(startIdx, endIdx);
    const topSpacer = startIdx < rows.length ? rows[startIdx].top : 0;
    const lastVisible = visibleRows[visibleRows.length - 1];
    const bottomSpacer = lastVisible
      ? Math.max(0, totalHeight - (lastVisible.top + lastVisible.height))
      : 0;
    return { visibleRows, topSpacer, bottomSpacer };
  }, [virtualLayout, scrollTop, gridViewport.h, rowHeight]);

  // Feed the thumbnail loader strictly in visual display order:
  // 1) Rows currently inside the viewport (top -> bottom, left -> right)
  // 2) Overscan rows immediately below the viewport (top -> bottom)
  // 3) Overscan rows immediately above the viewport (nearest to viewport first)
  useEffect(() => {
    if (activeFilter.type === 'map' || isHidden) return;
    const viewTop = scrollTop;
    const viewBottom = scrollTop + gridViewport.h;
    const inViewUrls: string[] = [];
    const belowUrls: string[] = [];
    const aboveRows: VirtualRow[] = [];

    const collectRowUrls = (row: VirtualRow, target: string[]) => {
      if (row.kind === 'clusters') {
        for (const c of row.clusters) {
          for (const t of c.tiles) {
            if (!t.photo.loading && t.photo.thumbnailUrl) target.push(t.photo.thumbnailUrl);
          }
        }
      } else {
        for (const t of row.tiles) {
          if (!t.photo.loading && t.photo.thumbnailUrl) target.push(t.photo.thumbnailUrl);
        }
      }
    };

    for (const row of virtualWindow.visibleRows) {
      if (row.top + row.height >= viewTop && row.top <= viewBottom) {
        collectRowUrls(row, inViewUrls);
        // Opportunistically request reverse-geocoded place names for ALL visible GPS photos
        // (both side-by-side 'clusters' rows AND normal multi-line 'photos' rows!)
        const requestGeoForTile = (p: PhotoItem) => {
          if (
            typeof p.exif.gpsLat === 'number' &&
            typeof p.exif.gpsLon === 'number' &&
            !getCachedLocationName(p.exif.gpsLat, p.exif.gpsLon, lang)
          ) {
            requestLocationName(p.exif.gpsLat, p.exif.gpsLon, p.filePath);
          }
        };
        if (row.kind === 'clusters') {
          for (const c of row.clusters) {
            for (const t of c.tiles) requestGeoForTile(t.photo);
          }
        } else {
          for (const t of row.tiles) requestGeoForTile(t.photo);
        }
      } else if (row.top > viewBottom) {
        collectRowUrls(row, belowUrls);
      } else {
        aboveRows.push(row);
      }
    }

    const aboveUrls: string[] = [];
    for (let i = aboveRows.length - 1; i >= 0; i--) {
      collectRowUrls(aboveRows[i], aboveUrls);
    }

    setVisibleThumbQueue([...inViewUrls, ...belowUrls, ...aboveUrls]);
  }, [virtualWindow.visibleRows, scrollTop, gridViewport.h, activeFilter.type, isHidden, lang]);

  useEffect(() => {
    return () => {
      setVisibleThumbQueue([]);
    };
  }, []);

  // Feed display-ordered file paths to native idle background pre-warmer (all photos so older folders also get GPS-scanned!)
  useEffect(() => {
    const prewarm = window.pelagicApi?.prewarmThumbs;
    if (!prewarm || filtered.length === 0) return;
    const timer = window.setTimeout(() => {
      const paths: string[] = [];
      for (let i = 0; i < filtered.length; i++) {
        const fp = filtered[i].filePath;
        if (fp) paths.push(fp);
      }
      if (paths.length > 0) {
        void prewarm(paths);
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [filtered]);

  const isSelectedFilter = (f: CatalogFilter) => JSON.stringify(f) === JSON.stringify(activeFilter);

  const navBtn = (active: boolean) =>
    `w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded text-[12px] cursor-pointer transition-colors ${active ? 'bg-[#192436] text-white' : 'text-slate-400 hover:bg-[#141c2a] hover:text-slate-200'
    }`;

  return (
    <div
      className={`flex-1 flex min-h-0 min-w-0 overflow-hidden bg-[#070b12] ${isDragging ? 'ring-1 ring-inset ring-[#5b9bd5]/70' : ''
        }`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) {
          if (onDropNativeFiles) {
            onDropNativeFiles(e.dataTransfer.files);
          } else {
            onImportFiles(e.dataTransfer.files);
          }
        }
      }}
    >
      {/* Left Sidebar (Resizable) */}
      <aside
        style={{ width: `${leftWidth}px` }}
        className="shrink-0 bg-[#0d1219] flex flex-col p-2.5 gap-3 overflow-y-auto"
      >
        {onOpenNativeFiles ? (
          <button
            type="button"
            onClick={onOpenNativeFiles}
            className="w-full py-1.5 px-3 rounded bg-[#141c2a] hover:bg-[#1c283d] text-center text-[12px] text-slate-200 cursor-pointer transition-colors"
          >
            {t('写真を追加', 'Import Photos')}
          </button>
        ) : (
          <label className="w-full py-1.5 px-3 rounded bg-[#141c2a] hover:bg-[#1c283d] text-center text-[12px] text-slate-200 cursor-pointer transition-colors">
            {t('写真を追加', 'Import Photos')}
            <input
              type="file"
              multiple
              accept=".raf,.RAF,.arw,.ARW,.cr2,.CR2,.cr3,.CR3,.nef,.NEF,.nrw,.NRW,.orf,.ORF,.rw2,.RW2,.dng,.DNG,.pef,.PEF,.srw,.SRW,image/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) onImportFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        )}

        <div className="space-y-0.5">
          <button
            onClick={() => onChangeFilter({ type: 'all' })}
            className={navBtn(isSelectedFilter({ type: 'all' }))}
          >
            <Images className="w-3.5 h-3.5 text-slate-400" />
            <span>{t('すべての写真', 'All Photos')}</span>
          </button>
          <button
            onClick={() => onChangeFilter({ type: 'recent' })}
            className={navBtn(isSelectedFilter({ type: 'recent' }))}
          >
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            <span>{t('最近の追加', 'Recently Added')}</span>
          </button>
          <button
            onClick={() => onChangeFilter({ type: 'edited' })}
            className={navBtn(isSelectedFilter({ type: 'edited' }))}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
            <span>{t('最近の編集', 'Recently Edited')}</span>
          </button>
          <button
            onClick={() => onChangeFilter({ type: 'map' })}
            className={`${navBtn(isSelectedFilter({ type: 'map' }))} justify-between`}
          >
            <span className="flex items-center gap-2.5">
              <MapPin className="w-3.5 h-3.5 text-[#7fb2ec]" />
              <span>{t('地図', 'Map')}</span>
            </span>
            {geoPhotosCount > 0 && (
              <span className="text-[10px] text-slate-500 tabular-nums">{geoPhotosCount}</span>
            )}
          </button>
          <button
            onClick={() => onChangeFilter({ type: 'trash' })}
            className={navBtn(isSelectedFilter({ type: 'trash' }))}
          >
            <Trash2 className="w-3.5 h-3.5 text-slate-500" />
            <span>{t('ごみ箱', 'Trash')}</span>
          </button>
        </div>

        <div className="space-y-0.5 pt-2">
          <div className="flex items-center justify-between px-2.5 pb-1">
            <span className="text-[10.5px] text-slate-500">{t('フォルダ', 'Folders')}</span>
            <div className="flex items-center gap-1.5">
              {onRescanFolders && (
                <button
                  type="button"
                  onClick={onRescanFolders}
                  className="text-slate-500 hover:text-slate-200 cursor-pointer"
                  title={t('登録済みフォルダを再スキャンして最新状態に同期', 'Rescan registered folders')}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={cycleFolderSort}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
                title={
                  folderSort === 'name-asc'
                    ? t('フォルダ並び替え: 名前昇順 (クリックで降順)', 'Sort folders: Name A–Z (click for Z–A)')
                    : folderSort === 'name-desc'
                      ? t('フォルダ並び替え: 名前降順 (クリックで枚数順)', 'Sort folders: Name Z–A (click for count)')
                      : t('フォルダ並び替え: 枚数順 (クリックで名前昇順)', 'Sort folders: Photo count (click for A–Z)')
                }
              >
                {folderSort === 'name-asc' ? (
                  <ArrowDownAZ className="w-3.5 h-3.5" />
                ) : folderSort === 'name-desc' ? (
                  <ArrowUpZA className="w-3.5 h-3.5 text-[#7fb2ec]" />
                ) : (
                  <ArrowDownWideNarrow className="w-3.5 h-3.5 text-[#7fb2ec]" />
                )}
              </button>
              {onOpenNativeFolder ? (
                <button
                  onClick={onOpenNativeFolder}
                  className="text-slate-500 hover:text-slate-200 cursor-pointer"
                  title={t('ローカル / NAS フォルダを追加', 'Add local / NAS folder')}
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              ) : (
                <label
                  className="text-slate-500 hover:text-slate-200 cursor-pointer"
                  title={t('フォルダを追加', 'Add folder')}
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <input
                    type="file"
                    multiple
                    webkitdirectory=""
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        const rel = (e.target.files[0] as File & { webkitRelativePath?: string })
                          .webkitRelativePath;
                        const folderLabel = rel ? rel.split('/')[0] : 'フォルダ';
                        onImportFiles(e.target.files, folderLabel);
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
              )}
            </div>
          </div>
          {(() => {
            const renderNodes = (nodes: FolderTreeNode[], depth: number): React.ReactNode =>
              nodes.map((node) => {
                const hasChildren = node.children.length > 0;
                const isExpanded = expandedFolders.has(node.fullName);
                const active = isSelectedFilter({ type: 'folder', name: node.fullName });
                return (
                  <React.Fragment key={node.fullName}>
                    <div
                      style={{ paddingLeft: `${depth * 12}px` }}
                      className="group/folder flex items-center gap-0.5"
                    >
                      {hasChildren ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFolderExpand(node.fullName);
                          }}
                          className="w-4 h-5 flex items-center justify-center text-slate-500 hover:text-slate-200 shrink-0 cursor-pointer"
                          title={isExpanded ? t('折りたたむ', 'Collapse') : t('展開', 'Expand')}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                        </button>
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}
                      <button
                        onClick={() => onChangeFilter({ type: 'folder', name: node.fullName })}
                        className={`${navBtn(active)} flex-1 min-w-0 justify-between !px-1.5`}
                        title={node.fullName}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          {hasChildren && isExpanded ? (
                            <FolderOpen className="w-3.5 h-3.5 text-[#7fb2ec]/80 shrink-0" />
                          ) : (
                            <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="truncate">{node.label}</span>
                        </span>
                        <span className="text-[10px] text-slate-500 tabular-nums shrink-0">
                          {node.totalCount}
                        </span>
                      </button>
                      {onRemoveFolder && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveFolder(node.fullName);
                          }}
                          className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-[#141c2a] opacity-0 group-hover/folder:opacity-100 transition-opacity cursor-pointer shrink-0"
                          title={t('カタログからこのフォルダを解除（元ファイルは削除されません）', 'Remove folder from catalog (files on disk are kept)')}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {hasChildren && isExpanded && renderNodes(node.children, depth + 1)}
                  </React.Fragment>
                );
              });
            return renderNodes(folderTree, 0);
          })()}
        </div>

        <div className="space-y-0.5 pt-2">
          <div className="flex items-center justify-between px-2.5 pb-1">
            <span className="text-[10.5px] text-slate-500">{t('アルバム', 'Albums')}</span>
            <button
              onClick={() => setAddingAlbum((v) => !v)}
              className="text-slate-500 hover:text-slate-200 cursor-pointer"
              title={t('アルバムを作成', 'Create album')}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {addingAlbum && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (albumInput.trim()) {
                  onCreateAlbum(albumInput.trim());
                  setAlbumInput('');
                  setAddingAlbum(false);
                }
              }}
              className="px-1 pb-1"
            >
              <input
                autoFocus
                type="text"
                placeholder={t('アルバム名', 'Album name')}
                value={albumInput}
                onChange={(e) => setAlbumInput(e.target.value)}
                className="w-full px-2 py-1 rounded bg-[#141c2a] border border-white/15 text-[11px] text-white outline-none"
              />
            </form>
          )}
          {albums.map((al) => {
            const count = photos.reduce(
              (acc, p) => (!p.trashed && p.albumIds?.includes(al.id) ? acc + 1 : acc),
              0
            );
            const isDropTarget = dragOverAlbumId === al.id;
            return (
              <div
                key={al.id}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-pelagic-photo-ids')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (dragOverAlbumId !== al.id) setDragOverAlbumId(al.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverAlbumId === al.id) setDragOverAlbumId(null);
                }}
                onDrop={(e) => {
                  const raw = e.dataTransfer.getData('application/x-pelagic-photo-ids');
                  setDragOverAlbumId(null);
                  if (!raw || !onAddPhotosToAlbum) return;
                  e.preventDefault();
                  e.stopPropagation();
                  try {
                    const ids = JSON.parse(raw);
                    if (Array.isArray(ids) && ids.length > 0) {
                      onAddPhotosToAlbum(al.id, ids);
                    }
                  } catch {
                    // ignore
                  }
                }}
                className={`group/album flex items-center rounded transition-colors ${
                  isDropTarget ? 'ring-1 ring-inset ring-[#4b89dc] bg-[#1a2c44]' : ''
                }`}
              >
                <button
                  onClick={() => onChangeFilter({ type: 'album', id: al.id, name: al.name })}
                  className={`${navBtn(isSelectedFilter({ type: 'album', id: al.id, name: al.name }))} flex-1 min-w-0 justify-between`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <ImageIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">{al.name}</span>
                  </span>
                  <span className="text-[10px] text-slate-500 tabular-nums shrink-0">{count}</span>
                </button>
                {onDeleteAlbum && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteAlbum(al.id);
                    }}
                    className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-[#141c2a] opacity-0 group-hover/album:opacity-100 transition-opacity cursor-pointer shrink-0"
                    title={t('アルバムを削除', 'Delete album')}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </aside>

      {/* Left Resize Handle */}
      <div
        onMouseDown={(e) => startResizeSidebar('left', e)}
        className={`w-[5px] -mx-[2px] shrink-0 cursor-col-resize z-20 flex justify-center group/resizer ${resizingSide === 'left' ? 'bg-[#5b9bd5]/25' : ''
          }`}
        title={t('ドラッグして左サイドバーの幅を変更', 'Drag to resize left sidebar')}
      >
        <div
          className={`w-px h-full transition-colors ${resizingSide === 'left'
            ? 'bg-[#5b9bd5]'
            : 'bg-white/[0.06] group-hover/resizer:bg-[#5b9bd5]/60'
            }`}
        />
      </div>

      {/* Center Column: Photo Grid + Zero-Shift Floating Multi-Select Bar */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        {activeFilter.type === 'trash' && trashedPhotos.length > 0 && (
          <div className="shrink-0 px-3 py-2 bg-[#0d1219] border-b border-white/[0.06] flex items-center justify-between text-[11px]">
            <span className="text-slate-400">
              {t(`ゴミ箱内の写真：${trashedPhotos.length} 枚`, `Photos in Trash: ${trashedPhotos.length}`)}
            </span>
            <div className="flex items-center gap-2">
              {onRestoreAllTrash && (
                <button
                  onClick={onRestoreAllTrash}
                  className="px-2.5 py-1 rounded bg-[#1a2638] hover:bg-[#23334b] text-[#dbe6f4] cursor-pointer"
                >
                  {t('すべて復元', 'Restore All')}
                </button>
              )}
            </div>
          </div>
        )}
        {query.trim().length > 0 && activeFilter.type !== 'trash' && (
          <div className="shrink-0 px-3.5 py-1.5 bg-[#0d1219]/95 border-b border-white/[0.06] flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              {isSearching ? (
                <span className="text-[#7fb2ec]">
                  {t(`「${query.trim()}」を検索中...`, `Searching "${query.trim()}"...`)}
                </span>
              ) : (
                <span className="text-slate-300 tabular-nums">
                  {lang === 'en' ? (
                    <>
                      Results for "<span className="text-white font-medium">{query.trim()}</span>":{' '}
                      <span className="text-[#7fb2ec] font-medium">{filtered.length}</span>
                    </>
                  ) : (
                    <>
                      「<span className="text-white font-medium">{query.trim()}</span>」の検索結果：
                      <span className="text-[#7fb2ec] font-medium">{filtered.length}</span> 枚
                    </>
                  )}
                </span>
              )}
              {parsedSearchChips.map((chip) => (
                <span
                  key={chip}
                  className="px-1.5 py-0.5 rounded bg-[#2f6fb5]/20 border border-[#5b9bd5]/30 text-[10px] text-[#b8d4f4]"
                >
                  {chip}
                </span>
              ))}
              {searchError && (
                <span className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-400/30 text-[10.5px] text-rose-200">
                  <span className="truncate max-w-[280px]" title={searchError}>{searchError}</span>
                  {onRetrySearch && (
                    <button
                      type="button"
                      onClick={onRetrySearch}
                      className="underline hover:text-white cursor-pointer shrink-0"
                    >
                      {t('再試行', 'Retry')}
                    </button>
                  )}
                </span>
              )}
            </div>
            {onClearSearchQuery && (
              <button
                type="button"
                onClick={onClearSearchQuery}
                className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded bg-[#1a2638] hover:bg-[#23334b] text-[10.5px] text-[#dbe6f4] hover:text-white cursor-pointer transition-colors"
              >
                <X className="w-3 h-3" />
                {t('クリア', 'Clear')}
              </button>
            )}
          </div>
        )}
        {similarSourceName && (
          <div className="shrink-0 px-3 py-1.5 border-b border-[#5b9bd5]/25 bg-[#2f6fb5]/15 flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[#c5dcf7] truncate">
                {t(
                  `「${similarSourceName}」に似た写真（${filtered.length}枚）`,
                  `Similar to "${similarSourceName}" (${filtered.length})`
                )}
              </span>
            </div>
            {onClearSimilar && (
              <button
                type="button"
                onClick={onClearSimilar}
                className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded bg-[#1a2638] hover:bg-[#23334b] text-[10.5px] text-[#dbe6f4] hover:text-white cursor-pointer transition-colors"
              >
                <X className="w-3 h-3" />
                {t('解除', 'Clear')}
              </button>
            )}
          </div>
        )}
        {activeFilter.type === 'map' ? (
          <PhotoMapView
            photos={filtered}
            totalGeoCount={geoPhotosCount}
            hasActiveSubFilter={selectedExts.size > 0 || query.trim().length > 0}
            onClearExtFilter={selectedExts.size > 0 ? onClearExtFilter : undefined}
            selectedPhotoId={selectedPhotoId}
            isHidden={isHidden}
            onSelectPhoto={(id) => onSelectPhoto(id, false)}
            onOpenEdit={onOpenEdit}
            onDrawerPhotoIdsChange={onMapDrawerPhotoIdsChange}
          />
        ) : (
          <div className="relative flex-1 flex min-h-0 min-w-0">
            {isSearching && filtered.length > 0 && (
              <div className="absolute inset-0 z-30 bg-[#0b1017]/55 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 pointer-events-none">
                <Loader2 className="w-6 h-6 text-[#7fb2ec] animate-spin" />
                <div className="text-xs text-slate-200 font-medium">
                  {searchStatusText ||
                    (query.trim()
                      ? t(`「${query.trim()}」を検索中...`, `Searching "${query.trim()}"...`)
                      : t('検索中...', 'Searching...'))}
                </div>
              </div>
            )}
            <div
              ref={gridScrollRef}
              onScroll={(e) => {
                // Ignore programmatic scroll=0 resets while waiting to restore saved scroll position
                const curTop = e.currentTarget.scrollTop;
                if (pendingScrollRestoreRef.current && curTop === 0) {
                  return;
                }
                pendingScrollRestoreRef.current = null;
                onScrollTopChange?.(curTop);
                setIsActivelyScrolling(true);
                if (scrollIdleTimerRef.current !== null) {
                  window.clearTimeout(scrollIdleTimerRef.current);
                }
                scrollIdleTimerRef.current = window.setTimeout(() => {
                  scrollIdleTimerRef.current = null;
                  setIsActivelyScrolling(false);
                }, 900);
                if (scrollRafRef.current !== null) return;
                scrollRafRef.current = requestAnimationFrame(() => {
                  scrollRafRef.current = null;
                  if (gridScrollRef.current) {
                    setScrollTop(gridScrollRef.current.scrollTop);
                  }
                });
              }}
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (!target?.closest('[data-photo-tile]')) {
                  onDeselectAll?.();
                }
              }}
              className={`flex-1 overflow-y-auto overflow-x-hidden pl-4 py-3 ${sortBy === 'date' ? 'pr-12' : 'pr-4'
                }`}
            >
              {filtered.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-3 text-xs text-slate-400 px-4 text-center">
                  {isLoadingCatalog ? (
                    <>
                      <Loader2 className="w-6 h-6 text-[#7fb2ec] animate-spin" />
                      <div className="text-slate-300 font-medium">{t('カタログを読み込み中...', 'Loading catalog...')}</div>
                    </>
                  ) : isSearching ? (
                    <>
                      <Loader2 className="w-6 h-6 text-[#7fb2ec] animate-spin" />
                      <div className="text-slate-200 font-medium">
                        {searchStatusText ||
                          (query.trim()
                            ? t(`「${query.trim()}」を検索中...`, `Searching "${query.trim()}"...`)
                            : t('検索中...', 'Searching...'))}
                      </div>
                    </>
                  ) : selectedExts.size > 0 || query.trim().length > 0 ? (
                    <span className="text-slate-500">{t('一致する写真がありません', 'No matching photos')}</span>
                  ) : (
                    <span className="text-slate-500">{t('写真がありません', 'No photos')}</span>
                  )}
                </div>
              ) : (() => {
                const renderPhotoTile = ({ photo, width }: PackedTile) => {
                  const isMulti = selectedIds.length > 1;
                  const isChecked = selectedIds.includes(photo.id);
                  const isSelected = isChecked || photo.id === selectedPhotoId;
                  const isEdited = hasNonDefaultEdits(photo.edits);
                  return (
                    <div
                      key={photo.id}
                      draggable={!photo.trashed && albums.length > 0}
                      onDragStart={(e) => {
                        if (photo.trashed || albums.length === 0) return;
                        const dragIds =
                          selectedIds.length > 1 && selectedIds.includes(photo.id)
                            ? selectedIds
                            : [photo.id];
                        e.dataTransfer.setData(
                          'application/x-pelagic-photo-ids',
                          JSON.stringify(dragIds)
                        );
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      data-photo-tile="1"
                      data-tile-photo-id={photo.filePath ? photo.id : undefined}
                      title={photo.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        setTileContextMenu(null);
                        setAlbumSubmenuOpen(false);
                        onSelectPhoto(photo.id, e.ctrlKey || e.metaKey, e.shiftKey);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setAlbumSubmenuOpen(false);
                        if (!selectedIds.includes(photo.id)) {
                          onSelectPhoto(photo.id, false, false);
                        }
                        const menuW = 200;
                        const menuH = 180;
                        setTileContextMenu({
                          x: Math.min(e.clientX, window.innerWidth - menuW),
                          y: Math.min(e.clientY, window.innerHeight - menuH),
                          photo,
                        });
                      }}
                      onDoubleClick={(e) => {
                        if (photo.trashed || photo.loading || !photo.thumbnailUrl) return;
                        const imgEl = e.currentTarget.querySelector('img');
                        const aspect =
                          imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0
                            ? imgEl.naturalWidth / imgEl.naturalHeight
                            : undefined;
                        onOpenEdit(photo.id, imgEl?.getBoundingClientRect(), aspect);
                      }}
                      style={{ width: `${width}px`, height: `${rowHeight}px` }}
                      className={`group relative shrink-0 rounded-[3px] overflow-hidden bg-[#0d1219] cursor-pointer select-none ${isSelected ? 'ring-2 ring-[#5b9bd5] z-[1]' : 'hover:ring-1 hover:ring-white/45'
                        }`}
                    >
                      {photo.loading || !photo.thumbnailUrl ? (
                        <div
                          style={{
                            width: `${width}px`,
                            height: `${rowHeight}px`,
                          }}
                          className="flex flex-col items-center justify-center gap-1 text-slate-500 bg-[#0d1219]"
                        >
                          <Loader2 className="w-4 h-4 animate-spin text-[#7fb2ec]/70" />
                        </div>
                      ) : (
                        <LazyTileImage
                          photoId={photo.id}
                          filePath={photo.filePath}
                          hasStoredDims={Boolean(photo.exif.width && photo.exif.height)}
                          src={photo.thumbnailUrl}
                          alt={photo.name}
                          edits={photo.edits}
                          isEdited={isEdited}
                          width={width}
                          rowHeight={rowHeight}
                          hidden={hiddenPhotoId === photo.id}
                        />
                      )}

                      {/* Top-left multi-select checkbox */}
                      {isMulti && (
                        <span
                          className={`absolute top-1.5 left-1.5 w-4 h-4 rounded border flex items-center justify-center shadow ${isChecked
                            ? 'bg-[#5b9bd5] border-[#5b9bd5] text-[#050910]'
                            : 'bg-black/45 border-white/50'
                            }`}
                        >
                          {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      )}

                      {/* Subtle top-right RAW / Edited badges */}
                      {(photo.exif.isRaw || (isEdited && !photo.trashed)) && (
                        <div className="absolute top-1.5 right-1.5 flex items-center gap-1 pointer-events-none">
                          {isEdited && !photo.trashed && (
                            <span className="p-0.5 rounded-[2px] bg-black/60 text-[#7fb2ec]">
                              <SlidersHorizontal className="w-2.5 h-2.5" />
                            </span>
                          )}
                          {photo.exif.isRaw && (
                            <span className="px-1 py-0.5 rounded-[2px] bg-black/55 text-[9px] font-medium text-slate-200/90 leading-none tracking-wider">
                              RAW
                            </span>
                          )}
                        </div>
                      )}

                      {/* Trash restore button overlay */}
                      {photo.trashed && onRestorePhoto && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestorePhoto(photo.id);
                          }}
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded bg-[#0d1219]/90 hover:bg-[#1a2638] text-[10px] text-slate-200 cursor-pointer"
                        >
                          {t('復元', 'Restore')}
                        </button>
                      )}
                    </div>
                  );
                };

                return (
                  <div>
                    {virtualWindow.topSpacer > 0 && (
                      <div style={{ height: `${virtualWindow.topSpacer}px` }} />
                    )}
                    {virtualWindow.visibleRows.map((row) =>
                      row.kind === 'clusters' ? (
                        <div
                          key={row.key}
                          style={{ height: `${row.height}px` }}
                          className="flex items-start gap-x-7 overflow-hidden"
                        >
                          {row.clusters.map((cluster) => (
                            <div
                              key={cluster.key}
                              style={cluster.blockW ? { width: `${cluster.blockW}px` } : undefined}
                              className="shrink-0 min-w-0 overflow-hidden"
                            >
                              <div className="h-[28px] flex items-end pb-1.5 gap-2 min-w-0">
                                <h3 className="text-[14px] font-semibold text-slate-100 tracking-wide shrink-0">
                                  {cluster.dateLabel}
                                </h3>
                                {cluster.locationSummary && (
                                  <span className="text-[11.5px] text-slate-400 truncate min-w-0 flex-1">
                                    {cluster.locationSummary}
                                  </span>
                                )}
                                <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                                  {cluster.count}
                                </span>
                              </div>
                              <div className="flex items-start gap-[5px] p-[2px]">
                                {cluster.tiles.map(renderPhotoTile)}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div
                          key={row.key}
                          style={{ height: `${row.height}px` }}
                          className="flex items-start gap-[5px] p-[2px] overflow-hidden"
                        >
                          {row.tiles.map(renderPhotoTile)}
                        </div>
                      )
                    )}
                    {virtualWindow.bottomSpacer > 0 && (
                      <div style={{ height: `${virtualWindow.bottomSpacer}px` }} />
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Google Photos Style Right-Edge Timeline Scrubber */}
            {timelineMetrics && (() => {
              const currentRatio = Math.max(0, Math.min(1, scrollTop / timelineMetrics.maxScroll));
              const activeRatio = scrubberHoverRatio !== null ? scrubberHoverRatio : currentRatio;
              const activeMonthLabel = getMonthLabelAtRatio(activeRatio);
              const showPill = scrubberDragging || scrubberHoverRatio !== null || isActivelyScrolling;
              const calcRatio = (clientY: number) => {
                const rect = scrubberRef.current?.getBoundingClientRect();
                if (!rect || rect.height <= 0) return 0;
                return Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
              };
              return (
                <div
                  ref={scrubberRef}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setScrubberDragging(true);
                    const r = calcRatio(e.clientY);
                    setScrubberHoverRatio(r);
                    jumpToScrubberRatio(r);
                  }}
                  onPointerMove={(e) => {
                    const r = calcRatio(e.clientY);
                    setScrubberHoverRatio(r);
                    if (scrubberDragging) {
                      jumpToScrubberRatio(r);
                    }
                  }}
                  onPointerUp={(e) => {
                    if (scrubberDragging) {
                      setScrubberDragging(false);
                      try {
                        e.currentTarget.releasePointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                    }
                  }}
                  onPointerLeave={() => {
                    if (!scrubberDragging) setScrubberHoverRatio(null);
                  }}
                  className="absolute right-2.5 top-3 bottom-3 w-[44px] z-20 select-none cursor-ns-resize group/scrub"
                  title={t('クリックまたはドラッグで任意の年月へジャンプ', 'Click or drag to jump to any date')}
                >
                  {/* Subtle vertical dot ticks */}
                  <div className="absolute right-1.5 top-2 bottom-2 flex flex-col justify-between items-center pointer-events-none">
                    {Array.from({ length: 24 }).map((_, i) => (
                      <span key={i} className="w-[3px] h-[3px] rounded-full bg-white/[0.14]" />
                    ))}
                  </div>

                  {/* Year labels positioned proportionally along total scroll height */}
                  {timelineMetrics.years.map((yItem) => (
                    <div
                      key={yItem.year}
                      style={{ top: `${yItem.ratio * 100}%` }}
                      className="absolute right-1 -translate-y-1/2 pointer-events-none text-[10px] font-medium tabular-nums text-slate-400/85 group-hover/scrub:text-slate-200 bg-[#070b12]/80 px-1 rounded leading-tight"
                    >
                      {yItem.year}
                    </div>
                  ))}

                  {/* Active Month Floating Pill & Guide Line */}
                  {activeMonthLabel && (
                    <div
                      style={{ top: `${activeRatio * 100}%` }}
                      className={`absolute right-0 -translate-y-1/2 flex items-center pointer-events-none transition-opacity duration-150 ${showPill ? 'opacity-100' : 'opacity-0'
                        }`}
                    >
                      <div className="px-2 py-0.5 rounded-l bg-[#141e2e]/95 border border-[#5b9bd5]/45 border-r-0 text-[11px] font-semibold text-white whitespace-nowrap shadow-lg tabular-nums">
                        {activeMonthLabel}
                      </div>
                      <div className="w-3 h-[2px] bg-[#5b9bd5]" />
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Floating Multi-Select Action Bar (Zero layout shift!) */}
        {selectedIds.length > 1 && (
          <div className="absolute bottom-12 left-1/2 -translate-x-1/2 z-30 px-3 py-1.5 rounded-full bg-[#141c2a]/95 border border-white/15 shadow-2xl flex items-center gap-2 text-[11px] whitespace-nowrap pelagic-panel-fade">
            <span className="font-medium text-[#9ac6f5] pl-1">
              {t(`${selectedIds.length} 枚選択`, `${selectedIds.length} selected`)}
            </span>
            <button
              onClick={onClearSelection}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              {t('解除', 'Clear')}
            </button>
            <div className="h-3.5 w-px bg-white/12" />
            {activeFilter.type === 'trash' ? (
              <button
                onClick={() => {
                  if (onRestorePhotos) {
                    onRestorePhotos(selectedIds);
                  } else if (onRestorePhoto) {
                    selectedIds.forEach((id) => onRestorePhoto(id));
                  }
                  onClearSelection();
                }}
                className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[#f5f9ff] font-medium cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                {t('復元', 'Restore')}
              </button>
            ) : (
              <>
                <button
                  disabled={!hasCopiedEdits}
                  onClick={() => onBatchPasteEdits(selectedIds)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#1e2c42] disabled:opacity-35 text-slate-200 cursor-pointer"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  {t('ペースト', 'Paste')}
                </button>
                {onMoveToTrash && (
                  <button
                    onClick={() => onMoveToTrash(selectedIds)}
                    className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-rose-500/20 text-rose-300 cursor-pointer"
                    title={t('選択中の写真をゴミ箱へ移動 (Del)', 'Move selected photos to Trash (Del)')}
                  >
                    <Trash2 className="w-3 h-3" />
                    {t('ゴミ箱', 'Trash')}
                  </button>
                )}
                <button
                  onClick={() => onBatchExport(selectedPhotoItems)}
                  className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[#f5f9ff] font-medium cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  {t('書き出し', 'Export')}
                </button>
              </>
            )}
          </div>
        )}

        {tileContextMenu && (
          <div
            style={{ left: `${tileContextMenu.x}px`, top: `${tileContextMenu.y}px` }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-50 w-[212px] p-1.5 rounded-lg bg-[#101722]/98 border border-white/12 shadow-2xl text-[11.5px] text-slate-200 space-y-0.5"
          >
            {tileContextMenu.photo.trashed && (onRestorePhotos || onRestorePhoto) && (
              <button
                type="button"
                onClick={() => {
                  const p = tileContextMenu.photo;
                  const targets =
                    selectedIds.length > 1 && selectedIds.includes(p.id)
                      ? selectedIds
                      : [p.id];
                  setTileContextMenu(null);
                  if (onRestorePhotos) {
                    onRestorePhotos(targets);
                  } else if (onRestorePhoto) {
                    targets.forEach((id) => onRestorePhoto(id));
                  }
                  if (targets.length > 1) onClearSelection();
                }}
                className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                <span>
                  {selectedIds.length > 1 && selectedIds.includes(tileContextMenu.photo.id)
                    ? t(`復元 (${selectedIds.length}枚)`, `Restore (${selectedIds.length})`)
                    : t('復元', 'Restore')}
                </span>
              </button>
            )}
            {onCopyPhotoImage && !tileContextMenu.photo.trashed && (
              <button
                type="button"
                onClick={() => {
                  const p = tileContextMenu.photo;
                  setTileContextMenu(null);
                  onCopyPhotoImage(p);
                }}
                className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
              >
                <Copy className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                <span>{t('画像をコピー', 'Copy Image')}</span>
              </button>
            )}
            {onFindSimilar && !tileContextMenu.photo.trashed && (
              <button
                type="button"
                disabled={
                  !hasPhotoAiEmbedding(tileContextMenu.photo.filePath || tileContextMenu.photo.id)
                }
                onClick={() => {
                  const p = tileContextMenu.photo;
                  setTileContextMenu(null);
                  onFindSimilar(p);
                }}
                className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
              >
                <Search className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                <span>
                  {hasPhotoAiEmbedding(tileContextMenu.photo.filePath || tileContextMenu.photo.id)
                    ? t('似た写真を探す', 'Find Similar Photos')
                    : t('似た写真を探す (未解析)', 'Find Similar Photos (Unindexed)')}
                </span>
              </button>
            )}
            {!tileContextMenu.photo.trashed && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const p = tileContextMenu.photo;
                    setTileContextMenu(null);
                    onOpenEdit(p.id);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                  <span>{t('編集を開く', 'Open in Edit')}</span>
                </button>
                {onAddPhotosToAlbum && albums.length > 0 && (
                  <div
                    className="relative"
                    onMouseEnter={() => setAlbumSubmenuOpen(true)}
                    onMouseLeave={() => setAlbumSubmenuOpen(false)}
                  >
                    <button
                      type="button"
                      onClick={() => setAlbumSubmenuOpen((v) => !v)}
                      className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center justify-between gap-2 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                    >
                      <span className="flex items-center gap-2.5">
                        <FolderPlus className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                        <span>{t('アルバムに追加', 'Add to Album')}</span>
                      </span>
                      <ChevronRight className="w-3 h-3 text-slate-400 group-hover:text-white" />
                    </button>
                    {albumSubmenuOpen && (
                      <div className="absolute left-full top-0 ml-1 w-[184px] p-1.5 rounded-lg bg-[#101722]/98 border border-white/12 shadow-2xl space-y-0.5 max-h-[240px] overflow-y-auto">
                        {albums.map((al) => {
                          const p = tileContextMenu.photo;
                          const targets =
                            selectedIds.length > 1 && selectedIds.includes(p.id)
                              ? selectedIds
                              : [p.id];
                          const alreadyIn = Boolean(p.albumIds?.includes(al.id));
                          return (
                            <button
                              key={al.id}
                              type="button"
                              onClick={() => {
                                setTileContextMenu(null);
                                setAlbumSubmenuOpen(false);
                                if (alreadyIn && targets.length === 1 && onRemovePhotosFromAlbum) {
                                  onRemovePhotosFromAlbum(al.id, targets);
                                } else {
                                  onAddPhotosToAlbum(al.id, targets);
                                }
                              }}
                              className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center justify-between gap-2 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors"
                            >
                              <span className="truncate">{al.name}</span>
                              {alreadyIn && <Check className="w-3 h-3 shrink-0 text-[#7fb2ec]" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
                {activeFilter.type === 'album' && onRemovePhotosFromAlbum && (
                  <button
                    type="button"
                    onClick={() => {
                      const p = tileContextMenu.photo;
                      const targets =
                        selectedIds.length > 1 && selectedIds.includes(p.id)
                          ? selectedIds
                          : [p.id];
                      setTileContextMenu(null);
                      onRemovePhotosFromAlbum(activeFilter.id, targets);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-rose-500/25 text-rose-300 text-left cursor-pointer transition-colors"
                  >
                    <X className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('このアルバムから外す', 'Remove from Album')}</span>
                  </button>
                )}
                <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                {onCopyEditsFromPhoto && (
                  <button
                    type="button"
                    disabled={
                      (selectedIds.length > 1 && selectedIds.includes(tileContextMenu.photo.id)) ||
                      !hasNonDefaultEdits(tileContextMenu.photo.edits)
                    }
                    onClick={() => {
                      const p = tileContextMenu.photo;
                      setTileContextMenu(null);
                      onCopyEditsFromPhoto(p);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
                  >
                    <ClipboardCopy className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                    <span>{t('調整をコピー', 'Copy Edits')}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={!hasCopiedEdits}
                  onClick={() => {
                    const p = tileContextMenu.photo;
                    const targets =
                      selectedIds.length > 1 && selectedIds.includes(p.id)
                        ? selectedIds
                        : [p.id];
                    setTileContextMenu(null);
                    onBatchPasteEdits(targets);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-200 disabled:cursor-default transition-colors group"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                  <span>
                    {selectedIds.length > 1 && selectedIds.includes(tileContextMenu.photo.id)
                      ? t(`調整をペースト (${selectedIds.length}枚)`, `Paste Edits (${selectedIds.length})`)
                      : t('調整をペースト', 'Paste Edits')}
                  </span>
                </button>
                {onBatchResetEdits && (() => {
                  const p = tileContextMenu.photo;
                  const targetIds =
                    selectedIds.length > 1 && selectedIds.includes(p.id)
                      ? selectedIds
                      : [p.id];
                  const hasAnyEdited =
                    targetIds.length === 1
                      ? hasNonDefaultEdits(p.edits)
                      : photos.some((item) => targetIds.includes(item.id) && hasNonDefaultEdits(item.edits));
                  return (
                    <button
                      type="button"
                      disabled={!hasAnyEdited}
                      onClick={() => {
                        setTileContextMenu(null);
                        onBatchResetEdits(targetIds);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-rose-500/25 text-rose-300 text-left cursor-pointer disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-default transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('調整をリセット', 'Reset Edits')}</span>
                    </button>
                  );
                })()}
                <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                <button
                  type="button"
                  onClick={() => {
                    const p = tileContextMenu.photo;
                    setTileContextMenu(null);
                    onBatchExport([p]);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-[#2f6fb5] hover:text-white text-left cursor-pointer transition-colors group"
                >
                  <Download className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-white" />
                  <span>{t('エクスポート...', 'Export...')}</span>
                </button>
                {tileContextMenu.photo.filePath && window.pelagicApi?.revealInExplorer && (
                  <button
                    type="button"
                    onClick={() => {
                      const fp = tileContextMenu.photo.filePath!;
                      setTileContextMenu(null);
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
            {onMoveToTrash && !tileContextMenu.photo.trashed && (
              <>
                <div className="mx-1.5 my-1 border-t border-white/[0.08]" />
                <button
                  type="button"
                  onClick={() => {
                    const p = tileContextMenu.photo;
                    setTileContextMenu(null);
                    onMoveToTrash([p.id]);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-[5px] flex items-center gap-2.5 hover:bg-rose-500/25 text-rose-300 text-left cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{t('ゴミ箱へ移動', 'Move to Trash')}</span>
                </button>
              </>
            )}
          </div>
        )}

        {centerFooter}
      </div>

      {/* Right Resize Handle */}
      <div
        onMouseDown={(e) => startResizeSidebar('right', e)}
        className={`w-[5px] -mx-[2px] shrink-0 cursor-col-resize z-20 flex justify-center group/resizer ${resizingSide === 'right' ? 'bg-[#5b9bd5]/25' : ''
          }`}
        title={t('ドラッグして右サイドバーの幅を変更', 'Drag to resize right sidebar')}
      >
        <div
          className={`w-px h-full transition-colors ${resizingSide === 'right'
            ? 'bg-[#5b9bd5]'
            : 'bg-white/[0.06] group-hover/resizer:bg-[#5b9bd5]/60'
            }`}
        />
      </div>

      {/* Right Sidebar (Resizable): EXIF Info & Live Histogram + AI Tags + Extension Filter */}
      <aside
        style={{ width: `${rightWidth}px` }}
        className="shrink-0 bg-[#0d1219] flex flex-col p-3 overflow-y-auto justify-between"
      >
        <div className="space-y-4">
          <HistogramView
            histogram={primaryPhoto ? hist : EMPTY_HIST}
            exif={primaryPhoto?.exif}
            fileName={primaryPhoto?.name}
          />

          {/* Extension Filter (Vertical Checklist) */}
          <div className="pt-3 border-t border-white/[0.06] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-medium text-slate-400 tracking-wide">
                {t('拡張子フィルタ', 'File Type')}
              </span>
              {selectedExts.size > 0 && (
                <button
                  type="button"
                  onClick={onClearExtFilter}
                  className="text-[10px] text-[#7fb2ec] hover:text-[#a8cff8] cursor-pointer"
                >
                  {t('解除', 'Clear')}
                </button>
              )}
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={onClearExtFilter}
                className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                  selectedExts.size === 0
                    ? 'bg-[#1c2a3f] text-[#9ac6f5] font-medium'
                    : 'text-slate-300 hover:bg-white/[0.04]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span
                    className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                      selectedExts.size === 0
                        ? 'bg-[#2f6fb5] border-[#5b9bd5] text-white'
                        : 'border-slate-600 bg-[#0a0f17]'
                    }`}
                  >
                    {selectedExts.size === 0 && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                  <span>{t('すべて', 'All')}</span>
                </span>
                <span className="text-[10px] opacity-70 tabular-nums">{baseFilteredCount}</span>
              </button>
              {extCounts.map(([ext, count]) => {
                const active = selectedExts.has(ext);
                return (
                  <button
                    key={ext}
                    type="button"
                    onClick={() => onToggleExtFilter(ext)}
                    className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#1c2a3f] text-[#9ac6f5] font-medium'
                        : 'text-slate-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className={`w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 transition-colors ${
                          active
                            ? 'bg-[#2f6fb5] border-[#5b9bd5] text-white'
                            : 'border-slate-600 bg-[#0a0f17]'
                        }`}
                      >
                        {active && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      </span>
                      <span>{ext}</span>
                    </span>
                    <span className="text-[10px] opacity-70 tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {primaryPhoto && primaryPhoto.trashed && onRestorePhoto && (
          <div className="pt-4 mt-4 border-t border-white/[0.06]">
            <button
              onClick={() => onRestorePhoto(primaryPhoto.id)}
              className="w-full py-1.5 rounded bg-[#1a2638] hover:bg-[#23334b] text-[11px] text-[#dbe6f4] hover:text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              {t('この写真を復元', 'Restore Photo')}
            </button>
          </div>
        )}
      </aside>
    </div>
  );
};

// Skip all CatalogView re-renders (folderTree, 17k-photo virtualLayout, timelineMetrics) while hidden behind Single Edit View!
export const CatalogView = React.memo(
  CatalogViewImpl,
  (prev, next) => Boolean(prev.isHidden && next.isHidden)
);
