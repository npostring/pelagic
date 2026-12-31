import React from 'react';
import { FILM_SIMULATIONS } from '../core/filmSimulations';
import { useI18n } from '../core/i18n';
import type { EditParams, FilmSimulationId } from '../types/photo';
import { SliderControl } from './SliderControl';

interface FilmSimDialProps {
  edits: EditParams;
  onChange: (patch: Partial<EditParams>) => void;
  onCommit: () => void;
}

const QuickSteps: React.FC<{
  options: ReadonlyArray<{ label: string; value: number }>;
  current: number;
  tolerance?: number;
  onPick: (value: number) => void;
}> = ({ options, current, tolerance = 6, onPick }) => (
  <div
    className="grid gap-1"
    style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
  >
    {options.map((opt) => {
      const active = Math.abs(current - opt.value) <= tolerance;
      return (
        <button
          key={opt.label}
          type="button"
          onClick={() => onPick(opt.value)}
          className={`py-1 rounded text-[10px] font-medium cursor-pointer transition-colors ${
            active
              ? 'bg-[#22334c] text-[#f1f6fc]'
              : 'bg-[#0d1219] text-slate-400 hover:bg-[#192436] hover:text-slate-200'
          }`}
        >
          {opt.label}
        </button>
      );
    })}
  </div>
);

export const FilmSimDial: React.FC<FilmSimDialProps> = ({
  edits,
  onChange,
  onCommit,
}) => {
  const { t } = useI18n();
  const dr = edits.dynamicRange ?? 100;

  return (
    <div className="space-y-3">
      {/* Single-column full English names (no category tabs, no truncation) */}
      <div className="space-y-1 max-h-[240px] overflow-y-auto p-0.5 pr-1">
        {FILM_SIMULATIONS.map((sim) => {
          const isSelected = edits.filmSimulation === sim.id;
          return (
            <button
              key={sim.id}
              type="button"
              onClick={() => {
                onChange({ filmSimulation: sim.id as FilmSimulationId });
                onCommit();
              }}
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded text-left cursor-pointer transition-colors ${
                isSelected
                  ? 'bg-[#22334c] text-[#f1f6fc] font-medium'
                  : 'bg-[#0f1520] text-slate-200 hover:bg-[#192436]'
              }`}
            >
              <span
                className={`shrink-0 w-9 text-[9.5px] font-mono ${
                  isSelected ? 'text-[#8db6e6]' : 'text-slate-500'
                }`}
              >
                {sim.shortCode}
              </span>
              <span className="text-[11px]">{sim.id === 'none' ? t('なし', 'None') : sim.name}</span>
            </button>
          );
        })}
      </div>

      <div className="pt-2 border-t border-white/[0.06] space-y-2.5">
        <SliderControl
          label="適用強度"
          value={edits.filmStrength}
          min={0}
          max={100}
          defaultValue={100}
          unit="%"
          onChange={(v) => onChange({ filmStrength: v })}
          onCommit={onCommit}
        />

        {/* Dynamic Range: DR100 / DR200 / DR400 + continuous slider */}
        <div className="space-y-1">
          <SliderControl
            label="ダイナミックレンジ"
            value={dr}
            min={100}
            max={400}
            step={10}
            defaultValue={100}
            unit="%"
            onChange={(v) => onChange({ dynamicRange: v })}
            onCommit={onCommit}
          />
          <QuickSteps
            options={[
              { label: 'DR100', value: 100 },
              { label: 'DR200', value: 200 },
              { label: 'DR400', value: 400 },
            ]}
            current={dr}
            tolerance={15}
            onPick={(v) => {
              onChange({ dynamicRange: v });
              onCommit();
            }}
          />
        </div>

        {/* Color depth: OFF / WEAK / STRONG + continuous slider */}
        <div className="space-y-1">
          <SliderControl
            label="色の深み"
            value={edits.colorChromeEffect}
            min={0}
            max={100}
            defaultValue={0}
            onChange={(v) => onChange({ colorChromeEffect: v })}
            onCommit={onCommit}
          />
          <QuickSteps
            options={[
              { label: 'OFF', value: 0 },
              { label: 'WEAK', value: 50 },
              { label: 'STRONG', value: 100 },
            ]}
            current={edits.colorChromeEffect}
            onPick={(v) => {
              onChange({ colorChromeEffect: v });
              onCommit();
            }}
          />
        </div>

        {/* Blue depth: OFF / WEAK / STRONG + continuous slider */}
        <div className="space-y-1">
          <SliderControl
            label="青の深み"
            value={edits.colorChromeBlue}
            min={0}
            max={100}
            defaultValue={0}
            onChange={(v) => onChange({ colorChromeBlue: v })}
            onCommit={onCommit}
          />
          <QuickSteps
            options={[
              { label: 'OFF', value: 0 },
              { label: 'WEAK', value: 50 },
              { label: 'STRONG', value: 100 },
            ]}
            current={edits.colorChromeBlue}
            onPick={(v) => {
              onChange({ colorChromeBlue: v });
              onCommit();
            }}
          />
        </div>

        {/* Grain Effect: OFF / WEAK / STRONG + continuous slider */}
        <div className="space-y-1">
          <SliderControl
            label="グレイン・エフェクト"
            value={edits.grainEffect}
            min={0}
            max={100}
            defaultValue={0}
            onChange={(v) => onChange({ grainEffect: v })}
            onCommit={onCommit}
          />
          <QuickSteps
            options={[
              { label: 'OFF', value: 0 },
              { label: 'WEAK', value: 45 },
              { label: 'STRONG', value: 85 },
            ]}
            current={edits.grainEffect}
            onPick={(v) => {
              onChange({ grainEffect: v });
              onCommit();
            }}
          />
        </div>

        {/* Grain Size: SMALL / LARGE + continuous slider */}
        <div className="space-y-1">
          <SliderControl
            label="グレイン粒度"
            value={edits.grainSize}
            min={0}
            max={100}
            defaultValue={35}
            onChange={(v) => onChange({ grainSize: v })}
            onCommit={onCommit}
          />
          <QuickSteps
            options={[
              { label: 'SMALL', value: 30 },
              { label: 'LARGE', value: 75 },
            ]}
            current={edits.grainSize}
            tolerance={10}
            onPick={(v) => {
              onChange({ grainSize: v });
              onCommit();
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <SliderControl
            label="WBシフト R"
            value={edits.wbShiftR}
            min={-9}
            max={9}
            defaultValue={0}
            gradient="linear-gradient(90deg, #0ea5e9, #24344e, #ef4444)"
            onChange={(v) => onChange({ wbShiftR: v })}
            onCommit={onCommit}
          />
          <SliderControl
            label="WBシフト B"
            value={edits.wbShiftB}
            min={-9}
            max={9}
            defaultValue={0}
            gradient="linear-gradient(90deg, #22d3ee, #24344e, #3b82f6)"
            onChange={(v) => onChange({ wbShiftB: v })}
            onCommit={onCommit}
          />
        </div>
      </div>
    </div>
  );
};
