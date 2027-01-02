import {
  MAX_STEPS_DEFAULT,
  newId,
  type ActionDescriptor,
  type AgentEvent,
  type ApprovalRequest,
  type ApprovalResponse,
  type CanonicalMessage,
  type ChatRequest,
  type ContentBlock,
  type Decision,
  type ModelProvider,
  type PermissionChecker,
  type PermissionContext,
  type RunEndReason,
  type StopReason,
  type ToolCallBlock,
  type ToolResultBlock,
  type Usage,
} from '@huaye/shared';
import type { Tool, ToolContext, ToolDescribeContext, ToolOutput, ToolRegistry } from './tool';
import { exposeTools, externalName, internalInput, internalName, toExternalHistory, type HarnessProfile } from './profile';
import { renderReminders } from './reminders';
import { renderProgressReminders } from './progress-reminders';
import { loadedDeferredTools } from './tool-search';
import type { ReviewOutcome } from './auto-review';
import { askReason, reviewAsk, type AskReviewer } from './review-ask';
import { runAfterTool, runBeforeEnd, runBeforeTool, trailingAnswer, type BeforeEnd, type ToolHooks } from './hooks';

export interface AgentDeps<S> {
  provider: ModelProvider;
  tools: ToolRegistry<S>;
  permissions: PermissionChecker;
  /** 每次判定前取最新上下文（审批中新增的会话规则需要立即生效） */
  permissionContext(): PermissionContext;
  /** 向用户请求审批；必须响应 signal 取消 */
  requestApproval(req: ApprovalRequest, signal: AbortSignal): Promise<ApprovalResponse>;
  /** 自动模式：规则给出「询问」后先交给它。没有时一律问用户 */
  reviewer?: AskReviewer;
  /** 用户配置的工具类钩子；子代理共用。没有适用的钩子时不给，调用就没有额外开销 */
  hooks?: ToolHooks;
  /** 为某次工具调用构造执行上下文 */
  toolContext(call: ToolCallBlock, signal: AbortSignal, progress: (t: string) => void): ToolContext<S>;
  describeContext(): ToolDescribeContext;
  /** 发给 provider 前把 asset 引用解析为 base64 */
  resolveMedia?(messages: CanonicalMessage[]): Promise<CanonicalMessage[]>;
  /** 模型直接输出的图片（如 Gemini 出图），保存并返回 assetId */
  saveImageOutput?(mimeType: string, base64: string): Promise<string>;
  /** 审计：返回记录 ID，执行结束后回填结果。review 是自动审核的结论，没有审核过时不给 */
  audit?(action: ActionDescriptor, decision: Decision, call: ToolCallBlock, review?: ReviewOutcome): number | undefined;
  auditOutcome?(id: number, outcome: 'ok' | 'error' | 'denied' | 'cancelled'): void;
  emit(e: AgentEvent): void;
}

export interface AgentRunParams {
  runId?: string;
  conversationId: string;
  model: string;
  system?: string;
  /** 已包含本轮用户消息的历史 */
  history: CanonicalMessage[];
  maxSteps?: number;
  maxTokens?: number;
  temperature?: number;
  thinking?: ChatRequest['thinking'];
  /** 仅在请求前对历史做变换（如上下文压缩）；不影响返回的消息 */
  prepareHistory?(history: CanonicalMessage[], signal: AbortSignal): Promise<CanonicalMessage[]>;
  /** 为 false 时不发送工具（纯聊天模型） */
  toolsEnabled?: boolean;
  /** 工具对外外观；缺省时直接使用内部 ID（测试与无 profile 场景） */
  profile?: HarnessProfile;
  /** 运行中提醒用的兜底目标：历史里没有 /goal、清单也没写目标时使用（如子代理的任务描述） */
  goal?: string;
  /**
   * 取走用户在运行中补充的消息（通常是 user 消息）。在每批工具结果之后、以及模型本该结束时调用：
   * 前者让模型在下一步就看到「插话」，后者让答完后的追问接着在同一轮里处理，不用重开。
   * 子代理不传。
   */
  takeQueued?(): Promise<CanonicalMessage[]>;
  /** 立即插话：打断当前这一步（不结束整轮），取走排队消息后马上重新请求。子代理不传 */
  interrupter?: StepInterrupter;
  /**
   * 模型答完、也没有排队消息，这一轮就要正常结束时调用；返回消息就并入本轮，让模型接着做。
   * 最多接着做几次由宿主控制。子代理不传：它的结束不是一轮的结束，只是主代理的一步。
   */
  beforeEnd?: BeforeEnd;
  signal: AbortSignal;
}

/**
 * 「立即插话」的打断开关，由调用方持有。和 run 的 signal 分开：signal 结束整轮，
 * 这里只结束当前这一步（模型流式输出 / 工具执行 / 审批等待），循环随后取走排队消息继续。
 */
export class StepInterrupter {
  private ctrl: AbortController | null = null;
  /** 有打断请求还没被「取队列」消化；步与步之间到达的请求也要在下一步生效 */
  private pending = false;

  interrupt(): void {
    this.pending = true;
    this.ctrl?.abort();
  }

  /** 开始新的一步；之前的打断请求还没消化时，这一步一开始就是打断状态 */
  begin(): AbortSignal {
    this.ctrl = new AbortController();
    if (this.pending) this.ctrl.abort();
    return this.ctrl.signal;
  }

  /** 取队列前调用：此后才到的消息需要再打断一次 */
  consume(): void {
    this.pending = false;
  }
}

export interface AgentRunResult {
  runId: string;
  /** 本轮新增的消息（assistant 与 tool），调用方负责落库 */
  messages: CanonicalMessage[];
  reason: RunEndReason;
  error?: string;
  usage: Usage;
  /** 本轮请求模型的次数 */
  steps: number;
}

interface PendingCall {
  id: string;
  name: string;
  args: string;
  signature?: string;
}

const DEFAULT_TOOL_TIMEOUT = 120_000;

function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { __invalid_json__: raw };
  }
}

function cancelledError(): Error {
  const e = new Error('cancelled');
  e.name = 'AbortError';
  return e;
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0),
    cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0),
  };
}

/** 对一次模型响应流做聚合，产出 assistant 消息。 */
async function streamAssistant<S>(
  deps: AgentDeps<S>,
  params: AgentRunParams,
  runId: string,
  requestMessages: CanonicalMessage[],
  /** 整轮合计，由本函数累加 */
  total: Usage,
  signal: AbortSignal,
): Promise<{ message: CanonicalMessage; stopReason: StopReason; error?: string }> {
  const messageId = newId('msg');
  deps.emit({ type: 'message_start', runId, messageId, model: params.model });

  const content: ContentBlock[] = [];
  const calls = new Map<string, PendingCall>();
  const callOrder: string[] = [];
  // 流里没出现 done / error 就结束，说明连接被提前关闭：不能当作正常结束
  let stopReason: StopReason = 'incomplete';
  let error: string | undefined;
  /** 本次请求自己的用量。写进消息的是它而不是整轮合计：上下文占用、按次统计都只认单次请求 */
  let usage: Usage | undefined;

  const lastBlock = () => content[content.length - 1];
  const appendText = (text: string) => {
    const b = lastBlock();
    if (b?.type === 'text') b.text += text;
    else content.push({ type: 'text', text });
  };
  const appendThinking = (text: string) => {
    const b = lastBlock();
    if (b?.type === 'thinking' && !b.signature && !b.redacted) b.text += text;
    else content.push({ type: 'thinking', text });
  };

  const tools =
    params.toolsEnabled === false
      ? undefined
      : exposeTools(deps.tools.list(), params.profile, loadedDeferredTools(requestMessages));
  const stream = deps.provider.stream(
    {
      model: params.model,
      system: params.system,
      messages: toExternalHistory(
        renderReminders(renderProgressReminders(requestMessages, { profile: params.profile, goal: params.goal }), params.profile),
        params.profile,
      ),
      tools: tools && tools.length ? tools : undefined,
      maxTokens: params.maxTokens,
      temperature: params.temperature,
      thinking: params.thinking,
    },
    signal,
  );

  for await (const ev of stream) {
    switch (ev.type) {
      case 'text_delta':
        appendText(ev.text);
        deps.emit({ type: 'text_delta', runId, messageId, text: ev.text });
        break;
      case 'thinking_delta':
        appendThinking(ev.text);
        deps.emit({ type: 'thinking_delta', runId, messageId, text: ev.text });
        break;
      case 'thinking_signature': {
        const b = lastBlock();
        if (b?.type === 'thinking') b.signature = ev.signature;
        else content.push({ type: 'thinking', text: '', signature: ev.signature });
        break;
      }
      case 'redacted_thinking':
        content.push({ type: 'thinking', text: '', redacted: ev.data });
        break;
      case 'tool_call_start':
        calls.set(ev.id, { id: ev.id, name: ev.name, args: '', signature: ev.signature });
        callOrder.push(ev.id);
        break;
      case 'tool_call_delta': {
        const c = calls.get(ev.id);
        if (c) c.args += ev.argsJson;
        break;
      }
      case 'tool_call_end':
        break;
      case 'image_output':
        if (deps.saveImageOutput) {
          const assetId = await deps.saveImageOutput(ev.mimeType, ev.data);
          // 模型直出的图片以工具结果之外的形式展示：作为 media_output 附在 assistant 消息中
          content.push({ type: 'media_output', kind: 'image', assetId, mimeType: ev.mimeType });
        }
        break;
      case 'usage':
        usage = usage ? addUsage(usage, ev.usage) : { ...ev.usage };
        Object.assign(total, addUsage(total, ev.usage));
        deps.emit({ type: 'usage', runId, usage: ev.usage });
        break;
      case 'done':
        stopReason = ev.stopReason;
        break;
      case 'error':
        stopReason = ev.error.kind === 'cancelled' ? 'cancelled' : 'error';
        if (ev.error.kind !== 'cancelled') error = ev.error.message;
        break;
    }
  }

  for (const id of callOrder) {
    const c = calls.get(id)!;
    // 历史里只存内部 ID 与内部参数名，下次请求时再按 profile 翻译出去
    const name = internalName(params.profile, c.name);
    const block: ToolCallBlock = {
      type: 'tool_call',
      id: c.id,
      name,
      input: internalInput(params.profile, name, parseArgs(c.args)),
    };
    if (c.signature) block.signature = c.signature;
    content.push(block);
  }
  // 有工具调用但 provider 报告的 stopReason 不是 tool_use（部分兼容服务如此），以实际内容为准
  // 流被提前关闭但工具调用已完整产出时同样执行：参数若不完整，校验失败会回给模型自行修正
  if (callOrder.length && (stopReason === 'end' || stopReason === 'incomplete')) stopReason = 'tool_use';

  const message: CanonicalMessage = {
    id: messageId,
    role: 'assistant',
    content,
    createdAt: Date.now(),
    meta: {
      model: params.model,
      providerId: deps.provider.config.id,
      stopReason,
      ...(usage ? { usage } : {}),
      ...(error ? { error } : {}),
    },
  };
  return { message, stopReason, error };
}

/** ms 为 0 时不限时，只响应 signal */
async function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        if (ms > 0) timer = setTimeout(() => reject(new Error(`工具执行超时（${Math.round(ms / 1000)} 秒）`)), ms);
      }),
      new Promise<T>((_, reject) => {
        onAbort = () => reject(cancelledError());
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function formatZodError(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string {
  return issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ');
}

/** 执行单个工具调用（含参数校验、权限判定、审批、执行、审计）。 */
async function runToolCall<S>(
  deps: AgentDeps<S>,
  params: AgentRunParams,
  runId: string,
  call: ToolCallBlock,
  /** 当前步的信号：整轮取消或立即插话都会触发 */
  signal: AbortSignal,
): Promise<ToolResultBlock> {
  const started = Date.now();
  const result = (out: ToolOutput): ToolResultBlock => {
    const r: ToolResultBlock = { type: 'tool_result', callId: call.id, name: call.name, content: out.content };
    if (out.isError) r.isError = true;
    if (out.display?.length) r.display = out.display;
    r.durationMs = Date.now() - started;
    deps.emit({ type: 'tool_result', runId, result: r, durationMs: r.durationMs });
    return r;
  };
  const fail = (text: string) => result({ content: [{ type: 'text', text }], isError: true });

  const tool = deps.tools.get(call.name) as Tool<unknown, S> | undefined;
  if (!tool) {
    const names = exposeTools(deps.tools.list(), params.profile, loadedDeferredTools(params.history)).map((t) => t.name);
    return fail(`没有名为 ${externalName(params.profile, call.name)} 的工具。可用的工具：${names.join('、')}。`);
  }

  const raw = call.input as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object' && '__invalid_json__' in raw) {
    return fail(`工具参数不是合法 JSON：${String(raw.__invalid_json__).slice(0, 200)}`);
  }
  const parsed = tool.inputSchema.safeParse(call.input ?? {});
  if (!parsed.success) return fail(`参数校验失败：${formatZodError(parsed.error.issues)}`);
  const input = parsed.data;

  let action: ActionDescriptor;
  try {
    action = tool.describe(input, deps.describeContext());
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }

  const decision = deps.permissions.check(action, deps.permissionContext());
  // 规则拒绝的不必再跑钩子。钩子排在审核和审批之前：它要拦的，就不用再花一次审核、打扰一次用户
  const hookCall = { callId: call.id, action };
  const hooked = decision.verdict === 'deny' ? null : await runBeforeTool(deps.hooks, hookCall, signal);
  // 先审核再记审计，审核的结论才能写进同一条记录
  const asked =
    decision.verdict === 'ask' && hooked?.kind === 'pass' ? await reviewAsk(deps, runId, { call, action, decision }, signal) : null;
  const auditId = deps.audit?.(action, decision, call, asked && 'outcome' in asked ? asked.outcome : undefined);

  if (decision.verdict === 'deny') {
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'denied');
    return fail(`操作被权限策略拒绝：${decision.reason}`);
  }

  if (hooked?.kind === 'block') {
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'denied');
    return fail(hooked.text);
  }
  if (hooked?.kind === 'interrupted' || asked?.kind === 'interrupted') {
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'cancelled');
    if (params.signal.aborted) throw cancelledError();
    return fail(STEERED_TOOL);
  }
  if (asked?.kind === 'block') {
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'denied');
    return fail(asked.text);
  }

  if (asked?.kind === 'ask') {
    const request: ApprovalRequest = {
      id: newId('apr'),
      runId,
      conversationId: params.conversationId,
      callId: call.id,
      action,
      ...askReason(asked, decision),
    };
    deps.emit({ type: 'approval_request', runId, request });
    let resp: ApprovalResponse;
    try {
      resp = await deps.requestApproval(request, signal);
    } catch {
      if (auditId !== undefined) deps.auditOutcome?.(auditId, 'cancelled');
      if (params.signal.aborted) throw cancelledError();
      // 立即插话打断了审批：等同拒绝，审批卡片随 approval_resolved 收起
      deps.emit({ type: 'approval_resolved', runId, requestId: request.id, choice: 'deny' });
      return fail(STEERED_TOOL);
    }
    deps.emit({ type: 'approval_resolved', runId, requestId: request.id, choice: resp.choice });
    if (resp.choice === 'deny') {
      if (auditId !== undefined) deps.auditOutcome?.(auditId, 'denied');
      return fail(`用户拒绝了此操作${resp.feedback ? `，理由：${resp.feedback}` : ''}。请根据用户意见调整方案，不要重复相同的请求。`);
    }
    deps.reviewer?.userApproved();
  }

  if (signal.aborted) {
    if (params.signal.aborted) throw cancelledError();
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'cancelled');
    return fail(STEERED_TOOL);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const ctx = deps.toolContext(call, ctrl.signal, (text) =>
      deps.emit({ type: 'tool_progress', runId, callId: call.id, text }),
    );
    const out = await withTimeout(tool.execute(input, ctx), tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT, ctrl.signal);
    if (auditId !== undefined) deps.auditOutcome?.(auditId, out.isError ? 'error' : 'ok');
    if (out.isError) return result(out);
    // 在工具自己的时限之外运行。这期间被打断也照常返回结果：操作已经生效，说成「未完成」模型会再做一遍
    const feedback = await runAfterTool(deps.hooks, hookCall, signal);
    return result(feedback === null ? out : { ...out, content: [...out.content, { type: 'text', text: feedback }] });
  } catch (e) {
    ctrl.abort();
    if (params.signal.aborted) {
      if (auditId !== undefined) deps.auditOutcome?.(auditId, 'cancelled');
      throw cancelledError();
    }
    if (signal.aborted) {
      if (auditId !== undefined) deps.auditOutcome?.(auditId, 'cancelled');
      return fail(STEERED_TOOL);
    }
    if (auditId !== undefined) deps.auditOutcome?.(auditId, 'error');
    return fail(`工具执行出错：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * 截断处常留下一个刚开头的列表项（`- `、`2. `）：Markdown 会渲染成空的列表点，
 * 单独的 `-` 还会把上一行变成标题。去掉这种只剩标记的末行和末尾空白。
 */
export function trimCutOff(text: string): string {
  return text.replace(/\n[ \t]*(?:[-*+]|\d+[.)])?[ \t]*$/, '').trimEnd();
}

/** 被立即插话打断的工具结果：明确说没做完，避免模型以为已经生效 */
const STEERED_TOOL = '用户插话，操作已中断（未完成）。请先阅读用户的新消息再决定下一步。';

/** 空回复 / 截断后最多催促几次，避免模型持续空转耗尽步数 */
const MAX_EMPTY_RETRIES = 2;
const NUDGE_EMPTY =
  '<system-reminder>你的上一条回复没有任何正文或工具调用。请直接继续完成任务：需要操作就调用工具，已经完成就简要说明结果。</system-reminder>';
const NUDGE_TRUNCATED =
  '<system-reminder>你的上一条回复因长度上限被截断了。请从中断处继续；如果是在写大段内容，改用工具分多次小步写入。</system-reminder>';
const NUDGE_INCOMPLETE =
  '<system-reminder>你的上一条回复因连接中断没有完整送达。请从中断处继续完成任务。</system-reminder>';
const NUDGE_ANNOUNCED =
  '<system-reminder>你的上一条回复说要继续操作，但没有调用任何工具，这一轮会就此结束。如果还有工作要做，请直接调用工具继续；如果已经完成，请简要说明结果。</system-reminder>';
/** 「说了要做但没调工具」每轮最多催促几次：误判时只多一次请求，漏判由界面上的「继续」兜底 */
const MAX_ANNOUNCE_NUDGES = 1;

/** 宣告下一步的说法。只看回复末尾：前文复述计划很常见，结尾仍在宣告才说明模型以为自己还在干活 */
const ANNOUNCE_RE =
  /(接下来|下一步|然后我|我将|我会|我来|我先|让我|现在(开始|我|来)|马上|稍后|开始(修改|编写|实现|创建|处理)|继续(修改|编写|实现|处理)|\blet me\b|\bi'?ll\b|\bi will\b|\bi'm going to\b|\bnext,? i\b|\bnow i\b)/i;
/** 明确收尾的说法：出现在末尾时不催促 */
const DONE_RE = /(已(经)?(全部)?完成|都完成了|完成了|总结|如有需要|如果需要|还有什么|有任何问题|\ball done\b|\bcompleted\b|\bin summary\b|\blet me know\b)/i;

/**
 * 回复是否在末尾宣告了下一步操作却就此打住（deepseek 等模型常见：「接下来我会修改 xxx。」然后不调工具）。
 * 启发式，宁可漏判：只在本轮已经调用过工具时才使用。
 */
export function looksLikeUnfinishedAnnouncement(text: string): boolean {
  const tail = text.trim().slice(-200);
  if (!tail) return false;
  // 以问句结尾是在向用户确认，应该停下来等回答
  if (/[?？]\s*$/.test(tail)) return false;
  const sentences = tail.split(/(?<=[。！!.\n])/).filter((x) => x.trim());
  // 收尾只看最后一句：「改完了，接下来我会跑测试。」仍算宣告
  if (DONE_RE.test(sentences.at(-1) ?? '')) return false;
  return ANNOUNCE_RE.test(sentences.slice(-2).join(''));
}

/**
 * Agent 主循环：请求模型 → 执行工具 → 回填结果 → 再请求，直到模型不再调用工具。
 * 不抛异常，所有结局都体现在返回值与 run_end 事件中。
 */
export async function runAgent<S>(deps: AgentDeps<S>, params: AgentRunParams): Promise<AgentRunResult> {
  const runId = params.runId ?? newId('run');
  const maxSteps = params.maxSteps ?? MAX_STEPS_DEFAULT;
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const produced: CanonicalMessage[] = [];
  // 当前这批工具调用已完成的结果（取消时用于补齐历史）
  let results: ToolResultBlock[] = [];
  let nudge: CanonicalMessage | null = null;
  /** 连续的空回复 / 截断 / 中断次数；工具步成功后清零 */
  let retries = 0;
  let announceNudges = 0;
  let usedTools = false;
  let steps = 0;
  deps.emit({ type: 'run_start', runId, conversationId: params.conversationId });

  /** 把排队消息并入本轮；返回是否有新消息 */
  const drainQueued = async (): Promise<boolean> => {
    if (!params.takeQueued || params.signal.aborted) return false;
    // 必须在取队列之前同步清掉：取走之后才到的消息需要再打断一次
    params.interrupter?.consume();
    const queued = await params.takeQueued();
    for (const m of queued) {
      produced.push(m);
      deps.emit({ type: 'message_end', runId, message: m });
    }
    return queued.length > 0;
  };

  const finish = (reason: AgentRunResult['reason'], error?: string): AgentRunResult => {
    deps.emit({ type: 'run_end', runId, reason, steps, ...(error ? { error } : {}) });
    return { runId, messages: produced, reason, usage, steps, ...(error ? { error } : {}) };
  };

  try {
    for (let step = 0; step < maxSteps; step++) {
      if (params.signal.aborted) return finish('cancelled');

      let history = [...params.history, ...produced];
      // 催促只对这一次请求生效，不进入会话记录：用户看不到，也不会污染之后的上下文
      if (nudge) history.push(nudge);
      if (params.prepareHistory) history = await params.prepareHistory(history, params.signal);
      if (deps.resolveMedia) history = await deps.resolveMedia(history);

      steps++;
      const stepSignal = params.interrupter
        ? AbortSignal.any([params.signal, params.interrupter.begin()])
        : params.signal;
      const { message, stopReason, error } = await streamAssistant(deps, params, runId, history, usage, stepSignal);

      if (stopReason === 'cancelled' && !params.signal.aborted && stepSignal.aborted) {
        // 立即插话打断了流式输出：已输出的正文 / 思考保留；工具调用参数可能不完整、也没执行过，
        // 直接丢弃，历史里就不会出现没有结果的 tool_call
        message.content = message.content.filter((b) => b.type !== 'tool_call');
        const tail = message.content[message.content.length - 1];
        if (tail?.type === 'text') tail.text = trimCutOff(tail.text);
        // 只有半截思考时不留：没签名的思考回传不了，留下会变成一条空的助手消息
        if (message.content.some((b) => (b.type === 'text' && b.text.trim()) || b.type === 'media_output')) {
          message.meta = { ...message.meta, interrupted: true };
          produced.push(message);
          deps.emit({ type: 'message_end', runId, message });
        }
        nudge = null;
        retries = 0;
        await drainQueued();
        continue;
      }

      const hasContent = message.content.length > 0;
      if (hasContent || error) {
        produced.push(message);
        deps.emit({ type: 'message_end', runId, message });
      }

      if (stopReason === 'cancelled') return finish('cancelled');
      if (stopReason === 'error') return finish('error', error);

      const calls = message.content.filter((b): b is ToolCallBlock => b.type === 'tool_call');
      nudge = null;
      if (!calls.length) {
        // 只有思考、被 max_tokens 截断、或连接中断的回复不是「做完了」：评测中这是最常见的半途而废原因
        const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        const hasText = text.trim().length > 0;
        const truncated = stopReason === 'max_tokens';
        const interrupted = stopReason === 'incomplete';
        if (hasText && !truncated && !interrupted) {
          if (await drainQueued()) {
            retries = 0;
            continue;
          }
          // 说了「接下来我会…」却没调工具：在界面上和正常完成一模一样，先催一次
          const announced =
            usedTools && params.toolsEnabled !== false && announceNudges < MAX_ANNOUNCE_NUDGES && looksLikeUnfinishedAnnouncement(text);
          if (!announced) {
            if (stopReason === 'refusal') return finish('incomplete', '回复被模型的内容策略中止。');
            // 放在排队消息和催促之后：那两种情况这一轮都还没到头，这时跑「结束时」的检查，查的是做了一半的东西
            const more = await runBeforeEnd(params.beforeEnd, stepSignal, { text: trailingAnswer(produced) });
            if (params.signal.aborted) return finish('cancelled');
            if (more) {
              produced.push(more);
              deps.emit({ type: 'message_end', runId, message: more });
            }
            // 钩子可能跑了几分钟，期间用户又说了话（或立即插话打断了钩子）：接着在这一轮里处理
            const queued = params.beforeEnd ? await drainQueued() : false;
            if (more || queued) {
              retries = 0;
              continue;
            }
            return finish('done');
          }
          announceNudges++;
          nudge = { id: newId('msg'), role: 'user', createdAt: Date.now(), content: [{ type: 'text', text: NUDGE_ANNOUNCED }] };
          continue;
        }
        if (retries >= MAX_EMPTY_RETRIES) {
          // 这里剩下的排队消息由调用方在运行结束后另起一轮处理
          if (truncated) return finish('incomplete', '回复多次因长度上限被截断，已停止。');
          if (interrupted) return finish('incomplete', '模型的响应多次中途断开，已停止。');
          return finish('error', '模型连续没有给出任何回复或操作，已停止。可以换个说法重试，或发送「继续」。');
        }
        retries++;
        nudge = {
          id: newId('msg'),
          role: 'user',
          createdAt: Date.now(),
          content: [{ type: 'text', text: truncated ? NUDGE_TRUNCATED : interrupted ? NUDGE_INCOMPLETE : NUDGE_EMPTY }],
        };
        continue;
      }

      results = [];
      retries = 0;
      usedTools = true;
      const allReadOnly = calls.every((c) => deps.tools.get(c.name)?.readOnly);
      if (allReadOnly && calls.length > 1) {
        results.push(...(await Promise.all(calls.map((c) => runToolCall(deps, params, runId, c, stepSignal)))));
      } else {
        // 插话打断后剩下的调用不再执行，runToolCall 直接给出「已中断」结果
        for (const c of calls) results.push(await runToolCall(deps, params, runId, c, stepSignal));
      }

      const toolMsg: CanonicalMessage = { id: newId('msg'), role: 'tool', content: results, createdAt: Date.now() };
      produced.push(toolMsg);
      deps.emit({ type: 'message_end', runId, message: toolMsg });
      // 插话点：工具都结束了、下一次请求还没发，此时追加的用户消息不会打断任何调用，协议上也合法
      await drainQueued();
    }
    // 停止可能正好在最后一步的钩子运行时到达
    if (params.signal.aborted) return finish('cancelled');
    return finish('max_steps', `已达到单轮最大步数（${maxSteps}），已暂停。可以发送「继续」让我接着做。`);
  } catch (e) {
    if (params.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
      // 取消时补齐未完成的工具结果，保证历史中每个 tool_call 都有对应 tool_result
      const last = produced[produced.length - 1];
      if (last?.role === 'assistant') {
        const pending = last.content.filter((b): b is ToolCallBlock => b.type === 'tool_call');
        if (pending.length) {
          const toolMsg: CanonicalMessage = {
            id: newId('msg'),
            role: 'tool',
            createdAt: Date.now(),
            content: pending.map(
              (c): ToolResultBlock =>
                results.find((r) => r.callId === c.id) ?? {
                  type: 'tool_result',
                  callId: c.id,
                  name: c.name,
                  isError: true,
                  content: [{ type: 'text', text: '用户中断了操作。' }],
                },
            ),
          };
          produced.push(toolMsg);
          deps.emit({ type: 'message_end', runId, message: toolMsg });
        }
      }
      return finish('cancelled');
    }
    return finish('error', e instanceof Error ? e.message : String(e));
  }
}
