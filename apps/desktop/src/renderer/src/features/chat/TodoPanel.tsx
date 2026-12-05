import { useMemo, useState, type ReactElement } from 'react';
import { Check, ChevronDown, Circle, ListTodo, Target } from 'lucide-react';
import { Spinner, cn } from '@huaye/ui';
import type { CanonicalMessage } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import { useT } from '../../i18n';
import { currentTodoPlan, type TodoPlan, type TodoView } from '../../lib/todo-plan';

export function useCurrentTodos(messages: CanonicalMessage[], run: LiveRun | undefined): TodoPlan | null {
  return useMemo(() => {
    const live = run?.live?.toolCalls.filter((c) => c.name === 'todo_write').map((c) => c.input) ?? [];
    return currentTodoPlan(messages, live, !!run);
  }, [messages, run]);
}

/** 目标默认最多显示两行，点击展开全文；让用户一眼核对 AI 对任务的理解 */
function GoalLine({ goal }: { goal: string }): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const tr = useT();
  return (
    <div className="px-3 pb-1.5">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        title={expanded ? undefined : goal}
        className="flex w-full items-start gap-2 rounded-lg bg-subtle px-2 py-1.5 text-left text-xs leading-5 text-secondary transition-colors duration-fast hover:text-primary"
      >
        <Target className="mt-0.5 size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
        <span className={cn('min-w-0', !expanded && 'line-clamp-2')}>
          <span className="font-medium text-primary">{tr('todo.goal')}</span>
          <span className="mx-1 text-tertiary">·</span>
          {goal}
        </span>
      </button>
    </div>
  );
}

export function TodoPanel({ todos, goal, running }: { todos: TodoView[]; goal?: string; running: boolean }): ReactElement {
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
      {open && goal && <GoalLine goal={goal} />}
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
