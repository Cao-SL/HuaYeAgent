import { ASK_USER_TOOL, AskUserInputSchema, isAnswered, type AskUserInput, type AskUserQuestion, type QuestionAnswer, type ToolCallBlock, type ToolResultBlock } from '@huaye/shared';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';

// ───────────────────────────── 识别与状态 ─────────────────────────────

/** 参数不合格时返回 null：这样的调用画不出卡片，按普通工具调用显示 */
export function parseQuestions(call: Pick<ToolCallBlock, 'name' | 'input'>): AskUserInput | null {
  if (toolId(call.name) !== ASK_USER_TOOL) return null;
  return AskUserInputSchema.safeParse(call.input).data ?? null;
}

export type CallSegment = { kind: 'question'; call: ToolCallBlock; input: AskUserInput } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 把提问从相邻的调用里拆出来单独显示，前后的调用各自成组：合进一行摘要的话，等待中的提问就看不见了 */
export function splitQuestions(calls: ToolCallBlock[]): CallSegment[] {
  const out: CallSegment[] = [];
  for (const call of calls) {
    const input = parseQuestions(call);
    const last = out.at(-1);
    if (input) out.push({ kind: 'question', call, input });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

export type QuestionPhase =
  | { kind: 'waiting' }
  /** answers 为空：知道已经回答，但答案要等同一批调用都做完才写进消息 */
  | { kind: 'answered'; answers?: QuestionAnswer[] }
  | { kind: 'unanswered' }
  /** 没有卡片可画（回复还没收完、结果里没有答案），按普通工具调用显示 */
  | { kind: 'plain' };

/** @param submitted 这个窗口刚提交成功的答案，工具结果到达之前先用它显示 */
export function questionPhase(status: ToolStatus, result: ToolResultBlock | undefined, submitted?: QuestionAnswer[]): QuestionPhase {
  if (result && !result.isError) {
    const block = result.display?.find((b) => b.type === 'question_result');
    return block ? { kind: 'answered', answers: block.answers } : { kind: 'plain' };
  }
  if (status === 'error') return { kind: 'unanswered' };
  if (submitted) return { kind: 'answered', answers: submitted };
  if (status === 'done') return { kind: 'answered' };
  return { kind: status === 'running' ? 'waiting' : 'plain' };
}

// ───────────────────────────── 正在填的回答 ─────────────────────────────

/** 一个问题填到一半的回答。选项按序号记：文字可能重复 */
export interface AnswerDraft {
  selected: number[];
  other: string;
  /** 选中了「其他」。单选时改选别的选项，写过的字留着，切回来还在 */
  otherOn: boolean;
}

export const EMPTY_DRAFT: AnswerDraft = { selected: [], other: '', otherOn: false };

export function emptyDrafts(input: AskUserInput): AnswerDraft[] {
  return input.questions.map(() => EMPTY_DRAFT);
}

/** 点了某个选项：单选换成它，多选切换它 */
export function chooseOption(q: AskUserQuestion, d: AnswerDraft, index: number): AnswerDraft {
  if (!q.multiSelect) return { ...d, selected: [index], otherOn: false };
  const selected = d.selected.includes(index) ? d.selected.filter((i) => i !== index) : [...d.selected, index].sort((a, b) => a - b);
  return { ...d, selected };
}

/** 点了「其他」：单选换成它，多选切换它 */
export function chooseOther(q: AskUserQuestion, d: AnswerDraft): AnswerDraft {
  return q.multiSelect ? { ...d, otherOn: !d.otherOn } : { ...d, selected: [], otherOn: true };
}

/** 在「其他」里写了字就算选了它，不用再去点一次；清空则取消 */
export function writeOther(q: AskUserQuestion, d: AnswerDraft, text: string): AnswerDraft {
  const otherOn = text.trim() !== '';
  return { selected: otherOn && !q.multiSelect ? [] : d.selected, other: text, otherOn };
}

/** 选了「其他」却没写：不能算答完，否则多选时会悄悄丢掉它 */
export const isOtherEmpty = (d: AnswerDraft): boolean => d.otherOn && !d.other.trim();

function toAnswer(q: AskUserQuestion, d: AnswerDraft): QuestionAnswer {
  const labels = d.selected.flatMap((i) => q.options[i]?.label ?? []);
  return { selected: [...new Set(labels)], ...(d.otherOn && d.other.trim() ? { other: d.other.trim() } : {}) };
}

const isComplete = (q: AskUserQuestion, d: AnswerDraft | undefined): boolean => !!d && !isOtherEmpty(d) && isAnswered(toAnswer(q, d));

export function remainingCount(input: AskUserInput, drafts: AnswerDraft[]): number {
  return input.questions.filter((q, i) => !isComplete(q, drafts[i])).length;
}

/** 全部答完才有结果，否则为 null */
export function buildAnswers(input: AskUserInput, drafts: AnswerDraft[]): QuestionAnswer[] | null {
  if (remainingCount(input, drafts) > 0) return null;
  return input.questions.map((q, i) => toAnswer(q, drafts[i]!));
}

/** 从 from 的下一个问题开始找没答完的，找到末尾再从头找；from 自己最后看。都答完了为 -1 */
export function nextIncomplete(input: AskUserInput, drafts: AnswerDraft[], from: number): number {
  const n = input.questions.length;
  for (let step = 1; step <= n; step++) {
    const i = (from + step + n) % n;
    if (!isComplete(input.questions[i]!, drafts[i])) return i;
  }
  return -1;
}

// ───────────────────────────── 键盘 ─────────────────────────────

/** 数字键对应第几项；最后一项是「其他」，序号等于选项数。不对应任何一项时为 null */
export function digitIndex(key: string, optionCount: number): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const i = Number(key) - 1;
  return i <= optionCount ? i : null;
}

/** 上下移动一项，首尾相接；总项数含「其他」 */
export function moveIndex(index: number, delta: 1 | -1, optionCount: number): number {
  const n = optionCount + 1;
  return (index + delta + n) % n;
}

export type EnterAction = 'choose' | 'submit' | 'next';

/**
 * 在第 index 项上按 Enter：还没选就先选它，已经选好才提交（或去下一个没答的问题）。
 * 不能一按就提交：焦点停在 B、选中的是 A 时，按下去交的不是眼前这一项。
 */
export function enterAction(input: AskUserInput, drafts: AnswerDraft[], question: number, index: number): EnterAction {
  const q = input.questions[question]!;
  const d = drafts[question]!;
  const chosen = index === q.options.length ? d.otherOn && !isOtherEmpty(d) : d.selected.includes(index);
  // 多选答完之后焦点常停在没勾的项上，这时 Enter 是提交，勾选用空格
  if (!chosen && !(q.multiSelect && isComplete(q, d))) return 'choose';
  return buildAnswers(input, drafts) ? 'submit' : 'next';
}
