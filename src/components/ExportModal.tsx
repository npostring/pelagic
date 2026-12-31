import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Layers, X } from 'lucide-react';
import { parseCubeLut } from '../core/cubeLutParser';
import { getCachedFullPhoto, loadFullPhoto } from '../core/fullPhotoCache';
import { loadPelagicSettings, patchPelagicSettings } from '../core/storage';
import { useI18n } from '../core/i18n';
import { getCachedThumb } from '../core/thumbCache';
import { WebGLProcessor } from '../engine/WebGLProcessor';
import type { PhotoItem } from '../types/photo';

export interface ExportOptions {
  format: 'image/jpeg' | 'image/png' | 'image/webp';
  quality: number;
  resizeMode: 'original' | 'long' | 'short';
  resizePx: number;
  frameStyle: 'none' | 'thin' | 'thick' | 'polaroid';
  frameColor: '#ffffff' | '#f5f2eb' | '#070b12';
  frameExifStamp: boolean;
  watermarkEnabled: boolean;
  watermarkText: string;
  watermarkPosition: 'br' | 'bl' | 'tr' | 'center';
  watermarkOpacity: number;
  watermarkSize: number;
  fileName: string;
  exportDir?: string;
}

interface ExportModalProps {
  photos: PhotoItem[];
  onClose: () => void;
  onExportBatch: (
    targets: PhotoItem[],
    opts: ExportOptions,
    onProgress: (done: number, total: number) => void
  ) => Promise<boolean>;
}

/**
 * Renders a photo with optional frame and watermark onto a 2D canvas.
 */
export function composeFinalExportCanvas(
  sourceCanvas: HTMLCanvasElement,
  opts: ExportOptions,
  photo?: PhotoItem
): HTMLCanvasElement {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;

  // Compute resize dimensions
  let imgW = srcW;
  let imgH = srcH;
  if (opts.resizeMode !== 'original' && opts.resizePx > 0) {
    const ref = opts.resizeMode === 'long' ? Math.max(srcW, srcH) : Math.min(srcW, srcH);
    if (ref > opts.resizePx) {
      const scale = opts.resizePx / ref;
      imgW = Math.round(srcW * scale);
      imgH = Math.round(srcH * scale);
    }
  }

  // Frame margins (purely proportional to min(imgW, imgH) so preview & full-res export match 100%)
  let padX = 0;
  let padTop = 0;
  let padBottom = 0;
  const baseUnit = Math.min(imgW, imgH) * 0.04;
  if (opts.frameStyle === 'thin') {
    padX = padTop = padBottom = Math.max(4, Math.round(baseUnit * 0.6));
  } else if (opts.frameStyle === 'thick') {
    padX = padTop = padBottom = Math.max(8, Math.round(baseUnit * 1.5));
  } else if (opts.frameStyle === 'polaroid') {
    padX = padTop = Math.max(8, Math.round(baseUnit * 1.15));
    padBottom = Math.max(28, Math.round(baseUnit * 3.8));
  }

  const out = document.createElement('canvas');
  out.width = imgW + padX * 2;
  out.height = imgH + padTop + padBottom;
  const ctx = out.getContext('2d')!;

  if (opts.frameStyle !== 'none') {
    ctx.fillStyle = opts.frameColor;
    ctx.fillRect(0, 0, out.width, out.height);
  }
  ctx.drawImage(sourceCanvas, padX, padTop, imgW, imgH);

  // Camera & EXIF Stamp on Polaroid / Instax Frame (Editorial Gallery Typography)
  if (opts.frameStyle === 'polaroid' && opts.frameExifStamp && photo) {
    ctx.save();
    const isDarkFrame = opts.frameColor === '#070b12';
    const primaryColor = isDarkFrame ? '#f0f4f8' : '#11161f';
    const secondaryColor = isDarkFrame ? '#8b9cb5' : '#647082';
    const subtleColor = isDarkFrame ? '#5a6a82' : '#94a0b2';
    const accentColor = isDarkFrame ? '#22d3ee' : '#b83227'; // Subtle accent dot

    const titleSize = Math.max(8, Math.round(padBottom * 0.21));
    const subSize = Math.max(6, Math.round(padBottom * 0.135));
    const monoSize = Math.max(7, Math.round(padBottom * 0.155));
    const centerY = padTop + imgH + padBottom * 0.52;
    const rowGap = Math.max(4, Math.round(padBottom * 0.14));

    // Never invent camera info: photos without EXIF (screenshots, scans) simply omit the stamp text
    const makeRaw = (photo.exif.make || '').trim().toUpperCase();
    const modelRaw = (photo.exif.model || '')
      .replace(new RegExp(`^${makeRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i'), '')
      .trim()
      .toUpperCase();
    const makeText = makeRaw || modelRaw;
    const modelText = makeRaw ? modelRaw : '';

    // Format shooting date cleanly (e.g. "2026.10.28") from EXIF dateTime or addedAt
    let dateStamp: string | undefined;
    const rawDt = photo.exif.dateTime?.trim();
    const dtMatch = rawDt?.match(/(\d{4})[:\-/](\d{1,2})[:\-/](\d{1,2})/);
    if (dtMatch) {
      const y = dtMatch[1];
      const m = dtMatch[2].padStart(2, '0');
      const d = dtMatch[3].padStart(2, '0');
      dateStamp = `${y}.${m}.${d}`;
    } else if (photo.addedAt) {
      const dt = new Date(photo.addedAt);
      if (!Number.isNaN(dt.getTime())) {
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const d = String(dt.getDate()).padStart(2, '0');
        dateStamp = `${y}.${m}.${d}`;
      }
    }

    const leftX = padX;
    const rightX = padX + imgW;
    const ctxExt = ctx as CanvasRenderingContext2D & { letterSpacing?: string };

    // Left block: Brand (Bold tracked) + Model (Light tracked) & Lens underneath
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    ctx.fillStyle = primaryColor;
    ctx.font = `700 ${titleSize}px "Bahnschrift", "DIN Alternate", "Avenir Next", "Segoe UI", "DejaVu Sans", sans-serif`;
    if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(titleSize * 0.14).toFixed(1)}px`;
    ctx.fillText(makeText, leftX, centerY - rowGap * 0.7);
    const makeW = ctx.measureText(makeText).width;

    if (modelText) {
      // Subtle accent dot between brand & model
      const dotR = Math.max(1.5, titleSize * 0.11);
      const dotX = leftX + makeW + titleSize * 0.42;
      ctx.beginPath();
      ctx.fillStyle = accentColor;
      ctx.arc(dotX, centerY - rowGap * 0.72, dotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = secondaryColor;
      ctx.font = `300 ${titleSize}px "Bahnschrift", "DIN Alternate", "Avenir Next", "Segoe UI Light", "DejaVu Sans", sans-serif`;
      if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(titleSize * 0.14).toFixed(1)}px`;
      ctx.fillText(modelText, dotX + titleSize * 0.44, centerY - rowGap * 0.7);
    }

    if (photo.exif.lensModel) {
      ctx.fillStyle = subtleColor;
      ctx.font = `500 ${subSize}px "Bahnschrift", "Avenir Next", "Segoe UI", "DejaVu Sans", sans-serif`;
      if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(subSize * 0.08).toFixed(1)}px`;
      ctx.fillText(photo.exif.lensModel, leftX, centerY + rowGap * 0.85);
    }

    // Right block: Crisp tabular monospace exposure specs & Film Simulation tag underneath
    ctx.textAlign = 'right';
    const exposureParts = [
      photo.exif.focalLength,
      photo.exif.aperture?.replace(/^f\//i, 'ƒ/'),
      photo.exif.shutterSpeed,
      photo.exif.iso ? `ISO ${photo.exif.iso}` : undefined,
    ].filter(Boolean);

    if (exposureParts.length > 0) {
      ctx.fillStyle = primaryColor;
      ctx.font = `500 ${monoSize}px "Cascadia Mono", "SF Mono", Consolas, "DejaVu Sans Mono", monospace`;
      if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(monoSize * 0.03).toFixed(1)}px`;
      ctx.fillText(exposureParts.join('  '), rightX, centerY - rowGap * 0.68);
    }

    if (dateStamp) {
      ctx.fillStyle = subtleColor;
      ctx.font = `500 ${subSize}px "Cascadia Mono", "SF Mono", Consolas, "DejaVu Sans Mono", monospace`;
      if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(subSize * 0.06).toFixed(1)}px`;
      ctx.fillText(dateStamp, rightX, centerY + rowGap * 0.85);
    }

    if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = '0px';
    ctx.restore();
  }

  // Watermark text (ultra-subtle, whisper-thin editorial style)
  if (opts.watermarkEnabled && opts.watermarkText.trim()) {
    ctx.save();
    const fontSize = Math.max(10, Math.round((imgW / 1000) * opts.watermarkSize));
    const ctxExt = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
    ctx.font = `300 ${fontSize}px "Bahnschrift", "Avenir Next", "Segoe UI", "DejaVu Sans", sans-serif`;
    if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = `${(fontSize * 0.12).toFixed(1)}px`;
    ctx.globalAlpha = opts.watermarkOpacity / 100;
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = Math.max(2, fontSize * 0.12);

    const margin = Math.max(14, Math.round(fontSize * 0.95));
    let x = padX + imgW - margin;
    let y = padTop + imgH - margin;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';

    if (opts.watermarkPosition === 'bl') {
      x = padX + margin;
      ctx.textAlign = 'left';
    } else if (opts.watermarkPosition === 'tr') {
      y = padTop + margin;
      ctx.textBaseline = 'top';
    } else if (opts.watermarkPosition === 'center') {
      x = padX + imgW / 2;
      y = padTop + imgH / 2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    }

    ctx.fillText(opts.watermarkText.trim(), x, y);
    if ('letterSpacing' in ctxExt) ctxExt.letterSpacing = '0px';
    ctx.restore();
  }

  return out;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  photos,
  onClose,
  onExportBatch,
}) => {
  const { t, tr } = useI18n();
  const first = photos[0];
  const baseName = (first?.name || 'export').replace(/\.[^.]+$/, '');

  const savedDefaults = loadPelagicSettings();
  const savedMaxEdge =
    typeof savedDefaults.defaultExportMaxEdge === 'number' && savedDefaults.defaultExportMaxEdge > 0
      ? savedDefaults.defaultExportMaxEdge
      : 0;

  const [format, setFormat] = useState<ExportOptions['format']>(
    savedDefaults.defaultExportFormat ?? 'image/jpeg'
  );
  const [quality, setQuality] = useState(
    typeof savedDefaults.defaultExportQuality === 'number'
      ? Math.round(savedDefaults.defaultExportQuality * 100)
      : 92
  );
  const [resizeMode, setResizeMode] = useState<ExportOptions['resizeMode']>(
    savedMaxEdge > 0 ? 'long' : 'original'
  );
  const [resizePx, setResizePx] = useState(savedMaxEdge > 0 ? savedMaxEdge : 2560);
  const [frameStyle, setFrameStyle] = useState<ExportOptions['frameStyle']>('none');
  const [frameColor, setFrameColor] = useState<ExportOptions['frameColor']>('#ffffff');
  const [frameExifStamp, setFrameExifStamp] = useState(true);
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [watermarkText, setWatermarkText] = useState(
    () => savedDefaults.defaultWatermarkText ?? ''
  );
  const handleWatermarkTextChange = (next: string) => {
    setWatermarkText(next);
    patchPelagicSettings({ defaultWatermarkText: next });
  };
  const [watermarkPosition, setWatermarkPosition] = useState<ExportOptions['watermarkPosition']>('br');
  const [watermarkOpacity, setWatermarkOpacity] = useState(18);
  const [watermarkSize, setWatermarkSize] = useState(18);
  const [fileName, setFileName] = useState(baseName);
  const [exportDir, setExportDir] = useState<string>(
    () => savedDefaults.defaultExportDir ?? ''
  );

  const handlePickExportDir = async () => {
    const picked = await window.pelagicApi?.pickExportFolderDialog?.();
    if (picked) {
      setExportDir(picked);
      patchPelagicSettings({ defaultExportDir: picked });
    }
  };

  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseGlCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [baseReadyVersion, setBaseReadyVersion] = useState(0);

  const ext = format === 'image/jpeg' ? '.jpg' : format === 'image/png' ? '.png' : '.webp';

  const currentOpts: ExportOptions = {
    format,
    quality: quality / 100,
    resizeMode,
    resizePx,
    frameStyle,
    frameColor,
    frameExifStamp,
    watermarkEnabled,
    watermarkText,
    watermarkPosition,
    watermarkOpacity,
    watermarkSize,
    fileName: `${fileName.trim() || baseName}${ext}`,
    exportDir: exportDir.trim() || undefined,
  };

  // 1) Render WebGL base preview ONCE per photo (instant 0ms from fullPhotoCache / thumbCache, then HD upgrade)
  useEffect(() => {
    if (!first) return;
    let cancelled = false;
    let fullRendered = false;
    baseGlCanvasRef.current = null;

    const renderBaseFromImg = (img: HTMLImageElement, isFull: boolean) => {
      if (cancelled) return;
      if (!isFull && fullRendered) return;
      if (isFull) fullRendered = true;

      const cr = first.edits.cropRect || { x: 0, y: 0, w: 1, h: 1 };
      const rot90 = first.edits.rotate90 ?? 0;
      const baseW = rot90 === 90 || rot90 === 270 ? img.naturalHeight : img.naturalWidth;
      const baseH = rot90 === 90 || rot90 === 270 ? img.naturalWidth : img.naturalHeight;
      const cropW = baseW * Math.max(0.05, cr.w);
      const cropH = baseH * Math.max(0.05, cr.h);
      const maxPrev = 960;
      const scale = Math.min(1, maxPrev / Math.max(cropW, cropH));
      const w = Math.max(1, Math.round(cropW * scale));
      const h = Math.max(1, Math.round(cropH * scale));

      const glCanvas = document.createElement('canvas');
      const proc = new WebGLProcessor(glCanvas);
      proc.setImage(img, 2048);
      if (first.edits.lutCubeText) {
        try {
          proc.setCubeLut(
            parseCubeLut(first.edits.lutCubeText, first.edits.lutName || 'LUT'),
            true
          );
        } catch {
          // ignore malformed LUT
        }
      }
      proc.render(first.edits, { exif: first.exif, outputWidth: w, outputHeight: h });

      // Copy WebGL framebuffer into a persistent 2D canvas BEFORE releasing the WebGL context
      const snap2d = document.createElement('canvas');
      snap2d.width = glCanvas.width;
      snap2d.height = glCanvas.height;
      snap2d.getContext('2d')!.drawImage(glCanvas, 0, 0);
      proc.dispose();

      baseGlCanvasRef.current = snap2d;
      setBaseReadyVersion((v) => v + 1);
    };

    const fullSrcUrl =
      first.filePath && window.pelagicApi?.getPhotoUrl
        ? window.pelagicApi.getPhotoUrl(first.filePath)
        : first.objectUrl;

    // Fast path 1: Already decoded in fullPhotoCache (instant 0ms HD when opened from Single Edit!)
    const cachedFull = fullSrcUrl ? getCachedFullPhoto(fullSrcUrl) : null;
    if (cachedFull && cachedFull.complete && cachedFull.naturalWidth > 0) {
      renderBaseFromImg(cachedFull, true);
      return () => {
        cancelled = true;
      };
    }

    // Fast path 2: Instant thumbnail preview so the screen is NEVER blank while HD decodes
    const thumbUrl =
      (first.thumbnailUrl ? getCachedThumb(first.thumbnailUrl)?.blobUrl : null) ||
      first.thumbnailUrl;
    if (thumbUrl) {
      const thumbImg = new Image();
      thumbImg.crossOrigin = 'anonymous';
      thumbImg.onload = () => renderBaseFromImg(thumbImg, false);
      thumbImg.src = thumbUrl;
    }

    // Background upgrade to cached HD photo
    if (fullSrcUrl) {
      void loadFullPhoto(fullSrcUrl)
        .then((img) => renderBaseFromImg(img, true))
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [first]);

  // 2) Instant 2D recomposition when frame / watermark options change (zero WebGL recompile)
  useEffect(() => {
    const glCanvas = baseGlCanvasRef.current;
    const target = previewCanvasRef.current;
    if (!first || !glCanvas || !target) return;
    const composed = composeFinalExportCanvas(
      glCanvas,
      {
        ...currentOpts,
        resizeMode: 'original',
      },
      first
    );
    target.width = composed.width;
    target.height = composed.height;
    target.getContext('2d')!.drawImage(composed, 0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    baseReadyVersion,
    frameStyle,
    frameColor,
    frameExifStamp,
    watermarkEnabled,
    watermarkText,
    watermarkPosition,
    watermarkOpacity,
    watermarkSize,
  ]);

  const handleRun = async () => {
    setExporting(true);
    setProgress({ done: 0, total: photos.length });
    try {
      const completed = await onExportBatch(photos, currentOpts, (done, total) =>
        setProgress({ done, total })
      );
      if (completed) {
        onClose();
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#070b12] flex flex-col text-[12px]">
      {/* Top Bar (matches main app 40px top bar seamlessly) */}
      <div
        onMouseDown={(e) => {
          if (e.button !== 0 || !window.pelagicApi?.isNativeShell) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select')) return;
          window.pelagicApi.windowStartDrag?.();
        }}
        onDoubleClick={(e) => {
          if (!window.pelagicApi?.isNativeShell) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a, select')) return;
          window.pelagicApi.windowToggleMaximize?.();
        }}
        className="h-[40px] shrink-0 flex items-center justify-between px-3 bg-[#0d1219] border-b border-white/[0.06] select-none"
      >
        <div className="flex items-center gap-2.5">
          <span className="font-semibold text-white">{t('エクスポート', 'Export')}</span>
          {photos.length > 1 && (
            <span className="px-2 py-0.5 rounded bg-[#192436] text-[10.5px] text-slate-300 tabular-nums">
              {t(`${photos.length} 枚`, `${photos.length} photos`)}
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          className="w-7 h-7 flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#162030] cursor-pointer"
          aria-label={t('閉じる', 'Close')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Main 2-Pane Preview + Settings */}
      <div className="flex-1 flex min-h-0">
        {/* Left: Live Finish Preview */}
        <div className="flex-1 bg-[#070b12] flex flex-col items-center justify-center p-6 min-w-0 relative">
          <canvas
            ref={previewCanvasRef}
            className="max-w-full max-h-[calc(100vh-140px)] w-auto h-auto object-contain shadow-2xl shadow-black/80"
          />
          {photos.length > 1 && (
            <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
              <Layers className="w-3.5 h-3.5 text-slate-400" />
              <span>{t(`選択した ${photos.length} 枚を同じ設定で一括書き出しします`, `Batch export ${photos.length} selected photos with these settings`)}</span>
            </div>
          )}
        </div>

        {/* Right: Settings Inspector */}
        <aside className="w-[320px] shrink-0 bg-[#0d1219] border-l border-white/[0.06] flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* File Name & Format */}
            <div className="space-y-2">
              <label className="text-[11px] text-slate-400">
                {photos.length > 1 ? t('接頭辞ファイル名', 'Filename Prefix') : t('ファイル名', 'Filename')}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 rounded bg-[#070b12] border border-white/10 text-xs text-white outline-none focus:border-[#4b89dc]"
                />
                <span className="px-2 py-1.5 rounded bg-[#162030] text-[11px] text-slate-400 font-mono">
                  {ext}
                </span>
              </div>

              {window.pelagicApi?.pickExportFolderDialog && (
                <div className="pt-1 space-y-1">
                  <label className="text-[11px] text-slate-400 block">{t('書き出し先フォルダ', 'Destination Folder')}</label>
                  <div className="flex items-center gap-1.5">
                    <div
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-[#070b12] border border-white/10 text-[11px] text-slate-300 font-mono truncate"
                      title={exportDir || t('未設定', 'Not set')}
                    >
                      {exportDir || <span className="text-slate-500 font-sans">{t('未設定', 'Not set')}</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePickExportDir()}
                      className="px-2.5 py-1.5 rounded bg-[#1a2638] hover:bg-[#23334b] text-[11px] text-[#dbe6f4] shrink-0 cursor-pointer transition-colors"
                    >
                      {t('選択…', 'Browse…')}
                    </button>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-3 gap-1.5 pt-1">
                {(
                  [
                    { id: 'image/jpeg', label: 'JPEG' },
                    { id: 'image/png', label: 'PNG' },
                    { id: 'image/webp', label: 'WebP' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFormat(f.id)}
                    className={`py-1.5 rounded text-[11px] cursor-pointer ${
                      format === f.id
                        ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                        : 'bg-[#141c2a] text-slate-300 hover:bg-[#1c283d]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {format !== 'image/png' && (
                <div className="space-y-1 pt-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">{t('画質', 'Quality')}</span>
                    <span className="text-slate-200 tabular-nums">{quality}%</span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={100}
                    value={quality}
                    onChange={(e) => setQuality(parseInt(e.target.value, 10))}
                    className="pelagic-slider"
                  />
                </div>
              )}
            </div>

            {/* Resize (Original / Long edge / Short edge) */}
            <div className="space-y-2 pt-3 border-t border-white/[0.06]">
              <div className="text-[11px] text-slate-400">{t('サイズ指定', 'Resize')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'original', label: t('オリジナル', 'Original') },
                    { id: 'long', label: t('長辺指定', 'Long Edge') },
                    { id: 'short', label: t('短辺指定', 'Short Edge') },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setResizeMode(r.id)}
                    className={`py-1 rounded text-[10.5px] cursor-pointer ${
                      resizeMode === r.id
                        ? 'bg-[#1c283d] text-white ring-1 ring-white/25'
                        : 'bg-[#141c2a] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              {resizeMode !== 'original' && (
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={320}
                    max={8000}
                    step={10}
                    value={resizePx}
                    onChange={(e) => setResizePx(parseInt(e.target.value, 10) || 1920)}
                    className="flex-1 px-2.5 py-1 rounded bg-[#070b12] border border-white/10 text-xs text-white outline-none tabular-nums"
                  />
                  <span className="text-[11px] text-slate-400">px</span>
                </div>
              )}
            </div>

            {/* Frame / Border */}
            <div className="space-y-2 pt-3 border-t border-white/[0.06]">
              <div className="text-[11px] text-slate-400">{t('フレーム', 'Frame')}</div>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: 'none', label: 'なし' },
                    { id: 'thin', label: '細枠' },
                    { id: 'thick', label: '太枠' },
                    { id: 'polaroid', label: 'インスタント風' },
                  ] as const
                ).map((fr) => (
                  <button
                    key={fr.id}
                    onClick={() => setFrameStyle(fr.id)}
                    className={`py-1 rounded text-[10.5px] cursor-pointer ${
                      frameStyle === fr.id
                        ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                        : 'bg-[#141c2a] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tr(fr.label)}
                  </button>
                ))}
              </div>
              {frameStyle !== 'none' && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[10.5px] text-slate-400">{t('枠の色', 'Border Color')}</span>
                    {(
                      [
                        { hex: '#ffffff', label: t('白', 'White') },
                        { hex: '#f5f2eb', label: t('生成り', 'Cream') },
                        { hex: '#070b12', label: t('黒', 'Black') },
                      ] as const
                    ).map((c) => (
                      <button
                        key={c.hex}
                        onClick={() => setFrameColor(c.hex)}
                        className={`w-5 h-5 rounded-full cursor-pointer border ${
                          frameColor === c.hex
                            ? 'ring-2 ring-[#5b93d6] border-black'
                            : 'border-white/25'
                        }`}
                        style={{ backgroundColor: c.hex }}
                        title={c.label}
                      />
                    ))}
                  </div>
                  {frameStyle === 'polaroid' && (
                    <label className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer">
                      <span>{t('機材名・EXIF を枠に印字', 'Stamp camera & EXIF info')}</span>
                      <input
                        type="checkbox"
                        checked={frameExifStamp}
                        onChange={(e) => setFrameExifStamp(e.target.checked)}
                        className="accent-[#5b93d6] cursor-pointer"
                      />
                    </label>
                  )}
                </div>
              )}
            </div>

            {/* Watermark */}
            <div className="space-y-2 pt-3 border-t border-white/[0.06]">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-[11px] text-slate-300">{t('ウォーターマーク（透かし）', 'Watermark')}</span>
                <input
                  type="checkbox"
                  checked={watermarkEnabled}
                  onChange={(e) => setWatermarkEnabled(e.target.checked)}
                  className="accent-[#5b93d6] cursor-pointer"
                />
              </label>
              {watermarkEnabled && (
                <div className="space-y-2.5 pt-1">
                  <input
                    type="text"
                    value={watermarkText}
                    onChange={(e) => handleWatermarkTextChange(e.target.value)}
                    placeholder={t('透かしテキスト', 'Watermark text')}
                    className="w-full px-2.5 py-1.5 rounded bg-[#070b12] border border-white/10 text-xs text-white outline-none"
                  />
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { id: 'br', label: t('右下', 'Bottom Right') },
                        { id: 'bl', label: t('左下', 'Bottom Left') },
                        { id: 'tr', label: t('右上', 'Top Right') },
                        { id: 'center', label: t('中央', 'Center') },
                      ] as const
                    ).map((pos) => (
                      <button
                        key={pos.id}
                        onClick={() => setWatermarkPosition(pos.id)}
                        className={`py-1 rounded text-[10px] cursor-pointer ${
                          watermarkPosition === pos.id
                            ? 'bg-[#1c283d] text-white'
                            : 'bg-[#141c2a] text-slate-400'
                        }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10.5px] text-slate-400">
                      <span>{t('文字サイズ', 'Font Size')}</span>
                      <span>{watermarkSize}</span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={64}
                      value={watermarkSize}
                      onChange={(e) => setWatermarkSize(parseInt(e.target.value, 10))}
                      className="pelagic-slider"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10.5px] text-slate-400">
                      <span>{t('不透明度', 'Opacity')}</span>
                      <span>{watermarkOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min={3}
                      max={100}
                      value={watermarkOpacity}
                      onChange={(e) => setWatermarkOpacity(parseInt(e.target.value, 10))}
                      className="pelagic-slider"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Export Queue Action Footer */}
          <div className="p-4 border-t border-white/[0.06] bg-[#0d1219] space-y-2">
            {progress && (
              <div className="flex items-center justify-between text-[11px] text-[#7fb2ec]">
                <span className="flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {t('書き出し中', 'Exporting')}
                </span>
                <span className="tabular-nums">
                  {progress.done} / {progress.total}
                </span>
              </div>
            )}
            <button
              onClick={handleRun}
              disabled={exporting}
              className="w-full py-2 rounded bg-[#2f6fb5] hover:bg-[#3a7ec9] disabled:opacity-50 text-xs font-semibold text-[#f5f9ff] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {exporting
                ? t('書き出し中...', 'Exporting...')
                : t(`${photos.length} 枚をエクスポート`, `Export ${photos.length} ${photos.length === 1 ? 'Photo' : 'Photos'}`)}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};
