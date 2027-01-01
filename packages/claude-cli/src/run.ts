import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LastAnswer, StepInterrupter } from '@huaye/agent-core';
import { killProcessTree } from '@huaye/sandbox';
import { messageText, newId, type AgentEvent, type CanonicalMessage, type RunEndReason, type ToolResultBlock } from '@huaye/shared';
import { historyContent, mergeText, userContent } from './attachments';
import { CliEventMapper, type CliExtraUsage } from './event-mapper';
import { startGate, type GateHandler, type PostToolHandler } from './gate';
import { buildCliArgs, buildCliEnv, buildCliSettings, buildMcpConfig, cliTmpDir, type CliEndpoint, type CliMcpServer, type CliThinking } from './launch';
import type { CliCommand } from './locate';
import { interruptLine, parseCliLine, userLine, type CliEvent, type WireInputBlock } from './protocol';
import { planTurn, type CliSessionState, type TurnPlan } from './session';

export interface ClaudeCliParams {
  runId?: string;
  conversationId: string;
  command: CliCommand;
  endpoint: CliEndpoint;
  providerId: string;
  cwd: string;
  /** cwd 之外也可以访问的文件夹（绝对路径） */
  addDirs?: readonly string[];
  /** CLI 的配置与会话目录，放在 HuaYe 数据目录下，与用户自己的 ~/.claude 隔离 */
  configDir: string;
  appendSystemPrompt?: string;
  /** 完整历史，以本轮用户消息结尾 */
  history: CanonicalMessage[];
  contextStart?: string | null;
  session?: CliSessionState | null;
  maxTurns?: number;
  tools?: readonly string[];
  /** 服务名 → 本机 MCP 服务 */
  mcpServers?: Record<string, CliMcpServer>;
  decorateResult?(result: ToolResultBlock): ToolResultBlock;
  /** 不在助手消息里的用量：CLI 自带的子代理、CLI 自己的附带请求 */
  onExtraUsage?(u: CliExtraUsage): void;
  /** 不填则由 CLI 按模型决定 */
  thinking?: CliThinking;
  /** 把附件引用换成 base64；只在真正要发送时调用，逐条对应 */
  resolveMedia?(messages: CanonicalMessage[]): Promise<CanonicalMessage[]>;
  /** 立即插话：打断当前步骤，再用 takeQueued 取走排队的消息接着处理 */
  interrupter?: StepInterrupter;
  takeQueued?(): Promise<CanonicalMessage[]>;
  /** 打断已生效。CLI 不会断开正在执行的 MCP 调用，宿主要自己停掉它们 */
  onInterrupted?(): void;
  signal: AbortSignal;
  /** 每次工具调用前调用；抛错视为拒绝 */
  gate: GateHandler;
  /** 每次工具成功之后调用，返回要交给模型的文字。不传时 CLI 不会来问，没有额外的往返 */
  postTool?: PostToolHandler;
  /** 主代理要结束时调用，last 是它最后一段回答；返回消息就并入本轮，让模型接着做。不传时 CLI 不会来问 */
  stop?(signal: AbortSignal, last: LastAnswer): Promise<CanonicalMessage | null>;
  emit(e: AgentEvent): void;
  /** 默认 process.env */
  baseEnv?: NodeJS.ProcessEnv;
}

export interface ClaudeCliResult {
  runId: string;
  reason: RunEndReason;
  error?: string;
  messages: CanonicalMessage[];
  steps: number;
  /** 下一轮续接用；null 表示下一轮应新开会话 */
  session: CliSessionState | null;
}

interface Outcome {
  reason: RunEndReason;
  error?: string;
}

const STDERR_TAIL = 2_000;
/** 杀进程后最多等这么久让 close 到来，防止孙进程占住管道时一直停不下来 */
const KILL_GRACE_MS = 3_000;
/** 等助手消息先到界面的上限 */
const SEEN_TIMEOUT_MS = 3_000;
/** 发出打断请求后最多等这么久；超时就结束进程，带历史重开 */
const INTERRUPT_TIMEOUT_MS = 5_000;
/** 输入已关闭（一轮刚结束）时等进程自己退出的时间；等得到就能保住会话 */
const EXIT_GRACE_MS = 1_000;
/** 后台子代理结束后，等 CLI 开始汇报的时间 */
const IDLE_CLOSE_MS = 5_000;
/** 用户在打断生效前撤回了插话：没有新消息可发，但不能让任务就此停下 */
const RESUME_NUDGE = '（刚才的插话已撤回，请从中断处继续。）';
const SESSION_MISSING = /No conversation found with session ID/i;

/** 用 Claude CLI 跑完一轮。不抛异常，失败以 run_end 与返回值表达。 */
export async function runClaudeCli(p: ClaudeCliParams): Promise<ClaudeCliResult> {
  const runId = p.runId ?? newId('run');
  p.emit({ type: 'run_start', runId, conversationId: p.conversationId });
  const key = { providerId: p.providerId, model: p.endpoint.model, contextStart: p.contextStart ?? null };
  const newMapper = () => new CliEventMapper({
      runId,
      providerId: p.providerId,
      model: p.endpoint.model,
      emit: p.emit,
      ...(p.thinking?.enabled === false ? { hideThinking: true } : {}),
      ...(p.decorateResult ? { decorateResult: p.decorateResult } : {}),
      ...(p.onExtraUsage ? { onExtraUsage: p.onExtraUsage } : {}),
    });

  let mapper = newMapper();
  let outcome: Outcome | null;
  try {
    const plan = planTurn(p.history, key, p.session);
    outcome = await runOnce(p, plan, mapper);
    // 会话文件被清理或换了机器：退回带历史新开，用户不该看到这个错误
    if (plan.resume && outcome?.reason === 'error' && !mapper.messages.length && SESSION_MISSING.test(outcome.error ?? '')) {
      mapper = newMapper();
      outcome = await runOnce(p, planTurn(p.history, key, null), mapper);
    }
    // 没能在原会话里打断：进程已结束，已完成的部分都在 mapper 里，带着它们和新消息重开
    while (!outcome) {
      p.interrupter?.consume();
      mapper.steer((await p.takeQueued?.()) ?? []);
      const history = [...p.history, ...mapper.messages];
      if (history.at(-1)?.role !== 'user') history.push({ id: newId('msg'), role: 'user', content: [{ type: 'text', text: RESUME_NUDGE }], createdAt: Date.now() });
      outcome = await runOnce(p, planTurn(history, key, null), mapper);
    }
  } catch (e) {
    outcome = p.signal.aborted ? { reason: 'cancelled' } : { reason: 'error', error: e instanceof Error ? e.message : String(e) };
  }

  const error = outcome.error === undefined ? undefined : redact(outcome.error, p.endpoint);
  p.emit({ type: 'run_end', runId, reason: outcome.reason, steps: mapper.steps, ...(error ? { error } : {}) });

  const last = mapper.messages.at(-1) ?? p.history.at(-1);
  // 中断或出错时 CLI 记录到哪一步无法确定，与 HuaYe 的历史可能不一致，下一轮从历史重建
  const resumable = outcome.reason === 'done' || outcome.reason === 'max_steps';
  return {
    runId,
    reason: outcome.reason,
    ...(error ? { error } : {}),
    messages: mapper.messages,
    steps: mapper.steps,
    session: resumable && mapper.sessionId && last ? { ...key, sessionId: mapper.sessionId, lastMessageId: last.id } : null,
  };
}

async function resolveMedia(p: ClaudeCliParams, messages: CanonicalMessage[]): Promise<CanonicalMessage[]> {
  return messages.length && p.resolveMedia ? p.resolveMedia(messages) : messages;
}

async function firstInput(p: ClaudeCliParams, plan: TurnPlan): Promise<WireInputBlock[]> {
  const messages = userContent(await resolveMedia(p, plan.messages));
  if (!plan.transcript) return messages;
  const items = plan.attachments ?? [];
  const holders = items.map(({ block }): CanonicalMessage => ({ id: '', role: 'user', content: [block], createdAt: 0 }));
  const resolved = await resolveMedia(p, holders);
  const history = historyContent(items.map(({ label }, i) => ({ label, block: resolved[i]!.content[0]! })));
  return mergeText([{ type: 'text', text: `${plan.transcript}\n\n` }, ...history, ...messages]);
}

/** 返回 null 表示进程因立即插话被结束，调用方应带着新消息重开 */
async function runOnce(p: ClaudeCliParams, plan: TurnPlan, mapper: CliEventMapper): Promise<Outcome | null> {
  if (p.signal.aborted) return { reason: 'cancelled' };
  await mkdir(cliTmpDir(p.configDir), { recursive: true });
  // 走文件而不是命令行：系统提示词可能超过 Windows 的命令行长度，令牌也不会出现在进程列表里
  const runDir = await mkdtemp(path.join(p.configDir, 'run-'));
  const { postTool, stop } = p;
  const gate = await startGate(
    async (call, signal) => {
      if (!call.subagent) await mapper.whenSeen(call.id, SEEN_TIMEOUT_MS);
      if (signal.aborted) return { allow: false, reason: '运行已结束' };
      return p.gate(call, signal);
    },
    {
      ...(postTool ? { postTool: async (call, signal) => (p.signal.aborted ? null : postTool(call, AbortSignal.any([p.signal, signal]))) } : {}),
      ...(stop
        ? {
            stop: async (signal) => {
              // CLI 被停止时连接要等进程退出才断开，所以运行自己的信号也要看
              const waiting = AbortSignal.any([p.signal, signal]);
              if (waiting.aborted) return null;
              // 检查要看回答的文字，而最后几行输出可能还在管道里
              await mapper.whenAnswered(SEEN_TIMEOUT_MS);
              const message = await stop(waiting, { text: mapper.lastAnswer() });
              if (!message) return null;
              // 正在被插话打断：接下来是用户的新消息，CLI 也不会再看这次的回答
              if (waiting.aborted || mapper.interrupting) return null;
              mapper.append(message);
              return messageText(message);
            },
          }
        : {}),
    },
  );
  try {
    const settingsFile = path.join(runDir, 'settings.json');
    await writeFile(settingsFile, JSON.stringify(buildCliSettings(gate)), { mode: 0o600 });
    let systemPromptFile: string | undefined;
    if (p.appendSystemPrompt?.trim()) {
      systemPromptFile = path.join(runDir, 'system.md');
      await writeFile(systemPromptFile, p.appendSystemPrompt, { mode: 0o600 });
    }
    let mcpConfigFile: string | undefined;
    if (p.mcpServers && Object.keys(p.mcpServers).length) {
      mcpConfigFile = path.join(runDir, 'mcp.json');
      await writeFile(mcpConfigFile, JSON.stringify(buildMcpConfig(p.mcpServers)), { mode: 0o600 });
    }
    const args = buildCliArgs({
      settingsFile,
      ...(mcpConfigFile ? { mcpConfigFile } : {}),
      ...(systemPromptFile ? { systemPromptFile } : {}),
      ...(plan.resume ? { resume: plan.resume } : {}),
      ...(p.maxTurns !== undefined ? { maxTurns: p.maxTurns } : {}),
      ...(p.tools ? { tools: p.tools } : {}),
      ...(p.addDirs?.length ? { addDirs: p.addDirs } : {}),
      ...(p.thinking?.enabled ? { effort: p.thinking.effort ?? 'medium' } : {}),
    });
    const exit = await runProcess(p, args, await firstInput(p, plan), mapper);
    mapper.finish(p.signal.aborted);
    if (exit.steered && !p.signal.aborted) return null;
    return outcomeOf(p, mapper, exit);
  } finally {
    await gate.close();
    await rm(runDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

interface Exit {
  code: number | null;
  stderr: string;
  /** 因立即插话被结束，而不是自己跑完 */
  steered: boolean;
}

function runProcess(p: ClaudeCliParams, args: string[], input: WireInputBlock[], mapper: CliEventMapper): Promise<Exit> {
  return new Promise((resolve) => {
    let stderr = '';
    let settled = false;
    let steered = false;
    let grace: NodeJS.Timeout | undefined;
    const child = spawn(p.command.path, [...(p.command.prefixArgs ?? []), ...args], {
      cwd: p.cwd,
      env: buildCliEnv(p.baseEnv ?? process.env, p.endpoint, p.configDir, p.thinking),
      windowsHide: true,
      // POSIX 上 killProcessTree 按进程组结束，需要独立的组
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    /** CLI 正在处理一条消息；后台子代理运行期间可能是空闲的 */
    let busy = true;
    let inputOpen = true;
    let agents = 0;
    let idle: NodeJS.Timeout | undefined;
    let interrupt: { id: string; acked: boolean; timer: NodeJS.Timeout } | null = null;
    /** 正在取排队消息。它们一旦离开队列就必须落库，所以结束前要等它完成 */
    let delivering: Promise<void> | null = null;

    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      clearTimeout(idle);
      clearTimeout(interrupt?.timer);
      p.signal.removeEventListener('abort', kill);
      // 打断途中进程自己没了：同样带着新消息重开，不当成出错
      if (interrupt && !mapper.result && mapper.sessionId) steered = true;
      void (delivering ?? Promise.resolve()).then(() => resolve({ code, stderr, steered }));
    };
    // 按自己启动的 PID 结束：Claude Desktop 的进程也叫 claude.exe
    function kill() {
      if (settled || grace) return;
      killProcessTree(child);
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        done(null);
      }, KILL_GRACE_MS);
    }

    // 输入一直开着才能打断；CLI 收到输入结束、且没有后台任务后才会退出
    const closeInput = () => {
      inputOpen = false;
      child.stdin.end();
    };
    const send = (content: WireInputBlock[]) => {
      busy = true;
      child.stdin.write(userLine(content));
      const signal = p.interrupter?.begin();
      if (signal?.aborted) requestInterrupt();
      else signal?.addEventListener('abort', requestInterrupt, { once: true });
    };
    const forceSteer = () => {
      if (settled || grace) return;
      steered = true;
      p.onInterrupted?.();
      kill();
    };
    function requestInterrupt() {
      if (settled || grace) return;
      mapper.interrupting = true;
      const id = newId('int');
      interrupt = { id, acked: false, timer: setTimeout(forceSteer, inputOpen ? INTERRUPT_TIMEOUT_MS : EXIT_GRACE_MS) };
      if (inputOpen) child.stdin.write(interruptLine(id));
    }
    const deliver = async () => {
      clearTimeout(interrupt?.timer);
      interrupt = null;
      p.onInterrupted?.();
      p.interrupter?.consume();
      const queued = (await p.takeQueued?.()) ?? [];
      mapper.steer(queued);
      const content = userContent(await resolveMedia(p, queued));
      if (!settled && !grace) send(content.length ? content : [{ type: 'text', text: RESUME_NUDGE }]);
    };
    const track = (ev: CliEvent) => {
      if (ev.type === 'system' && ev.subtype === 'init') {
        busy = true;
        clearTimeout(idle);
      } else if (ev.type === 'system' && ev.subtype === 'background_tasks_changed') {
        agents = ev.tasks?.filter((t) => t.task_type === 'local_agent').length ?? 0;
        clearTimeout(idle);
        // 子代理结束后 CLI 会再开一轮汇报；万一没有，不能让进程一直等输入
        if (!busy && !agents && inputOpen) idle = setTimeout(() => inputOpen && !busy && !interrupt && !delivering && closeInput(), IDLE_CLOSE_MS);
      } else if (ev.type === 'control_response' && interrupt && interrupt.id === ev.response.request_id) {
        if (ev.response.subtype !== 'success') return forceSteer();
        interrupt.acked = true;
      } else if (ev.type === 'result') {
        busy = false;
        // 只为子代理保持输入：后台命令可能永远不结束，那种情况沿用 CLI 自己的等待上限
        if (!interrupt && !agents) closeInput();
      } else return;
      // 打断时若正忙，回执之后还会有一个 result；空闲时只有回执
      if (interrupt?.acked && !busy) {
        delivering = deliver()
          .catch((e: unknown) => {
            stderr = e instanceof Error ? e.message : String(e);
            kill();
          })
          .finally(() => (delivering = null));
      }
    };

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    const onLine = (line: string) => {
      // 已发起终止后的输出丢弃，否则「停止」之后界面还会继续变化
      if (settled || grace) return;
      const ev = parseCliLine(line);
      if (!ev) return;
      mapper.handle(ev);
      if (mapper.authStatus) kill();
      else track(ev);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(onLine);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL);
    });
    child.on('error', (e) => {
      stderr = `无法启动 Claude CLI：${e.message}`;
      done(null);
    });
    child.on('close', (code) => {
      onLine(buffer + decoder.end());
      done(code);
    });
    // 进程可能没读完输入就退出，错误由退出码和 stderr 体现
    child.stdin.on('error', () => undefined);

    if (p.signal.aborted) return kill();
    p.signal.addEventListener('abort', kill, { once: true });
    send(input);
  });
}

function outcomeOf(p: ClaudeCliParams, mapper: CliEventMapper, exit: Exit): Outcome {
  if (p.signal.aborted) return { reason: 'cancelled' };
  if (mapper.authStatus) {
    return { reason: 'error', error: `接口拒绝了请求（HTTP ${mapper.authStatus}），请检查服务商的 API key 和地址。` };
  }
  const r = mapper.result;
  if (!r) {
    const detail = mapper.apiError ?? exit.stderr.trim();
    const error = `Claude CLI 意外退出（退出码 ${exit.code ?? '无'}）${detail ? `：${detail}` : ''}`;
    return { reason: mapper.messages.length ? 'incomplete' : 'error', error };
  }
  if (r.subtype === 'error_max_turns') {
    return { reason: 'max_steps', error: `已达到单轮最大步数（${p.maxTurns ?? mapper.steps}），已暂停。可以发送「继续」让我接着做。` };
  }
  if (r.is_error || r.subtype !== 'success') {
    return { reason: 'error', error: r.errors?.join('\n') || mapper.apiError || r.result || exit.stderr.trim() || r.subtype };
  }
  const stop = mapper.messages.findLast((m) => m.role === 'assistant')?.meta?.stopReason;
  if (stop === 'refusal') return { reason: 'incomplete', error: '回复被模型的内容策略中止。' };
  if (stop === 'max_tokens') return { reason: 'incomplete', error: '回复因长度上限被截断。' };
  return { reason: 'done' };
}

/** 错误信息会显示、落库、进日志；网关有时会把收到的 key 原样写进报错 */
function redact(text: string, endpoint: CliEndpoint): string {
  let out = text;
  for (const s of [endpoint.apiKey, ...Object.values(endpoint.headers ?? {})]) if (s.length >= 8) out = out.replaceAll(s, '***');
  return out;
}
