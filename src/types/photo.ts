export type FilmSimulationId =
  | 'none'
  | 'standard'
  | 'vivid_chrome'
  | 'deep_chrome'
  | 'soft_chrome'
  | 'editorial_chrome'
  | 'true_color'
  | 'portrait_high'
  | 'portrait_soft'
  | 'vintage_neg'
  | 'amber_neg'
  | 'cinema_250d'
  | 'silver_bleach'
  | 'fine_bw'
  | 'fine_bw_ye'
  | 'fine_bw_r'
  | 'fine_bw_g'
  | 'bw'
  | 'bw_ye'
  | 'bw_r'
  | 'bw_g'
  | 'sepia';

export interface HSLChannel {
  hue: number;        // -100 to 100
  saturation: number; // -100 to 100
  luminance: number;  // -100 to 100
}

export type HSLColorKey =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

export interface CurvePoint {
  x: number; // 0 to 1
  y: number; // 0 to 1
}

export interface ToneCurves {
  rgb: CurvePoint[];
  red: CurvePoint[];
  green: CurvePoint[];
  blue: CurvePoint[];
}

export type MaskType = 'linear' | 'radial' | 'luminosity' | 'brush';
export type MaskBlendOp = 'add' | 'subtract';

export interface EditMask {
  id: string;
  name: string;
  type: MaskType;
  enabled: boolean;
  inverted: boolean;
  blendOp: MaskBlendOp;
  opacity: number; // 0 to 100
  // Linear gradient params (normalized 0..1)
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  // Radial gradient params
  centerX: number;
  centerY: number;
  radiusX: number;
  radiusY: number;
  feather: number; // 0 to 100
  // Luminosity range params
  lumaMin: number; // 0 to 100
  lumaMax: number; // 0 to 100
  // Local adjustments applied through this mask
  exposure: number;    // -2 to 2
  contrast: number;    // -100 to 100
  saturation: number;  // -100 to 100
  temperature: number; // -100 to 100
  clarity: number;     // -100 to 100
}

export interface EditParams {
  // Film Profiles
  filmSimulation: FilmSimulationId;
  filmStrength: number;          // 0 to 100
  dynamicRange?: number;         // 100 to 400 (DR100 / DR200 / DR400)
  grainEffect: number;           // 0 to 100 (Grain Effect)
  grainSize: number;             // 0 to 100 (Small to Large)
  colorChromeEffect: number;     // 0 to 100 (color depth)
  colorChromeBlue: number;       // 0 to 100 (blue depth)
  wbShiftR: number;              // -9 to +9 (WB Shift R)
  wbShiftB: number;              // -9 to +9 (WB Shift B)
  monoWc?: number;               // -18 to +18 (Monochrome Color WC: Cool to Warm)
  monoMg?: number;               // -18 to +18 (Monochrome Color MG: Green to Magenta)

  // Develop RAW (Basic Adjustments)
  exposure: number;              // -5 to 5 (EV)
  contrast: number;              // -100 to 100
  highlights: number;            // -100 to 100
  shadows: number;               // -100 to 100
  whites: number;                // -100 to 100
  blacks: number;                // -100 to 100
  temperature: number;           // -100 to 100
  tint: number;                  // -100 to 100
  vibrance: number;              // -100 to 100
  saturation: number;            // -100 to 100

  // Creative AI Tools & Light Depth
  accentAI: number;              // 0 to 100 (Enhance AI - Accent)
  skyEnhancerAI: number;         // 0 to 100 (Enhance AI - Sky)
  structureAI: number;           // -100 to 100 (Structure AI)
  structureBoost: number;        // 0 to 100
  atmosphereAmount: number;      // 0 to 100 (Atmosphere 2.0 Fog/Haze)
  atmosphereDepth: number;       // 0 to 100
  atmosphereLightness: number;   // 0 to 100
  bokehAmount: number;           // 0 to 100 (Universal Bokeh AI)
  bokehFocusX: number;           // 0 to 1
  bokehFocusY: number;           // 0 to 1
  bokehFocusRadius: number;      // 0.05 to 0.8
  bokehShape: 'circle' | 'hexagon' | 'ring' | 'star';
  relightNear: number;           // -100 to 100 (Light Depth Near Brightness)
  relightFar: number;            // -100 to 100 (Light Depth Far Brightness)
  relightDepth: number;          // 0 to 100 (Light Depth Split)
  relightWarmthNear: number;     // -100 to 100 (Light Depth Warmth Near)
  relightWarmthFar: number;      // -100 to 100 (Light Depth Warmth Far)
  relightLightX: number;         // 0 to 1 (Light Depth 3D light source X)
  relightLightY: number;         // 0 to 1 (Light Depth 3D light source Y)
  relightSpotStrength: number;   // 0 to 100 (Light Depth 3D spotlight intensity)

  // Tier 1: Essentials & Creative Tools
  supercontrastHighlights: number; // 0 to 100
  supercontrastMidtones: number;   // 0 to 100
  supercontrastShadows: number;    // 0 to 100
  detailsSmall: number;            // -100 to 100
  detailsMedium: number;           // -100 to 100
  detailsLarge: number;            // -100 to 100
  lensProfileEnabled?: boolean;    // Lens profile optical correction ON/OFF
  lensProfileId?: string;          // 'auto' or specific LensProfile.id
  lensProfileDistortion?: number;  // 0 to 100 (%)
  lensProfileVignette?: number;    // 0 to 100 (%)
  lensProfileCA?: number;          // 0 to 100 (%)
  lensDistortion: number;          // -100 to 100 (Barrel/Pincushion correction)
  lensChromaticAberration: number; // 0 to 100 (Chromatic aberration reduction)
  sunraysAmount: number;           // 0 to 100
  sunraysX: number;                // 0 to 1
  sunraysY: number;                // 0 to 1
  sunraysWarmth: number;           // 0 to 100
  dramaticAmount: number;          // 0 to 100
  matteAmount: number;             // 0 to 100
  glowAmount: number;              // 0 to 100 (Orton / Neon & Glow)
  toningHighlightHue: number;      // 0 to 360
  toningHighlightSat: number;      // 0 to 100
  toningShadowHue: number;         // 0 to 360
  toningShadowSat: number;         // 0 to 100
  lutName: string | null;          // Mood (.cube 3D LUT)
  lutCubeText?: string | null;     // Persisted .cube LUT source per photo
  lutAmount: number;               // 0 to 100

  // Tier 1: Overlay Layer / Sky Replacement
  overlayName: string | null;
  overlayDataUrl: string | null;
  overlayBlendMode: 'normal' | 'multiply' | 'screen' | 'overlay' | 'softlight';
  overlayOpacity: number;          // 0 to 100

  // Extended Tools (Landscape / Creative / Portrait / Professional)
  dehaze: number;                  // 0 to 100 (Dehaze)
  goldenHour: number;              // 0 to 100 (Golden Hour)
  foliageEnhancer: number;         // 0 to 100 (Foliage Enhancer)
  foliageHue: number;              // -100 to 100 (Foliage Hue)
  waterEnhancer: number;           // 0 to 100 (Water Enhancer)
  waterDepth: number;              // 0 to 100
  twilightAmount: number;          // 0 to 100 (Twilight Enhancer)
  twilightTint: number;            // -100 to 100 (Blue to Magenta)
  magicLightAmount: number;        // 0 to 100 (Magic Light)
  magicLightSize: number;          // 0 to 100
  mysticalAmount: number;          // 0 to 100 (Mystical)
  blurAmount: number;              // 0 to 100 (Blur)
  blurTiltShift: number;           // 0 to 100 (Tilt-Shift)
  highKeyAmount: number;           // 0 to 100 (High Key)
  skinSmooth: number;              // 0 to 100 (Skin Smooth)
  skinShineRemoval: number;        // 0 to 100 (Shine Removal)
  studioLightAmount: number;       // 0 to 100 (Studio Light)
  studioLightX: number;            // 0 to 1
  studioLightY: number;            // 0 to 1
  harmonyBrilliance: number;       // 0 to 100 (Color Harmony: Brilliance)
  harmonyWarmth: number;           // -100 to 100 (Color Harmony: Warmth)
  harmonyColorContrast: number;    // 0 to 100 (Color Harmony: Color Contrast)
  dodgeAmount: number;             // 0 to 100 (Dodge)
  burnAmount: number;              // 0 to 100 (Burn)

  // Tier 3: Optional AI-generated maps (from local ONNX models)
  depthMapDataUrl: string | null;
  aiMaskDataUrl: string | null;
  aiMaskTarget: 'none' | 'subject' | 'sky' | 'background';
  aiMaskExposure: number;          // -2 to 2
  aiMaskSaturation: number;        // -100 to 100

  // Detail & Finishing
  sharpness: number;             // 0 to 100
  denoise: number;               // 0 to 100
  vignetteAmount: number;        // -100 to 100
  vignetteSize: number;          // 0 to 100
  vignetteFeather: number;       // 0 to 100

  // Transform / Crop
  rotation: number;              // -45 to 45 deg
  rotate90?: 0 | 90 | 180 | 270; // 90-degree clockwise quarter turns
  flipH: boolean;
  flipV: boolean;
  aspectRatio: 'original' | '3:2' | '4:3' | '16:9' | '1:1' | '4:5';
  cropRect: { x: number; y: number; w: number; h: number }; // normalized 0..1

  // Color HSL & Tone Curves
  hsl: Record<HSLColorKey, HSLChannel>;
  curves: ToneCurves;

  // Mask Tree
  masks: EditMask[];
}

export interface EmbeddedLensCorrection {
  distKnots?: number[];
  distVals?: number[];
  vigKnots?: number[];
  vigVals?: number[];
  caKnots?: number[];
  caR?: number[];
  caB?: number[];
}

export interface ExifMetadata {
  make?: string;
  model?: string;
  lensModel?: string;
  focalLength?: string;
  aperture?: string;
  shutterSpeed?: string;
  iso?: number;
  dateTime?: string;
  width?: number;
  height?: number;
  filmSimulationTag?: string;
  gpsLat?: number;
  gpsLon?: number;
  locationName?: string;
  isRaw: boolean;
  rawEngine?: 'rawpy-16bit' | 'raf-embedded' | 'standard';
  fileSize?: number;
  embeddedLens?: EmbeddedLensCorrection;
}

export interface PhotoItem {
  id: string;
  name: string;
  filePath?: string;
  folderName?: string;
  rootFolderPath?: string;
  loading?: boolean;
  fullResLoaded?: boolean;
  objectUrl: string;
  thumbnailUrl: string;
  exif: ExifMetadata;
  rating: number; // 0 to 5
  flag: 'none' | 'pick' | 'reject';
  trashed?: boolean;
  albumIds?: string[];
  colorLabel: 'none' | 'red' | 'yellow' | 'green' | 'blue' | 'purple';
  edits: EditParams;
  history: EditParams[];
  historyIndex: number;
  addedAt: number;
}

export interface AlbumItem {
  id: string;
  name: string;
}

export type RightRailTab = 'presets' | 'tools' | 'edits' | 'more' | 'info';

export interface PresetItem {
  id: string;
  name: string;
  category:
    | 'スナップ'
    | 'ストリート'
    | '夜景'
    | '風景'
    | 'ポートレート'
    | '料理'
    | 'モノクロ'
    | 'カスタム';
  description: string;
  isBuiltIn: boolean;
  edits: Partial<EditParams>;
}

export type AppMode = 'catalog' | 'presets' | 'edit';

export function createDefaultHSL(): Record<HSLColorKey, HSLChannel> {
  return {
    red: { hue: 0, saturation: 0, luminance: 0 },
    orange: { hue: 0, saturation: 0, luminance: 0 },
    yellow: { hue: 0, saturation: 0, luminance: 0 },
    green: { hue: 0, saturation: 0, luminance: 0 },
    aqua: { hue: 0, saturation: 0, luminance: 0 },
    blue: { hue: 0, saturation: 0, luminance: 0 },
    purple: { hue: 0, saturation: 0, luminance: 0 },
    magenta: { hue: 0, saturation: 0, luminance: 0 },
  };
}

export function createDefaultCurves(): ToneCurves {
  const linear = (): CurvePoint[] => [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ];
  return {
    rgb: linear(),
    red: linear(),
    green: linear(),
    blue: linear(),
  };
}

export function createDefaultEdits(): EditParams {
  return {
    filmSimulation: 'none',
    filmStrength: 100,
    dynamicRange: 100,
    grainEffect: 0,
    grainSize: 35,
    colorChromeEffect: 0,
    colorChromeBlue: 0,
    wbShiftR: 0,
    wbShiftB: 0,
    monoWc: 0,
    monoMg: 0,

    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    temperature: 0,
    tint: 0,
    vibrance: 0,
    saturation: 0,

    accentAI: 0,
    skyEnhancerAI: 0,
    structureAI: 0,
    structureBoost: 0,
    atmosphereAmount: 0,
    atmosphereDepth: 55,
    atmosphereLightness: 75,
    bokehAmount: 0,
    bokehFocusX: 0.5,
    bokehFocusY: 0.5,
    bokehFocusRadius: 0.25,
    bokehShape: 'circle',
    relightNear: 0,
    relightFar: 0,
    relightDepth: 50,
    relightWarmthNear: 0,
    relightWarmthFar: 0,
    relightLightX: 0.5,
    relightLightY: 0.35,
    relightSpotStrength: 0,

    supercontrastHighlights: 0,
    supercontrastMidtones: 0,
    supercontrastShadows: 0,
    detailsSmall: 0,
    detailsMedium: 0,
    detailsLarge: 0,
    lensProfileEnabled: false,
    lensProfileId: 'auto',
    lensProfileDistortion: 100,
    lensProfileVignette: 100,
    lensProfileCA: 100,
    lensDistortion: 0,
    lensChromaticAberration: 0,
    sunraysAmount: 0,
    sunraysX: 0.25,
    sunraysY: 0.2,
    sunraysWarmth: 65,
    dramaticAmount: 0,
    matteAmount: 0,
    glowAmount: 0,
    toningHighlightHue: 42,
    toningHighlightSat: 0,
    toningShadowHue: 215,
    toningShadowSat: 0,
    lutName: null,
    lutCubeText: null,
    lutAmount: 80,

    overlayName: null,
    overlayDataUrl: null,
    overlayBlendMode: 'screen',
    overlayOpacity: 0,

    dehaze: 0,
    goldenHour: 0,
    foliageEnhancer: 0,
    foliageHue: 0,
    waterEnhancer: 0,
    waterDepth: 50,
    twilightAmount: 0,
    twilightTint: 0,
    magicLightAmount: 0,
    magicLightSize: 50,
    mysticalAmount: 0,
    blurAmount: 0,
    blurTiltShift: 0,
    highKeyAmount: 0,
    skinSmooth: 0,
    skinShineRemoval: 0,
    studioLightAmount: 0,
    studioLightX: 0.5,
    studioLightY: 0.4,
    harmonyBrilliance: 0,
    harmonyWarmth: 0,
    harmonyColorContrast: 0,
    dodgeAmount: 0,
    burnAmount: 0,

    depthMapDataUrl: null,
    aiMaskDataUrl: null,
    aiMaskTarget: 'none',
    aiMaskExposure: 0,
    aiMaskSaturation: 0,

    sharpness: 0,
    denoise: 0,
    vignetteAmount: 0,
    vignetteSize: 55,
    vignetteFeather: 65,

    rotation: 0,
    rotate90: 0,
    flipH: false,
    flipV: false,
    aspectRatio: 'original',
    cropRect: { x: 0, y: 0, w: 1, h: 1 },

    hsl: createDefaultHSL(),
    curves: createDefaultCurves(),
    masks: [],
  };
}
