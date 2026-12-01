import { useRef, type ReactElement } from 'react';
import { cn } from '@huaye/ui';

interface Props {
  /** 手柄位于被调整区域的哪一侧 */
  side: 'left' | 'right';
  onResize(dx: number): void;
  className?: string;
}

/** 面板之间的拖拽分隔条：可视宽度 1px，命中区域 7px */
export function ResizeHandle({ side, onResize, className }: Props): ReactElement {
  const last = useRef(0);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={cn(
        'group relative z-10 w-0 shrink-0 cursor-col-resize',
        className,
      )}
      onPointerDown={(e) => {
        last.current = e.clientX;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        document.body.style.cursor = 'col-resize';
      }}
      onPointerMove={(e) => {
        if (!(e.target as HTMLElement).hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - last.current;
        if (dx !== 0) {
          last.current = e.clientX;
          onResize(dx);
        }
      }}
      onPointerUp={(e) => {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
        document.body.style.cursor = '';
      }}
    >
      <div
        className={cn(
          'absolute inset-y-0 -left-[3px] w-[7px]',
          'after:absolute after:inset-y-0 after:left-[3px] after:w-px after:bg-transparent after:transition-colors group-hover:after:bg-accent',
          side === 'right' ? '' : '',
        )}
      />
    </div>
  );
}
