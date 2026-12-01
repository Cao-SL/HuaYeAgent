import * as SwitchPrimitive from '@radix-ui/react-switch';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '../lib/cn';

export interface SwitchProps extends ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  /** md ≈ macOS 常规尺寸（38×22），sm ≈ 迷你尺寸（26×16） */
  size?: 'sm' | 'md';
}

/** macOS 风格 Toggle：开启为主色胶囊，白色圆钮带极轻阴影，滑动有缓动。 */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch({ size = 'md', className, ...props }, ref) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        'peer relative inline-flex shrink-0 items-center rounded-full p-0.5',
        'bg-toggle-off shadow-[inset_0_0_0_0.5px_var(--border-glass)] transition-colors duration-normal ease-standard',
        'data-[state=checked]:bg-accent',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-4 w-6.5' : 'h-5.5 w-9.5',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-[var(--on-accent)] shadow-control',
          'transition-transform duration-normal ease-standard',
          size === 'sm' ? 'size-3 data-[state=checked]:translate-x-2.5' : 'size-4.5 data-[state=checked]:translate-x-4',
        )}
      />
    </SwitchPrimitive.Root>
  );
});
