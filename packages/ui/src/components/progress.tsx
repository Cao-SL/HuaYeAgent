import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  /** 0–100；超出范围会被截断 */
  value: number;
  /** 读屏文字 */
  label?: string;
}

export interface ProgressRingProps extends Omit<HTMLAttributes<SVGSVGElement>, 'children'> {
  /** 0–100；超出范围会被截断 */
  value: number;
  /** 读屏文字；不给时视为装饰（由外层控件提供可读文字） */
  label?: string;
}

/**
 * 环形占用指示，用于工具栏这类放不下进度条的地方（如上下文用量）。
 * 颜色跟随 currentColor，调用方用 text-* token 表达状态，组件不内置阈值语义。
 */
export const ProgressRing = forwardRef<SVGSVGElement, ProgressRingProps>(function ProgressRing(
  { value, label, className, ...props },
  ref,
) {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  // r=6 在 16px 视框里给 2px 描边留出边距
  const c = 2 * Math.PI * 6;
  const a11y = label
    ? {
        role: 'progressbar',
        'aria-label': label,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': Math.round(v),
      }
    : { 'aria-hidden': true };
  return (
    <svg
      ref={ref}
      viewBox="0 0 16 16"
      className={cn('size-4 shrink-0 -rotate-90', className)}
      {...a11y}
      {...props}
    >
      <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2" className="stroke-border" />
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        strokeWidth="2"
        stroke="currentColor"
        // 圆头在 0% 时会留下一个点，空环要真的空
        strokeLinecap={v > 0 ? 'round' : 'butt'}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - v / 100)}
        className="transition-[stroke-dashoffset] duration-normal ease-standard motion-reduce:transition-none"
      />
    </svg>
  );
});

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
