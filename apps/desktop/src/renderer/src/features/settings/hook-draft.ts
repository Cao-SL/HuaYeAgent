import {
  HOOK_COMMAND_MAX,
  HOOK_TIMEOUT_DEFAULT_SEC,
  HOOK_TIMEOUT_MAX_SEC,
  type HookEvent,
  type HookMatch,
  type HookRule,
  type ProjectRecord,
} from '@huaye/shared';
import { homeProject } from '../../lib/worktree';

// ───────────────────────────── 表单 ─────────────────────────────

export const ALL_PROJECTS = 'all';

export interface HookDraft {
  event: HookEvent;
  match: HookMatch;
  command: string;
  /** ALL_PROJECTS 或项目 id：界面上是同一个下拉框 */
  scope: string;
  /** 输入框里的原文，空的就是用默认值 */
  timeout: string;
}

export function toHookDraft(rule: Partial<HookRule> = {}): HookDraft {
  return {
    event: rule.event ?? 'after_tool',
    match: rule.match ?? 'any',
    command: rule.command ?? '',
    scope: rule.projectId ?? ALL_PROJECTS,
    timeout: String(rule.timeoutSec ?? HOOK_TIMEOUT_DEFAULT_SEC),
  };
}

/** 不合要求时返回 null */
function parseTimeout(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return HOOK_TIMEOUT_DEFAULT_SEC;
  if (!/^\d+$/.test(trimmed)) return null;
  const sec = Number(trimmed);
  return sec >= 1 && sec <= HOOK_TIMEOUT_MAX_SEC ? sec : null;
}

export interface HookDraftErrors {
  command?: { kind: 'required' } | { kind: 'over'; over: number };
  timeout?: true;
}

export function checkHookDraft(d: HookDraft): HookDraftErrors {
  const length = d.command.trim().length;
  return {
    ...(length === 0 ? { command: { kind: 'required' } } : length > HOOK_COMMAND_MAX ? { command: { kind: 'over', over: length - HOOK_COMMAND_MAX } } : {}),
    ...(parseTimeout(d.timeout) === null ? { timeout: true } : {}),
  };
}

/** 只用于通过了 checkHookDraft 的草稿 */
export function toHookRule(d: HookDraft, base: Pick<HookRule, 'id' | 'enabled'>): HookRule {
  const timeoutSec = parseTimeout(d.timeout) ?? HOOK_TIMEOUT_DEFAULT_SEC;
  return {
    id: base.id,
    enabled: base.enabled,
    event: d.event,
    // 一轮结束时没有范围可选，不把切换时机之前选的留在里面
    match: d.event === 'turn_end' ? 'any' : d.match,
    command: d.command.trim(),
    ...(d.scope === ALL_PROJECTS ? {} : { projectId: d.scope }),
    ...(timeoutSec === HOOK_TIMEOUT_DEFAULT_SEC ? {} : { timeoutSec }),
  };
}

export function sameHookDraft(a: HookDraft, b: HookDraft): boolean {
  return (
    a.event === b.event &&
    (a.event === 'turn_end' || a.match === b.match) &&
    a.command.trim() === b.command.trim() &&
    a.scope === b.scope &&
    // 填错的内容也算改过，不能当成没动
    (a.timeout.trim() === b.timeout.trim() || (parseTimeout(a.timeout) !== null && parseTimeout(a.timeout) === parseTimeout(b.timeout)))
  );
}

// ───────────────────────────── 列表 ─────────────────────────────

const NAME_MAX = 40;

/** 按钮名称和提示里用来称呼一条钩子：命令的第一行，太长就截断 */
export function hookName(command: string): string {
  const line = command.trim().split('\n')[0]!.trim();
  return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX)}…` : line;
}

export type HookScope = { kind: 'all' } | { kind: 'project'; name: string } | { kind: 'removed' };

export function hookScope(projectId: string | undefined, projects: readonly ProjectRecord[]): HookScope {
  if (projectId === undefined) return { kind: 'all' };
  const project = homeProject(
    projects,
    projects.find((p) => p.id === projectId),
  );
  return project ? { kind: 'project', name: project.name } : { kind: 'removed' };
}

/** 撤销删除：放回原来的位置，因为同一时机的钩子按顺序运行 */
export function restoreHook(rules: readonly HookRule[], rule: HookRule, index: number): HookRule[] {
  return rules.some((r) => r.id === rule.id) ? [...rules] : rules.toSpliced(index, 0, rule);
}

// ───────────────────────────── 例子 ─────────────────────────────

export type HookExampleId = 'format' | 'test' | 'push';

export interface HookExample {
  id: HookExampleId;
  draft: HookDraft;
}

/**
 * 空列表里的例子。两种 shell 的写法不通用，按本机实际用的给，填进去就能运行。
 *
 * @param pushMessage 拦下推送时告诉 AI 的话，不能含引号
 */
export function hookExamples(powershell: boolean, pushMessage: string): HookExample[] {
  return [
    {
      id: 'format',
      draft: toHookDraft({
        event: 'after_tool',
        match: 'write',
        // 不认识的文件 prettier 也用退出码 2，不加 --ignore-unknown 会被当成有意见交给 AI
        command: `npx prettier --write --ignore-unknown "${powershell ? '$env:HUAYE_FILE' : '$HUAYE_FILE'}"`,
      }),
    },
    {
      id: 'test',
      draft: toHookDraft({
        event: 'turn_end',
        // 测试不通过时的退出码是 1，那只算钩子出错；要让 AI 接着修，得转成 2
        command: powershell ? 'npm test; if ($LASTEXITCODE -ne 0) { exit 2 }' : 'npm test || exit 2',
        timeoutSec: 300,
      }),
    },
    {
      id: 'push',
      draft: toHookDraft({
        event: 'before_tool',
        match: 'execute',
        command: powershell
          ? `if ($env:HUAYE_COMMAND -like '*git push*') { '${pushMessage}'; exit 2 }`
          : `case "$HUAYE_COMMAND" in *"git push"*) echo "${pushMessage}"; exit 2;; esac`,
      }),
    },
  ];
}
