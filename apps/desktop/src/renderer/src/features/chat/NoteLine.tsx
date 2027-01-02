import type { ReactElement, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@huaye/ui';
import { useExpanded } from './expanded';

/** 对话里的一行说明，点开看详情。用于宿主的检查（钩子、引用核对）：协议上是用户消息，但不是用户说的话 */
export function NoteLine({ id, icon, label, aside, children }: { id: string; icon: ReactNode; label: string; aside?: ReactNode; children: ReactNode }): ReactElement {
  const [open, toggle] = useExpanded(id);
  return (
    <div className="msg-in">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary outline-none transition-colors duration-fast hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
      >
        {icon}
        {/* 后面还有命令时先截断命令；只有说明时放不下就换行 */}
        <span className={aside ? 'shrink-0' : 'min-w-0'}>{label}</span>
        {aside}
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-tertiary opacity-0 transition-all duration-fast group-hover:opacity-100 group-focus-visible:opacity-100',
            open && 'rotate-90 opacity-100',
          )}
          strokeWidth={1.75}
        />
      </button>
      {open && <div className="selectable mb-1 pl-7 text-xs">{children}</div>}
    </div>
  );
}

export function LineIcon({ warn, children }: { warn?: boolean; children: ReactNode }): ReactElement {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md [&_svg]:size-3.5 [&_svg]:[stroke-width:1.75]',
        warn ? 'bg-warning-soft text-warning' : 'bg-subtle text-secondary',
      )}
    >
      {children}
    </span>
  );
}
