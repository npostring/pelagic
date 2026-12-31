import React from 'react';
import { useI18n } from '../core/i18n';

interface SliderControlProps {
  label: string;
  labelDot?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  gradient?: string;
  onChange: (value: number) => void;
  onCommit?: () => void;
}

export const SliderControl: React.FC<SliderControlProps> = ({
  label,
  labelDot,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  unit = '',
  gradient,
  onChange,
  onCommit,
}) => {
  const { tr, t } = useI18n();
  const isModified = Math.abs(value - defaultValue) > 1e-4;
  const formatted =
    step < 1
      ? `${value > 0 ? '+' : ''}${value.toFixed(2)}${unit}`
      : `${value > 0 && min < 0 ? '+' : ''}${Math.round(value)}${unit}`;

  const resetToDefault = () => {
    onChange(defaultValue);
    onCommit?.();
  };

  const handleCtrlClick = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      resetToDefault();
    }
  };

  return (
    <div className="space-y-1.5 group" onClick={handleCtrlClick}>
      <div className="flex items-center justify-between text-[11px]">
        <span
          className={`inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
            isModified ? 'text-[#7fb2ec]' : 'text-slate-300'
          } group-hover:text-white`}
          title={t('Ctrl+クリック / ダブルクリックでリセット', 'Ctrl+Click or Double-click to reset')}
          onDoubleClick={resetToDefault}
        >
          {labelDot && (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: labelDot }}
            />
          )}
          {tr(label)}
        </span>
        <span
          className={`tabular-nums text-[10.5px] cursor-pointer ${
            isModified ? 'text-[#7fb2ec] font-medium' : 'text-slate-500 hover:text-slate-300'
          }`}
          title={t('Ctrl+クリック / ダブルクリックでリセット', 'Ctrl+Click or Double-click to reset')}
          onDoubleClick={resetToDefault}
        >
          {formatted}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            resetToDefault();
            return;
          }
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          onCommit?.();
        }}
        onPointerCancel={() => onCommit?.()}
        onKeyUp={(e) => {
          if (
            e.key.startsWith('Arrow') ||
            e.key === 'Home' ||
            e.key === 'End' ||
            e.key === 'PageUp' ||
            e.key === 'PageDown'
          ) {
            onCommit?.();
          }
        }}
        onDoubleClick={resetToDefault}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="pelagic-slider"
        style={gradient ? { background: gradient } : undefined}
        title={t('Ctrl+クリック / ダブルクリックでリセット', 'Ctrl+Click or Double-click to reset')}
      />
    </div>
  );
};
