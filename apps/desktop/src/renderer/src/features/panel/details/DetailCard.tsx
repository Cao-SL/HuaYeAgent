import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@huaye/ui';
import { api } from '../../../lib/api';

export type CardId = 'environment' | 'pr' | 'changes' | 'context' | 'plan' | 'memory';

const KV_KEY = 'ui.details';

interface Collapse {
  collapsed: ReadonlySet<string>;
  toggle(id: CardId): void;
}

const CollapseContext = createContext<Collapse>({ collapsed: new Set(), toggle: () => undefined });

function parseCollapsed(value: unknown): string[] {
  const list = value && typeof value === 'object' ? (value as { collapsed?: unknown }).collapsed : undefined;
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
}

/** 记住哪些卡片收起了（所有会话共用一份） */
export function CardCollapseProvider({ children }: { children: ReactNode }): ReactElement {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const latest = useRef(collapsed);
  const touched = useRef(false);

  useEffect(() => {
    void api.settings
      .getKv<unknown>(KV_KEY)
      .then((v) => {
        // 读取期间用户已经点过了，以用户的操作为准
        if (touched.current) return;
        latest.current = new Set(parseCollapsed(v));
        setCollapsed(latest.current);
      })
      // 读不到就全部展开，不值得打扰用户
      .catch(() => undefined);
  }, []);

  const toggle = useCallback((id: CardId) => {
    touched.current = true;
    const next = new Set(latest.current);
    if (!next.delete(id)) next.add(id);
    latest.current = next;
    setCollapsed(next);
    void api.settings.setKv(KV_KEY, { collapsed: [...next] }).catch(() => undefined);
  }, []);

  const value = useMemo(() => ({ collapsed, toggle }), [collapsed, toggle]);
  return <CollapseContext.Provider value={value}>{children}</CollapseContext.Provider>;
}

export function DetailCard({
  id,
  title,
  aside,
  hidden,
  className,
  children,
}: {
  id: CardId;
  title: string;
  /** 标题右侧的概要，收起后也看得到 */
  aside?: ReactNode;
  /** 整张不显示，但内容保持挂载 */
  hidden?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const { collapsed, toggle } = useContext(CollapseContext);
  const open = !collapsed.has(id);
  const bodyId = useId();
  return (
    <section aria-label={title} hidden={hidden} className={cn('min-w-0 shrink-0 rounded-lg border border-border', hidden && 'hidden')}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => toggle(id)}
        className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-xs outline-none transition-colors duration-fast hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className={cn('shrink-0 text-tertiary transition-transform duration-fast motion-reduce:transition-none', open && 'rotate-90')}
        />
        <span className="min-w-0 truncate font-semibold text-primary">{title}</span>
        {aside ? <span className="ml-auto flex shrink-0 items-center text-xs text-tertiary tabular-nums">{aside}</span> : null}
      </button>
      {/* 收起时保持挂载：PR 卡片要继续取数，才知道该不该显示 */}
      <div id={bodyId} hidden={!open} className={cn('min-w-0 px-3 pt-1 pb-3 text-sm', !open && 'hidden', className)}>
        {children}
      </div>
    </section>
  );
}

export function CardNote({ children }: { children: ReactNode }): ReactElement {
  return <p className="text-xs break-words text-tertiary">{children}</p>;
}
