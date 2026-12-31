import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  FolderOpen,
  Heart,
  MoreHorizontal,
  Plus,
  Search,
} from 'lucide-react';
import { WebGLProcessor } from '../engine/WebGLProcessor';
import { useI18n } from '../core/i18n';
import { createDefaultEdits, type EditParams, type ExifMetadata, type PresetItem } from '../types/photo';
import { SliderControl } from './SliderControl';

interface PresetsViewProps {
  presets: PresetItem[];
  previewImageUrl: string;
  exif: ExifMetadata;
  currentEdits: EditParams;
  activePresetId: string | null;
  presetAmount: number;
  onChangePresetAmount: (amount: number) => void;
  onCommitPresetAmount?: () => void;
  onApplyPreset: (preset: PresetItem) => void;
  onSaveCustomPreset: (name: string) => void;
  onRenamePreset: (id: string, name: string) => void;
  onDuplicatePreset: (preset: PresetItem) => void;
  onDeletePreset: (id: string) => void;
}

const COLLECTIONS: Array<{ id: PresetItem['category']; label: string }> = [
  { id: 'スナップ', label: 'スナップ' },
  { id: 'ストリート', label: 'ストリート' },
  { id: '夜景', label: '夜景' },
  { id: '風景', label: '風景' },
  { id: 'ポートレート', label: 'ポートレート' },
  { id: '料理', label: '料理' },
  { id: 'モノクロ', label: 'モノクロ' },
  { id: 'カスタム', label: 'マイプリセット' },
];

const FAV_PRESETS_KEY = 'pelagic_fav_presets_v1';

const MAX_CACHED_PHOTO_THUMBS = 15;

// Global in-memory LRU cache: previewImageUrl -> { presetId: dataUrl }
const PRESET_THUMB_CACHE = new Map<string, Record<string, string>>();

let sharedPresetCanvas: HTMLCanvasElement | null = null;
let sharedPresetProc: WebGLProcessor | null = null;

function getSharedPresetProcessor(w: number, h: number): {
  canvas: HTMLCanvasElement;
  proc: WebGLProcessor;
} {
  if (!sharedPresetCanvas) {
    sharedPresetCanvas = document.createElement('canvas');
  }
  sharedPresetCanvas.width = w;
  sharedPresetCanvas.height = h;
  if (!sharedPresetProc) {
    sharedPresetProc = new WebGLProcessor(sharedPresetCanvas);
  }
  return { canvas: sharedPresetCanvas, proc: sharedPresetProc };
}

function setCachedPresetThumbs(url: string, map: Record<string, string>) {
  if (PRESET_THUMB_CACHE.has(url)) PRESET_THUMB_CACHE.delete(url);
  PRESET_THUMB_CACHE.set(url, map);
  while (PRESET_THUMB_CACHE.size > MAX_CACHED_PHOTO_THUMBS) {
    const oldest = PRESET_THUMB_CACHE.keys().next().value;
    if (oldest !== undefined) PRESET_THUMB_CACHE.delete(oldest);
    else break;
  }
}

export const PresetsView: React.FC<PresetsViewProps> = ({
  presets,
  previewImageUrl,
  exif,
  currentEdits,
  activePresetId,
  presetAmount,
  onChangePresetAmount,
  onCommitPresetAmount,
  onApplyPreset,
  onSaveCustomPreset,
  onRenamePreset,
  onDuplicatePreset,
  onDeletePreset,
}) => {
  const { t, tr } = useI18n();
  const [query, setQuery] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [favIds, setFavIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(FAV_PRESETS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [openCollection, setOpenCollection] = useState<PresetItem['category'] | null>(null);
  const [menuPresetId, setMenuPresetId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bodyScrollRef.current?.scrollTo({ top: 0 });
  }, [openCollection]);
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');

  const thumbCacheKey = `${previewImageUrl}|${currentEdits.rotate90 ?? 0}|${currentEdits.flipH ? 1 : 0}|${currentEdits.flipV ? 1 : 0}`;

  // Real WebGL2-rendered preset thumbnail cache keyed by preset.id (cached & frame-sliced)
  const [renderedThumbs, setRenderedThumbs] = useState<Record<string, string>>(
    () => PRESET_THUMB_CACHE.get(thumbCacheKey) ?? {}
  );

  useEffect(() => {
    const cached = PRESET_THUMB_CACHE.get(thumbCacheKey);
    setRenderedThumbs(cached ?? {});
    const baseMap = cached ?? {};
    const missing = presets.filter((p) => !baseMap[p.id]);
    if (missing.length === 0) return;

    let cancelled = false;
    let rafId = 0;
    let delayTimer: number | null = null;
    const rot90 = currentEdits.rotate90 ?? 0;
    const flipH = Boolean(currentEdits.flipH);
    const flipV = Boolean(currentEdits.flipV);

    // Defer preset thumbnail rendering until after the Single Edit zoom-in animation completes
    delayTimer = window.setTimeout(() => {
      if (cancelled) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (cancelled) return;
        try {
          const isSwapped = rot90 === 90 || rot90 === 270;
          const effW = isSwapped ? img.naturalHeight : img.naturalWidth;
          const effH = isSwapped ? img.naturalWidth : img.naturalHeight;
          const thumbW = 160;
          const thumbH = Math.max(
            90,
            Math.round((effH / Math.max(1, effW)) * thumbW)
          );
          const { canvas: off, proc } = getSharedPresetProcessor(thumbW, thumbH);
          proc.setImage(img, 320);

          const nextMap: Record<string, string> = { ...baseMap };
          let idx = 0;
          let renderedSinceFlush = 0;

          const step = () => {
            if (cancelled) return;
            // Render 2 thumbnails per frame and flush React state in batches of 8
            const end = Math.min(missing.length, idx + 2);
            for (; idx < end; idx++) {
              const p = missing[idx];
              const merged: EditParams = {
                ...createDefaultEdits(),
                ...p.edits,
                rotate90: rot90,
                flipH,
                flipV,
              };
              proc.render(merged, { exif, outputWidth: thumbW, outputHeight: thumbH });
              nextMap[p.id] = off.toDataURL('image/jpeg', 0.72);
              renderedSinceFlush++;
            }
            if (renderedSinceFlush >= 8 || idx >= missing.length) {
              renderedSinceFlush = 0;
              setCachedPresetThumbs(thumbCacheKey, { ...nextMap });
              setRenderedThumbs({ ...nextMap });
            }
            if (idx < missing.length) {
              rafId = requestAnimationFrame(step);
            }
          };
          rafId = requestAnimationFrame(step);
        } catch (err) {
          console.error('Preset thumbnail WebGL render failed:', err);
        }
      };
      img.src = previewImageUrl;
    }, 320);

    return () => {
      cancelled = true;
      if (delayTimer !== null) window.clearTimeout(delayTimer);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [previewImageUrl, thumbCacheKey, presets, currentEdits.rotate90, currentEdits.flipH, currentEdits.flipV]);

  // "For This Photo" recommendations using reliable EXIF signals (focal length + ISO / shooting hour)
  const recommendedPresets = useMemo(() => {
    const fl = parseInt(exif.focalLength || '35', 10);
    const isoNum = typeof exif.iso === 'number' ? exif.iso : parseInt(String(exif.iso || '0'), 10) || 0;
    const hourMatch = exif.dateTime?.match(/(?:T|\s)(\d{2}):\d{2}/);
    const hour = hourMatch ? parseInt(hourMatch[1], 10) : null;

    const isNightHour = hour !== null && (hour >= 19 || hour <= 4);
    const isDuskHour = hour !== null && (hour === 17 || hour === 18);
    const isNightScene = (isNightHour && (isoNum === 0 || isoNum >= 800)) || isoNum >= 3200;

    let ids: string[];
    if (isNightScene) {
      ids = [
        'night-tungsten-800',
        'night-midnight-400',
        'street-rain-neon',
        fl >= 50 ? 'port-twilight-portrait-800' : 'street-havana-negative',
      ];
    } else if (isDuskHour) {
      if (fl >= 50) {
        ids = ['land-evening-calm', 'port-warm-portrait-400', 'port-clear-portrait', 'land-twilight-blue'];
      } else if (fl <= 24) {
        ids = ['land-evening-calm', 'land-twilight-blue', 'street-pacific-blue', 'land-vivid-landscape'];
      } else {
        ids = ['land-evening-calm', 'land-twilight-blue', 'snap-warm-daylight', 'snap-golden-200'];
      }
    } else if (fl >= 50) {
      ids = ['snap-warm-daylight', 'port-warm-portrait-400', 'port-clear-portrait', 'port-soft-studio'];
    } else if (fl <= 24) {
      ids = ['street-pacific-blue', 'land-vivid-landscape', 'land-rich-nature-100', 'land-clear-slide-100'];
    } else {
      ids = ['snap-warm-daylight', 'street-havana-negative', 'snap-golden-200', 'snap-true-daily'];
    }

    return ids
      .map((id) => presets.find((p) => p.id === id))
      .filter((p): p is PresetItem => Boolean(p));
  }, [exif.focalLength, exif.iso, exif.dateTime, presets]);

  const toggleFav = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem(FAV_PRESETS_KEY, JSON.stringify(next));
      } catch {
        // ignore quota error
      }
      return next;
    });
  };

  const filteredPresets = useMemo(() => {
    let list = openCollection
      ? presets.filter((p) => p.category === openCollection)
      : presets;
    if (favOnly) list = list.filter((p) => favIds.includes(p.id));
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter((p) => p.name.toLowerCase().includes(q));
    }
    return list;
  }, [presets, openCollection, favOnly, favIds, query]);

  const isFiltering = Boolean(query.trim() || favOnly || openCollection);

  const renderPresetCard = (p: PresetItem) => {
    const active = activePresetId === p.id;
    const isFav = favIds.includes(p.id);
    const thumbSrc = renderedThumbs[p.id] || previewImageUrl;

    return (
      <div
        key={p.id}
        onClick={() => onApplyPreset(p)}
        className={`group relative rounded-md overflow-hidden cursor-pointer bg-[#080c14] transition-all ${
          active
            ? 'ring-2 ring-[#5b9bd5] shadow-md shadow-black/60'
            : 'ring-1 ring-white/[0.08] hover:ring-white/30'
        }`}
      >
        <div className="aspect-[3/2] overflow-hidden bg-black relative">
          <img
            src={thumbSrc}
            alt={p.name}
            className="w-full h-full object-cover"
          />

          {/* Active indicator badge */}
          {active && (
            <span className="absolute top-1.5 left-1.5 w-4 h-4 rounded-full bg-[#3b7fc4] text-white flex items-center justify-center shadow">
              <Check className="w-2.5 h-2.5 stroke-[3]" />
            </span>
          )}

          {/* Always-accessible Favorite & More controls */}
          <div className="absolute top-1 right-1 flex items-center gap-1">
            <button
              onClick={(e) => toggleFav(p.id, e)}
              className={`p-1 rounded bg-black/65 transition-opacity cursor-pointer ${
                isFav ? 'opacity-100' : 'opacity-65 group-hover:opacity-100'
              }`}
              title={t('お気に入り', 'Favorite')}
            >
              <Heart
                className={`w-2.5 h-2.5 ${
                  isFav ? 'fill-[#68a8e8] text-[#68a8e8]' : 'text-slate-200'
                }`}
              />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setMenuPresetId(menuPresetId === p.id ? null : p.id);
              }}
              className="p-1 rounded bg-black/65 opacity-65 group-hover:opacity-100 text-slate-200 hover:text-white cursor-pointer"
              title={t('メニュー', 'Menu')}
            >
              <MoreHorizontal className="w-2.5 h-2.5" />
            </button>
          </div>

          {/* Card context menu */}
          {menuPresetId === p.id && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute top-7 right-1 w-28 rounded bg-[#141c2a] border border-white/15 shadow-2xl py-1 z-30 text-[10.5px]"
            >
              <button
                onClick={() => {
                  onDuplicatePreset(p);
                  setMenuPresetId(null);
                }}
                className="w-full px-2.5 py-1 text-left text-slate-200 hover:bg-[#1e2c42] cursor-pointer"
              >
                {t('複製', 'Duplicate')}
              </button>
              {!p.isBuiltIn && (
                <>
                  <button
                    onClick={() => {
                      setRenamingId(p.id);
                      setRenameText(p.name);
                      setMenuPresetId(null);
                    }}
                    className="w-full px-2.5 py-1 text-left text-slate-200 hover:bg-[#1e2c42] cursor-pointer"
                  >
                    {t('名前を変更', 'Rename')}
                  </button>
                  <button
                    onClick={() => {
                      onDeletePreset(p.id);
                      setMenuPresetId(null);
                    }}
                    className="w-full px-2.5 py-1 text-left text-rose-300 hover:bg-[#1e2c42] cursor-pointer"
                  >
                    {t('削除', 'Delete')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Full preset name (up to 2 lines, no awkward truncation) */}
        <div className="px-1.5 py-1.5 bg-[#141c2a]">
          {renamingId === p.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (renameText.trim()) onRenamePreset(p.id, renameText.trim());
                setRenamingId(null);
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                autoFocus
                type="text"
                value={renameText}
                onChange={(e) => setRenameText(e.target.value)}
                onBlur={() => setRenamingId(null)}
                className="w-full px-1 py-0.5 rounded bg-[#070b12] border border-[#4b89dc]/60 text-[10px] text-white outline-none"
              />
            </form>
          ) : (
            <div
              className={`text-[10px] leading-snug line-clamp-2 ${
                active ? 'text-[#9ac6f5] font-medium' : 'text-slate-200'
              }`}
              title={p.name}
            >
              {p.name}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="flex flex-col h-full min-h-0 select-none"
      onClick={() => menuPresetId && setMenuPresetId(null)}
    >
      {/* Top Search & Favorite Filter */}
      <div className="flex items-center gap-1.5 pb-2.5">
        <div className="relative flex-1 flex items-center">
          <Search className="w-3 h-3 text-slate-500 absolute left-2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('プリセットを検索...', 'Search presets...')}
            className="w-full pl-6 pr-2 py-1 rounded bg-[#070b12] border border-white/[0.08] text-[11px] text-slate-200 placeholder-slate-500 outline-none focus:border-[#4b89dc]/50"
          />
        </div>
        <button
          onClick={() => setFavOnly((v) => !v)}
          className={`p-1.5 rounded cursor-pointer transition-colors ${
            favOnly
              ? 'bg-[#22334c] text-[#9ac6f5]'
              : 'bg-[#070b12] text-slate-400 hover:text-white'
          }`}
          title={t('お気に入りのみ表示', 'Favorites only')}
        >
          <Heart className={`w-3.5 h-3.5 ${favOnly ? 'fill-[#68a8e8]' : ''}`} />
        </button>
      </div>

      {/* Scrollable Body (px-1 prevents 2px active ring from clipping; stable gutter prevents jump) */}
      <div
        ref={bodyScrollRef}
        style={{ scrollbarGutter: 'stable' }}
        className="flex-1 overflow-y-auto overflow-x-hidden space-y-3.5 px-1 py-0.5"
      >
        {!isFiltering ? (
          <>
            {/* 1. For This Photo (EXIF-based Recommendation Section) */}
            <div className="space-y-2">
              <div className="h-[20px] flex items-center text-[11px] font-medium text-slate-200">
                <span>{t('この写真におすすめ', 'Recommended')}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {recommendedPresets.map(renderPresetCard)}
              </div>
            </div>

            {/* 2. Collections (2-level Pack Hierarchy) */}
            <div className="space-y-2 pt-1 border-t border-white/[0.06]">
              <div className="text-[11px] font-medium text-slate-400 pt-1">
                {t('コレクション', 'Collections')}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {COLLECTIONS.map((col) => {
                  const items = presets.filter((p) => p.category === col.id);
                  const cover = items[0] ? renderedThumbs[items[0].id] || previewImageUrl : previewImageUrl;
                  return (
                    <button
                      key={col.id}
                      onClick={() => setOpenCollection(col.id)}
                      className="group relative rounded-md overflow-hidden bg-[#080c14] ring-1 ring-white/[0.08] hover:ring-white/30 text-left cursor-pointer"
                    >
                      <div className="aspect-[16/10] overflow-hidden bg-black relative">
                        <img
                          src={cover}
                          alt={col.label}
                          className="w-full h-full object-cover opacity-80 group-hover:opacity-100 group-hover:scale-105 transition-all duration-300"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                        <div className="absolute bottom-1.5 left-2 right-2 flex items-end justify-between gap-1">
                          <span className="text-[10.5px] font-medium text-white leading-tight">
                            {tr(col.label)}
                          </span>
                          <span className="text-[9.5px] text-slate-300 tabular-nums shrink-0">
                            {items.length}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-2">
            {openCollection && (
              <button
                onClick={() => setOpenCollection(null)}
                className="h-[20px] flex items-center gap-1 text-[11px] font-medium text-slate-200 hover:text-white cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                <span>{tr(COLLECTIONS.find((c) => c.id === openCollection)?.label ?? '')}</span>
              </button>
            )}

            {filteredPresets.length === 0 ? (
              <div className="text-[11px] text-slate-500 py-8 text-center">
                {t('該当するプリセットがありません', 'No matching presets')}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {filteredPresets.map(renderPresetCard)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Bar: Always-reserved Amount Slider (no height jump on click) + Save Preset */}
      <div className="pt-2.5 mt-2 border-t border-white/[0.06] space-y-2 shrink-0">
        <div className={activePresetId ? '' : 'opacity-35 pointer-events-none'}>
          <SliderControl
            label="適用量"
            value={activePresetId ? presetAmount : 100}
            min={0}
            max={100}
            defaultValue={100}
            unit="%"
            onChange={onChangePresetAmount}
            onCommit={onCommitPresetAmount}
          />
        </div>

        {showSaveForm ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newPresetName.trim()) {
                onSaveCustomPreset(newPresetName.trim());
                setNewPresetName('');
                setShowSaveForm(false);
              }
            }}
            className="flex gap-1.5"
          >
            <input
              autoFocus
              type="text"
              placeholder={t('プリセット名', 'Preset name')}
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              className="flex-1 px-2 py-1 rounded bg-[#070b12] border border-white/15 text-[11px] text-white outline-none"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[#f5f9ff] text-[10.5px] font-medium cursor-pointer"
            >
              {t('保存', 'Save')}
            </button>
          </form>
        ) : (
          <button
            onClick={() => setShowSaveForm(true)}
            className="w-full flex items-center justify-center gap-1 py-1.5 rounded bg-[#141c2a] hover:bg-[#1c283d] text-[11px] text-slate-200 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            {t('現在の調整をプリセット保存', 'Save Current Edits as Preset')}
          </button>
        )}
      </div>
    </div>
  );
};
