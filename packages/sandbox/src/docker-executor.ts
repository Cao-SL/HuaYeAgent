import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { PathViolationError, type ExecEvent, type ExecOptions, type SandboxExecutor } from '@huaye/shared';
import { FIXED_ENV } from './env';
import { isWithin, realpathNearest, toSlash, touchesForeignHost } from './path-guard';
import { DEFAULT_MAX_OUTPUT_BYTES, killProcessTree, runProcess, type SpawnFn } from './process-runner';
import { resolveProgram } from './win-program';

export const DEFAULT_DOCKER_IMAGE = 'node:22-bookworm';
export const CONTAINER_WORKSPACE = '/workspace';

/** 第 index 个（从 0 起）额外文件夹在容器里的位置。不用原来的名字：可能重名，也可能含命令里不好写的字符 */
export const containerExtraPath = (index: number): string => `/extra/${index + 1}`;

export interface DockerExecutorOptions {
  /** 以 bind mount 挂载到容器 /workspace 的宿主机目录 */
  workspaceRoot: string;
  /** 另外挂载到 containerExtraPath(i) 的宿主机目录；必须已存在，否则 Docker 会自行新建它 */
  extraRoots?: string[];
  image?: string;
  /** CPU 核数上限，默认 2 */
  cpus?: number;
  /** 内存上限（docker 语法），默认 2g */
  memory?: string;
  /** 进程数上限（防 fork bomb），默认 512 */
  pidsLimit?: number;
  /** docker 可执行文件，默认 docker */
  dockerPath?: string;
  /**
   * 容器内用户。默认 POSIX 宿主机上使用当前 uid:gid（避免产物归 root 所有）；
   * Windows / macOS 的 Docker Desktop 会自动处理文件归属，不设置。传 null 显式不设置。
   */
  user?: string | null;
  defaultMaxOutputBytes?: number;
  /** 容器内执行命令的 shell，默认 bash（镜像无 bash 时如 alpine 可设为 sh） */
  shell?: string;
  /** 追加到 docker run 的参数（置于镜像名之前） */
  extraArgs?: string[];
  /** 测试注入 */
  spawn?: SpawnFn;
}

/** 没指定工作目录时用的是应用的当前目录，从项目里启动应用时那就是项目，所以同样不能只给名字 */
const spawnDocker: SpawnFn = (file, args, options) => nodeSpawn(resolveProgram(file), args, options);

function defaultUser(): string | undefined {
  if (process.platform === 'win32' || process.platform === 'darwin') return undefined;
  const getuid = process.getuid?.bind(process);
  const getgid = process.getgid?.bind(process);
  return getuid && getgid ? `${getuid()}:${getgid()}` : undefined;
}

/**
 * Docker 容器执行。
 *
 * 取舍：每条命令一次性 `docker run --rm`，而不是每项目一个长期容器 + `docker exec`。
 *  - 优点：无需管理容器生命周期（应用崩溃不会遗留容器）、网络开关可按命令变化（--network 只能在创建容器时设置）、
 *    每条命令都是干净环境，实现简单可靠。
 *  - 代价：每条命令多 0.5~1 秒容器启动时间；容器内全局安装的东西不会保留（工作区文件经 bind mount 保留）。
 * 中止 / 超时时除了杀掉本地 docker CLI，还要 `docker kill <name>`，否则 --rm 容器会在后台继续运行。
 */
export class DockerExecutor implements SandboxExecutor {
  readonly level = 'docker' as const;
  private readonly spawnFn: SpawnFn;

  constructor(private readonly opts: DockerExecutorOptions) {
    this.spawnFn = opts.spawn ?? spawnDocker;
  }

  get image(): string {
    return this.opts.image ?? DEFAULT_DOCKER_IMAGE;
  }

  private async mounts(): Promise<Array<{ host: string; container: string }>> {
    const extra = (this.opts.extraRoots ?? []).map(async (r, i) => ({ host: await realpathNearest(r), container: containerExtraPath(i) }));
    return [{ host: await realpathNearest(this.opts.workspaceRoot), container: CONTAINER_WORKSPACE }, ...(await Promise.all(extra))];
  }

  /** 宿主机 cwd → 容器内路径；cwd 必须位于工作区或额外挂载的目录内。 */
  async containerCwd(hostCwd: string): Promise<string> {
    if (await touchesForeignHost(hostCwd, [this.opts.workspaceRoot, ...(this.opts.extraRoots ?? [])])) {
      throw new PathViolationError(hostCwd, `命令工作目录不在工作区内：${hostCwd}`);
    }
    const cwd = await realpathNearest(hostCwd);
    const mount = (await this.mounts()).find((m) => isWithin(cwd, m.host));
    if (!mount) throw new PathViolationError(hostCwd, `命令工作目录不在工作区内：${hostCwd}`);
    const rel = toSlash(path.relative(mount.host, cwd));
    return rel ? path.posix.join(mount.container, rel) : mount.container;
  }

  /** 生成 docker run 参数（导出便于测试与调试）。 */
  async buildRunArgs(command: string, opts: ExecOptions, containerName: string): Promise<string[]> {
    const workdir = await this.containerCwd(opts.cwd);
    const volumes = (await this.mounts()).flatMap((m) => ['-v', `${m.host}:${m.container}`]);
    const args = [
      'run',
      '--rm',
      '--init',
      '--name',
      containerName,
      '--label',
      'huaye.sandbox=1',
      '--network',
      opts.network ? 'bridge' : 'none',
      '--cpus',
      String(this.opts.cpus ?? 2),
      '--memory',
      this.opts.memory ?? '2g',
      '--pids-limit',
      String(this.opts.pidsLimit ?? 512),
      '--security-opt',
      'no-new-privileges',
      ...volumes,
      '-w',
      workdir,
    ];
    const user = this.opts.user === undefined ? defaultUser() : this.opts.user;
    if (user) args.push('--user', user);
    // 只传固定变量与调用方显式提供的变量，宿主机环境一概不进容器
    for (const [k, v] of Object.entries({ ...FIXED_ENV, ...(opts.env ?? {}) })) args.push('-e', `${k}=${v}`);
    args.push(...(this.opts.extraArgs ?? []), this.image, this.opts.shell ?? 'bash', '-c', command);
    return args;
  }

  run(command: string, opts: ExecOptions, signal: AbortSignal): AsyncIterable<ExecEvent> {
    return this.runImpl(command, opts, signal);
  }

  private async *runImpl(command: string, opts: ExecOptions, signal: AbortSignal): AsyncGenerator<ExecEvent> {
    const name = `huaye-sbx-${randomBytes(6).toString('hex')}`;
    const args = await this.buildRunArgs(command, opts, name);
    const docker = this.opts.dockerPath ?? 'docker';
    yield* runProcess({
      file: docker,
      args,
      spawnOptions: { env: process.env, detached: process.platform !== 'win32' },
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: opts.maxOutputBytes ?? this.opts.defaultMaxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      signal,
      spawn: this.spawnFn,
      kill: (child) => {
        try {
          const k = this.spawnFn(docker, ['kill', name], { stdio: 'ignore', windowsHide: true });
          k.on('error', () => undefined);
        } catch {
          // docker CLI 不可用时只能杀本地进程
        }
        killProcessTree(child);
      },
    });
  }
}

export interface DetectDockerOptions {
  dockerPath?: string;
  timeoutMs?: number;
  spawn?: SpawnFn;
}

/**
 * 检测 Docker 守护进程是否可用（CLI 存在、能连上 daemon，且运行 Linux 容器）。
 * Windows 上 Docker 可切到 Windows 容器模式，此时 alpine 等 Linux 镜像无法运行，命令会静默无输出，所以视为不可用。
 */
export async function detectDocker(opts: DetectDockerOptions = {}): Promise<{ available: boolean; version?: string }> {
  const ac = new AbortController();
  let stdout = '';
  let code: number | null = null;
  try {
    for await (const ev of runProcess({
      file: opts.dockerPath ?? 'docker',
      args: ['version', '--format', '{{.Server.Version}} {{.Server.Os}}'],
      spawnOptions: { env: process.env },
      timeoutMs: opts.timeoutMs ?? 5000,
      maxOutputBytes: 64 * 1024,
      signal: ac.signal,
      spawn: opts.spawn ?? spawnDocker,
    })) {
      if (ev.type === 'stdout') stdout += ev.data;
      else if (ev.type === 'exit') code = ev.code;
    }
  } catch {
    return { available: false };
  }
  const [version, os] = stdout.trim().split(/\s+/);
  // 旧版 CLI 不输出 Os 时按 Linux 处理，只有明确是其它系统才拒绝
  return code === 0 && version && (!os || os === 'linux') ? { available: true, version } : { available: false };
}
