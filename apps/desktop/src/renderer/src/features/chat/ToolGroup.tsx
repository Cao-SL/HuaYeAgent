import { useEffect, type ReactElement } from 'react';
import { ChevronRight, CircleAlert, ShieldX, TriangleAlert } from 'lucide-react';
import { Spinner, cn } from '@huaye/ui';
import type { ToolCallBlock } from '@huaye/shared';
import { asInput, type ToolCategory } from '../../lib/tool-call';
import { displayBlocks, splitSteps, summarizeSteps, type ToolStep } from '../../lib/tool-summary';
import { useT, type MessageKey } from '../../i18n';
import { useIsFocusedSide, useScopedConversationId } from '../../stores/app';
import type { CallReview } from '../../stores/call-reviews';
import { useChat } from '../../stores/chat';
import { accessKey, useComputer } from '../../stores/computer';
import { ChapterDivider } from './ChapterDivider';
import { chapterPhase, splitChapters, type ChapterSegment } from './chapters';
import { accessPhase, requestedNames, splitAccess, type AccessSegment } from './computer-access';
import { AccessCancelled, AccessDecided, ComputerAccessCard } from './ComputerAccessCard';
import { DisplayBlocks } from './DisplayBlocks';
import { useExpanded } from './expanded';
import { LineCount } from './LineCount';
import { memoryPhase, splitMemoryNotes, type MemorySegment } from './memory-note';
import { MemoryNote, MemoryWorking } from './MemoryNote';
import { shownOrchestration, splitOrchestrations, type OrchestrationSegment } from './orchestration';
import { OrchestrationPanel } from './OrchestrationPanel';
import { AnsweredQuestions, QuestionCard, UnansweredQuestions } from './QuestionCard';
import { questionPhase, splitQuestions, type CallSegment } from './question-card';
import { useQuestionDrafts } from './question-drafts';
import { ToolCallItem } from './ToolCallItem';
import { toolMeta } from './tool-meta';
import { shownHooks, shownReview, toolStatus, type ToolContextInfo } from './tool-status';
import { splitVisuals, visualPhase, type VisualSegment } from './visual-call';
import { VisualBlock, VisualWorking } from './VisualBlock';

const COUNT_LABELS: Record<ToolCategory, MessageKey> = {
  read: 'transcript.count.read',
  search: 'transcript.count.search',
  edit: 'transcript.count.edit',
  run: 'transcript.count.run',
  web: 'transcript.count.web',
  other: 'transcript.count.other',
};

function Step({ step, tools, hideDisplay, hideProgress }: { step: ToolStep; tools: ToolContextInfo; hideDisplay?: boolean; hideProgress?: boolean }): ReactElement {
  const { id } = step.call;
  return (
    <ToolCallItem
      call={step.call}
      result={step.result}
      status={step.status}
      review={shownReview(id, step.status, tools.reviews)}
      hooks={shownHooks(id, step.status, tools.hooks)}
      progress={hideProgress ? undefined : tools.run?.progress[id]}
      durationMs={tools.durations[id] ?? tools.results.get(id)?.durationMs}
      hideDisplay={hideDisplay}
    />
  );
}

/** 一串相邻的工具调用合成的一行摘要，点开是每一步 */
function StepSummary({ steps, groupKey, tools }: { steps: ToolStep[]; groupKey: string; tools: ToolContextInfo }): ReactElement {
  const t = useT();
  // 只有一步时用户已经点开了详情，第二步到来变成摘要后不能把它藏起来
  const [firstOpen] = useExpanded(groupKey);
  const [open, toggle] = useExpanded(`group:${groupKey}`, firstOpen);
  const summary = summarizeSteps(steps);
  const { counts, lines } = summary;
  const inPhase = (phase: CallReview['phase']): ToolStep[] => steps.filter((s) => shownReview(s.call.id, s.status, tools.reviews)?.phase === phase);
  const reviewing = inPhase('reviewing')[0];
  // 几步同时在做时显示正在审核的那一步，否则「正在审核」会挂在别的步骤后面
  const current = reviewing ?? summary.current;
  // 拦下的没有执行过，不算执行失败
  const hooked = steps.map((s) => ({ step: s, notes: shownHooks(s.call.id, s.status, tools.hooks) }));
  const blocked = new Set([...inPhase('block'), ...hooked.filter((h) => h.notes.some((n) => n.outcome === 'blocked')).map((h) => h.step)]).size;
  // 钩子出错不影响调用本身的成败，单独计数；有反馈的和自动放行一样，点开才看得到
  const hookFailed = hooked.reduce((sum, h) => sum + h.notes.filter((n) => n.outcome === 'failed').length, 0);
  const failed = summary.failed - blocked;
  const display = displayBlocks(steps);

  let label: string;
  let progress: string | undefined;
  if (current) {
    const meta = toolMeta(current.call.name);
    label = t('transcript.current', { step: `${meta.verb[0]} ${meta.target(asInput(current.call.input))}`.trim() });
    progress = tools.run?.progress[current.call.id]?.trim().split('\n').pop();
  } else {
    const text = counts.map((c) => t(COUNT_LABELS[c.category], { count: c.count })).join(t('transcript.separator'));
    // 英文各段都是小写开头，拼成一句后首字母大写
    label = text.charAt(0).toUpperCase() + text.slice(1);
  }

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary outline-none transition-colors duration-fast hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="flex size-5 shrink-0 items-center justify-center text-tertiary">
          {current ? (
            <Spinner size="xs" />
          ) : (
            <ChevronRight className={cn('size-3.5 transition-transform duration-fast', open && 'rotate-90')} strokeWidth={1.75} />
          )}
        </span>
        <span className="min-w-0 truncate" title={label}>
          {label}
        </span>
        {reviewing && <span className="shrink-0 text-xs text-tertiary">{t('autoMode.reviewing')}</span>}
        {!current && lines && <LineCount lines={lines} />}
        {blocked > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-warning">
            <ShieldX className="size-3" strokeWidth={1.75} />
            {t('autoMode.blockedCount', { count: blocked })}
          </span>
        )}
        {failed > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-danger">
            <CircleAlert className="size-3" strokeWidth={1.75} />
            {t('transcript.failed', { count: failed })}
          </span>
        )}
        {hookFailed > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-warning">
            <TriangleAlert className="size-3" strokeWidth={1.75} />
            {t('hooks.failedCount', { count: hookFailed })}
          </span>
        )}
      </button>
      {!open && progress && <div className="truncate pl-7 font-mono text-xs text-tertiary">{progress}</div>}
      {open && (
        <div className="ml-2.5 border-l border-border pl-3">
          {steps.map((s) => (
            <Step key={s.call.id} step={s} tools={tools} hideDisplay />
          ))}
        </div>
      )}
      {display.length > 0 && <DisplayBlocks blocks={display} />}
    </div>
  );
}

const toStep = (call: ToolCallBlock, tools: ToolContextInfo): ToolStep => ({ call, status: toolStatus(call.id, tools), result: tools.results.get(call.id) });

function QuestionStep({ call, input, tools }: Omit<Extract<CallSegment, { kind: 'question' }>, 'kind'> & { tools: ToolContextInfo }): ReactElement {
  const submitted = useQuestionDrafts((s) => s.submitted[call.id]);
  const step = toStep(call, tools);
  const phase = questionPhase(step.status, step.result, submitted);
  switch (phase.kind) {
    case 'waiting':
      return <QuestionCard callId={call.id} input={input} />;
    case 'answered':
      return <AnsweredQuestions input={input} answers={phase.answers} />;
    case 'unanswered':
      return <UnansweredQuestions input={input} />;
    case 'plain':
      return <Step step={step} tools={tools} />;
  }
}

function AccessStep({ call, tools }: { call: ToolCallBlock; tools: ToolContextInfo }): ReactElement {
  const conversationId = useScopedConversationId();
  const focused = useIsFocusedSide();
  const pending = useComputer((s) => (conversationId ? s.pending[conversationId] : undefined));
  const decided = useComputer((s) => (conversationId ? s.decided[accessKey(conversationId, call.id)] : undefined));
  const step = toStep(call, tools);
  // 要授权的程序不在参数里，只有主进程知道。窗口刷新后，申请的事件早就发过了，所以出现时先读一次
  const unsettled = step.status === 'running' || step.status === 'pending';
  useEffect(() => {
    if (unsettled && conversationId) void useComputer.getState().refresh(conversationId);
  }, [unsettled, conversationId]);

  const phase = accessPhase({ callId: call.id, status: step.status, result: step.result, live: !!tools.run, pending, decided });
  if (phase.kind === 'waiting' && conversationId) {
    return <ComputerAccessCard conversationId={conversationId} request={phase.request} shortcuts={focused && !tools.run?.approvals.length} />;
  }
  if (phase.kind === 'decided') return <AccessDecided block={phase.block} />;
  if (phase.kind === 'cancelled') return <AccessCancelled names={requestedNames(call)} />;
  return <Step step={step} tools={tools} />;
}

function MemoryStep({ call, tools }: { call: ToolCallBlock; tools: ToolContextInfo }): ReactElement {
  const step = toStep(call, tools);
  const phase = memoryPhase(step.status, step.result);
  switch (phase.kind) {
    case 'working':
      return <MemoryWorking name={call.name} />;
    case 'note':
      return <MemoryNote callId={call.id} note={phase.note} />;
    case 'plain':
      return <Step step={step} tools={tools} />;
  }
}

function VisualStep({ call, tools }: { call: ToolCallBlock; tools: ToolContextInfo }): ReactElement {
  const step = toStep(call, tools);
  const phase = visualPhase(step.status, step.result);
  switch (phase.kind) {
    case 'working':
      return <VisualWorking name={call.name} />;
    case 'visual':
      return <VisualBlock callId={call.id} block={phase.block} />;
    case 'plain':
      return <Step step={step} tools={tools} />;
  }
}

function ChapterStep({ call, tools }: { call: ToolCallBlock; tools: ToolContextInfo }): ReactElement {
  const step = toStep(call, tools);
  const phase = chapterPhase(step.status, call, step.result);
  switch (phase.kind) {
    case 'chapter':
      return <ChapterDivider callId={call.id} title={phase.title} summary={phase.summary} />;
    case 'plain':
      return <Step step={step} tools={tools} />;
  }
}

function OrchestrationStep({ call, tools }: { call: ToolCallBlock; tools: ToolContextInfo }): ReactElement {
  const conversationId = useScopedConversationId();
  // 直接订阅这一次调用的：进度来得很勤，经 tools 传下来会让前面所有消息跟着重渲染
  const live = useChat((s) => (conversationId ? s.orchestrations[conversationId]?.[call.id] : undefined));
  const step = toStep(call, tools);
  const state = shownOrchestration(step.status, step.result, live);
  return (
    <>
      <Step step={step} tools={tools} hideDisplay hideProgress={!!state} />
      {state && <OrchestrationPanel callId={call.id} state={state} />}
    </>
  );
}

/** 相邻的工具调用。提问、电脑操作的授权、存删记忆、画图、章节标记和编排始终单独显示，它们前后的调用各自成组 */
export function ToolGroup({ calls, tools }: { calls: ToolCallBlock[]; tools: ToolContextInfo }): ReactElement {
  return (
    <>
      {splitQuestions(calls)
        .flatMap<CallSegment | AccessSegment>((s) => (s.kind === 'calls' ? splitAccess(s.calls) : [s]))
        .flatMap<CallSegment | AccessSegment | MemorySegment>((s) => (s.kind === 'calls' ? splitMemoryNotes(s.calls) : [s]))
        .flatMap<CallSegment | AccessSegment | MemorySegment | VisualSegment>((s) => (s.kind === 'calls' ? splitVisuals(s.calls) : [s]))
        .flatMap<CallSegment | AccessSegment | MemorySegment | VisualSegment | ChapterSegment>((s) => (s.kind === 'calls' ? splitChapters(s.calls) : [s]))
        .flatMap<CallSegment | AccessSegment | MemorySegment | VisualSegment | ChapterSegment | OrchestrationSegment>((s) => (s.kind === 'calls' ? splitOrchestrations(s.calls) : [s]))
        .map((s) => {
          switch (s.kind) {
            case 'question':
              return <QuestionStep key={s.call.id} call={s.call} input={s.input} tools={tools} />;
            case 'access':
              return <AccessStep key={s.call.id} call={s.call} tools={tools} />;
            case 'memory':
              return <MemoryStep key={s.call.id} call={s.call} tools={tools} />;
            case 'visual':
              return <VisualStep key={s.call.id} call={s.call} tools={tools} />;
            case 'chapter':
              return <ChapterStep key={s.call.id} call={s.call} tools={tools} />;
            case 'orchestration':
              return <OrchestrationStep key={s.call.id} call={s.call} tools={tools} />;
            case 'calls':
              return <CallGroup key={s.calls[0]!.id} calls={s.calls} tools={tools} />;
          }
        })}
    </>
  );
}

/** 多于一个调用就合成摘要；在等批准的始终单独一行 */
function CallGroup({ calls, tools }: { calls: ToolCallBlock[]; tools: ToolContextInfo }): ReactElement {
  const steps = calls.map((call) => toStep(call, tools));
  const { merged, waiting } = splitSteps(steps);
  return (
    <>
      {merged.length > 1 ? (
        <StepSummary steps={merged} groupKey={calls[0]!.id} tools={tools} />
      ) : (
        merged.map((s) => <Step key={s.call.id} step={s} tools={tools} />)
      )}
      {waiting.map((s) => (
        <Step key={s.call.id} step={s} tools={tools} />
      ))}
    </>
  );
}
