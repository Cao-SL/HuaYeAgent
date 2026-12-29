import type { ReactElement } from 'react';
import { CalendarClock, Play, Plus } from 'lucide-react';
import { Badge, Button, EmptyState, IconButton, Switch } from '@huaye/ui';
import type { ScheduledTaskInfo } from '../../../../shared/api';
import { useT } from '../../i18n';
import { runTask, setTaskEnabled } from './actions';
import { describeSchedule, formatNext } from './describe';

export function TaskBadge({ task }: { task: ScheduledTaskInfo }): ReactElement | null {
  const t = useT();
  if (task.running)
    return (
      <Badge tone="accent" dot>
        {t('scheduled.running')}
      </Badge>
    );
  // 仅手动的任务本来就不会自动运行，说它「已暂停」没有意义
  if (!task.enabled && task.schedule.kind !== 'manual') return <Badge>{t('scheduled.paused')}</Badge>;
  return null;
}

function TaskRow({ task, focus, onOpen }: { task: ScheduledTaskInfo; focus: boolean; onOpen(): void }): ReactElement {
  const t = useT();
  const auto = task.schedule.kind !== 'manual';
  const next =
    !auto || !task.enabled ? null : task.nextRunAt === null ? t('scheduled.nextNever') : t('scheduled.next', { time: formatNext(task.nextRunAt) });
  const detail = [describeSchedule(task.schedule), next].filter(Boolean).join(' · ');
  return (
    <li className="flex items-center gap-2 rounded-md pr-3 transition-colors duration-fast hover:bg-subtle">
      <button
        type="button"
        // 从详情返回时焦点回到原来那一行，键盘用户不用从头找
        autoFocus={focus}
        onClick={onOpen}
        className="min-w-0 flex-1 rounded-md px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm text-primary" title={task.name}>
            {task.name}
          </span>
          <TaskBadge task={task} />
        </span>
        <span className="block truncate text-xs text-tertiary" title={detail}>
          {detail}
        </span>
      </button>
      <IconButton
        label={t('scheduled.runNowName', { name: task.name })}
        icon={<Play />}
        size="sm"
        disabled={task.running}
        onClick={() => void runTask(task)}
      />
      {auto ? (
        <Switch
          size="sm"
          aria-label={t('common.enableName', { name: task.name })}
          checked={task.enabled}
          onCheckedChange={(v) => void setTaskEnabled(task, v)}
        />
      ) : (
        // 占住开关的位置，让各行的运行按钮对齐
        <span className="w-6.5 shrink-0" aria-hidden />
      )}
    </li>
  );
}

export function TaskList({
  tasks,
  focusId,
  onOpen,
  onNew,
}: {
  tasks: ScheduledTaskInfo[];
  focusId?: string;
  onOpen(id: string): void;
  onNew(): void;
}): ReactElement {
  const t = useT();
  const newButton = (
    <Button variant="primary" icon={<Plus />} onClick={onNew}>
      {t('scheduled.new')}
    </Button>
  );
  return (
    <>
      <div className="flex items-start gap-4">
        <p className="min-w-0 flex-1 text-sm text-secondary">{t('scheduled.note')}</p>
        {tasks.length > 0 && newButton}
      </div>
      {tasks.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title={t('scheduled.empty')} description={t('scheduled.emptyDesc')} action={newButton} className="mt-12" />
      ) : (
        <ul className="mt-4 space-y-px">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} focus={task.id === focusId} onOpen={() => onOpen(task.id)} />
          ))}
        </ul>
      )}
    </>
  );
}
