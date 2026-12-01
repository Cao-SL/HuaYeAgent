import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '../lib/cn';

export interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  orientation?: 'vertical' | 'horizontal' | 'both';
  /** 在上下边缘显示淡出遮罩，提示还有内容 */
  fade?: boolean;
}

/**
 * 原生滚动 + 主题化细滚动条（见 theme.css）。
 * 不自绘滚动条：原生滚动在 Electron 中性能最好，且保留系统惯性与键盘滚动。
 */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { orientation = 'vertical', fade, className, children, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn(
        'relative min-h-0 min-w-0 overscroll-contain',
        orientation === 'vertical' && 'overflow-x-hidden overflow-y-auto',
        orientation === 'horizontal' && 'overflow-x-auto overflow-y-hidden',
        orientation === 'both' && 'overflow-auto',
        fade && '[mask-image:linear-gradient(to_bottom,transparent,black_12px,black_calc(100%-12px),transparent)]',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
});
