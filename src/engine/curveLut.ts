import type { CurvePoint, ToneCurves } from '../types/photo';

/**
 * Evaluate a monotone cubic spline (Fritsch-Carlson) for smooth tone curves.
 */
function sampleCurve(points: CurvePoint[]): Uint8Array {
  const out = new Uint8Array(256);
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (sorted.length < 2) {
    for (let i = 0; i < 256; i++) out[i] = i;
    return out;
  }

  const n = sorted.length;
  const xs = sorted.map((p) => p.x);
  const ys = sorted.map((p) => p.y);

  const deltas: number[] = [];
  const ms: number[] = new Array(n).fill(0);

  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(1e-5, xs[i + 1] - xs[i]);
    deltas.push((ys[i + 1] - ys[i]) / dx);
  }

  ms[0] = deltas[0];
  ms[n - 1] = deltas[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (deltas[i - 1] * deltas[i] <= 0) {
      ms[i] = 0;
    } else {
      ms[i] = (deltas[i - 1] + deltas[i]) * 0.5;
    }
  }

  // Enforce monotonicity
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(deltas[i]) < 1e-6) {
      ms[i] = 0;
      ms[i + 1] = 0;
    } else {
      const a = ms[i] / deltas[i];
      const b = ms[i + 1] / deltas[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        ms[i] = t * a * deltas[i];
        ms[i + 1] = t * b * deltas[i];
      }
    }
  }

  for (let idx = 0; idx < 256; idx++) {
    const x = idx / 255;
    let y: number;
    if (x <= xs[0]) {
      y = ys[0];
    } else if (x >= xs[n - 1]) {
      y = ys[n - 1];
    } else {
      let seg = 0;
      while (seg < n - 2 && x > xs[seg + 1]) seg++;
      const h = Math.max(1e-5, xs[seg + 1] - xs[seg]);
      const t = (x - xs[seg]) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      y = h00 * ys[seg] + h10 * h * ms[seg] + h01 * ys[seg + 1] + h11 * h * ms[seg + 1];
    }
    out[idx] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }

  return out;
}

/**
 * Packs RGB master + R, G, B individual curves into a 256x1 RGBA Uint8Array texture.
 * Channel mapping: R=redCurve, G=greenCurve, B=blueCurve, A=rgbMasterCurve.
 */
export function buildCurvesLutTextureData(curves: ToneCurves): Uint8Array {
  const rgb = sampleCurve(curves.rgb);
  const r = sampleCurve(curves.red);
  const g = sampleCurve(curves.green);
  const b = sampleCurve(curves.blue);

  const data = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    data[i * 4 + 0] = r[i];
    data[i * 4 + 1] = g[i];
    data[i * 4 + 2] = b[i];
    data[i * 4 + 3] = rgb[i];
  }
  return data;
}
