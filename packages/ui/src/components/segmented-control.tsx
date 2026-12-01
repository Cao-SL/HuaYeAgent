import { forwardRef, useRef, type KeyboardEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { cn } from '../lib/cn';

/** macOS Segmented Control 的轨道。Tabs 的 segmented 变体复用同一套外观。 */
export const segmentedTrackClass =
  'inline-flex items-center gap-0.5 rounded-md bg-subtle p-0.5 shadow-[inset_0_0_0_0.5px_var(--border-glass)]';

/**
 * 分段项：选中为浮起的白块（暗色为浅灰块）+ 极轻阴影；相邻未选中项之间有细分隔线。
 * 选中态统一用 data-state="active"（与 Radix Tabs 相同），两处共享样式。
 */
export const segmentedItemClass =
  'relative inline-flex h-full min-w-0 items-center justify-center gap-1.5 rounded-sm px-2.5 whitespace-nowrap ' +
  'text-secondary outline-none select-none transition-[background-color,color,box-shadow] duration-fast ' +
  'hover:text-primary data-[state=active]:bg-elevated data-[state=active]:text-primary data-[state=active]:shadow-control ' +
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ' +
  'disabled:pointer-events-none disabled:opacity-40 ' +
  'before:absolute before:inset-y-1.5 before:-left-[1.5px] before:w-px before:bg-border-strong before:transition-opacity ' +
  'first:before:hidden data-[state=active]:before:opacity-0 [[data-state=active]+&]:before:opacity-0 ' +
  '[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:[stroke-width:1.75]';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** 只有图标时的读屏名称 */
  'aria-label'?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  size?: 'sm' | 'md';
  /** 撑满父容器宽度，各段等分 */
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

/**
 * macOS 风格分段控件（单选）。语义为 radiogroup：←/→ 在选项间移动并立即选中。
 * 用于设置里的少量互斥选项（主题、视图模式等）；需要切换内容面板时用 Tabs。
 */
function SegmentedControlInner<T extends string>(
  { options, value, onValueChange, size = 'md', fullWidth, disabled, className, 'aria-label': ariaLabel }: SegmentedControlProps<T>,
  ref: Ref<HTMLDivElement>,
) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (from: number, dir: 1 | -1) => {
    const n = options.length;
    for (let step = 1; step <= n; step++) {
      const i = (from + dir * step + n) % n;
      const opt = options[i];
      if (opt && !opt.disabled) {
        onValueChange(opt.value);
        buttons.current[i]?.focus();
        return;
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      move(index, 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(index, -1);
    }
  };

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={cn(
        segmentedTrackClass,
        size === 'sm' ? 'h-6 text-xs' : 'h-7 text-sm',
        fullWidth ? 'w-full' : undefined,
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={opt['aria-label']}
            data-state={active ? 'active' : 'inactive'}
            // 漫游 tabindex：整组只占一个 Tab 位
            tabIndex={active ? 0 : -1}
            disabled={disabled || opt.disabled}
            onClick={() => onValueChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(segmentedItemClass, size === 'sm' && 'px-2', fullWidth && 'flex-1')}
          >
            {opt.icon}
            {opt.label != null ? <span className="truncate">{opt.label}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export const SegmentedControl = forwardRef(SegmentedControlInner) as <T extends string = string>(
  props: SegmentedControlProps<T> & { ref?: Ref<HTMLDivElement> },
) => ReactElement;
