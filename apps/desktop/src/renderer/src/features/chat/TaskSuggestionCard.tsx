import { useEffect, useId, useState, type ReactElement } from 'react';
import { Check, ChevronRight, Lightbulb } from 'lucide-react';
import { Button, Tooltip, cn, toast } from '@huaye/ui';
import type { TaskSuggestionBlock } from '@huaye/shared';
import { useActiveConversation, useApp } from '../../stores/app';
import { useT } from '../../i18n';
import { doHere, startInNewSession, suggestionKey, useTaskSuggestions, type SuggestionOutcome } from './task-suggestions';

/** AI 建议另外处理的一件事：开新会话、在这里做，或者忽略 */
export function TaskSuggestionCard({ block }: { block: TaskSuggestionBlock }): ReactElement | null {
  const t = useT();
  const conv = useActiveConversation();
  const key = conv ? suggestionKey(conv.id, block) : '';
  const loaded = useTaskSuggestions((s) => s.loaded);
  const outcome = useTaskSuggestions((s) => s.outcomes[key]);
  const [busy, setBusy] = useState<'start' | 'here' | null>(null);
  const [open, setOpen] = useState(false);
  const promptId = useId();

  useEffect(() => void useTaskSuggestions.getState().load(), []);

  if (!conv || !loaded) return null;
  const settle = (o: SuggestionOutcome | null): void => useTaskSuggestions.getState().setOutcome(key, o);

  const act = async (kind: 'start' | 'here'): Promise<void> => {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === 'start') settle({ kind: 'started', conversationId: await startInNewSession(conv, block) });
      else {
        await doHere(conv.id, block);
        settle({ kind: 'here' });
      }
    } catch (e) {
      toast.error(t('cross.task.failed'), { description: e instanceof Error ? e.message : String(e) });
    }
    setBusy(null);
  };

  if (outcome?.kind === 'dismissed') {
    return (
      <div className="my-2 flex w-full max-w-[460px] items-center gap-2 text-xs text-tertiary">
        <span className="min-w-0 truncate" title={block.title}>
          {t('cross.task.dismissed', { title: block.title })}
        </span>
        <Button size="sm" variant="ghost" onClick={() => settle(null)}>
          {t('cross.task.restore')}
        </Button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={`${t('cross.task.label')}: ${block.title}`}
      className="msg-in my-2 w-full max-w-[460px] rounded-lg border border-border bg-surface px-3 py-2.5"
    >
      <div className="flex items-center gap-1.5 text-xs text-tertiary">
        <Lightbulb className="size-3.5 shrink-0" strokeWidth={1.75} />
        {t('cross.task.label')}
      </div>
      <div className="mt-1 truncate text-sm font-medium text-primary" title={block.title}>
        {block.title}
      </div>
      {block.reason && <div className="selectable mt-0.5 text-xs break-words text-secondary">{block.reason}</div>}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={promptId}
        className="mt-1.5 flex items-center gap-1 rounded-sm text-xs text-tertiary outline-none transition-colors duration-fast hover:text-primary focus-visible:ring-2 focus-visible:ring-accent"
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-fast', open && 'rotate-90')} strokeWidth={1.75} />
        {t(open ? 'cross.task.hidePrompt' : 'cross.task.showPrompt')}
      </button>
      {open && (
        <div
          id={promptId}
          tabIndex={0}
          className="selectable mt-1.5 max-h-60 overflow-y-auto rounded-md bg-subtle px-3 py-2 text-xs break-words whitespace-pre-wrap text-secondary outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {block.prompt}
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {outcome ? (
          <Outcome outcome={outcome} />
        ) : (
          <>
            <Tooltip content={t('cross.task.startHint')}>
              <Button size="sm" loading={busy === 'start'} disabled={!!busy} onClick={() => void act('start')}>
                {t('cross.task.start')}
              </Button>
            </Tooltip>
            <Tooltip content={t('cross.task.hereHint')}>
              <Button size="sm" variant="ghost" loading={busy === 'here'} disabled={!!busy} onClick={() => void act('here')}>
                {t('cross.task.here')}
              </Button>
            </Tooltip>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => settle({ kind: 'dismissed' })}>
              {t('cross.task.dismiss')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Outcome({ outcome }: { outcome: SuggestionOutcome }): ReactElement {
  const t = useT();
  const startedId = outcome.kind === 'started' ? outcome.conversationId : null;
  // 会话可能已被删除，那就只留文字，不给点不开的链接
  const target = useApp((s) => (startedId ? s.conversations.find((c) => c.id === startedId) : undefined));
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-secondary">
      <Check className="size-3.5 shrink-0 text-success" strokeWidth={1.75} />
      {t(startedId ? 'cross.task.started' : 'cross.task.doneHere')}
      {target && (
        <>
          <span aria-hidden>·</span>
          <button
            type="button"
            aria-label={t('cross.task.viewLabel', { title: target.title })}
            onClick={() => useApp.getState().selectConversation(target.id)}
            className="rounded-sm text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
          >
            {t('cross.task.view')}
          </button>
        </>
      )}
    </span>
  );
}
