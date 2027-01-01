import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { copyFile, mkdir, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { parseSkillFile } from '@huaye/agent-core';
import type { McpServerRecord } from '@huaye/shared';
import type { PluginCommand, PluginContents, PluginInfo, PluginMcpServer, PluginPreview, PluginProblem } from '../shared/api';
import { mt } from './i18n';
import type { SkillEntry } from './skills-service';

/** 插件的名字：也是它装到的目录名、技能和命令的前缀、MCP 服务名的一部分，所以只收最保守的字符 */
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** 技能、命令、MCP 服务的名字：文件名或配置里的键 */
const PART = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export const PLUGIN_MAX_FILES = 5000;
export const PLUGIN_MAX_BYTES = 100 * 1024 * 1024;
const MAX_PARTS = 200;
const MANIFEST_MAX_BYTES = 256 * 1024;
const COMMAND_MAX_BYTES = 256 * 1024;
/** 包里有、但这个应用不用的部分。只用来告诉用户「这些被忽略了」 */
const UNSUPPORTED_DIRS = ['agents', 'hooks', 'output-styles', 'monitors', 'bin'];
const UNSUPPORTED_FIELDS = ['agents', 'hooks', 'outputStyles', 'lspServers', 'monitors', 'channels', 'userConfig'];
const UNSUPPORTED_FILES = ['.lsp.json', 'settings.json'];

const text = z.string().trim().max(2000);
const ManifestSchema = z
  .object({
    name: z.string().trim(),
    version: z.union([z.string(), z.number()]).transform(String).pipe(z.string().trim().max(64)).optional(),
    description: text.optional(),
    author: z.union([text, z.object({ name: text.optional() }).passthrough()]).optional(),
    mcpServers: z.union([z.string().max(500), z.record(z.string(), z.unknown())]).optional(),
  })
  .passthrough();

const stringMap = z.record(z.string(), z.string().max(8000));
const ServerSchema = z
  .object({
    type: z.string().optional(),
    command: z.string().trim().min(1).max(2000).optional(),
    args: z.array(z.string().max(8000)).max(100).optional(),
    env: stringMap.optional(),
    url: z.string().trim().max(2000).optional(),
  })
  .passthrough();
type ServerDef = z.infer<typeof ServerSchema>;

/** 选的文件夹不能当插件装 */
export class PluginError extends Error {
  constructor(
    readonly problem: PluginProblem,
    readonly detail?: string,
  ) {
    super(detail ? `${problem}: ${detail}` : problem);
    this.name = 'PluginError';
  }

  /** 给人看的一句话（界面语言） */
  text(): string {
    const base = mt(`plugin.problem.${this.problem}`);
    return this.detail ? `${base}（${this.detail}）` : base;
  }
}

interface PluginState {
  enabled: boolean;
  installedAt: number;
}

/** 启用状态存在哪里（主进程里是数据库的 KV）。读回来的东西不一定还是当初写的样子，所以按未知数据收 */
export interface PluginStateStore {
  get(): unknown;
  set(state: Record<string, PluginState>): void;
}

const StateSchema = z.record(z.string(), z.object({ enabled: z.boolean(), installedAt: z.number() })).catch({});

interface Loaded extends PluginContents {
  dir: string;
  servers: Array<{ name: string; def: ServerDef }>;
  commandFiles: Map<string, string>;
  skillDirs: Map<string, string>;
}

function readText(file: string, maxBytes: number): string {
  if (lstatSync(file).size > maxBytes) throw new Error('too large');
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

/** 只认普通文件和普通目录：符号链接、设备文件一律不当成内容 */
function entries(dir: string): Array<{ name: string; file: boolean; dir: boolean }> {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .map((d) => ({ name: d.name, file: d.isFile(), dir: d.isDirectory() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** 相对路径必须落在插件目录里面 */
function inside(root: string, rel: string): string | null {
  const full = resolve(root, rel);
  const back = relative(root, full);
  return back && !back.startsWith('..') && !back.includes(`..${sep}`) && resolve(root, back) === full ? full : null;
}

function frontmatter(source: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  const meta: Record<string, string> = {};
  if (m) {
    for (const line of m[1]!.split(/\r?\n/)) {
      const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: m ? source.slice(m[0].length) : source };
}

const firstLine = (body: string): string => (body.trim().split(/\r?\n/)[0] ?? '').replace(/^#+\s*/, '').trim().slice(0, 200);

/**
 * 把参数填进命令正文：$ARGUMENTS 是全部参数，$1 到 $9 是按空白分开的第几个。
 * 正文里两样都没有时，参数接在后面，免得用户写的参数被悄悄丢掉。
 */
export function fillArguments(body: string, args: string): string {
  const all = args.trim();
  const parts = all ? all.split(/\s+/) : [];
  const used = /\$ARGUMENTS|\$[1-9]/.test(body);
  // 用函数替换：参数里的 $& 之类不能被当成替换记号
  const filled = body.replace(/\$ARGUMENTS|\$([1-9])/g, (_m, n: string | undefined) => (n ? (parts[Number(n) - 1] ?? '') : all));
  return (used || !all ? filled : `${filled.trimEnd()}\n\n${all}`).trim();
}

/** 插件里的 MCP 服务在连接列表里的编号 */
export const pluginServerId = (plugin: string, server: string): string => `plugin:${plugin}:${server}`;

function describeServer(plugin: string, name: string, def: ServerDef): PluginMcpServer {
  const http = !!def.url && !def.command;
  return {
    id: pluginServerId(plugin, name),
    name,
    transport: http ? 'http' : 'stdio',
    ...(http ? { url: def.url } : { command: def.command, ...(def.args?.length ? { args: def.args } : {}) }),
    ...(def.env && Object.keys(def.env).length ? { envKeys: Object.keys(def.env).sort() } : {}),
  };
}

/** 读一个插件文件夹里有什么。不合格时抛 PluginError */
export function loadPlugin(dir: string): Loaded {
  const manifestFile = [join(dir, '.claude-plugin', 'plugin.json'), join(dir, 'plugin.json')].find((f) => existsSync(f) && lstatSync(f).isFile());
  if (!manifestFile) throw new PluginError('no-manifest');
  let manifest: z.infer<typeof ManifestSchema>;
  try {
    manifest = ManifestSchema.parse(JSON.parse(readText(manifestFile, MANIFEST_MAX_BYTES)));
  } catch (e) {
    throw new PluginError('bad-manifest', e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.') || 'plugin.json'}: ${i.message}`).join('; ').slice(0, 300) : (e as Error).message.slice(0, 300));
  }
  if (!NAME.test(manifest.name)) throw new PluginError('bad-name', manifest.name.slice(0, 80));

  const skills: PluginContents['skills'] = [];
  const skillDirs = new Map<string, string>();
  for (const d of entries(join(dir, 'skills')).filter((x) => x.dir && PART.test(x.name)).slice(0, MAX_PARTS)) {
    const file = join(dir, 'skills', d.name, 'SKILL.md');
    if (!existsSync(file) || !lstatSync(file).isFile()) continue;
    try {
      const meta = parseSkillFile(readText(file, COMMAND_MAX_BYTES), d.name);
      // 目录名当名字：frontmatter 里的名字可以随便写，用它会和别的技能撞名，也会让前缀失去意义
      skills.push({ name: d.name, description: meta.description });
      skillDirs.set(d.name, join(dir, 'skills', d.name));
    } catch {
      // 单个技能读不了不影响其他部分
    }
  }

  const commands: PluginContents['commands'] = [];
  const commandFiles = new Map<string, string>();
  for (const f of entries(join(dir, 'commands')).filter((x) => x.file && /\.md$/i.test(x.name)).slice(0, MAX_PARTS)) {
    const name = f.name.replace(/\.md$/i, '');
    if (!PART.test(name)) continue;
    const file = join(dir, 'commands', f.name);
    try {
      const { meta, body } = frontmatter(readText(file, COMMAND_MAX_BYTES));
      commands.push({ name, description: meta.description || firstLine(body), ...(meta['argument-hint'] ? { argumentHint: meta['argument-hint'].slice(0, 200) } : {}) });
      commandFiles.set(name, file);
    } catch {
      // 同上
    }
  }

  const servers = new Map<string, ServerDef>();
  const addServers = (raw: unknown, where: string): void => {
    const map = z.record(z.string(), z.unknown()).safeParse(raw);
    if (!map.success) throw new PluginError('bad-manifest', `${where}: mcpServers`);
    for (const [name, value] of Object.entries(map.data)) {
      const def = ServerSchema.safeParse(value);
      if (!PART.test(name) || !def.success || (!def.data.command && !def.data.url)) throw new PluginError('bad-manifest', `${where}: mcpServers.${name.slice(0, 80)}`);
      servers.set(name, def.data);
    }
  };
  const readServers = (file: string, where: string): void => {
    let json: unknown;
    try {
      json = JSON.parse(readText(file, MANIFEST_MAX_BYTES));
    } catch (e) {
      throw new PluginError('bad-manifest', `${where}: ${(e as Error).message.slice(0, 200)}`);
    }
    // 两种写法都有人用：{ mcpServers: {...} } 和直接是服务的表
    addServers(json && typeof json === 'object' && 'mcpServers' in json ? (json as { mcpServers: unknown }).mcpServers : json, where);
  };
  const mcpFile = join(dir, '.mcp.json');
  if (existsSync(mcpFile) && lstatSync(mcpFile).isFile()) readServers(mcpFile, '.mcp.json');
  if (typeof manifest.mcpServers === 'string') {
    const file = inside(dir, manifest.mcpServers);
    if (!file || !existsSync(file) || !lstatSync(file).isFile()) throw new PluginError('bad-manifest', `mcpServers: ${manifest.mcpServers.slice(0, 120)}`);
    readServers(file, basename(file));
  } else if (manifest.mcpServers) {
    addServers(manifest.mcpServers, 'plugin.json');
  }
  if (servers.size > MAX_PARTS) throw new PluginError('bad-manifest', 'mcpServers');

  const top = entries(dir);
  const unsupported = [
    ...UNSUPPORTED_DIRS.filter((n) => top.some((x) => x.dir && x.name === n)),
    ...UNSUPPORTED_FILES.filter((n) => top.some((x) => x.file && x.name === n)),
    ...UNSUPPORTED_FIELDS.filter((n) => n in manifest),
  ];
  const author = typeof manifest.author === 'string' ? manifest.author : manifest.author?.name;
  const list = [...servers].map(([name, def]) => ({ name, def }));
  return {
    dir,
    name: manifest.name,
    ...(manifest.version ? { version: manifest.version } : {}),
    description: manifest.description ?? '',
    ...(author ? { author } : {}),
    skills,
    commands,
    mcpServers: list.map((s) => describeServer(manifest.name, s.name, s.def)),
    unsupported: [...new Set(unsupported)],
    servers: list,
    commandFiles,
    skillDirs,
  };
}

const contents = ({ name, version, description, author, skills, commands, mcpServers, unsupported }: Loaded): PluginContents => ({
  name,
  ...(version ? { version } : {}),
  description,
  ...(author ? { author } : {}),
  skills,
  commands,
  mcpServers,
  unsupported,
});

/** 要复制的文件：跳过 .git 和一切不是普通文件、普通目录的东西（符号链接会把包外面的文件带进来） */
function planCopy(root: string): { files: string[]; stamp: string } {
  const files: string[] = [];
  // 每个文件的大小和修改时间：预览之后文件夹有没有变，靠它看出来
  const marks: string[] = [];
  let bytes = 0;
  const walk = (dir: string): void => {
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      throw new PluginError('unreadable', relative(root, dir) || '.');
    }
    for (const d of list) {
      if (d.name === '.git') continue;
      const full = join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.isFile()) {
        const stat = lstatSync(full);
        files.push(relative(root, full));
        marks.push(`${relative(root, full)}\0${stat.size}\0${stat.mtimeMs}`);
        bytes += stat.size;
        if (files.length > PLUGIN_MAX_FILES) throw new PluginError('too-many-files');
        if (bytes > PLUGIN_MAX_BYTES) throw new PluginError('too-large');
      }
    }
  };
  walk(root);
  return { files, stamp: marks.sort().join('\n') };
}

/** 用户在预览里看到的东西的指纹：清单读出来的内容（含 MCP 服务的完整配置）加上每个文件的大小和修改时间 */
function fingerprint(p: Loaded, stamp: string): string {
  return createHash('sha256').update(JSON.stringify([contents(p), p.servers])).update('\0').update(stamp).digest('hex');
}

const expandRoot = (value: string, root: string): string => value.split('${CLAUDE_PLUGIN_ROOT}').join(root);

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

/**
 * 移动一个目录。Windows 上刚停掉的 MCP 服务进程可能还没完全退出，目录一时移不动，等一等再试；
 * 一直移不动就说明白，不留半截。
 */
async function moveDir(from: string, to: string, tries = 12, waitMs = 150): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (!BUSY.has(code)) throw e;
      if (i >= tries - 1) throw new Error(mt('plugin.busy'));
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

/**
 * 插件：一个文件夹里的技能、斜杠命令、MCP 服务配置，一次装上（M7-15）。格式和 Claude Code 的插件相同的那部分。
 * 装到 <数据目录>/plugins/<名字>；卸载是移到 .trash（可撤销，启动时清空）。
 */
export class PluginService {
  /**
   * 这次启动里用户在对话框里选过的文件夹，以及当时看到的内容的指纹：只有它们能被安装，
   * 而且装的必须是用户看过的那一份（预览里列出了会运行的命令，之后被换掉就等于没看）。
   */
  private readonly chosen = new Map<string, string>();
  private cache: Loaded[] | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly state: PluginStateStore,
    private readonly onChanged: () => void = () => undefined,
    /** 动插件的目录之前，先停掉它正在运行的 MCP 服务（给的是连接编号）：进程开着，目录在 Windows 上移不走 */
    private readonly release: (serverIds: string[]) => Promise<void> = async () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  root(): string {
    return join(this.dataDir, 'plugins');
  }

  private states(): Record<string, PluginState> {
    return StateSchema.parse(this.state.get());
  }

  private trash(): string {
    return join(this.root(), '.trash');
  }

  /** 启动时调用：上次卸载后没撤销的，这时真正删掉 */
  emptyTrash(): void {
    rmSync(this.trash(), { recursive: true, force: true });
  }

  private loaded(): Loaded[] {
    if (this.cache) return this.cache;
    const out: Loaded[] = [];
    for (const d of entries(this.root())) {
      if (!d.dir || d.name.startsWith('.')) continue;
      try {
        const p = loadPlugin(join(this.root(), d.name));
        // 目录名和清单里的名字对不上的不认：身份只能有一个
        if (p.name === d.name) out.push(p);
      } catch {
        // 装好之后被改坏的插件不出现在列表里，也不生效
      }
    }
    this.cache = out;
    return out;
  }

  private changed(): void {
    this.cache = null;
    this.onChanged();
  }

  private info(p: Loaded): PluginInfo {
    const s = this.states()[p.name];
    return { ...contents(p), dir: p.dir, enabled: s?.enabled ?? true, installedAt: s?.installedAt ?? 0 };
  }

  list(): PluginInfo[] {
    return this.loaded().map((p) => this.info(p));
  }

  private active(): Loaded[] {
    const state = this.states();
    return this.loaded().filter((p) => state[p.name]?.enabled ?? true);
  }

  /** 看一个文件夹里有什么，不安装。dir 是用户在对话框里选的 */
  preview(dir: string): PluginPreview {
    const source = resolve(dir);
    const p = loadPlugin(source);
    this.chosen.set(source, fingerprint(p, planCopy(source).stamp));
    const old = this.loaded().find((x) => x.name === p.name);
    return { ...contents(p), source, ...(old ? { replaces: old.version ? { version: old.version } : {} } : {}) };
  }

  /** 安装 preview 过的文件夹。同名的已装插件被替换，启用状态保留 */
  async install(source: string): Promise<PluginInfo> {
    const from = resolve(source);
    const seen = this.chosen.get(from);
    if (!seen) throw new Error(mt('plugin.notChosen'));
    const p = loadPlugin(from);
    const { files, stamp } = planCopy(from);
    if (fingerprint(p, stamp) !== seen) {
      this.chosen.delete(from);
      throw new Error(mt('plugin.changedSincePreview'));
    }
    const target = join(this.root(), p.name);
    const staging = join(this.root(), `.staging-${randomUUID()}`);
    try {
      for (const rel of files) {
        const to = join(staging, rel);
        await mkdir(dirname(to), { recursive: true });
        await copyFile(join(from, rel), to);
      }
      // 复制的东西本身要能当插件用（比如清单是个符号链接，复制时被跳过了）
      if (loadPlugin(staging).name !== p.name) throw new PluginError('bad-manifest');
      // 复制完整了再换上去：中途失败不会留下半个插件，也不会先把旧的删了
      const old = this.loaded().find((x) => x.name === p.name);
      const aside = existsSync(target) ? join(this.root(), `.replaced-${randomUUID()}`) : null;
      if (old) await this.release(old.mcpServers.map((m) => m.id));
      if (aside) await moveDir(target, aside);
      try {
        await moveDir(staging, target);
      } catch (e) {
        if (aside) await moveDir(aside, target).catch(() => undefined);
        throw e;
      }
      if (aside) rmSync(aside, { recursive: true, force: true });
      const state = this.states();
      this.state.set({ ...state, [p.name]: { enabled: state[p.name]?.enabled ?? true, installedAt: this.now() } });
      this.chosen.delete(from);
    } finally {
      rmSync(staging, { recursive: true, force: true });
      // 不管成没成，都让连接重新对齐：换之前停掉的服务，失败时要接回去
      this.changed();
    }
    return this.require(p.name);
  }

  private require(name: string): PluginInfo {
    const p = this.loaded().find((x) => x.name === name);
    if (!p) throw new Error(mt('plugin.notInstalled', { name }));
    return this.info(p);
  }

  setEnabled(name: string, enabled: boolean): PluginInfo {
    const before = this.require(name);
    this.state.set({ ...this.states(), [name]: { enabled, installedAt: before.installedAt } });
    this.changed();
    return this.require(name);
  }

  /** 卸载：移到 .trash，返回撤销用的凭据 */
  async uninstall(name: string): Promise<string> {
    const p = this.loaded().find((x) => x.name === name);
    if (!p) throw new Error(mt('plugin.notInstalled', { name }));
    const token = randomUUID();
    mkdirSync(this.trash(), { recursive: true });
    await this.release(p.mcpServers.map((m) => m.id));
    try {
      await moveDir(p.dir, join(this.trash(), `${token}__${name}`));
    } finally {
      // 状态留着：撤销时要恢复成原来的启用状态；目录不在了它不起作用。没移走时，停掉的服务由这次通知接回去
      this.changed();
    }
    return token;
  }

  async undoUninstall(token: string): Promise<PluginInfo | null> {
    if (!/^[0-9a-f-]{36}$/.test(token)) return null;
    const kept = entries(this.trash()).find((d) => d.dir && d.name.startsWith(`${token}__`));
    if (!kept) return null;
    const name = kept.name.slice(token.length + 2);
    const target = join(this.root(), name);
    // 这期间又装了同名的：不覆盖它
    if (existsSync(target)) return null;
    await moveDir(join(this.trash(), kept.name), target);
    this.changed();
    return this.loaded().some((p) => p.name === name) ? this.require(name) : null;
  }

  /** 启用的插件带的技能，名字是 <插件>:<技能> */
  skills(): SkillEntry[] {
    return this.active().flatMap((p) =>
      p.skills.map((s): SkillEntry => ({ name: `${p.name}:${s.name}`, description: s.description, dir: p.skillDirs.get(s.name)!, scope: 'plugin', plugin: p.name })),
    );
  }

  /** 启用的插件带的斜杠命令 */
  commands(): PluginCommand[] {
    return this.active().flatMap((p) =>
      p.commands.map((c): PluginCommand => ({ name: `${p.name}:${c.name}`, plugin: p.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}) })),
    );
  }

  /** 把一条命令展开成要发给模型的文字。正文里的 `!` 命令和 @文件 原样当文字，不执行、不读取 */
  expand(name: string, args: string): string | null {
    const at = name.indexOf(':');
    const p = this.active().find((x) => x.name === name.slice(0, at));
    const file = p?.commandFiles.get(name.slice(at + 1));
    if (at < 1 || !p || !file) return null;
    try {
      const body = frontmatter(readText(file, COMMAND_MAX_BYTES)).body.split('${CLAUDE_PLUGIN_ROOT}').join(p.dir);
      return fillArguments(body, args) || null;
    } catch {
      return null;
    }
  }

  /**
   * 启用的插件带的 MCP 服务，按连接要用的样子给出：${CLAUDE_PLUGIN_ROOT} 已经换成插件目录，
   * 服务名带上插件名（plugin_<插件>_<服务>），和用户自己配的服务不会撞名。
   */
  mcpServers(): Array<McpServerRecord & { cwd: string }> {
    const state = this.states();
    return this.active().flatMap((p) =>
      p.servers.map(({ name, def }) => {
        const http = !!def.url && !def.command;
        return {
          id: pluginServerId(p.name, name),
          name: `plugin_${p.name}_${name}`.replace(/[^\w-]/g, '_'),
          transport: http ? ('http' as const) : ('stdio' as const),
          ...(http
            ? { url: def.url }
            : {
                command: expandRoot(def.command!, p.dir),
                args: (def.args ?? []).map((a) => expandRoot(a, p.dir)),
                env: { ...Object.fromEntries(Object.entries(def.env ?? {}).map(([k, v]) => [k, expandRoot(v, p.dir)])), CLAUDE_PLUGIN_ROOT: p.dir },
              }),
          enabled: true,
          createdAt: state[p.name]?.installedAt ?? 0,
          cwd: p.dir,
        };
      }),
    );
  }
}
