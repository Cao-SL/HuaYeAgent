import {
  actionText,
  lt,
  type ActionDescriptor,
  type ActionTextKey,
  type Decision,
  type LocalizedParam,
  type LocalizedText,
  type PermissionChecker,
  type PermissionContext,
  type PermissionMode,
  type PermissionRule,
  type Verdict,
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
import { parseShell, type ShellSegment, type UnsafeReason } from './shell-parse';

export interface PermissionCheckerOptions {
  /** 默认 process.platform；测试时可模拟其他平台 */
  platform?: NodeJS.Platform;
  /** 默认 os.homedir() */
  homeDir?: string;
  /** 额外的敏感路径（绝对路径），与内置黑名单同等对待 */
  extraSensitivePaths?: string[];
}

const SEVERITY: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };

type Params = Readonly<Record<string, LocalizedParam>>;

/**
 * 原因同时给出中文文本与结构化引用：文本写审计库、反馈给模型，引用给界面按当前语言渲染。
 * 两者出自同一份模板，所以中文界面与存档永远一致。
 */
function decide(verdict: Verdict, ref: LocalizedText, ruleId?: string): Decision {
  const d: Decision = { verdict, reason: actionText(ref), reasonRef: ref };
  return ruleId ? { ...d, ruleId } : d;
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

/** 判断规则时用到的模式 */
type RuleMode = Exclude<PermissionMode, 'smart'>;

/**
 * smart 的规则部分必须和 auto 逐条相同（区别只在「询问」之后由谁来答），所以在入口处换成 auto，
 * 下面的判断都不知道有 smart 这个模式：以后改 auto 的规则时不会漏掉它。原因里的模式名仍用原来的。
 */
const ruleMode = (mode: PermissionMode): RuleMode => (mode === 'smart' ? 'auto' : mode);

interface EvalContext {
  ctx: PermissionContext & { mode: RuleMode };
  env: PathEnv;
  bl: BlacklistEnv;
  allow: CompiledRule[];
  deny: CompiledRule[];
  /** 以当前模式名开头的原因，如「请求模式：…」 */
  say: (key: ActionTextKey, params?: Params) => LocalizedText;
}

function writableRoots(ctx: PermissionContext): string[] {
  return [...(ctx.projectRoot ? [ctx.projectRoot] : []), ...(ctx.extraWritableRoots ?? [])];
}

function shorten(cmd: string, max = 60): string {
  const s = cmd.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const ruleAllow = (r: CompiledRule) => decide('allow', lt('decision.ruleAllow', { pattern: r.rule.pattern }), r.rule.id);
const ruleDeny = (r: CompiledRule) => decide('deny', lt('decision.ruleDeny', { pattern: r.rule.pattern }), r.rule.id);

// ------------------------------------------------------------ 路径

function evaluatePath(e: EvalContext, access: 'read' | 'write', absPath: string): Decision {
  const { ctx, env, say } = e;
  for (const r of e.allow) {
    if (r.parsed.type === access && matchPathPattern(r.parsed.pattern, absPath, ctx.projectRoot, env)) {
      if (ctx.mode === 'plan' && access === 'write') break; // 只读模式不允许规则放行写入
      return ruleAllow(r);
    }
  }
  const roots = writableRoots(ctx);
  const inWorkspace = roots.some((r) => isWithin(env, absPath, r));
  if (access === 'read') {
    if (ctx.mode === 'ask' && !inWorkspace) return decide('ask', say('decision.readOutsideAsk'));
    return decide('allow', say('decision.readAuto'));
  }
  switch (ctx.mode) {
    case 'plan':
      return decide('deny', say('decision.writeDenied'));
    case 'ask':
      return decide('ask', say('decision.writeAsk'));
    case 'auto':
      if (!ctx.projectRoot) return decide('ask', say('decision.writeNoProject'));
      return inWorkspace
        ? decide('allow', say('decision.writeWorkspaceAuto'))
        : decide('ask', say('decision.writeOutsideAsk'));
    case 'full':
      return decide('allow', say('decision.writeAuto'));
  }
}

// ------------------------------------------------------------ 命令

interface SegmentItem {
  seg: ShellSegment;
  /** 来自 $(...) / 反引号 / 嵌套 shell 的内层命令 */
  nested: boolean;
}

/** 展开全部会被执行的子命令：顶层、命令替换内部、`bash -c` 内层脚本。 */
function collectSegments(
  command: string,
  depth = 0,
  nested = false,
  unsafe: Set<UnsafeReason> = new Set(),
): { items: SegmentItem[]; unsafe: Set<UnsafeReason> } {
  const parsed = parseShell(command);
  parsed.unsafe.forEach((u) => unsafe.add(u));
  const items: SegmentItem[] = [];
  for (const seg of parsed.segments) {
    items.push({ seg, nested });
    if (depth >= 4) {
      unsafe.add('nestedTooDeep');
      continue;
    }
    for (const sub of seg.substitutions) items.push(...collectSegments(sub, depth + 1, true, unsafe).items);
    const inner = nestedScript(stripWrappers(seg.argv).argv);
    if (inner) {
      unsafe.add('nestedShell');
      items.push(...collectSegments(inner, depth + 1, true, unsafe).items);
    }
  }
  return { items, unsafe };
}

const NULL_DEVICES = /^(\/dev\/(null|stdout|stderr|tty)|nul|NUL|\$null)$/i;

/** 命令可能所在的目录；null 表示没有项目（按家目录算） */
type Cwds = ReadonlyArray<string | null>;

/**
 * `cd` 到额外的文件夹里：返回它可能到达的目录，不是这种命令则为 null。
 * 在这些文件夹里执行命令只能先 cd 过去，不放行的话，项目里能自动执行的命令到了这里每次都要问。
 */
function entersExtraDir(e: EvalContext, seg: ShellSegment, cwds: Cwds): string[] | null {
  const [name, target, ...rest] = seg.argv;
  if (!target || rest.length || !/^(cd|set-location)$/i.test(name ?? '')) return null;
  // 含变量、通配符或 `cd -` 的目标在执行前不知道是哪里
  if (seg.substitutions.length || /^-|[$`*?%]/.test(target)) return null;
  const dirs = cwds.map((cwd) => expandCommandPath(e.env, target, cwd));
  const extra = e.ctx.extraWritableRoots ?? [];
  return dirs.every((d) => extra.some((r) => isWithin(e.env, d, r))) ? dirs : null;
}

function evaluateSegment(e: EvalContext, seg: ShellSegment, cwds: Cwds): Decision {
  const { ctx, say } = e;
  const results: Decision[] = [];
  const text = shorten(seg.raw);

  let byRule: Decision | null = null;
  if (ctx.mode !== 'plan') {
    for (const r of e.allow) {
      if (r.parsed.type === 'shell' && matchShellPattern(r.parsed.pattern, seg.raw)) {
        byRule = ruleAllow(r);
        break;
      }
    }
  }

  if (byRule) {
    results.push(byRule);
  } else if (seg.argv.length > 0) {
    const cls = entersExtraDir(e, seg, cwds) ? 'readonly' : classifyCommand(seg.argv);
    switch (ctx.mode) {
      case 'full':
        results.push(decide('allow', say('decision.execAuto')));
        break;
      case 'plan':
        results.push(
          cls === 'readonly'
            ? ctx.projectRoot
              ? decide('allow', say('decision.execReadonlyAllowed'))
              : decide('ask', say('decision.execNoProject'))
            : decide('deny', say('decision.execNotReadonlyDenied', { command: text })),
        );
        break;
      case 'ask':
        results.push(decide('ask', say('decision.execAsk')));
        break;
      case 'auto':
        if (cls === 'other') results.push(decide('ask', say('decision.execNotAllowlisted', { command: text })));
        else if (!ctx.projectRoot) results.push(decide('ask', say('decision.execNoProject')));
        else results.push(decide('allow', say(cls === 'readonly' ? 'decision.execReadonlyAuto' : 'decision.execSafeDevAuto')));
        break;
    }
  }

  for (const rd of seg.redirects) {
    const isRead = rd.op.startsWith('<') && rd.op !== '<>';
    if (!isRead && NULL_DEVICES.test(rd.target)) continue;
    if (rd.dynamic) {
      if (ctx.mode !== 'full') results.push(decide(ctx.mode === 'plan' && !isRead ? 'deny' : 'ask', say('decision.redirectDynamic')));
      continue;
    }
    for (const cwd of cwds) {
      const d = evaluatePath(e, isRead ? 'read' : 'write', expandCommandPath(e.env, rd.target, cwd));
      results.push(
        d.verdict === 'allow' ? d : decide(d.verdict, lt('decision.redirectTo', { reason: d.reasonRef ?? d.reason, target: rd.target }), d.ruleId),
      );
    }
  }
  return strictest(results, decide('allow', say('decision.emptySegment')));
}

function evaluateCommand(e: EvalContext, command: string): Decision {
  const { ctx, say } = e;
  if (!command.trim()) return decide('ask', lt('decision.commandEmpty'));
  const { items, unsafe } = collectSegments(command);
  if (items.length === 0) return decide('ask', lt('decision.commandUnparsable'));
  const decisions: Decision[] = [];
  // cd 可能失败，也可能只在子 shell 里生效，所以之后的相对路径按到过的每个目录各判断一次，取最严的
  let cwds: Cwds = [ctx.projectRoot];
  for (const i of items) {
    if (i.nested && i.seg.argv.length === 0) continue;
    decisions.push(evaluateSegment(e, i.seg, cwds));
    const entered = entersExtraDir(e, i.seg, cwds);
    if (entered) cwds = [...new Set([...cwds, ...entered])];
  }
  if (unsafe.size > 0 && ctx.mode !== 'full') {
    const issues = [...unsafe].map((u) => lt(`decision.unsafe.${u}`));
    decisions.push(decide('ask', say('decision.execUnsafe', { issues })));
  }
  return strictest(decisions, decide('ask', lt('decision.commandUnparsable')));
}

// ------------------------------------------------------------ 主流程

function denyRuleHit(e: EvalContext, action: ActionDescriptor): Decision | null {
  for (const r of e.deny) {
    if (matchRule(r.parsed, action, e.ctx, { mode: 'any', pathEnv: e.env })) {
      return ruleDeny(r);
    }
    // 嵌套 / 替换命令里的子命令同样受 deny 规则约束
    if (r.parsed.type === 'shell' && action.command) {
      const hit = collectSegments(action.command).items.some((i) => matchShellPattern(r.parsed.pattern, i.seg.raw));
      if (hit) return ruleDeny(r);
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
  const { ctx, say } = e;
  const m = ctx.mode;
  // paths 非空时 strictest 必有结果，兜底值不会被用到
  const unreachable = decide('allow', say('decision.readOpAuto'));
  switch (action.kind) {
    case 'meta':
      return decide('allow', lt('decision.meta'));
    case 'read':
      if (action.paths?.length) return strictest(action.paths.map((p) => evaluatePath(e, 'read', p)), unreachable);
      return decide('allow', say('decision.readOpAuto'));
    case 'write':
      if (action.paths?.length) return strictest(action.paths.map((p) => evaluatePath(e, 'write', p)), unreachable);
      if (m === 'plan') return decide('deny', say('decision.writeDenied'));
      if (m === 'full') return decide('allow', say('decision.writeAuto'));
      return decide('ask', say('decision.writeUnknownAsk'));
    case 'execute':
      if (action.command !== undefined) return evaluateCommand(e, action.command);
      if (m === 'plan') return decide('deny', say('decision.execDenied'));
      if (m === 'full') return decide('allow', say('decision.execAuto'));
      return decide('ask', say('decision.execOpAsk'));
    case 'network': {
      if (m === 'plan') return decide('deny', say('decision.networkDenied'));
      if (m === 'full') return decide('allow', say('decision.networkAuto'));
      const hosts = action.hosts ?? [];
      const rules = e.allow.filter((r) => r.parsed.type === 'network');
      if (hosts.length > 0) {
        const hits = hosts.map((h) => rules.find((r) => matchHostPattern(r.parsed.pattern, h)));
        if (hits.every(Boolean)) return ruleAllow(hits[0]!);
      }
      const named = hosts.filter(Boolean);
      return decide('ask', named.length > 0 ? say('decision.networkHostsAsk', { hosts: named }) : say('decision.networkAsk'));
    }
    case 'generate':
      if (m === 'plan' || m === 'ask') return decide('ask', say('decision.generateAsk'));
      return decide('allow', say('decision.generateAuto'));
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
    check(action: ActionDescriptor, given: PermissionContext): Decision {
      const ctx = { ...given, mode: ruleMode(given.mode) };
      const compiled: CompiledRule[] = [];
      for (const rule of ctx.rules) {
        const parsed = parse(rule.pattern);
        if (parsed) compiled.push({ rule, parsed });
      }
      const mode = lt(`decision.mode.${given.mode}`);
      const e: EvalContext = {
        ctx,
        env,
        bl: { pathEnv: env, cwd: ctx.projectRoot, writableRoots: writableRoots(ctx), extraSensitivePaths: opts.extraSensitivePaths },
        allow: compiled.filter((c) => c.rule.effect === 'allow'),
        deny: compiled.filter((c) => c.rule.effect === 'deny'),
        say: (key, params) => lt(key, { mode, ...params }),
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
              return ruleAllow(r);
            }
          }
        }
      }
      // 4. 内容级 allow 规则 + 模式默认表（逐路径 / 逐子命令）
      return modeDefault(e, action);
    },
  };
}
