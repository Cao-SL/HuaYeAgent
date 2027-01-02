import type { ReactElement, ReactNode } from 'react';
import { ChevronRight, MessageSquareReply, Pause, ShieldX, TriangleAlert, Webhook } from 'lucide-react';
import { Tooltip, cn } from '@huaye/ui';
import { HOOK_MAX_CONTINUES, messageText, type CanonicalMessage, type HookNote, type HookOutcome } from '@huaye/shared';
import { useT, type MessageKey } from '../../i18n';
import { useExpanded } from './expanded';
import { hookPreview } from './tool-status';

const OUTCOME_LABELS: Record<Exclude<HookOutcome, 'capped'>, MessageKey> = {
  blocked: 'hooks.blocked',
  feedback: 'hooks.feedback',
  failed: 'hooks.failed',
};

/** 工具行上的「钩子有反馈」「钩子出错」。和「已自动放行」一样放在展开按钮外面，键盘能停在上面看提示 */
export function HookMarks({ notes }: { notes: readonly HookNote[] }): ReactElement {
  const t = useT();
  return (
    <>
      {(['feedback', 'failed'] as const).map((outcome) => {
        const mine = notes.filter((n) => n.outcome === outcome);
        if (!mine.length) return null;
        const Icon = outcome === 'failed' ? TriangleAlert : MessageSquareReply;
        return (
          <Tooltip
            key={outcome}
            content={
              <span className="flex flex-col gap-1.5">
                {mine.map((n, i) => (
                  <span key={i} className="flex flex-col gap-0.5">
                    <code className="line-clamp-2 font-mono wrap-anywhere opacity-70">{n.command}</code>
                    <span className="wrap-anywhere whitespace-pre-wrap">{hookPreview(n.detail) || t('hooks.noOutput')}</span>
                  </span>
                ))}
              </span>
            }
          >
            <span
              role="note"
              tabIndex={0}
              className={cn(
                'flex shrink-0 items-center gap-1 rounded-sm px-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent',
                outcome === 'failed' ? 'text-warning' : 'text-tertiary',
              )}
            >
              <Icon className="size-3" strokeWidth={1.75} aria-hidden />
              {t(OUTCOME_LABELS[outcome])}
            </span>
          </Tooltip>
        );
      })}
    </>
  );
}

/** 展开工具行后每条钩子的完整输出 */
export function HookOutputs({ notes }: { notes: readonly HookNote[] }): ReactElement {
  const t = useT();
  return (
    <>
      {notes.map((n, i) => (
        <div key={i} className="rounded-md bg-subtle px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            {n.outcome !== 'capped' && (
              <span className={cn('shrink-0', n.outcome === 'feedback' ? 'text-secondary' : 'text-warning')}>{t(OUTCOME_LABELS[n.outcome])}</span>
            )}
            <Command>{n.command}</Command>
          </div>
          <Output text={n.detail} />
        </div>
      ))}
    </>
  );
}

function Command({ children }: { children: string }): ReactElement {
  return (
    <code className="min-w-0 truncate font-mono text-xs text-tertiary" title={children}>
      {children}
    </code>
  );
}

function Output({ text }: { text: string }): ReactElement {
  const t = useT();
  if (!text.trim()) return <p className="mt-1 text-tertiary">{t('hooks.noOutput')}</p>;
  // 可以滚动的区域要能用键盘停在上面，否则看不到后面的内容
  return (
    <pre tabIndex={0} className="mt-1 max-h-60 overflow-auto rounded-sm font-mono wrap-anywhere whitespace-pre-wrap text-secondary outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {text}
    </pre>
  );
}

/** 一行说明，点开看输出 */
function NoteLine({ id, icon, label, command, output }: { id: string; icon: ReactNode; label: string; command: string; output: string }): ReactElement {
  const [open, toggle] = useExpanded(id);
  return (
    <div className="msg-in">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm text-secondary outline-none transition-colors duration-fast hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
      >
        {icon}
        <span className="shrink-0">{label}</span>
        <Command>{command}</Command>
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-tertiary opacity-0 transition-all duration-fast group-hover:opacity-100 group-focus-visible:opacity-100',
            open && 'rotate-90 opacity-100',
          )}
          strokeWidth={1.75}
        />
      </button>
      {open && (
        <div className="selectable mb-1 pl-7 text-xs">
          <Output text={output} />
        </div>
      )}
    </div>
  );
}

/** 「一轮结束时」钩子的反馈。协议上是一条用户消息，但不是用户说的话，所以不显示成气泡，也没有编辑和复制 */
export function HookMessage({ message }: { message: CanonicalMessage }): ReactElement {
  const t = useT();
  return (
    <NoteLine
      id={`hook:${message.id}`}
      icon={
        <LineIcon>
          <Webhook />
        </LineIcon>
      }
      label={t('hooks.continued')}
      command={message.meta?.hook?.command ?? ''}
      output={messageText(message)}
    />
  );
}

/** 没有对应到某次调用、又不是「一轮结束时」的，都来自子代理：它的调用不在对话里显示，只能在这里说 */
const SUBAGENT_LABELS: Record<Exclude<HookOutcome, 'capped'>, MessageKey> = {
  blocked: 'hooks.subagent.blocked',
  feedback: 'hooks.subagent.feedback',
  failed: 'hooks.subagent.failed',
};

/** 一轮末尾的提示：「一轮结束时」的钩子出错、已经让 AI 接着做够了次数，以及子代理的调用碰到的钩子 */
export function TurnHookNotes({ runId, notes }: { runId: string; notes: readonly HookNote[] }): ReactElement {
  const t = useT();
  return (
    // 紧跟在「已完成 · N 步」下面，不留一条新消息那么大的空
    <div className="-mt-3 flex flex-col">
      {notes.map((n) => {
        const key = `${n.event}:${n.outcome}:${n.command}`;
        return n.outcome === 'capped' ? (
          <p key={key} className="msg-in flex items-center gap-2 py-1 text-sm text-secondary">
            <LineIcon warn>
              <Pause />
            </LineIcon>
            {t('hooks.capped', { max: HOOK_MAX_CONTINUES })}
          </p>
        ) : (
          <NoteLine
            key={key}
            id={`hook:${runId}:${key}`}
            icon={
              <LineIcon warn={n.outcome !== 'feedback'}>
                {n.outcome === 'feedback' ? <MessageSquareReply /> : n.outcome === 'blocked' ? <ShieldX /> : <TriangleAlert />}
              </LineIcon>
            }
            label={t(n.event === 'turn_end' ? 'hooks.turnFailed' : SUBAGENT_LABELS[n.outcome])}
            command={n.command}
            output={n.detail}
          />
        );
      })}
    </div>
  );
}

function LineIcon({ warn, children }: { warn?: boolean; children: ReactNode }): ReactElement {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md [&_svg]:size-3.5 [&_svg]:[stroke-width:1.75]',
        warn ? 'bg-warning-soft text-warning' : 'bg-subtle text-secondary',
      )}
    >
      {children}
    </span>
  );
}
