import React, { useRef } from 'react';

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CropOverlayProps {
  cropRect: CropRect;
  onChange: (next: CropRect) => void;
  onCommit: () => void;
}

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se';

export const CropOverlay: React.FC<CropOverlayProps> = ({
  cropRect,
  onChange,
  onCommit,
}) => {
  const boxRef = useRef<HTMLDivElement | null>(null);

  const startDrag = (mode: DragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const container = boxRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...cropRect };
    const minSize = 0.08;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / Math.max(1, rect.width);
      const dy = (ev.clientY - startY) / Math.max(1, rect.height);
      let { x, y, w, h } = orig;

      if (mode === 'move') {
        x = Math.max(0, Math.min(1 - w, orig.x + dx));
        y = Math.max(0, Math.min(1 - h, orig.y + dy));
      } else if (mode === 'se') {
        w = Math.max(minSize, Math.min(1 - x, orig.w + dx));
        h = Math.max(minSize, Math.min(1 - y, orig.h + dy));
      } else if (mode === 'nw') {
        const right = orig.x + orig.w;
        const bottom = orig.y + orig.h;
        x = Math.max(0, Math.min(right - minSize, orig.x + dx));
        y = Math.max(0, Math.min(bottom - minSize, orig.y + dy));
        w = right - x;
        h = bottom - y;
      } else if (mode === 'ne') {
        const bottom = orig.y + orig.h;
        y = Math.max(0, Math.min(bottom - minSize, orig.y + dy));
        w = Math.max(minSize, Math.min(1 - orig.x, orig.w + dx));
        h = bottom - y;
      } else if (mode === 'sw') {
        const right = orig.x + orig.w;
        x = Math.max(0, Math.min(right - minSize, orig.x + dx));
        w = right - x;
        h = Math.max(minSize, Math.min(1 - orig.y, orig.h + dy));
      }

      onChange({ x, y, w, h });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      onCommit();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div ref={boxRef} className="absolute inset-0 select-none pointer-events-none">
      {/* Interactive Crop Frame */}
      <div
        onPointerDown={(e) => startDrag('move', e)}
        className="absolute border border-white/95 cursor-move pointer-events-auto shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
        style={{
          left: `${cropRect.x * 100}%`,
          top: `${cropRect.y * 100}%`,
          width: `${cropRect.w * 100}%`,
          height: `${cropRect.h * 100}%`,
        }}
      >
        {/* Rule of Thirds Grid */}
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/35" />
          <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/35" />
          <div className="absolute top-1/3 left-0 right-0 h-px bg-white/35" />
          <div className="absolute top-2/3 left-0 right-0 h-px bg-white/35" />
        </div>

        {/* 4 Corner L-Handles */}
        <div
          onPointerDown={(e) => startDrag('nw', e)}
          className="absolute -top-1 -left-1 w-4 h-4 border-t-[3px] border-l-[3px] border-white cursor-nwse-resize"
        />
        <div
          onPointerDown={(e) => startDrag('ne', e)}
          className="absolute -top-1 -right-1 w-4 h-4 border-t-[3px] border-r-[3px] border-white cursor-nesw-resize"
        />
        <div
          onPointerDown={(e) => startDrag('sw', e)}
          className="absolute -bottom-1 -left-1 w-4 h-4 border-b-[3px] border-l-[3px] border-white cursor-nesw-resize"
        />
        <div
          onPointerDown={(e) => startDrag('se', e)}
          className="absolute -bottom-1 -right-1 w-4 h-4 border-b-[3px] border-r-[3px] border-white cursor-nwse-resize"
        />
      </div>
    </div>
  );
};
