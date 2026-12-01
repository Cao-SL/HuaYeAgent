import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { forwardRef, type ComponentPropsWithoutRef, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiStrings } from '../lib/ui-strings';
import { IconButton } from './icon-button';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogPortal = DialogPrimitive.Portal;

export const DialogOverlay = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>>(
  function DialogOverlay({ className, ...props }, ref) {
    return (
      <DialogPrimitive.Overlay
        ref={ref}
        className={cn(
          'fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out',
          className,
        )}
        {...props}
      />
    );
  },
);

export const DialogTitle = forwardRef<HTMLHeadingElement, ComponentPropsWithoutRef<typeof DialogPrimitive.Title>>(
  function DialogTitle({ className, ...props }, ref) {
    return <DialogPrimitive.Title ref={ref} className={cn('text-md font-semibold text-primary', className)} {...props} />;
  },
);

export const DialogDescription = forwardRef<
  HTMLParagraphElement,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DialogDescription({ className, ...props }, ref) {
  return <DialogPrimitive.Description ref={ref} className={cn('text-sm text-secondary', className)} {...props} />;
});

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-6 flex flex-wrap items-center justify-end gap-2', className)} {...props} />;
}

const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' } as const;

export interface DialogContentProps extends Omit<ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, 'title'> {
  title?: ReactNode;
  description?: ReactNode;
  /** 底部按钮区（右对齐） */
  footer?: ReactNode;
  size?: keyof typeof widths;
  /** 右上角关闭按钮，默认显示 */
  showClose?: boolean;
}

/**
 * 对话框内容。DESIGN 原则是「可撤销优于确认」，只在确实需要集中输入或重要选择时使用。
 * 未传 title 时仍会渲染一个视觉隐藏的标题，满足读屏要求。
 */
export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  { title, description, footer, size = 'md', showClose = true, className, children, onInteractOutside, ...props },
  ref,
) {
  const strings = useUiStrings();
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        // 没有描述时显式置空，避免 Radix 的缺少 Description 警告
        {...(description ? {} : { 'aria-describedby': undefined })}
        className={cn(
          'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col',
          'rounded-xl border border-border bg-surface text-primary shadow-lg outline-none',
          'data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out',
          // cn 不做冲突合并：调用方自带宽度 / 内边距时不再叠加默认值，否则谁生效取决于 CSS 生成顺序
          !/(^|\s)max-w-/.test(className ?? '') && widths[size],
          !/(^|\s)p-/.test(className ?? '') && 'p-6',
          className,
        )}
        onInteractOutside={(e) => {
          // 点 Toast（如「撤销」）不算点到外面：否则撤销按钮一按，对话框先关掉了
          if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]')) e.preventDefault();
          onInteractOutside?.(e);
        }}
        {...props}
      >
        {title || description ? (
          <div className={cn('flex flex-col gap-1.5', showClose && 'pr-8')}>
            {title ? <DialogTitle>{title}</DialogTitle> : null}
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </div>
        ) : (
          // Radix 用 aria-labelledby 指向标题，会盖过调用方的 aria-label，所以把它作为隐藏标题的文本
          <DialogPrimitive.Title className="sr-only">{props['aria-label'] ?? strings.dialog}</DialogPrimitive.Title>
        )}
        {children ? <div className={cn('min-h-0 overflow-y-auto', (title || description) && 'mt-4')}>{children}</div> : null}
        {footer ? <DialogFooter>{footer}</DialogFooter> : null}
        {showClose ? (
          <DialogPrimitive.Close asChild>
            <IconButton label={strings.close} icon={<X />} size="sm" hideTooltip className="absolute top-4 right-4" />
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
