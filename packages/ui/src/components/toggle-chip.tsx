import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../lib/cn';

export interface ToggleChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  pressed: boolean;
  onPressedChange?: (pressed: boolean) => void;
  /** 右上角小圆点：提示该值被用户手动改过（与自动值不同来源） */
  marked?: boolean;
}

/**
 * 可点击的标签：外形与 Badge 一致，开为强调色底，关为虚线描边的淡色。
 * 用于列表行内的就地开关（如模型能力），比 Switch 更省空间、语义更像"标签"。
 */
export const ToggleChip = forwardRef<HTMLButtonElement, ToggleChipProps>(function ToggleChip(
  { pressed, onPressedChange, marked, className, children, onClick, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={pressed}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onPressedChange?.(!pressed);
      }}
      className={cn(
        'relative inline-flex h-5 shrink-0 cursor-default items-center gap-1 rounded-sm border px-1.5 text-xs font-medium outline-none select-none',
        'transition-[background-color,color,border-color] duration-fast',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
        'disabled:pointer-events-none disabled:opacity-40',
        '[&_svg]:size-3 [&_svg]:[stroke-width:1.75]',
        pressed
          ? 'border-transparent bg-accent-soft text-accent hover:bg-accent-soft/70'
          : 'border-dashed border-border-strong bg-transparent text-tertiary hover:bg-subtle hover:text-secondary',
        className,
      )}
      {...props}
    >
      {children}
      {marked ? <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-surface" /> : null}
    </button>
  );
});
