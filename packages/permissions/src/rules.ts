import picomatch from 'picomatch';
import type { ActionDescriptor, PermissionContext, PermissionRule } from '@huaye/shared';
import { createPathEnv, isWithin, relativeInside, toSlash, type PathEnv, type PathEnvOptions } from './path-utils';
import { parseShell } from './shell-parse';

export type RuleType = 'shell' | 'read' | 'write' | 'network' | 'tool';

export interface ParsedRule {
  type: RuleType;
  /** 规则里写的工具前缀原文，如 `Shell`、`Edit`、`mcp__github__create_issue` */
  prefix: string;
  /** 括号内的模式；没有括号时为 `*` */
  pattern: string;
  /** type=tool 时匹配 ActionDescriptor.tool 的模式 */
  toolPattern?: string;
}

const PREFIX_TYPES: Record<string, RuleType> = {
  shell: 'shell',
  bash: 'shell',
  exec: 'shell',
  read: 'read',
  write: 'write',
  edit: 'write',
  network: 'network',
  fetch: 'network',
};

/**
 * 解析 `Tool(pattern)`。格式非法（括号不配对、空串）时返回 null。
 *  - `Shell(git status*)` / `Bash(...)`：命令前缀 / 通配
 *  - `Read(...)` / `Write(...)` / `Edit(...)`：路径 glob（Edit 是 Write 的别名）
 *  - `Network(*.example.com)`：主机
 *  - `Tool(mcp__github__*)`：按工具名
 *  - 其他 `Name(arg)` 或裸 `Name`：工具名为 Name 的调用
 */
export function parseRule(pattern: string): ParsedRule | null {
  const s = pattern.trim();
  if (!s) return null;
  const m = /^([A-Za-z0-9_.:\-*]+)\s*(?:\(([\s\S]*)\))?$/.exec(s);
  if (!m) return null;
  const prefix = m[1]!;
  const inner = m[2] === undefined ? '*' : m[2].trim();
  const lower = prefix.toLowerCase();
  if (lower === 'tool') return { type: 'tool', prefix, pattern: '*', toolPattern: inner || '*' };
  const type = PREFIX_TYPES[lower];
  if (type) return { type, prefix, pattern: inner || '*' };
  return { type: 'tool', prefix, pattern: inner || '*', toolPattern: prefix };
}

function escapeRegex(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardRegex(pattern: string, star = '[\\s\\S]*'): RegExp {
  return new RegExp(`^${pattern.split('*').map(escapeRegex).join(star)}$`, 'i');
}

export function normalizeCommandText(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** Shell 规则对单个子命令文本的匹配。 */
export function matchShellPattern(pattern: string, segment: string): boolean {
  const p = normalizeCommandText(pattern);
  const text = normalizeCommandText(segment);
  if (p === '*' || p === '') return true;
  // Claude Code 风格的 `npm run test:*`：等于命令本身或其后跟参数
  if (p.endsWith(':*')) {
    const base = p.slice(0, -2);
    return text.toLowerCase() === base.toLowerCase() || text.toLowerCase().startsWith(`${base.toLowerCase()} `);
  }
  return wildcardRegex(p).test(text);
}

export function matchToolName(pattern: string, tool: string): boolean {
  return wildcardRegex(pattern.trim()).test(tool);
}

export function normalizeHost(h: string): string {
  let s = h.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.replace(/[/?#].*$/, '');
  s = s.replace(/^[^@]*@/, '');
  if (s.startsWith('[')) return s.replace(/^\[([^\]]*)\].*$/, '$1');
  return s.replace(/:\d+$/, '');
}

export function matchHostPattern(pattern: string, host: string): boolean {
  const p = normalizeHost(pattern);
  const h = normalizeHost(host);
  if (p === '*' || p === '') return true;
  if (p.startsWith('*.') && !p.slice(2).includes('*')) return h.endsWith(p.slice(1));
  return wildcardRegex(p, '[^.]*').test(h);
}

function hasGlobChars(s: string): boolean {
  return /[*?[\]{}()!]/.test(s);
}

/** 路径规则匹配：相对项目根 / `~/` / 绝对路径三种基准；Windows 下大小写不敏感。 */
export function matchPathPattern(pattern: string, absPath: string, projectRoot: string | null, env: PathEnv): boolean {
  let p = pattern.trim();
  if (p === '*' || p === '**' || p === '') return true;
  if (env.platform === 'win32') p = toSlash(p);
  let base: string | null;
  if (p === '~' || p.startsWith('~/')) {
    base = env.homeDir;
    p = p === '~' ? '**' : p.slice(2);
  } else if (p.startsWith('/') || /^[a-zA-Z]:\//.test(p)) {
    base = null;
  } else {
    if (!projectRoot) return false;
    base = projectRoot;
    if (p.startsWith('./')) p = p.slice(2);
  }
  if (p.endsWith('/')) p += '**';

  let subject: string;
  if (base === null) {
    subject = toSlash(env.api.resolve(absPath));
  } else {
    const rel = relativeInside(env, base, absPath);
    if (rel === null) return false;
    subject = rel === '' ? '.' : rel;
  }

  const opts = { dot: true, nocase: env.caseInsensitive, windows: false };
  if (!hasGlobChars(p)) {
    // 无通配：精确路径或其子路径（目录规则）
    const target = base === null ? p : env.api.join(base, p);
    return isWithin(env, absPath, target);
  }
  const matcher = picomatch(p, { ...opts, basename: base !== null && !p.includes('/') });
  return matcher(subject);
}

export interface MatchRuleOptions extends PathEnvOptions {
  /**
   * 多目标（多个子命令 / 路径 / 主机）时的匹配语义：
   *  - any：任一目标匹配即算（deny 规则默认）
   *  - all：全部目标都匹配才算（allow 规则默认，防止 `npm test && rm -rf src` 被前缀放行）
   */
  mode?: 'any' | 'all';
  /** 复用已创建的路径环境 */
  pathEnv?: PathEnv;
}

function combine(results: boolean[], mode: 'any' | 'all'): boolean {
  if (results.length === 0) return false;
  return mode === 'any' ? results.some(Boolean) : results.every(Boolean);
}

/** 规则是否适用于该动作。rule 可以是 PermissionRule、规则字符串或已解析的规则。 */
export function matchRule(
  rule: PermissionRule | ParsedRule | string,
  action: ActionDescriptor,
  ctx: Pick<PermissionContext, 'projectRoot'>,
  opts: MatchRuleOptions = {},
): boolean {
  let parsed: ParsedRule | null;
  let mode = opts.mode;
  if (typeof rule === 'string') {
    parsed = parseRule(rule);
  } else if ('effect' in rule) {
    parsed = parseRule(rule.pattern);
    mode ??= rule.effect === 'deny' ? 'any' : 'all';
  } else {
    parsed = rule;
  }
  if (!parsed) return false;
  mode ??= 'all';
  const env = opts.pathEnv ?? createPathEnv(opts);

  switch (parsed.type) {
    case 'tool': {
      if (!matchToolName(parsed.toolPattern ?? '*', action.tool)) return false;
      if (parsed.pattern === '*') return true;
      const targets: boolean[] = [];
      if (action.command !== undefined) targets.push(matchShellPattern(parsed.pattern, action.command));
      for (const p of action.paths ?? []) targets.push(matchPathPattern(parsed.pattern, p, ctx.projectRoot, env));
      for (const h of action.hosts ?? []) targets.push(matchHostPattern(parsed.pattern, h));
      return combine(targets, mode);
    }
    case 'shell': {
      if (action.command === undefined) return false;
      const segs = parseShell(action.command).segments.map((s) => s.raw);
      if (mode === 'any' && matchShellPattern(parsed.pattern, action.command)) return true;
      return combine(segs.map((s) => matchShellPattern(parsed.pattern, s)), mode);
    }
    case 'read':
    case 'write': {
      if (action.kind !== parsed.type || !action.paths?.length) return false;
      return combine(action.paths.map((p) => matchPathPattern(parsed.pattern, p, ctx.projectRoot, env)), mode);
    }
    case 'network': {
      if (!action.hosts?.length) return false;
      return combine(action.hosts.map((h) => matchHostPattern(parsed.pattern, h)), mode);
    }
  }
}
