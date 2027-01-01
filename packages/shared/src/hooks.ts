/** 钩子：在工具调用前后、一轮结束时运行用户在设置里写的命令 */

import type { ToolKind } from './permissions';

export type HookEvent = 'before_tool' | 'after_tool' | 'turn_end';
export const HOOK_EVENTS: readonly HookEvent[] = ['before_tool', 'after_tool', 'turn_end'];

/** 工具类的钩子对哪些调用生效 */
export type HookMatch = 'any' | 'write' | 'execute';
export const HOOK_MATCHES: readonly HookMatch[] = ['any', 'write', 'execute'];

export const HOOK_TIMEOUT_DEFAULT_SEC = 60;
export const HOOK_TIMEOUT_MAX_SEC = 600;
export const HOOK_MAX_RULES = 50;
export const HOOK_COMMAND_MAX = 2000;
/** 一轮里「一轮结束时」的钩子最多让 AI 接着做几次：钩子一直不通过时不能没完没了地跑下去 */
export const HOOK_MAX_CONTINUES = 3;
/** 交给 AI 的钩子输出最长这么多字，超出留头尾 */
export const HOOK_OUTPUT_MAX = 4000;
/** 环境变量每个值的上限：Windows 整个环境块只有 32767 字 */
export const HOOK_ENV_VALUE_MAX = 8000;

/** 命令的退出码是这个值时表示「有意见」：调用前 = 拦下，调用后和一轮结束时 = 把输出交给 AI */
export const HOOK_EXIT_OBJECT = 2;

export interface HookRule {
  id: string;
  enabled: boolean;
  event: HookEvent;
  /** 只对工具类的钩子有意义；turn_end 的钩子不看它 */
  match: HookMatch;
  /** 原样交给 shell 运行；应用不往里拼任何内容，调用的信息只通过环境变量给 */
  command: string;
  /** 不填 = 全部项目 */
  projectId?: string;
  /** 不填用 HOOK_TIMEOUT_DEFAULT_SEC */
  timeoutSec?: number;
}

/**
 * 一条工具类的钩子是否管这次调用。
 * any 不含应用内部的工具（提问、清单、章节等）：它们不碰项目，给它们跑钩子只是噪音
 */
export function hookMatches(match: HookMatch, kind: ToolKind): boolean {
  if (kind === 'meta') return false;
  return match === 'any' || match === kind;
}

/** 这条钩子在这个项目的会话里是否生效 */
export function hookApplies(rule: HookRule, projectId: string | undefined): boolean {
  if (!rule.enabled || !projectId || !rule.command.trim()) return false;
  return rule.projectId === undefined || rule.projectId === projectId;
}

/**
 * 钩子运行后值得让用户知道的结果；顺利通过的不算。
 * - blocked：调用前的钩子拦下了这次调用
 * - feedback：钩子的输出交给了 AI
 * - failed：钩子自己出错（其他退出码、超时、起不来），不影响 AI
 * - capped：一轮结束时的钩子已经让 AI 接着做了 HOOK_MAX_CONTINUES 次，这次不再运行
 */
export type HookOutcome = 'blocked' | 'feedback' | 'failed' | 'capped';

export interface HookNote {
  event: HookEvent;
  command: string;
  outcome: HookOutcome;
  /** 钩子的输出，或出错的说明；可以为空 */
  detail: string;
}

/** 输出太长时留头尾：报错信息常在最后，命令和上下文在开头 */
export function clipHookOutput(text: string, max: number = HOOK_OUTPUT_MAX): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${t.slice(0, head)}\n…（中间省略 ${t.length - max} 字）…\n${t.slice(t.length - tail)}`;
}
