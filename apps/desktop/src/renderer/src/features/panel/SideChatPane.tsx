import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { ArrowUp, Check, Copy, CornerUpLeft, Eraser, MessageCircleQuestion, RotateCcw, Square } from 'lucide-react';
import { Button, EmptyState, IconButton, Markdown, ScrollArea, Spinner, Textarea, copyText, toast, toastUndo } from '@huaye/ui';
import { SIDE_QUESTION_MAX_CHARS } from '../../../../shared/api';
import { openLink } from '../../lib/open-link';
import { useApp, useScopedConversationId } from '../../stores/app';
import { FOCUS_SIDE_CHAT_EVENT, isSideBusy, useSideChat, type SideTurn } from '../../stores/side-chat';
import { useT } from '../../i18n';

const NO_TURNS: SideTurn[] = [];
/** 离底部这么近就算贴底，流式输出时继续跟随 */
const FOLLOW_DISTANCE = 32;

/** 作为引用放进主输入框，由用户接着写要做什么 */
function sendToMain(answer: string): void {
  const quote = answer.trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  useApp.getState().setView('chat');
  // 从「作品」等页面切回来时，对话区要先挂载好才收得到
  setTimeout(() => window.dispatchEvent(new CustomEvent('huaye:compose', { detail: `${quote}\n\n` })), 50);
}

function CopyAnswer({ text }: { text: string }): ReactElement {
  const [done, setDone] = useState(false);
  const t = useT();
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1200);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <IconButton
      size="sm"
      label={t(done ? 'common.copied' : 'common.copy')}
      icon={done ? <Check /> : <Copy />}
      onClick={() => void copyText(text).then((ok) => (ok ? setDone(true) : toast.error(t('common.copyFailed'))))}
    />
  );
}

function Turn({ turn, onRetry }: { turn: SideTurn; onRetry?(): void }): ReactElement {
  const t = useT();
  const streaming = turn.status === 'streaming';
  const hasAnswer = turn.answer.trim().length > 0;
  const notice =
    turn.status === 'error'
      ? t('side.failed', { message: turn.error ?? '' })
      : turn.status === 'stopped'
        ? t('side.stopped')
        : turn.status === 'done' && !hasAnswer
          ? t('side.noAnswer')
          : null;
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <div className="selectable max-w-[85%] self-end rounded-lg bg-muted px-3 py-2 text-sm break-words whitespace-pre-wrap text-primary">
        {turn.question}
      </div>
      <div className="min-w-0" aria-busy={streaming}>
        {hasAnswer && (
          <div className={streaming ? 'selectable stream-caret' : 'selectable'}>
            <Markdown content={turn.answer} streaming={streaming} onLinkClick={(href) => void openLink(href)} />
          </div>
        )}
        {streaming && !hasAnswer && (
          <div className="flex items-center gap-2 text-sm text-tertiary">
            <Spinner size="sm" />
            {t('side.thinking')}
          </div>
        )}
        {notice && (
          <div
            role={turn.status === 'error' ? 'alert' : undefined}
            className={`selectable text-sm break-words ${turn.status === 'error' ? 'text-danger' : 'text-tertiary'} ${hasAnswer ? 'mt-1' : ''}`}
          >
            {notice}
          </div>
        )}
        {!streaming && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {hasAnswer && <CopyAnswer text={turn.answer} />}
            {hasAnswer && (
              <Button size="sm" variant="ghost" icon={<CornerUpLeft />} onClick={() => sendToMain(turn.answer)}>
                {t('side.toMain')}
              </Button>
            )}
            {notice && onRetry && (
              <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={onRetry}>
                {t('common.retry')}
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/** 旁聊：就当前会话的内容顺便问一句，不打断、也不写进主会话 */
export function SideChatPane({ visible }: { visible: boolean; projectId?: string }): ReactElement {
  const cid = useScopedConversationId();
  const turns = useSideChat((s) => (cid ? s.threads[cid] : undefined)) ?? NO_TURNS;
  const draft = useSideChat((s) => (cid ? s.drafts[cid] : undefined)) ?? '';
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const t = useT();
  const busy = isSideBusy(turns);

  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener(FOCUS_SIDE_CHAT_EVENT, focus);
    return () => window.removeEventListener(FOCUS_SIDE_CHAT_EVENT, focus);
  }, []);

  // 换了会话、问了新问题：回到底部，即使之前往上翻过
  useLayoutEffect(() => {
    follow.current = true;
  }, [cid, turns.length]);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && visible && follow.current) el.scrollTop = el.scrollHeight;
  }, [cid, turns, visible]);

  if (!cid) {
    return <EmptyState className="flex-1" icon={<MessageCircleQuestion />} title={t('side.needChat')} description={t('side.needChat.desc')} />;
  }

  const store = useSideChat.getState();
  const submit = () => {
    if (store.ask(cid, draft)) store.setDraft(cid, '');
  };
  const clear = () => {
    const removed = store.clear(cid);
    toastUndo(t('side.cleared'), () => store.restore(cid, removed));
    input.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !busy || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    store.stop(cid);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="flex h-8 shrink-0 items-center gap-2 pr-1 pl-3 text-xs text-tertiary">
        <span className="min-w-0 flex-1 truncate" title={t('side.note')}>
          {t('side.note')}
        </span>
        {turns.length > 0 && (
          <Button size="sm" variant="ghost" icon={<Eraser />} onClick={clear}>
            {t('side.clear')}
          </Button>
        )}
      </div>

      <ScrollArea
        ref={list}
        className="flex-1"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_DISTANCE;
        }}
      >
        {turns.length === 0 ? (
          <EmptyState icon={<MessageCircleQuestion />} title={t('side.empty.title')} description={t('side.empty.desc')} />
        ) : (
          <ul aria-label={t('side.list')} className="flex flex-col gap-4 px-3 py-2">
            {turns.map((turn) => (
              <Turn key={turn.id} turn={turn} onRetry={busy ? undefined : () => store.retry(cid, turn.id)} />
            ))}
          </ul>
        )}
      </ScrollArea>

      <div className="flex shrink-0 items-end gap-1.5 border-t border-border p-2">
        <Textarea
          ref={input}
          autoResize
          rows={1}
          maxHeight={160}
          maxLength={SIDE_QUESTION_MAX_CHARS}
          aria-label={t('side.input')}
          placeholder={t('side.placeholder')}
          value={draft}
          onChange={(e) => store.setDraft(cid, e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
        />
        {busy ? (
          <IconButton label={t('side.stop')} shortcut="Esc" variant="secondary" icon={<Square />} onClick={() => store.stop(cid)} />
        ) : (
          <IconButton label={t('side.send')} shortcut="Enter" variant="primary" icon={<ArrowUp />} disabled={!draft.trim()} onClick={submit} />
        )}
      </div>
    </div>
  );
}
