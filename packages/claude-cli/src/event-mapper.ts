import { trailingAnswer, trimCutOff } from '@huaye/agent-core';
import {
  newId,
  type AgentEvent,
  type CanonicalMessage,
  type ContentBlock,
  type ImageBlock,
  type StopReason,
  type TextBlock,
  type ToolCallBlock,
  type ToolResultBlock,
  type Usage,
} from '@huaye/shared';
import {
  ImageBlockSchema,
  RedactedBlockSchema,
  TextBlockSchema,
  ThinkingBlockSchema,
  ToolResultSchema,
  ToolUseBlockSchema,
  type CliEvent,
  type WireModelUsage,
  type WireResult,
  type WireUsage,
} from './protocol';
import { toInternalCall } from './tool-names';

const STOP_REASONS: Record<string, StopReason> = {
  end_turn: 'end',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  stop_sequence: 'stop',
  refusal: 'refusal',
};

/** CLI 自己生成的占位消息（API 报错等），不是模型说的话 */
const SYNTHETIC_MODEL = '<synthetic>';

/** 被立即插话打断的工具结果。与自研循环的说法一致：明确说没做完，避免模型以为已经生效 */
export const STEERED_RESULT = '用户插话，操作已中断（未完成）。请先阅读用户的新消息再决定下一步。';

/** CLI 给被打断的调用补的结果。它是写给模型看的英文说明，不适合直接显示 */
const CLI_REJECTED = /^(The user doesn't want to proceed with this tool use|\[Request interrupted by user)/;

export function isSteeredResult(r: ToolResultBlock): boolean {
  return r.isError === true && r.content.some((c) => c.type === 'text' && c.text === STEERED_RESULT);
}

interface OpenMessage {
  apiId: string;
  id: string;
  content: ContentBlock[];
  usage?: Usage;
  stopReason?: StopReason;
  /** 正在逐字接收；此时不能落库，后面还有内容块 */
  streaming: boolean;
  /** 已逐字发出、但完整内容块还没到的部分 */
  partial: { kind: 'text' | 'thinking'; text: string } | null;
}

/** 没能挂到助手消息上的用量：CLI 自带子代理的请求、CLI 自己的附带请求、被打断没留下消息的回复 */
export interface CliExtraUsage {
  model: string;
  usage: Usage;
  /** 大约是几次请求：子代理按见到的回复数算，其余算一次 */
  requests: number;
  /** 这一段里跑过子代理。为否时是主对话自己的零头 */
  subagent: boolean;
}

const EMPTY_USAGE = (): Required<Usage> => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const USAGE_KEYS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const;
const sumUsage = (u: Usage): number => USAGE_KEYS.reduce((n, k) => n + (u[k] ?? 0), 0);

export interface MapperOptions {
  runId: string;
  providerId: string;
  model: string;
  emit(e: AgentEvent): void;
  /** 部分模型关不掉思考；用户选了「关」时不显示也不保存。CLI 自己的会话里仍是完整的 */
  hideThinking?: boolean;
  /** 落库和显示前补充结果：CLI 不会带回只给界面看的产物 */
  decorateResult?(result: ToolResultBlock): ToolResultBlock;
  /** 不在助手消息里的用量（见 CliExtraUsage），每个 result 结一次账 */
  onExtraUsage?(u: CliExtraUsage): void;
}

/**
 * 把 CLI 事件转成与自研循环相同的事件序列：
 * message_start → 增量 → usage → message_end(assistant) → tool_result… → message_end(tool)。
 *
 * CLI 与自研循环的两个差异在这里抹平：同一条回复按内容块拆成多个 assistant 事件；工具结果逐个、乱序返回。
 */
export class CliEventMapper {
  readonly messages: CanonicalMessage[] = [];
  steps = 0;
  sessionId: string | undefined;
  /** 已请求打断、新消息还没接上：此时没收完的回复和没执行完的调用都算「被插话打断」 */
  interrupting = false;
  /** 最后一个 result：有后台子代理时一次运行会输出多个，以最后一个为准 */
  result: WireResult | undefined;
  apiError: string | undefined;
  /** 鉴权失败的状态码。重试没有意义，由调用方提前结束 */
  authStatus: number | undefined;

  private open: OpenMessage | null = null;
  private pending = new Map<string, { call: ToolCallBlock; started: number }>();
  private order: string[] = [];
  private results = new Map<string, ToolResultBlock>();
  private deferred: CliEvent[] = [];
  private readonly seen = new Set<string>();
  private waiters = new Map<string, () => void>();
  private answered: (() => void) | null = null;
  /** 上次结账之后，已经随助手消息记下的用量 */
  private recorded = EMPTY_USAGE();
  /** 主对话实际用的模型名（CLI 报的），和 result 里按模型分的用量对得上 */
  private wireModel: string | undefined;
  /** 上次结账之后见到的子代理回复，按消息 ID 留最新的一份用量 */
  private subagentSeen = new Map<string, { model: string; usage: Usage }>();
  private ranSubagent = false;

  constructor(private readonly o: MapperOptions) {}

  handle(ev: CliEvent): void {
    if (ev.session_id) this.sessionId = ev.session_id;
    if (ev.type === 'system') return this.onSystem(ev);
    // 子代理内部的消息不属于主对话，进度走 task_progress；只留下它的用量
    if (ev.parent_tool_use_id) {
      if (ev.type === 'assistant') this.noteSubagent(ev.message);
      return;
    }
    switch (ev.type) {
      case 'stream_event':
        return this.onStream(ev.event);
      case 'assistant':
        return this.onAssistant(ev.message);
      case 'user':
        // 工具可能在回复还没收完时就执行完了，先等这条回复落库
        if (this.open?.streaming) this.deferred.push(ev);
        else this.onToolResults(ev.message.content);
        return;
      case 'result':
        this.flush();
        this.settleUsage(ev.model_usage_since_last_result);
        this.result = ev;
        return;
      case 'control_response':
        return;
    }
  }

  /** 等到包含该调用的助手消息已发出：审批卡片要挂在它下面。超时也继续，权限检查不能依赖界面顺序。 */
  whenSeen(callId: string, timeoutMs: number): Promise<void> {
    if (this.seen.has(callId)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(callId);
        resolve();
      };
      const timer = setTimeout(() => {
        // 端点不支持流式时没有「回复结束」事件，要等下一个事件才落库；可下一个事件正等着这次调用。
        // 提问卡是按落库的调用画的，不在这里落库的话，用户看不到卡片，双方会一直等下去
        if (this.open && !this.open.streaming && this.open.content.some((b) => b.type === 'tool_call' && b.id === callId)) this.flush();
        done();
      }, timeoutMs);
      this.waiters.set(callId, done);
    });
  }

  /**
   * 等到这一次的回答已经收到。CLI 要结束时经 HTTP 来问，它最后几行输出可能还在管道里，
   * 不等的话，随后并入的消息会排到回答前面。超时也继续，不能让一轮卡在这里。
   */
  whenAnswered(timeoutMs: number): Promise<void> {
    if (this.hasAnswer()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.answered = null;
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.answered = done;
    });
  }

  /** 最后一段回答的文字；端点不支持流式时它可能还没落库 */
  lastAnswer(): string {
    return trailingAnswer(this.open ? [...this.messages, { role: 'assistant', content: this.open.content }] : this.messages);
  }

  private hasAnswer(): boolean {
    // 端点不支持流式时没有「回复结束」事件，文字到了就算：再等只会等到超时
    if (this.open && !this.open.streaming) return this.open.content.at(-1)?.type === 'text';
    const last = this.messages.at(-1);
    return !this.open && last?.role === 'assistant' && !last.content.some((b) => b.type === 'tool_call');
  }

  /** 把应用自己产生的消息（钩子的反馈）接在刚结束的回答之后；同一轮继续，后面还有输出 */
  append(message: CanonicalMessage): void {
    // 端点不支持流式时没有「回复结束」事件，回答要到这里才落库
    this.flush();
    this.closeBatch('没有收到执行结果。');
    this.push(message);
  }

  /** 打断生效后收尾，并把用户插入的消息接在后面；之后由同一个 mapper 继续接收输出 */
  steer(queued: CanonicalMessage[]): void {
    this.closeTail();
    this.interrupting = false;
    this.result = undefined;
    this.apiError = undefined;
    for (const m of queued) this.push(m);
  }

  /** 流结束后收尾，保证历史合法：每个 tool_call 都有结果，半截正文保留 */
  finish(cancelled: boolean): void {
    if (this.interrupting && !cancelled) return this.closeTail();
    if (this.open) {
      const { partial, content } = this.open;
      if (partial?.kind === 'text' && trimCutOff(partial.text)) content.push({ type: 'text', text: trimCutOff(partial.text) });
      this.open.stopReason = cancelled ? 'cancelled' : (this.open.stopReason ?? 'incomplete');
      // 只剩半截思考时不留：没有签名的思考回传不了，会变成一条空的助手消息
      if (!content.some((b) => b.type !== 'thinking')) this.open = null;
    }
    this.flush();
    this.closeBatch(cancelled ? '用户中断了操作。' : '没有收到执行结果。');
    // 被停掉的一轮等不到 result：子代理已经花掉的按见到的记，总比不记强
    this.settleUsage(null);
  }

  private noteSubagent(msg: Extract<CliEvent, { type: 'assistant' }>['message']): void {
    if (msg.model === SYNTHETIC_MODEL || !msg.usage) return;
    this.ranSubagent = true;
    const u = msg.usage;
    this.subagentSeen.set(msg.id, {
      model: msg.model ?? this.o.model,
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
    });
  }

  /**
   * 把没挂到助手消息上的用量报给宿主。
   * 有 CLI 的分模型账单时：账单减去已经随消息记下的，剩下的就是子代理和附带请求，数字是准的。
   * 没有时（旧版 CLI、被停掉的一轮）：只有子代理回复里带的那份，输入准、输出偏少（那是回复刚开始时的快照）。
   */
  private settleUsage(billed: WireModelUsage | null | undefined): void {
    const seen = this.subagentSeen;
    const recorded = this.recorded;
    this.subagentSeen = new Map();
    this.recorded = EMPTY_USAGE();
    const report = this.o.onExtraUsage;
    if (!report) return;
    const requestsOf = (model: string): number => [...seen.values()].filter((s) => s.model === model).length;

    const models = billed ? Object.entries(billed) : [];
    if (!models.length) {
      const byModel = new Map<string, Required<Usage>>();
      for (const s of seen.values()) {
        const sum = byModel.get(s.model) ?? EMPTY_USAGE();
        for (const k of USAGE_KEYS) sum[k] += s.usage[k] ?? 0;
        byModel.set(s.model, sum);
      }
      for (const [model, usage] of byModel) if (sumUsage(usage) > 0) report({ model, usage, requests: requestsOf(model), subagent: true });
      return;
    }

    const bills = models.map(([model, u]) => ({
      model,
      usage: { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheReadTokens: u.cacheReadInputTokens ?? 0, cacheWriteTokens: u.cacheCreationInputTokens ?? 0 },
    }));
    // 主对话的消息记在哪个模型名下：CLI 报过就按它，没报过（整轮没有主对话回复）就算在用得最多的那个上
    const main = bills.find((b) => b.model === this.wireModel) ?? bills.reduce((a, b) => (sumUsage(b.usage) > sumUsage(a.usage) ? b : a));
    for (const b of bills) {
      const rest = { ...b.usage };
      if (b === main) for (const k of USAGE_KEYS) rest[k] = Math.max(0, rest[k] - recorded[k]);
      if (sumUsage(rest) === 0) continue;
      report({
        // 和主对话的消息用同一个名字，报表里才不会拆成两行
        model: b === main ? this.o.model : b.model,
        usage: rest,
        requests: Math.max(1, requestsOf(b.model)),
        subagent: this.ranSubagent,
      });
    }
  }

  private closeTail(): void {
    this.flush();
    this.closeBatch(STEERED_RESULT);
  }

  private onSystem(ev: Extract<CliEvent, { type: 'system' }>): void {
    if (ev.subtype === 'api_retry' && (ev.error_status === 401 || ev.error_status === 403)) this.authStatus = ev.error_status;
    if (ev.subtype === 'task_progress' && ev.tool_use_id && ev.description) {
      this.o.emit({ type: 'tool_progress', runId: this.o.runId, callId: ev.tool_use_id, text: ev.description });
    }
  }

  private onStream(e: Extract<CliEvent, { type: 'stream_event' }>['event']): void {
    if (e.type === 'message_start' && e.message) {
      this.start(e.message.id, true);
      this.addUsage(e.message.usage);
      return;
    }
    const m = this.open;
    if (!m) return;
    const base = { runId: this.o.runId, messageId: m.id };
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
      m.partial = { kind: 'text', text: (m.partial?.kind === 'text' ? m.partial.text : '') + e.delta.text };
      this.o.emit({ type: 'text_delta', ...base, text: e.delta.text });
    } else if (e.type === 'content_block_delta' && e.delta?.type === 'thinking_delta' && e.delta.thinking) {
      if (this.o.hideThinking) return;
      m.partial = { kind: 'thinking', text: (m.partial?.kind === 'thinking' ? m.partial.text : '') + e.delta.thinking };
      this.o.emit({ type: 'thinking_delta', ...base, text: e.delta.thinking });
    } else if (e.type === 'message_delta') {
      this.addUsage(e.usage);
      if (e.delta?.stop_reason) m.stopReason = STOP_REASONS[e.delta.stop_reason] ?? 'end';
    } else if (e.type === 'message_stop') {
      this.flush();
    }
  }

  private onAssistant(msg: Extract<CliEvent, { type: 'assistant' }>['message']): void {
    if (msg.model === SYNTHETIC_MODEL) {
      this.apiError = msg.content.map((b) => TextBlockSchema.safeParse(b).data?.text ?? '').join('') || undefined;
      return;
    }
    if (msg.model) this.wireModel = msg.model;
    if (this.open?.apiId !== msg.id) {
      this.start(msg.id, false);
      this.addUsage(msg.usage);
    }
    const m = this.open!;
    for (const raw of msg.content) this.addBlock(m, raw);
    if (this.answered && this.hasAnswer()) this.answered();
  }

  private addBlock(m: OpenMessage, raw: unknown): void {
    const base = { runId: this.o.runId, messageId: m.id };
    const streamed = m.partial;
    m.partial = null;
    const text = TextBlockSchema.safeParse(raw).data;
    if (text) {
      if (!text.text) return;
      m.content.push({ type: 'text', text: text.text });
      // 端点不支持流式时没有增量，补发一次，界面才有内容
      if (streamed?.kind !== 'text') this.o.emit({ type: 'text_delta', ...base, text: text.text });
      return;
    }
    const thinking = ThinkingBlockSchema.safeParse(raw).data;
    if (thinking) {
      if (this.o.hideThinking) return;
      const body = thinking.thinking || (streamed?.kind === 'thinking' ? streamed.text : '');
      if (!body && !thinking.signature) return;
      m.content.push({ type: 'thinking', text: body, ...(thinking.signature ? { signature: thinking.signature } : {}) });
      if (streamed?.kind !== 'thinking' && body) this.o.emit({ type: 'thinking_delta', ...base, text: body });
      return;
    }
    const redacted = RedactedBlockSchema.safeParse(raw).data;
    if (redacted) {
      if (this.o.hideThinking) return;
      m.content.push({ type: 'thinking', text: '', redacted: redacted.data });
      return;
    }
    const use = ToolUseBlockSchema.safeParse(raw).data;
    if (use) {
      const call = toInternalCall(use.name, use.input);
      m.content.push({ type: 'tool_call', id: use.id, name: call.name, input: call.input });
    }
  }

  private start(apiId: string, streaming: boolean): void {
    this.flush();
    // 模型已开始下一步，上一批调用不会再有结果
    this.closeBatch('没有收到执行结果。');
    this.open = { apiId, id: newId('msg'), content: [], streaming, partial: null };
    this.o.emit({ type: 'message_start', runId: this.o.runId, messageId: this.open.id, model: this.o.model });
  }

  private addUsage(u: WireUsage | null | undefined): void {
    if (!u || !this.open) return;
    // message_start 与 message_delta 报告的是同一次请求的累计值，后到的覆盖先到的
    const usage: Usage = this.open.usage ?? { inputTokens: 0, outputTokens: 0 };
    if (u.input_tokens != null) usage.inputTokens = u.input_tokens;
    if (u.output_tokens != null) usage.outputTokens = u.output_tokens;
    if (u.cache_read_input_tokens != null) usage.cacheReadTokens = u.cache_read_input_tokens;
    if (u.cache_creation_input_tokens != null) usage.cacheWriteTokens = u.cache_creation_input_tokens;
    this.open.usage = usage;
  }

  private flush(): void {
    const m = this.open;
    this.open = null;
    // 有结束原因、或已经带着工具调用，说明被打断的是工具而不是这条回复
    const cut = !!m && this.interrupting && m.streaming && !m.stopReason && !m.content.some((b) => b.type === 'tool_call');
    if (cut) {
      if (m.partial?.kind === 'text') m.content.push({ type: 'text', text: m.partial.text });
      const tail = m.content.at(-1);
      if (tail?.type === 'text') tail.text = trimCutOff(tail.text);
      m.stopReason = 'cancelled';
      // 只剩半截思考时不留，否则会变成一条空的助手消息
      if (!m.content.some((b) => b.type === 'text' && b.text.trim())) m.content = [];
    }
    if (m?.content.length) {
      const calls = m.content.filter((b): b is ToolCallBlock => b.type === 'tool_call');
      const stopReason: StopReason = m.stopReason ?? (calls.length ? 'tool_use' : 'end');
      if (m.usage) {
        this.o.emit({ type: 'usage', runId: this.o.runId, usage: { ...m.usage } });
        for (const k of USAGE_KEYS) this.recorded[k] += m.usage[k] ?? 0;
      }
      this.steps++;
      this.push({
        id: m.id,
        role: 'assistant',
        content: m.content,
        createdAt: Date.now(),
        meta: { model: this.o.model, providerId: this.o.providerId, stopReason, ...(cut ? { interrupted: true } : {}), ...(m.usage ? { usage: m.usage } : {}) },
      });
      const now = Date.now();
      for (const call of calls) {
        this.pending.set(call.id, { call, started: now });
        this.order.push(call.id);
        this.seen.add(call.id);
        this.waiters.get(call.id)?.();
      }
    }
    const waiting = this.deferred;
    this.deferred = [];
    for (const ev of waiting) if (ev.type === 'user') this.onToolResults(ev.message.content);
  }

  private onToolResults(content: string | unknown[]): void {
    this.flush();
    if (typeof content === 'string') return;
    for (const raw of content) {
      const r = ToolResultSchema.safeParse(raw).data;
      const p = r && this.pending.get(r.tool_use_id);
      if (!r || !p) continue;
      const content = resultContent(r.content);
      const first = content[0];
      const steered = this.interrupting && r.is_error === true && first?.type === 'text' && CLI_REJECTED.test(first.text);
      this.settle(p, steered ? [{ type: 'text', text: STEERED_RESULT }] : content, r.is_error === true);
    }
    if (!this.pending.size) this.closeBatch('');
  }

  private settle(p: { call: ToolCallBlock; started: number }, content: Array<TextBlock | ImageBlock>, isError: boolean): void {
    const raw: ToolResultBlock = {
      type: 'tool_result',
      callId: p.call.id,
      name: p.call.name,
      content,
      ...(isError ? { isError: true } : {}),
      durationMs: Date.now() - p.started,
    };
    const result = this.o.decorateResult?.(raw) ?? raw;
    this.pending.delete(p.call.id);
    this.results.set(p.call.id, result);
    this.o.emit({ type: 'tool_result', runId: this.o.runId, result, durationMs: raw.durationMs ?? 0 });
  }

  private closeBatch(missing: string): void {
    for (const p of [...this.pending.values()]) this.settle(p, [{ type: 'text', text: missing }], true);
    if (!this.order.length) return;
    // 按调用顺序排列，与自研循环一致
    const content = this.order.map((id) => this.results.get(id)!);
    this.order = [];
    this.results.clear();
    this.push({ id: newId('msg'), role: 'tool', content, createdAt: Date.now() });
  }

  private push(message: CanonicalMessage): void {
    this.messages.push(message);
    this.o.emit({ type: 'message_end', runId: this.o.runId, message });
    if (this.answered && this.hasAnswer()) this.answered();
  }
}

function resultContent(content: string | unknown[] | null | undefined): Array<TextBlock | ImageBlock> {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  const out: Array<TextBlock | ImageBlock> = [];
  for (const raw of content ?? []) {
    const text = TextBlockSchema.safeParse(raw).data;
    if (text) out.push({ type: 'text', text: text.text });
    const img = ImageBlockSchema.safeParse(raw).data;
    if (img) out.push({ type: 'image', mimeType: img.source.media_type, source: { kind: 'base64', data: img.source.data } });
  }
  return out;
}
