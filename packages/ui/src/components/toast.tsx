import { CircleCheck, CircleX, Info, TriangleExclamationPoint } from 'lucide-react';
import type { ReactNode } from 'react';
import { Toaster as SonnerToaster, toast, type ExternalToast, type ToasterProps } from 'sonner';
import { cn } from '../lib/cn';
import { useResolvedTheme } from '../lib/use-theme';
import { Spinner } from './spinner';

export { toast };
export type { ExternalToast, ToasterProps };

/**
 * 全局 Toast 容器，应用根部挂一次。
 * 使用 sonner 的 unstyled 模式，外观完全由 token 类名决定，从而与其他浮层保持一致。
 */
export function Toaster({ toastOptions, className, ...props }: ToasterProps) {
  const theme = useResolvedTheme();
  return (
    <SonnerToaster
      theme={theme}
      position="bottom-center"
      gap={8}
      offset={24}
      visibleToasts={4}
      className={cn('huaye-toaster', className)}
      icons={{
        success: <CircleCheck className="size-4 text-success" strokeWidth={1.75} />,
        error: <CircleX className="size-4 text-danger" strokeWidth={1.75} />,
        warning: <TriangleExclamationPoint className="size-4 text-warning" strokeWidth={1.75} />,
        info: <Info className="size-4 text-accent" strokeWidth={1.75} />,
        loading: <Spinner size="md" className="text-secondary" />,
      }}
      {...props}
      toastOptions={{
        ...toastOptions,
        unstyled: true,
        classNames: {
          toast: cn(
            'group flex w-(--width) items-center gap-3 rounded-xl border border-border bg-surface py-2.5 pr-2.5 pl-4',
            'text-base text-primary shadow-sm',
          ),
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'font-medium leading-snug',
          description: 'text-sm text-secondary leading-snug',
          icon: 'flex shrink-0 items-center',
          actionButton: cn(
            'h-7 shrink-0 rounded-md px-2.5 text-sm font-medium text-accent transition-colors',
            'hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent',
          ),
          cancelButton:
            'h-7 shrink-0 rounded-md px-2.5 text-sm font-medium text-secondary transition-colors hover:bg-subtle hover:text-primary',
          closeButton: 'text-tertiary hover:text-primary',
          ...toastOptions?.classNames,
        },
      }}
    />
  );
}

/**
 * 「已删除 · 撤销」模式的快捷方法（DESIGN 原则：可撤销优于确认）。
 * 返回 toast id，可用 toast.dismiss(id) 提前关闭。
 */
export function toastUndo(message: ReactNode, onUndo: () => void, options?: ExternalToast): string | number {
  return toast(message, {
    duration: 6000,
    ...options,
    action: { label: '撤销', onClick: onUndo },
  });
}
