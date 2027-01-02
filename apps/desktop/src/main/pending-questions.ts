import {
  ASK_USER_TOOL,
  AskUserInputSchema,
  isAnswered,
  type AgentEvent,
  type AskUserInput,
  type AskUserQuestion,
  type QuestionAnswer,
  type QuestionResponse,
} from '@huaye/shared';

interface Waiter {
  resolve(answers: QuestionAnswer[]): void;
  reject(e: Error): void;
}

interface Asked {
  questions: AskUserQuestion[];
  answers?: QuestionAnswer[];
  waiter?: Waiter;
}

/** 与循环里取消时用的错误同名，上层据此当作「被停止」而不是「出错」 */
function cancelled(): Error {
  return Object.assign(new Error('cancelled'), { name: 'AbortError' });
}

/**
 * 对照问题检查回答，不合规返回 null。
 * 单选题只能有一个答案：选项和「其他」二选一；多选题两者可以同时有。
 */
export function checkAnswers(questions: readonly AskUserQuestion[], answers: readonly QuestionAnswer[]): QuestionAnswer[] | null {
  if (answers.length !== questions.length) return null;
  const out: QuestionAnswer[] = [];
  for (const [i, q] of questions.entries()) {
    const a = answers[i];
    if (!a || !isAnswered(a)) return null;
    const selected = a.selected.map((s) => s.trim());
    const labels = new Set(q.options.map((o) => o.label));
    if (new Set(selected).size !== selected.length || selected.some((s) => !labels.has(s))) return null;
    const other = a.other?.trim();
    if (!q.multiSelect && selected.length + (other ? 1 : 0) > 1) return null;
    out.push({ selected, ...(other ? { other } : {}) });
  }
  return out;
}

/**
 * 等用户回答的提问，按「会话 + 调用 ID」登记。
 *
 * 卡片在模型的回复结束时就画出来了，工具却可能还没轮到执行（同一批里排在前面的命令还在跑、在等批准）。
 * 所以从回复结束起就登记（track），这段时间里的回答先存着，轮到它时直接取走，不会让用户白点一次。
 */
export class PendingQuestions {
  private readonly byConversation = new Map<string, Map<string, Asked>>();

  /** onWaiting：真正停下来等用户时调用，用来发系统通知 */
  constructor(private readonly onWaiting?: (conversationId: string, input: AskUserInput) => void) {}

  track(e: AgentEvent & { conversationId: string }): void {
    const cid = e.conversationId;
    if (e.type === 'message_end' && e.message.role === 'assistant') {
      for (const b of e.message.content) {
        if (b.type !== 'tool_call' || b.name !== ASK_USER_TOOL) continue;
        const input = AskUserInputSchema.safeParse(b.input);
        const asked = this.of(cid);
        if (input.success && !asked.has(b.id)) asked.set(b.id, { questions: input.data.questions });
      }
    } else if (e.type === 'tool_result') this.byConversation.get(cid)?.delete(e.result.callId);
    else if (e.type === 'run_end') this.cancel(cid);
  }

  /** 等到用户回答；signal 中止或会话作废时 reject。同一会话已有别的提问在等时直接 reject，调用方应先用 current 检查 */
  wait(conversationId: string, callId: string, input: AskUserInput, signal: AbortSignal): Promise<QuestionAnswer[]> {
    if (signal.aborted) return Promise.reject(cancelled());
    if (this.current(conversationId)) return Promise.reject(new Error('已有一个提问在等用户回答'));
    const asked = this.of(conversationId);
    const entry = asked.get(callId) ?? { questions: input.questions };
    asked.set(callId, entry);
    if (entry.answers) return Promise.resolve(entry.answers);
    return new Promise<QuestionAnswer[]>((resolve, reject) => {
      const settle = () => {
        signal.removeEventListener('abort', onAbort);
        delete entry.waiter;
      };
      const onAbort = () => {
        settle();
        if (asked.get(callId) === entry) asked.delete(callId);
        reject(cancelled());
      };
      entry.waiter = {
        resolve: (answers) => {
          settle();
          resolve(answers);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.onWaiting?.(conversationId, input);
    });
  }

  /** 提问已作废、已经回答过、或回答不合规时返回 false；不合规的回答不影响继续等 */
  answer(resp: QuestionResponse): boolean {
    const entry = this.byConversation.get(resp.conversationId)?.get(resp.callId);
    if (!entry || entry.answers) return false;
    const answers = checkAnswers(entry.questions, resp.answers);
    if (!answers) return false;
    entry.answers = answers;
    entry.waiter?.resolve(answers);
    return true;
  }

  /** 会话当前停下来等着回答的提问 */
  current(conversationId: string): { callId: string; questions: AskUserQuestion[] } | undefined {
    for (const [callId, { waiter, questions }] of this.byConversation.get(conversationId) ?? []) if (waiter) return { callId, questions };
    return undefined;
  }

  cancel(conversationId: string): void {
    const asked = this.byConversation.get(conversationId);
    this.byConversation.delete(conversationId);
    for (const { waiter } of asked?.values() ?? []) waiter?.reject(cancelled());
  }

  private of(conversationId: string): Map<string, Asked> {
    let asked = this.byConversation.get(conversationId);
    if (!asked) this.byConversation.set(conversationId, (asked = new Map()));
    return asked;
  }
}
