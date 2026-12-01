import type { ReactElement } from 'react';
import { cn } from '@huaye/ui';

/**
 * 应用标识：主色圆角方块 + 两片叶子（「华叶」）。
 * 只用 bg-accent / currentColor，因此会随用户选择的强调色与深浅主题自动变化。
 */
export function AppMark({ size = 'md', className }: { size?: 'md' | 'lg' | 'xl'; className?: string }): ReactElement {
  return (
    <div
      aria-hidden
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden bg-accent text-on-accent shadow-control',
        size === 'md' && 'size-8 rounded-md',
        size === 'lg' && 'size-14 rounded-xl',
        size === 'xl' && 'size-18 rounded-xl',
        className,
      )}
    >
      {/* 顶部高光，模拟 macOS 图标的体积感 */}
      <span className="absolute inset-x-0 top-0 h-1/2 bg-on-accent/15" />
      <svg viewBox="0 0 32 32" className="relative size-3/5" fill="currentColor">
        <path d="M16 4c5.5 3.2 8 7.6 8 12.2 0 4.6-3.1 8.2-8 11.8-4.9-3.6-8-7.2-8-11.8C8 11.6 10.5 7.2 16 4Z" opacity="0.55" />
        <path d="M5 13.5c6.3-.6 10.6 1.4 12.9 5.4 2.3 4 1.6 8.7-1.9 9.1-4.1.5-7.6-1.4-9.6-4.9C4.6 20 4.3 16.9 5 13.5Z" />
        <path d="M27 13.5c-6.3-.6-10.6 1.4-12.9 5.4-2.3 4-1.6 8.7 1.9 9.1 4.1.5 7.6-1.4 9.6-4.9 1.8-3.1 2.1-6.2 1.4-9.6Z" opacity="0.85" />
      </svg>
    </div>
  );
}
