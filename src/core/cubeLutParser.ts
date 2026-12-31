export interface ParsedCubeLut {
  title: string;
  size: number;
  /** Packed as a 2D RGBA Uint8Array strip of width (size * size) x height (size) */
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * Parses an industry-standard .cube 3D LUT file into a 2D RGBA texture
 * suitable for WebGL2 trilinear lookup.
 */
export function parseCubeLut(text: string, fallbackTitle = 'Custom LUT'): ParsedCubeLut {
  const lines = text.split(/\r?\n/);
  let title = fallbackTitle;
  let size = 0;
  const triples: number[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/);
      if (m) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      size = parseInt(line.split(/\s+/)[1], 10);
      continue;
    }
    if (
      line.startsWith('DOMAIN_MIN') ||
      line.startsWith('DOMAIN_MAX') ||
      line.startsWith('LUT_1D_SIZE')
    ) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        triples.push(r, g, b);
      }
    }
  }

  if (size < 2 || triples.length < size * size * size * 3) {
    throw new Error('有効な 3D .cube LUT ファイルではありません');
  }

  // Pack 3D LUT (R fastest, then G, then B) into 2D texture: x = b * size + r, y = g
  const width = size * size;
  const height = size;
  const data = new Uint8Array(width * height * 4);

  let idx = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const rr = Math.max(0, Math.min(255, Math.round(triples[idx++] * 255)));
        const gg = Math.max(0, Math.min(255, Math.round(triples[idx++] * 255)));
        const bb = Math.max(0, Math.min(255, Math.round(triples[idx++] * 255)));
        const px = (g * width + (b * size + r)) * 4;
        data[px + 0] = rr;
        data[px + 1] = gg;
        data[px + 2] = bb;
        data[px + 3] = 255;
      }
    }
  }

  return { title, size, width, height, data };
}

/**
 * Generates an identity 16x16x16 3D LUT texture as a safe default when no LUT is loaded.
 */
export function createIdentityLut(): ParsedCubeLut {
  const size = 16;
  const width = size * size;
  const height = size;
  const data = new Uint8Array(width * height * 4);
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const px = (g * width + (b * size + r)) * 4;
        data[px + 0] = Math.round((r / (size - 1)) * 255);
        data[px + 1] = Math.round((g / (size - 1)) * 255);
        data[px + 2] = Math.round((b / (size - 1)) * 255);
        data[px + 3] = 255;
      }
    }
  }
  return { title: 'Identity', size, width, height, data };
}
