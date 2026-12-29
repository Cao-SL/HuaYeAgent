import { useRef, type ReactElement } from 'react';
import { cn } from '@huaye/ui';
import { useT } from '../i18n';

/** 方向键每次移动的像素；按住 Shift 走大步 */
const STEP = 16;
const BIG_STEP = 64;

interface Props {
  /** x：左右拖动改宽度（默认）；y：上下拖动改高度 */
  axis?: 'x' | 'y';
  /** 手柄位于被调整区域的哪一侧（只影响语义，命中区域对称） */
  side?: 'left' | 'right';
  /** 拖动的增量（像素）：x 轴向右为正，y 轴向下为正 */
  onResize(delta: number): void;
  className?: string;
}

/** 面板之间的拖拽分隔条：可视宽度 1px，命中区域 7px */
export function ResizeHandle({ axis = 'x', onResize, className }: Props): ReactElement {
  const t = useT();
  const last = useRef(0);
  const horizontal = axis === 'x';
  return (
    <div
      role="separator"
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-label={t('common.resizeHandle')}
      tabIndex={0}
      onKeyDown={(e) => {
        const back = horizontal ? 'ArrowLeft' : 'ArrowUp';
        const forward = horizontal ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== back && e.key !== forward) return;
        e.preventDefault();
        onResize((e.key === back ? -1 : 1) * (e.shiftKey ? BIG_STEP : STEP));
      }}
      // 本身宽度是 0，默认的焦点框画不出来：聚焦时和悬停一样点亮那条线
      className={cn('group relative z-10 shrink-0 outline-none', horizontal ? 'w-0 cursor-col-resize' : 'h-0 cursor-row-resize', className)}
      onPointerDown={(e) => {
        last.current = horizontal ? e.clientX : e.clientY;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize';
      }}
      onPointerMove={(e) => {
        if (!(e.target as HTMLElement).hasPointerCapture(e.pointerId)) return;
        const pos = horizontal ? e.clientX : e.clientY;
        const delta = pos - last.current;
        if (delta !== 0) {
          last.current = pos;
          onResize(delta);
        }
      }}
      onPointerUp={(e) => {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
        document.body.style.cursor = '';
      }}
    >
      <div
        className={cn(
          'absolute after:absolute after:bg-transparent after:transition-colors group-hover:after:bg-accent group-focus-visible:after:bg-accent',
          horizontal
            ? 'inset-y-0 -left-[3px] w-[7px] after:inset-y-0 after:left-[3px] after:w-px'
            : 'inset-x-0 -top-[3px] h-[7px] after:inset-x-0 after:top-[3px] after:h-px',
        )}
      />
    </div>
  );
}
