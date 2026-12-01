import { useMemo, useState, type ReactElement } from 'react';
import { Check, ChevronDown, Circle, ListTodo } from 'lucide-react';
import { Spinner, cn } from '@huaye/ui';
import type { CanonicalMessage, ToolCallBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import { useT } from '../../i18n';

export interface TodoView {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

function parseTodos(input: unknown): TodoView[] | null {
  const list = input && typeof input === 'object' ? (input as { todos?: unknown }).todos : undefined;
  if (!Array.isArray(list)) return null;
  const out: TodoView[] = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') return null;
    const { content, status, activeForm } = t as Record<string, unknown>;
    if (typeof content !== 'string' || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) return null;
    out.push({ content, status, activeForm: typeof activeForm === 'string' ? activeForm : undefined });
  }
  return out;
}

/**
 * 当前任务清单：取最近一次 todo_write 的入参。清单只活在历史里，
 * 所以撤销、重新生成、切换分支后面板自然回到对应状态。
 * 上一轮留下的、已全部完成的清单不再显示，避免长期占位。
 */
export function useCurrentTodos(messages: CanonicalMessage[], run: LiveRun | undefined): TodoView[] | null {
  return useMemo(() => {
    const live = run?.live?.toolCalls.filter((c) => c.name === 'todo_write') ?? [];
    const liveTodos = live.length ? parseTodos(live[live.length - 1]!.input) : null;
    if (liveTodos) return liveTodos;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role === 'user' && !m.content.some((b) => b.type === 'tool_result')) {
        // 越过了本轮用户消息：只在运行中沿用上一轮未完成的清单
        if (!run) return null;
      }
      const call = [...m.content].reverse().find((b): b is ToolCallBlock => b.type === 'tool_call' && b.name === 'todo_write');
      if (call) {
        const todos = parseTodos(call.input);
        if (todos && (run || todos.some((t) => t.status !== 'completed'))) return todos;
        return null;
      }
    }
    return null;
  }, [messages, run]);
}

export function TodoPanel({ todos, running }: { todos: TodoView[]; running: boolean }): ReactElement {
  const [open, setOpen] = useState(true);
  const tr = useT();
  const done = todos.filter((t) => t.status === 'completed').length;
  const current = todos.find((t) => t.status === 'in_progress');

  return (
    <div className="glass mb-2 overflow-hidden rounded-xl border border-border shadow-sm">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-secondary transition-colors hover:text-primary"
      >
        <ListTodo className="size-4 shrink-0" strokeWidth={1.75} />
        <span className="shrink-0 font-medium text-primary">{tr('todo.title')}</span>
        <span className="shrink-0 text-xs text-tertiary tabular-nums">
          {done}/{todos.length}
        </span>
        {!open && current && <span className="min-w-0 truncate text-xs">{current.activeForm ?? current.content}</span>}
        <span className="ml-auto h-1 w-16 shrink-0 overflow-hidden rounded-full bg-subtle">
          <span className="block h-full rounded-full bg-accent transition-all duration-normal" style={{ width: `${(done / Math.max(1, todos.length)) * 100}%` }} />
        </span>
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform duration-fast', !open && '-rotate-90')} strokeWidth={1.75} />
      </button>
      {open && (
        <ul className="max-h-48 space-y-0.5 overflow-y-auto px-3 pb-2.5">
          {todos.map((t, i) => (
            <li key={i} className="flex items-start gap-2 text-sm leading-6">
              <span className="flex h-6 w-4 shrink-0 items-center justify-center">
                {t.status === 'completed' ? (
                  <Check className="size-3.5 text-success" strokeWidth={2.25} />
                ) : t.status === 'in_progress' ? (
                  running ? <Spinner size="xs" /> : <Circle className="size-3 fill-accent text-accent" strokeWidth={2} />
                ) : (
                  <Circle className="size-3 text-tertiary" strokeWidth={1.75} />
                )}
              </span>
              <span
                className={cn(
                  'min-w-0',
                  t.status === 'completed' && 'text-tertiary line-through',
                  t.status === 'in_progress' && 'font-medium text-primary',
                  t.status === 'pending' && 'text-secondary',
                )}
              >
                {t.status === 'in_progress' && running ? (t.activeForm ?? t.content) : t.content}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
