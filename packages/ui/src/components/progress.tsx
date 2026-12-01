import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  /** 0–100；超出范围会被截断 */
  value: number;
  /** 读屏文字 */
  label?: string;
}

/** 细进度条（下载、导出等可量化的后台任务）；不可量化的等待用 Spinner。 */
export const Progress = forwardRef<HTMLDivElement, ProgressProps>(function Progress({ value, label, className, ...props }, ref) {
  const strings = useUiStrings();
  const v = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  return (
    <div
      ref={ref}
      role="progressbar"
      aria-label={label ?? strings.progress}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v)}
      className={cn('h-1 w-full overflow-hidden rounded-full bg-subtle', className)}
      {...props}
    >
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-normal ease-standard motion-reduce:transition-none"
        style={{ width: `${v}%` }}
      />
    </div>
  );
});
