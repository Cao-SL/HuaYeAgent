import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { PathViolationError, type ExecEvent, type ExecOptions, type SandboxExecutor } from '@huaye/shared';
import { FIXED_ENV } from '../env';
import { DEFAULT_MAX_OUTPUT_BYTES, killProcessTree, runProcess } from '../process-runner';
import { RemoteFsError } from './frame';
import { LINE_BREAKS } from './quote';
import { execScript, remoteContext, type RemoteContext } from './script';
import type { RemoteSession } from './session';
import type { RemoteTransport } from './transport';

export interface RemoteExecutorOptions {
  transport: RemoteTransport;
  /** 用来检查工作目录、结束远程进程 */
  session: RemoteSession;
  /** 命令 cwd 必须位于其中之一；空数组表示拒绝一切执行 */
  allowedRoots: string[];
  /** 默认 true：用远程用户的登录 shell 执行，PATH 才和用户平时一致 */
  loginShell?: boolean;
  defaultMaxOutputBytes?: number;
}

/** 结束命令时，还不知道远程进程号的话最多再等这么久 */
const PID_WAIT_MS = 1000;
/** 等远程确认结束请求的时间；网络已经断了时不能一直占着调用方 */
const KILL_WAIT_MS = 3000;

/**
 * 去掉一路输出里标记行以及它之前的内容。标记之前是 ssh 的提示、登录横幅、远程启动文件打印的问候语，
 * 不是命令的输出。标记可能和后面的输出粘在同一块里，也可能被切成几块。
 * 一直没有等到标记（没连上）时原样交还，里面有失败的原因。
 */
export class MarkerFilter {
  private held = '';
  private passed = false;
  private readonly needle: string;

  constructor(marker: string) {
    this.needle = `\n${marker}`;
  }

  push(data: string): string {
    if (this.passed) return data;
    this.held += data;
    const at = this.held.indexOf(this.needle);
    if (at < 0) return '';
    const end = this.held.indexOf('\n', at + this.needle.length);
    if (end < 0) return '';
    const rest = this.held.slice(end + 1);
    this.passed = true;
    this.held = '';
    return rest;
  }

  flush(): string {
    const rest = this.held;
    this.held = '';
    return rest;
  }
}

/** 标记行和它之前的提示、横幅不该占用调用方给的输出额度，读取时多留出这么多 */
const PREAMBLE_ALLOWANCE = 16 * 1024;

/** 对去掉标记之后的输出执行字节上限 */
class OutputLimit {
  truncated = false;
  private used = 0;

  constructor(readonly max: number) {}

  take(data: string): string {
    if (this.truncated) return '';
    const buf = Buffer.from(data, 'utf8');
    if (this.used + buf.length <= this.max) {
      this.used += buf.length;
      return data;
    }
    this.truncated = true;
    // 切在多字节字符中间时，解码器会丢掉不完整的那个字符
    return new StringDecoder('utf8').write(buf.subarray(0, this.max - this.used));
  }
}

interface RemotePid {
  pid: string;
  pgid: string;
}

/** 从标准错误的原始字节里找进程号。不能等消费方来取：它取得慢的时候，超时也要能结束进程 */
function watchPid(child: ChildProcess, marker: string): Promise<RemotePid> {
  return new Promise((resolve) => {
    let seen = '';
    const onData = (b: Buffer) => {
      seen += b.toString('latin1');
      const m = new RegExp(`\\n${marker} (\\d+) (\\d+)\\n`).exec(seen);
      if (!m) return;
      child.stderr?.off('data', onData);
      resolve({ pid: m[1]!, pgid: m[2]! });
    };
    child.stderr?.on('data', onData);
  });
}

function timeout(ms: number): { promise: Promise<null>; cancel: () => void } {
  let timer: NodeJS.Timeout;
  const promise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

async function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  const t = timeout(ms);
  try {
    return await Promise.race([p, t.promise]);
  } finally {
    t.cancel();
  }
}

/**
 * 在远程执行命令：每条命令单独启动一个 ssh / wsl.exe，互不影响，可以并发，也可以单独结束。
 * 和宿主机执行器一样只限制工作目录，命令本身有远程用户的全部权限。
 * 本机的环境变量不带到远程；只带固定的那几个（关掉颜色、分页和交互提示）和调用方给的。
 */
export class RemoteExecutor implements SandboxExecutor {
  readonly level = 'remote' as const;
  private readonly context: RemoteContext;

  constructor(private readonly opts: RemoteExecutorOptions) {
    const roots = opts.allowedRoots.map((r) => {
      if (!posix.isAbsolute(r)) throw new Error(`根目录必须是远程的绝对路径：${r}`);
      return posix.normalize(r);
    });
    this.context = remoteContext({ sensitive: [], read: roots, write: [], roots });
  }

  run(command: string, opts: ExecOptions, signal: AbortSignal): AsyncIterable<ExecEvent> {
    return this.runImpl(command, opts, signal);
  }

  private async resolveCwd(cwd: string): Promise<string> {
    // 相对路径没有可靠的基准：用本机的 path 补全，在 Windows 上会变成带盘符的路径
    if (!posix.isAbsolute(cwd) || LINE_BREAKS.test(cwd)) throw new PathViolationError(cwd, `命令工作目录不在允许范围内：${cwd}`);
    try {
      return (await this.opts.session.call('hy_cwd', [this.context.id, posix.normalize(cwd)], { context: this.context })).toString('utf8');
    } catch (e) {
      if (e instanceof RemoteFsError && e.code === 'EVIOLATION') throw new PathViolationError(cwd, `命令工作目录不在允许范围内：${cwd}`);
      if (e instanceof RemoteFsError && e.code === 'ENOENT') throw new Error(`命令工作目录不存在：${cwd}`);
      throw e;
    }
  }

  private async *runImpl(command: string, opts: ExecOptions, signal: AbortSignal): AsyncGenerator<ExecEvent> {
    const cwd = await this.resolveCwd(opts.cwd);
    const marker = randomBytes(32).toString('hex');
    const script = execScript({ marker, cwd, env: { ...FIXED_ENV, ...(opts.env ?? {}) }, command, loginShell: this.opts.loginShell ?? true });

    let pid: Promise<RemotePid> | undefined;
    let killing: Promise<void> | undefined;
    const limit = new OutputLimit(opts.maxOutputBytes ?? this.opts.defaultMaxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    const filters = { stdout: new MarkerFilter(marker), stderr: new MarkerFilter(marker) };
    try {
      for await (const ev of runProcess({
        file: this.opts.transport.label,
        args: [],
        spawnOptions: {},
        timeoutMs: opts.timeoutMs,
        maxOutputBytes: limit.max + PREAMBLE_ALLOWANCE,
        signal,
        // 启动参数由传输决定；这里多接一路标准输入，把脚本送进去
        spawn: () => {
          const child = this.opts.transport.spawnShell();
          pid = watchPid(child, marker);
          // 进程先退出时写入会报 EPIPE，原因由退出码和标准错误体现
          child.stdin?.on('error', () => undefined);
          child.stdin?.end(script);
          return child;
        },
        kill: (child) => {
          killing = this.kill(child, pid);
        },
      })) {
        if (ev.type !== 'exit') {
          const data = limit.take(filters[ev.type].push(ev.data));
          if (data) yield { type: ev.type, data };
          continue;
        }
        for (const type of ['stdout', 'stderr'] as const) {
          const data = limit.take(filters[type].flush());
          if (data) yield { type, data };
        }
        // 先等结束请求送到，再报告命令已结束：调用方收到 exit 之后可能马上关掉会话
        if (killing) await within(killing, KILL_WAIT_MS);
        yield { ...ev, truncated: ev.truncated || limit.truncated };
      }
    } finally {
      if (killing) await within(killing, KILL_WAIT_MS);
    }
  }

  /**
   * 结束本机的 ssh / wsl.exe，并在远程按进程组结束命令：远程没有终端时，本机断开不保证远程的进程退出。
   * 还不知道进程号时稍等一下再断开，否则刚启动的命令会留在远程没人管。
   */
  private async kill(child: ChildProcess, pid: Promise<RemotePid> | undefined): Promise<void> {
    const exited = new Promise<null>((resolve) => child.once('exit', () => resolve(null)));
    const target = pid ? await within(Promise.race([pid, exited]), PID_WAIT_MS) : null;
    killProcessTree(child);
    if (!target) return;
    await this.opts.session.call('hy_kill', [target.pid, target.pgid]).catch(() => undefined);
  }
}
