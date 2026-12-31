import { createDefaultEdits, type EditParams } from '../types/photo';

export interface ToolMeta {
  info: string;
  infoEn?: string;
  keys: Array<keyof EditParams>;
}

export const TOOL_META: Record<string, ToolMeta> = {
  crop: {
    info: 'アスペクト比・切り抜き範囲・90°回転・傾き補正・反転を調整します。',
    infoEn: 'Adjust aspect ratio, crop area, 90° rotation, straighten, and flip.',
    keys: ['rotation', 'rotate90', 'aspectRatio', 'cropRect', 'flipH', 'flipV'],
  },
  fuji_film: {
    info: 'フィルムプロファイルとダイナミックレンジ・色の深み・グレイン・WBシフトを調整します。',
    infoEn: 'Adjust film profile, dynamic range, color depth, grain, and WB shift.',
    keys: [
      'filmSimulation',
      'filmStrength',
      'dynamicRange',
      'colorChromeEffect',
      'colorChromeBlue',
      'grainEffect',
      'grainSize',
      'wbShiftR',
      'wbShiftB',
    ],
  },
  noiseless_ai: {
    info: '高ISO撮影時のざらつきをエッジを保ったまま低減します。',
    infoEn: 'Reduce high-ISO noise while preserving fine edges.',
    keys: ['denoise'],
  },
  supersharp_ai: {
    info: '被写体の輪郭と解像感をくっきり強調します。',
    keys: ['sharpness'],
  },
  develop: {
    info: '露出・コントラスト・階調・ホワイトバランス・かすみ除去・トーンカーブを調整します。',
    infoEn: 'Adjust exposure, contrast, highlights, shadows, white balance, dehaze, and tone curves.',
    keys: [
      'exposure',
      'contrast',
      'highlights',
      'shadows',
      'whites',
      'blacks',
      'temperature',
      'tint',
      'dehaze',
      'curves',
    ],
  },
  optics: {
    info: 'レンズプロファイルによる歪曲・周辺光量・色収差の自動補正と手動レンズ補正を行います。',
    infoEn: 'Apply measured lens profile corrections for distortion, vignetting, and CA, or adjust manually.',
    keys: [
      'lensProfileEnabled',
      'lensProfileId',
      'lensProfileDistortion',
      'lensProfileVignette',
      'lensProfileCA',
      'lensDistortion',
      'lensChromaticAberration',
    ],
  },
  enhance: {
    info: 'トーン・コントラスト・空の深みをスライダー1本でバランス良く自動補正します。',
    keys: ['accentAI', 'skyEnhancerAI'],
  },
  erase: {
    info: '不要な写り込みやゴミを除去します。',
    keys: [],
  },
  structure: {
    info: '細部の質感とマイクロコントラストを引き出します。',
    keys: ['structureAI', 'structureBoost'],
  },
  color: {
    info: '全体の彩度・自然な彩度と、8色相ごとの色相・彩度・輝度(HSL)を調整します。',
    infoEn: 'Adjust global saturation, vibrance, and 8-channel HSL.',
    keys: ['saturation', 'vibrance', 'hsl'],
  },
  bw: {
    info: '微粒子モノクロ・フィルター付きモノクロ・セピア調と、モノクロームカラー（WC/MG）を調整します。',
    infoEn: 'Convert to monochrome or sepia with color filters and warm/cool toning.',
    keys: ['filmSimulation', 'monoWc', 'monoMg'],
  },
  supercontrast: {
    info: 'ハイライト・ミッドトーン・シャドウのコントラストを帯域別に制御します。',
    keys: ['supercontrastHighlights', 'supercontrastMidtones', 'supercontrastShadows'],
  },
  details: {
    info: 'シャープネス・明瞭度・細部のディテール鮮鋭度を調整します。',
    infoEn: 'Adjust sharpness, clarity, and multi-scale detail.',
    keys: ['sharpness', 'structureAI', 'detailsSmall', 'detailsMedium', 'detailsLarge'],
  },
  vignette: {
    info: '写真の四隅を暗く（または明るく）して中央の被写体に視線を集めます。',
    infoEn: 'Darken or brighten image corners to draw focus to the center.',
    keys: ['vignetteAmount', 'vignetteSize', 'vignetteFeather'],
  },
  landscape_core: {
    info: 'かすみ除去・ゴールデンアワーの暖かみ・植物の緑を強調します。',
    keys: ['dehaze', 'goldenHour', 'foliageEnhancer', 'foliageHue'],
  },
  water_ai: {
    info: '海や湖など水面の青み・深み・コントラストを引き立てます。',
    keys: ['waterEnhancer', 'waterDepth'],
  },
  twilight_ai: {
    info: 'ブルーアワーや夕暮れの赤紫〜濃紺の色調を演出します。',
    keys: ['twilightAmount', 'twilightTint'],
  },
  sky_ai: {
    info: '空領域を検出して色味と立体感を強調します。',
    keys: ['skyEnhancerAI'],
  },
  sunrays: {
    info: '指定した光源位置から差し込む太陽光線を追加します。',
    keys: ['sunraysAmount', 'sunraysWarmth', 'sunraysX', 'sunraysY'],
  },
  atmosphere: {
    info: '奥行きに応じた霧・霞を追加して空気感を演出します。',
    keys: ['atmosphereAmount', 'atmosphereDepth', 'atmosphereLightness'],
  },
  light_depth: {
    info: '近景と遠景の明るさ・色温度・3D光源位置を独立して調整します。',
    keys: [
      'relightNear',
      'relightFar',
      'relightWarmthNear',
      'relightWarmthFar',
      'relightDepth',
      'relightSpotStrength',
      'relightLightX',
      'relightLightY',
    ],
  },
  mood_lut: {
    info: '.cube 形式の 3D LUT を読み込んでカラーグレーディングを適用します。',
    infoEn: 'Load a .cube 3D LUT file for custom color grading.',
    keys: ['lutName', 'lutCubeText', 'lutAmount'],
  },
  dramatic: {
    info: 'ドラマチック・マット調・オートングローの表現を加えます。',
    keys: ['dramaticAmount', 'matteAmount', 'glowAmount'],
  },
  magic_light: {
    info: '街灯や提灯などの点光源を検出し、クロス光芒の輝きを加えます。',
    keys: ['magicLightAmount', 'magicLightSize'],
  },
  mystical: {
    info: 'シャドウを深めつつハイライトを柔らかく拡散し幻想的に仕上げます。',
    keys: ['mysticalAmount'],
  },
  blur: {
    info: 'ガウスぼかしやチルトシフト（ミニチュア風）ぼかしを適用します。',
    keys: ['blurAmount', 'blurTiltShift'],
  },
  film_grain: {
    info: 'アナログフィルム特有の粒状感とサイズを追加します。',
    keys: ['grainEffect', 'grainSize'],
  },
  toning: {
    info: 'ハイライトとシャドウにそれぞれ異なる色味を乗せるスプリットトーニングを行います。',
    infoEn: 'Tint highlights and shadows independently with split toning.',
    keys: ['toningHighlightHue', 'toningHighlightSat', 'toningShadowHue', 'toningShadowSat'],
  },
  bokeh_ai: {
    info: 'ピント位置・範囲・玉ボケ形状を指定して浅い被写界深度を再現します。',
    keys: ['bokehAmount', 'bokehShape', 'bokehFocusRadius', 'bokehFocusX', 'bokehFocusY'],
  },
  skin_ai: {
    info: '肌色領域を検出し、質感を保ちながら滑らかさとテカリを補正します。',
    keys: ['skinSmooth', 'skinShineRemoval'],
  },
  studio_light: {
    info: '指定位置へ仮想スポットライトを当てて被写体を浮かび上がらせます。',
    keys: ['studioLightAmount', 'studioLightX', 'studioLightY'],
  },
  high_key: {
    info: '全体を明るく柔らかく仕上げるハイキー調ポートレート補正を行います。',
    keys: ['highKeyAmount'],
  },
  color_harmony: {
    info: '鮮やかさ・暖かさ・色コントラストで写真全体の色彩バランスを整えます。',
    keys: ['harmonyBrilliance', 'harmonyWarmth', 'harmonyColorContrast'],
  },
  dodge_burn: {
    info: 'ハイライトの覆い焼き（明るく）とシャドウの焼き込み（暗く）で立体感を出します。',
    keys: ['dodgeAmount', 'burnAmount'],
  },
};

/**
 * Returns a patch resetting all EditParams keys owned by a given tool ID.
 */
export function buildToolResetPatch(toolId: string): Partial<EditParams> {
  const meta = TOOL_META[toolId];
  if (!meta) return {};
  const defaults = createDefaultEdits();
  const patch: Partial<EditParams> = {};
  for (const k of meta.keys) {
    (patch as Record<string, unknown>)[k] = structuredClone(defaults[k]);
  }
  return patch;
}

/**
 * Produces a render-only EditParams where parameters of disabled tools
 * (toggled OFF via the Eye icon) are temporarily replaced with defaults.
 */
export function applyDisabledToolsForRender(
  edits: EditParams,
  disabledTools: string[]
): EditParams {
  if (disabledTools.length === 0) return edits;
  const defaults = createDefaultEdits();
  const next: EditParams = { ...edits };
  for (const id of disabledTools) {
    const meta = TOOL_META[id];
    if (!meta) continue;
    for (const k of meta.keys) {
      (next as unknown as Record<string, unknown>)[k] = defaults[k];
    }
  }
  return next;
}
