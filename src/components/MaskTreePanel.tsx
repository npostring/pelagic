import { useI18n } from '../core/i18n';
import React from 'react';
import {
  Circle,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Layers,
  SlidersHorizontal,
  SunMedium,
  Trash2,
} from 'lucide-react';
import type { EditMask, MaskType } from '../types/photo';
import { SliderControl } from './SliderControl';

interface MaskTreePanelProps {
  masks: EditMask[];
  selectedMaskId: string | null;
  showOverlay: boolean;
  onSelectMask: (id: string | null) => void;
  onToggleOverlay: () => void;
  onChangeMasks: (masks: EditMask[]) => void;
  onCommit: () => void;
}

export const MaskTreePanel: React.FC<MaskTreePanelProps> = ({
  masks,
  selectedMaskId,
  showOverlay,
  onSelectMask,
  onToggleOverlay,
  onChangeMasks,
  onCommit,
}) => {
  const { t } = useI18n();
  const addMask = (type: MaskType) => {
    if (masks.length >= 6) return;
    const labels: Record<MaskType, string> = {
      linear: t('線形グラデーション', 'Linear Gradient'),
      radial: t('円形グラデーション', 'Radial Gradient'),
      luminosity: t('輝度マスク', 'Luminosity Mask'),
      brush: t('ブラシマスク', 'Brush Mask'),
    };
    const next: EditMask = {
      id: `mask-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${labels[type]} ${masks.length + 1}`,
      type,
      enabled: true,
      inverted: false,
      blendOp: 'add',
      opacity: 100,
      startX: 0.5,
      startY: 0.05,
      endX: 0.5,
      endY: 0.55,
      centerX: 0.5,
      centerY: 0.5,
      radiusX: 0.32,
      radiusY: 0.32,
      feather: 55,
      lumaMin: 55,
      lumaMax: 100,
      exposure: type === 'linear' ? -0.45 : 0.25,
      contrast: 10,
      saturation: 8,
      temperature: 0,
      clarity: 0,
    };
    const updated = [...masks, next];
    onChangeMasks(updated);
    onSelectMask(next.id);
    onCommit();
  };

  const updateMask = (id: string, patch: Partial<EditMask>) => {
    onChangeMasks(masks.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const deleteMask = (id: string) => {
    onChangeMasks(masks.filter((m) => m.id !== id));
    if (selectedMaskId === id) onSelectMask(null);
    onCommit();
  };

  const selected = masks.find((m) => m.id === selectedMaskId) ?? null;

  return (
    <div className="space-y-3">
      {/* Add Mask Buttons */}
      <div className="grid grid-cols-3 gap-1.5">
        <button
          onClick={() => addMask('linear')}
          className="flex flex-col items-center gap-1 py-2 px-1.5 rounded-[4px] bg-[#0d1219] hover:bg-[#141c2a] border border-white/8 text-[10px] text-slate-200 cursor-pointer transition-colors"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#7fb2ec]" />
          {t('線形グラデ', 'Linear')}
        </button>
        <button
          onClick={() => addMask('radial')}
          className="flex flex-col items-center gap-1 py-2 px-1.5 rounded-[4px] bg-[#0d1219] hover:bg-[#141c2a] border border-white/8 text-[10px] text-slate-200 cursor-pointer transition-colors"
        >
          <Circle className="w-3.5 h-3.5 text-[#7fb2ec]" />
          {t('円形グラデ', 'Radial')}
        </button>
        <button
          onClick={() => addMask('luminosity')}
          className="flex flex-col items-center gap-1 py-2 px-1.5 rounded-[4px] bg-[#0d1219] hover:bg-[#141c2a] border border-white/8 text-[10px] text-slate-200 cursor-pointer transition-colors"
        >
          <SunMedium className="w-3.5 h-3.5 text-[#7fb2ec]" />
          {t('輝度マスク', 'Luminosity')}
        </button>
      </div>

      {/* Mask Tree List */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10.5px] text-slate-400">
          <span className="flex items-center gap-1 font-semibold">
            <Layers className="w-3 h-3 text-[#7fb2ec]" />
            {t('マスクツリー', 'Masks')} ({masks.length}/6)
          </span>
          {masks.length > 0 && (
            <button
              onClick={onToggleOverlay}
              className={`px-2 py-0.5 rounded text-[10px] cursor-pointer border transition-colors ${
                showOverlay
                  ? 'bg-rose-500/20 border-rose-400/50 text-rose-300'
                  : 'bg-[#0d1219] border-white/8 text-slate-400 hover:text-slate-200'
              }`}
            >
              {showOverlay ? t('範囲表示 ON', 'Overlay ON') : t('範囲表示 OFF', 'Overlay OFF')}
            </button>
          )}
        </div>

        {masks.length === 0 ? (
          <div className="text-[10.5px] text-slate-500 py-2 text-center">{t('マスクなし', 'No masks')}</div>
        ) : (
          <div className="space-y-1">
            {masks.map((m) => {
              const isSel = m.id === selectedMaskId;
              return (
                <div
                  key={m.id}
                  onClick={() => onSelectMask(isSel ? null : m.id)}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded-[4px] border cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-[#1c2a3f] border-[#5b9bd5]/55 text-white'
                      : 'bg-[#0d1219] border-white/5 text-slate-300 hover:bg-[#141c2a]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        updateMask(m.id, { enabled: !m.enabled });
                        onCommit();
                      }}
                      className="text-slate-400 hover:text-white cursor-pointer"
                      title={t('表示/非表示', 'Show / Hide')}
                    >
                      {m.enabled ? <Eye className="w-3.5 h-3.5 text-[#7fb2ec]" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <span className="text-[11px] truncate">{m.name}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        updateMask(m.id, { inverted: !m.inverted });
                        onCommit();
                      }}
                      className={`p-1 rounded cursor-pointer ${
                        m.inverted ? 'text-[#7fb2ec] bg-[#2f6fb5]/25' : 'text-slate-400 hover:text-white'
                      }`}
                      title={t('マスク反転', 'Invert mask')}
                    >
                      <FlipHorizontal2 className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMask(m.id);
                      }}
                      className="p-1 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
                      title={t('削除', 'Delete')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Mask Controls */}
      {selected && (
        <div className="bg-[#080c14] border border-white/8 rounded-[6px] p-3 space-y-2.5">
          <div className="text-[11px] font-semibold text-[#7fb2ec]">
            {t('選択中:', 'Selected:')} {selected.name}
          </div>

          <SliderControl
            label="不透明度"
            value={selected.opacity}
            min={0}
            max={100}
            defaultValue={100}
            unit="%"
            onChange={(v) => updateMask(selected.id, { opacity: v })}
            onCommit={onCommit}
          />

          {selected.type === 'linear' && (
            <>
              <SliderControl
                label="開始位置 Y (上〜下)"
                value={Math.round(selected.startY * 100)}
                min={0}
                max={100}
                defaultValue={5}
                unit="%"
                onChange={(v) => updateMask(selected.id, { startY: v / 100 })}
                onCommit={onCommit}
              />
              <SliderControl
                label="終了位置 Y (グラデ境界)"
                value={Math.round(selected.endY * 100)}
                min={0}
                max={100}
                defaultValue={55}
                unit="%"
                onChange={(v) => updateMask(selected.id, { endY: v / 100 })}
                onCommit={onCommit}
              />
            </>
          )}

          {selected.type === 'radial' && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <SliderControl
                  label="中心 X"
                  value={Math.round(selected.centerX * 100)}
                  min={0}
                  max={100}
                  defaultValue={50}
                  unit="%"
                  onChange={(v) => updateMask(selected.id, { centerX: v / 100 })}
                  onCommit={onCommit}
                />
                <SliderControl
                  label="中心 Y"
                  value={Math.round(selected.centerY * 100)}
                  min={0}
                  max={100}
                  defaultValue={50}
                  unit="%"
                  onChange={(v) => updateMask(selected.id, { centerY: v / 100 })}
                  onCommit={onCommit}
                />
              </div>
              <SliderControl
                label="半径サイズ"
                value={Math.round(selected.radiusX * 100)}
                min={5}
                max={90}
                defaultValue={32}
                unit="%"
                onChange={(v) =>
                  updateMask(selected.id, { radiusX: v / 100, radiusY: v / 100 })
                }
                onCommit={onCommit}
              />
              <SliderControl
                label="ぼかし"
                value={selected.feather}
                min={5}
                max={100}
                defaultValue={55}
                unit="%"
                onChange={(v) => updateMask(selected.id, { feather: v })}
                onCommit={onCommit}
              />
            </>
          )}

          {selected.type === 'luminosity' && (
            <>
              <SliderControl
                label="輝度 下限"
                value={selected.lumaMin}
                min={0}
                max={100}
                defaultValue={55}
                unit="%"
                onChange={(v) => updateMask(selected.id, { lumaMin: v })}
                onCommit={onCommit}
              />
              <SliderControl
                label="輝度 上限"
                value={selected.lumaMax}
                min={0}
                max={100}
                defaultValue={100}
                unit="%"
                onChange={(v) => updateMask(selected.id, { lumaMax: v })}
                onCommit={onCommit}
              />
            </>
          )}

          <div className="pt-2 border-t border-white/8 space-y-2">
            <div className="text-[10px] text-slate-400 font-semibold">{t('部分補正', 'Local Adjustments')}</div>
            <SliderControl
              label="露出 (EV)"
              value={selected.exposure}
              min={-2.5}
              max={2.5}
              step={0.05}
              defaultValue={0}
              onChange={(v) => updateMask(selected.id, { exposure: v })}
              onCommit={onCommit}
            />
            <SliderControl
              label="コントラスト"
              value={selected.contrast}
              min={-100}
              max={100}
              defaultValue={0}
              onChange={(v) => updateMask(selected.id, { contrast: v })}
              onCommit={onCommit}
            />
            <SliderControl
              label="彩度"
              value={selected.saturation}
              min={-100}
              max={100}
              defaultValue={0}
              onChange={(v) => updateMask(selected.id, { saturation: v })}
              onCommit={onCommit}
            />
            <SliderControl
              label="色温度"
              value={selected.temperature}
              min={-100}
              max={100}
              defaultValue={0}
              gradient="linear-gradient(90deg, #38bdf8, #1c283d, #f59e0b)"
              onChange={(v) => updateMask(selected.id, { temperature: v })}
              onCommit={onCommit}
            />
            <SliderControl
              label="明瞭度"
              value={selected.clarity}
              min={-100}
              max={100}
              defaultValue={0}
              onChange={(v) => updateMask(selected.id, { clarity: v })}
              onCommit={onCommit}
            />
          </div>
        </div>
      )}
    </div>
  );
};
