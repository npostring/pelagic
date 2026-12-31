// Official Lensfun real measured lens calibration database (https://lensfun.github.io/, CC-BY-SA 3.0)
// Combined with FUJIFILM RAF camera-embedded optical tables (0xf00b / 0xf00f / 0xf010).

import type { EditParams, ExifMetadata } from '../types/photo';
import rawLensfunData from './lensfunData.json';

export type LensMaker =
  | 'FUJIFILM'
  | 'Sony'
  | 'Canon'
  | 'Nikon'
  | 'SIGMA'
  | 'TAMRON'
  | 'OM / Panasonic'
  | 'Leica / Ricoh / 他';

interface RawLensfunEntry {
  id: string;
  m: LensMaker;
  n: string;
  mt: string;
  /** Distortion PTLens points: [focalMm, a, b, c] */
  d?: [number, number, number, number][];
  /** Vignetting PA points: [focalMm, apertureF, k1, k2, k3] */
  v?: [number, number, number, number, number][];
  /** Lateral CA points: [focalMm, vr-1, vb-1] */
  t?: [number, number, number][];
}

export interface LensProfile {
  id: string;
  maker: LensMaker;
  name: string;
  mount: string;
  dist: [number, number, number, number][];
  vig: [number, number, number, number, number][];
  tca: [number, number, number][];
  /** Precomputed normalized search keys */
  _norm: string;
  _compact: string;
  _tokens: string[];
  _makerKey: string;
  _isCompactCam: boolean;
}

export interface ResolvedLensUniforms {
  a: number;
  b: number;
  c: number;
  autoScale: number;
  k1: number;
  k2: number;
  k3: number;
  vigAmt: number;
  tcaR: number;
  tcaB: number;
  // Exact manufacturer-embedded spline tables (FUJIFILM RAF 0xf00b / 0xf00f / 0xf010)
  fujiDistN: number;
  fujiDistK: Float32Array;
  fujiDistV: Float32Array;
  fujiDistScale: number;
  fujiVigN: number;
  fujiVigK: Float32Array;
  fujiVigV: Float32Array;
  fujiVigAmt: number;
  fujiCaN: number;
  fujiCaK: Float32Array;
  fujiCaR: Float32Array;
  fujiCaB: Float32Array;
}

const ZERO_11 = new Float32Array(11);
const HUNDRED_11 = new Float32Array(11).fill(100);

export const IDENTITY_LENS_UNIFORMS: ResolvedLensUniforms = {
  a: 0,
  b: 0,
  c: 0,
  autoScale: 1,
  k1: 0,
  k2: 0,
  k3: 0,
  vigAmt: 0,
  tcaR: 0,
  tcaB: 0,
  fujiDistN: 0,
  fujiDistK: ZERO_11,
  fujiDistV: ZERO_11,
  fujiDistScale: 1,
  fujiVigN: 0,
  fujiVigK: ZERO_11,
  fujiVigV: HUNDRED_11,
  fujiVigAmt: 0,
  fujiCaN: 0,
  fujiCaK: ZERO_11,
  fujiCaR: ZERO_11,
  fujiCaB: ZERO_11,
};

export const LENS_MAKERS: LensMaker[] = [
  'FUJIFILM',
  'Sony',
  'Canon',
  'Nikon',
  'SIGMA',
  'TAMRON',
  'OM / Panasonic',
  'Leica / Ricoh / 他',
];

function normalizeLensStr(s: string): string {
  return s
    .toLowerCase()
    .replace(/f\s*\/\s*(\d)/g, 'f$1')
    .replace(/1\s*:\s*(\d)/g, 'f$1')
    .replace(/[()[\],_+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactLensStr(s: string): string {
  return normalizeLensStr(s).replace(/[\s/-]+/g, '');
}

function tokenizeLensStr(s: string): string[] {
  const norm = normalizeLensStr(s);
  return norm.split(/[\s]+/).filter((t) => t.length >= 2);
}

const RAW_LIST = rawLensfunData as unknown as RawLensfunEntry[];

export const LENS_PROFILES: LensProfile[] = RAW_LIST.map((e) => {
  const norm = normalizeLensStr(e.n);
  const makerKey = e.m.toLowerCase().split(' ')[0];
  return {
    id: e.id,
    maker: e.m,
    name: e.n,
    mount: e.mt,
    dist: e.d ?? [],
    vig: e.v ?? [],
    tca: e.t ?? [],
    _norm: norm,
    _compact: compactLensStr(e.n),
    _tokens: tokenizeLensStr(e.n),
    _makerKey: makerKey,
    _isCompactCam:
      e.mt.toLowerCase().includes('fixed') ||
      e.mt.toLowerCase().includes('compact') ||
      e.n.toLowerCase().includes('fixed lens') ||
      e.n.toLowerCase().includes('x100') ||
      e.n.toLowerCase().includes('gr ii') ||
      e.n.toLowerCase().includes('gr iii') ||
      e.n.toLowerCase().includes('leica q'),
  };
});

export const LENS_PROFILE_MAP: Record<string, LensProfile> = Object.fromEntries(
  LENS_PROFILES.map((p) => [p.id, p])
);

export function hasEmbeddedLensCorrection(exif?: ExifMetadata | null): boolean {
  const emb = exif?.embeddedLens;
  if (!emb) return false;
  return Boolean(
    (emb.distKnots && emb.distKnots.length >= 2 && emb.distVals && emb.distVals.length >= 2) ||
      (emb.vigKnots && emb.vigKnots.length >= 2 && emb.vigVals && emb.vigVals.length >= 2) ||
      (emb.caKnots && emb.caKnots.length >= 2 && emb.caR && emb.caB)
  );
}

export function parseFocalLengthMm(raw?: string): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function parseApertureF(raw?: string): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function extractFocalToken(norm: string): string | null {
  const zoom = norm.match(/(\d{1,3}(?:\.\d)?)\s*-\s*(\d{1,3}(?:\.\d)?)/);
  if (zoom) return `${zoom[1]}-${zoom[2]}`;
  const prime = norm.match(/(\d{1,3}(?:\.\d)?)\s*mm/);
  if (prime) return `${prime[1]}mm`;
  return null;
}

/**
 * Automatically matches an EXIF lensModel (or fixed-lens camera model) to the closest
 * official Lensfun measured calibration profile.
 */
export function matchLensProfile(exif?: ExifMetadata | null): LensProfile | null {
  if (!exif) return null;
  const rawLens = (exif.lensModel || '').trim();
  const rawCam = `${exif.make || ''} ${exif.model || ''}`.trim();
  if (!rawLens && !rawCam) return null;

  const normLens = normalizeLensStr(rawLens);
  const compLens = compactLensStr(rawLens);
  const normCam = normalizeLensStr(rawCam);
  const compCam = compactLensStr(rawCam);
  const compAll = compLens + compCam;
  const focalTok = extractFocalToken(normLens);
  const lensTokens = new Set(tokenizeLensStr(rawLens));

  let best: { profile: LensProfile; score: number } | null = null;

  for (const prof of LENS_PROFILES) {
    let score = 0;

    // 1. Exact compact match (e.g. "XF35mmF1.4 R" === "XF 35mm f/1.4 R")
    if (compLens && prof._compact === compLens) {
      score = 1000;
    } else if (compLens && compLens.length >= 6 && prof._compact.length >= 6) {
      // 2. Substring match (handles extra prefixes like "FUJINON" / "NIKKOR" / "LUMIX")
      if (compLens.includes(prof._compact)) {
        score = 600 + prof._compact.length * 4 - Math.abs(compLens.length - prof._compact.length);
      } else if (prof._compact.includes(compLens)) {
        score = 550 + compLens.length * 4 - Math.abs(prof._compact.length - compLens.length);
      }
    }

    // 3. Fixed-lens compact camera match (X100V, X100VI, GR III, Leica Q, etc.)
    if (score === 0 && prof._isCompactCam && compCam) {
      if (compCam.includes(prof._compact) || prof._compact.includes(compCam)) {
        score = 520 + Math.min(compCam.length, prof._compact.length) * 3;
      }
    }

    // 4. Token + focal length match (handles minor naming variations like "OIS WR" vs "LM OIS WR")
    if (score === 0 && focalTok && normLens) {
      const profFocal = extractFocalToken(prof._norm);
      if (profFocal === focalTok) {
        let overlap = 0;
        for (const tok of prof._tokens) {
          if (lensTokens.has(tok)) overlap++;
        }
        if (overlap >= 2) {
          score = 200 + overlap * 40 - Math.abs(prof._tokens.length - lensTokens.size) * 8;
        }
      }
    }

    if (score <= 0) continue;

    // Bonus when camera make or lens string matches profile maker
    const makerMatch =
      compAll.includes(prof._makerKey) ||
      (prof.maker === 'OM / Panasonic' &&
        (compAll.includes('olympus') || compAll.includes('omdigital') || compAll.includes('panasonic') || compAll.includes('lumix'))) ||
      (prof.maker === 'Leica / Ricoh / 他' &&
        (compAll.includes('leica') || compAll.includes('ricoh') || compAll.includes('pentax') || compAll.includes('zeiss') || compAll.includes('samyang')));
    if (makerMatch) score += 60;

    // Slight preference for entries that include both distortion + vignetting
    if (prof.dist.length > 0) score += 5;
    if (prof.vig.length > 0) score += 5;

    if (!best || score > best.score) {
      best = { profile: prof, score };
    }
  }

  return best && best.score >= 220 ? best.profile : null;
}

function interpDist(
  pts: [number, number, number, number][],
  fl: number | null
): { a: number; b: number; c: number } {
  if (pts.length === 0) return { a: 0, b: 0, c: 0 };
  if (pts.length === 1 || fl === null || fl <= pts[0][0]) {
    return { a: pts[0][1], b: pts[0][2], c: pts[0][3] };
  }
  const last = pts[pts.length - 1];
  if (fl >= last[0]) {
    return { a: last[1], b: last[2], c: last[3] };
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    if (fl >= p0[0] && fl <= p1[0]) {
      const t = (fl - p0[0]) / Math.max(1e-4, p1[0] - p0[0]);
      return {
        a: p0[1] + (p1[1] - p0[1]) * t,
        b: p0[2] + (p1[2] - p0[2]) * t,
        c: p0[3] + (p1[3] - p0[3]) * t,
      };
    }
  }
  return { a: pts[0][1], b: pts[0][2], c: pts[0][3] };
}

function interpTca(
  pts: [number, number, number][],
  fl: number | null
): { tcaR: number; tcaB: number } {
  if (pts.length === 0) return { tcaR: 0, tcaB: 0 };
  if (pts.length === 1 || fl === null || fl <= pts[0][0]) {
    return { tcaR: pts[0][1], tcaB: pts[0][2] };
  }
  const last = pts[pts.length - 1];
  if (fl >= last[0]) {
    return { tcaR: last[1], tcaB: last[2] };
  }
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    if (fl >= p0[0] && fl <= p1[0]) {
      const t = (fl - p0[0]) / Math.max(1e-4, p1[0] - p0[0]);
      return {
        tcaR: p0[1] + (p1[1] - p0[1]) * t,
        tcaB: p0[2] + (p1[2] - p0[2]) * t,
      };
    }
  }
  return { tcaR: pts[0][1], tcaB: pts[0][2] };
}

function interpVigAtAperture(
  rows: [number, number, number, number, number][],
  ap: number | null
): { k1: number; k2: number; k3: number } {
  if (rows.length === 0) return { k1: 0, k2: 0, k3: 0 };
  // rows are sorted by aperture ascending
  if (rows.length === 1 || ap === null || ap <= rows[0][1]) {
    return { k1: rows[0][2], k2: rows[0][3], k3: rows[0][4] };
  }
  const last = rows[rows.length - 1];
  if (ap >= last[1]) {
    return { k1: last[2], k2: last[3], k3: last[4] };
  }
  for (let i = 0; i < rows.length - 1; i++) {
    const r0 = rows[i];
    const r1 = rows[i + 1];
    if (ap >= r0[1] && ap <= r1[1]) {
      const t = (ap - r0[1]) / Math.max(1e-4, r1[1] - r0[1]);
      return {
        k1: r0[2] + (r1[2] - r0[2]) * t,
        k2: r0[3] + (r1[3] - r0[3]) * t,
        k3: r0[4] + (r1[4] - r0[4]) * t,
      };
    }
  }
  return { k1: rows[0][2], k2: rows[0][3], k3: rows[0][4] };
}

function interpVig(
  pts: [number, number, number, number, number][],
  fl: number | null,
  ap: number | null
): { k1: number; k2: number; k3: number } {
  if (pts.length === 0) return { k1: 0, k2: 0, k3: 0 };

  // Group by focal length
  const byFl = new Map<number, [number, number, number, number, number][]>();
  for (const row of pts) {
    let arr = byFl.get(row[0]);
    if (!arr) {
      arr = [];
      byFl.set(row[0], arr);
    }
    arr.push(row);
  }
  const fls = Array.from(byFl.keys()).sort((a, b) => a - b);
  for (const arr of byFl.values()) arr.sort((a, b) => a[1] - b[1]);

  if (fls.length === 1 || fl === null || fl <= fls[0]) {
    return interpVigAtAperture(byFl.get(fls[0])!, ap);
  }
  const lastFl = fls[fls.length - 1];
  if (fl >= lastFl) {
    return interpVigAtAperture(byFl.get(lastFl)!, ap);
  }
  for (let i = 0; i < fls.length - 1; i++) {
    if (fl >= fls[i] && fl <= fls[i + 1]) {
      const t = (fl - fls[i]) / Math.max(1e-4, fls[i + 1] - fls[i]);
      const v0 = interpVigAtAperture(byFl.get(fls[i])!, ap);
      const v1 = interpVigAtAperture(byFl.get(fls[i + 1])!, ap);
      return {
        k1: v0.k1 + (v1.k1 - v0.k1) * t,
        k2: v0.k2 + (v1.k2 - v0.k2) * t,
        k3: v0.k3 + (v1.k3 - v0.k3) * t,
      };
    }
  }
  return interpVigAtAperture(byFl.get(fls[0])!, ap);
}

/**
 * Resolves the active lens profile and computes exact WebGL shader uniforms.
 * Priority 1: Official Lensfun measured calibration database (guarantees 'auto' == manual selection).
 * Priority 2: FUJIFILM RAF camera-embedded optical tables fallback when a lens is not in Lensfun.
 */
export function resolveLensProfileUniforms(
  edits: EditParams,
  exif?: ExifMetadata | null
): ResolvedLensUniforms {
  if (!edits.lensProfileEnabled) return IDENTITY_LENS_UNIFORMS;

  const profId = edits.lensProfileId || 'auto';
  const distAmt = Math.max(0, Math.min(1.5, (edits.lensProfileDistortion ?? 100) / 100));
  const vigAmt = Math.max(0, Math.min(1.5, (edits.lensProfileVignette ?? 100) / 100));
  const caAmt = Math.max(0, Math.min(1.5, (edits.lensProfileCA ?? 100) / 100));

  // Priority 1: Official Lensfun measured database (exact 1.0x calibrated PTLens + PA vignetting + TCA)
  const profile =
    profId === 'auto' ? matchLensProfile(exif) : (LENS_PROFILE_MAP[profId] ?? null);
  if (profile) {
    const fl = parseFocalLengthMm(exif?.focalLength);
    const ap = parseApertureF(exif?.aperture);

    const dist = interpDist(profile.dist, fl);
    const a = dist.a * distAmt;
    const b = dist.b * distAmt;
    const c = dist.c * distAmt;
    const d = 1 - (a + b + c);

    // Inscribed auto-zoom so corrected corners stay cleanly within the source frame
    const evalR = (r: number) => r * (a * r * r * r + b * r * r + c * r + d);
    const edgeRatio = evalR(1.0) / 1.0;
    const cornerRatio = evalR(1.80278) / 1.80278;
    const maxRatio = Math.max(1.0, edgeRatio, cornerRatio);
    const autoScale = 1.0 / maxRatio;

    const vig = interpVig(profile.vig, fl, ap);
    const tca = interpTca(profile.tca, fl);

    return {
      ...IDENTITY_LENS_UNIFORMS,
      a,
      b,
      c,
      autoScale,
      k1: vig.k1,
      k2: vig.k2,
      k3: vig.k3,
      vigAmt,
      tcaR: tca.tcaR * caAmt,
      tcaB: tca.tcaB * caAmt,
    };
  }

  // Priority 2: Fallback to FUJIFILM RAF embedded optical tables for brand-new lenses not yet in Lensfun
  if (profId === 'auto' && hasEmbeddedLensCorrection(exif)) {
    const emb = exif!.embeddedLens!;
    const fujiDistK = new Float32Array(11);
    const fujiDistV = new Float32Array(11);
    let fujiDistN = 0;
    let maxDistPct = 0;
    if (emb.distKnots && emb.distVals && emb.distKnots.length >= 2) {
      fujiDistN = Math.min(11, emb.distKnots.length, emb.distVals.length);
      for (let i = 0; i < fujiDistN; i++) {
        fujiDistK[i] = emb.distKnots[i];
        const v = emb.distVals[i] * distAmt;
        fujiDistV[i] = v;
        if (v > maxDistPct) maxDistPct = v;
      }
    }
    const fujiDistScale = maxDistPct > 0.01 ? 1.0 / (1.0 + maxDistPct * 0.01) : 1.0;

    const fujiVigK = new Float32Array(11);
    const fujiVigV = new Float32Array(11).fill(100);
    let fujiVigN = 0;
    if (emb.vigKnots && emb.vigVals && emb.vigKnots.length >= 2) {
      fujiVigN = Math.min(11, emb.vigKnots.length, emb.vigVals.length);
      for (let i = 0; i < fujiVigN; i++) {
        fujiVigK[i] = emb.vigKnots[i];
        fujiVigV[i] = emb.vigVals[i];
      }
    }

    const fujiCaK = new Float32Array(11);
    const fujiCaR = new Float32Array(11);
    const fujiCaB = new Float32Array(11);
    let fujiCaN = 0;
    if (emb.caKnots && emb.caR && emb.caB && emb.caKnots.length >= 2) {
      fujiCaN = Math.min(11, emb.caKnots.length, emb.caR.length, emb.caB.length);
      for (let i = 0; i < fujiCaN; i++) {
        fujiCaK[i] = emb.caKnots[i];
        fujiCaR[i] = emb.caR[i] * caAmt;
        fujiCaB[i] = emb.caB[i] * caAmt;
      }
    }

    return {
      ...IDENTITY_LENS_UNIFORMS,
      fujiDistN,
      fujiDistK,
      fujiDistV,
      fujiDistScale,
      fujiVigN,
      fujiVigK,
      fujiVigV,
      fujiVigAmt: vigAmt,
      fujiCaN,
      fujiCaK,
      fujiCaR,
      fujiCaB,
    };
  }

  return IDENTITY_LENS_UNIFORMS;
}
