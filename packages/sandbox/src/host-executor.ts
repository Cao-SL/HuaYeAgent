import { spawn as nodeSpawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { PathViolationError, type ExecEvent, type ExecOptions, type SandboxExecutor } from '@huaye/shared';
import { sanitizeEnv } from './env';
import { isWithin, realpathNearest, realRoots, touchesForeignHost } from './path-guard';
import { DEFAULT_MAX_OUTPUT_BYTES, killProcessTree, runProcess, type SpawnFn } from './process-runner';
import { detectShell, shellArgs, type ShellInfo } from './shell';

export interface HostRestrictedExecutorOptions {
  /** 命令 cwd 必须位于其中之一；空数组表示拒绝一切执行 */
  allowedRoots: string[];
  /** 覆盖自动探测的 shell */
  shell?: ShellInfo;
  /** 名字像密钥但仍需传给子进程的环境变量 */
  envAllowlist?: string[];
  /** 继承的环境变量来源，默认 process.env */
  baseEnv?: NodeJS.ProcessEnv;
  /** ExecOptions 未指定 maxOutputBytes 时的默认值 */
  defaultMaxOutputBytes?: number;
  /** 测试注入 */
  spawn?: SpawnFn;
}

/**
 * 宿主机受限执行：子进程 + cwd 锁定 + 环境变量清洗 + 超时 / 输出上限。
 * 只防误操作，不防恶意代码（命令本身仍有宿主机权限），真正的隔离用 DockerExecutor。
 */
export class HostRestrictedExecutor implements SandboxExecutor {
  readonly level = 'host-restricted' as const;
  readonly shell: ShellInfo;
  private readonly spawnFn: SpawnFn;

  constructor(private readonly opts: HostRestrictedExecutorOptions) {
    this.shell = opts.shell ?? detectShell();
    this.spawnFn = opts.spawn ?? nodeSpawn;
  }

  run(command: string, opts: ExecOptions, signal: AbortSignal): AsyncIterable<ExecEvent> {
    return this.runImpl(command, opts, signal);
  }

  private async *runImpl(command: string, opts: ExecOptions, signal: AbortSignal): AsyncGenerator<ExecEvent> {
    // 工作目录可能是模型给的；别的主机上的网络路径连解析都不行（见 touchesForeignHost）
    if (await touchesForeignHost(opts.cwd, this.opts.allowedRoots)) {
      throw new PathViolationError(opts.cwd, `命令工作目录不在允许范围内：${opts.cwd}`);
    }
    const cwd = await realpathNearest(opts.cwd);
    const roots = await realRoots(this.opts.allowedRoots);
    if (!roots.some((r) => isWithin(cwd, r))) {
      throw new PathViolationError(opts.cwd, `命令工作目录不在允许范围内：${opts.cwd}`);
    }
    const st = await fsp.stat(cwd).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`命令工作目录不存在：${opts.cwd}`);

    const env = sanitizeEnv(this.opts.baseEnv ?? process.env, { allowlist: this.opts.envAllowlist, extra: opts.env });
    const posix = process.platform !== 'win32';
    yield* runProcess({
      file: this.shell.path,
      args: shellArgs(this.shell, command),
      spawnOptions: {
        cwd,
        env,
        // POSIX 下让子进程自成进程组，才能用 kill(-pid) 一次杀掉整棵树；Windows 下 detached 会弹出新控制台
        detached: posix,
      },
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: opts.maxOutputBytes ?? this.opts.defaultMaxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      signal,
      spawn: this.spawnFn,
      kill: (child) => killProcessTree(child),
    });
  }
}
