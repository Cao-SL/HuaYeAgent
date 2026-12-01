import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Spinner } from './spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** 加载中：显示 Spinner 并禁用点击 */
  loading?: boolean;
  /** 文字前的图标（loading 时被 Spinner 替换） */
  icon?: ReactNode;
  /** 文字后的图标 */
  iconRight?: ReactNode;
}

/** 所有按钮共享的交互骨架：hover / active / focus-visible / disabled 四态。 */
export const buttonBase =
  'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium select-none ' +
  'transition-[background-color,color,border-color,box-shadow,opacity,filter] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:pointer-events-none disabled:opacity-45 aria-busy:cursor-progress ' +
  '[&_svg]:shrink-0 [&_svg]:[stroke-width:1.75]';

export const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent shadow-control hover:bg-accent-hover active:brightness-95',
  secondary: 'bg-control text-primary shadow-control hover:bg-control-hover active:bg-subtle',
  ghost: 'text-secondary hover:bg-subtle hover:text-primary active:bg-muted',
  danger: 'bg-danger text-on-accent shadow-control hover:bg-danger-hover active:brightness-95',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-6 gap-1 rounded-sm px-2 text-xs [&_svg]:size-3.5',
  md: 'h-7 gap-1.5 rounded-md px-3 text-sm [&_svg]:size-4',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, icon, iconRight, disabled, className, children, type, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(buttonBase, buttonVariants[variant], sizes[size], className)}
      {...props}
    >
      {loading ? <Spinner size={size === 'sm' ? 'xs' : 'sm'} /> : icon}
      {children}
      {iconRight}
    </button>
  );
});
