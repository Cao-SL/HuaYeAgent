import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

/** 输入类控件共享样式：静止时低对比边框，聚焦时主色边框 + 柔和光晕。 */
export const fieldBase =
  'w-full min-w-0 rounded-md border border-border bg-surface text-sm text-primary placeholder:text-tertiary ' +
  'transition-[border-color,box-shadow,background-color] outline-none ' +
  'hover:border-border-strong focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent/25 ' +
  'disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60 ' +
  'aria-invalid:border-danger aria-invalid:focus-visible:ring-danger/20';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: 'sm' | 'md';
  /** 左侧图标（如搜索） */
  leading?: ReactNode;
  /** 右侧附加内容（如清除按钮、单位） */
  trailing?: ReactNode;
  /** 错误态：红色边框并设置 aria-invalid */
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { size = 'md', leading, trailing, invalid, className, ...props },
  ref,
) {
  const decorated = Boolean(leading || trailing);
  const input = (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        fieldBase,
        size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7 px-2.5',
        leading ? (size === 'sm' ? 'pl-6.5' : 'pl-8') : undefined,
        trailing ? 'pr-8' : undefined,
        decorated ? undefined : className,
      )}
      {...props}
    />
  );
  if (!decorated) return input;
  return (
    <div className={cn('relative flex w-full items-center', className)}>
      {leading ? (
        <span className="pointer-events-none absolute left-2.5 flex text-tertiary [&_svg]:size-4 [&_svg]:[stroke-width:1.75]">
          {leading}
        </span>
      ) : null}
      {input}
      {trailing ? <span className="absolute right-1.5 flex items-center text-tertiary">{trailing}</span> : null}
    </div>
  );
});
