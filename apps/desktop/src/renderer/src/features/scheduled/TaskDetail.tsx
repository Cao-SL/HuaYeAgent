import { useCallback, type ReactElement, type ReactNode } from 'react';
import { ArrowLeft, Pause, Pencil, Play, StepForward, Trash2 } from 'lucide-react';
import { Badge, Button, Skeleton } from '@huaye/ui';
import type { ScheduledRun } from '@huaye/shared';
import type { ScheduledTaskInfo } from '../../../../shared/api';
import { api } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { modeMeta } from '../../lib/modes';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { useT } from '../../i18n';
import { useList } from '../works/use-list';
import { runTask, setTaskEnabled, useScheduledRefresh } from './actions';
import { describeReason, describeSchedule, formatNext } from './describe';
import { TaskBadge } from './TaskList';

function Info({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <>
      <dt className="text-secondary">{label}</dt>
      <dd className="min-w-0 truncate text-primary" title={typeof children === 'string' ? children : undefined}>
        {children}
      </dd>
    </>
  );
}

function RunStatusBadge({ run }: { run: ScheduledRun }): ReactElement {
  const t = useT();
  const live = useChat((s) => (run.conversationId ? s.runs[run.conversationId] : undefined));
  if (run.status === 'failed') return <Badge tone="danger">{t('scheduled.status.failed')}</Badge>;
  if (run.status === 'skipped') return <Badge>{t('scheduled.status.skipped')}</Badge>;
  if (live?.approvals.length) return <Badge tone="warning">{t('scheduled.status.waiting')}</Badge>;
  if (live)
    return (
      <Badge tone="accent" dot>
        {t('scheduled.running')}
      </Badge>
    );
  return <Badge tone="success">{t('scheduled.status.started')}</Badge>;
}

function RunRow({ run }: { run: ScheduledRun }): ReactElement {
  const t = useT();
  const id = run.conversationId;
  const exists = useApp((s) => !!id && s.conversations.some((c) => c.id === id));
  const time = formatTime(run.startedAt);
  const note = [
    run.scheduledFor === undefined ? t('scheduled.manualRun') : t('scheduled.plannedFor', { time: formatTime(run.scheduledFor) }),
    describeReason(run.reason),
    id && !exists ? t('scheduled.conversationGone') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const body = (
    <>
      <span className="w-28 shrink-0 text-sm text-primary tabular-nums">{time}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-tertiary" title={note}>
        {note}
      </span>
      <RunStatusBadge run={run} />
    </>
  );
  const row = 'flex w-full items-center gap-3 rounded-md px-3 py-1.5 text-left';
  return (
    <li>
      {id && exists ? (
        <button
          type="button"
          title={t('scheduled.openRun', { time })}
          onClick={() => useApp.getState().selectConversation(id)}
          className={`${row} outline-none transition-colors duration-fast hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent`}
        >
          {body}
        </button>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

function History({ taskId }: { taskId: string }): ReactElement {
  const t = useT();
  const fetchRuns = useCallback(() => api.scheduled.runs(taskId), [taskId]);
  const { items, error, reload, retry } = useList(fetchRuns, 'scheduled.historyFailed');
  useScheduledRefresh(reload);
  if (!items) {
    if (!error) return <Skeleton className="h-16 w-full" />;
    return (
      <div className="flex items-center gap-3 px-3 text-sm text-secondary">
        {t('scheduled.historyFailed')}
        <Button size="sm" onClick={retry}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!items.length) return <p className="px-3 text-sm text-tertiary">{t('scheduled.historyEmpty')}</p>;
  return (
    <ul className="space-y-px">
      {items.map((r) => (
        <RunRow key={r.id} run={r} />
      ))}
    </ul>
  );
}

export function TaskDetail({
  task,
  onBack,
  onEdit,
  onDelete,
}: {
  task: ScheduledTaskInfo;
  onBack(): void;
  onEdit(): void;
  onDelete(): void;
}): ReactElement {
  const t = useT();
  const project = useApp((s) => s.projects.find((p) => p.id === task.projectId));
  const model = useApp((s) => s.models.find((m) => m.providerId === task.providerId && m.id === task.model));
  const auto = task.schedule.kind !== 'manual';
  const next = !auto
    ? t('scheduled.nextManual')
    : !task.enabled
      ? t('scheduled.paused')
      : task.nextRunAt === null
        ? t('scheduled.nextNever')
        : formatNext(task.nextRunAt);
  return (
    <>
      <Button variant="ghost" size="sm" icon={<ArrowLeft />} autoFocus onClick={onBack} className="-ml-2">
        {t('common.back')}
      </Button>
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 truncate text-lg font-semibold text-primary" title={task.name}>
          {task.name}
        </h2>
        <TaskBadge task={task} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" icon={<Play />} disabled={task.running} onClick={() => void runTask(task)}>
          {t('scheduled.runNow')}
        </Button>
        {auto && (
          <Button icon={task.enabled ? <Pause /> : <StepForward />} onClick={() => void setTaskEnabled(task, !task.enabled)}>
            {task.enabled ? t('scheduled.pause') : t('scheduled.resume')}
          </Button>
        )}
        <Button icon={<Pencil />} onClick={onEdit}>
          {t('scheduled.edit')}
        </Button>
        <Button variant="ghost" icon={<Trash2 />} onClick={onDelete}>
          {t('common.delete')}
        </Button>
      </div>

      <dl className="mt-6 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border border-border bg-surface p-4 text-sm">
        <Info label={t('scheduled.field.schedule')}>{describeSchedule(task.schedule)}</Info>
        <Info label={t('scheduled.nextRunLabel')}>{next}</Info>
        <Info label={t('scheduled.lastRun')}>{task.lastRunAt ? formatTime(task.lastRunAt) : t('scheduled.never')}</Info>
        <Info label={t('scheduled.field.project')}>
          {!task.projectId ? t('scheduled.field.noProject') : project ? project.name : <span className="text-danger">{t('scheduled.projectGone')}</span>}
        </Info>
        <Info label={t('scheduled.field.model')}>
          {task.model ? (model?.displayName ?? t('scheduled.field.modelGone', { name: task.model })) : t('scheduled.field.defaultModel')}
        </Info>
        <Info label={t('scheduled.field.mode')}>{t(modeMeta(task.mode).label)}</Info>
      </dl>

      <h3 className="mt-6 px-1 text-xs font-semibold text-secondary">{t('scheduled.field.prompt')}</h3>
      <p className="mt-2 rounded-lg border border-border bg-surface p-4 text-sm break-words whitespace-pre-wrap text-primary">{task.prompt}</p>

      <h3 className="mt-6 mb-2 px-1 text-xs font-semibold text-secondary">{t('scheduled.history')}</h3>
      <History taskId={task.id} />
    </>
  );
}
