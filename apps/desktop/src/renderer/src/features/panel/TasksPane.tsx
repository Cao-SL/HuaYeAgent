import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Bot, ChevronRight, CircleCheck, CircleStop, CircleX, Copy, ListChecks, Square, TimerOff } from 'lucide-react';
import { Button, EmptyState, IconButton, ScrollArea, Spinner, Tooltip, cn, copyText, toast } from '@huaye/ui';
import type { BackgroundTaskInfo } from '../../../../shared/api';
import { api } from '../../lib/api';
import { useActiveConversation } from '../../stores/app';
import { useBackgroundTasks, useRunningSubagents, useTasks, type RunningSubagent } from '../../stores/tasks';
import { useT, type Translator } from '../../i18n';
import { attempt } from './shared';

const POLL_MS = 2000;
/** 命令可能是一大段脚本，提示里放不下；展开后能看到完整的 */
const TOOLTIP_CHARS = 400;

/** 每秒都在变，所以不带小数；写法与对话里的耗时一致 */
function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const I = { className: 'size-4', strokeWidth: 1.75, 'aria-hidden': true } as const;

function statusOf(task: BackgroundTaskInfo, t: Translator): { icon: ReactElement; text: string } {
  switch (task.status) {
    case 'running':
      return { icon: <Spinner size="sm" aria-hidden className="text-accent" />, text: t('tasks.status.running') };
    case 'exited':
      return { icon: <CircleCheck {...I} className="size-4 text-success" />, text: t('tasks.status.exited', { code: task.exitCode ?? 0 }) };
    case 'failed':
      return {
        icon: <CircleX {...I} className="size-4 text-danger" />,
        text: task.exitCode == null ? t('tasks.status.failedNoCode') : t('tasks.status.failed', { code: task.exitCode }),
      };
    case 'killed':
      return { icon: <CircleStop {...I} className="size-4 text-tertiary" />, text: t('tasks.status.killed') };
    case 'timed-out':
      return { icon: <TimerOff {...I} className="size-4 text-warning" />, text: t('tasks.status.timedOut') };
  }
}

function Output({ task, name }: { task: BackgroundTaskInfo; name: string }): ReactElement {
  const t = useT();
  const ref = useRef<HTMLPreElement>(null);
  /** 用户往上翻看时不把他拉回底部 */
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [task.tail]);

  const copy = async (): Promise<void> => {
    const text = await attempt(() => api.tasks.output(task.conversationId, task.id), t('common.copyFailed'));
    if (text === undefined) return;
    if (await copyText(text)) toast.success(t('common.copied'));
    else toast.error(t('common.copyFailed'));
  };

  return (
    <div className="space-y-1.5 pt-1 pr-2 pb-2 pl-8">
      {task.description && (
        <pre className="selectable max-h-24 overflow-auto font-mono text-xs break-all whitespace-pre-wrap text-secondary">{task.command}</pre>
      )}
      {task.tail ? (
        <>
          <pre
            ref={ref}
            // 内容超出时要能用键盘滚动
            tabIndex={0}
            role="region"
            aria-label={t('tasks.output', { name })}
            onScroll={(e) => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
            }}
            className="selectable max-h-60 overflow-auto rounded-md bg-subtle px-2.5 py-2 font-mono text-xs break-all whitespace-pre-wrap text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {task.tail}
          </pre>
          <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => void copy()}>
            {t('tasks.copyAll')}
          </Button>
        </>
      ) : (
        <p className="text-xs text-tertiary">{t(task.status === 'running' ? 'tasks.noOutput' : 'tasks.noOutputEnded')}</p>
      )}
    </div>
  );
}

function CommandRow({ task, now }: { task: BackgroundTaskInfo; now: number }): ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const detailId = useId();
  const { icon, text } = statusOf(task, t);
  const command = task.command.replace(/\s+/g, ' ').trim();
  const name = task.description || command;
  const tip = task.command.length > TOOLTIP_CHARS ? `${task.command.slice(0, TOOLTIP_CHARS)}…` : task.command;

  const stop = async (): Promise<void> => {
    setStopping(true);
    await attempt(() => api.tasks.kill(task.conversationId, task.id), t('tasks.stopFailed'));
    setStopping(false);
  };

  return (
    <li>
      <div className="flex items-center gap-1 rounded-md pr-1 transition-colors duration-fast hover:bg-subtle">
        <Tooltip content={<span className="font-mono break-all">{tip}</span>} side="bottom" align="start">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
            <span className="min-w-0 flex-1">
              <span className={cn('block truncate text-primary', task.description ? 'text-sm' : 'font-mono text-xs')}>{name}</span>
              <span className="block truncate text-xs text-tertiary tabular-nums">
                {text} · {formatElapsed((task.endedAt ?? now) - task.startedAt)}
              </span>
            </span>
            <ChevronRight
              aria-hidden
              strokeWidth={1.75}
              className={cn('size-3.5 shrink-0 text-tertiary transition-transform duration-fast motion-reduce:transition-none', open && 'rotate-90')}
            />
          </button>
        </Tooltip>
        {task.status === 'running' && (
          <IconButton
            label={t('tasks.stop', { name: name.length > 40 ? `${name.slice(0, 40)}…` : name })}
            icon={<Square />}
            size="sm"
            loading={stopping}
            onClick={() => void stop()}
          />
        )}
      </div>
      {open && (
        <div id={detailId}>
          <Output task={task} name={name} />
        </div>
      )}
    </li>
  );
}

function SubagentRow({ agent, now }: { agent: RunningSubagent; now: number }): ReactElement {
  const t = useT();
  const name = agent.description || t('tasks.subagentUntitled');
  return (
    <li className="flex items-center gap-2 px-2 py-1.5">
      <Bot {...I} className="size-4 shrink-0 text-secondary" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-primary" title={name}>
          {name}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-tertiary tabular-nums">
          <Spinner size="xs" aria-hidden className="text-accent" />
          {t('tasks.status.running')} · {formatElapsed(now - agent.startedAt)}
        </span>
      </span>
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }): ReactElement {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="px-2 pb-1 text-xs font-medium text-tertiary">
        {title}
      </h3>
      <ul className="space-y-px">{children}</ul>
    </section>
  );
}

function RetryButton({ conversationId }: { conversationId: string }): ReactElement {
  const t = useT();
  const [retrying, setRetrying] = useState(false);
  const retry = async (): Promise<void> => {
    setRetrying(true);
    await useTasks.getState().refresh(conversationId);
    setRetrying(false);
  };
  return (
    <Button size="sm" loading={retrying} onClick={() => void retry()}>
      {t('common.retry')}
    </Button>
  );
}

/** 当前会话的后台命令和正在运行的子代理 */
export function TasksPane({ visible }: { visible: boolean; projectId?: string }): ReactElement {
  const t = useT();
  const cid = useActiveConversation()?.id;
  const tasks = useBackgroundTasks(cid);
  const failed = useTasks((s) => !!cid && !!s.failed[cid]);
  const subagents = useRunningSubagents(cid);
  const commandRunning = !!tasks?.some((x) => x.status === 'running');
  const now = useNow(visible && (commandRunning || subagents.length > 0));

  useEffect(() => {
    if (!visible || !cid || !commandRunning) return;
    const refresh = (): void => void useTasks.getState().refresh(cid);
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [visible, cid, commandRunning]);

  if (cid && failed && !subagents.length) {
    return (
      <EmptyState
        className="flex-1"
        icon={<ListChecks />}
        title={t('tasks.loadFailed')}
        description={t('tasks.loadFailedDesc')}
        action={<RetryButton conversationId={cid} />}
      />
    );
  }
  // 还没取到时先留白，免得空状态闪一下
  if (cid && !tasks && !subagents.length) return <div className="flex-1" />;
  if (!tasks?.length && !subagents.length) {
    return <EmptyState className="flex-1" icon={<ListChecks />} title={t('tasks.empty')} description={t('tasks.emptyDesc')} />;
  }
  // 在运行的排前面，其余最近开始的在前
  const sorted = (tasks ?? []).toSorted((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt);
  return (
    <ScrollArea key={cid} className="flex-1 space-y-4 px-2 py-3">
      {subagents.length > 0 && (
        <Group title={t('tasks.subagents')}>
          {subagents.map((a) => (
            <SubagentRow key={a.callId} agent={a} now={now} />
          ))}
        </Group>
      )}
      {cid && failed && (
        // 子代理的状态来自对话，读不到后台命令时照样能显示
        <div className="flex items-center gap-2 px-2">
          <p role="alert" className="min-w-0 flex-1 text-sm text-secondary">
            {t('tasks.loadFailed')}
          </p>
          <RetryButton conversationId={cid} />
        </div>
      )}
      {sorted.length > 0 && (
        <Group title={t('tasks.commands')}>
          {sorted.map((x) => (
            <CommandRow key={x.id} task={x} now={now} />
          ))}
        </Group>
      )}
    </ScrollArea>
  );
}
