import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { killProcessTree, sanitizeEnv } from '@huaye/sandbox';
import type { DevServerInfo } from '../shared/api';
import { isHttp, isLocalHost, type BrowserLanguage } from './browser-page';
import { resolveInProject } from './files';
import { mt } from './i18n';
import { resolveWindowsCommand } from './win-command';

export const LAUNCH_FILE = '.claude/launch.json';
const DEFAULT_PORT = 3000;
const READY_TIMEOUT = 60_000;
const LOG_LINES = 2000;

// 提示用函数给出：这些规则在加载模块时就建好了，语言要等校验时才知道
// 换行会让 cmd.exe 把后半段当成另一条命令
const arg = z.string().max(4000).regex(/^[^\r\n\0]*$/, { error: () => mt('launch.newline') });
const configSchema = z.object({
  name: z.string().trim().min(1).max(100),
  runtimeExecutable: arg.min(1).optional(),
  runtimeArgs: z.array(arg).max(100).optional(),
  program: arg.min(1).optional(),
  args: z.array(arg).max(100).optional(),
  port: z.number().int().min(1).max(65_535).optional(),
  cwd: arg.optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, { error: () => mt('launch.envName') }), z.string()).optional(),
  autoPort: z.boolean().optional(),
  url: z.string().refine(isHttp, { error: () => mt('launch.url') }).optional(),
});
const launchSchema = z.object({
  version: z.string().optional(),
  autoVerify: z.boolean().optional(),
  configurations: z.array(configSchema).max(50),
});

export type LaunchConfig = z.infer<typeof configSchema>;

export type LaunchFile =
  | { kind: 'missing' }
  | { kind: 'invalid'; error: string }
  | { kind: 'ok'; autoVerify: boolean; configurations: LaunchConfig[] };

/** 解析 launch.json 的内容；出错时说明是哪个字段 */
export function parseLaunch(text: string): Exclude<LaunchFile, { kind: 'missing' }> {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    return { kind: 'invalid', error: `${LAUNCH_FILE}: ${e instanceof Error ? e.message : String(e)}` };
  }
  const r = launchSchema.safeParse(json);
  if (!r.success) {
    const field = (p: PropertyKey[]) => p.reduce<string>((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${String(k)}` : String(k)), '') || '(root)';
    // 键名不合规时 zod 只说「键无效」，具体原因在里面一层
    const reason = (i: z.core.$ZodIssue) => (i.code === 'invalid_key' ? i.issues[0]?.message : undefined) ?? i.message;
    return { kind: 'invalid', error: r.error.issues.slice(0, 5).map((i) => `${field(i.path)}: ${reason(i)}`).join('; ') };
  }
  const seen = new Set<string>();
  for (const [i, c] of r.data.configurations.entries()) {
    if (seen.has(c.name)) return { kind: 'invalid', error: `configurations[${i}].name: ${mt('launch.duplicateName', { name: c.name })}` };
    seen.add(c.name);
    // 只有 url 的配置表示服务由别处启动，这里只负责打开它
    if (!c.runtimeExecutable && !c.program && !c.url) {
      return { kind: 'invalid', error: `configurations[${i}]: ${mt('launch.nothingToRun')}` };
    }
  }
  return { kind: 'ok', autoVerify: r.data.autoVerify ?? true, configurations: r.data.configurations };
}

function readLaunch(root: string): LaunchFile {
  let text: string;
  try {
    text = readFileSync(path.join(root, LAUNCH_FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'invalid', error: e instanceof Error ? e.message : String(e) };
  }
  return parseLaunch(text);
}

function commandOf(c: LaunchConfig): { command: string; args: string[] } | null {
  if (c.runtimeExecutable) return { command: c.runtimeExecutable, args: [...(c.runtimeArgs ?? []), ...(c.program ? [c.program] : []), ...(c.args ?? [])] };
  if (c.program) return { command: 'node', args: [...(c.runtimeArgs ?? []), c.program, ...(c.args ?? [])] };
  return null;
}

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** 要运行的命令，用于审批和展示。环境变量也写出来：NODE_OPTIONS 之类能让同一条命令做别的事 */
export function commandLine(c: LaunchConfig): string | null {
  const cmd = commandOf(c);
  if (!cmd) return null;
  const env = Object.entries(c.env ?? {}).map(([k, v]) => `${k}=${v ? quote(v) : "''"}`);
  return [...env, ...[cmd.command, ...cmd.args].map((s) => (s ? quote(s) : "''"))].join(' ');
}

// ───────────── 端口 ─────────────

function listenFails(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    // 本机没有 IPv6 之类的错误不代表端口被占
    s.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE' || e.code === 'EACCES'));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(false)));
  });
}

/** Windows 上「监听全部地址」和「只监听 127.0.0.1」可以同时成功，所以每种都试一遍 */
export async function isPortBusy(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) if (await listenFails(port, host)) return true;
  return false;
}

export async function nextFreePort(from: number): Promise<number | null> {
  for (let p = from; p <= Math.min(from + 100, 65_535); p++) if (!(await isPortBusy(p))) return p;
  return null;
}

function canConnect(port: number, host: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ port, host });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

// ───────────── 日志 ─────────────

// eslint-disable-next-line no-control-regex -- 需要匹配 ANSI 转义序列
const ANSI = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

export class LogBuffer {
  private lines: string[] = [];
  /** 还没等到换行的最后一行 */
  private partial = '';

  push(chunk: string): void {
    const parts = (this.partial + chunk).split('\n');
    this.partial = (parts.pop() ?? '').slice(-10_000);
    for (const l of parts) this.lines.push(clean(l));
    if (this.lines.length > LOG_LINES) this.lines.splice(0, this.lines.length - LOG_LINES);
  }

  tail(n: number): string {
    const all = this.partial ? [...this.lines, clean(this.partial)] : this.lines;
    return all.slice(-n).join('\n');
  }
}

/** 进度条用回车反复改写同一行，只留最后的样子 */
function clean(line: string): string {
  const s = line.replace(ANSI, '').replace(/\r+$/, '');
  return s.slice(s.lastIndexOf('\r') + 1);
}

// ───────────── 服务 ─────────────

export interface DevServersDeps {
  projectRoot(projectId: string): string;
  kv: { get(key: string): boolean | null; set(key: string, value: boolean): void };
  onChanged(projectId: string): void;
  language(): BrowserLanguage;
  readyTimeoutMs?: number;
}

interface Entry {
  info: DevServerInfo;
  log: LogBuffer;
  child?: ChildProcess;
  /** 进程（及其输出）全部结束 */
  closed?: Promise<void>;
  starting?: Promise<DevServerInfo>;
  stopping?: boolean;
}

export interface DevServerList {
  servers: DevServerInfo[];
  autoVerify: boolean;
  configError?: string;
  hasConfig: boolean;
}

const verifyKey = (projectId: string) => `browser.autoVerify:${projectId}`;

/** 项目的开发服务器：按 .claude/launch.json 启动，进程由主进程看管，退出应用时全部结束 */
export class DevServers {
  /** 项目 ID → 名称 → 进程 */
  private readonly projects = new Map<string, Map<string, Entry>>();

  constructor(private readonly d: DevServersDeps) {}

  private say(zh: string, en: string): string {
    return this.d.language() === 'zh-CN' ? zh : en;
  }

  private entry(projectId: string, name: string): Entry | undefined {
    return this.projects.get(projectId)?.get(name);
  }

  list(projectId: string): DevServerList {
    const file = readLaunch(this.d.projectRoot(projectId));
    const running = this.projects.get(projectId) ?? new Map<string, Entry>();
    const servers: DevServerInfo[] = [];
    if (file.kind === 'ok') {
      for (const c of file.configurations) {
        const command = commandLine(c);
        servers.push({ ...(running.get(c.name)?.info ?? { name: c.name, status: 'stopped', ...(c.port ? { port: c.port } : {}) }), ...(command ? { command } : {}) });
      }
    }
    // 配置改名或删掉后，已经在运行的仍要能看到、能停掉
    for (const [name, e] of running) {
      if (e.child && !servers.some((s) => s.name === name)) servers.push(e.info);
    }
    return {
      servers,
      autoVerify: this.autoVerify(projectId, file),
      hasConfig: file.kind !== 'missing',
      ...(file.kind === 'invalid' ? { configError: file.error } : {}),
    };
  }

  private autoVerify(projectId: string, file: LaunchFile): boolean {
    return this.d.kv.get(verifyKey(projectId)) ?? (file.kind === 'ok' ? file.autoVerify : true);
  }

  setAutoVerify(projectId: string, enabled: boolean): void {
    this.d.kv.set(verifyKey(projectId), enabled);
    this.d.onChanged(projectId);
  }

  /** 取出配置；没有配置文件、格式不对、名字不存在时抛出说明原因的错误 */
  config(projectId: string, name: string): LaunchConfig {
    const file = readLaunch(this.d.projectRoot(projectId));
    if (file.kind === 'missing') throw new Error(this.say(`项目里没有 ${LAUNCH_FILE}`, `This project has no ${LAUNCH_FILE}`));
    if (file.kind === 'invalid') throw new Error(this.say(`${LAUNCH_FILE} 有错误：${file.error}`, `${LAUNCH_FILE} has an error: ${file.error}`));
    const c = file.configurations.find((x) => x.name === name);
    if (!c) {
      const names = file.configurations.map((x) => x.name).join(', ');
      throw new Error(this.say(`${LAUNCH_FILE} 里没有「${name}」，可用的有：${names}`, `“${name}” is not in ${LAUNCH_FILE}. Available: ${names}`));
    }
    return c;
  }

  start(projectId: string, name: string): Promise<DevServerInfo> {
    const cur = this.entry(projectId, name);
    if (cur?.starting) return cur.starting;
    if (cur?.info.status === 'running') return Promise.resolve(cur.info);
    const config = this.config(projectId, name);
    const entry: Entry = { info: { name, status: 'starting' }, log: new LogBuffer() };
    let group = this.projects.get(projectId);
    if (!group) this.projects.set(projectId, (group = new Map()));
    group.set(name, entry);
    entry.starting = this.launch(projectId, config, entry)
      .catch((e: unknown) => {
        this.set(projectId, entry, { status: 'failed', error: e instanceof Error ? e.message : String(e) });
      })
      .then(() => {
        entry.starting = undefined;
        return entry.info;
      });
    this.d.onChanged(projectId);
    return entry.starting;
  }

  private set(projectId: string, e: Entry, patch: Partial<DevServerInfo>): void {
    e.info = { ...e.info, ...patch };
    this.d.onChanged(projectId);
  }

  private async launch(projectId: string, c: LaunchConfig, e: Entry): Promise<void> {
    const cmd = commandOf(c);
    if (!cmd) return this.adopt(projectId, c, e);
    const root = this.d.projectRoot(projectId);
    let cwd: string;
    try {
      cwd = resolveInProject(root, c.cwd ?? '.');
    } catch {
      throw new Error(this.say(`cwd 不在项目内：${c.cwd}`, `cwd is outside the project: ${c.cwd}`));
    }

    const wanted = c.port ?? DEFAULT_PORT;
    let port = wanted;
    if (await isPortBusy(wanted)) {
      const free = c.autoPort ? await nextFreePort(wanted + 1) : null;
      if (free === null) {
        throw new Error(
          this.say(
            `端口 ${wanted} 已被占用。关掉占用它的程序，或在 ${LAUNCH_FILE} 里设置 "autoPort": true`,
            `Port ${wanted} is in use. Close the program using it, or set "autoPort": true in ${LAUNCH_FILE}`,
          ),
        );
      }
      port = free;
    }
    if (e.stopping) return this.set(projectId, e, { status: 'stopped' });

    // 与 AI 执行命令时一样去掉环境里的密钥：日志会交给模型看。确实需要的可以写在配置的 env 里
    const env = sanitizeEnv(process.env, {
      fixed: { BROWSER: 'none', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      extra: { ...c.env, PORT: String(port) },
    });
    const isWin = process.platform === 'win32';
    const resolved = isWin ? resolveWindowsCommand(cmd.command, cmd.args, cwd, env) : { file: cmd.command, args: cmd.args };
    if (!resolved) throw new Error(this.say(`找不到命令 ${cmd.command}`, `Command not found: ${cmd.command}`));

    const child = spawn(resolved.file, resolved.args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: 'verbatim' in resolved && resolved.verbatim === true,
      // POSIX 上自成进程组，停止时才能连同子进程一起结束
      detached: !isWin,
    });
    e.child = child;
    let exit: string | undefined;
    for (const s of [child.stdout, child.stderr]) {
      s.setEncoding('utf8');
      s.on('data', (d: string) => e.log.push(d));
    }
    const finish = (reason: string) => {
      if (exit !== undefined) return;
      exit = reason;
      e.child = undefined;
      if (e.info.status === 'running') this.set(projectId, e, e.stopping ? { status: 'stopped' } : { status: 'failed', error: reason });
    };
    e.closed = new Promise((resolve) => {
      child.once('error', (err) => {
        finish(this.say(`无法启动：${err.message}`, `Could not start: ${err.message}`));
        resolve();
      });
      child.once('exit', (code, signal) => finish(this.say(`进程已退出（${code ?? signal ?? '未知'}）`, `The process exited (${code ?? signal ?? 'unknown'})`)));
      child.once('close', () => resolve());
    });
    this.set(projectId, e, { port });

    const deadline = Date.now() + (this.d.readyTimeoutMs ?? READY_TIMEOUT);
    while (exit === undefined && !e.stopping) {
      if ((await canConnect(port, '127.0.0.1')) || (await canConnect(port, '::1'))) {
        if (exit !== undefined || e.stopping) break;
        return this.set(projectId, e, { status: 'running', url: serverUrl(c, port) });
      }
      if (Date.now() > deadline) {
        await this.kill(e);
        throw new Error(
          this.say(
            `启动超时：端口 ${port} 一直没有响应。检查日志，并确认程序监听的是这个端口（会通过环境变量 PORT 传给它）`,
            `Timed out: nothing responded on port ${port}. Check the logs and make sure the program listens on this port (it is passed in the PORT environment variable)`,
          ),
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (e.stopping) return this.set(projectId, e, { status: 'stopped' });
    // 等输出读完，日志里才有退出前的报错
    await e.closed;
    throw new Error(exit);
  }

  /** 只有 url 的配置：服务由用户自己启动，这里只确认连得上 */
  private async adopt(projectId: string, c: LaunchConfig, e: Entry): Promise<void> {
    const u = new URL(c.url!);
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const hosts = isLocalHost(host) ? ['127.0.0.1', '::1'] : [host];
    for (const h of hosts) if (await canConnect(port, h, 5000)) return this.set(projectId, e, { status: 'running', port, url: u.href });
    throw new Error(this.say(`连不上 ${u.href}`, `Could not connect to ${u.href}`));
  }

  private async kill(e: Entry): Promise<void> {
    if (!e.child) return;
    killProcessTree(e.child);
    // 个别子进程可能一直占着输出管道，不能无限等下去
    await Promise.race([e.closed, new Promise((r) => setTimeout(r, 5000))]);
  }

  async stop(projectId: string, name: string): Promise<void> {
    const e = this.entry(projectId, name);
    if (!e || (e.info.status !== 'running' && e.info.status !== 'starting')) return;
    e.stopping = true;
    await this.kill(e);
    await e.starting;
    // 等待期间状态已经被退出回调改过，重新读一次
    if (this.entry(projectId, name)?.info.status !== 'stopped') this.set(projectId, e, { status: 'stopped' });
  }

  async stopProject(projectId: string): Promise<void> {
    await Promise.all([...(this.projects.get(projectId)?.keys() ?? [])].map((name) => this.stop(projectId, name)));
  }

  /** 项目列表变化后，结束已移除项目的服务器 */
  retain(projectIds: readonly string[]): void {
    for (const id of [...this.projects.keys()]) {
      if (projectIds.includes(id)) continue;
      void this.stopProject(id).then(() => this.projects.delete(id));
    }
  }

  /** 退出应用时用：只发出结束命令，不等结果 */
  stopAll(): void {
    for (const group of this.projects.values()) {
      for (const e of group.values()) {
        e.stopping = true;
        if (e.child) killProcessTree(e.child);
      }
    }
  }

  logs(projectId: string, name: string, tail = 200): string {
    return this.entry(projectId, name)?.log.tail(tail) ?? '';
  }
}

/** 换过端口时，配置里写死的本机地址也要跟着换 */
function serverUrl(c: LaunchConfig, port: number): string {
  if (!c.url) return `http://localhost:${port}`;
  const u = new URL(c.url);
  if (isLocalHost(u.hostname) && Number(u.port) === (c.port ?? DEFAULT_PORT)) u.port = String(port);
  return u.href;
}
