import { canSendToCli, isAttachment, isCliArtifact, isSteeredResult, runClaudeCli, type ClaudeCliParams, type ClaudeCliResult, type CliCommand, type CliSessionState, type CliThinking, type FinishedCall, type GateCall, type GateDecision } from '@huaye/claude-cli';
import { ANTHROPIC_STYLE, askReason, diffContext, memorySection, reminderBlock, researchSection, reviewAsk, runAfterTool, runBeforeEnd, runBeforeTool, type AgentDeps, type BeforeEnd, type HarnessProfile, type LastAnswer, type ResearchStyle, type StepInterrupter, type Tool, type ToolOutput } from '@huaye/agent-core';
import {
  newId,
  type ActionDescriptor,
  type AgentEvent,
  type ApprovalRequest,
  type CanonicalMessage,
  type Decision,
  type GuardedFs,
  type ModelInfo,
  type ProviderConfig,
  type ToolResultBlock,
  type TurnContext,
} from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import { hostToolName, hostTools, startHostTools } from './cli-host-tools';
import { describeCliCall, resolveRealPaths } from './cli-policy';

/** 任务清单、网页读取、技能由 HuaYe 提供：界面要能显示清单，而 CLI 的网页工具依赖访问 claude.ai */
const PROJECT_TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Glob', 'Grep', 'Task', 'TaskStop'];

const DEFAULT_TOOL_TIMEOUT = 120_000;

/** 提醒里提到的工具要用 CLI 里的名字 */
const CLI_PROFILE: HarnessProfile = { ...ANTHROPIC_STYLE, toolNames: { ...ANTHROPIC_STYLE.toolNames, skill: hostToolName('skill') } };

export interface CliSystemPromptInput {
  /** 记忆开着：说明怎么用记忆工具 */
  memory?: boolean;
  /** 已有的记忆（renderMemories 的结果）；只在记忆开着时带上 */
  memories?: string;
  /** 这一轮是深度研究时给出做法；其他轮不给 */
  research?: ResearchStyle;
  globalInstructions?: string;
  custom?: string;
  /** 额外文件夹的说明（extraDirsSection） */
  extraDirs?: string;
  projectMemory?: string;
}

/** 只补充 CLI 不知道的内容；工作准则和工具说明用它自带的 */
export function buildCliSystemPrompt(i: CliSystemPromptInput): string {
  const parts: string[] = [];
  if (i.memory) {
    parts.push(memorySection(hostToolName, '下面'));
    if (i.memories) parts.push(`### 已有的记忆\n它们是当时的情况，可能已经过时：用到里面提到的文件、函数、命令之前先核对。与用户当前的话冲突时，以用户当前的话为准。\n\n${i.memories}`);
  }
  if (i.research) parts.push(researchSection(i.research, hostToolName));
  if (i.globalInstructions?.trim()) parts.push(`## 用户的通用指示\n${i.globalInstructions.trim()}`);
  if (i.custom?.trim()) parts.push(`## 本会话的额外指示\n${i.custom.trim()}`);
  if (i.extraDirs) parts.push(i.extraDirs);
  if (i.projectMemory?.trim()) parts.push(`## 项目说明（来自项目中的 AGENTS.md / CLAUDE.md，请遵守）\n${i.projectMemory.trim().slice(0, 20_000)}`);
  return parts.join('\n\n');
}

/**
 * 把环境信息附在本轮消息末尾。每轮都给完整状态，不与上一轮比较：
 * 是续接会话还是带历史重建由引擎决定，这里无法知道 CLI 是否已经看过上一轮的信息。
 *
 * 记忆除外：它可能有几千字，每轮都附一遍会在续接的会话里越积越多，所以放在系统提示词里（buildCliSystemPrompt）。
 */
export function withTurnContext(history: CanonicalMessage[], full: TurnContext, previous?: Pick<TurnContext, 'goal'>): CanonicalMessage[] {
  const { memory: _inSystemPrompt, ...context } = full;
  const lines = diffContext(context, undefined, CLI_PROFILE);
  // 上一轮有目标、这一轮没有的，要说明已经不算数；续接的会话里还留着之前给的
  if (previous?.goal && !context.goal) lines.push(...diffContext(context, { ...context, goal: previous.goal }, CLI_PROFILE));
  const last = history.at(-1);
  if (!last || last.role !== 'user' || !lines.length) return history;
  return [...history.slice(0, -1), { ...last, content: [...last.content, { type: 'text', text: `\n\n${reminderBlock(lines)}` }] }];
}

/** 只看本轮：历史里传不了的附件会换成文字占位，不能因为一个文件让整个会话都离开 CLI */
export function hasUnsupportedAttachments(history: CanonicalMessage[]): boolean {
  const last = history.findLastIndex((m) => m.role !== 'user');
  return history.slice(last + 1).some((m) => m.content.some((b) => isAttachment(b) && !canSendToCli(b)));
}

export interface CliTurnParams {
  /** CLI 自带的子代理、CLI 自己的附带请求的用量：不在助手消息里，由宿主另记 */
  onExtraUsage?: ClaudeCliParams['onExtraUsage'];
  runId: string;
  conversationId: string;
  command: CliCommand;
  provider: ProviderConfig;
  model: string;
  info: Pick<ModelInfo, 'contextWindow'> & { limitOverrides?: { maxOutputTokens?: number } };
  cwd: string;
  projectRoot: string | null;
  /** 主文件夹之外也可以读写的文件夹 */
  extraDirs?: readonly string[];
  configDir: string;
  systemPrompt: string;
  history: CanonicalMessage[];
  contextStart: string | null;
  session: CliSessionState | null;
  maxSteps: number;
  thinking: CliThinking;
  /** 立即插话；与自研引擎共用同一个打断器和队列 */
  interrupter: StepInterrupter;
  takeQueued(): Promise<CanonicalMessage[]>;
  /** 一轮结束前的检查；含义与自研引擎的同名参数相同 */
  beforeEnd?: BeforeEnd;
  signal: AbortSignal;
  /** 越界与敏感目录检查；不要传带快照的包装 */
  fs: GuardedFs;
  snapshot(absPath: string): Promise<void>;
  /** 测试注入 */
  baseEnv?: ClaudeCliParams['baseEnv'];
}

/** 用 Claude CLI 跑一轮，权限、审批、审计、检查点沿用与自研引擎相同的依赖。 */
export async function runCliTurn(deps: AgentDeps<ToolServices>, p: CliTurnParams): Promise<ClaudeCliResult> {
  const tools = hostTools(deps.tools);
  /** 闸门已放行、等待 MCP 服务来取的调用 */
  const approved = new Map<string, { cliName: string; input: unknown }>();
  /** 已在闸门里执行完、等 MCP 调用来取的结果 */
  const ready = new Map<string, ToolOutput>();
  const outputs = new Map<string, ToolOutput>();
  const audits = new Map<string, number>();
  /** 已放行的调用在闸门里算好的操作描述，留给执行后的钩子用。调用失败时 CLI 不会再来问，剩下的随这一轮结束丢弃 */
  const allowed = new Map<string, ActionDescriptor>();
  let snapshots = Promise.resolve();
  /** 每次插话换一个：只停掉当时正在执行的宿主工具 */
  let step = new AbortController();

  const settleAudit = (callId: string, outcome: 'ok' | 'error' | 'denied' | 'cancelled') => {
    const id = audits.get(callId);
    if (id !== undefined) deps.auditOutcome?.(id, outcome);
    audits.delete(callId);
  };
  const deny = (callId: string, reason: string, outcome: 'denied' | 'cancelled' = 'denied'): GateDecision => {
    settleAudit(callId, outcome);
    return { allow: false, reason };
  };

  // 文件路径比较前都解析成了真实路径，配置目录也要同样解析：它在链接之下（macOS 的 /tmp）或是 Windows 短路径时，字面上对不上
  let configReal: Promise<string> | undefined;
  const realConfigDir = (): Promise<string> => (configReal ??= p.fs.resolve(p.configDir, 'read').catch(() => p.configDir));

  // 子代理的调用不在界面上显示，不带调用 ID，钩子的提示就不会去找一个不存在的调用
  const hookCall = (call: { id?: string; subagent: boolean }, action: ActionDescriptor) => ({ callId: call.subagent ? '' : (call.id ?? ''), action });

  const gate = async (call: GateCall, signal: AbortSignal): Promise<GateDecision> => {
    const described = describeCliCall(call, deps.tools, tools, deps.describeContext());
    if (!described.ok) return { allow: false, reason: described.error };
    const { action } = described;
    const host = tools.get(call.cliName);
    // 子代理的调用不在界面上显示，用户看不到，会一直等下去
    if (host?.awaitsUser && call.subagent) return { allow: false, reason: '子代理不能使用这个工具。把疑问写进汇报，由主代理决定要不要问用户。' };
    if (host?.mainAgentOnly && call.subagent) return { allow: false, reason: '子代理不能使用这个工具。需要主代理知道的事写进汇报，由它决定。' };

    let real: string[] = [];
    let violation: string | undefined;
    if (action.paths?.length && (action.kind === 'read' || action.kind === 'write')) {
      try {
        const r = await resolveRealPaths(action.paths, action.kind, p.fs, p.projectRoot, p.extraDirs);
        real = r.real;
        const configDir = await realConfigDir();
        action.paths = action.kind === 'read' && real.every((f) => isCliArtifact(configDir, f)) ? [] : r.check;
      } catch (e) {
        violation = e instanceof Error ? e.message : String(e);
      }
    }
    const decision: Decision = violation ? { verdict: 'deny', reason: violation } : deps.permissions.check(action, deps.permissionContext());
    const block = { type: 'tool_call' as const, id: call.id, name: call.name, input: call.input };
    // CLI 被停止时闸门的连接要等进程退出才断开，所以运行自己的信号也要看
    const interrupted = AbortSignal.any([p.signal, signal]);
    // 顺序与自研引擎一致：规则拒绝的不跑钩子，钩子拦下的不再审核和审批
    const hooked = decision.verdict === 'deny' ? null : await runBeforeTool(deps.hooks, hookCall(call, action), interrupted);
    const asked = decision.verdict === 'ask' && hooked?.kind === 'pass' ? await reviewAsk(deps, p.runId, { call: block, action, decision }, interrupted) : null;
    const auditId = deps.audit?.(action, decision, block, asked && 'outcome' in asked ? asked.outcome : undefined);
    if (auditId !== undefined) audits.set(call.id, auditId);
    if (decision.verdict === 'deny') return deny(call.id, `操作被权限策略拒绝：${decision.reason}`);

    if (hooked?.kind === 'block') return deny(call.id, hooked.text);
    if (hooked?.kind === 'interrupted' || asked?.kind === 'interrupted') return deny(call.id, '操作已取消', 'cancelled');
    if (asked?.kind === 'block') return deny(call.id, asked.text);

    if (asked?.kind === 'ask') {
      const request: ApprovalRequest = {
        id: newId('apr'),
        runId: p.runId,
        conversationId: p.conversationId,
        callId: call.id,
        action,
        ...askReason(asked, decision),
      };
      deps.emit({ type: 'approval_request', runId: p.runId, request });
      let resp;
      try {
        resp = await deps.requestApproval(request, signal);
      } catch {
        // 只是被插话打断时运行还在继续，审批卡片要自己收起
        if (!p.signal.aborted) deps.emit({ type: 'approval_resolved', runId: p.runId, requestId: request.id, choice: 'deny' });
        return deny(call.id, '操作已取消', 'cancelled');
      }
      deps.emit({ type: 'approval_resolved', runId: p.runId, requestId: request.id, choice: resp.choice });
      if (resp.choice === 'deny') {
        return deny(call.id, `用户拒绝了此操作${resp.feedback ? `，理由：${resp.feedback}` : ''}。请根据用户意见调整方案，不要重复相同的请求。`);
      }
      deps.reviewer?.userApproved();
    }

    if (action.kind === 'write') {
      // 并行的子代理可能同时改文件，快照要排队，否则会各自新建一份检查点
      const next = snapshots.then(async () => {
        for (const f of real) await p.snapshot(f);
      });
      snapshots = next.catch(() => undefined);
      await next;
    }
    if (host?.awaitsUser || host?.longRunning) {
      // 在这里等而不是在 MCP 调用里等：HTTP 方式的 MCP 调用几分钟没有响应就会被 CLI 中断，闸门的上限是一天。
      // 插话时 CLI 会断开闸门；也看 step，万一没断开，不能让工具在后台接着跑
      const waiting = AbortSignal.any([p.signal, signal, step.signal]);
      const out = await runHostTool(deps, host, { id: call.id, input: call.input, runId: p.runId, signal: waiting });
      if (waiting.aborted) return deny(call.id, '操作已取消', 'cancelled');
      ready.set(call.id, out);
    }
    if (host) approved.set(call.id, { cliName: call.cliName, input: call.input });
    if (deps.hooks) allowed.set(call.id, action);
    return { allow: true };
  };

  const postTool = async (call: FinishedCall, signal: AbortSignal): Promise<string | null> => {
    let action = call.id === undefined ? undefined : allowed.get(call.id);
    if (call.id !== undefined) allowed.delete(call.id);
    if (!action) {
      const described = describeCliCall({ ...call, id: call.id ?? '' }, deps.tools, tools, deps.describeContext());
      if (!described.ok) return null;
      action = described.action;
    }
    return runAfterTool(deps.hooks, hookCall(call, action), signal);
  };

  const execute = async (callId: string, fullName: string): Promise<ToolOutput> => {
    const ok = approved.get(callId);
    approved.delete(callId);
    const tool = tools.get(fullName);
    if (!ok || !tool || ok.cliName !== fullName) return { content: [{ type: 'text', text: '调用未经批准，已拒绝。' }], isError: true };
    const out = ready.get(callId) ?? (await runHostTool(deps, tool, { id: callId, input: ok.input, runId: p.runId, signal: AbortSignal.any([p.signal, step.signal]) }));
    ready.delete(callId);
    outputs.set(callId, out);
    return out;
  };

  const emit = (e: AgentEvent) => {
    if (e.type === 'tool_result') settleAudit(e.result.callId, p.signal.aborted || isSteeredResult(e.result) ? 'cancelled' : e.result.isError ? 'error' : 'ok');
    deps.emit(e);
  };

  const server = await startHostTools(tools, execute);
  try {
    return await runClaudeCli({
      runId: p.runId,
      conversationId: p.conversationId,
      command: p.command,
      endpoint: {
        ...(p.provider.baseURL ? { baseURL: p.provider.baseURL } : {}),
        apiKey: p.provider.apiKey,
        model: p.model,
        ...(p.provider.extraHeaders ? { headers: p.provider.extraHeaders } : {}),
        contextWindow: p.info.contextWindow,
        ...(p.info.limitOverrides?.maxOutputTokens ? { maxOutputTokens: p.info.limitOverrides.maxOutputTokens } : {}),
      },
      providerId: p.provider.id,
      cwd: p.cwd,
      ...(p.extraDirs ? { addDirs: p.extraDirs } : {}),
      configDir: p.configDir,
      appendSystemPrompt: p.systemPrompt,
      history: p.history,
      contextStart: p.contextStart,
      session: p.session,
      maxTurns: p.maxSteps,
      // 没有打开项目时与内置引擎一致：不提供文件和命令工具
      tools: p.projectRoot ? PROJECT_TOOLS : [],
      mcpServers: server.servers,
      decorateResult: (r) => withHostOutput(r, outputs.get(r.callId)),
      thinking: p.thinking,
      ...(deps.resolveMedia ? { resolveMedia: deps.resolveMedia } : {}),
      interrupter: p.interrupter,
      takeQueued: p.takeQueued,
      ...(p.onExtraUsage ? { onExtraUsage: p.onExtraUsage } : {}),
      onInterrupted: () => {
        step.abort();
        step = new AbortController();
      },
      signal: p.signal,
      gate,
      ...(deps.hooks ? { postTool } : {}),
      ...(p.beforeEnd ? { stop: (signal: AbortSignal, last: LastAnswer) => runBeforeEnd(p.beforeEnd, signal, last) } : {}),
      emit,
      ...(p.baseEnv ? { baseEnv: p.baseEnv } : {}),
    });
  } finally {
    await server.close();
  }
}

/** 用工具的原始输出代替 CLI 转述的版本，并带上只给界面看的产物 */
function withHostOutput(r: ToolResultBlock, out: ToolOutput | undefined): ToolResultBlock {
  if (!out) return r;
  return { ...r, ...(r.isError ? {} : { content: out.content }), ...(out.display?.length ? { display: out.display } : {}) };
}

async function runHostTool(
  deps: AgentDeps<ToolServices>,
  tool: Tool<unknown, ToolServices>,
  c: { id: string; input: unknown; runId: string; signal: AbortSignal },
): Promise<ToolOutput> {
  const fail = (text: string): ToolOutput => ({ content: [{ type: 'text', text }], isError: true });
  const parsed = tool.inputSchema.safeParse(c.input ?? {});
  if (!parsed.success) return fail('参数校验失败');
  const ms = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT;
  const timeout = ms > 0 ? AbortSignal.timeout(ms) : null;
  const signal = timeout ? AbortSignal.any([c.signal, timeout]) : c.signal;
  try {
    const ctx = deps.toolContext({ type: 'tool_call', id: c.id, name: tool.name, input: parsed.data }, signal, (text) =>
      deps.emit({ type: 'tool_progress', runId: c.runId, callId: c.id, text }),
    );
    return await Promise.race([
      tool.execute(parsed.data, ctx),
      // 工具可能不理会取消信号，不能因此一直占着
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error(timeout?.aborted ? `超过 ${ms / 1000} 秒未完成` : '已取消')), { once: true })),
    ]);
  } catch (e) {
    return fail(`工具执行出错：${e instanceof Error ? e.message : String(e)}`);
  }
}
