import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** 下一步操作（DESIGN 4.5：每个空状态都给出下一步） */
  action?: ReactNode;
  size?: 'sm' | 'lg';
}

export const EmptyState = forwardRef<HTMLDivElement, EmptyStateProps>(function EmptyState(
  { icon, title, description, action, size = 'sm', className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'lg' ? 'gap-3 px-6 py-12' : 'gap-2 px-4 py-8',
        className,
      )}
      {...props}
    >
      {icon ? (
        <div
          className={cn(
            'mb-1 flex items-center justify-center rounded-lg bg-accent-soft text-accent [&_svg]:[stroke-width:1.75]',
            size === 'lg' ? 'size-14 [&_svg]:size-7' : 'size-10 [&_svg]:size-5',
          )}
        >
          {icon}
        </div>
      ) : null}
      <div className={cn('font-semibold text-primary', size === 'lg' ? 'text-2xl' : 'text-md')}>{title}</div>
      {description ? (
        <div className={cn('max-w-sm break-words text-secondary', size === 'lg' ? 'text-md' : 'text-sm')}>{description}</div>
      ) : null}
      {action ? <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
});
