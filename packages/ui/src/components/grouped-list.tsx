import { ChevronRight } from 'lucide-react';
import { forwardRef, useId, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface GroupedListProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** 分组标题，显示在卡片上方 */
  title?: ReactNode;
  /** 分组脚注，显示在卡片下方（说明文字） */
  footer?: ReactNode;
}

/**
 * macOS「系统设置」风格的内嵌分组列表（inset grouped list）：圆角卡片 + 行间细分隔线。
 * 设置页统一用它组织选项，保证"左标签、右控件"的一致节奏。
 */
export const GroupedList = forwardRef<HTMLElement, GroupedListProps>(function GroupedList(
  { title, footer, className, children, ...props },
  ref,
) {
  const titleId = useId();
  return (
    <section ref={ref} aria-labelledby={title ? titleId : undefined} className={cn('flex flex-col gap-1.5', className)} {...props}>
      {title ? (
        <h3 id={titleId} className="px-3.5 text-xs font-semibold text-secondary">
          {title}
        </h3>
      ) : null}
      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-[0_1px_1px_var(--border)]">
        {children}
      </div>
      {footer ? <p className="px-3.5 text-xs text-tertiary">{footer}</p> : null}
    </section>
  );
});

export interface GroupedRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onClick'> {
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /** 行点击（如进入子页面）。提供时整行渲染为按钮语义并有悬停反馈 */
  onClick?: () => void;
  /** 右侧显示 › 箭头，表示可进入下一级 */
  chevron?: boolean;
  /** 关联右侧控件的 id，让点击标签可聚焦控件、读屏能读出名称 */
  htmlFor?: string;
  /** 右侧控件 */
  children?: ReactNode;
}

/**
 * 分组列表的一行：左侧图标 + 标签（+ 说明），右侧控件。
 * 分隔线从文字起点开始（inset），首行不显示——与 macOS 一致。
 */
export const GroupedRow = forwardRef<HTMLDivElement, GroupedRowProps>(function GroupedRow(
  { label, description, icon, onClick, chevron, htmlFor, className, children, ...props },
  ref,
) {
  const interactive = onClick != null;
  const LabelTag = htmlFor ? 'label' : 'span';
  return (
    <div
      ref={ref}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={cn(
        'relative flex min-h-10 items-center gap-3 px-3.5 py-2 text-sm text-primary',
        'before:absolute before:top-0 before:right-0 before:left-3.5 before:h-px before:bg-border first:before:hidden',
        icon && 'before:left-12',
        interactive &&
          'cursor-default outline-none select-none hover:bg-subtle active:bg-muted focus-visible:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="flex size-6.5 shrink-0 items-center justify-center rounded-sm bg-accent text-on-accent [&_svg]:size-4 [&_svg]:[stroke-width:1.75]">
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <LabelTag htmlFor={htmlFor} className="truncate">
          {label}
        </LabelTag>
        {description ? <span className="text-xs text-tertiary">{description}</span> : null}
      </span>
      {children != null ? <span className="flex shrink-0 items-center gap-2">{children}</span> : null}
      {chevron ? <ChevronRight className="size-3.5 shrink-0 text-tertiary" strokeWidth={2} /> : null}
    </div>
  );
});
