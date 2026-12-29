import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { killProcessTree } from '@huaye/sandbox';
import { newId, type AgentEvent, type CanonicalMessage, type RunEndReason, type ToolResultBlock } from '@huaye/shared';
import { CliEventMapper } from './event-mapper';
import { startGate, type GateHandler } from './gate';
import { buildCliArgs, buildCliEnv, buildCliSettings, buildMcpConfig, cliTmpDir, type CliEndpoint, type CliMcpServer } from './launch';
import type { CliCommand } from './locate';
import { parseCliLine } from './protocol';
import { planTurn, type CliSessionState, type TurnPlan } from './session';

export interface ClaudeCliParams {
  runId?: string;
  conversationId: string;
  command: CliCommand;
  endpoint: CliEndpoint;
  providerId: string;
  cwd: string;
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
  signal: AbortSignal;
  /** 每次工具调用前调用；抛错视为拒绝 */
  gate: GateHandler;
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
      ...(p.decorateResult ? { decorateResult: p.decorateResult } : {}),
    });

  let mapper = newMapper();
  let outcome: Outcome;
  try {
    const plan = planTurn(p.history, key, p.session);
    outcome = await runOnce(p, plan, mapper);
    // 会话文件被清理或换了机器：退回带历史新开，用户不该看到这个错误
    if (plan.resume && outcome.reason === 'error' && !mapper.messages.length && SESSION_MISSING.test(outcome.error ?? '')) {
      mapper = newMapper();
      outcome = await runOnce(p, planTurn(p.history, key, null), mapper);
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

async function runOnce(p: ClaudeCliParams, plan: TurnPlan, mapper: CliEventMapper): Promise<Outcome> {
  if (p.signal.aborted) return { reason: 'cancelled' };
  await mkdir(cliTmpDir(p.configDir), { recursive: true });
  // 走文件而不是命令行：系统提示词可能超过 Windows 的命令行长度，令牌也不会出现在进程列表里
  const runDir = await mkdtemp(path.join(p.configDir, 'run-'));
  const gate = await startGate(async (call, signal) => {
    if (!call.subagent) await mapper.whenSeen(call.id, SEEN_TIMEOUT_MS);
    if (signal.aborted) return { allow: false, reason: '运行已结束' };
    return p.gate(call, signal);
  });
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
    });
    const exit = await runProcess(p, args, plan.prompt, mapper);
    mapper.finish(p.signal.aborted);
    return outcomeOf(p, mapper, exit);
  } finally {
    await gate.close();
    await rm(runDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

interface Exit {
  code: number | null;
  stderr: string;
}

function runProcess(p: ClaudeCliParams, args: string[], prompt: string, mapper: CliEventMapper): Promise<Exit> {
  return new Promise((resolve) => {
    let stderr = '';
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    const child = spawn(p.command.path, [...(p.command.prefixArgs ?? []), ...args], {
      cwd: p.cwd,
      env: buildCliEnv(p.baseEnv ?? process.env, p.endpoint, p.configDir),
      windowsHide: true,
      // POSIX 上 killProcessTree 按进程组结束，需要独立的组
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      p.signal.removeEventListener('abort', kill);
      resolve({ code, stderr });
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

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    const onLine = (line: string) => {
      // 已发起终止后的输出丢弃，否则「停止」之后界面还会继续变化
      if (settled || grace) return;
      const ev = parseCliLine(line);
      if (!ev) return;
      mapper.handle(ev);
      if (mapper.authStatus) kill();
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
    child.stdin.end(prompt);

    if (p.signal.aborted) kill();
    else p.signal.addEventListener('abort', kill, { once: true });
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
