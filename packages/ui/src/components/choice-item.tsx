import { Check } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface ChoiceItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'role'> {
  /** radio：几项里选一个，外层要有 role="radiogroup"；checkbox：可以同时选多个 */
  type: 'radio' | 'checkbox';
  checked: boolean;
  label: ReactNode;
  /** 标签下面的一行说明 */
  description?: ReactNode;
  /** 行尾内容，如数字键提示 */
  trailing?: ReactNode;
}

/**
 * 带说明的选项行，整行可点。圆形 + 圆点是单选，方形 + 勾是多选：选没选中看形状就知道，不只靠颜色。
 * 方向键怎么移动、哪一项占 Tab 位由使用方决定，这里只管一项的外观和语义。
 */
export const ChoiceItem = forwardRef<HTMLButtonElement, ChoiceItemProps>(function ChoiceItem(
  { type, checked, label, description, trailing, className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      role={type}
      aria-checked={checked}
      data-state={checked ? 'checked' : 'unchecked'}
      className={cn(
        'group/choice flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-primary',
        'transition-colors duration-fast',
        // 选项紧挨着排，焦点环画在里面才不会被相邻的行和卡片边缘盖住
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        'disabled:pointer-events-none disabled:opacity-45 aria-disabled:opacity-60',
        checked ? 'bg-accent-soft' : 'hover:bg-subtle active:bg-muted',
        className,
      )}
      {...props}
    >
      {/* 与第一行文字等高，标签换行时仍对齐第一行 */}
      <span aria-hidden className="flex h-5 shrink-0 items-center">
        <span
          className={cn(
            'flex size-4 items-center justify-center border transition-[background-color,border-color] duration-fast',
            type === 'radio' ? 'rounded-full' : 'rounded-[calc(var(--radius-control)-2px)]',
            checked ? 'border-transparent bg-accent text-on-accent' : 'border-border-strong bg-surface group-hover/choice:border-accent',
          )}
        >
          {checked && (type === 'radio' ? <span className="size-1.5 rounded-full bg-current" /> : <Check className="size-3" strokeWidth={2.5} />)}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere">{label}</span>
        {description ? <span className="block text-xs wrap-anywhere text-secondary">{description}</span> : null}
      </span>
      {trailing ? <span className="flex h-5 shrink-0 items-center">{trailing}</span> : null}
    </button>
  );
});
