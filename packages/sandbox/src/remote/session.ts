import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { killProcessTree } from '../process-runner';
import { classifyConnectError, decodeClientOutput, RemoteConnectFailure, spawnFailure } from './connect-error';
import { decodeResponse, FrameParser, type Frame } from './frame';
import { quoteLineArg } from './quote';
import { sessionScript, type RemoteContext } from './script';
import type { RemoteTransport } from './transport';

export interface RemoteSessionOptions {
  transport: RemoteTransport;
  /** 请求连续这么久没有任何进展（没收到回应，也没送出内容）就算超时，默认 30 秒 */
  requestTimeoutMs?: number;
  /** 等待连接就绪的时间，默认 30 秒（ssh 自己的 ConnectTimeout 是 15 秒，留出认证和启动 sh 的时间） */
  connectTimeoutMs?: number;
  /** 远程的文件名是否不分大小写；默认按系统判断 */
  caseInsensitive?: boolean;
}

export interface RemoteCallOptions {
  /** 这次请求要用到的根目录和敏感目录 */
  context?: RemoteContext;
  /** 在请求之前执行的 sh 代码，每项一行，不产生回应（写入时分块送内容） */
  before?: string[];
  /** 回应是纯文本而不是 base64：远程缺 base64 时也要能问出缺什么 */
  plain?: boolean;
  /** 删除、移动、查找整个目录这类请求，执行过程中没有输出，超时放宽到 10 倍 */
  slow?: boolean;
}

interface Job {
  fn: string;
  args: string[];
  opts: RemoteCallOptions;
  resolve: (data: Buffer) => void;
  reject: (e: Error) => void;
}

interface Connection {
  child: ChildProcess;
  parser: FrameParser;
  ready: boolean;
  missing: string[];
  /** 已经在这个进程里定义过的 context */
  contexts: Set<string>;
  seq: number;
  errors: Buffer[];
  errorBytes: number;
  timer?: NodeJS.Timeout;
  exited: Promise<void>;
}

/** 只为报错保留客户端输出的开头一段 */
const MAX_ERROR_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
/** 关闭时先等 sh 自己退出（它要清理临时文件），过了这么久再强制结束 */
const CLOSE_GRACE_MS = 2000;

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

export class RemoteSessionError extends Error {
  constructor(
    message: string,
    public readonly reason: 'timeout' | 'disconnected' | 'closed' | 'missing-commands',
  ) {
    super(message);
    this.name = 'RemoteSessionError';
  }
}

/**
 * 一条常驻的远程 sh，一问一答。请求按顺序排队，一次只有一个在执行。
 *
 * 超时或断线后整条会话作废：回应和请求已经对不上了，没法只放弃其中一个。在途和排队的请求都报错
 * （网络不通时让排队的逐个重连，每个都要再等一次超时），之后的新请求会重新连接。
 */
export class RemoteSession {
  private readonly queue: Job[] = [];
  private active: Job | null = null;
  private conn: Connection | null = null;
  private closed = false;

  constructor(private readonly opts: RemoteSessionOptions) {}

  get transport(): RemoteTransport {
    return this.opts.transport;
  }

  /** 当前会话进程的进程号，没有连接时为 undefined */
  get pid(): number | undefined {
    return this.conn?.child.pid;
  }

  /** 当前连接上缺少的必需命令 */
  get missingCommands(): string[] {
    return this.conn ? [...this.conn.missing] : [];
  }

  /** 调用远程的一个函数，返回它的数据。远程报错时抛 RemoteFsError */
  call(fn: string, args: string[], opts: RemoteCallOptions = {}): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      if (this.closed) {
        reject(new RemoteSessionError('远程会话已关闭', 'closed'));
        return;
      }
      this.queue.push({ fn, args, opts, resolve, reject });
      this.pump();
    });
  }

  /** 关闭会话。之后的请求都会报错 */
  async close(): Promise<void> {
    this.closed = true;
    const conn = this.conn;
    this.drop(new RemoteSessionError('远程会话已关闭', 'closed'), false);
    if (!conn) return;
    conn.child.stdin?.end();
    const timer = setTimeout(() => killProcessTree(conn.child), CLOSE_GRACE_MS);
    await conn.exited;
    clearTimeout(timer);
  }

  private pump(): void {
    if (this.active || this.queue.length === 0) return;
    // 空闲时进程已经退出、但断开的事件还没处理到：直接重连，不让这个请求白白失败
    if (this.conn && hasExited(this.conn.child)) {
      this.stopTimer(this.conn);
      this.conn = null;
    }
    this.active = this.queue.shift()!;
    if (!this.conn) {
      this.connect();
    } else if (this.conn.ready) {
      this.send(this.conn);
    }
  }

  private connect(): void {
    const { transport } = this.opts;
    let child: ChildProcess;
    try {
      child = transport.spawnShell();
    } catch (e) {
      this.drop(new RemoteConnectFailure(transport.label, spawnFailure(transport.kind, e)), false);
      return;
    }
    const marker = randomBytes(32).toString('hex');
    let onExited!: () => void;
    const conn: Connection = {
      child,
      parser: new FrameParser(marker),
      ready: false,
      missing: [],
      contexts: new Set(),
      seq: 0,
      errors: [],
      errorBytes: 0,
      exited: new Promise((r) => (onExited = r)),
    };
    this.conn = conn;

    child.once('error', (e) => {
      onExited();
      this.fail(conn, new RemoteConnectFailure(transport.label, spawnFailure(transport.kind, e)));
    });
    child.once('close', (code) => {
      onExited();
      this.onGone(conn, code);
    });
    // 断开后还有别的进程占着管道时等不到 close，这里给一点时间收完报错就当作断开
    child.once('exit', (code) => {
      onExited();
      setTimeout(() => this.onGone(conn, code), 500).unref();
    });
    // 进程先退出时写入会报 EPIPE，原因由 close 事件统一处理
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (b: Buffer) => this.keepError(conn, b));
    child.stdout?.on('data', (b: Buffer) => {
      if (this.conn !== conn) return;
      this.touch(conn);
      for (const frame of conn.parser.push(b)) this.onFrame(conn, frame);
    });
    this.touch(conn);
    child.stdin?.write(sessionScript({ marker, caseInsensitive: this.opts.caseInsensitive }));
  }

  private keepError(conn: Connection, b: Buffer): void {
    if (conn.errorBytes >= MAX_ERROR_BYTES) return;
    conn.errors.push(b.subarray(0, MAX_ERROR_BYTES - conn.errorBytes));
    conn.errorBytes += b.length;
  }

  private onGone(conn: Connection, code: number | null): void {
    if (this.conn !== conn) return;
    const { transport } = this.opts;
    const stderr = Buffer.concat(conn.errors);
    if (!conn.ready) {
      // wsl.exe 有的报错写在标准输出里。两路分开解码：编码可能不一样
      const text = [stderr, conn.parser.pending().subarray(0, MAX_ERROR_BYTES)].map(decodeClientOutput).join('\n');
      this.fail(conn, new RemoteConnectFailure(transport.label, classifyConnectError(transport.kind, text, code)));
      return;
    }
    const detail = transport.kind === 'local' ? '' : decodeClientOutput(stderr).trim();
    this.fail(conn, new RemoteSessionError(`与 ${transport.label} 的连接断开了${detail ? `：${detail}` : ''}`, 'disconnected'));
  }

  private onFrame(conn: Connection, frame: Frame): void {
    if (!conn.ready) {
      const [word, ...missing] = frame.tag.split(' ');
      if (word !== 'ready') return;
      // 就绪之前的内容是远程启动文件打印的问候语之类，不要
      conn.ready = true;
      conn.missing = missing;
      this.stopTimer(conn);
      // 登录时的横幅和提示也在标准错误里，不是之后断线的原因
      conn.errors = [];
      conn.errorBytes = 0;
      if (this.active) this.send(conn);
      return;
    }
    const job = this.active;
    if (!job || frame.tag !== String(conn.seq)) return;
    this.stopTimer(conn);
    this.active = null;
    try {
      job.resolve(job.opts.plain ? frame.body : decodeResponse(frame.body));
    } catch (e) {
      job.reject(e instanceof Error ? e : new Error(String(e)));
    }
    this.pump();
  }

  private send(conn: Connection): void {
    const job = this.active!;
    if (conn.missing.length > 0 && !job.opts.plain) {
      this.active = null;
      job.reject(new RemoteSessionError(`${this.opts.transport.label} 上缺少必需的命令：${conn.missing.join('、')}`, 'missing-commands'));
      this.pump();
      return;
    }
    const lines: string[] = [];
    const { context } = job.opts;
    try {
      if (context && !conn.contexts.has(context.id)) lines.push(context.script);
      lines.push(...(job.opts.before ?? []));
      conn.seq += 1;
      lines.push(`${job.opts.plain ? 'hy_raw' : 'hy_req'} ${conn.seq} ${[job.fn, ...job.args.map(quoteLineArg)].join(' ')}`);
    } catch (e) {
      this.active = null;
      job.reject(e instanceof Error ? e : new Error(String(e)));
      this.pump();
      return;
    }
    if (context) conn.contexts.add(context.id);
    this.touch(conn);
    for (const line of lines) {
      // 大文件在慢的连接上要传很久，只要还在往外送就不算超时
      conn.child.stdin?.write(`${line}\n`, () => {
        if (this.active === job) this.touch(conn);
      });
    }
  }

  private touch(conn: Connection): void {
    if (this.conn !== conn) return;
    this.stopTimer(conn);
    if (conn.ready && !this.active) return;
    const ms = conn.ready ? (this.opts.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS) * (this.active?.opts.slow ? 10 : 1) : (this.opts.connectTimeoutMs ?? DEFAULT_TIMEOUT_MS);
    conn.timer = setTimeout(() => this.onTimeout(conn), ms);
  }

  private stopTimer(conn: Connection): void {
    clearTimeout(conn.timer);
    conn.timer = undefined;
  }

  private onTimeout(conn: Connection): void {
    const { transport } = this.opts;
    this.fail(
      conn,
      conn.ready
        ? new RemoteSessionError(`${transport.label} 没有响应，请求超时`, 'timeout')
        : new RemoteConnectFailure(transport.label, { kind: 'unreachable', detail: '连接超时' }),
    );
  }

  private fail(conn: Connection, error: Error): void {
    if (this.conn !== conn) return;
    this.drop(error, true);
  }

  /** 丢弃当前连接，在途和排队的请求都报错 */
  private drop(error: Error, kill: boolean): void {
    const conn = this.conn;
    this.conn = null;
    if (conn) {
      this.stopTimer(conn);
      if (kill && !hasExited(conn.child) && conn.child.pid !== undefined) killProcessTree(conn.child);
    }
    const jobs = this.active ? [this.active, ...this.queue] : [...this.queue];
    this.active = null;
    this.queue.length = 0;
    for (const job of jobs) job.reject(error);
  }
}

export function createRemoteSession(opts: RemoteSessionOptions): RemoteSession {
  return new RemoteSession(opts);
}
