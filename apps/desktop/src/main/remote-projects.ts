import { spawn } from 'node:child_process';
import { posix, win32 } from 'node:path';
import {
  createRemoteFs,
  createRemoteSession,
  createTransport,
  defaultSensitivePaths,
  interactiveProgram,
  listWslDistros,
  readRemoteInfo,
  RemoteConnectFailure,
  RemoteExecutor,
  RemoteSessionError,
  shellQuote,
  type RemoteInfo,
  type RemoteSession,
  type RemoteTarget,
  type RemoteTransport,
} from '@huaye/sandbox';
import { parseProjectLocation, PathViolationError, type GuardedFs, type ProjectLocation, type ProjectRecord, type SandboxExecutor } from '@huaye/shared';
import type { RemoteProblem } from '../shared/api';
import { mt, type MainMessageKey } from './i18n';
import type { TerminalLaunch } from './terminal-service';

export type RemoteLocation = Exclude<ProjectLocation, { kind: 'local' }>;

/** 一个远程项目运行时需要的东西 */
export interface RemoteRuntime {
  location: RemoteLocation;
  /** 远程的绝对路径 */
  root: string;
  /** 给人看的名字：主机名或「WSL 发行版」 */
  label: string;
  transport: RemoteTransport;
  session: RemoteSession;
  info: RemoteInfo;
  platform: 'linux' | 'darwin';
  /** 要额外禁止访问的远程路径（WSL 里能直接读到 Windows 用户目录下的密钥） */
  deny: string[];
}

/** 远程项目用不了的功能都抛这个，界面据此显示说明而不是报错 */
export class RemoteUnsupportedError extends Error {
  constructor() {
    super(mt('error.remoteUnsupported'));
    this.name = 'RemoteUnsupportedError';
  }
}

/** 连接或检查没有通过。problem 给界面挑提示用，message 是可以直接给用户看的话 */
export class RemoteProblemError extends Error {
  constructor(
    public readonly problem: RemoteProblem,
    public readonly detail: string,
    label: string,
  ) {
    super(mt(PROBLEM_TEXT[problem], { host: label, detail }));
    this.name = 'RemoteProblemError';
  }
}

const PROBLEM_TEXT: Record<RemoteProblem, MainMessageKey> = {
  auth: 'error.remote.auth',
  'host-key': 'error.remote.hostKey',
  unreachable: 'error.remote.unreachable',
  'no-client': 'error.remote.noClient',
  'no-distro': 'error.remote.noDistro',
  'missing-commands': 'error.remote.missingCommands',
  'no-folder': 'error.remote.noFolder',
  'not-folder': 'error.remote.notFolder',
  invalid: 'error.remote.invalid',
  unknown: 'error.remote.unknown',
};

export function remoteLocationOf(project: Pick<ProjectRecord, 'path'> | undefined | null): RemoteLocation | null {
  if (!project) return null;
  const loc = parseProjectLocation(project.path);
  return loc.kind === 'local' ? null : loc;
}

/**
 * 项目在本机上的目录。远程项目没有：抛错而不是把位置串交出去，
 * 否则调用方会把 `ssh://…` 当成本机路径去读写。
 */
export function localProjectRoot(project: Pick<ProjectRecord, 'path'>): string {
  if (remoteLocationOf(project)) throw new RemoteUnsupportedError();
  return project.path;
}

/** 同上，远程项目时给 null：给「有本机目录才做」的地方用 */
export function localProjectRootOrNull(project: Pick<ProjectRecord, 'path'> | undefined | null): string | null {
  return project && !remoteLocationOf(project) ? project.path : null;
}

export function remoteLabel(loc: RemoteLocation): string {
  return loc.kind === 'wsl' ? `WSL ${loc.distro}` : loc.port === undefined ? loc.host : `${loc.host}:${loc.port}`;
}

function targetOf(loc: RemoteLocation): RemoteTarget {
  if (loc.kind === 'wsl') return { kind: 'wsl', distro: loc.distro };
  return loc.port === undefined ? { kind: 'ssh', host: loc.host } : { kind: 'ssh', host: loc.host, port: loc.port };
}

function targetKey(t: RemoteTarget): string {
  return t.kind === 'wsl' ? `wsl:${t.distro}` : `ssh:${t.host}:${t.port ?? ''}`;
}

/**
 * Windows 用户目录下的敏感目录在 WSL 里的路径（`C:\Users\a\.ssh` → `/mnt/c/Users/a/.ssh`）。
 * 只认默认的挂载点 /mnt；用户在 wsl.conf 里改过挂载点时这层保护不起作用。
 */
export function wslWindowsSensitivePaths(paths: string[] = defaultSensitivePaths()): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const m = /^([a-zA-Z]):[\\/](.*)$/.exec(win32.normalize(p));
    if (m) out.push(posix.join('/mnt', m[1]!.toLowerCase(), m[2]!.replace(/\\/g, '/')));
  }
  return out;
}

interface Connection {
  transport: RemoteTransport;
  session: RemoteSession;
  info?: Promise<RemoteInfo>;
}

export interface RemoteProjectsOptions {
  /** 测试注入：怎样连到一个目标 */
  transportFor?: (target: RemoteTarget) => RemoteTransport;
  listDistros?: () => Promise<string[]>;
  platform?: NodeJS.Platform;
  /** 测试注入：终端里启动什么程序 */
  terminalFor?: (target: RemoteTarget) => Pick<TerminalLaunch, 'file' | 'args' | 'env'>;
}

/**
 * 远程项目的连接。同一台主机（或同一个发行版）上的项目共用一条常驻会话；
 * 会话断了以后下一次用到时自己重连，所以这里不用管断线。
 */
export class RemoteProjects {
  private readonly conns = new Map<string, Connection>();

  constructor(private readonly opts: RemoteProjectsOptions = {}) {}

  private conn(target: RemoteTarget): Connection {
    const key = targetKey(target);
    let c = this.conns.get(key);
    if (!c) {
      const transport = (this.opts.transportFor ?? createTransport)(target);
      c = { transport, session: createRemoteSession({ transport }) };
      this.conns.set(key, c);
    }
    return c;
  }

  /** 连上远程并拿到它的情况。连不上、缺命令时抛 RemoteProblemError */
  async runtime(location: RemoteLocation): Promise<RemoteRuntime> {
    const label = remoteLabel(location);
    let c: Connection;
    try {
      c = this.conn(targetOf(location));
    } catch (e) {
      // 名字不合规、本机没有 ssh：创建传输时就会抛
      throw toProblem(e, label);
    }
    // 探测结果跟着连接缓存：同一台主机的系统、主目录不会变。失败的不留，下次重试
    const pending = (c.info ??= readRemoteInfo(c.session));
    let info: RemoteInfo;
    try {
      info = await pending;
    } catch (e) {
      if (c.info === pending) c.info = undefined;
      throw toProblem(e, label);
    }
    if (info.missing.length > 0) {
      c.info = undefined;
      throw new RemoteProblemError('missing-commands', info.missing.join(', '), label);
    }
    if (!posix.isAbsolute(info.home)) throw new RemoteProblemError('unknown', mt('error.remote.noHome'), label);
    return {
      location,
      root: location.root,
      label,
      transport: c.transport,
      session: c.session,
      info,
      platform: info.os === 'Darwin' ? 'darwin' : 'linux',
      deny: location.kind === 'wsl' && (this.opts.platform ?? process.platform) === 'win32' ? wslWindowsSensitivePaths() : [],
    };
  }

  /** 项目的文件接口：读取不限制（敏感目录除外），只能写项目根目录里面 */
  fsOf(rt: RemoteRuntime, root: string = rt.root): GuardedFs {
    return createRemoteFs({ session: rt.session, cwd: root, readRoots: [], writeRoots: [root], home: rt.info.home, denyPathsIgnoreCase: rt.deny });
  }

  executorOf(rt: RemoteRuntime, root: string = rt.root): RemoteExecutor {
    return new RemoteExecutor({ transport: rt.transport, session: rt.session, allowedRoots: [root] });
  }

  async fs(location: RemoteLocation): Promise<GuardedFs> {
    return this.fsOf(await this.runtime(location));
  }

  /**
   * 添加项目之前的检查：连得上、文件夹存在。path 可以用 ~ 开头，返回展开并解析过的绝对路径。
   * 不合格时抛 RemoteProblemError
   */
  async checkFolder(target: RemoteTarget, path: string): Promise<{ root: string; runtime: RemoteRuntime }> {
    const at = (root: string): RemoteLocation => ({ ...target, root });
    const label = remoteLabel(at('/'));
    const probe = await this.runtime(at('/'));
    const trimmed = path.trim();
    const expanded = trimmed === '~' ? probe.info.home : trimmed.startsWith('~/') ? posix.join(probe.info.home, trimmed.slice(2)) : trimmed;
    if (!posix.isAbsolute(expanded) || /[\0\r\n]/.test(expanded)) throw new RemoteProblemError('invalid', mt('error.remote.pathNotAbsolute'), label);
    const root = posix.normalize(expanded).replace(/(?<=.)\/+$/, '');
    try {
      const st = await this.fsOf(probe, '/').stat(root);
      if (!st) throw new RemoteProblemError('no-folder', root, label);
      if (st.type !== 'dir') throw new RemoteProblemError('not-folder', root, label);
    } catch (e) {
      if (e instanceof PathViolationError) throw new RemoteProblemError('invalid', mt('error.remote.sensitiveFolder'), label);
      throw toProblem(e, label);
    }
    return { root, runtime: { ...probe, location: at(root), root } };
  }

  /**
   * 终端要启动的程序（本机的 ssh / wsl.exe）和连上后先送的一行。
   * 目录不进启动参数：单引号的写法各种登录 shell 都认；前面的空格让多数 shell 不把这一行记进历史。
   */
  terminalLaunch(location: RemoteLocation): TerminalLaunch {
    return { ...(this.opts.terminalFor ?? interactiveProgram)(targetOf(location)), firstLine: ` cd ${shellQuote(location.root)}` };
  }

  async wslDistros(): Promise<string[]> {
    try {
      return await (this.opts.listDistros ?? listWslDistros)();
    } catch {
      // 只是给下拉框用的，问不出来就当没有
      return [];
    }
  }

  async closeAll(): Promise<void> {
    const all = [...this.conns.values()];
    this.conns.clear();
    await Promise.allSettled(all.map((c) => c.session.close()));
  }
}

function toProblem(e: unknown, label: string): Error {
  if (e instanceof RemoteProblemError) return e;
  if (e instanceof RemoteConnectFailure) return new RemoteProblemError(e.connect.kind, e.connect.detail, label);
  if (e instanceof RemoteSessionError) return new RemoteProblemError(e.reason === 'missing-commands' ? 'missing-commands' : 'unreachable', e.message, label);
  const message = e instanceof Error ? e.message : String(e);
  // 主机名、发行版名不合规时 createTransport 抛的是普通的 Error
  return new RemoteProblemError(/不合规/.test(message) ? 'invalid' : 'unknown', message, label);
}

/**
 * 只给端到端测试用（环境变量 HUAYE_REMOTE_TEST_SHELL，与 HUAYE_MOCK 同类）：把本机的一个 POSIX sh 当作远程。
 * 开发机和 CI 上没有 SSH 主机，也没有 WSL，靠它在应用里把远程项目的整条路走一遍。
 */
export function localShellTransport(shell: string): RemoteTransport {
  return {
    kind: 'local',
    label: shell,
    spawnShell: () => spawn(shell, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }),
  };
}

/**
 * 远程没有文件监听。改动发生在应用自己手里的时候（AI 写文件、跑命令，文件面板的操作）由应用主动说一声，
 * 攒一小会儿再发：AI 连着改几个文件、跑几条命令时，界面只刷新一次（每次刷新 Git 状态都是一次新的连接）。
 */
export class RemoteChangeBatcher {
  private readonly pending = new Map<string, { paths: Set<string>; all: boolean; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    /** paths 为空数组表示「不知道哪些变了」 */
    private readonly flush: (projectId: string, paths: string[]) => void,
    private readonly delayMs = 800,
  ) {}

  /** 不给 paths（或给空的）表示不知道哪些变了，比如刚跑完一条命令 */
  add(projectId: string, paths?: string[]): void {
    const old = this.pending.get(projectId);
    if (old) clearTimeout(old.timer);
    const entry = { paths: old?.paths ?? new Set<string>(), all: (old?.all ?? false) || !paths?.length, timer: setTimeout(() => this.fire(projectId), this.delayMs) };
    for (const p of paths ?? []) entry.paths.add(p);
    this.pending.set(projectId, entry);
  }

  private fire(projectId: string): void {
    const entry = this.pending.get(projectId);
    if (!entry) return;
    this.pending.delete(projectId);
    this.flush(projectId, entry.all ? [] : [...entry.paths]);
  }

  dispose(): void {
    for (const e of this.pending.values()) clearTimeout(e.timer);
    this.pending.clear();
  }
}

/** 包一层文件接口：写操作成功后报出改了哪些文件（项目相对路径；项目外的不报路径） */
export function withChangeNotice(fs: GuardedFs, root: string, changed: (paths: string[] | undefined) => void): GuardedFs {
  const rel = (p: string): string | null => {
    const r = posix.relative(root, posix.resolve(root, p));
    return r === '' || r === '..' || r.startsWith('../') ? null : r;
  };
  const report = (...paths: string[]): void => {
    const rels = paths.map(rel);
    changed(rels.every((r): r is string => r !== null) ? rels : undefined);
  };
  // 文件接口是类的实例，方法在原型上：用 Object.create 才能把没改写的方法（包括可选的 readMany）原样带过来
  const wrapped: GuardedFs = Object.create(fs) as GuardedFs;
  const after = async <T>(run: Promise<T>, ...paths: string[]): Promise<T> => {
    const r = await run;
    report(...paths);
    return r;
  };
  wrapped.writeText = (p, content) => after(fs.writeText(p, content), p);
  wrapped.writeBytes = (p, data) => after(fs.writeBytes(p, data), p);
  wrapped.mkdir = (dir) => after(fs.mkdir(dir), dir);
  wrapped.remove = (p) => after(fs.remove(p), p);
  wrapped.rename = (from, to) => after(fs.rename(from, to), from, to);
  return wrapped;
}

/** 包一层执行器：每条命令结束后说一声。命令改了哪些文件不知道，所以不带路径 */
export function withRunNotice(exec: SandboxExecutor, done: () => void): SandboxExecutor {
  return {
    level: exec.level,
    run: (command, opts, signal) =>
      (async function* () {
        try {
          yield* exec.run(command, opts, signal);
        } finally {
          done();
        }
      })(),
  };
}
