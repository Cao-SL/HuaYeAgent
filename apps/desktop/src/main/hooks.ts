import { hookTurnEndMessage, type BeforeEnd, type HookCall, type ToolHooks } from '@huaye/agent-core';
import {
  clipHookOutput,
  HOOK_ENV_VALUE_MAX,
  HOOK_EXIT_OBJECT,
  HOOK_MAX_CONTINUES,
  HOOK_OUTPUT_MAX,
  HOOK_TIMEOUT_DEFAULT_SEC,
  hookApplies,
  hookMatches,
  type ActionDescriptor,
  type AgentEvent,
  type HookEvent,
  type HookOutcome,
  type HookRule,
  type SandboxExecutor,
} from '@huaye/shared';
import { mt } from './i18n';

export interface RunHooksOptions {
  rules: readonly HookRule[];
  /** 会话所属的项目；独立副本给父项目的 ID，对用户来说它们是同一个项目 */
  projectId: string | undefined;
  /** 会话的工作目录（独立副本的会话就是副本目录） */
  cwd: string;
  conversationId: string;
  runId: string;
  /** 与 shell 工具同一个执行器，用的 shell 和环境变量才一致 */
  exec: SandboxExecutor;
  /** 执行器用的是不是 PowerShell（本机执行、没装 Git Bash 的 Windows）。见 withExitCode */
  powershell?: boolean;
  emit(e: AgentEvent): void;
}

export interface RunHooks {
  tool?: ToolHooks;
  /** 不看回答的文字，所以比 BeforeEnd 少一个参数 */
  beforeEnd?: (signal: AbortSignal) => ReturnType<BeforeEnd>;
}

/** 与 shell 工具的上限相同；超出后只剩开头，所以要比交给 AI 的长度宽裕得多 */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
/** 多条钩子都有意见时，各段前面带的命令最长这么多字：只是让 AI 分得清是哪一条 */
const COMMAND_LABEL_MAX = 200;

type HookResult =
  | { kind: 'pass' }
  | { kind: 'object'; output: string }
  | { kind: 'failed'; detail: string }
  /** 运行被停止或插话打断，不算钩子出错 */
  | { kind: 'aborted' };

interface Objection {
  command: string;
  output: string;
}

// 值里有 NUL 时进程起不来，那条钩子就等于没跑；命令是模型写的，不能让它这样绕过去
const envValue = (v: string): string => v.replaceAll('\0', '').slice(0, HOOK_ENV_VALUE_MAX);

/** 整行取舍：从中间截断会变成一个不存在的路径，拿它去删改就可能动到别的文件 */
function fileList(paths: readonly string[]): string {
  let out = '';
  for (const p of paths) {
    const next = out ? `${out}\n${p}` : p;
    if (next.length > HOOK_ENV_VALUE_MAX) break;
    out = next;
  }
  return out;
}

function toolEnv(a: ActionDescriptor): Record<string, string> {
  // 命令类的 paths 是它的工作目录，不是涉及的文件
  const files = a.kind === 'execute' ? '' : fileList(a.paths ?? []);
  // 没有的也给空值：脚本里引用没定义的变量（set -u）会直接出错
  return { HUAYE_TOOL: a.tool, HUAYE_TOOL_KIND: a.kind, HUAYE_FILE: files.split('\n')[0] ?? '', HUAYE_FILES: files, HUAYE_COMMAND: a.command ?? '' };
}

/**
 * PowerShell 用 -Command 运行时，外部程序以 2 退出，PowerShell 自己却以 1 退出：
 * 「有意见」会被当成「钩子出错」，调用前的钩子就拦不住了。在命令后面补一行把退出码带出来。
 * 另起一行而不是用分号：用户的命令可能以注释结尾。用户自己写了 exit 的话走不到这一行
 */
export function withExitCode(command: string): string {
  return `${command}\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`;
}

// eslint-disable-next-line no-control-regex -- 需要匹配 ANSI 转义序列
const clean = (s: string): string => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

/** 多条都有意见时合在一起，每段前面带上命令；总长不随条数增长 */
function joined(list: readonly Objection[]): string {
  if (list.length === 1) return list[0]!.output;
  const max = Math.floor(HOOK_OUTPUT_MAX / list.length);
  return list
    .map(({ command, output }) => {
      const label = command.length > COMMAND_LABEL_MAX ? `${command.slice(0, COMMAND_LABEL_MAX)}…` : command;
      return `$ ${label}\n${clipHookOutput(output, max) || '（没有输出）'}`;
    })
    .join('\n\n');
}

/** 一轮运行里的钩子。每轮新建一个：接着做的次数只在这一轮内计。返回的函数都不会抛 */
export function createRunHooks(o: RunHooksOptions): RunHooks {
  const rules = o.rules.filter((r) => hookApplies(r, o.projectId));
  const at = (event: HookEvent): HookRule[] => rules.filter((r) => r.event === event);
  const before = at('before_tool');
  const after = at('after_tool');
  const turnEnd = at('turn_end');

  const note = (event: HookEvent, command: string, outcome: HookOutcome, detail: string, callId?: string): void =>
    o.emit({ type: 'hook', runId: o.runId, ...(callId ? { callId } : {}), note: { event, command, outcome, detail } });

  async function run(rule: HookRule, extra: Record<string, string>, signal: AbortSignal): Promise<HookResult> {
    if (signal.aborted) return { kind: 'aborted' };
    const vars = { HUAYE_HOOK_EVENT: rule.event, HUAYE_PROJECT_DIR: o.cwd, HUAYE_CONVERSATION_ID: o.conversationId, ...extra };
    const env = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, envValue(v)]));
    const timeoutSec = rule.timeoutSec ?? HOOK_TIMEOUT_DEFAULT_SEC;
    let stdout = '';
    let stderr = '';
    let exit: { code: number | null; signal?: string | null; timedOut?: boolean } = { code: null };
    try {
      for await (const ev of o.exec.run(o.powershell ? withExitCode(rule.command) : rule.command, { cwd: o.cwd, env, timeoutMs: timeoutSec * 1000, network: true, maxOutputBytes: MAX_OUTPUT_BYTES }, signal)) {
        if (ev.type === 'stdout') stdout += ev.data;
        else if (ev.type === 'stderr') stderr += ev.data;
        else exit = ev;
      }
    } catch (e) {
      if (signal.aborted) return { kind: 'aborted' };
      return { kind: 'failed', detail: mt('hook.launchFailed', { reason: e instanceof Error ? e.message : String(e) }) };
    }
    if (signal.aborted) return { kind: 'aborted' };
    const output = clipHookOutput(clean(stderr)) || clipHookOutput(clean(stdout));
    if (exit.code === 0) return { kind: 'pass' };
    if (exit.code === HOOK_EXIT_OBJECT) return { kind: 'object', output };
    const why = exit.timedOut
      ? mt('hook.timeout', { seconds: timeoutSec })
      : exit.code === null
        ? mt('hook.killed', { signal: exit.signal ?? '?' })
        : mt('hook.exitCode', { code: exit.code });
    return { kind: 'failed', detail: output ? `${why}\n${output}` : why };
  }

  /** 逐条运行；first 为 true 时第一条有意见的之后不再运行。被打断时返回 null */
  async function runAll(list: readonly HookRule[], env: Record<string, string>, signal: AbortSignal, o2: { callId?: string; first?: boolean } = {}): Promise<Objection[] | null> {
    const objections: Objection[] = [];
    for (const rule of list) {
      const r = await run(rule, env, signal);
      if (r.kind === 'aborted') return null;
      if (r.kind === 'failed') note(rule.event, rule.command, 'failed', r.detail, o2.callId);
      if (r.kind !== 'object') continue;
      objections.push({ command: rule.command, output: r.output });
      if (o2.first) break;
    }
    // 全部跑完才发：中途被打断的话，这些意见不会交给 AI，不能让用户以为交了
    for (const x of objections) note(list[0]!.event, x.command, o2.first ? 'blocked' : 'feedback', x.output, o2.callId);
    return objections;
  }

  const forCall = async (list: readonly HookRule[], { callId, action }: HookCall, signal: AbortSignal, first: boolean): Promise<string | undefined> => {
    const matched = list.filter((r) => hookMatches(r.match, action.kind));
    const objections = matched.length ? await runAll(matched, toolEnv(action), signal, { callId, first }) : null;
    return objections?.length ? joined(objections) : undefined;
  };

  const tool: ToolHooks = {
    async beforeTool(call, signal) {
      const block = await forCall(before, call, signal, true);
      return block === undefined ? {} : { block };
    },
    async afterTool(call, signal) {
      const feedback = await forCall(after, call, signal, false);
      return feedback === undefined ? {} : { feedback };
    },
  };

  let continues = 0;
  let capped = false;
  /** 最近一次没通过的命令；达到上限时告诉用户是哪一条 */
  let lastObjected = '';
  const beforeEnd = async (signal: AbortSignal): ReturnType<BeforeEnd> => {
    if (continues >= HOOK_MAX_CONTINUES) {
      if (!capped) note('turn_end', lastObjected, 'capped', '');
      capped = true;
      return null;
    }
    const objections = await runAll(turnEnd, {}, signal);
    if (!objections?.length) return null;
    continues++;
    lastObjected = objections[0]!.command;
    return hookTurnEndMessage(lastObjected, joined(objections));
  };

  return {
    ...(before.length || after.length ? { tool } : {}),
    ...(turnEnd.length ? { beforeEnd } : {}),
  };
}

/**
 * 子代理的调用不在界面上显示，有的服务商还每次请求都从头编号，会和主代理的调用撞号：
 * 去掉调用 ID，免得提示挂到主代理的某次调用上
 */
export function subagentHooks(hooks: ToolHooks): ToolHooks {
  return {
    beforeTool: (call, signal) => hooks.beforeTool({ ...call, callId: '' }, signal),
    afterTool: (call, signal) => hooks.afterTool({ ...call, callId: '' }, signal),
  };
}
