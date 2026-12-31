// Copy photos (either live WebGL-edited canvas or full-resolution photo with edits) to the OS clipboard as PNG.
// Uses Promise<Blob> inside ClipboardItem so Chromium/WebView2 preserves user activation even while fetching HD images.

import { WebGLProcessor } from '../engine/WebGLProcessor';
import type { PhotoItem } from '../types/photo';
import { parseCubeLut } from './cubeLutParser';
import { getCachedFullPhoto, loadFullPhoto } from './fullPhotoCache';
import { hasNonDefaultEdits } from './storage';
import { getCachedThumb } from './thumbCache';

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG変換に失敗しました'));
    }, 'image/png');
  });
}

function loadImageElement(srcUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
    img.src = srcUrl;
  });
}

function imageToPngBlob(img: HTMLImageElement): Promise<Blob> {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (w <= 0 || h <= 0) throw new Error('画像サイズが不正です');
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas初期化に失敗しました');
  ctx.drawImage(img, 0, 0, w, h);
  return canvasToPngBlob(canvas);
}

function renderEditedImageToPngBlob(img: HTMLImageElement, photo: PhotoItem): Promise<Blob> {
  const glCanvas = document.createElement('canvas');
  const proc = new WebGLProcessor(glCanvas);
  try {
    proc.setImage(img);
    if (photo.edits.lutCubeText) {
      try {
        proc.setCubeLut(
          parseCubeLut(photo.edits.lutCubeText, photo.edits.lutName || 'LUT'),
          true
        );
      } catch {
        // ignore malformed LUT
      }
    }
    const cr = photo.edits.cropRect || { x: 0, y: 0, w: 1, h: 1 };
    const rot90 = photo.edits.rotate90 ?? 0;
    const baseW = rot90 === 90 || rot90 === 270 ? img.naturalHeight : img.naturalWidth;
    const baseH = rot90 === 90 || rot90 === 270 ? img.naturalWidth : img.naturalHeight;
    const outW = Math.max(1, Math.round(baseW * Math.max(0.05, cr.w)));
    const outH = Math.max(1, Math.round(baseH * Math.max(0.05, cr.h)));
    proc.render(photo.edits, { exif: photo.exif, outputWidth: outW, outputHeight: outH });
    return canvasToPngBlob(glCanvas).finally(() => proc.dispose());
  } catch (err) {
    proc.dispose();
    throw err;
  }
}

export async function copyCanvasToClipboard(canvas: HTMLCanvasElement): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new Error('クリップボードAPIが利用できません');
  }
  const blobPromise = canvasToPngBlob(canvas);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
}

export async function copyPhotoToClipboard(photo: PhotoItem): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new Error('クリップボードAPIが利用できません');
  }
  const blobPromise = (async (): Promise<Blob> => {
    let img: HTMLImageElement | null = null;
    if (photo.filePath && window.pelagicApi?.supportsBinaryMedia && window.pelagicApi.getPhotoUrl) {
      const fullUrl = window.pelagicApi.getPhotoUrl(photo.filePath);
      img = getCachedFullPhoto(fullUrl) ?? (await loadFullPhoto(fullUrl).catch(() => null));
    }
    if (!img) {
      const fallbackUrl =
        (photo.thumbnailUrl ? getCachedThumb(photo.thumbnailUrl)?.blobUrl : null) ||
        photo.objectUrl ||
        photo.thumbnailUrl;
      if (!fallbackUrl) throw new Error('コピー対象の画像が見つかりません');
      img = await loadImageElement(fallbackUrl);
    }
    if (hasNonDefaultEdits(photo.edits)) {
      return renderEditedImageToPngBlob(img, photo);
    }
    return imageToPngBlob(img);
  })();

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
}
