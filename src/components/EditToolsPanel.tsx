import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  Aperture,
  Blend,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Contrast,
  Crop,
  Eye,
  EyeOff,
  Film,
  Info,
  Palette,
  RotateCcw,
  RotateCw,
  Sliders,
  Sun,
  Triangle,
  Upload,
  Waves,
  X,
} from 'lucide-react';
import {
  hasEmbeddedLensCorrection,
  LENS_MAKERS,
  LENS_PROFILES,
  LENS_PROFILE_MAP,
  matchLensProfile,
  parseFocalLengthMm,
  type LensMaker,
} from '../core/lensProfiles';
import { buildToolResetPatch, TOOL_META } from '../core/toolMeta';
import { useI18n } from '../core/i18n';
import type { EditParams, ExifMetadata, HSLColorKey } from '../types/photo';
import { FilmSimDial } from './FilmSimDial';
import { MaskTreePanel } from './MaskTreePanel';
import { SliderControl } from './SliderControl';
import { ToneCurveEditor } from './ToneCurveEditor';

interface EditToolsPanelProps {
  edits: EditParams;
  exif?: ExifMetadata | null;
  disabledTools: string[];
  onToggleToolEnabled: (toolId: string) => void;
  imageAspect: number;
  cropEditing: boolean;
  onSetCropEditing: (open: boolean) => void;
  selectedMaskId: string | null;
  showMaskOverlay: boolean;
  onSelectMask: (id: string | null) => void;
  onToggleMaskOverlay: () => void;
  onChange: (patch: Partial<EditParams>) => void;
  onCommit: () => void;
  onLoadCubeLut: (file: File) => void;
  onClearCubeLut: () => void;
}

const HSL_COLORS: Array<{ key: HSLColorKey; label: string; dot: string }> = [
  { key: 'red', label: '赤', dot: '#ef4444' },
  { key: 'orange', label: '橙', dot: '#f97316' },
  { key: 'yellow', label: '黄', dot: '#eab308' },
  { key: 'green', label: '緑', dot: '#22c55e' },
  { key: 'aqua', label: '水色', dot: '#06b6d4' },
  { key: 'blue', label: '青', dot: '#3b82f6' },
  { key: 'purple', label: '紫', dot: '#a855f7' },
  { key: 'magenta', label: 'マゼンタ', dot: '#ec4899' },
];

interface ToolCtxValue {
  disabledTools: string[];
  onToggleToolEnabled: (id: string) => void;
  onResetTool: (id: string) => void;
}

const ToolPanelContext = createContext<ToolCtxValue>({
  disabledTools: [],
  onToggleToolEnabled: () => {},
  onResetTool: () => {},
});

interface ToolRowProps {
  id: string;
  activeTool: string | null;
  onToggle: (id: string) => void;
  label: string;
  icon: React.ReactNode;
  isModified?: boolean;
  maskPanel?: React.ReactNode;
  onReset?: () => void;
  children: React.ReactNode;
}

const ToolRow: React.FC<ToolRowProps> = ({
  id,
  activeTool,
  onToggle,
  label,
  icon,
  isModified,
  maskPanel,
  onReset,
  children,
}) => {
  const { tr, t } = useI18n();
  const isOpen = activeTool === id;
  const [innerTab, setInnerTab] = useState<'adjust' | 'mask'>('adjust');
  const [showInfo, setShowInfo] = useState(false);
  const { disabledTools, onToggleToolEnabled, onResetTool } = useContext(ToolPanelContext);
  const isDisabled = disabledTools.includes(id);
  const infoText = TOOL_META[id] ? t(TOOL_META[id].info, TOOL_META[id].infoEn ?? TOOL_META[id].info) : undefined;

  const handleResetClick = () => {
    if (onReset) onReset();
    else onResetTool(id);
  };

  return (
    <div className={isOpen ? 'bg-[#141c2a] rounded-md' : 'rounded-md'}>
      <button
        onClick={() => onToggle(id)}
        className={`w-full flex items-center justify-between px-2.5 py-2 text-[12px] cursor-pointer rounded-md transition-colors ${
          isOpen
            ? 'text-white font-medium'
            : 'text-slate-300 hover:bg-[#141c2a]/70 hover:text-white'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <span className={`shrink-0 ${isDisabled ? 'opacity-40' : ''}`}>{icon}</span>
          <span className={`truncate ${isDisabled ? 'line-through opacity-50' : ''}`}>
            {tr(label)}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {isOpen ? (
            <>
              <span
                role="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleToolEnabled(id);
                }}
                title={isDisabled ? t('適用をオンにする', 'Enable tool') : t('一時的に非適用にする', 'Disable tool')}
                className={`p-0.5 rounded hover:bg-[#202e46] transition-colors ${
                  isDisabled ? 'text-rose-400' : 'text-slate-400 hover:text-white'
                }`}
              >
                {isDisabled ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </span>
              <span
                role="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  handleResetClick();
                }}
                title={t('このツールの設定をリセット', 'Reset tool')}
                className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-[#202e46] transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
              </span>
              {infoText && (
                <span
                  role="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowInfo((v) => !v);
                  }}
                  className={`p-0.5 rounded hover:bg-[#202e46] transition-colors ${
                    showInfo ? 'text-[#7fb2ec]' : 'text-slate-400 hover:text-white'
                  }`}
                  title={infoText}
                >
                  <Info className="w-3 h-3" />
                </span>
              )}
            </>
          ) : (
            <>
              {isModified && !isDisabled && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#5b93d6] shrink-0" />
              )}
              {isDisabled && <EyeOff className="w-3 h-3 text-rose-400/80 shrink-0" />}
            </>
          )}
        </span>
      </button>

      {isOpen && (
        <div className="px-3.5 pb-3.5 pt-1 space-y-2.5 border-t border-white/[0.05]">
          {showInfo && infoText && (
            <div className="px-2.5 py-1.5 rounded bg-[#0d1219] border border-white/[0.06] text-[10.5px] leading-relaxed text-slate-300">
              {infoText}
            </div>
          )}
          {maskPanel && (
            <div className="flex border-b border-white/[0.06] -mx-3.5 px-3.5 text-[11px]">
              <button
                onClick={() => setInnerTab('adjust')}
                className={`px-2 py-1.5 cursor-pointer ${
                  innerTab === 'adjust'
                    ? 'text-white border-b border-[#4b89dc] font-medium'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {tr('調整')}
              </button>
              <button
                onClick={() => setInnerTab('mask')}
                className={`px-2 py-1.5 cursor-pointer ${
                  innerTab === 'mask'
                    ? 'text-white border-b border-[#4b89dc] font-medium'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {tr('マスキング')}
              </button>
            </div>
          )}

          {maskPanel && innerTab === 'mask' ? (
            maskPanel
          ) : (
            <div className="space-y-2.5 pt-1">{children}</div>
          )}
        </div>
      )}
    </div>
  );
};

const CategoryHeader: React.FC<{ title: string; open: boolean; onToggle: () => void }> = ({
  title,
  open,
  onToggle,
}) => {
  const { tr } = useI18n();
  return (
    <button
      onClick={onToggle}
      className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10.5px] font-medium text-slate-500 hover:text-slate-300 cursor-pointer"
    >
      <span>{tr(title)}</span>
      {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
    </button>
  );
};

const SubSection: React.FC<{ title: string; defaultOpen?: boolean; children: React.ReactNode }> = ({
  title,
  defaultOpen = false,
  children,
}) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-white/[0.06] pt-1.5">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between py-1 text-[11px] text-slate-300 hover:text-white cursor-pointer"
      >
        <span>{tr(title)}</span>
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
      </button>
      {open && <div className="space-y-2 pt-1.5">{children}</div>}
    </div>
  );
};

export const EditToolsPanel: React.FC<EditToolsPanelProps> = ({
  edits,
  exif,
  disabledTools,
  onToggleToolEnabled,
  imageAspect,
  cropEditing,
  onSetCropEditing,
  selectedMaskId,
  showMaskOverlay,
  onSelectMask,
  onToggleMaskOverlay,
  onChange,
  onCommit,
  onLoadCubeLut,
  onClearCubeLut,
}) => {
  const { t, tr } = useI18n();
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [hslMode, setHslMode] = useState<'hue' | 'saturation' | 'luminance'>('saturation');
  const [selectedLensMaker, setSelectedLensMaker] = useState<LensMaker | 'auto'>('auto');
  const [showLensPicker, setShowLensPicker] = useState(false);
  const [cats, setCats] = useState({
    film: true,
    tone: true,
    detail: true,
  });

  const hasEmbeddedLens = hasEmbeddedLensCorrection(exif);
  const autoMatchedLens = matchLensProfile(exif);
  const effectiveProfileId = edits.lensProfileId || 'auto';
  const activeLensProfile =
    effectiveProfileId === 'auto' ? autoMatchedLens : (LENS_PROFILE_MAP[effectiveProfileId] ?? null);
  const usingEmbeddedLens = effectiveProfileId === 'auto' && !activeLensProfile && hasEmbeddedLens;
  const uiLensMaker: LensMaker | 'auto' =
    effectiveProfileId === 'auto'
      ? selectedLensMaker
      : (activeLensProfile?.maker ?? selectedLensMaker);
  const makerLenses =
    uiLensMaker === 'auto'
      ? LENS_PROFILES
      : LENS_PROFILES.filter((lp) => lp.maker === uiLensMaker);
  const exifFocalMm = parseFocalLengthMm(exif?.focalLength);

  const effectiveActiveTool = cropEditing ? 'crop' : activeTool;

  useEffect(() => {
    if (!cropEditing && activeTool === 'crop') {
      setActiveTool(null);
    }
  }, [cropEditing, activeTool]);

  const ctxValue: ToolCtxValue = {
    disabledTools,
    onToggleToolEnabled,
    onResetTool: (id: string) => {
      onChange(buildToolResetPatch(id));
      onCommit();
    },
  };

  const sharedMaskNode = (
    <MaskTreePanel
      masks={edits.masks}
      selectedMaskId={selectedMaskId}
      showOverlay={showMaskOverlay}
      onSelectMask={onSelectMask}
      onToggleOverlay={onToggleMaskOverlay}
      onChangeMasks={(masks) => onChange({ masks })}
      onCommit={onCommit}
    />
  );

  const toggleTool = (id: string) => {
    if (id === 'crop') {
      const nextCrop = !cropEditing;
      onSetCropEditing(nextCrop);
      setActiveTool(nextCrop ? 'crop' : null);
      return;
    }
    if (cropEditing) onSetCropEditing(false);
    setActiveTool((prev) => (prev === id ? null : id));
  };

  const applyAspectCrop = (ratio: EditParams['aspectRatio']) => {
    if (!cropEditing) onSetCropEditing(true);
    if (ratio === 'original') {
      onChange({ aspectRatio: 'original', cropRect: { x: 0, y: 0, w: 1, h: 1 } });
      onCommit();
      return;
    }
    const map: Record<string, number> = {
      '3:2': 3 / 2,
      '4:3': 4 / 3,
      '16:9': 16 / 9,
      '1:1': 1,
      '4:5': 4 / 5,
    };
    const target = map[ratio] ?? imageAspect;
    let w = 1;
    let h = 1;
    if (target < imageAspect) {
      w = target / imageAspect;
      h = 1;
    } else {
      w = 1;
      h = imageAspect / target;
    }
    onChange({
      aspectRatio: ratio,
      cropRect: { x: (1 - w) / 2, y: (1 - h) / 2, w, h },
    });
    onCommit();
  };

  const toggleCat = (k: keyof typeof cats) => setCats((c) => ({ ...c, [k]: !c[k] }));

  return (
    <ToolPanelContext.Provider value={ctxValue}>
      <div className="h-full overflow-y-auto px-2.5 pb-6 space-y-0.5 select-none">
        {/* Crop & Transform */}
        <ToolRow
          id="crop"
          activeTool={effectiveActiveTool}
          onToggle={toggleTool}
          label="クロップ・回転"
          icon={<Crop className="w-3.5 h-3.5 text-slate-400" />}
          onReset={() => {
            onChange({
              rotation: 0,
              rotate90: 0,
              aspectRatio: 'original',
              cropRect: { x: 0, y: 0, w: 1, h: 1 },
              flipH: false,
              flipV: false,
            });
            onCommit();
          }}
          isModified={
            edits.rotation !== 0 ||
            (edits.rotate90 ?? 0) !== 0 ||
            edits.aspectRatio !== 'original' ||
            edits.cropRect.w < 0.999 ||
            edits.cropRect.h < 0.999 ||
            edits.flipH ||
            edits.flipV
          }
        >
          <div className="space-y-1">
            <div className="text-[10.5px] text-slate-400">{t('アスペクト比', 'Aspect Ratio')}</div>
            <div className="grid grid-cols-3 gap-1">
              {(['original', '3:2', '4:3', '16:9', '1:1', '4:5'] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => applyAspectCrop(r)}
                  className={`py-1 rounded text-[10.5px] cursor-pointer ${
                    edits.aspectRatio === r
                      ? 'bg-[#22334c] text-[#f1f6fc] border border-transparent'
                      : 'bg-[#0d1219] text-slate-300 hover:bg-[#1c283d]'
                  }`}
                >
                  {r === 'original' ? t('オリジナル', 'Original') : r}
                </button>
              ))}
            </div>
          </div>
          <SliderControl
            label="水平 / 傾き補正"
            value={edits.rotation}
            min={-45}
            max={45}
            step={0.5}
            defaultValue={0}
            unit="°"
            onChange={(v) => onChange({ rotation: v })}
            onCommit={onCommit}
          />
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                const cur = edits.rotate90 ?? 0;
                const next = (((cur - 90) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
                onChange({ rotate90: next });
                onCommit();
              }}
              className="py-1 rounded text-[10.5px] cursor-pointer bg-[#0d1219] hover:bg-[#1c283d] text-slate-300 flex items-center justify-center gap-1"
              title={t('左に90°回転 (Ctrl+Shift+R)', 'Rotate 90° CCW (Ctrl+Shift+R)')}
            >
              <RotateCcw className="w-3 h-3" />
              <span>{t('左90°回転', 'Rotate Left')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const cur = edits.rotate90 ?? 0;
                const next = ((cur + 90) % 360) as 0 | 90 | 180 | 270;
                onChange({ rotate90: next });
                onCommit();
              }}
              className="py-1 rounded text-[10.5px] cursor-pointer bg-[#0d1219] hover:bg-[#1c283d] text-slate-300 flex items-center justify-center gap-1"
              title={t('右に90°回転 (Ctrl+R)', 'Rotate 90° CW (Ctrl+R)')}
            >
              <RotateCw className="w-3 h-3" />
              <span>{t('右90°回転', 'Rotate Right')}</span>
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => {
                onChange({ flipH: !edits.flipH });
                onCommit();
              }}
              className={`py-1 rounded text-[10.5px] cursor-pointer ${
                edits.flipH ? 'bg-[#22334c] text-[#f1f6fc]' : 'bg-[#0d1219] text-slate-400'
              }`}
            >
              {t('左右反転', 'Flip H')}
            </button>
            <button
              onClick={() => {
                onChange({ flipV: !edits.flipV });
                onCommit();
              }}
              className={`py-1 rounded text-[10.5px] cursor-pointer ${
                edits.flipV ? 'bg-[#22334c] text-[#f1f6fc]' : 'bg-[#0d1219] text-slate-400'
              }`}
            >
              {t('上下反転', 'Flip V')}
            </button>
          </div>
          <button
            onClick={() => onSetCropEditing(false)}
            className="w-full py-1.5 rounded bg-[#2f6fb5] hover:bg-[#3a7ec9] text-[#f5f9ff] text-[11px] font-medium cursor-pointer"
          >
            {t('適用 (Enter)', 'Apply (Enter)')}
          </button>
        </ToolRow>

        {/* 1. Film & Look */}
        <CategoryHeader
          title="フィルム＆ルック"
          open={cats.film}
          onToggle={() => toggleCat('film')}
        />
        {cats.film && (
          <>
            <ToolRow
              id="fuji_film"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="フィルムプロファイル"
              icon={<Film className="w-3.5 h-3.5 text-slate-400" />}
              isModified={
                edits.filmSimulation !== 'none' ||
                (edits.dynamicRange ?? 100) !== 100 ||
                edits.colorChromeEffect !== 0 ||
                edits.colorChromeBlue !== 0 ||
                edits.grainEffect !== 0 ||
                edits.wbShiftR !== 0 ||
                edits.wbShiftB !== 0
              }
            >
              <FilmSimDial edits={edits} onChange={onChange} onCommit={onCommit} />
            </ToolRow>

            <ToolRow
              id="bw"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="モノクロ"
              icon={<Contrast className="w-3.5 h-3.5 text-slate-400" />}
              isModified={
                edits.filmSimulation.startsWith('fine_bw') ||
                edits.filmSimulation.startsWith('bw') ||
                edits.filmSimulation === 'sepia' ||
                (edits.monoWc ?? 0) !== 0 ||
                (edits.monoMg ?? 0) !== 0
              }
            >
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'fine_bw', label: 'Fine B&W' },
                    { id: 'fine_bw_r', label: 'Fine B&W + R' },
                    { id: 'fine_bw_ye', label: 'Fine B&W + Ye' },
                    { id: 'fine_bw_g', label: 'Fine B&W + G' },
                    { id: 'bw', label: 'Monochrome' },
                    { id: 'sepia', label: 'Sepia' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      onChange({
                        filmSimulation: edits.filmSimulation === m.id ? 'none' : m.id,
                      });
                      onCommit();
                    }}
                    className={`py-1.5 rounded text-[11px] cursor-pointer ${
                      edits.filmSimulation === m.id
                        ? 'bg-[#22334c] text-[#f1f6fc] border border-transparent'
                        : 'bg-[#0d1219] text-slate-300 hover:bg-[#1c283d]'
                    }`}
                  >
                    {tr(m.label)}
                  </button>
                ))}
              </div>
              <div className="pt-1.5 border-t border-white/[0.06] space-y-2">
                <div className="text-[10.5px] text-slate-400">{t('モノクロームカラー', 'Monochrome Color')}</div>
                <SliderControl
                  label="クール / ウォーム"
                  value={edits.monoWc ?? 0}
                  min={-18}
                  max={18}
                  defaultValue={0}
                  gradient="linear-gradient(90deg, #38bdf8, #475569, #f59e0b)"
                  onChange={(v) => onChange({ monoWc: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="グリーン / マゼンタ"
                  value={edits.monoMg ?? 0}
                  min={-18}
                  max={18}
                  defaultValue={0}
                  gradient="linear-gradient(90deg, #22c55e, #475569, #ec4899)"
                  onChange={(v) => onChange({ monoMg: v })}
                  onCommit={onCommit}
                />
              </div>
            </ToolRow>

            <ToolRow
              id="mood_lut"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="3D LUT (.cube)"
              icon={<Sliders className="w-3.5 h-3.5 text-slate-400" />}
              isModified={Boolean(edits.lutName)}
            >
              <div className="flex items-center gap-1.5">
                <label className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#1a2638] hover:bg-[#23334b] text-[11px] text-[#dbe6f4] cursor-pointer truncate">
                  <Upload className="w-3 h-3 text-slate-400 shrink-0" />
                  <span className="truncate">{edits.lutName || t('.cube LUT を選択', 'Select .cube LUT')}</span>
                  <input
                    type="file"
                    accept=".cube,.CUBE"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onLoadCubeLut(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {edits.lutName && (
                  <button
                    onClick={onClearCubeLut}
                    className="p-1.5 rounded bg-[#0d1219] text-slate-400 hover:text-rose-400 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <SliderControl
                label="適用量"
                value={edits.lutAmount}
                min={0}
                max={100}
                defaultValue={80}
                unit="%"
                onChange={(v) => onChange({ lutAmount: v })}
                onCommit={onCommit}
              />
            </ToolRow>
          </>
        )}

        {/* 2. Tone & Color */}
        <CategoryHeader
          title="トーン＆カラー"
          open={cats.tone}
          onToggle={() => toggleCat('tone')}
        />
        {cats.tone && (
          <>
            <ToolRow
              id="develop"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="基本補正"
              icon={<Sun className="w-3.5 h-3.5 text-slate-400" />}
              maskPanel={sharedMaskNode}
              isModified={
                edits.exposure !== 0 ||
                edits.contrast !== 0 ||
                edits.highlights !== 0 ||
                edits.shadows !== 0 ||
                edits.whites !== 0 ||
                edits.blacks !== 0 ||
                edits.temperature !== 0 ||
                edits.tint !== 0 ||
                edits.dehaze !== 0 ||
                edits.curves.rgb.length !== 2 ||
                edits.curves.red.length !== 2 ||
                edits.curves.green.length !== 2 ||
                edits.curves.blue.length !== 2 ||
                edits.curves.rgb[0]?.y !== 0 ||
                edits.curves.rgb[1]?.y !== 1
              }
            >
              <SliderControl
                label="露出"
                value={edits.exposure}
                min={-4}
                max={4}
                step={0.05}
                defaultValue={0}
                onChange={(v) => onChange({ exposure: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="コントラスト"
                value={edits.contrast}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ contrast: v })}
                onCommit={onCommit}
              />
              <div className="space-y-1">
                <SliderControl
                  label="ハイライトトーン"
                  value={edits.highlights}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ highlights: v })}
                  onCommit={onCommit}
                />
                <div className="grid grid-cols-7 gap-0.5">
                  {(
                    [
                      { label: '-2', val: -60 },
                      { label: '-1', val: -30 },
                      { label: '0', val: 0 },
                      { label: '+1', val: 25 },
                      { label: '+2', val: 50 },
                      { label: '+3', val: 75 },
                      { label: '+4', val: 100 },
                    ] as const
                  ).map((step) => {
                    const active = Math.abs(edits.highlights - step.val) <= 6;
                    return (
                      <button
                        key={step.label}
                        type="button"
                        onClick={() => {
                          onChange({ highlights: step.val });
                          onCommit();
                        }}
                        className={`py-0.5 rounded text-[9.5px] tabular-nums cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                            : 'bg-[#0d1219] text-slate-500 hover:bg-[#192436] hover:text-slate-200'
                        }`}
                        title={t(`ハイライトトーン ${step.label}`, `Highlight Tone ${step.label}`)}
                      >
                        {step.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1">
                <SliderControl
                  label="シャドウトーン"
                  value={edits.shadows}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ shadows: v })}
                  onCommit={onCommit}
                />
                <div className="grid grid-cols-7 gap-0.5">
                  {(
                    [
                      { label: '-2', val: 60 },
                      { label: '-1', val: 30 },
                      { label: '0', val: 0 },
                      { label: '+1', val: -25 },
                      { label: '+2', val: -50 },
                      { label: '+3', val: -75 },
                      { label: '+4', val: -100 },
                    ] as const
                  ).map((step) => {
                    const active = Math.abs(edits.shadows - step.val) <= 6;
                    return (
                      <button
                        key={step.label}
                        type="button"
                        onClick={() => {
                          onChange({ shadows: step.val });
                          onCommit();
                        }}
                        className={`py-0.5 rounded text-[9.5px] tabular-nums cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                            : 'bg-[#0d1219] text-slate-500 hover:bg-[#192436] hover:text-slate-200'
                        }`}
                        title={t(`シャドウトーン ${step.label}（+で暗部を引き締め）`, `Shadow Tone ${step.label}`)}
                      >
                        {step.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <SubSection title="白レベル・黒レベル">
                <SliderControl
                  label="白レベル"
                  value={edits.whites}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ whites: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="黒レベル"
                  value={edits.blacks}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ blacks: v })}
                  onCommit={onCommit}
                />
              </SubSection>
              <SubSection title="ホワイトバランス・かすみ除去">
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { label: 'Auto', temp: 0, tint: 0 },
                      { label: '太陽光', temp: 6, tint: 0 },
                      { label: '日陰', temp: 22, tint: 2 },
                      { label: '曇天', temp: 14, tint: 1 },
                      { label: '蛍光灯', temp: -8, tint: 10 },
                      { label: '電球', temp: -26, tint: -2 },
                    ] as const
                  ).map((wb) => {
                    const active =
                      Math.abs(edits.temperature - wb.temp) <= 2 &&
                      Math.abs(edits.tint - wb.tint) <= 2;
                    return (
                      <button
                        key={tr(wb.label)}
                        type="button"
                        onClick={() => {
                          onChange({ temperature: wb.temp, tint: wb.tint });
                          onCommit();
                        }}
                        className={`py-1 rounded text-[10px] cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                            : 'bg-[#0d1219] text-slate-400 hover:bg-[#192436] hover:text-slate-200'
                        }`}
                      >
                        {tr(wb.label)}
                      </button>
                    );
                  })}
                </div>
                {(() => {
                  // Map relative temperature (-100..+100) <-> Kelvin (2500K..10000K, 5500K = 0)
                  const kelvin =
                    edits.temperature >= 0
                      ? Math.round((5500 + (edits.temperature / 100) * 4500) / 100) * 100
                      : Math.round((5500 + (edits.temperature / 100) * 3000) / 100) * 100;
                  const setFromKelvin = (k: number) => {
                    const clamped = Math.max(2500, Math.min(10000, k));
                    const temp =
                      clamped >= 5500
                        ? Math.round(((clamped - 5500) / 4500) * 100)
                        : Math.round(((clamped - 5500) / 3000) * 100);
                    onChange({ temperature: temp });
                  };
                  return (
                    <SliderControl
                      label="色温度 (K)"
                      value={kelvin}
                      min={2500}
                      max={10000}
                      step={100}
                      defaultValue={5500}
                      unit="K"
                      gradient="linear-gradient(90deg, #3b82f6, #888, #f59e0b)"
                      onChange={setFromKelvin}
                      onCommit={onCommit}
                    />
                  );
                })()}
                <SliderControl
                  label="色かぶり補正"
                  value={edits.tint}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  gradient="linear-gradient(90deg, #22c55e, #888, #ec4899)"
                  onChange={(v) => onChange({ tint: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="かすみ除去"
                  value={edits.dehaze}
                  min={0}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ dehaze: v })}
                  onCommit={onCommit}
                />
              </SubSection>
              <SubSection title="トーンカーブ">
                <ToneCurveEditor
                  curves={edits.curves}
                  onChange={(curves) => onChange({ curves })}
                  onCommit={onCommit}
                />
              </SubSection>
            </ToolRow>

            <ToolRow
              id="color"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="カラー / HSL"
              icon={<Palette className="w-3.5 h-3.5 text-slate-400" />}
              maskPanel={sharedMaskNode}
              isModified={
                edits.vibrance !== 0 ||
                edits.saturation !== 0 ||
                HSL_COLORS.some(
                  (c) =>
                    edits.hsl[c.key].hue !== 0 ||
                    edits.hsl[c.key].saturation !== 0 ||
                    edits.hsl[c.key].luminance !== 0
                )
              }
            >
              <SliderControl
                label="彩度"
                value={edits.saturation}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ saturation: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="自然な彩度"
                value={edits.vibrance}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ vibrance: v })}
                onCommit={onCommit}
              />
              <SubSection title="HSL" defaultOpen>
                <div className="grid grid-cols-3 bg-[#0d1219] rounded p-0.5 text-[10px]">
                  {(
                    [
                      { id: 'hue', label: '色相' },
                      { id: 'saturation', label: '彩度' },
                      { id: 'luminance', label: '輝度' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      onClick={() => setHslMode(m.id)}
                      className={`py-1 rounded cursor-pointer ${
                        hslMode === m.id
                          ? 'bg-[#202e46] text-white'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      {tr(m.label)}
                    </button>
                  ))}
                </div>
                <div className="space-y-2 pt-1">
                  {HSL_COLORS.map((c) => (
                    <SliderControl
                      key={c.key}
                      label={c.label}
                      labelDot={c.dot}
                      value={edits.hsl[c.key][hslMode]}
                      min={-100}
                      max={100}
                      defaultValue={0}
                      onChange={(v) =>
                        onChange({
                          hsl: {
                            ...edits.hsl,
                            [c.key]: { ...edits.hsl[c.key], [hslMode]: v },
                          },
                        })
                      }
                      onCommit={onCommit}
                    />
                  ))}
                </div>
              </SubSection>
            </ToolRow>

            <ToolRow
              id="toning"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="カラーグレーディング"
              icon={<Blend className="w-3.5 h-3.5 text-slate-400" />}
              isModified={edits.toningHighlightSat > 0 || edits.toningShadowSat > 0}
            >
              <SliderControl
                label="ハイライト 色相"
                value={edits.toningHighlightHue}
                min={0}
                max={360}
                defaultValue={42}
                unit="°"
                gradient="linear-gradient(90deg, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)"
                onChange={(v) => onChange({ toningHighlightHue: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="ハイライト 彩度"
                value={edits.toningHighlightSat}
                min={0}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ toningHighlightSat: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="シャドウ 色相"
                value={edits.toningShadowHue}
                min={0}
                max={360}
                defaultValue={215}
                unit="°"
                gradient="linear-gradient(90deg, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)"
                onChange={(v) => onChange({ toningShadowHue: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="シャドウ 彩度"
                value={edits.toningShadowSat}
                min={0}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ toningShadowSat: v })}
                onCommit={onCommit}
              />
            </ToolRow>
          </>
        )}

        {/* 3. Detail & Optics */}
        <CategoryHeader
          title="ディテール＆光学"
          open={cats.detail}
          onToggle={() => toggleCat('detail')}
        />
        {cats.detail && (
          <>
            <ToolRow
              id="details"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="シャープ・明瞭度"
              icon={<Triangle className="w-3.5 h-3.5 text-slate-400" />}
              isModified={
                edits.sharpness !== 0 ||
                edits.structureAI !== 0 ||
                edits.detailsSmall !== 0 ||
                edits.detailsMedium !== 0 ||
                edits.detailsLarge !== 0
              }
            >
              <SliderControl
                label="シャープネス"
                value={edits.sharpness}
                min={0}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ sharpness: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="明瞭度"
                value={edits.structureAI}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ structureAI: v })}
                onCommit={onCommit}
              />
              <SubSection title="ディテール詳細">
                <SliderControl
                  label="細部"
                  value={edits.detailsSmall}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ detailsSmall: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="中ディテール"
                  value={edits.detailsMedium}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ detailsMedium: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="大ディテール"
                  value={edits.detailsLarge}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ detailsLarge: v })}
                  onCommit={onCommit}
                />
              </SubSection>
            </ToolRow>

            <ToolRow
              id="noiseless_ai"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="ノイズ軽減"
              icon={<Waves className="w-3.5 h-3.5 text-slate-400" />}
              isModified={edits.denoise > 0}
            >
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { label: '弱', val: 25 },
                    { label: '中', val: 55 },
                    { label: '強', val: 85 },
                  ] as const
                ).map((lvl) => (
                  <button
                    key={tr(lvl.label)}
                    onClick={() => {
                      onChange({ denoise: lvl.val });
                      onCommit();
                    }}
                    className={`py-1 rounded text-[10.5px] cursor-pointer ${
                      Math.abs(edits.denoise - lvl.val) <= 8
                        ? 'bg-[#22334c] text-[#f1f6fc] border border-transparent'
                        : 'bg-[#0d1219] text-slate-300 hover:bg-[#1c283d]'
                    }`}
                  >
                    {tr(lvl.label)}
                  </button>
                ))}
              </div>
              <SliderControl
                label="高ISO ノイズ低減"
                value={edits.denoise}
                min={0}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ denoise: v })}
                onCommit={onCommit}
              />
            </ToolRow>

            <ToolRow
              id="optics"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="レンズ補正"
              icon={<Aperture className="w-3.5 h-3.5 text-slate-400" />}
              isModified={
                Boolean(edits.lensProfileEnabled) ||
                edits.lensDistortion !== 0 ||
                edits.lensChromaticAberration !== 0
              }
            >
              {/* Lens Profile toggle */}
              <label className="flex items-center justify-between gap-2 cursor-pointer py-0.5">
                <span className="text-[11px] text-slate-200">
                  {t('プロファイル補正を使用', 'Enable Profile Corrections')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(edits.lensProfileEnabled)}
                  onChange={(e) => {
                    onChange({
                      lensProfileEnabled: e.target.checked,
                      lensProfileId: edits.lensProfileId || 'auto',
                      lensProfileDistortion: edits.lensProfileDistortion ?? 100,
                      lensProfileVignette: edits.lensProfileVignette ?? 100,
                      lensProfileCA: edits.lensProfileCA ?? 100,
                    });
                    onCommit();
                  }}
                  className="w-3.5 h-3.5 accent-[#3b7fc4] cursor-pointer"
                />
              </label>

              {Boolean(edits.lensProfileEnabled) && (
                <div className="space-y-2 pt-0.5">
                  <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                    <span className="truncate">
                      {usingEmbeddedLens
                        ? `RAF内蔵実測${exif?.lensModel ? ` (${exif.lensModel})` : ''}`
                        : activeLensProfile
                          ? `${activeLensProfile.name}${exifFocalMm ? ` (${exifFocalMm}mm)` : ''}`
                          : exif?.lensModel
                            ? `${exif.lensModel}（未登録）`
                            : 'プロファイル未選択'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowLensPicker((v) => !v)}
                      className="shrink-0 text-[10px] text-[#7fb2ec] hover:text-white cursor-pointer"
                    >
                      {showLensPicker ? t('閉じる', 'Close') : t('変更', 'Change')}
                    </button>
                  </div>

                  {(showLensPicker || (!usingEmbeddedLens && !activeLensProfile)) && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={uiLensMaker}
                        onChange={(e) => {
                          const nextMaker = e.target.value as LensMaker | 'auto';
                          setSelectedLensMaker(nextMaker);
                          if (nextMaker === 'auto') {
                            onChange({ lensProfileId: 'auto' });
                            onCommit();
                          } else {
                            const firstOfMaker = LENS_PROFILES.find((lp) => lp.maker === nextMaker);
                            if (firstOfMaker) {
                              onChange({ lensProfileId: firstOfMaker.id });
                              onCommit();
                            }
                          }
                        }}
                        className="w-full px-1.5 py-1 rounded bg-[#0d1219] text-[10.5px] text-slate-200 outline-none cursor-pointer"
                      >
                        <option value="auto" className="bg-[#141c2a]">
                          {t('自動', 'Auto')}
                        </option>
                        {LENS_MAKERS.map((mk) => (
                          <option key={mk} value={mk} className="bg-[#141c2a]">
                            {mk}
                          </option>
                        ))}
                      </select>

                      <select
                        value={effectiveProfileId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          if (nextId === 'auto') {
                            setSelectedLensMaker('auto');
                            onChange({ lensProfileId: 'auto' });
                          } else {
                            const picked = LENS_PROFILE_MAP[nextId];
                            if (picked) setSelectedLensMaker(picked.maker);
                            onChange({ lensProfileId: nextId });
                          }
                          onCommit();
                        }}
                        className="w-full px-1.5 py-1 rounded bg-[#0d1219] text-[10.5px] text-slate-200 outline-none cursor-pointer"
                      >
                        <option value="auto" className="bg-[#141c2a]">
                          {t('自動', 'Auto')}
                        </option>
                        {makerLenses.map((lp) => (
                          <option key={lp.id} value={lp.id} className="bg-[#141c2a]">
                            {lp.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {(usingEmbeddedLens || activeLensProfile) && (
                    <div className="space-y-1.5">
                      <SliderControl
                        label="歪曲"
                        value={edits.lensProfileDistortion ?? 100}
                        min={0}
                        max={100}
                        defaultValue={100}
                        unit="%"
                        onChange={(v) => onChange({ lensProfileDistortion: v })}
                        onCommit={onCommit}
                      />
                      <SliderControl
                        label="周辺光量補正"
                        value={edits.lensProfileVignette ?? 100}
                        min={0}
                        max={100}
                        defaultValue={100}
                        unit="%"
                        onChange={(v) => onChange({ lensProfileVignette: v })}
                        onCommit={onCommit}
                      />
                    </div>
                  )}
                </div>
              )}

              <SubSection title="手動補正">
                <SliderControl
                  label="歪曲収差"
                  value={edits.lensDistortion}
                  min={-100}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ lensDistortion: v })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="色収差"
                  value={edits.lensChromaticAberration}
                  min={0}
                  max={100}
                  defaultValue={0}
                  onChange={(v) => onChange({ lensChromaticAberration: v })}
                  onCommit={onCommit}
                />
              </SubSection>
            </ToolRow>

            <ToolRow
              id="vignette"
              activeTool={activeTool}
              onToggle={toggleTool}
              label="周辺光量"
              icon={<CircleDot className="w-3.5 h-3.5 text-slate-400" />}
              isModified={edits.vignetteAmount !== 0}
            >
              <SliderControl
                label="量"
                value={edits.vignetteAmount}
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(v) => onChange({ vignetteAmount: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="サイズ"
                value={edits.vignetteSize}
                min={0}
                max={100}
                defaultValue={50}
                onChange={(v) => onChange({ vignetteSize: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="ぼかし"
                value={edits.vignetteFeather}
                min={0}
                max={100}
                defaultValue={60}
                onChange={(v) => onChange({ vignetteFeather: v })}
                onCommit={onCommit}
              />
            </ToolRow>
          </>
        )}
      </div>
    </ToolPanelContext.Provider>
  );
};
