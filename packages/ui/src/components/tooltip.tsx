import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatShortcut } from '../lib/platform';

/** 应用根部放一个，可让相邻 Tooltip 之间免延迟切换；单独使用 Tooltip 时也会自带 Provider。 */
export function TooltipProvider({ children, delayDuration = 400 }: { children: ReactNode; delayDuration?: number }) {
  return (
    <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={300}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

export const TooltipContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>>(
  function TooltipContent({ className, sideOffset = 6, children, ...props }, ref) {
    return (
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          ref={ref}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            // 反色气泡：在亮暗两种主题下都与背景形成清晰对比
            'z-50 flex max-w-72 items-center gap-2 rounded-sm bg-[var(--text-primary)] px-2 py-1 text-xs font-medium text-[var(--bg-surface)]',
            'shadow-sm select-none',
            'data-[state=delayed-open]:animate-fade-in data-[state=instant-open]:animate-fade-in data-[state=closed]:animate-fade-out',
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    );
  },
);

export interface TooltipProps {
  content: ReactNode;
  /** 快捷键提示，如 'Ctrl+K' */
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** 默认 400ms（DESIGN 第 5 节） */
  delayDuration?: number;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** 触发元素，必须能接收 ref 与事件（原生元素或 forwardRef 组件） */
  children: ReactNode;
}

export function Tooltip({
  content,
  shortcut,
  side = 'top',
  align = 'center',
  delayDuration = 400,
  disabled,
  open,
  onOpenChange,
  className,
  children,
}: TooltipProps) {
  if (disabled || (content == null && !shortcut)) return <>{children}</>;
  return (
    <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={300}>
      <TooltipPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipContent side={side} align={align} className={className}>
          <span className="min-w-0 break-words">{content}</span>
          {shortcut ? (
            <span className="shrink-0 tracking-wide opacity-60">{formatShortcut(shortcut)}</span>
          ) : null}
        </TooltipContent>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
