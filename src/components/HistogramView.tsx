import React, { useEffect, useState } from 'react';
import {
  getCachedLocationName,
  normalizeLocationName,
  requestLocationName,
  subscribeGeoUpdates,
} from '../core/geocoder';
import { useI18n } from '../core/i18n';
import type { HistogramData } from '../engine/WebGLProcessor';
import type { ExifMetadata } from '../types/photo';

interface HistogramViewProps {
  histogram: HistogramData;
  exif?: ExifMetadata | null;
  fileName?: string | null;
}

function buildPath(values: number[], width: number, height: number): string {
  if (!values.length) return '';
  const step = width / (values.length - 1);
  let d = `M 0 ${height}`;
  values.forEach((v, i) => {
    const x = i * step;
    const y = height - Math.max(0, Math.min(1, v)) * (height - 4);
    d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  d += ` L ${width} ${height} Z`;
  return d;
}

export const HistogramView: React.FC<HistogramViewProps> = ({
  histogram,
  exif,
  fileName,
}) => {
  const { t, lang } = useI18n();
  const [, setGeoTick] = useState(0);
  useEffect(() => subscribeGeoUpdates(() => setGeoTick((v) => v + 1)), []);
  useEffect(() => {
    if (
      exif &&
      typeof exif.gpsLat === 'number' &&
      typeof exif.gpsLon === 'number' &&
      (exif.gpsLat !== 0 || exif.gpsLon !== 0)
    ) {
      requestLocationName(exif.gpsLat, exif.gpsLon);
    }
  }, [exif?.gpsLat, exif?.gpsLon, lang]);
  const w = 240;
  const h = 68;

  const cameraLabel = (() => {
    if (!exif) return undefined;
    const mk = exif.make?.trim();
    const md = exif.model?.trim();
    if (mk && md) {
      return md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`;
    }
    return md || mk || undefined;
  })();

  const formattedDateTime = (() => {
    const raw = exif?.dateTime?.trim();
    if (!raw) return undefined;
    const m = raw.match(/^(\d{4})[:/\-](\d{2})[:/\-](\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?/);
    if (m) {
      return m[4] ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : `${m[1]}-${m[2]}-${m[3]}`;
    }
    return raw;
  })();

  const formatLabel = (() => {
    if (!exif && !fileName) return undefined;
    const ext = fileName?.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    if (ext === 'raf') return 'RAF (RAW)';
    if (ext === 'dng') return 'DNG (RAW)';
    if (ext === 'cr2' || ext === 'cr3' || ext === 'nef' || ext === 'arw' || ext === 'orf' || ext === 'rw2') {
      return `${ext.toUpperCase()} (RAW)`;
    }
    if (ext === 'jpg' || ext === 'jpeg') return 'JPEG';
    if (ext === 'png') return 'PNG';
    if (ext === 'webp') return 'WebP';
    if (ext === 'heic' || ext === 'heif') return 'HEIC';
    if (ext === 'tif' || ext === 'tiff') return 'TIFF';
    if (ext) return ext.toUpperCase();
    return exif?.isRaw ? 'RAW' : undefined;
  })();

  const locationLabel = (() => {
    if (!exif) return undefined;
    const cachedForLang = getCachedLocationName(exif.gpsLat, exif.gpsLon, lang);
    if (cachedForLang) return cachedForLang;
    if (lang === 'ja' && exif.locationName) {
      return normalizeLocationName(exif.locationName, exif.gpsLat, exif.gpsLon) || exif.locationName;
    }
    if (
      typeof exif.gpsLat === 'number' &&
      typeof exif.gpsLon === 'number' &&
      (exif.gpsLat !== 0 || exif.gpsLon !== 0)
    ) {
      return `${exif.gpsLat.toFixed(4)}, ${exif.gpsLon.toFixed(4)}`;
    }
    return exif.locationName || undefined;
  })();

  const rows: Array<[string, string | undefined]> = [
    [t('ファイル名', 'Filename'), fileName || undefined],
    [t('カメラ', 'Camera'), cameraLabel],
    [t('レンズ', 'Lens'), exif?.lensModel],
    [t('焦点距離', 'Focal Length'), exif?.focalLength],
    [t('絞り', 'Aperture'), exif?.aperture?.replace(/^f\//i, 'ƒ/')],
    [t('シャッター速度', 'Shutter'), exif?.shutterSpeed],
    ['ISO', exif?.iso ? String(exif.iso) : undefined],
    [t('解像度', 'Resolution'), exif?.width && exif?.height ? `${exif.width} × ${exif.height}` : undefined],
    [t('撮影日時', 'Captured'), formattedDateTime],
    [t('撮影場所', 'Location'), locationLabel],
    [t('形式', 'Format'), formatLabel],
    [t('撮影プロファイル', 'Camera Profile'), exif?.filmSimulationTag],
  ];

  return (
    <div className="space-y-4 text-[11px]">
      <div className="text-[11.5px] font-medium text-slate-200">{t('情報', 'Info')}</div>

      {/* Borderless Histogram (fixed height even when unselected) */}
      <div className="h-[68px] border-b border-white/[0.08]">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-full" preserveAspectRatio="none">
          <path d={buildPath(histogram.luma, w, h)} fill="rgba(200, 205, 215, 0.22)" />
          <path d={buildPath(histogram.r, w, h)} fill="rgba(239, 68, 68, 0.34)" />
          <path d={buildPath(histogram.g, w, h)} fill="rgba(34, 197, 94, 0.32)" />
          <path d={buildPath(histogram.b, w, h)} fill="rgba(59, 130, 246, 0.36)" />
        </svg>
      </div>

      {/* Stable-height EXIF Table (fixed rows with '-' when unselected so sidebar layout never shifts) */}
      <div className="space-y-1.5">
        {rows.map(([label, val]) => (
          <div key={label} className="flex items-center justify-between gap-3 h-[17px]">
            <span className="text-slate-500 shrink-0">{label}</span>
            <span
              className={`text-right truncate ${val ? 'text-slate-200' : 'text-slate-600'}`}
              title={val || undefined}
            >
              {val || '-'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};
