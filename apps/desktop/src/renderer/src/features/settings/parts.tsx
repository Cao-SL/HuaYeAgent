import { ChevronRight } from 'lucide-react';
import { useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { cn, GroupedList, GroupedRow, ScrollArea, toastUndo } from '@huaye/ui';

/** 设置页的 macOS「系统设置」式积木：页面骨架、分组卡片、表单字段、折叠区与可撤销删除。 */

export function SettingsPage({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 右侧留出对话框关闭按钮的位置 */}
      <header className="flex shrink-0 items-center gap-3 pt-5 pr-14 pb-3 pl-6">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-primary">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-secondary">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      <ScrollArea className="flex-1">
        <div className="flex flex-col gap-6 px-6 pt-1 pb-8">{children}</div>
      </ScrollArea>
    </div>
  );
}

/** 分组卡片（GroupedList），标题行右侧可放刷新等次要操作。 */
export function SettingsGroup({
  title,
  footer,
  actions,
  children,
}: {
  title?: ReactNode;
  footer?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <GroupedList
      title={
        actions ? (
          <span className="flex min-h-6 items-center gap-2">
            <span className="flex-1">{title}</span>
            <span className="font-normal">{actions}</span>
          </span>
        ) : (
          title
        )
      }
      footer={footer}
    >
      {children}
    </GroupedList>
  );
}

/**
 * 分组内自定义行（非 GroupedRow）用的分隔线：与 GroupedRow 相同的 inset 细线、首行不显示，
 * 这样自定义行与标准行混排时节奏一致。
 */
export const groupRowClass =
  'relative before:absolute before:top-0 before:right-0 before:left-3.5 before:h-px before:bg-border first:before:hidden';

/** 一行：左侧标签（可带说明），右侧控件。 */
export function SettingsRow({
  label,
  description,
  icon,
  children,
  htmlFor,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  className?: string;
}): ReactElement {
  return (
    <GroupedRow label={label} description={description} icon={icon} htmlFor={htmlFor} className={cn('min-h-11', className)}>
      {children}
    </GroupedRow>
  );
}

/** 表单字段（纵向排布，用于编辑器卡片内部）。 */
export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-secondary">
        {label}
      </label>
      {children}
      {error ? (
        <p id={htmlFor && `${htmlFor}-message`} className="text-xs text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={htmlFor && `${htmlFor}-message`} className="text-xs text-tertiary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** 渐进披露：默认折叠的「高级」区域。 */
export function Disclosure({
  label,
  defaultOpen = false,
  children,
}: {
  label: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex w-fit items-center gap-1 rounded-sm text-xs font-medium text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ChevronRight
          className={cn('size-3.5 transition-transform duration-normal ease-standard', open && 'rotate-90')}
          strokeWidth={1.75}
        />
        {label}
      </button>
      {open ? <div className="flex animate-rise-in flex-col gap-3">{children}</div> : null}
    </div>
  );
}

/** 行内结果提示（测试连接等）：成功绿、失败红，不弹窗。 */
export function InlineStatus({ tone, children }: { tone: 'success' | 'danger' | 'neutral'; children: ReactNode }): ReactElement {
  return (
    <p
      role="status"
      className={cn(
        'animate-rise-in rounded-md px-2.5 py-1.5 text-xs leading-relaxed break-words',
        tone === 'success' && 'bg-success-soft text-success',
        tone === 'danger' && 'bg-danger-soft text-danger',
        tone === 'neutral' && 'bg-subtle text-secondary',
      )}
    >
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* 可撤销删除：先隐藏，Toast 倒计时结束后才真正删除（DESIGN：可撤销优于确认） */
/* ------------------------------------------------------------------ */

// 放在模块级而不是组件 state：用户切换设置分组甚至关掉对话框时，倒计时与隐藏状态都要延续
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

function emit(): void {
  snapshot = new Set(pending.keys());
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** 当前处于「已删除、可撤销」状态的键集合。 */
export function usePendingDeletes(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => snapshot);
}

const UNDO_MS = 6000;

export function deleteWithUndo(key: string, message: string, commit: () => Promise<void>): void {
  if (pending.has(key)) return;
  const timer = setTimeout(() => {
    void commit().finally(() => {
      pending.delete(key);
      emit();
    });
  }, UNDO_MS);
  pending.set(key, timer);
  emit();
  toastUndo(
    message,
    () => {
      const timer = pending.get(key);
      if (timer) clearTimeout(timer);
      pending.delete(key);
      emit();
    },
    { duration: UNDO_MS },
  );
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
