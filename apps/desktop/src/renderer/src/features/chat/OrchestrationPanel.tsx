import { useId, type ReactElement } from 'react';
import { Ban, Check, ChevronRight, CircleAlert, CircleDashed, X, type LucideIcon } from 'lucide-react';
import { Badge, Markdown, Spinner, cn } from '@huaye/ui';
import type { OrchestrationAgent, OrchestrationAgentStatus, OrchestrationAgentType, OrchestrationStage, OrchestrationState } from '@huaye/shared';
import { useT, type MessageKey } from '../../i18n';
import { formatDuration } from '../../lib/format';
import { openLink } from '../../lib/open-link';
import { useExpanded } from './expanded';
import { tallyOrchestration } from './orchestration';

/** icon 为 null 的是进行中，用转圈 */
const STATUS: Record<OrchestrationAgentStatus, { label: MessageKey; icon: LucideIcon | null; iconClass: string; textClass: string }> = {
  pending: { label: 'orchestration.status.pending', icon: CircleDashed, iconClass: 'text-tertiary', textClass: 'text-tertiary' },
  running: { label: 'orchestration.status.running', icon: null, iconClass: 'text-accent', textClass: 'text-secondary' },
  done: { label: 'orchestration.status.done', icon: Check, iconClass: 'text-success', textClass: 'text-secondary' },
  failed: { label: 'orchestration.status.failed', icon: X, iconClass: 'text-danger', textClass: 'text-danger' },
  cancelled: { label: 'orchestration.status.cancelled', icon: Ban, iconClass: 'text-tertiary', textClass: 'text-tertiary' },
};

const TYPES: Record<OrchestrationAgentType, MessageKey> = {
  explore: 'orchestration.type.explore',
  general: 'orchestration.type.general',
};

/** 一次编排的进度：各阶段、各子代理做到哪了；跑完后可以逐个展开看结论 */
export function OrchestrationPanel({ callId, state }: { callId: string; state: OrchestrationState }): ReactElement {
  const t = useT();
  const { total, done, failed, cancelled } = tallyOrchestration(state);
  return (
    <section
      aria-label={t('orchestration.panel', { title: state.title })}
      className="msg-in my-2 ml-7 max-w-[560px] rounded-lg border border-border bg-surface px-3 py-2.5 @max-[26rem]/side:ml-0"
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="max-w-full min-w-0 truncate text-sm font-medium text-primary" title={state.title}>
          {state.title}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-secondary tabular-nums">
          <span>{t('orchestration.done', { done, count: total })}</span>
          {failed > 0 && (
            <span className="flex items-center gap-1 text-danger">
              <CircleAlert className="size-3" strokeWidth={1.75} aria-hidden />
              {t('orchestration.failed', { count: failed })}
            </span>
          )}
          {cancelled > 0 && <span>{t('orchestration.cancelled', { count: cancelled })}</span>}
        </span>
      </header>
      {state.stages.map((stage, i) => (
        <Stage key={i} callId={callId} n={i + 1} stage={stage} />
      ))}
    </section>
  );
}

function Stage({ callId, n, stage }: { callId: string; n: number; stage: OrchestrationStage }): ReactElement {
  const t = useT();
  // 还没轮到的用三级文字弱化；不用半透明，那样对比度不够
  const upcoming = stage.agents.every((a) => a.status === 'pending');
  return (
    <div role="group" aria-label={t('orchestration.stage.label', { n, title: stage.title })} className="mt-2.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="shrink-0 text-tertiary">{t('orchestration.stage', { n })}</span>
        <span className={cn('min-w-0 truncate font-medium', upcoming ? 'text-tertiary' : 'text-secondary')} title={stage.title}>
          {stage.title}
        </span>
      </div>
      <ul className="mt-0.5">
        {stage.agents.map((agent) => (
          <AgentRow key={agent.label} id={`orchestration:${callId}:${agent.label}`} agent={agent} upcoming={upcoming} />
        ))}
      </ul>
    </div>
  );
}

function AgentRow({ id, agent, upcoming }: { id: string; agent: OrchestrationAgent; upcoming: boolean }): ReactElement {
  const t = useT();
  const [open, toggle] = useExpanded(id);
  const resultId = useId();
  const { label, type, status, steps, action, durationMs, error, result } = agent;
  const { label: statusLabel, icon: Icon, iconClass, textClass } = STATUS[status];
  const doing = !steps ? action || t('orchestration.starting') : action ? t('orchestration.step.action', { n: steps, action }) : t('orchestration.step', { n: steps });

  return (
    <li className="flex items-start gap-2 py-1">
      <span aria-hidden className={cn('flex size-5 shrink-0 items-center justify-center', iconClass)}>
        {Icon ? <Icon className="size-3.5" strokeWidth={1.75} /> : <Spinner size="xs" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          {/* 放不下时类型标记换到下一行，标签才有地方 */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={cn('max-w-full min-w-0 truncate text-sm', upcoming ? 'text-tertiary' : 'text-primary')} title={label}>
              {label}
            </span>
            <Badge>{t(TYPES[type])}</Badge>
          </div>
          <span className={cn('flex h-5 shrink-0 items-center gap-1.5 text-xs', textClass)}>
            <span>{t(statusLabel)}</span>
            {durationMs !== undefined && status !== 'pending' && status !== 'running' && (
              <span className="text-tertiary tabular-nums">{formatDuration(durationMs)}</span>
            )}
          </span>
          {result && (
            <button
              type="button"
              onClick={toggle}
              aria-expanded={open}
              aria-controls={open ? resultId : undefined}
              aria-label={t('orchestration.result.label', { label })}
              className="-mr-1 flex h-5 shrink-0 items-center gap-0.5 rounded-sm px-1 text-xs text-secondary outline-none transition-colors duration-fast hover:bg-subtle hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
            >
              {t('orchestration.result')}
              <ChevronRight className={cn('size-3 transition-transform duration-fast', open && 'rotate-90')} strokeWidth={1.75} aria-hidden />
            </button>
          )}
        </div>
        {status === 'running' && (
          <p className="truncate text-xs text-tertiary" title={doing}>
            {doing}
          </p>
        )}
        {status === 'failed' && error && (
          <p className="selectable line-clamp-3 text-xs wrap-anywhere whitespace-pre-wrap text-danger" title={error}>
            {error}
          </p>
        )}
        {open && result && (
          <div id={resultId} className="selectable mt-1.5 mb-1 rounded-md border border-border px-3 py-2 text-sm wrap-anywhere text-primary">
            <Markdown content={result} onLinkClick={(href) => void openLink(href)} />
          </div>
        )}
      </div>
    </li>
  );
}
