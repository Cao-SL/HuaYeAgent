import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '../lib/cn';

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  /** 便捷形状：文本行 / 圆形头像 / 块 */
  shape?: 'text' | 'circle' | 'block';
}

export const Skeleton = forwardRef<HTMLDivElement, SkeletonProps>(function Skeleton({ shape = 'block', className, ...props }, ref) {
  return (
    <div
      ref={ref}
      aria-hidden
      className={cn(
        'animate-shimmer bg-subtle',
        shape === 'text' && 'h-3.5 rounded-sm',
        shape === 'circle' && 'aspect-square rounded-full',
        shape === 'block' && 'rounded-lg',
        className,
      )}
      {...props}
    />
  );
});
