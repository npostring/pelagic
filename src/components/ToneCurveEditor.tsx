import { useI18n } from '../core/i18n';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { CurvePoint, ToneCurves } from '../types/photo';

interface ToneCurveEditorProps {
  curves: ToneCurves;
  onChange: (curves: ToneCurves) => void;
  onCommit: () => void;
}

type Channel = keyof ToneCurves;

const CHANNELS: Array<{ key: Channel; label: string; color: string }> = [
  { key: 'rgb', label: 'RGB', color: '#e2e8f0' },
  { key: 'red', label: 'R', color: '#f43f5e' },
  { key: 'green', label: 'G', color: '#22c55e' },
  { key: 'blue', label: 'B', color: '#38bdf8' },
];

const GRAPH_SIZE = 200;
const PAD = 12;

/**
 * Monotone cubic Hermite interpolation (Fritsch-Carlson) so the preview curve
 * matches smooth photographic tone curves without overshoot.
 */
function buildSmoothCurvePath(pts: CurvePoint[]): string {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) {
    return `M ${(pts[0].x * GRAPH_SIZE).toFixed(1)} ${((1 - pts[0].y) * GRAPH_SIZE).toFixed(1)}`;
  }
  const d: number[] = new Array(n - 1);
  const m: number[] = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(1e-5, pts[i + 1].x - pts[i].x);
    d[i] = (pts[i + 1].y - pts[i].y) / dx;
  }
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) * 0.5;
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        m[i] = tau * a * d[i];
        m[i + 1] = tau * b * d[i];
      }
    }
  }

  const samples = 64;
  const parts: string[] = [];
  for (let s = 0; s <= samples; s++) {
    const x = s / samples;
    let y: number;
    if (x <= pts[0].x) {
      y = pts[0].y;
    } else if (x >= pts[n - 1].x) {
      y = pts[n - 1].y;
    } else {
      let seg = 0;
      while (seg < n - 2 && x > pts[seg + 1].x) seg++;
      const x0 = pts[seg].x;
      const x1 = pts[seg + 1].x;
      const h = Math.max(1e-5, x1 - x0);
      const t = (x - x0) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      y = Math.max(
        0,
        Math.min(1, h00 * pts[seg].y + h10 * h * m[seg] + h01 * pts[seg + 1].y + h11 * h * m[seg + 1])
      );
    }
    parts.push(
      `${s === 0 ? 'M' : 'L'} ${(x * GRAPH_SIZE).toFixed(1)} ${((1 - y) * GRAPH_SIZE).toFixed(1)}`
    );
  }
  return parts.join(' ');
}

export const ToneCurveEditor: React.FC<ToneCurveEditorProps> = ({
  curves,
  onChange,
  onCommit,
}) => {
  const { t } = useI18n();
  const [channel, setChannel] = useState<Channel>('rgb');
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [draggingOut, setDraggingOut] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const pts = curves[channel];
  const activeColor = CHANNELS.find((c) => c.key === channel)?.color ?? '#e2e8f0';

  // Keep selectedIdx valid when switching channels or external resets
  const safeSelectedIdx =
    selectedIdx !== null && selectedIdx >= 0 && selectedIdx < pts.length ? selectedIdx : null;
  const canDeleteSelected =
    safeSelectedIdx !== null && safeSelectedIdx > 0 && safeSelectedIdx < pts.length - 1;

  // Exact SVG coordinate conversion via getScreenCTM() — 100% immune to aspect-ratio letterboxing!
  const getRawNormalized = (clientX: number, clientY: number) => {
    const svg = svgRef.current!;
    const ctm = svg.getScreenCTM();
    let svgX = 0;
    let svgY = 0;
    if (ctm) {
      const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
      svgX = pt.x;
      svgY = pt.y;
    } else {
      const rect = svg.getBoundingClientRect();
      const total = GRAPH_SIZE + PAD * 2;
      svgX = ((clientX - rect.left) / rect.width) * total - PAD;
      svgY = ((clientY - rect.top) / rect.height) * total - PAD;
    }
    return {
      rawX: svgX / GRAPH_SIZE,
      rawY: 1 - svgY / GRAPH_SIZE,
      x: Math.max(0, Math.min(1, svgX / GRAPH_SIZE)),
      y: Math.max(0, Math.min(1, 1 - svgY / GRAPH_SIZE)),
    };
  };

  const findNearestPoint = (rawX: number, rawY: number): number => {
    let best = -1;
    let bestDist = 0.095;
    for (let i = 0; i < pts.length; i++) {
      const dist = Math.hypot(pts[i].x - rawX, pts[i].y - rawY);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  };

  const updateChannelPoints = (nextPts: CurvePoint[]) => {
    onChange({
      ...curves,
      [channel]: [...nextPts].sort((a, b) => a.x - b.x),
    });
  };

  const deletePointAt = (idx: number) => {
    if (idx < 0 || idx >= pts.length) return;
    if (idx === 0) {
      const next = [...pts];
      next[0] = { x: 0, y: 0 };
      updateChannelPoints(next);
      onCommit();
      return;
    }
    if (idx === pts.length - 1) {
      const next = [...pts];
      next[next.length - 1] = { x: 1, y: 1 };
      updateChannelPoints(next);
      onCommit();
      return;
    }
    const next = pts.filter((_, i) => i !== idx);
    updateChannelPoints(next);
    setSelectedIdx(null);
    onCommit();
  };

  // Capture Delete / Backspace when a curve point is selected so it deletes the point
  // instead of trashing the photo!
  useEffect(() => {
    if (safeSelectedIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      deletePointAt(safeSelectedIdx);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeSelectedIdx, pts, channel, curves]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button === 2) return;
    if (e.button !== 0) return;
    const p = getRawNormalized(e.clientX, e.clientY);
    const hit = findNearestPoint(p.rawX, p.rawY);
    if (hit !== -1) {
      if (e.detail >= 2) {
        deletePointAt(hit);
        setDragIdx(null);
        return;
      }
      setSelectedIdx(hit);
      setDragIdx(hit);
      setDraggingOut(false);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    // Add a new control point
    if (pts.length < 10) {
      const clampedX = Math.max(0.02, Math.min(0.98, p.x));
      const next = [...pts, { x: clampedX, y: p.y }].sort((a, b) => a.x - b.x);
      const newIdx = next.findIndex((pt) => pt.x === clampedX && pt.y === p.y);
      updateChannelPoints(next);
      setSelectedIdx(newIdx);
      setDragIdx(newIdx);
      setDraggingOut(false);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = getRawNormalized(e.clientX, e.clientY);
    if (dragIdx === null) {
      const hit = findNearestPoint(p.rawX, p.rawY);
      setHoverIdx(hit !== -1 ? hit : null);
      return;
    }

    const isInterior = dragIdx > 0 && dragIdx < pts.length - 1;
    const isFarOutside =
      isInterior && (p.rawX < -0.14 || p.rawX > 1.14 || p.rawY < -0.14 || p.rawY > 1.14);
    setDraggingOut(isFarOutside);
    if (isFarOutside) return;

    const next = [...pts];
    if (dragIdx === 0) {
      next[0] = { x: 0, y: p.y };
    } else if (dragIdx === next.length - 1) {
      next[next.length - 1] = { x: 1, y: p.y };
    } else {
      const minX = next[dragIdx - 1].x + 0.025;
      const maxX = next[dragIdx + 1].x - 0.025;
      next[dragIdx] = { x: Math.max(minX, Math.min(maxX, p.x)), y: p.y };
    }
    updateChannelPoints(next);
  };

  const handlePointerUp = () => {
    if (dragIdx !== null) {
      if (draggingOut && dragIdx > 0 && dragIdx < pts.length - 1) {
        deletePointAt(dragIdx);
      } else {
        onCommit();
      }
      setDragIdx(null);
      setDraggingOut(false);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<SVGSVGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const p = getRawNormalized(e.clientX, e.clientY);
    const hit = findNearestPoint(p.rawX, p.rawY);
    if (hit !== -1) {
      deletePointAt(hit);
      setHoverIdx(null);
    }
  };

  const resetChannel = () => {
    updateChannelPoints([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]);
    setSelectedIdx(null);
    onCommit();
  };

  const smoothPath = useMemo(() => buildSmoothCurvePath(pts), [pts]);
  const activePt =
    dragIdx !== null
      ? pts[dragIdx]
      : hoverIdx !== null
        ? pts[hoverIdx]
        : safeSelectedIdx !== null
          ? pts[safeSelectedIdx]
          : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex gap-1">
          {CHANNELS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => {
                setChannel(c.key);
                setSelectedIdx(null);
              }}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                channel === c.key
                  ? 'bg-[#22334c] text-white'
                  : 'bg-[#0d1219] text-slate-400 hover:text-slate-200'
              }`}
              style={{ color: channel === c.key ? c.color : undefined }}
            >
              {c.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={resetChannel}
          className="text-[10px] text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
          title={t('このチャンネルのカーブをリセット', 'Reset channel curve')}
        >
          <RotateCcw className="w-3 h-3" />
          {t('リセット', 'Reset')}
        </button>
      </div>

      <svg
        ref={svgRef}
        viewBox={`${-PAD} ${-PAD} ${GRAPH_SIZE + PAD * 2} ${GRAPH_SIZE + PAD * 2}`}
        className={`w-full aspect-square rounded bg-[#080c14] border border-white/[0.08] touch-none select-none ${
          dragIdx !== null ? 'cursor-grabbing' : hoverIdx !== null ? 'cursor-grab' : 'cursor-crosshair'
        }`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (dragIdx === null) setHoverIdx(null);
        }}
        onContextMenu={handleContextMenu}
      >
        {/* Outer plot border */}
        <rect
          x={0}
          y={0}
          width={GRAPH_SIZE}
          height={GRAPH_SIZE}
          fill="none"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth={1}
        />
        {/* 4x4 Grid */}
        {[1, 2, 3].map((n) => (
          <React.Fragment key={n}>
            <line
              x1={n * 50}
              y1={0}
              x2={n * 50}
              y2={GRAPH_SIZE}
              stroke="rgba(255,255,255,0.06)"
            />
            <line
              x1={0}
              y1={n * 50}
              x2={GRAPH_SIZE}
              y2={n * 50}
              stroke="rgba(255,255,255,0.06)"
            />
          </React.Fragment>
        ))}
        {/* Reference diagonal */}
        <line
          x1={0}
          y1={GRAPH_SIZE}
          x2={GRAPH_SIZE}
          y2={0}
          stroke="rgba(255,255,255,0.14)"
          strokeDasharray="3 3"
        />

        {/* Smooth monotone cubic curve */}
        <path d={smoothPath} fill="none" stroke={activeColor} strokeWidth={1.8} />

        {/* Control points */}
        {pts.map((p, idx) => {
          const isSelected = idx === safeSelectedIdx;
          const isHovered = idx === hoverIdx || idx === dragIdx;
          const isMarkedDelete = idx === dragIdx && draggingOut;
          return (
            <g key={idx}>
              {(isSelected || isHovered) && (
                <circle
                  cx={p.x * GRAPH_SIZE}
                  cy={(1 - p.y) * GRAPH_SIZE}
                  r={9}
                  fill={
                    isMarkedDelete
                      ? 'rgba(244,63,94,0.28)'
                      : isSelected
                        ? 'rgba(91,147,214,0.28)'
                        : 'rgba(255,255,255,0.12)'
                  }
                />
              )}
              <circle
                cx={p.x * GRAPH_SIZE}
                cy={(1 - p.y) * GRAPH_SIZE}
                r={isSelected || isHovered ? 5.2 : 4.2}
                fill={
                  isMarkedDelete
                    ? '#f43f5e'
                    : isSelected
                      ? activeColor
                      : '#080c14'
                }
                stroke={isMarkedDelete ? '#fda4af' : activeColor}
                strokeWidth={2}
              />
            </g>
          );
        })}
      </svg>

      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 tabular-nums min-h-[22px]">
        {canDeleteSelected ? (
          <button
            type="button"
            onClick={() => deletePointAt(safeSelectedIdx!)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1a2638] hover:bg-rose-500/25 text-slate-200 hover:text-rose-200 cursor-pointer transition-colors"
          >
            <Trash2 className="w-3 h-3" />
            <span>{t('選択点を削除 (Del)', 'Delete point (Del)')}</span>
          </button>
        ) : (
          <span className="text-slate-500">{t('点を選択して Del / 右クリックで削除', 'Select point & press Del / Right-click to remove')}</span>
        )}
        {activePt && (
          <span className="text-slate-300 font-mono shrink-0">
            {Math.round(activePt.x * 255)} → {Math.round(activePt.y * 255)}
          </span>
        )}
      </div>
    </div>
  );
};
