import { useMemo, type ReactElement } from 'react';
import { Check, Circle, CircleDot, Target } from 'lucide-react';
import { cn } from '@huaye/ui';
import type { CanonicalMessage } from '@huaye/shared';
import { useT, type MessageKey } from '../../../i18n';
import type { TodoView } from '../../../lib/todo-plan';
import { useChat } from '../../../stores/chat';
import { useSession } from '../../../stores/session';
import { DetailCard } from './DetailCard';
import { latestTodos } from './details';

const STATUS: Record<TodoView['status'], { icon: typeof Check; label: MessageKey; className: string; text: string }> = {
  completed: { icon: Check, label: 'details.todo.completed', className: 'text-success', text: 'text-tertiary line-through' },
  in_progress: { icon: CircleDot, label: 'details.todo.inProgress', className: 'text-accent', text: 'font-medium text-primary' },
  pending: { icon: Circle, label: 'details.todo.pending', className: 'text-tertiary', text: 'text-secondary' },
};

/** 会话目标与任务清单；都没有时不显示 */
export function PlanCard({
  conversationId,
  messages,
  visible,
}: {
  conversationId: string;
  messages: readonly CanonicalMessage[];
  visible: boolean;
}): ReactElement | null {
  const t = useT();
  const goal = useSession((s) => s.goals[conversationId]);
  // 看不见时不订阅流式输出，省得每个字都重算
  const liveCalls = useChat((s) => (visible ? s.runs[conversationId]?.live?.toolCalls : undefined));
  const todos = useMemo(
    () => latestTodos(messages, liveCalls?.filter((c) => c.name === 'todo_write').map((c) => c.input) ?? []),
    [messages, liveCalls],
  );
  if (!goal && todos.length === 0) return null;
  const done = todos.filter((x) => x.status === 'completed').length;

  return (
    <DetailCard
      id="plan"
      title={t('details.plan')}
      aside={todos.length > 0 ? `${done}/${todos.length}` : null}
      className="flex flex-col gap-2"
    >
      {goal && (
        <div className="flex min-w-0 items-start gap-2">
          <Target size={14} strokeWidth={1.75} aria-label={t('goal.label')} className="mt-1 shrink-0 text-accent" />
          <p className="selectable min-w-0 flex-1 break-words whitespace-pre-wrap text-primary">{goal}</p>
        </div>
      )}
      {todos.length > 0 && (
        <ul className="flex flex-col gap-1">
          {todos.map((todo, i) => {
            const { icon: Icon, label, className, text } = STATUS[todo.status];
            return (
              <li key={i} className="flex min-w-0 items-start gap-2">
                <Icon size={14} strokeWidth={1.75} aria-label={t(label)} className={cn('mt-1 shrink-0', className)} />
                <span className={cn('min-w-0 flex-1 break-words', text)}>{todo.content}</span>
              </li>
            );
          })}
        </ul>
      )}
    </DetailCard>
  );
}
