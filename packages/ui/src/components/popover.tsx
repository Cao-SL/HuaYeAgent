import * as PopoverPrimitive from '@radix-ui/react-popover';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '../lib/cn';

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

/**
 * 毛玻璃表面（不含圆角）：半透明底 + backdrop-blur + 1px 半透明描边 + 极轻阴影。
 * 菜单、Popover、命令面板、Toast 共用，保证所有浮层质感一致（DESIGN 3.1）。
 */
export const glassSurface =
  'border border-glass-border bg-popover text-primary shadow-sm backdrop-blur-xl backdrop-saturate-150 outline-none';

/** 浮层表面：毛玻璃 + 16px 圆角 + 弹出动效（从触发点方向缩放）。 */
export const floatingSurface = cn(
  'z-50 rounded-xl',
  glassSurface,
  'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
);

export const PopoverContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>>(
  function PopoverContent({ className, align = 'center', sideOffset = 6, ...props }, ref) {
    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={ref}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            floatingSurface,
            'w-72 max-w-[calc(100vw-16px)] origin-(--radix-popover-content-transform-origin) p-4 text-sm',
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Portal>
    );
  },
);
