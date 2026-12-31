import { CircleCheck, CircleX, Info, TriangleExclamationPoint } from 'lucide-react';
import type { ReactNode } from 'react';
import { Toaster as SonnerToaster, toast, type ExternalToast, type ToasterProps } from 'sonner';
import { cn } from '../lib/cn';
import { getUiStrings } from '../lib/ui-strings';
import { useResolvedTheme } from '../lib/use-theme';
import { glassSurface } from './popover';
import { Spinner } from './spinner';

export { toast };
export type { ExternalToast, ToasterProps };

/**
 * 应用标题栏高 52px，整条是窗口拖拽区，压在上面的按钮会点不动；再往下留 8px 间隙。
 * 只给 top：调用方改用底部位置时，其余三边仍是 sonner 的默认边距。
 */
const TOASTER_OFFSET = { top: 60 };

/**
 * 全局 Toast 容器，应用根部挂一次。
 * 使用 sonner 的 unstyled 模式，外观完全由 token 类名决定，从而与其他浮层保持一致。
 */
export function Toaster({ toastOptions, className, ...props }: ToasterProps) {
  const theme = useResolvedTheme();
  return (
    <SonnerToaster
      theme={theme}
      // 放底部会盖住输入框下面那一行（文件夹、分支、权限模式）
      position="top-center"
      gap={8}
      offset={TOASTER_OFFSET}
      // 窗口窄于 600px 时 sonner 改用这一组边距，默认 16px 会落进标题栏
      mobileOffset={TOASTER_OFFSET}
      visibleToasts={4}
      // 模态对话框打开时 Radix 给 body 设了 pointer-events: none，Toast 会继承而点不动，需显式恢复
      className={cn('huaye-toaster pointer-events-auto', className)}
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
            'group flex w-(--width) items-center gap-2.5 rounded-xl py-2 pr-2 pl-3.5 text-sm',
            glassSurface,
          ),
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'font-medium leading-snug',
          // sonner 在暗色主题下给说明文字写死了一个接近白色的颜色，优先级比普通类高，要用 ! 盖过
          description: 'text-xs text-secondary! leading-snug',
          icon: 'flex shrink-0 items-center',
          // sonner 默认把加载图标绝对定位到提示正中间，和文字分开；这里让它和其它图标一样排在文字前面
          loader: 'static! transform-none!',
          actionButton: cn(
            'h-6 shrink-0 rounded-sm px-2 text-sm font-medium text-accent transition-colors',
            'hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent',
          ),
          cancelButton:
            'h-6 shrink-0 rounded-sm px-2 text-sm font-medium text-secondary transition-colors hover:bg-subtle hover:text-primary',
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
    action: { label: getUiStrings().undo, onClick: onUndo },
  });
}
