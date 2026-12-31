import { createIdentityLut, type ParsedCubeLut } from '../core/cubeLutParser';
import { FILM_SIMULATION_MAP } from '../core/filmSimulations';
import { resolveLensProfileUniforms } from '../core/lensProfiles';
import type { EditParams, ExifMetadata, HSLColorKey } from '../types/photo';
import { buildCurvesLutTextureData } from './curveLut';

const VERTEX_SHADER = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uImage;
uniform sampler2D uCurveLut;
uniform sampler2D uCubeLut;
uniform sampler2D uOverlayTex;
uniform sampler2D uDepthMap;
uniform sampler2D uAiMask;
uniform vec2 uTexSize;
uniform vec2 uSrcSize;

uniform float uLutSize;
uniform float uLutAmount;
uniform int uHasOverlay;
uniform int uOverlayBlend; // 0=normal,1=multiply,2=screen,3=overlay,4=softlight
uniform float uOverlayOpacity;
uniform int uHasDepthMap;
uniform int uHasAiMask;
uniform float uAiMaskExposure;
uniform float uAiMaskSaturation;

// Split before/after comparison (-1 = disabled, 0..1 = split X)
uniform float uSplitPos;
uniform int uShowOriginal;

// Transform & Lens Correction
uniform float uRotationRad;
uniform int uRotate90; // 0, 1 (90 CW), 2 (180), 3 (270 CW)
uniform float uFlipH;
uniform float uFlipV;
uniform vec4 uCropRect; // x, y, w, h (normalized 0..1)
uniform int uCropEditing;
uniform float uLensDistortion;
uniform float uLensCA;
uniform vec4 uLensProfDist; // a, b, c, autoScale (PTLens 4th-order model)
uniform vec4 uLensProfVig;  // k1, k2, k3, vigAmt (Lensfun PA half-diagonal linear-light vignetting)
uniform vec2 uLensProfCA;   // tcaR, tcaB (radial lateral CA)
// Exact FUJIFILM RAF embedded optical spline tables (0xf00b / 0xf00f / 0xf010)
uniform int uFujiDistN;
uniform float uFujiDistK[11];
uniform float uFujiDistV[11];
uniform float uFujiDistScale;
uniform int uFujiVigN;
uniform float uFujiVigK[11];
uniform float uFujiVigV[11];
uniform float uFujiVigAmt;
uniform int uFujiCaN;
uniform float uFujiCaK[11];
uniform float uFujiCaR[11];
uniform float uFujiCaB[11];

// Develop RAW
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uVibrance;
uniform float uSaturation;

// Supercontrast & 3-band Details
uniform float uSuperHi;
uniform float uSuperMid;
uniform float uSuperSh;
uniform float uDetSmall;
uniform float uDetMed;
uniform float uDetLarge;

// Film Profiles
uniform float uFilmStrength;
uniform float uDynamicRange;
uniform float uFilmSat;
uniform float uFilmContrast;
uniform float uFilmShadowLift;
uniform float uFilmHighlightRolloff;
uniform mat3 uFilmMatrix;
uniform vec3 uFilmShadowTint;
uniform vec3 uFilmHighlightTint;
uniform float uFilmIsMono;
uniform vec3 uFilmMonoWeights;
uniform float uFilmSepia;
uniform float uMonoWc;
uniform float uMonoMg;
uniform float uFilmFineMicro;
uniform float uGrainEffect;
uniform float uGrainSize;
uniform float uColorChrome;
uniform float uColorChromeBlue;
uniform float uWbShiftR;
uniform float uWbShiftB;

// Creative AI Tools & Light Depth
uniform float uAccentAI;
uniform float uSkyEnhancerAI;
uniform float uStructureAI;
uniform float uStructureBoost;
uniform float uAtmosphereAmount;
uniform float uAtmosphereDepth;
uniform float uAtmosphereLightness;
uniform float uBokehAmount;
uniform vec2 uBokehFocus;
uniform float uBokehRadius;
uniform int uBokehShape; // 0=circle,1=hexagon,2=ring,3=star
uniform float uRelightNear;
uniform float uRelightFar;
uniform float uRelightDepth;
uniform float uRelightWarmthNear;
uniform float uRelightWarmthFar;
uniform vec2 uRelightLightPos;
uniform float uRelightSpotStrength;

// Creative Tools
uniform float uSunraysAmount;
uniform vec2 uSunraysPos;
uniform float uSunraysWarmth;
uniform float uDramaticAmount;
uniform float uMatteAmount;
uniform float uGlowAmount;
uniform float uToneHiHue;
uniform float uToneHiSat;
uniform float uToneShHue;
uniform float uToneShSat;

// Extended Tools (Landscape / Creative / Portrait / Professional)
uniform float uDehaze;
uniform float uGoldenHour;
uniform float uFoliageEnhancer;
uniform float uFoliageHue;
uniform float uWaterEnhancer;
uniform float uWaterDepth;
uniform float uTwilightAmount;
uniform float uTwilightTint;
uniform float uMagicLightAmount;
uniform float uMagicLightSize;
uniform float uMysticalAmount;
uniform float uBlurAmount;
uniform float uBlurTiltShift;
uniform float uHighKeyAmount;
uniform float uSkinSmooth;
uniform float uSkinShine;
uniform float uStudioLightAmount;
uniform vec2 uStudioLightPos;
uniform float uHarmonyBrilliance;
uniform float uHarmonyWarmth;
uniform float uHarmonyColorContrast;
uniform float uDodgeAmount;
uniform float uBurnAmount;

// Detail & Finishing
uniform float uSharpness;
uniform float uDenoise;
uniform float uVignetteAmount;
uniform float uVignetteSize;
uniform float uVignetteFeather;

// HSL (8 bands)
uniform vec3 uHsl[8];

// Masks (up to 6 active masks)
uniform int uMaskCount;
uniform int uHighlightMaskIdx;
uniform vec4 uMaskMeta[6];
uniform vec4 uMaskGeom[6];
uniform vec4 uMaskAdjA[6];
uniform float uMaskClarity[6];

float getLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Fast accurate sRGB <-> Linear Light conversions for physically-based exposure & WB
vec3 srgb2lin(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  return mix(cl / 12.92, pow((cl + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), cl));
}

vec3 lin2srgb(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  return mix(cl * 12.92, 1.055 * pow(cl, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), cl));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Smooth organic 2D value noise for silver-halide film grain (eliminates blocky digital cells)
float smoothNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 12-tap Golden-Angle Soft Bloom (resolution-normalized in source texture space)
vec3 sampleSoftBloom(vec2 uv, float radiusPx) {
  float srcScale = max(0.35, max(uSrcSize.x, uSrcSize.y) / 2048.0);
  vec2 texel = srcScale / max(uSrcSize, vec2(1.0));
  vec3 sum = texture(uImage, uv).rgb * 0.14;
  float wSum = 0.14;
  for (int i = 1; i <= 12; i++) {
    float fi = float(i);
    float r = sqrt(fi / 12.0) * radiusPx;
    float ang = fi * 2.39996323;
    vec2 ofs = vec2(cos(ang), sin(ang)) * r * texel;
    float w = exp(-(fi / 12.0) * 1.1);
    sum += texture(uImage, uv + ofs).rgb * w;
    wSum += w;
  }
  return sum / wSum;
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// Constant-indexed piecewise-linear evaluator for FUJIFILM RAF embedded 9/11-knot spline tables
float evalFujiTable(float r, float knots[11], float vals[11], int n, float zeroVal) {
  if (n <= 0) return zeroVal;
  if (r <= knots[0]) {
    float k0 = knots[0];
    if (k0 <= 1e-5) return vals[0];
    return mix(zeroVal, vals[0], clamp(r / k0, 0.0, 1.0));
  }
  float result = vals[0];
  int found = 0;
  for (int i = 0; i < 10; i++) {
    if (i + 1 >= n) {
      if (found == 0) {
        result = vals[i];
        found = 1;
      }
    } else if (found == 0 && r <= knots[i + 1]) {
      float span = max(1e-5, knots[i + 1] - knots[i]);
      float t = clamp((r - knots[i]) / span, 0.0, 1.0);
      result = mix(vals[i], vals[i + 1], t);
      found = 1;
    }
  }
  if (found == 0) result = vals[10];
  return result;
}

vec2 transformUv(vec2 uv) {
  vec2 mapped = uCropEditing == 1 ? uv : (uCropRect.xy + uv * uCropRect.zw);
  vec2 p = mapped - 0.5;
  if (uFlipH > 0.5) p.x = -p.x;
  if (uFlipV > 0.5) p.y = -p.y;
  bool swapped = (uRotate90 == 1 || uRotate90 == 3);
  float dispAspect = swapped
    ? (uSrcSize.y / max(1.0, uSrcSize.x))
    : (uSrcSize.x / max(1.0, uSrcSize.y));
  if (abs(uRotationRad) > 0.0001) {
    float c = cos(uRotationRad);
    float s = sin(uRotationRad);
    float ac = abs(c);
    float as = abs(s);
    // Inscribed zoom factor so rotated corners never expose black borders
    float boundX = ac + as / max(0.01, dispAspect);
    float boundY = ac + as * dispAspect;
    float fitScale = 1.0 / max(boundX, boundY);
    p *= fitScale;
    p.x *= dispAspect;
    p = mat2(c, -s, s, c) * p;
    p.x /= dispAspect;
  }
  // Apply 90-degree clockwise quarter turns into source texture space
  if (uRotate90 == 1) {
    p = vec2(p.y, -p.x);
  } else if (uRotate90 == 2) {
    p = vec2(-p.x, -p.y);
  } else if (uRotate90 == 3) {
    p = vec2(-p.y, p.x);
  }
  // Priority 1: Exact FUJIFILM RAF embedded 0xf00b GeometricDistortionParams spline
  if (uFujiDistN >= 2) {
    float asp = uSrcSize.x / max(1.0, uSrcSize.y);
    vec2 pScaled = p * uFujiDistScale;
    float halfDiag = length(vec2(0.5 * asp, 0.5));
    float rDiag = length(vec2(pScaled.x * asp, pScaled.y)) / max(1e-5, halfDiag);
    float pct = evalFujiTable(rDiag, uFujiDistK, uFujiDistV, uFujiDistN, 0.0);
    p = pScaled * (1.0 + pct * 0.01);
  } else if (abs(uLensProfDist.x) > 1e-5 || abs(uLensProfDist.y) > 1e-5 || abs(uLensProfDist.z) > 1e-5) {
    // Priority 2: Lens Profile PTLens 4th-order geometric distortion correction (inscribed auto-zoom)
    vec2 normScale = uSrcSize / max(1.0, min(uSrcSize.x, uSrcSize.y));
    vec2 pn = p * 2.0 * normScale * uLensProfDist.w;
    float r = length(pn);
    float d = 1.0 - (uLensProfDist.x + uLensProfDist.y + uLensProfDist.z);
    float rScale = ((uLensProfDist.x * r + uLensProfDist.y) * r + uLensProfDist.z) * r + d;
    p = (pn * rScale) / (2.0 * normScale);
  }
  // Manual radial barrel / pincushion lens distortion correction
  if (abs(uLensDistortion) > 0.001) {
    float r2 = dot(p, p);
    float k = uLensDistortion * 0.45;
    p *= (1.0 + k * r2) / (1.0 + max(0.0, k * 0.25));
  }
  return p + 0.5;
}

vec3 rgb2ycbcr(vec3 c) {
  float y  =  0.299000 * c.r + 0.587000 * c.g + 0.114000 * c.b;
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.500000 * c.b + 0.5;
  float cr =  0.500000 * c.r - 0.418688 * c.g - 0.081312 * c.b + 0.5;
  return vec3(y, cb, cr);
}

vec3 ycbcr2rgb(vec3 ycc) {
  float y  = ycc.x;
  float cb = ycc.y - 0.5;
  float cr = ycc.z - 0.5;
  return clamp(vec3(
    y + 1.402000 * cr,
    y - 0.344136 * cb - 0.714136 * cr,
    y + 1.772000 * cb
  ), 0.0, 1.0);
}

// Elliptical YCbCr human skin-tone detector (rejects wood, autumn foliage, warm walls, clothes)
float evalSkinMask(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0);
  vec3 ycc = rgb2ycbcr(c);
  // Elliptical Mahalanobis distance around standard human skin chrominance locus
  vec2 d = vec2((ycc.y - 0.418) / 0.072, (ycc.z - 0.584) / 0.064);
  float ellip = smoothstep(1.22, 0.52, length(d));
  // Strict RGB ordering for natural skin (R > G > B) and reject oversaturated reds/oranges
  float rg = smoothstep(-0.01, 0.055, c.r - c.g);
  float gb = smoothstep(-0.01, 0.035, c.g - c.b);
  float notNeon = 1.0 - smoothstep(0.42, 0.62, c.r - c.b);
  float lumaOk = smoothstep(0.16, 0.30, ycc.x) * (1.0 - smoothstep(0.88, 0.98, ycc.x));
  return ellip * rg * gb * notNeon * lumaOk;
}

// 12-tap Golden-Angle Edge-Preserving Bilateral Filter (in source texture coordinates)
vec3 sampleBilateral(vec2 uv, vec3 centerCol, float radiusPx, float sigmaRange) {
  float srcScale = clamp(max(uSrcSize.x, uSrcSize.y) / 2048.0, 0.65, 2.2);
  vec2 texel = srcScale / max(uSrcSize, vec2(1.0));
  vec3 sum = centerCol;
  float wSum = 1.0;
  float inv2SigR = 1.0 / max(1e-4, 2.0 * sigmaRange * sigmaRange);
  for (int i = 1; i <= 12; i++) {
    float fi = float(i);
    float r = sqrt(fi / 12.0) * radiusPx;
    float ang = fi * 2.39996323;
    vec2 ofs = vec2(cos(ang), sin(ang)) * r * texel;
    vec3 s = texture(uImage, uv + ofs).rgb;
    vec3 diff = s - centerCol;
    float wRange = exp(-dot(diff, diff) * inv2SigR);
    float wSpace = exp(-(fi / 12.0) * 1.2);
    float w = wRange * wSpace;
    sum += s * w;
    wSum += w;
  }
  return sum / wSum;
}

// 16-tap Vogel Spiral Optical Bokeh with Specular Highlight Bloom
vec3 sampleVogelBokeh(vec2 uv, float radiusPx, int shape) {
  float srcScale = max(0.35, max(uSrcSize.x, uSrcSize.y) / 2048.0);
  vec2 texel = srcScale / max(uSrcSize, vec2(1.0));
  vec3 sum = vec3(0.0);
  float wSum = 0.0;
  float hiWeight = shape == 0 ? 2.2 : (shape == 1 ? 3.0 : (shape == 2 ? 3.8 : 4.2));
  for (int i = 0; i < 16; i++) {
    float fi = float(i) + 0.5;
    float rNorm = sqrt(fi / 16.0);
    float ang = fi * 2.39996323;
    float rMod = rNorm;
    if (shape == 1) {
      // Hexagonal aperture modulation
      float sector = mod(ang, 1.0471975) - 0.5235987;
      rMod *= 0.88 / max(0.75, cos(sector));
    } else if (shape == 2) {
      // Ring / catadioptric bokeh pushes energy toward outer rim
      rMod = mix(0.68, 1.05, rNorm);
    } else if (shape == 3) {
      // 4-point star aperture flare
      rMod *= 0.72 + 0.42 * pow(abs(cos(ang * 2.0)), 3.0);
    }
    vec2 ofs = vec2(cos(ang), sin(ang)) * (rMod * radiusPx) * texel;
    vec3 s = texture(uImage, uv + ofs).rgb;
    float l = getLuma(s);
    float w = 1.0 + pow(smoothstep(0.62, 0.98, l), 2.0) * hiWeight;
    sum += s * w;
    wSum += w;
  }
  return sum / max(1e-4, wSum);
}

vec3 sampleBlur(vec2 uv, float radiusSrcTexels) {
  vec2 px = radiusSrcTexels / max(uSrcSize, vec2(1.0));
  vec3 acc = vec3(0.0);
  acc += texture(uImage, uv).rgb * 0.20;
  acc += texture(uImage, uv + vec2(px.x, 0.0)).rgb * 0.10;
  acc += texture(uImage, uv - vec2(px.x, 0.0)).rgb * 0.10;
  acc += texture(uImage, uv + vec2(0.0, px.y)).rgb * 0.10;
  acc += texture(uImage, uv - vec2(0.0, px.y)).rgb * 0.10;
  acc += texture(uImage, uv + vec2(px.x, px.y) * 0.75).rgb * 0.10;
  acc += texture(uImage, uv + vec2(-px.x, px.y) * 0.75).rgb * 0.10;
  acc += texture(uImage, uv + vec2(px.x, -px.y) * 0.75).rgb * 0.10;
  acc += texture(uImage, uv + vec2(-px.x, -px.y) * 0.75).rgb * 0.10;
  return acc;
}

vec3 applyCubeLut(vec3 col) {
  float N = max(2.0, uLutSize);
  vec3 c = clamp(col, 0.0, 1.0) * (N - 1.0);
  float b0 = floor(c.b);
  float b1 = min(N - 1.0, b0 + 1.0);
  float fb = c.b - b0;

  float u0 = (b0 * N + c.r + 0.5) / (N * N);
  float u1 = (b1 * N + c.r + 0.5) / (N * N);
  float v = (c.g + 0.5) / N;

  vec3 s0 = texture(uCubeLut, vec2(u0, v)).rgb;
  vec3 s1 = texture(uCubeLut, vec2(u1, v)).rgb;
  return mix(s0, s1, fb);
}

// Smooth Partition-of-Unity 8-Band HSL Mixer with True-Chroma Neutral Guard & Hue-Preserving Luminance
vec3 applyHsl(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0);
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float chromaGate = smoothstep(0.015, 0.12, maxC - minC);
  if (chromaGate < 0.001) return c;

  vec3 hsv = rgb2hsv(c);
  float hDeg = hsv.x * 360.0;
  float centers[9] = float[9](0.0, 28.0, 58.0, 118.0, 180.0, 225.0, 275.0, 325.0, 360.0);

  int found = 0;
  vec3 adj = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    if (found == 0 && hDeg >= centers[i] && hDeg <= centers[i + 1]) {
      float t = (hDeg - centers[i]) / max(1.0, centers[i + 1] - centers[i]);
      float s = t * t * (3.0 - 2.0 * t);
      vec3 nextHsl = (i == 7) ? uHsl[0] : uHsl[i + 1];
      adj = mix(uHsl[i], nextHsl, s) * chromaGate;
      found = 1;
    }
  }

  hsv.x = fract(hsv.x + adj.x * 0.0833333);
  float satScale = adj.y >= 0.0
    ? 1.0 + adj.y * (1.0 - 0.35 * hsv.y * hsv.y)
    : max(0.0, 1.0 + adj.y);
  hsv.y = clamp(hsv.y * satScale, 0.0, 1.0);
  vec3 shifted = hsv2rgb(hsv);

  if (abs(adj.z) > 0.001) {
    if (adj.z > 0.0) {
      float lum = getLuma(shifted);
      float lift = adj.z * 0.42 * (1.0 - lum * 0.45);
      shifted = mix(shifted, vec3(1.0), clamp(lift, 0.0, 0.85));
    } else {
      shifted *= max(0.0, 1.0 + adj.z * 0.52);
    }
  }
  return clamp(shifted, 0.0, 1.0);
}

float evalMask(int i, vec2 uv, float luma) {
  vec4 meta = uMaskMeta[i];
  vec4 geom = uMaskGeom[i];
  float m = 0.0;
  int mType = int(meta.x + 0.5);

  if (mType == 0) {
    vec2 a = geom.xy;
    vec2 b = geom.zw;
    vec2 ab = b - a;
    float len2 = max(1e-5, dot(ab, ab));
    float t = clamp(dot(uv - a, ab) / len2, 0.0, 1.0);
    m = smoothstep(0.0, 1.0, 1.0 - t);
  } else if (mType == 1) {
    vec2 c = geom.xy;
    vec2 r = max(vec2(0.02), geom.zw);
    float d = length((uv - c) / r);
    float f = clamp(meta.w, 0.05, 1.0);
    m = 1.0 - smoothstep(1.0 - f, 1.0, d);
  } else {
    float lo = geom.x;
    float hi = geom.y;
    float f = max(0.05, meta.w * 0.35);
    m = smoothstep(lo - f, lo + f, luma) * (1.0 - smoothstep(hi - f, hi + f, luma));
  }

  if (meta.y > 0.5) m = 1.0 - m;
  return clamp(m * meta.z, 0.0, 1.0);
}

vec3 blendOverlayColor(vec3 base, vec3 top, int mode) {
  if (mode == 1) return base * top; // multiply
  if (mode == 2) return 1.0 - (1.0 - base) * (1.0 - top); // screen
  if (mode == 3) { // overlay
    return mix(2.0 * base * top, 1.0 - 2.0 * (1.0 - base) * (1.0 - top), step(0.5, base));
  }
  if (mode == 4) { // softlight
    return (1.0 - 2.0 * top) * base * base + 2.0 * top * base;
  }
  return top; // normal
}

void main() {
  vec2 uv = transformUv(vUv);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    outColor = vec4(0.055, 0.059, 0.071, 1.0);
    return;
  }

  // Chromatic aberration reduction via radial R/B channel alignment (RAF 0xf00f TCA / Profile TCA + Manual CA)
  vec3 orig;
  float hasProfCA = abs(uLensProfCA.x) + abs(uLensProfCA.y);
  if (uLensCA > 0.001 || hasProfCA > 1e-5 || uFujiCaN >= 2) {
    vec2 rad = uv - 0.5;
    float tcaR = uLensProfCA.x;
    float tcaB = uLensProfCA.y;
    if (uFujiCaN >= 2) {
      float asp = uSrcSize.x / max(1.0, uSrcSize.y);
      float halfDiag = length(vec2(0.5 * asp, 0.5));
      float rDiag = length(vec2(rad.x * asp, rad.y)) / max(1e-5, halfDiag);
      tcaR = evalFujiTable(rDiag, uFujiCaK, uFujiCaR, uFujiCaN, 0.0) * 0.01;
      tcaB = evalFujiTable(rDiag, uFujiCaK, uFujiCaB, uFujiCaN, 0.0) * 0.01;
    }
    vec2 ofsR = rad * (-uLensCA * 0.004 + tcaR);
    vec2 ofsB = rad * (uLensCA * 0.004 + tcaB);
    orig = vec3(
      texture(uImage, clamp(uv + ofsR, 0.0, 1.0)).r,
      texture(uImage, uv).g,
      texture(uImage, clamp(uv + ofsB, 0.0, 1.0)).b
    );
  } else {
    orig = texture(uImage, uv).rgb;
  }

  if (uShowOriginal == 1 || (uSplitPos >= 0.0 && vUv.x < uSplitPos)) {
    outColor = vec4(orig, 1.0);
    return;
  }

  vec3 col = orig;

  // 0.5 Lens Profile Optical Vignetting Compensation (true linear-light inverse falloff)
  if (uFujiVigN >= 2 && uFujiVigAmt > 0.001) {
    float asp = uSrcSize.x / max(1.0, uSrcSize.y);
    vec2 rad = uv - 0.5;
    float halfDiag = length(vec2(0.5 * asp, 0.5));
    float rDiag = length(vec2(rad.x * asp, rad.y)) / max(1e-5, halfDiag);
    float illPct = evalFujiTable(rDiag, uFujiVigK, uFujiVigV, uFujiVigN, 100.0);
    float rawGain = clamp(100.0 / max(28.0, illPct), 0.5, 2.8);
    float gain = mix(1.0, rawGain, clamp(uFujiVigAmt, 0.0, 1.5));
    col = lin2srgb(clamp(srgb2lin(col) * gain, 0.0, 1.0));
  } else if (uLensProfVig.w > 0.001 && (abs(uLensProfVig.x) > 1e-4 || abs(uLensProfVig.y) > 1e-4 || abs(uLensProfVig.z) > 1e-4)) {
    // Official Lensfun PA vignetting model: r normalized to half image diagonal (0 at center, 1 at corner)
    float asp = uSrcSize.x / max(1.0, uSrcSize.y);
    vec2 rad = uv - 0.5;
    float halfDiag = length(vec2(0.5 * asp, 0.5));
    float rDiag = length(vec2(rad.x * asp, rad.y)) / max(1e-5, halfDiag);
    float r2 = rDiag * rDiag;
    float r4 = r2 * r2;
    float r6 = r4 * r2;
    float falloff = max(0.22, 1.0 + uLensProfVig.x * r2 + uLensProfVig.y * r4 + uLensProfVig.z * r6);
    float rawGain = clamp(1.0 / falloff, 0.5, 3.2);
    float gain = mix(1.0, rawGain, clamp(uLensProfVig.w, 0.0, 1.5));
    col = lin2srgb(clamp(srgb2lin(col) * gain, 0.0, 1.0));
  }

  // Depth estimate: use real ONNX Depth Anything map when available, otherwise heuristic Y
  float depthNear = uHasDepthMap == 1 ? texture(uDepthMap, uv).r : uv.y;
  float depthFar = 1.0 - depthNear;

  // 1. Universal Bokeh AI (16-tap Vogel Spiral Optical Bokeh + Highlight Bloom)
  if (uBokehAmount > 0.001) {
    float blurFactor = 0.0;
    if (uHasDepthMap == 1) {
      float focusDepth = texture(uDepthMap, uBokehFocus).r;
      float diff = abs(depthNear - focusDepth);
      blurFactor = smoothstep(uBokehRadius * 0.45, uBokehRadius * 0.45 + 0.35, diff) * uBokehAmount;
    } else {
      float aspect = uTexSize.x / max(1.0, uTexSize.y);
      vec2 d = (uv - uBokehFocus) * vec2(aspect, 1.0);
      blurFactor = smoothstep(uBokehRadius, uBokehRadius + 0.38, length(d)) * uBokehAmount;
    }
    if (blurFactor > 0.01) {
      vec3 bokehCol = sampleVogelBokeh(uv, 2.0 + blurFactor * 18.0, uBokehShape);
      col = mix(col, bokehCol, clamp(blurFactor, 0.0, 1.0));
    }
  }

  // 2. Dual-Radius Edge-Preserving YCbCr Bilateral Denoise
  // Tighter radius for Luma (protects fine detail/edges) + wider radius for Chroma (wipes out high-ISO color mottling)
  if (uDenoise > 0.001) {
    float lumaRad = 1.2 + uDenoise * 2.2;
    float chromaRad = 2.8 + uDenoise * 5.2;
    vec3 biLuma = sampleBilateral(uv, col, lumaRad, 0.045 + uDenoise * 0.065);
    vec3 biChroma = sampleBilateral(uv, col, chromaRad, 0.11 + uDenoise * 0.14);
    vec3 yccOrig = rgb2ycbcr(clamp(col, 0.0, 1.0));
    vec3 yccL = rgb2ycbcr(clamp(biLuma, 0.0, 1.0));
    vec3 yccC = rgb2ycbcr(clamp(biChroma, 0.0, 1.0));
    vec3 yccOut = vec3(
      mix(yccOrig.x, yccL.x, uDenoise * 0.62),
      mix(yccOrig.y, yccC.y, min(1.0, uDenoise * 0.94)),
      mix(yccOrig.z, yccC.z, min(1.0, uDenoise * 0.94))
    );
    col = ycbcr2rgb(yccOut);
  }

  // 2b. Skin AI (Elliptical YCbCr skin detector + Bilateral pore smoothing + specularity suppression)
  if (uSkinSmooth > 0.001 || uSkinShine > 0.001) {
    float skinMask = evalSkinMask(col);
    if (skinMask > 0.01) {
      if (uSkinSmooth > 0.001) {
        // Edge-preserving bilateral blur smooths skin pores while keeping eyes, eyebrows, lips & jawline sharp
        vec3 sBi = sampleBilateral(uv, col, 2.8 + uSkinSmooth * 5.0, 0.085);
        // Retain subtle 15% natural micro-texture so skin never looks plastic
        col = mix(col, sBi, skinMask * uSkinSmooth * 0.80);
      }
      if (uSkinShine > 0.001) {
        float l = getLuma(col);
        float shine = smoothstep(0.68, 0.95, l);
        vec3 matteSkin = col * (1.0 - shine * uSkinShine * 0.20);
        // Slightly restore warm skin chroma lost in blown specular highlights
        matteSkin = mix(vec3(getLuma(matteSkin)), matteSkin, 1.0 + shine * uSkinShine * 0.14);
        col = mix(col, clamp(matteSkin, 0.0, 1.0), skinMask);
      }
    }
  }

  if (uBlurAmount > 0.001 || uBlurTiltShift > 0.001) {
    float bAmt = uBlurAmount;
    if (uBlurTiltShift > 0.001) {
      float band = abs(uv.y - 0.5) * 2.0;
      bAmt = max(bAmt, smoothstep(0.18, 0.88, band) * uBlurTiltShift);
    }
    if (bAmt > 0.005) {
      vec3 b1 = sampleBlur(uv, bAmt * 8.0);
      vec3 b2 = sampleBlur(uv, bAmt * 16.0);
      col = mix(col, mix(b1, b2, 0.5), clamp(bAmt, 0.0, 1.0));
    }
  }

  // 3. Edge-Adaptive Sharpness + Halo-Free Bilateral Clarity & 3-Band Details
  float srcScale = max(0.35, max(uSrcSize.x, uSrcSize.y) / 2048.0);
  float fineSharp = uSharpness * 0.62 + uDetSmall * 0.65 + uFilmFineMicro;
  if (abs(fineSharp) > 0.005) {
    float lC = getLuma(col);
    float lAvg = getLuma(sampleBlur(uv, 1.25 * clamp(srcScale, 0.85, 1.85)));
    float diff = lC - lAvg;
    // Edge-adaptive threshold: keeps smooth skies/bokeh/skin clean of amplified sensor noise
    float edgeMask = smoothstep(0.006, 0.032, abs(diff));
    float hiGuard = 1.0 - smoothstep(0.92, 0.995, lC);
    float d = diff * fineSharp * mix(0.15, 1.0, edgeMask) * hiGuard;
    d = d / (1.0 + abs(d) * 3.8);
    col = clamp(col + vec3(d), 0.0, 1.0);
  }
  float clarityAmt = uStructureAI * 0.65 + uStructureBoost * 0.45;
  if (abs(clarityAmt) > 0.005) {
    float lC = getLuma(col);
    // 12-tap edge-preserving bilateral base eliminates white/black halos along sky & silhouette edges
    vec3 broadBi = sampleBilateral(uv, col, 10.5, 0.18);
    float lBroad = getLuma(broadBi);
    float midWeight = 0.24 + 0.76 * clamp(4.0 * lC * (1.0 - lC), 0.0, 1.0);
    float d = (lC - lBroad) * clarityAmt * midWeight;
    d = d / (1.0 + abs(d) * 2.8);
    col = clamp(col + vec3(d), 0.0, 1.0);
  }
  if (abs(uDetMed) > 0.005) {
    float lC = getLuma(col);
    float lAvg = getLuma(sampleBilateral(uv, col, 5.5, 0.14));
    float d = (lC - lAvg) * uDetMed * 0.58;
    d = d / (1.0 + abs(d) * 3.0);
    col = clamp(col + vec3(d), 0.0, 1.0);
  }
  if (abs(uDetLarge) > 0.005) {
    float lC = getLuma(col);
    float lAvg = getLuma(sampleBilateral(uv, col, 14.0, 0.20));
    float d = (lC - lAvg) * uDetLarge * 0.48;
    d = d / (1.0 + abs(d) * 2.5);
    col = clamp(col + vec3(d), 0.0, 1.0);
  }

  // 4 & 5. Physically-Based Linear-Light White Balance (Planckian Temp/Tint + 4-Quadrant R/B Shift Grid) + Exposure
  bool hasWb =
    abs(uTemperature) > 0.001 ||
    abs(uTint) > 0.001 ||
    abs(uWbShiftR) > 0.001 ||
    abs(uWbShiftB) > 0.001;
  if (hasWb || abs(uExposure) > 0.001) {
    vec3 lin = srgb2lin(col);
    if (hasWb) {
      // 4-quadrant WB Shift: +R/-R = Red/Cyan, +B/-B = Blue/Yellow
      // (-R,-B naturally yields Green; +R,+B yields Magenta; +R,-B yields warm Golden Amber!)
      vec3 wbGain = exp(vec3(
        uTemperature * 0.34 + uTint * 0.10 + uWbShiftR * 0.024,
        uTemperature * 0.04 - uTint * 0.22,
        -uTemperature * 0.38 + uTint * 0.10 + uWbShiftB * 0.026
      ));
      float wbLuma = max(0.1, dot(wbGain, vec3(0.2126, 0.7152, 0.0722)));
      lin *= (wbGain / wbLuma);
    }
    if (abs(uExposure) > 0.001) {
      lin *= pow(2.0, uExposure);
    }

    // Recover HDR super-white channels (> 0.86 linear pushed by +EV or WB) when pulling Highlights negative or DR200/400
    float hdrRecover = clamp(-uHighlights * 0.65 + uDynamicRange * 0.45, 0.0, 1.2);
    if (hdrRecover > 0.001) {
      float peak = max(lin.r, max(lin.g, lin.b));
      if (peak > 0.86) {
        float over = peak - 0.86;
        float compPeak = 0.86 + (0.22 * over) / (0.22 + over * hdrRecover * 0.75);
        lin *= (compPeak / peak);
      }
    }

    // C1-continuous, monotonic, white-preserving filmic highlight shoulder for positive Exposure
    if (uExposure > 0.001) {
      float knee = mix(0.995, 0.76, clamp(uExposure * 0.45, 0.0, 1.0));
      float head = 1.03 - knee;
      float linL = max(getLuma(lin), max(lin.r, max(lin.g, lin.b)) * 0.85);
      if (linL > knee) {
        float ov = linL - knee;
        float compL = knee + (head * ov) / (head + ov);
        lin *= (compL / linL);
      }
      vec3 ovCh = max(lin - vec3(knee), vec3(0.0));
      vec3 compCh = vec3(knee) + (vec3(head) * ovCh) / (vec3(head) + ovCh);
      lin = mix(lin, compCh, step(vec3(knee), lin) * 0.35);
    }

    col = lin2srgb(clamp(lin, 0.0, 1.0));
  }

  // 6. Hue-Preserving Highlights, Shadows, Whites, Blacks (Luminance-ratio scaling, white-point clean)
  if (
    abs(uHighlights) > 0.001 ||
    abs(uShadows) > 0.001 ||
    abs(uWhites) > 0.001 ||
    abs(uBlacks) > 0.001
  ) {
    float luma = clamp(getLuma(col), 0.0, 1.0);
    float hiMask = smoothstep(0.36, 0.82, luma) * (1.0 - 0.62 * smoothstep(0.88, 1.0, luma));
    float shMask = (1.0 - smoothstep(0.04, 0.58, luma)) * smoothstep(0.0, 0.08, luma + 0.025);
    float whMask = smoothstep(0.62, 1.0, luma);
    float blMask = 1.0 - smoothstep(0.0, 0.36, luma);

    float dLuma =
      uHighlights * 0.32 * hiMask +
      uShadows * 0.34 * shMask * (1.0 - luma * 0.75) +
      uWhites * 0.22 * whMask +
      uBlacks * 0.18 * blMask;

    float targetLuma = clamp(luma + dLuma, 0.0, 1.0);
    float ratio = luma > 0.004 ? (targetLuma / luma) : 1.0;
    vec3 ratioCol = col * clamp(ratio, 0.15, 3.0);
    col = mix(col + vec3(dLuma), ratioCol, smoothstep(0.0, 0.06, luma));
    col = clamp(col, 0.0, 1.0);
  }

  // 6b. Supercontrast (independent Highlights / Midtones / Shadows contrast)
  if (uSuperHi > 0.001 || uSuperMid > 0.001 || uSuperSh > 0.001) {
    float l = clamp(getLuma(col), 0.0, 1.0);
    float wHi = smoothstep(0.55, 0.95, l);
    float wSh = 1.0 - smoothstep(0.05, 0.45, l);
    float wMid = clamp(1.0 - wHi - wSh, 0.0, 1.0);
    float sc = 1.0 + uSuperHi * wHi * 0.6 + uSuperMid * wMid * 0.55 + uSuperSh * wSh * 0.6;
    col = (col - 0.5) * sc + 0.5;
  }

  // 7. Enhance AI (Accent AI & Sky Enhancer AI)
  if (uAccentAI > 0.001) {
    float l = getLuma(col);
    float lift = (1.0 - smoothstep(0.0, 0.45, l)) * 0.16 * uAccentAI;
    float protect = smoothstep(0.6, 1.0, l) * 0.12 * uAccentAI;
    col = col + lift - protect;
    vec3 sCurve = col * col * (3.0 - 2.0 * clamp(col, 0.0, 1.0));
    col = mix(col, sCurve, uAccentAI * 0.24);
    float sat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
    col = mix(vec3(getLuma(col)), col, 1.0 + (1.0 - sat) * uAccentAI * 0.28);
  }

  if (uSkyEnhancerAI > 0.001) {
    float upperMask = 1.0 - smoothstep(0.28, 0.68, uv.y);
    vec3 hsvSky = rgb2hsv(clamp(col, 0.0, 1.0));
    float lSky = getLuma(col);
    // Genuine blue sky OR bright low-saturation overcast clouds (rejects warm buildings, skin & foliage)
    float blueSky = smoothstep(0.50, 0.58, hsvSky.x) * (1.0 - smoothstep(0.68, 0.76, hsvSky.x)) * smoothstep(0.08, 0.30, hsvSky.y);
    float cloudSky = (1.0 - smoothstep(0.12, 0.24, hsvSky.y)) * smoothstep(0.58, 0.85, lSky);
    // Reject fine textured edges (tree branches / roofs) using local gradient check
    float localEdge = length(col - sampleBlur(uv, 2.2));
    float smoothSky = 1.0 - smoothstep(0.06, 0.18, localEdge);
    float skyMask = upperMask * smoothSky * clamp(blueSky + cloudSky * 0.75, 0.0, 1.0);
    vec3 deepSky = col * vec3(0.84, 0.92, 1.07);
    deepSky = mix(vec3(getLuma(deepSky)), deepSky, 1.24);
    col = mix(col, clamp(deepSky, 0.0, 1.0), skyMask * uSkyEnhancerAI * 0.78);
  }

  // 8. Light Depth (2025/2026: Near/Far Brightness + Warmth + Movable 3D Light Source)
  if (
    abs(uRelightNear) > 0.001 ||
    abs(uRelightFar) > 0.001 ||
    abs(uRelightWarmthNear) > 0.001 ||
    abs(uRelightWarmthFar) > 0.001 ||
    uRelightSpotStrength > 0.001
  ) {
    float split = clamp(0.15 + uRelightDepth * 0.70, 0.05, 0.95);
    float nearW = smoothstep(split - 0.25, split + 0.25, depthNear);
    float farW = 1.0 - nearW;
    col *= pow(2.0, uRelightNear * 0.85 * nearW + uRelightFar * 0.85 * farW);
    float warm = (uRelightWarmthNear * nearW + uRelightWarmthFar * farW) * 0.22;
    col.r *= (1.0 + warm);
    col.b *= (1.0 - warm);
    if (uRelightSpotStrength > 0.001) {
      vec2 asp = vec2(uTexSize.x / max(1.0, uTexSize.y), 1.0);
      float ld = length((uv - uRelightLightPos) * asp);
      float spot = exp(-ld * ld * 2.6) * (0.55 + 0.45 * nearW);
      col *= (1.0 + spot * uRelightSpotStrength * 0.75);
    }
  }

  // 9. Hue-Balanced Filmic S-Curve Contrast (preserves black/white endpoints & prevents skin oversaturation)
  if (abs(uContrast) > 0.001) {
    vec3 c01 = clamp(col, 0.0, 1.0);
    float l0 = clamp(getLuma(c01), 0.0, 1.0);
    if (uContrast > 0.0) {
      vec3 sRgb = c01 * c01 * (3.0 - 2.0 * c01);
      vec3 sRgb2 = sRgb * sRgb * (3.0 - 2.0 * sRgb);
      vec3 rgbTarget = uContrast > 0.5
        ? mix(sRgb, sRgb2, (uContrast - 0.5) * 2.0)
        : mix(c01, sRgb, uContrast * 2.0);
      float sL = l0 * l0 * (3.0 - 2.0 * l0);
      float sL2 = sL * sL * (3.0 - 2.0 * sL);
      float lTarget = uContrast > 0.5
        ? mix(sL, sL2, (uContrast - 0.5) * 2.0)
        : mix(l0, sL, uContrast * 2.0);
      vec3 lumaTarget = l0 > 0.004 ? clamp(c01 * (lTarget / l0), 0.0, 1.0) : rgbTarget;
      col = mix(lumaTarget, rgbTarget, 0.35);
    } else {
      // Inverse S-curve softens contrast while anchoring 0.0 black, 1.0 white, and color saturation
      vec3 sRgb = c01 * c01 * (3.0 - 2.0 * c01);
      col = clamp(mix(c01, sRgb, uContrast * 0.92), 0.0, 1.0);
    }
  }

  // 10. Skin-Protected Perceptual Vibrance & Gamut-Safe Saturation
  col = clamp(col, 0.0, 1.0);
  if (abs(uVibrance) > 0.001 || abs(uSaturation) > 0.001) {
    float l = getLuma(col);
    float sat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
    float skinProtect = uVibrance > 0.0 ? (1.0 - evalSkinMask(col) * 0.72) : 1.0;
    float vibScale = 1.0 + uVibrance * (1.0 - sat) * 0.72 * skinProtect;
    float totalSat = max(0.0, vibScale * (1.0 + uSaturation));
    float effSat = totalSat > 1.0
      ? 1.0 + (totalSat - 1.0) * (1.0 - 0.38 * sat * sat)
      : totalSat;
    col = clamp(mix(vec3(l), col, effSat), 0.0, 1.0);
  }

  // 10.5 Dynamic Range (DR100..DR400 highlight latitude & open shadows, hue & white-point preserving)
  if (uDynamicRange > 0.001) {
    float drL = clamp(getLuma(col), 0.0, 1.0);
    float hiLat = smoothstep(0.42, 0.82, drL) * (1.0 - 0.72 * smoothstep(0.88, 1.0, drL));
    float shLat = smoothstep(0.0, 0.07, drL) * (1.0 - smoothstep(0.08, 0.44, drL));
    float targetDrL = clamp(drL - 0.085 * uDynamicRange * hiLat + 0.028 * uDynamicRange * shLat, 0.0, 1.0);
    float drRatio = drL > 0.004 ? (targetDrL / drL) : 1.0;
    col = clamp(col * drRatio, 0.0, 1.0);
  }

  // 11. Film Profiles (Linear-Light Matrix + Smooth Hermite S-Curve + Clean Endpoints)
  if (uFilmStrength > 0.001) {
    vec3 fCol = col;
    if (uFilmIsMono > 0.5) {
      float m = clamp(dot(fCol, uFilmMonoWeights), 0.0, 1.0);
      // Smooth silver-gelatin Hermite S-curve (preserves deep monochrome shadow texture without hard black clipping)
      float mS = m * m * (3.0 - 2.0 * m);
      m = clamp(mix(m, mS, clamp((uFilmContrast - 1.0) * 1.85, -0.85, 0.95)), 0.0, 1.0);
      if (uFilmShadowLift >= 0.0) {
        m += uFilmShadowLift * pow(1.0 - m, 2.2);
      } else {
        m *= max(0.0, 1.0 + uFilmShadowLift * 2.2 * (1.0 - smoothstep(0.0, 0.45, m)));
      }
      float monoRoll = smoothstep(0.45, 0.86, m) * (1.0 - 0.55 * smoothstep(0.88, 1.0, m));
      m *= (1.0 - uFilmHighlightRolloff * 0.36 * monoRoll);
      m = clamp(m, 0.0, 1.0);
      fCol = vec3(m);
      if (uFilmSepia > 0.01) {
        float sepBell = 0.22 + 0.78 * clamp(4.0 * m * (1.0 - m), 0.0, 1.0);
        vec3 sepTint = vec3(0.068, 0.008, -0.095) * sepBell;
        fCol = clamp(fCol + sepTint * uFilmSepia, 0.0, 1.0);
      }
      // Monochrome Color Tint (WC: Warm/Cool -18..+18, MG: Magenta/Green -18..+18)
      if (abs(uMonoWc) > 0.001 || abs(uMonoMg) > 0.001) {
        float midMask = 4.0 * m * (1.0 - m);
        vec3 wcTint = vec3(uMonoWc * 0.085, uMonoWc * 0.015, -uMonoWc * 0.095);
        vec3 mgTint = vec3(uMonoMg * 0.055, -uMonoMg * 0.075, uMonoMg * 0.055);
        fCol = clamp(fCol + (wcTint + mgTint) * (0.30 + 0.70 * midMask), 0.0, 1.0);
      }
    } else {
      // 1) Color matrix in physically accurate linear light (row-sums = 1.0 preserve neutral white/gray)
      vec3 fLin = max(uFilmMatrix * srgb2lin(fCol), vec3(0.0));
      fCol = lin2srgb(clamp(fLin, 0.0, 1.0));

      // 2) Gamut-protected film saturation
      float fL0 = getLuma(fCol);
      float fCh = max(fCol.r, max(fCol.g, fCol.b)) - min(fCol.r, min(fCol.g, fCol.b));
      float effFilmSat = uFilmSat > 1.0
        ? 1.0 + (uFilmSat - 1.0) * (1.0 - 0.42 * fCh * fCh)
        : uFilmSat;
      fCol = clamp(mix(vec3(fL0), fCol, effFilmSat), 0.0, 1.0);

      // 3) Smooth filmic Hermite S-curve contrast (75% luma-preserving + 25% emulsion dye curve, zero hard clip)
      float fK = clamp((uFilmContrast - 1.0) * 1.85, -0.85, 0.95);
      float fl1 = clamp(getLuma(fCol), 0.0, 1.0);
      float flS = mix(fl1, fl1 * fl1 * (3.0 - 2.0 * fl1), fK);
      vec3 fRgbS = mix(fCol, fCol * fCol * (3.0 - 2.0 * fCol), fK);
      vec3 fLumaS = fl1 > 0.004 ? clamp(fCol * (flS / fl1), 0.0, 1.0) : fRgbS;
      fCol = mix(fLumaS, fRgbS, 0.25);

      // 4) Black-anchored toe / matte lift & white-preserving highlight roll-off
      float fl2 = clamp(getLuma(fCol), 0.0, 1.0);
      if (uFilmShadowLift >= 0.0) {
        fCol += uFilmShadowLift * pow(1.0 - fl2, 2.2);
      } else {
        fCol *= max(0.0, 1.0 + uFilmShadowLift * 2.2 * (1.0 - smoothstep(0.0, 0.48, fl2)));
      }
      float hiRoll = smoothstep(0.45, 0.85, fl2) * (1.0 - 0.58 * smoothstep(0.88, 1.0, fl2));
      fCol *= (1.0 - uFilmHighlightRolloff * 0.38 * hiRoll);

      // 5) Endpoint-clean shadow & highlight split tints (zero black-floor glow, zero white-clip cast)
      float shTintW = smoothstep(0.0, 0.08, fl2) * (1.0 - smoothstep(0.10, 0.52, fl2));
      float hiTintW = smoothstep(0.40, 0.80, fl2) * (1.0 - 0.68 * smoothstep(0.86, 1.0, fl2));
      vec3 shDelta = uFilmShadowTint - vec3(getLuma(uFilmShadowTint));
      vec3 hiDelta = uFilmHighlightTint - vec3(getLuma(uFilmHighlightTint));
      fCol += shDelta * shTintW + hiDelta * hiTintW;
    }
    col = mix(col, clamp(fCol, 0.0, 1.0), uFilmStrength);
  }

  // 12. Color Depth & Blue Depth (True-Chroma + Brightness Gate + Human Skin Protection)
  if (uColorChrome > 0.001) {
    vec3 c0 = clamp(col, 0.0, 1.0);
    float chroma = max(c0.r, max(c0.g, c0.b)) - min(c0.r, min(c0.g, c0.b));
    vec3 hsv = rgb2hsv(c0);
    float isBlueBand = smoothstep(0.50, 0.58, hsv.x) * (1.0 - smoothstep(0.68, 0.76, hsv.x));
    float skinSafe = 1.0 - evalSkinMask(c0) * 0.85;
    float brightGate = smoothstep(0.16, 0.48, hsv.z);
    float chromaMask = smoothstep(0.24, 0.78, chroma) * brightGate * (1.0 - isBlueBand) * skinSafe;
    hsv.z *= (1.0 - chromaMask * uColorChrome * 0.20);
    hsv.y = clamp(hsv.y * (1.0 + chromaMask * uColorChrome * 0.09 * (1.0 - hsv.y * 0.5)), 0.0, 1.0);
    col = hsv2rgb(hsv);
  }
  if (uColorChromeBlue > 0.001) {
    vec3 c0 = clamp(col, 0.0, 1.0);
    float chroma = max(c0.r, max(c0.g, c0.b)) - min(c0.r, min(c0.g, c0.b));
    vec3 hsv = rgb2hsv(c0);
    float blueHue = smoothstep(0.47, 0.56, hsv.x) * (1.0 - smoothstep(0.68, 0.77, hsv.x));
    float brightGate = smoothstep(0.18, 0.52, hsv.z);
    float blueMask = blueHue * smoothstep(0.14, 0.65, chroma) * brightGate;
    hsv.z *= (1.0 - blueMask * uColorChromeBlue * 0.24);
    hsv.y = clamp(hsv.y * (1.0 + blueMask * uColorChromeBlue * 0.16 * (1.0 - hsv.y * 0.45)), 0.0, 1.0);
    col = hsv2rgb(hsv);
  }

  // 13. Creative: Mood (.cube 3D LUT)
  if (uLutAmount > 0.001 && uLutSize > 1.5) {
    vec3 lutCol = applyCubeLut(col);
    col = mix(col, lutCol, uLutAmount);
  }

  // 14. Creative: Dramatic, Toning (Split Tone), Matte, Glow (Orton), Sunrays
  if (uDramaticAmount > 0.001) {
    vec3 dCol = mix(vec3(getLuma(col)), col, 1.0 - uDramaticAmount * 0.45);
    dCol = (dCol - 0.5) * (1.0 + uDramaticAmount * 0.48) + 0.5;
    col = mix(col, clamp(dCol, 0.0, 1.0), uDramaticAmount);
  }

  // Luminance-Locked Uniform-Energy Split Toning (Color Grading)
  if (uToneHiSat > 0.001 || uToneShSat > 0.001) {
    float l = clamp(getLuma(col), 0.0, 1.0);
    if (uToneShSat > 0.001) {
      vec3 shBase = hsv2rgb(vec3(uToneShHue / 360.0, 1.0, 1.0));
      vec3 shDelta = shBase - vec3(getLuma(shBase));
      float shNorm = max(0.25, max(abs(shDelta.r), max(abs(shDelta.g), abs(shDelta.b))));
      shDelta /= shNorm;
      float wSh = smoothstep(0.0, 0.07, l) * (1.0 - smoothstep(0.08, 0.58, l)) * uToneShSat * 0.22;
      col += shDelta * wSh;
    }
    if (uToneHiSat > 0.001) {
      vec3 hiBase = hsv2rgb(vec3(uToneHiHue / 360.0, 1.0, 1.0));
      vec3 hiDelta = hiBase - vec3(getLuma(hiBase));
      float hiNorm = max(0.25, max(abs(hiDelta.r), max(abs(hiDelta.g), abs(hiDelta.b))));
      hiDelta /= hiNorm;
      float wHi = smoothstep(0.40, 0.84, l) * (1.0 - 0.55 * smoothstep(0.88, 1.0, l)) * uToneHiSat * 0.22;
      col += hiDelta * wHi;
    }
    col = clamp(col, 0.0, 1.0);
  }

  if (uMatteAmount > 0.001) {
    // Lift blacks and softly compress highlights for vintage matte look
    col = mix(col, col * 0.82 + 0.09, uMatteAmount * 0.78);
  }

  if (uGlowAmount > 0.001) {
    // Smooth 12-tap Vogel Orton / Optical Glow
    vec3 bloom = sampleSoftBloom(uv, 12.0);
    float hi = smoothstep(0.42, 0.98, getLuma(bloom));
    vec3 orton = 1.0 - (1.0 - col) * (1.0 - bloom * hi * 0.85);
    col = mix(col, orton, uGlowAmount * 0.75);
  }

  if (uSunraysAmount > 0.001) {
    // Volumetric occluded sunrays: march 6 samples toward sun source so dark objects naturally block rays
    vec2 aspectScale = vec2(uTexSize.x / max(1.0, uTexSize.y), 1.0);
    vec2 d = (uv - uSunraysPos) * aspectScale;
    float dist = length(d);
    float ang = atan(d.y, d.x);
    float shafts = 0.60 + 0.40 * sin(ang * 14.0 + sin(ang * 5.0) * 1.6);
    float vis = 0.0;
    for (int s = 1; s <= 6; s++) {
      vec2 sampleUv = mix(uv, uSunraysPos, float(s) / 7.0);
      float sl = getLuma(texture(uImage, clamp(sampleUv, 0.0, 1.0)).rgb);
      vis += smoothstep(0.32, 0.82, sl);
    }
    vis /= 6.0;
    float falloff = exp(-dist * 2.2) * shafts * (0.28 + 0.72 * vis);
    vec3 sunCol = mix(vec3(1.0, 0.98, 0.92), vec3(1.0, 0.76, 0.42), uSunraysWarmth);
    col = clamp(col + sunCol * falloff * uSunraysAmount * 0.85, 0.0, 1.0);
  }

  // 14b. Landscape (Edge-Preserving Bilateral Dark-Channel Dehaze / Golden Hour / Skin-Safe Foliage) & Water / Twilight
  if (uDehaze > 0.001) {
    float minSelf = min(col.r, min(col.g, col.b));
    // Edge-preserving bilateral transmission estimate avoids dark/bright halos along mountains & skylines
    vec3 rawBi = sampleBilateral(uv, orig, 9.0, 0.16);
    float rawL = max(0.02, getLuma(orig));
    float blurRatio = clamp(getLuma(rawBi) / rawL, 0.70, 1.30);
    float darkCh = min(minSelf, clamp(minSelf * blurRatio, 0.0, 1.0));
    float t = clamp(1.0 - darkCh * uDehaze * 0.68, 0.30, 1.0);
    // Strictly neutral airlight prevents white clouds/snow from turning yellow-brown!
    vec3 airlight = vec3(0.96);
    vec3 recovered = (col - airlight * (1.0 - t)) / t;
    col = mix(col, clamp(recovered, 0.0, 1.0), 0.72);
    float dhSat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
    col = clamp(mix(vec3(getLuma(col)), col, 1.0 + uDehaze * 0.14 * (1.0 - dhSat * 0.5)), 0.0, 1.0);
  }
  if (uGoldenHour > 0.001) {
    float l = getLuma(col);
    vec3 gold = vec3(1.14, 1.02, 0.80);
    col = mix(col, clamp(col * gold + vec3(0.05, 0.02, -0.02) * l, 0.0, 1.0), uGoldenHour * 0.72);
  }
  if (uFoliageEnhancer > 0.001 || abs(uFoliageHue) > 0.001) {
    vec3 hsv = rgb2hsv(clamp(col, 0.0, 1.0));
    float skinGuard = 1.0 - evalSkinMask(col);
    float gMask = smoothstep(0.20, 0.26, hsv.x) * (1.0 - smoothstep(0.39, 0.45, hsv.x)) * smoothstep(0.14, 0.35, hsv.y) * skinGuard;
    hsv.x = fract(hsv.x + uFoliageHue * 0.06 * gMask);
    hsv.y = clamp(hsv.y * (1.0 + uFoliageEnhancer * 0.55 * gMask), 0.0, 1.0);
    hsv.z = clamp(hsv.z * (1.0 + uFoliageEnhancer * 0.14 * gMask), 0.0, 1.0);
    col = hsv2rgb(hsv);
  }
  if (uWaterEnhancer > 0.001) {
    vec3 hsv = rgb2hsv(clamp(col, 0.0, 1.0));
    float lower = smoothstep(0.38, 0.72, uv.y);
    // Strict aqua/blue water hue + exclude warm skin/sand/wood + require horizontal surface smoothness
    float aquaMask = smoothstep(0.46, 0.54, hsv.x) * (1.0 - smoothstep(0.66, 0.75, hsv.x)) * smoothstep(0.08, 0.25, hsv.y);
    vec2 hStep = vec2(3.0 / max(uTexSize.x, 1.0), 0.0);
    float hGrad = length(texture(uImage, uv + hStep).rgb - texture(uImage, uv - hStep).rgb);
    float smoothSurface = 1.0 - smoothstep(0.06, 0.20, hGrad);
    float wMask = lower * aquaMask * smoothSurface;
    vec3 richWater = col * vec3(0.84, 0.98, 1.08);
    richWater = (richWater - 0.5) * (1.0 + uWaterDepth * 0.35) + 0.5;
    col = mix(col, clamp(richWater, 0.0, 1.0), wMask * uWaterEnhancer * 0.80);
  }
  if (uTwilightAmount > 0.001) {
    float skyGrad = 1.0 - smoothstep(0.15, 0.85, uv.y);
    vec3 duskBlue = vec3(0.74, 0.82, 1.18);
    vec3 duskMagenta = vec3(1.14, 0.82, 1.12);
    vec3 twCol = mix(duskBlue, duskMagenta, uTwilightTint * 0.5 + 0.5);
    col = mix(col, clamp(col * twCol, 0.0, 1.0), (0.35 + 0.65 * skyGrad) * uTwilightAmount * 0.78);
  }

  // 14c. Creative: Magic Light AI (Star Glow on bright light sources) & Mystical
  if (uMagicLightAmount > 0.001) {
    float stepPx = (2.5 + uMagicLightSize * 8.0) / max(uTexSize.x, 1.0);
    vec3 star = vec3(0.0);
    for (int k = 1; k <= 4; k++) {
      float fk = float(k) * stepPx;
      vec3 c1 = texture(uImage, uv + vec2(fk, fk)).rgb;
      vec3 c2 = texture(uImage, uv + vec2(-fk, fk)).rgb;
      vec3 c3 = texture(uImage, uv + vec2(fk, -fk)).rgb;
      vec3 c4 = texture(uImage, uv + vec2(-fk, -fk)).rgb;
      float w = (1.0 - float(k) * 0.2) * 0.25;
      star += c1 * smoothstep(0.78, 0.98, getLuma(c1)) * w;
      star += c2 * smoothstep(0.78, 0.98, getLuma(c2)) * w;
      star += c3 * smoothstep(0.78, 0.98, getLuma(c3)) * w;
      star += c4 * smoothstep(0.78, 0.98, getLuma(c4)) * w;
    }
    col = clamp(col + star * uMagicLightAmount * 1.4, 0.0, 1.0);
  }
  if (uMysticalAmount > 0.001) {
    vec3 soft = sampleSoftBloom(uv, 14.0);
    vec3 myst = mix(col * soft * 1.65, 1.0 - (1.0 - col) * (1.0 - soft * 0.7), 0.52);
    col = mix(col, clamp(myst, 0.0, 1.0), uMysticalAmount * 0.75);
  }

  // 14d. Portrait: High Key & Studio Light
  if (uHighKeyAmount > 0.001) {
    vec3 hk = mix(col, vec3(1.0) - (vec3(1.0) - col) * 0.62, uHighKeyAmount * 0.72);
    hk = mix(vec3(getLuma(hk)), hk, 1.0 - uHighKeyAmount * 0.16);
    col = clamp(hk, 0.0, 1.0);
  }
  if (uStudioLightAmount > 0.001) {
    vec2 aspectS = vec2(uTexSize.x / max(1.0, uTexSize.y), 1.0);
    float d = length((uv - uStudioLightPos) * aspectS);
    float spot = exp(-d * d * 3.8);
    col = clamp(col * (1.0 + spot * uStudioLightAmount * 0.75 - (1.0 - spot) * uStudioLightAmount * 0.22), 0.0, 1.0);
  }

  // 14e. Professional: Color Harmony & Dodge/Burn
  if (uHarmonyBrilliance > 0.001 || abs(uHarmonyWarmth) > 0.001 || uHarmonyColorContrast > 0.001) {
    float l = getLuma(col);
    col = mix(vec3(l), col, 1.0 + uHarmonyBrilliance * 0.45);
    col.r *= (1.0 + uHarmonyWarmth * 0.14);
    col.b *= (1.0 - uHarmonyWarmth * 0.14);
    if (uHarmonyColorContrast > 0.001) {
      float warmCh = col.r - col.b;
      col *= (1.0 + warmCh * uHarmonyColorContrast * 0.25);
    }
    col = clamp(col, 0.0, 1.0);
  }
  if (uDodgeAmount > 0.001 || uBurnAmount > 0.001) {
    float l = getLuma(col);
    col *= pow(2.0, uDodgeAmount * 0.55 * smoothstep(0.3, 0.9, l) - uBurnAmount * 0.55 * (1.0 - smoothstep(0.1, 0.7, l)));
    col = clamp(col, 0.0, 1.0);
  }

  // 15. HSL & Tone Curves (exact half-texel center mapping: identity curve is 100% lossless!)
  col = applyHsl(col);
  col = clamp(col, 0.0, 1.0);
  float cR = texture(uCurveLut, vec2((col.r * 255.0 + 0.5) / 256.0, 0.5)).r;
  float cG = texture(uCurveLut, vec2((col.g * 255.0 + 0.5) / 256.0, 0.5)).g;
  float cB = texture(uCurveLut, vec2((col.b * 255.0 + 0.5) / 256.0, 0.5)).b;
  col = vec3(
    texture(uCurveLut, vec2((cR * 255.0 + 0.5) / 256.0, 0.5)).a,
    texture(uCurveLut, vec2((cG * 255.0 + 0.5) / 256.0, 0.5)).a,
    texture(uCurveLut, vec2((cB * 255.0 + 0.5) / 256.0, 0.5)).a
  );

  // 16. Tier 3: Local ONNX AI Mask adjustment (Subject / Sky / Background)
  if (uHasAiMask == 1 && (abs(uAiMaskExposure) > 0.001 || abs(uAiMaskSaturation) > 0.001)) {
    float am = texture(uAiMask, uv).r;
    vec3 localC = col * pow(2.0, uAiMaskExposure);
    localC = mix(vec3(getLuma(localC)), localC, max(0.0, 1.0 + uAiMaskSaturation));
    col = mix(col, clamp(localC, 0.0, 1.0), am);
  }

  // 17. Mask Tree Local Adjustments
  float overlayAlpha = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= uMaskCount) break;
    float m = evalMask(i, uv, getLuma(col));
    if (i == uHighlightMaskIdx) overlayAlpha = m;
    if (m > 0.001) {
      vec4 adj = uMaskAdjA[i];
      vec3 localCol = col;
      localCol.r *= (1.0 + adj.w * 0.22);
      localCol.b *= (1.0 - adj.w * 0.22);
      localCol *= pow(2.0, adj.x);
      localCol = (localCol - 0.5) * (1.0 + adj.y * 0.6) + 0.5;
      localCol = mix(vec3(getLuma(localCol)), localCol, max(0.0, 1.0 + adj.z));
      if (abs(uMaskClarity[i]) > 0.01) {
        vec3 avg = sampleBlur(uv, 2.5);
        localCol += (localCol - avg) * uMaskClarity[i] * 0.5;
      }
      col = mix(col, clamp(localCol, 0.0, 1.0), m);
    }
  }

  // 18. Atmosphere 2.0 (3D Depth Map aware volumetric fog)
  if (uAtmosphereAmount > 0.001) {
    float fogGrad;
    if (uHasDepthMap == 1) {
      fogGrad = smoothstep(1.0 - clamp(uAtmosphereDepth, 0.1, 0.98), 1.0, depthFar);
    } else {
      float horizon = clamp(0.25 + uAtmosphereDepth * 0.65, 0.1, 0.95);
      fogGrad = (1.0 - smoothstep(0.0, horizon, uv.y)) * 0.8 + 0.2;
    }
    float fogFactor = clamp(fogGrad * uAtmosphereAmount * 0.72, 0.0, 0.88);
    vec3 fogColor = vec3(uAtmosphereLightness) * vec3(0.96, 0.98, 1.02);
    col = mix(col, fogColor, fogFactor);
  }

  // 19. Layers / Overlay Blend
  if (uHasOverlay == 1 && uOverlayOpacity > 0.001) {
    vec4 ov = texture(uOverlayTex, uv);
    vec3 blended = blendOverlayColor(col, ov.rgb, uOverlayBlend);
    col = mix(col, clamp(blended, 0.0, 1.0), uOverlayOpacity * ov.a);
  }

  // 20. Authentic Silver-Halide Film Grain (isotropic multi-angle micro-crystals + optical density modulation:
  // eliminates axis-aligned value-noise grid blotches & muddy additive shadow fog)
  if (uGrainEffect > 0.001) {
    float maxVp = max(uTexSize.x, uTexSize.y);
    float refLong = maxVp < 900.0 ? maxVp * 1.25 : 2200.0;
    vec2 filmRes = uTexSize.x >= uTexSize.y
      ? vec2(refLong, refLong * (uTexSize.y / max(1.0, uTexSize.x)))
      : vec2(refLong * (uTexSize.x / max(1.0, uTexSize.y)), refLong);

    // Grain size controls crystal scale: Small (0.0) = crisp fine ISO 400, Large (1.0) = tactile pushed ISO 3200
    float crystalScale = mix(0.82, 2.05, uGrainSize);
    vec2 pBase = (vUv * filmRes) / crystalScale;

    // Non-orthogonal rotation matrices break all horizontal/vertical grid alignment
    const mat2 rot37 = mat2(0.7986355, -0.6018150, 0.6018150, 0.7986355);
    const mat2 rot71 = mat2(0.3255682, -0.9455186, 0.9455186, 0.3255682);

    // 1) Crisp Gaussian-approximated micro-crystals (central limit theorem via 3 rotated high-freq layers)
    vec2 pFine1 = pBase * 1.35;
    vec2 pFine2 = rot37 * (pBase * 1.12) + vec2(37.1, 17.3);
    vec2 pFine3 = rot71 * (pBase * 0.92) + vec2(19.4, 73.8);
    float g1 = smoothNoise2D(pFine1) - 0.5;
    float g2 = smoothNoise2D(pFine2) - 0.5;
    float g3 = smoothNoise2D(pFine3) - 0.5;
    float crispCrystal = (g1 + g2 + g3) * 1.15;

    // 2) Subtle organic silver clump (rotated 71 deg, low weight so skies/skin never turn muddy)
    float clump = (smoothNoise2D(rot71 * (pBase * 0.54) + vec2(61.3, 29.7)) - 0.5) * 1.6;
    float clumpMix = mix(0.08, 0.22, uGrainSize);
    float lumaGrain = mix(crispCrystal, clump, clumpMix);

    // 3) Subtle RGB dye-cloud micro-variation for color film (0% on monochrome for pure silver B&W)
    float isColor = 1.0 - clamp(uFilmIsMono, 0.0, 1.0);
    vec3 chromaGrain = vec3(
      smoothNoise2D(pFine2 + vec2(11.3, 5.7)) - 0.5,
      0.0,
      smoothNoise2D(pFine3 + vec2(23.9, 41.1)) - 0.5
    ) * (0.22 * isColor);
    vec3 grainVec = vec3(lumaGrain) + chromaGrain;

    // Authentic silver-halide emulsion tone curve: peaks in midtones/upper-shadows, clean in pure black & highlights
    float l = clamp(getLuma(col), 0.0, 1.0);
    float shadowMask = smoothstep(0.015, 0.20, l);
    float highlightMask = 1.0 - smoothstep(0.72, 0.995, l);
    float emulsionMask = shadowMask * highlightMask;

    // Optical-density (soft-light-like) modulation preserves contrast & color richness instead of gray additive fog
    float strength = uGrainEffect * mix(0.095, 0.135, uGrainSize);
    vec3 densityScale = mix(vec3(0.55), 0.45 + 1.15 * col * (1.0 - 0.45 * col), 0.75);
    col = clamp(col + grainVec * densityScale * (strength * emulsionMask), 0.0, 1.0);
  }

  // 21. Post-Crop Optical Cos^4 Vignette (centered on cropped/rotated frame & symmetric for portrait/landscape)
  if (abs(uVignetteAmount) > 0.001) {
    vec2 vigUv = uCropEditing == 1
      ? (vUv - uCropRect.xy) / max(vec2(0.05), uCropRect.zw)
      : vUv;
    float asp = uTexSize.x / max(1.0, uTexSize.y);
    vec2 aspScale = asp >= 1.0
      ? vec2(mix(1.0, asp, 0.35), 1.0)
      : vec2(1.0, mix(1.0, 1.0 / max(0.2, asp), 0.35));
    vec2 d = (vigUv - 0.5) * 2.0 * aspScale;
    float dist = length(d);
    float inner = mix(0.25, 0.98, uVignetteSize);
    float feather = max(0.12, uVignetteFeather * 0.90);
    float vig = smoothstep(inner, inner + feather, dist);
    float cos4 = vig * vig;
    if (uVignetteAmount < 0.0) {
      vec3 lin = srgb2lin(clamp(col, 0.0, 1.0));
      lin *= pow(2.0, uVignetteAmount * cos4 * 2.2);
      col = lin2srgb(lin);
    } else {
      col = mix(col, vec3(1.0), uVignetteAmount * cos4 * 0.62);
    }
  }

  col = clamp(col, 0.0, 1.0);
  if (overlayAlpha > 0.01) {
    col = mix(col, vec3(0.95, 0.22, 0.32), overlayAlpha * 0.45);
  }
  // Dim exterior outside crop box while editing crop (gray-out)
  if (uCropEditing == 1) {
    bool inside =
      vUv.x >= uCropRect.x &&
      vUv.x <= uCropRect.x + uCropRect.z &&
      vUv.y >= uCropRect.y &&
      vUv.y <= uCropRect.y + uCropRect.w;
    if (!inside) {
      col *= 0.24;
    }
  }
  outColor = vec4(col, 1.0);
}
`;

export interface HistogramData {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
}

const HSL_ORDER: HSLColorKey[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'aqua',
  'blue',
  'purple',
  'magenta',
];

const BLEND_MODE_MAP: Record<EditParams['overlayBlendMode'], number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  softlight: 4,
};

export class WebGLProcessor {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private imageTex: WebGLTexture;
  private curveTex: WebGLTexture;
  private cubeLutTex: WebGLTexture;
  private overlayTex: WebGLTexture;
  private depthTex: WebGLTexture;
  private aiMaskTex: WebGLTexture;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private texWidth = 1;
  private texHeight = 1;
  private hasImage = false;
  private lutSize = 16;
  private hasCustomLut = false;
  private hasOverlay = false;
  private hasDepthMap = false;
  private hasAiMask = false;
  private lastCurvesRef: EditParams['curves'] | null = null;
  private histCanvas: HTMLCanvasElement;
  private histCtx: CanvasRenderingContext2D | null;
  private uniforms = new Map<string, WebGLUniformLocation | null>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      antialias: false,
      premultipliedAlpha: false,
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported on this system.');
    }
    this.gl = gl;
    this.program = this.createProgram(VERTEX_SHADER, FRAGMENT_SHADER);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const posLoc = gl.getAttribLocation(this.program, 'aPos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;
    this.vbo = buf;

    this.imageTex = this.createTex();
    this.curveTex = this.createTex();
    this.cubeLutTex = this.createTex();
    this.overlayTex = this.createTex();
    this.depthTex = this.createTex();
    this.aiMaskTex = this.createTex();

    // Initialize safe 1x1 dummy textures and identity LUT
    this.uploadSolidPixel(this.overlayTex, 0, 0, 0, 0);
    this.uploadSolidPixel(this.depthTex, 128, 128, 128, 255);
    this.uploadSolidPixel(this.aiMaskTex, 0, 0, 0, 255);
    this.setCubeLut(createIdentityLut(), false);

    // Reusable tiny 2D canvas for ultra-fast histogram sampling
    this.histCanvas = document.createElement('canvas');
    this.histCanvas.width = 64;
    this.histCanvas.height = 42;
    this.histCtx = this.histCanvas.getContext('2d', { willReadFrequently: true });
  }

  private createTex(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private uploadSolidPixel(tex: WebGLTexture, r: number, g: number, b: number, a: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([r, g, b, a])
    );
  }

  private compileShader(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${info}`);
    }
    return shader;
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog);
      throw new Error(`Program link error: ${info}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  private loc(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) {
      this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    }
    return this.uniforms.get(name) ?? null;
  }

  /**
   * Uploads image texture. Pass maxPreviewDim (e.g. 1440) during interactive editing
   * to keep 60fps GPU rendering silky smooth; omit or pass 0 for full-res export.
   */
  public setImage(img: HTMLImageElement | HTMLCanvasElement, maxPreviewDim = 0): void {
    const gl = this.gl;
    const natW = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
    const natH = img instanceof HTMLImageElement ? img.naturalHeight : img.height;

    let uploadSource: HTMLImageElement | HTMLCanvasElement = img;
    let w = natW;
    let h = natH;

    if (maxPreviewDim > 0 && Math.max(natW, natH) > maxPreviewDim) {
      const s = maxPreviewDim / Math.max(natW, natH);
      w = Math.max(1, Math.round(natW * s));
      h = Math.max(1, Math.round(natH * s));
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      const ctx = tmp.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        uploadSource = tmp;
      }
    }

    this.texWidth = w;
    this.texHeight = h;
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
    this.hasImage = true;
  }

  public setCubeLut(lut: ParsedCubeLut | null, isCustom = true): void {
    const gl = this.gl;
    const active = lut ?? createIdentityLut();
    this.lutSize = active.size;
    this.hasCustomLut = Boolean(lut && isCustom);
    gl.bindTexture(gl.TEXTURE_2D, this.cubeLutTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      active.width,
      active.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      active.data
    );
  }

  public setOverlayImage(img: HTMLImageElement | null): void {
    const gl = this.gl;
    if (!img) {
      this.hasOverlay = false;
      this.uploadSolidPixel(this.overlayTex, 0, 0, 0, 0);
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.hasOverlay = true;
  }

  public setDepthMapImage(img: HTMLImageElement | null): void {
    const gl = this.gl;
    if (!img) {
      this.hasDepthMap = false;
      this.uploadSolidPixel(this.depthTex, 128, 128, 128, 255);
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.hasDepthMap = true;
  }

  public setAiMaskImage(img: HTMLImageElement | null): void {
    const gl = this.gl;
    if (!img) {
      this.hasAiMask = false;
      this.uploadSolidPixel(this.aiMaskTex, 0, 0, 0, 255);
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.aiMaskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.hasAiMask = true;
  }

  public render(
    edits: EditParams,
    options?: {
      exif?: ExifMetadata | null;
      splitPos?: number;
      showOriginal?: boolean;
      highlightMaskId?: string | null;
      cropEditing?: boolean;
      outputWidth?: number;
      outputHeight?: number;
      draftScale?: number;
    }
  ): void {
    if (!this.hasImage) return;
    const gl = this.gl;

    const crop = edits.cropRect ?? { x: 0, y: 0, w: 1, h: 1 };
    const isCropEditing = Boolean(options?.cropEditing);
    const quarterTurns = ((((edits.rotate90 ?? 0) / 90) % 4) + 4) % 4;
    const isSwapped = quarterTurns === 1 || quarterTurns === 3;
    const baseW = isSwapped ? this.texHeight : this.texWidth;
    const baseH = isSwapped ? this.texWidth : this.texHeight;

    let targetW = options?.outputWidth ?? baseW;
    let targetH = options?.outputHeight ?? baseH;
    if (!isCropEditing) {
      const croppedW = Math.max(1, Math.round(baseW * crop.w));
      const croppedH = Math.max(1, Math.round(baseH * crop.h));
      if (options?.outputWidth && options?.outputHeight) {
        const cropAspect = croppedW / croppedH;
        const maxSide = Math.max(options.outputWidth, options.outputHeight);
        if (cropAspect >= 1) {
          targetW = maxSide;
          targetH = Math.max(1, Math.round(maxSide / cropAspect));
        } else {
          targetH = maxSide;
          targetW = Math.max(1, Math.round(maxSide * cropAspect));
        }
      } else {
        targetW = croppedW;
        targetH = croppedH;
      }
    }
    if (options?.draftScale && options.draftScale > 0.2 && options.draftScale < 1.0) {
      targetW = Math.max(64, Math.round(targetW * options.draftScale));
      targetH = Math.max(64, Math.round(targetH * options.draftScale));
    }

    // Clamp to safe WebGL drawingBuffer / renderbuffer limit while preserving exact aspect ratio
    // so Chromium/ANGLE NEVER silently clamps drawingBufferWidth and shifts/crops the viewport!
    const maxRb = Math.min(
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096,
      gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096,
      8192
    );
    const maxDim = Math.max(targetW, targetH);
    if (maxDim > maxRb) {
      const s = maxRb / maxDim;
      targetW = Math.max(1, Math.round(targetW * s));
      targetH = Math.max(1, Math.round(targetH * s));
    }

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    // Always use actual drawingBuffer dimensions (guards against silent browser framebuffer clamping)
    const vpW = gl.drawingBufferWidth || targetW;
    const vpH = gl.drawingBufferHeight || targetH;
    gl.viewport(0, 0, vpW, vpH);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    // Bind textures
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(this.loc('uImage'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    if (this.lastCurvesRef !== edits.curves) {
      const lutData = buildCurvesLutTextureData(edits.curves);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutData);
      this.lastCurvesRef = edits.curves;
    }
    gl.uniform1i(this.loc('uCurveLut'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.cubeLutTex);
    gl.uniform1i(this.loc('uCubeLut'), 2);
    gl.uniform1f(this.loc('uLutSize'), this.lutSize);
    gl.uniform1f(this.loc('uLutAmount'), this.hasCustomLut ? edits.lutAmount / 100 : 0);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.uniform1i(this.loc('uOverlayTex'), 3);
    gl.uniform1i(this.loc('uHasOverlay'), this.hasOverlay ? 1 : 0);
    gl.uniform1i(this.loc('uOverlayBlend'), BLEND_MODE_MAP[edits.overlayBlendMode] ?? 0);
    gl.uniform1f(this.loc('uOverlayOpacity'), edits.overlayOpacity / 100);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.uniform1i(this.loc('uDepthMap'), 4);
    gl.uniform1i(this.loc('uHasDepthMap'), this.hasDepthMap ? 1 : 0);

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.aiMaskTex);
    gl.uniform1i(this.loc('uAiMask'), 5);
    gl.uniform1i(this.loc('uHasAiMask'), this.hasAiMask ? 1 : 0);
    gl.uniform1f(this.loc('uAiMaskExposure'), edits.aiMaskExposure);
    gl.uniform1f(this.loc('uAiMaskSaturation'), edits.aiMaskSaturation / 100);

    gl.uniform2f(this.loc('uTexSize'), vpW, vpH);
    gl.uniform2f(this.loc('uSrcSize'), this.texWidth, this.texHeight);
    gl.uniform1f(this.loc('uSplitPos'), options?.splitPos ?? -1);
    gl.uniform1i(this.loc('uShowOriginal'), options?.showOriginal ? 1 : 0);

    // Transform & Lens
    gl.uniform1f(this.loc('uRotationRad'), (edits.rotation * Math.PI) / 180);
    gl.uniform1i(this.loc('uRotate90'), quarterTurns);
    gl.uniform1f(this.loc('uFlipH'), edits.flipH ? 1 : 0);
    gl.uniform1f(this.loc('uFlipV'), edits.flipV ? 1 : 0);
    gl.uniform4f(this.loc('uCropRect'), crop.x, crop.y, crop.w, crop.h);
    gl.uniform1i(this.loc('uCropEditing'), isCropEditing ? 1 : 0);
    gl.uniform1f(this.loc('uLensDistortion'), edits.lensDistortion / 100);
    gl.uniform1f(this.loc('uLensCA'), edits.lensChromaticAberration / 100);
    const lp = resolveLensProfileUniforms(edits, options?.exif);
    gl.uniform4f(this.loc('uLensProfDist'), lp.a, lp.b, lp.c, lp.autoScale);
    gl.uniform4f(this.loc('uLensProfVig'), lp.k1, lp.k2, lp.k3, lp.vigAmt);
    gl.uniform2f(this.loc('uLensProfCA'), lp.tcaR, lp.tcaB);
    gl.uniform1i(this.loc('uFujiDistN'), lp.fujiDistN);
    gl.uniform1fv(this.loc('uFujiDistK'), lp.fujiDistK);
    gl.uniform1fv(this.loc('uFujiDistV'), lp.fujiDistV);
    gl.uniform1f(this.loc('uFujiDistScale'), lp.fujiDistScale);
    gl.uniform1i(this.loc('uFujiVigN'), lp.fujiVigN);
    gl.uniform1fv(this.loc('uFujiVigK'), lp.fujiVigK);
    gl.uniform1fv(this.loc('uFujiVigV'), lp.fujiVigV);
    gl.uniform1f(this.loc('uFujiVigAmt'), lp.fujiVigAmt);
    gl.uniform1i(this.loc('uFujiCaN'), lp.fujiCaN);
    gl.uniform1fv(this.loc('uFujiCaK'), lp.fujiCaK);
    gl.uniform1fv(this.loc('uFujiCaR'), lp.fujiCaR);
    gl.uniform1fv(this.loc('uFujiCaB'), lp.fujiCaB);

    // Develop RAW
    gl.uniform1f(this.loc('uExposure'), edits.exposure);
    gl.uniform1f(this.loc('uContrast'), edits.contrast / 100);
    gl.uniform1f(this.loc('uHighlights'), edits.highlights / 100);
    gl.uniform1f(this.loc('uShadows'), edits.shadows / 100);
    gl.uniform1f(this.loc('uWhites'), edits.whites / 100);
    gl.uniform1f(this.loc('uBlacks'), edits.blacks / 100);
    gl.uniform1f(this.loc('uTemperature'), edits.temperature / 100);
    gl.uniform1f(this.loc('uTint'), edits.tint / 100);
    gl.uniform1f(this.loc('uVibrance'), edits.vibrance / 100);
    gl.uniform1f(this.loc('uSaturation'), edits.saturation / 100);

    // Supercontrast & Details
    gl.uniform1f(this.loc('uSuperHi'), edits.supercontrastHighlights / 100);
    gl.uniform1f(this.loc('uSuperMid'), edits.supercontrastMidtones / 100);
    gl.uniform1f(this.loc('uSuperSh'), edits.supercontrastShadows / 100);
    gl.uniform1f(this.loc('uDetSmall'), edits.detailsSmall / 100);
    gl.uniform1f(this.loc('uDetMed'), edits.detailsMedium / 100);
    gl.uniform1f(this.loc('uDetLarge'), edits.detailsLarge / 100);

    // Film Profiles
    const spec = FILM_SIMULATION_MAP[edits.filmSimulation] ?? FILM_SIMULATION_MAP.none;
    const effFilmStrength = edits.filmSimulation === 'none' ? 0 : edits.filmStrength / 100;
    gl.uniform1f(this.loc('uFilmStrength'), effFilmStrength);
    const drVal = Math.max(100, Math.min(400, edits.dynamicRange ?? 100));
    gl.uniform1f(this.loc('uDynamicRange'), (drVal - 100) / 300);
    gl.uniform1f(this.loc('uFilmSat'), spec.saturation);
    gl.uniform1f(this.loc('uFilmContrast'), spec.contrast);
    gl.uniform1f(this.loc('uFilmShadowLift'), spec.shadowLift);
    gl.uniform1f(this.loc('uFilmHighlightRolloff'), spec.highlightRolloff);
    gl.uniformMatrix3fv(this.loc('uFilmMatrix'), true, spec.colorMatrix);
    gl.uniform3fv(this.loc('uFilmShadowTint'), spec.shadowTint);
    gl.uniform3fv(this.loc('uFilmHighlightTint'), spec.highlightTint);
    gl.uniform1f(this.loc('uFilmIsMono'), spec.isMono ? 1 : 0);
    gl.uniform3fv(this.loc('uFilmMonoWeights'), spec.monoWeights);
    gl.uniform1f(this.loc('uFilmSepia'), spec.sepiaAmount);
    gl.uniform1f(this.loc('uMonoWc'), (edits.monoWc ?? 0) / 18);
    gl.uniform1f(this.loc('uMonoMg'), (edits.monoMg ?? 0) / 18);
    gl.uniform1f(this.loc('uFilmFineMicro'), spec.fineMicroContrast * effFilmStrength);
    gl.uniform1f(this.loc('uGrainEffect'), edits.grainEffect / 100);
    gl.uniform1f(this.loc('uGrainSize'), edits.grainSize / 100);
    gl.uniform1f(this.loc('uColorChrome'), edits.colorChromeEffect / 100);
    gl.uniform1f(this.loc('uColorChromeBlue'), edits.colorChromeBlue / 100);
    gl.uniform1f(this.loc('uWbShiftR'), edits.wbShiftR);
    gl.uniform1f(this.loc('uWbShiftB'), edits.wbShiftB);

    // Creative AI Tools & Light Depth
    gl.uniform1f(this.loc('uAccentAI'), edits.accentAI / 100);
    gl.uniform1f(this.loc('uSkyEnhancerAI'), edits.skyEnhancerAI / 100);
    gl.uniform1f(this.loc('uStructureAI'), edits.structureAI / 100);
    gl.uniform1f(this.loc('uStructureBoost'), edits.structureBoost / 100);
    gl.uniform1f(this.loc('uAtmosphereAmount'), edits.atmosphereAmount / 100);
    gl.uniform1f(this.loc('uAtmosphereDepth'), edits.atmosphereDepth / 100);
    gl.uniform1f(this.loc('uAtmosphereLightness'), edits.atmosphereLightness / 100);
    const bokehShapeCode =
      edits.bokehShape === 'hexagon'
        ? 1
        : edits.bokehShape === 'ring'
          ? 2
          : edits.bokehShape === 'star'
            ? 3
            : 0;
    gl.uniform1f(this.loc('uBokehAmount'), edits.bokehAmount / 100);
    gl.uniform2f(this.loc('uBokehFocus'), edits.bokehFocusX, edits.bokehFocusY);
    gl.uniform1f(this.loc('uBokehRadius'), edits.bokehFocusRadius);
    gl.uniform1i(this.loc('uBokehShape'), bokehShapeCode);
    gl.uniform1f(this.loc('uRelightNear'), edits.relightNear / 100);
    gl.uniform1f(this.loc('uRelightFar'), edits.relightFar / 100);
    gl.uniform1f(this.loc('uRelightDepth'), edits.relightDepth / 100);
    gl.uniform1f(this.loc('uRelightWarmthNear'), edits.relightWarmthNear / 100);
    gl.uniform1f(this.loc('uRelightWarmthFar'), edits.relightWarmthFar / 100);
    gl.uniform2f(this.loc('uRelightLightPos'), edits.relightLightX, edits.relightLightY);
    gl.uniform1f(this.loc('uRelightSpotStrength'), edits.relightSpotStrength / 100);

    // Creative
    gl.uniform1f(this.loc('uSunraysAmount'), edits.sunraysAmount / 100);
    gl.uniform2f(this.loc('uSunraysPos'), edits.sunraysX, edits.sunraysY);
    gl.uniform1f(this.loc('uSunraysWarmth'), edits.sunraysWarmth / 100);
    gl.uniform1f(this.loc('uDramaticAmount'), edits.dramaticAmount / 100);
    gl.uniform1f(this.loc('uMatteAmount'), edits.matteAmount / 100);
    gl.uniform1f(this.loc('uGlowAmount'), edits.glowAmount / 100);
    gl.uniform1f(this.loc('uToneHiHue'), edits.toningHighlightHue);
    gl.uniform1f(this.loc('uToneHiSat'), edits.toningHighlightSat / 100);
    gl.uniform1f(this.loc('uToneShHue'), edits.toningShadowHue);
    gl.uniform1f(this.loc('uToneShSat'), edits.toningShadowSat / 100);

    // Extended Tools
    gl.uniform1f(this.loc('uDehaze'), edits.dehaze / 100);
    gl.uniform1f(this.loc('uGoldenHour'), edits.goldenHour / 100);
    gl.uniform1f(this.loc('uFoliageEnhancer'), edits.foliageEnhancer / 100);
    gl.uniform1f(this.loc('uFoliageHue'), edits.foliageHue / 100);
    gl.uniform1f(this.loc('uWaterEnhancer'), edits.waterEnhancer / 100);
    gl.uniform1f(this.loc('uWaterDepth'), edits.waterDepth / 100);
    gl.uniform1f(this.loc('uTwilightAmount'), edits.twilightAmount / 100);
    gl.uniform1f(this.loc('uTwilightTint'), edits.twilightTint / 100);
    gl.uniform1f(this.loc('uMagicLightAmount'), edits.magicLightAmount / 100);
    gl.uniform1f(this.loc('uMagicLightSize'), edits.magicLightSize / 100);
    gl.uniform1f(this.loc('uMysticalAmount'), edits.mysticalAmount / 100);
    gl.uniform1f(this.loc('uBlurAmount'), edits.blurAmount / 100);
    gl.uniform1f(this.loc('uBlurTiltShift'), edits.blurTiltShift / 100);
    gl.uniform1f(this.loc('uHighKeyAmount'), edits.highKeyAmount / 100);
    gl.uniform1f(this.loc('uSkinSmooth'), edits.skinSmooth / 100);
    gl.uniform1f(this.loc('uSkinShine'), edits.skinShineRemoval / 100);
    gl.uniform1f(this.loc('uStudioLightAmount'), edits.studioLightAmount / 100);
    gl.uniform2f(this.loc('uStudioLightPos'), edits.studioLightX, edits.studioLightY);
    gl.uniform1f(this.loc('uHarmonyBrilliance'), edits.harmonyBrilliance / 100);
    gl.uniform1f(this.loc('uHarmonyWarmth'), edits.harmonyWarmth / 100);
    gl.uniform1f(this.loc('uHarmonyColorContrast'), edits.harmonyColorContrast / 100);
    gl.uniform1f(this.loc('uDodgeAmount'), edits.dodgeAmount / 100);
    gl.uniform1f(this.loc('uBurnAmount'), edits.burnAmount / 100);

    // Detail & Finishing
    gl.uniform1f(this.loc('uSharpness'), edits.sharpness / 100);
    gl.uniform1f(this.loc('uDenoise'), edits.denoise / 100);
    gl.uniform1f(this.loc('uVignetteAmount'), edits.vignetteAmount / 100);
    gl.uniform1f(this.loc('uVignetteSize'), edits.vignetteSize / 100);
    gl.uniform1f(this.loc('uVignetteFeather'), edits.vignetteFeather / 100);

    // HSL
    const hslArr = new Float32Array(8 * 3);
    HSL_ORDER.forEach((k, idx) => {
      const ch = edits.hsl[k];
      hslArr[idx * 3 + 0] = ch.hue / 100;
      hslArr[idx * 3 + 1] = ch.saturation / 100;
      hslArr[idx * 3 + 2] = ch.luminance / 100;
    });
    gl.uniform3fv(this.loc('uHsl'), hslArr);

    // Masks
    const activeMasks = edits.masks.filter((m) => m.enabled).slice(0, 6);
    gl.uniform1i(this.loc('uMaskCount'), activeMasks.length);
    const hlIdx = options?.highlightMaskId
      ? activeMasks.findIndex((m) => m.id === options.highlightMaskId)
      : -1;
    gl.uniform1i(this.loc('uHighlightMaskIdx'), hlIdx);

    const metaArr = new Float32Array(6 * 4);
    const geomArr = new Float32Array(6 * 4);
    const adjArr = new Float32Array(6 * 4);
    const clarityArr = new Float32Array(6);

    activeMasks.forEach((m, i) => {
      const typeCode = m.type === 'linear' ? 0 : m.type === 'radial' ? 1 : 2;
      metaArr[i * 4 + 0] = typeCode;
      metaArr[i * 4 + 1] = m.inverted ? 1 : 0;
      metaArr[i * 4 + 2] = m.opacity / 100;
      metaArr[i * 4 + 3] = m.feather / 100;

      if (m.type === 'linear') {
        geomArr[i * 4 + 0] = m.startX;
        geomArr[i * 4 + 1] = m.startY;
        geomArr[i * 4 + 2] = m.endX;
        geomArr[i * 4 + 3] = m.endY;
      } else if (m.type === 'radial') {
        geomArr[i * 4 + 0] = m.centerX;
        geomArr[i * 4 + 1] = m.centerY;
        geomArr[i * 4 + 2] = m.radiusX;
        geomArr[i * 4 + 3] = m.radiusY;
      } else {
        geomArr[i * 4 + 0] = m.lumaMin / 100;
        geomArr[i * 4 + 1] = m.lumaMax / 100;
      }

      adjArr[i * 4 + 0] = m.exposure;
      adjArr[i * 4 + 1] = m.contrast / 100;
      adjArr[i * 4 + 2] = m.saturation / 100;
      adjArr[i * 4 + 3] = m.temperature / 100;
      clarityArr[i] = m.clarity / 100;
    });

    gl.uniform4fv(this.loc('uMaskMeta'), metaArr);
    gl.uniform4fv(this.loc('uMaskGeom'), geomArr);
    gl.uniform4fv(this.loc('uMaskAdjA'), adjArr);
    gl.uniform1fv(this.loc('uMaskClarity'), clarityArr);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  public computeHistogram(): HistogramData {
    const r = new Array<number>(64).fill(0);
    const g = new Array<number>(64).fill(0);
    const b = new Array<number>(64).fill(0);
    const luma = new Array<number>(64).fill(0);

    if (!this.hasImage || !this.histCtx) return { r, g, b, luma };

    const sampleW = this.histCanvas.width;
    const sampleH = this.histCanvas.height;
    this.histCtx.drawImage(this.canvas, 0, 0, sampleW, sampleH);
    const pixels = this.histCtx.getImageData(0, 0, sampleW, sampleH).data;

    for (let i = 0; i < pixels.length; i += 4) {
      const rv = pixels[i];
      const gv = pixels[i + 1];
      const bv = pixels[i + 2];
      const lv = (rv * 54 + gv * 183 + bv * 19) >> 8;
      r[rv >> 2]++;
      g[gv >> 2]++;
      b[bv >> 2]++;
      luma[lv >> 2]++;
    }

    const maxVal = Math.max(1, ...r, ...g, ...b, ...luma);
    return {
      r: r.map((v) => v / maxVal),
      g: g.map((v) => v / maxVal),
      b: b.map((v) => v / maxVal),
      luma: luma.map((v) => v / maxVal),
    };
  }

  public dispose(releaseContext = true): void {
    const gl = this.gl;
    gl.deleteTexture(this.imageTex);
    gl.deleteTexture(this.curveTex);
    gl.deleteTexture(this.cubeLutTex);
    gl.deleteTexture(this.overlayTex);
    gl.deleteTexture(this.depthTex);
    gl.deleteTexture(this.aiMaskTex);
    gl.deleteProgram(this.program);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    if (releaseContext) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }
}
