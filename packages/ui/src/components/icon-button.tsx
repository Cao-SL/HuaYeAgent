import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { buttonBase, buttonVariants, type ButtonVariant } from './button';
import { Spinner } from './spinner';
import { Tooltip } from './tooltip';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 无障碍名称，同时作为 Tooltip 文案（必填：纯图标按钮必须可被理解） */
  label: string;
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: 'xs' | 'sm' | 'md';
  /** Tooltip 中展示的快捷键，如 'Ctrl+B' */
  shortcut?: string;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  /** 不显示 Tooltip */
  hideTooltip?: boolean;
  loading?: boolean;
  /** 切换型按钮的按下态 */
  active?: boolean;
}

const sizes = {
  xs: 'size-5 rounded-sm [&_svg]:size-3.5',
  sm: 'size-6 rounded-sm [&_svg]:size-4',
  md: 'size-7 rounded-md [&_svg]:size-4.5',
} as const;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon,
    variant = 'ghost',
    size = 'md',
    shortcut,
    tooltipSide,
    hideTooltip,
    loading,
    active,
    disabled,
    className,
    type,
    ...props
  },
  ref,
) {
  return (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide} disabled={hideTooltip}>
      <button
        ref={ref}
        type={type ?? 'button'}
        aria-label={label}
        aria-pressed={active}
        aria-busy={loading || undefined}
        disabled={disabled || loading}
        data-active={active ? '' : undefined}
        className={cn(
          buttonBase,
          buttonVariants[variant],
          sizes[size],
          'data-[active]:bg-accent-soft data-[active]:text-accent',
          className,
        )}
        {...props}
      >
        {loading ? <Spinner size={size === 'md' ? 'md' : 'sm'} /> : icon}
      </button>
    </Tooltip>
  );
});
