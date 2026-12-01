import type {
  ActionDescriptor,
  Decision,
  PermissionChecker,
  PermissionContext,
  PermissionMode,
  PermissionRule,
  Verdict,
} from '@huaye/shared';
import { checkCommandBlacklist, checkPathBlacklist, type BlacklistEnv } from './blacklist';
import { classifyCommand, nestedScript, stripWrappers } from './command-analysis';
import { createPathEnv, expandCommandPath, isWithin, type PathEnv } from './path-utils';
import {
  matchHostPattern,
  matchPathPattern,
  matchRule,
  matchShellPattern,
  matchToolName,
  parseRule,
  type ParsedRule,
} from './rules';
import { parseShell, type ShellSegment } from './shell-parse';

export interface PermissionCheckerOptions {
  /** 默认 process.platform；测试时可模拟其他平台 */
  platform?: NodeJS.Platform;
  /** 默认 os.homedir() */
  homeDir?: string;
  /** 额外的敏感路径（绝对路径），与内置黑名单同等对待 */
  extraSensitivePaths?: string[];
}

const MODE_LABEL: Record<PermissionMode, string> = {
  plan: '只读模式',
  ask: '请求模式',
  auto: '自动模式',
  full: '完全模式',
};

const SEVERITY: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };

function decide(verdict: Verdict, reason: string, ruleId?: string): Decision {
  return ruleId ? { verdict, reason, ruleId } : { verdict, reason };
}

/** 取最严格的结论；同级时保留第一个（原因更贴近首个问题）。 */
function strictest(decisions: Decision[], fallback: Decision): Decision {
  let best: Decision | null = null;
  for (const d of decisions) {
    if (!best || SEVERITY[d.verdict] > SEVERITY[best.verdict]) best = d;
  }
  if (!best) return fallback;
  if (best.verdict === 'allow') {
    // 全部允许：若都由规则放行则带上第一条规则 ID
    const byRule = decisions.find((d) => d.ruleId);
    return decisions.every((d) => d.ruleId) && byRule ? byRule : (decisions.find((d) => !d.ruleId) ?? best);
  }
  return best;
}

interface CompiledRule {
  rule: PermissionRule;
  parsed: ParsedRule;
}

interface EvalContext {
  ctx: PermissionContext;
  env: PathEnv;
  bl: BlacklistEnv;
  allow: CompiledRule[];
  deny: CompiledRule[];
  label: string;
}

function writableRoots(ctx: PermissionContext): string[] {
  return [...(ctx.projectRoot ? [ctx.projectRoot] : []), ...(ctx.extraWritableRoots ?? [])];
}

function shorten(cmd: string, max = 60): string {
  const s = cmd.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// ------------------------------------------------------------ 路径

function evaluatePath(e: EvalContext, access: 'read' | 'write', absPath: string): Decision {
  const { ctx, env, label } = e;
  for (const r of e.allow) {
    if (r.parsed.type === access && matchPathPattern(r.parsed.pattern, absPath, ctx.projectRoot, env)) {
      if (ctx.mode === 'plan' && access === 'write') break; // 只读模式不允许规则放行写入
      return decide('allow', `命中允许规则 ${r.rule.pattern}`, r.rule.id);
    }
  }
  const roots = writableRoots(ctx);
  const inWorkspace = roots.some((r) => isWithin(env, absPath, r));
  if (access === 'read') {
    if (ctx.mode === 'ask' && !inWorkspace) return decide('ask', `${label}：读取工作区外的文件需要确认`);
    return decide('allow', `${label}：读取文件自动允许`);
  }
  switch (ctx.mode) {
    case 'plan':
      return decide('deny', `${label}：禁止修改文件`);
    case 'ask':
      return decide('ask', `${label}：修改文件前需要确认`);
    case 'auto':
      if (!ctx.projectRoot) return decide('ask', `${label}：未打开项目，修改文件需要确认`);
      return inWorkspace
        ? decide('allow', `${label}：工作区内文件修改自动允许`)
        : decide('ask', `${label}：修改工作区外的文件需要确认`);
    case 'full':
      return decide('allow', `${label}：文件修改自动允许`);
  }
}

// ------------------------------------------------------------ 命令

interface SegmentItem {
  seg: ShellSegment;
  /** 来自 $(...) / 反引号 / 嵌套 shell 的内层命令 */
  nested: boolean;
}

/** 展开全部会被执行的子命令：顶层、命令替换内部、`bash -c` 内层脚本。 */
function collectSegments(command: string, depth = 0, nested = false, unsafe: Set<string> = new Set()): { items: SegmentItem[]; unsafe: Set<string> } {
  const parsed = parseShell(command);
  parsed.unsafe.forEach((u) => unsafe.add(u));
  const items: SegmentItem[] = [];
  for (const seg of parsed.segments) {
    items.push({ seg, nested });
    if (depth >= 4) {
      unsafe.add('命令嵌套过深');
      continue;
    }
    for (const sub of seg.substitutions) items.push(...collectSegments(sub, depth + 1, true, unsafe).items);
    const inner = nestedScript(stripWrappers(seg.argv).argv);
    if (inner) {
      unsafe.add('包含嵌套 shell 脚本');
      items.push(...collectSegments(inner, depth + 1, true, unsafe).items);
    }
  }
  return { items, unsafe };
}

const NULL_DEVICES = /^(\/dev\/(null|stdout|stderr|tty)|nul|NUL|\$null)$/i;

function evaluateSegment(e: EvalContext, seg: ShellSegment): Decision {
  const { ctx, label } = e;
  const results: Decision[] = [];
  const text = shorten(seg.raw);

  let byRule: Decision | null = null;
  if (ctx.mode !== 'plan') {
    for (const r of e.allow) {
      if (r.parsed.type === 'shell' && matchShellPattern(r.parsed.pattern, seg.raw)) {
        byRule = decide('allow', `命中允许规则 ${r.rule.pattern}`, r.rule.id);
        break;
      }
    }
  }

  if (byRule) {
    results.push(byRule);
  } else if (seg.argv.length > 0) {
    const cls = classifyCommand(seg.argv);
    switch (ctx.mode) {
      case 'full':
        results.push(decide('allow', `${label}：命令自动执行`));
        break;
      case 'plan':
        results.push(
          cls === 'readonly'
            ? ctx.projectRoot
              ? decide('allow', `${label}：只读命令允许执行`)
              : decide('ask', `${label}：未打开项目，执行命令需要确认`)
            : decide('deny', `${label}：禁止执行非只读命令「${text}」`),
        );
        break;
      case 'ask':
        results.push(decide('ask', `${label}：执行命令前需要确认`));
        break;
      case 'auto':
        if (cls === 'other') results.push(decide('ask', `${label}：命令「${text}」不在自动允许清单中，需要确认`));
        else if (!ctx.projectRoot) results.push(decide('ask', `${label}：未打开项目，执行命令需要确认`));
        else results.push(decide('allow', `${label}：${cls === 'readonly' ? '只读命令' : '安全开发命令'}自动允许`));
        break;
    }
  }

  for (const rd of seg.redirects) {
    const isRead = rd.op.startsWith('<') && rd.op !== '<>';
    if (!isRead && NULL_DEVICES.test(rd.target)) continue;
    if (rd.dynamic) {
      if (ctx.mode !== 'full') results.push(decide(ctx.mode === 'plan' && !isRead ? 'deny' : 'ask', `${label}：重定向目标无法静态确定，需要确认`));
      continue;
    }
    const abs = expandCommandPath(e.env, rd.target, ctx.projectRoot);
    const d = evaluatePath(e, isRead ? 'read' : 'write', abs);
    results.push(d.verdict === 'allow' ? d : { ...d, reason: `${d.reason}（重定向到 ${rd.target}）` });
  }
  return strictest(results, decide('allow', `${label}：空命令`));
}

function evaluateCommand(e: EvalContext, command: string): Decision {
  const { ctx, label } = e;
  if (!command.trim()) return decide('ask', '命令为空，无法判定');
  const { items, unsafe } = collectSegments(command);
  if (items.length === 0) return decide('ask', '无法解析命令，需要确认');
  const decisions = items.filter((i) => !i.nested || i.seg.argv.length > 0).map((i) => evaluateSegment(e, i.seg));
  if (unsafe.size > 0 && ctx.mode !== 'full') {
    decisions.push(decide('ask', `${label}：命令${[...unsafe].join('、')}，无法安全判定，需要确认`));
  }
  return strictest(decisions, decide('ask', '无法解析命令，需要确认'));
}

// ------------------------------------------------------------ 主流程

function denyRuleHit(e: EvalContext, action: ActionDescriptor): Decision | null {
  for (const r of e.deny) {
    if (matchRule(r.parsed, action, e.ctx, { mode: 'any', pathEnv: e.env })) {
      return decide('deny', `命中拒绝规则 ${r.rule.pattern}`, r.rule.id);
    }
    // 嵌套 / 替换命令里的子命令同样受 deny 规则约束
    if (r.parsed.type === 'shell' && action.command) {
      const hit = collectSegments(action.command).items.some((i) => matchShellPattern(r.parsed.pattern, i.seg.raw));
      if (hit) return decide('deny', `命中拒绝规则 ${r.rule.pattern}`, r.rule.id);
    }
  }
  return null;
}

function blacklistHit(e: EvalContext, action: ActionDescriptor): Decision | null {
  const access = action.kind === 'write' ? 'write' : 'read';
  for (const p of action.paths ?? []) {
    const r = checkPathBlacklist(p, access, e.bl);
    if (r) return decide('deny', r);
  }
  if (action.command) {
    const r = checkCommandBlacklist(action.command, e.bl);
    if (r) return decide('deny', r);
  }
  return null;
}

function modeDefault(e: EvalContext, action: ActionDescriptor): Decision {
  const { ctx, label } = e;
  const m = ctx.mode;
  switch (action.kind) {
    case 'meta':
      return decide('allow', '元操作无需确认');
    case 'read':
      if (action.paths?.length) return strictest(action.paths.map((p) => evaluatePath(e, 'read', p)), decide('allow', ''));
      return decide('allow', `${label}：读取操作自动允许`);
    case 'write':
      if (action.paths?.length) return strictest(action.paths.map((p) => evaluatePath(e, 'write', p)), decide('allow', ''));
      if (m === 'plan') return decide('deny', `${label}：禁止修改文件`);
      if (m === 'full') return decide('allow', `${label}：文件修改自动允许`);
      return decide('ask', `${label}：无法确定写入位置，需要确认`);
    case 'execute':
      if (action.command !== undefined) return evaluateCommand(e, action.command);
      if (m === 'plan') return decide('deny', `${label}：禁止执行命令`);
      if (m === 'full') return decide('allow', `${label}：命令自动执行`);
      return decide('ask', `${label}：执行操作需要确认`);
    case 'network': {
      if (m === 'plan') return decide('deny', `${label}：禁止访问网络`);
      if (m === 'full') return decide('allow', `${label}：网络访问自动允许`);
      const hosts = action.hosts ?? [];
      const rules = e.allow.filter((r) => r.parsed.type === 'network');
      if (hosts.length > 0) {
        const hits = hosts.map((h) => rules.find((r) => matchHostPattern(r.parsed.pattern, h)));
        if (hits.every(Boolean)) return decide('allow', `命中允许规则 ${hits[0]!.rule.pattern}`, hits[0]!.rule.id);
      }
      return decide('ask', `${label}：访问网络${hosts.some(Boolean) ? `（${hosts.filter(Boolean).join('、')}）` : ''}需要确认`);
    }
    case 'generate':
      if (m === 'plan' || m === 'ask') return decide('ask', `${label}：生成内容需要确认`);
      return decide('allow', `${label}：生成内容自动允许`);
  }
}

export function createPermissionChecker(opts: PermissionCheckerOptions = {}): PermissionChecker {
  const env = createPathEnv(opts);
  const cache = new Map<string, ParsedRule | null>();
  const parse = (p: string) => {
    if (!cache.has(p)) cache.set(p, parseRule(p));
    return cache.get(p) ?? null;
  };

  return {
    check(action: ActionDescriptor, ctx: PermissionContext): Decision {
      const compiled: CompiledRule[] = [];
      for (const rule of ctx.rules) {
        const parsed = parse(rule.pattern);
        if (parsed) compiled.push({ rule, parsed });
      }
      const e: EvalContext = {
        ctx,
        env,
        bl: { pathEnv: env, cwd: ctx.projectRoot, writableRoots: writableRoots(ctx), extraSensitivePaths: opts.extraSensitivePaths },
        allow: compiled.filter((c) => c.rule.effect === 'allow'),
        deny: compiled.filter((c) => c.rule.effect === 'deny'),
        label: MODE_LABEL[ctx.mode],
      };

      // 1. 硬性黑名单
      const bl = blacklistHit(e, action);
      if (bl) return bl;
      // 2. 用户 deny 规则
      const denied = denyRuleHit(e, action);
      if (denied) return denied;
      // 3. 按工具名放行的 allow 规则（只读模式下不放行有副作用的操作）
      const sideEffect = action.kind === 'write' || action.kind === 'execute' || action.kind === 'network';
      if (!(ctx.mode === 'plan' && sideEffect)) {
        for (const r of e.allow) {
          if (r.parsed.type === 'tool' && matchToolName(r.parsed.toolPattern ?? '*', action.tool)) {
            if (r.parsed.pattern === '*' || matchRule(r.parsed, action, ctx, { mode: 'all', pathEnv: env })) {
              return decide('allow', `命中允许规则 ${r.rule.pattern}`, r.rule.id);
            }
          }
        }
      }
      // 4. 内容级 allow 规则 + 模式默认表（逐路径 / 逐子命令）
      return modeDefault(e, action);
    },
  };
}
