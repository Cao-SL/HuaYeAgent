import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { GateCall } from '@huaye/claude-cli';
import type { Tool, ToolDescribeContext, ToolRegistry } from '@huaye/agent-core';
import { summaryOf, type ActionDescriptor, type GuardedFs } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';

const file = z.object({ path: z.string().min(1) });
const search = z.object({ pattern: z.string(), path: z.string().optional() });

/**
 * CLI 自带工具中权限判断要用到的参数。不直接套用内部工具的完整 schema：
 * 两边的可选参数取值范围不同（例如 Grep 的 head_limit 可以是 0），会误拒正常调用。
 */
const SHARED: Record<string, z.ZodType> = {
  read_file: file,
  write_file: file,
  edit_file: file,
  glob: search,
  grep: search,
  shell: z.object({ command: z.string().min(1), description: z.string().optional() }),
  web_fetch: z.object({ url: z.string().min(1) }),
  task: z.object({ description: z.string() }),
};

/** 只影响 CLI 自身状态、不触及文件和网络的工具 */
const META = new Set(['TaskStop', 'TaskOutput', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'ToolSearch', 'TodoWrite']);
const NotebookSchema = z.object({ notebook_path: z.string().min(1) });

/**
 * 与 CLI 相同的路径展开。Glob / Grep 的参数在询问闸门时还是模型写的原样，执行时才展开；
 * 不先展开的话，`~` 和 Git Bash 写法的 `/c/…` 会被误认为项目内的文件。
 */
export function expandCliPath(p: string, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const s = p.trim();
  if (/^~([\\/]|$)/.test(s)) return join(home, s.slice(1));
  const drive = platform === 'win32' ? /^\/(?:cygdrive\/)?([a-zA-Z])(?:\/(.*))?$/.exec(s) : null;
  return drive ? `${drive[1]}:/${drive[2] ?? ''}` : s;
}

/** Glob 的 pattern 本身可以是绝对路径或带 ../，只看 path 参数会漏掉真正的搜索位置 */
function globBase(pattern: string, base: string): string {
  const parts = expandCliPath(pattern).split(/[\\/]/);
  const wild = parts.findIndex((p) => /[*?[\]{}!()]/.test(p));
  const fixed = wild < 0 ? parts.slice(0, -1) : parts.slice(0, wild);
  if (!fixed.length) return base;
  // 「C:」单独出现时表示该盘的当前目录，不是根目录
  const prefix = fixed.join('/');
  return resolve(base, prefix === '' || /^[a-zA-Z]:$/.test(prefix) ? `${prefix}/` : prefix);
}

export type Described = { ok: true; action: ActionDescriptor } | { ok: false; error: string };

/** 把 CLI 的一次工具调用转成权限层认识的操作描述；说不清楚的一律报错，由调用方拒绝。 */
export function describeCliCall(
  call: GateCall,
  tools: ToolRegistry<ToolServices>,
  hostTools: ReadonlyMap<string, Tool<unknown, ToolServices>>,
  ctx: ToolDescribeContext,
): Described {
  const run = (tool: Tool<unknown, ToolServices>, schema: z.ZodType, dctx = ctx): Described => {
    const parsed = schema.safeParse(call.input ?? {});
    if (!parsed.success) {
      return { ok: false, error: `参数校验失败：${parsed.error.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ')}` };
    }
    try {
      return { ok: true, action: tool.describe(parsed.data, dctx) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  if (call.cliName.startsWith('mcp__')) {
    const tool = hostTools.get(call.cliName);
    return tool ? run(tool, tool.inputSchema) : { ok: false, error: `没有名为 ${call.cliName} 的工具。` };
  }
  if (META.has(call.cliName)) return { ok: true, action: { tool: call.cliName, kind: 'meta', summary: call.cliName } };
  if (call.cliName === 'NotebookEdit') {
    const p = NotebookSchema.safeParse(call.input);
    if (!p.success) return { ok: false, error: '参数校验失败：缺少 notebook_path' };
    const path = p.data.notebook_path;
    return { ok: true, action: { tool: 'NotebookEdit', kind: 'write', ...summaryOf('action.edit', { path }), paths: [ctx.resolvePath(path)] } };
  }
  const schema = SHARED[call.name];
  const tool = tools.get(call.name);
  if (schema && tool) {
    const expanded: ToolDescribeContext = { ...ctx, resolvePath: (p) => ctx.resolvePath(expandCliPath(p)) };
    const r = run(tool, schema, expanded);
    if (r.ok && call.name === 'glob') {
      const { pattern, path } = search.parse(call.input);
      r.action.paths = [globBase(pattern, expanded.resolvePath(path ?? '.'))];
    }
    return r;
  }
  // CLI 升级后可能出现新工具：不知道它会做什么，按最严格的「执行」处理
  return { ok: true, action: { tool: call.cliName, kind: 'execute', summary: `${call.cliName} ${JSON.stringify(call.input ?? {}).slice(0, 200)}` } };
}

export interface RealPaths {
  /**
   * 交给权限层判断、也是审批卡上列出的路径：字面路径，加上与之不同的真实路径。
   * 字面路径只是项目内文件的另一种写法时（根在链接之下，CLI 给的是真实路径），只留项目的写法
   */
  check: string[];
  /** 真实路径，用于快照 */
  real: string[];
}

const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * 解析符号链接后的真实位置。权限层只看字面路径，项目内指向外部的链接会被当成项目内的文件。
 * 越界写入、敏感目录由 GuardedFs 抛错。extraDirs 是会话的额外文件夹，与项目根目录同样处理。
 */
export async function resolveRealPaths(
  paths: readonly string[],
  mode: 'read' | 'write',
  fs: GuardedFs,
  projectRoot: string | null,
  extraDirs: readonly string[] = [],
): Promise<RealPaths> {
  const check: string[] = [];
  const real: string[] = [];
  // 根目录自身可能就在链接之下（macOS 的 /tmp），换算回字面根目录再比较，否则所有文件都像在项目外
  const roots = await Promise.all([...(projectRoot ? [projectRoot] : []), ...extraDirs].map(async (dir) => ({ dir, real: await fs.resolve(dir, 'read') })));
  for (const p of paths) {
    const r = await fs.resolve(p, mode);
    real.push(r);
    const within = (dir: string, target: string): string | null => {
      const rel = relative(dir, target);
      return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
    };
    let logical = r;
    let inRoot = false;
    for (const root of roots) {
      const rel = within(root.real, r);
      if (rel === null) continue;
      logical = join(root.dir, rel);
      inRoot = true;
      break;
    }
    // 真实位置在项目里，字面上却不在任何根目录下：p 只是同一个文件的另一种写法（macOS 上 CLI 把 /tmp 报成 /private/tmp，
    // Windows 上根是短路径或在联接之下）。照字面交给权限层会被当成项目外的文件，每次都要问，审批卡上还把同一个文件列两遍。
    // 字面上就在根目录下的（经项目里的链接）不算：那种要让权限层和人都看到两头
    const alias = inRoot && !same(resolve(p), logical) && roots.every((root) => within(root.dir, resolve(p)) === null);
    if (!alias) check.push(p);
    if (!same(resolve(p), logical)) check.push(logical);
  }
  return { check, real };
}
