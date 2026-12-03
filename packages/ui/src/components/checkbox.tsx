import { Check, Minus } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../lib/cn';

export interface CheckboxProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  /** 'indeterminate' 用于「全选」这类部分选中的状态 */
  checked: boolean | 'indeterminate';
  onCheckedChange?: (checked: boolean) => void;
}

/**
 * 复选框：用 button + role="checkbox" 实现，键盘空格切换由 button 原生提供。
 * 没用 Radix Checkbox：只为这一个控件多引一个依赖不划算，行为也足够简单。
 * 部分选中时再点一次变为全选，与 macOS 一致。
 */
export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
  { checked, onCheckedChange, className, onClick, type = 'button', ...props },
  ref,
) {
  const on = checked !== false;
  return (
    <button
      ref={ref}
      type={type}
      role="checkbox"
      aria-checked={checked === 'indeterminate' ? 'mixed' : checked}
      data-state={checked === 'indeterminate' ? 'indeterminate' : checked ? 'checked' : 'unchecked'}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onCheckedChange?.(checked !== true);
      }}
      className={cn(
        'inline-flex size-4 shrink-0 cursor-default items-center justify-center rounded-[calc(var(--radius-control)-2px)] border outline-none',
        'transition-[background-color,border-color] duration-fast',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:pointer-events-none disabled:opacity-45',
        '[&_svg]:size-3 [&_svg]:[stroke-width:2.5]',
        on
          ? 'border-transparent bg-accent text-[var(--on-accent)]'
          : 'border-border-strong bg-surface hover:border-accent',
        className,
      )}
      {...props}
    >
      {checked === 'indeterminate' ? <Minus aria-hidden /> : checked ? <Check aria-hidden /> : null}
    </button>
  );
});
