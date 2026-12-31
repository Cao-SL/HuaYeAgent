import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { MessageCircleQuestionMark } from 'lucide-react';
import { Badge, Button, ChoiceItem, Input, Kbd } from '@huaye/ui';
import { isAnswered, type AskUserInput, type AskUserQuestion, type QuestionAnswer } from '@huaye/shared';
import { api } from '../../lib/api';
import { useIsFocusedSide, useScopedConversationId } from '../../stores/app';
import { useT } from '../../i18n';
import {
  EMPTY_DRAFT,
  buildAnswers,
  chooseOption,
  chooseOther,
  digitIndex,
  emptyDrafts,
  enterAction,
  isOtherEmpty,
  moveIndex,
  nextIncomplete,
  remainingCount,
  writeOther,
  type AnswerDraft,
} from './question-card';
import { useQuestionDrafts } from './question-drafts';

/** 与主进程的校验上限一致，超出的字直接输不进去，不用等提交时才被拒绝 */
const MAX_OTHER = 2000;

const focusComposer = (): void => void window.dispatchEvent(new Event('huaye:focus-composer'));

/** 只从空着的输入框、或没有焦点的状态接过焦点：终端、提交说明、弹窗里正在做的事都不能打断 */
function canTakeFocus(): boolean {
  const el = document.activeElement;
  if (!el || el === document.body) return true;
  return el instanceof HTMLTextAreaElement && el.hasAttribute('data-composer') && !el.value;
}

/** 等用户回答的提问：选项、「其他」和提交都在卡片里完成 */
export function QuestionCard({ callId, input }: { callId: string; input: AskUserInput }): ReactElement {
  const t = useT();
  const conversationId = useScopedConversationId();
  const focused = useIsFocusedSide();
  const drafts = useQuestionDrafts((s) => s.drafts[callId]) ?? emptyDrafts(input);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'question.expired' | 'question.failed' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** 每个问题一组：各选项，然后是「其他」；「其他」的输入框单独存 */
  const items = useRef<Array<Array<HTMLButtonElement | null>>>(input.questions.map(() => []));
  const others = useRef<Array<HTMLInputElement | null>>([]);
  /** 每个问题里占 Tab 位的那一项 */
  const [cursor, setCursor] = useState(() => input.questions.map((q, i) => drafts[i]?.selected[0] ?? (drafts[i]?.otherOn ? q.options.length : 0)));

  const answers = buildAnswers(input, drafts);
  const remaining = remainingCount(input, drafts);

  const focusItem = (q: number, index: number): void => items.current[q]?.[index]?.focus();
  const focusQuestion = (q: number): void => focusItem(q, cursor[q] ?? 0);

  const change = (q: number, next: AnswerDraft): AnswerDraft[] => {
    const all = drafts.map((d, i) => (i === q ? next : d));
    useQuestionDrafts.getState().setDrafts(callId, all);
    setError(null);
    return all;
  };

  /** advance：用键盘选完单选题后接着答下一题；鼠标点选时焦点不该自己跑掉 */
  const pick = (q: number, index: number, advance: boolean): void => {
    if (busy) return;
    const question = input.questions[q]!;
    const draft = drafts[q] ?? EMPTY_DRAFT;
    if (index === question.options.length) {
      const next = chooseOther(question, draft);
      change(q, next);
      if (next.otherOn) others.current[q]?.focus();
      else focusItem(q, index);
      return;
    }
    const all = change(q, chooseOption(question, draft, index));
    const next = advance && !question.multiSelect ? nextIncomplete(input, all, q) : -1;
    if (next === -1) focusItem(q, index);
    else focusQuestion(next);
  };

  const submit = async (): Promise<void> => {
    if (busy || !answers || !conversationId) return;
    const from = document.activeElement;
    setBusy(true);
    setError(null);
    let ok: boolean | null = null;
    try {
      ok = await api.chat.answerQuestion({ conversationId, callId, answers });
    } catch {
      // 没送到主进程：提问还在等，留在原处让用户重试
    }
    if (ok) {
      // 卡片马上收起，焦点跟着消失；还给输入框，键盘操作才接得上。期间用户去了别处就不动
      const inside = root.current?.contains(document.activeElement) || document.activeElement === document.body;
      useQuestionDrafts.getState().markSubmitted(callId, answers);
      if (inside) focusComposer();
      return;
    }
    setBusy(false);
    setError(ok === false ? 'question.expired' : 'question.failed');
    // 提交按钮在处理中是禁用的，会丢掉焦点
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && from instanceof HTMLElement) from.focus();
    });
  };

  // 出现时把焦点交给第一个选项。用 IntersectionObserver 等到下一帧：切换会话时输入框会晚一帧拿走焦点；
  // 同时能知道卡片在不在视野里，用户正往上翻看时不能把页面拽回来
  const focusFirst = useRef<() => void>(() => undefined);
  focusFirst.current = () => {
    if (!focused || !canTakeFocus()) return;
    const q = Math.max(0, nextIncomplete(input, drafts, -1));
    items.current[q]?.[cursor[q] ?? 0]?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      if (!entry?.isIntersecting) return;
      focusFirst.current();
      // 卡片比对话区还高时，贴底滚动只露出后半截：从第一个问题看起
      const cut = entry.intersectionRect.top - entry.boundingClientRect.top > 1;
      if (cut && el.contains(document.activeElement)) el.scrollIntoView({ block: 'start' });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 点了空白处之后焦点在页面上，数字键仍然有效，作用于第一个没答的问题
  useEffect(() => {
    if (!focused) return;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      // defaultPrevented：同时有两张卡片时只让先收到的那张响应
      if (e.defaultPrevented || e.target !== document.body || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const q = Math.max(0, nextIncomplete(input, drafts, -1));
      const index = digitIndex(e.key, input.questions[q]!.options.length);
      if (index === null) return;
      e.preventDefault();
      pick(q, index, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, q: number): void => {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const question = input.questions[q]!;
    const count = question.options.length;
    const typing = e.target === others.current[q];
    const index = typing ? count : items.current[q]!.findIndex((el) => el === e.target);
    if (index < 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusItem(q, moveIndex(index, e.key === 'ArrowDown' ? 1 : -1, count));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      focusComposer();
    } else if (e.key === 'Enter') {
      // 不让按钮自己响应 Enter，否则选择和提交会各触发一次
      e.preventDefault();
      if (busy || e.repeat) return;
      if (typing) {
        const next = nextIncomplete(input, drafts, q);
        if (next === -1) void submit();
        else if (next !== q) focusQuestion(next);
        return;
      }
      const action = enterAction(input, drafts, q, index);
      if (action === 'submit') void submit();
      else if (action === 'next') focusQuestion(nextIncomplete(input, drafts, q));
      else if (index === count && drafts[q]?.otherOn) others.current[q]?.focus();
      else pick(q, index, true);
    } else if (!typing && !e.repeat) {
      const digit = digitIndex(e.key, count);
      if (digit === null) return;
      e.preventDefault();
      pick(q, digit, true);
    }
  };

  let hint: string | null = null;
  if (drafts.some(isOtherEmpty)) hint = t('question.otherEmpty');
  else if (remaining > 0 && input.questions.length > 1) hint = t('question.remaining', { count: remaining });

  return (
    <div ref={root} role="group" aria-label={t('question.title')} aria-busy={busy || undefined} className="msg-in my-2 w-full max-w-[560px] rounded-lg border border-border bg-surface px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-xs text-tertiary">
        <MessageCircleQuestionMark className="size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
        {t('question.title')}
      </div>
      {input.questions.map((question, q) => (
        <QuestionField
          key={q}
          question={question}
          draft={drafts[q] ?? EMPTY_DRAFT}
          cursor={cursor[q] ?? 0}
          busy={busy}
          onKeyDown={(e) => onKeyDown(e, q)}
          onFocusItem={(index) => setCursor((cur) => cur.map((c, i) => (i === q ? index : c)))}
          onPick={(index) => pick(q, index, false)}
          onWrite={(text) => change(q, writeOther(question, drafts[q] ?? EMPTY_DRAFT, text))}
          itemRef={(index, el) => {
            items.current[q]![index] = el;
          }}
          inputRef={(el) => {
            others.current[q] = el;
          }}
        />
      ))}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button size="sm" variant="primary" loading={busy} disabled={!answers} onClick={() => void submit()}>
          {t('question.submit')}
        </Button>
        {error ? (
          <span role="alert" className="min-w-0 text-xs text-danger">
            {t(error)}
          </span>
        ) : (
          hint && <span className="min-w-0 text-xs text-tertiary">{hint}</span>
        )}
      </div>
    </div>
  );
}

interface FieldProps {
  question: AskUserQuestion;
  draft: AnswerDraft;
  cursor: number;
  busy: boolean;
  onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  onFocusItem(index: number): void;
  onPick(index: number): void;
  onWrite(text: string): void;
  itemRef(index: number, el: HTMLButtonElement | null): void;
  inputRef(el: HTMLInputElement | null): void;
}

function QuestionField({ question, draft, cursor, busy, onKeyDown, onFocusItem, onPick, onWrite, itemRef, inputRef }: FieldProps): ReactElement {
  const t = useT();
  const labelId = useId();
  const type = question.multiSelect ? 'checkbox' : 'radio';
  const other = question.options.length;
  // 漫游 tabindex：一组选项只占一个 Tab 位，几个问题连着时不用按很多次 Tab
  const item = (index: number) => ({
    type,
    tabIndex: cursor === index ? 0 : -1,
    'aria-disabled': busy || undefined,
    onFocus: () => onFocusItem(index),
    onClick: () => onPick(index),
    trailing: (
      // 数字键只对焦点所在的问题有效，所以也只在那里显示
      <Kbd size="sm" aria-hidden className="opacity-0 transition-opacity duration-fast group-focus-within/question:opacity-100">
        {String(index + 1)}
      </Kbd>
    ),
  } as const);

  return (
    <div className="group/question mt-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2">
        {question.header && <Badge>{question.header}</Badge>}
        <span id={labelId} className="selectable min-w-0 text-sm font-medium wrap-anywhere text-primary">
          {question.question}
        </span>
        {question.multiSelect && <span className="text-xs text-tertiary">{t('question.multi')}</span>}
      </div>
      <div role={question.multiSelect ? 'group' : 'radiogroup'} aria-labelledby={labelId} onKeyDown={onKeyDown} className="mt-1 flex flex-col gap-0.5">
        {question.options.map((o, i) => (
          <ChoiceItem key={i} ref={(el) => itemRef(i, el)} checked={draft.selected.includes(i)} label={o.label} description={o.description} {...item(i)} />
        ))}
        <div className="flex items-center gap-1.5">
          <ChoiceItem ref={(el) => itemRef(other, el)} checked={draft.otherOn} label={t('question.other')} className="shrink-0" {...item(other)} />
          <Input
            ref={inputRef}
            value={draft.other}
            readOnly={busy}
            maxLength={MAX_OTHER}
            aria-label={t('question.otherLabel', { question: question.question })}
            placeholder={t('question.otherPlaceholder')}
            onChange={(e) => onWrite(e.target.value)}
          />
        </div>
      </div>
    </div>
  );
}

/** 回答过的提问：每个问题一行「问题 · 答案」。answers 为空表示已经回答、答案还没到 */
export function AnsweredQuestions({ input, answers }: { input: AskUserInput; answers?: QuestionAnswer[] }): ReactElement {
  const t = useT();
  const text = (a: QuestionAnswer | undefined): string => {
    if (!answers) return t('question.answered');
    if (!a || !isAnswered(a)) return t('question.unanswered');
    return [...a.selected, ...(a.other?.trim() ? [a.other.trim()] : [])].join(t('tool.listSeparator'));
  };
  return (
    <div role="group" aria-label={t('tool.ask_user')} className="msg-in flex items-start gap-2 py-1 text-sm">
      <QuestionIcon />
      <div className="min-w-0 flex-1">
        {input.questions.map((q, i) => {
          const answer = text(answers?.[i]);
          return (
            <div key={i} className="selectable flex min-w-0 gap-1.5">
              <span className="min-w-0 truncate text-secondary" title={q.question}>
                {q.question}
              </span>
              <span aria-hidden className="shrink-0 text-tertiary">
                ·
              </span>
              {/* 答案比问题要紧：放不下时先截问题 */}
              <span className="max-w-[60%] shrink-0 truncate font-medium text-primary" title={answer}>
                {answer}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 停止、出错或被插话打断，提问作废 */
export function UnansweredQuestions({ input }: { input: AskUserInput }): ReactElement {
  const t = useT();
  const first = input.questions[0]!.question;
  return (
    <div className="msg-in flex items-center gap-2 py-1 text-sm text-tertiary">
      <QuestionIcon />
      <span className="shrink-0">{t('question.unanswered')}</span>
      <span className="min-w-0 truncate text-xs" title={input.questions.map((q) => q.question).join('\n')}>
        {first}
      </span>
    </div>
  );
}

function QuestionIcon(): ReactElement {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-subtle text-secondary">
      <MessageCircleQuestionMark className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}
