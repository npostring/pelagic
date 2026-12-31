import { useSyncExternalStore } from 'react';

export type LanguagePreference = 'auto' | 'ja' | 'en';
export type ResolvedLanguage = 'ja' | 'en';

const LANG_STORAGE_KEY = 'pelagic_lang_v1';
const listeners = new Set<() => void>();

function detectSystemLanguage(): ResolvedLanguage {
  try {
    const navLang =
      (typeof navigator !== 'undefined' &&
        (navigator.language || (navigator.languages && navigator.languages[0]))) ||
      'ja';
    return navLang.toLowerCase().startsWith('ja') ? 'ja' : 'en';
  } catch {
    return 'ja';
  }
}

let currentPref: LanguagePreference = (() => {
  try {
    const raw = localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === 'ja' || raw === 'en' || raw === 'auto') return raw;
  } catch {
    // ignore storage errors
  }
  return 'auto';
})();

let currentLang: ResolvedLanguage =
  currentPref === 'auto' ? detectSystemLanguage() : currentPref;

function syncDocLang(lang: ResolvedLanguage): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang;
    }
    if (typeof window !== 'undefined') {
      void window.pelagicApi?.setUiLanguage?.(lang);
    }
  } catch {
    // ignore
  }
}

syncDocLang(currentLang);

export function getLanguagePreference(): LanguagePreference {
  return currentPref;
}

export function getResolvedLanguage(): ResolvedLanguage {
  return currentLang;
}

export function setLanguagePreference(pref: LanguagePreference): void {
  currentPref = pref;
  currentLang = pref === 'auto' ? detectSystemLanguage() : pref;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, pref);
  } catch {
    // ignore
  }
  syncDocLang(currentLang);
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function subscribeLanguage(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Shared Japanese -> English dictionary for consistent darkroom terminology */
const EN_DICT: Record<string, string> = {
  // Navigation & App chrome
  '写真を追加': 'Import Photos',
  'フォルダを追加': 'Add Folder',
  'すべての写真': 'All Photos',
  '最近の追加': 'Recently Added',
  '最近の編集': 'Recently Edited',
  '地図': 'Map',
  'ごみ箱': 'Trash',
  'フォルダ': 'Folders',
  'アルバム': 'Albums',
  '拡張子フィルタ': 'File Type',
  'すべて': 'All',
  '解除': 'Clear',
  'クリア': 'Clear',
  'エクスポート': 'Export',
  'エクスポート...': 'Export...',
  '設定...': 'Settings...',
  'キーボードショートカット': 'Keyboard Shortcuts',
  'ショートカット...': 'Shortcuts...',
  'カタログ': 'Catalog',
  '編集': 'Edit',
  'ツール': 'Tools',
  '情報': 'Info',
  'プリセット': 'Presets',
  'ナビゲーター': 'Navigator',
  '適用中の編集': 'Active Edits',
  '操作履歴': 'History',
  'すべてリセット': 'Reset All',
  'リセット': 'Reset',
  '読み込み時': 'Original',
  '現在': 'Current',
  '適用中の編集はありません': 'No active edits',
  'すべて復元': 'Restore All',
  '復元': 'Restore',
  '削除': 'Delete',
  'キャンセル': 'Cancel',
  '保存': 'Save',
  '閉じる': 'Close',
  '変更': 'Change',
  '自動': 'Auto',
  'なし': 'None',

  // Preset categories & labels
  'スナップ': 'Snap',
  'ストリート': 'Street',
  '夜景': 'Night',
  '風景': 'Landscape',
  'ポートレート': 'Portrait',
  '料理': 'Food',
  'モノクロ': 'Monochrome',
  'マイプリセット': 'My Presets',
  'この写真におすすめ': 'Recommended',
  'コレクション': 'Collections',
  '適用量': 'Amount',
  '現在の調整をプリセット保存': 'Save Current Edits as Preset',
  'プリセットを検索...': 'Search presets...',
  'プリセット名': 'Preset name',
  '該当するプリセットがありません': 'No matching presets',
  '複製': 'Duplicate',
  '名前を変更': 'Rename',
  'お気に入り': 'Favorite',
  'お気に入りのみ表示': 'Favorites only',

  // Tool sections & headers
  'フィルム＆ルック': 'Film & Look',
  'トーン＆カラー': 'Tone & Color',
  'ディテール＆光学': 'Detail & Optics',
  'クロップ・回転': 'Crop & Rotate',
  'フィルムプロファイル': 'Film Profile',
  '3D LUT (.cube)': '3D LUT (.cube)',
  '基本補正': 'Basic',
  'カラー / HSL': 'Color / HSL',
  'カラーグレーディング': 'Color Grading',
  'シャープ・明瞭度': 'Sharpness & Clarity',
  'ノイズ軽減': 'Noise Reduction',
  'レンズ補正': 'Lens Corrections',
  '周辺光量': 'Vignette',

  // Subsections & sliders
  'アスペクト比': 'Aspect Ratio',
  'オリジナル': 'Original',
  '傾き補正': 'Straighten',
  '水平 / 傾き補正': 'Straighten',
  '90°回転': 'Rotate 90°',
  '左右反転': 'Flip Horizontal',
  '上下反転': 'Flip Vertical',
  '適用強度': 'Strength',
  'ダイナミックレンジ': 'Dynamic Range',
  '色の深み': 'Color Depth',
  '色の深み（強度）': 'Color Depth',
  '青の深み': 'Blue Depth',
  '青の深み（強度）': 'Blue Depth',
  'グレイン': 'Grain Effect',
  'グレイン・エフェクト': 'Grain Effect',
  'グレイン粒度': 'Grain Size',
  'WBシフト R': 'WB Shift R',
  'WBシフト B': 'WB Shift B',
  'モノクロームカラー': 'Monochrome Color',
  'モノクロ色調（寒暖）': 'Mono Tint (Cool/Warm)',
  'モノクロ色調（緑/マゼンタ）': 'Mono Tint (Green/Magenta)',
  'クール / ウォーム': 'Cool / Warm',
  'グリーン / マゼンタ': 'Green / Magenta',
  '露出': 'Exposure',
  '露出 (EV)': 'Exposure (EV)',
  'コントラスト': 'Contrast',
  'ハイライトトーン': 'Highlight Tone',
  'シャドウトーン': 'Shadow Tone',
  '白レベル・黒レベル': 'Whites & Blacks',
  '白レベル': 'Whites',
  '黒レベル': 'Blacks',
  'ホワイトバランス・かすみ除去': 'White Balance & Dehaze',
  '色温度': 'Temperature',
  '色温度 (K)': 'Temperature (K)',
  '色かぶり補正': 'Tint',
  'かすみ除去': 'Dehaze',
  'トーンカーブ': 'Tone Curve',
  '不透明度': 'Opacity',
  '開始位置 Y (上〜下)': 'Start Y (Top–Bottom)',
  '終了位置 Y (グラデ境界)': 'End Y (Feather Edge)',
  '中心 X': 'Center X',
  '中心 Y': 'Center Y',
  '半径サイズ': 'Radius',
  '輝度 下限': 'Luminance Min',
  '輝度 上限': 'Luminance Max',
  '太陽光': 'Daylight',
  '日陰': 'Shade',
  '曇天': 'Cloudy',
  '蛍光灯': 'Fluorescent',
  '電球': 'Tungsten',
  '彩度': 'Saturation',
  '自然な彩度': 'Vibrance',
  '色相': 'Hue',
  '輝度': 'Luminance',
  '赤': 'Red',
  '橙': 'Orange',
  '黄': 'Yellow',
  '緑': 'Green',
  '水色': 'Aqua',
  '青': 'Blue',
  '紫': 'Purple',
  'マゼンタ': 'Magenta',
  'ハイライト 色相': 'Highlight Hue',
  'ハイライト 彩度': 'Highlight Saturation',
  'シャドウ 色相': 'Shadow Hue',
  'シャドウ 彩度': 'Shadow Saturation',
  'ハイライト トーニング': 'Highlight Toning',
  'シャドウ トーニング': 'Shadow Toning',
  'シャープネス': 'Sharpness',
  '明瞭度': 'Clarity',
  'ディテール': 'Details',
  'ディテール詳細': 'Detail Controls',
  'ディテール (小)': 'Fine Details',
  'ディテール (中)': 'Medium Details',
  'ディテール (大)': 'Large Details',
  '弱': 'Low',
  '中': 'Medium',
  '強': 'High',
  'プロファイル補正を使用': 'Enable Profile Corrections',
  'プロファイル補正': 'Profile Corrections',
  '歪曲': 'Distortion',
  '周辺光量補正': 'Vignetting',
  '手動補正': 'Manual',
  '歪曲収差': 'Distortion',
  '歪曲収差 (手動)': 'Manual Distortion',
  '色収差': 'Chromatic Aberration',
  '色収差 (手動)': 'Manual CA',
  '適用量 (周辺光量)': 'Amount',
  'サイズ': 'Size',
  'ぼかし': 'Feather',
  '強度': 'Amount',
  '調整': 'Adjust',
  'マスキング': 'Masking',
  '調整済み': 'Adjusted',
  'クロップ': 'Crop',
  'カスタム': 'Custom',
  'プロファイル未選択': 'No profile selected',

  // Context menu & Catalog
  '編集を開く': 'Open in Edit',
  '似た写真を探す': 'Find Similar Photos',
  '調整をコピー': 'Copy Edits',
  '調整をペースト': 'Paste Edits',
  '調整をリセット': 'Reset Edits',
  '画像をコピー': 'Copy Image',
  'エクスプローラーで開く': 'Reveal in Explorer',
  'アルバムに追加': 'Add to Album',
  'ゴミ箱へ移動': 'Move to Trash',
  '撮影日時': 'Date Taken',
  'ファイル名': 'Filename',
  '小': 'S',
  '大': 'L',
  '特大': 'XL',
  '極小': 'XS',
  '標準': 'Standard',
  '航空写真': 'Satellite',

  // Export modal
  'フォーマット': 'Format',
  '品質': 'Quality',
  'リサイズ': 'Resize',
  'フレーム': 'Frame',
  '細枠': 'Thin',
  '太枠': 'Thick',
  'インスタント風': 'Instant',
  'ウォーターマーク': 'Watermark',
  '書き出し先': 'Destination',
  '書き出し': 'Export',
};

export function tr(ja: string): string {
  if (currentLang !== 'en') return ja;
  return EN_DICT[ja] ?? ja;
}

/** Reactive hook returning current resolved language ('ja' | 'en'), saved preference, `t(ja, en)`, and `tr(ja)` */
export function useI18n(): {
  lang: ResolvedLanguage;
  pref: LanguagePreference;
  isEn: boolean;
  t: (ja: string, en: string) => string;
  tr: (ja: string) => string;
} {
  const lang = useSyncExternalStore<ResolvedLanguage>(
    subscribeLanguage,
    getResolvedLanguage,
    () => 'ja'
  );
  const pref = useSyncExternalStore<LanguagePreference>(
    subscribeLanguage,
    getLanguagePreference,
    () => 'auto'
  );
  const isEn = lang === 'en';
  return {
    lang,
    pref,
    isEn,
    t: (ja: string, en: string) => (isEn ? en : ja),
    tr: (ja: string) => (isEn ? (EN_DICT[ja] ?? ja) : ja),
  };
}

/** Non-hook helper for pure functions / labels computed outside React hooks */
export function tLang(ja: string, en: string): string {
  return currentLang === 'en' ? en : ja;
}
