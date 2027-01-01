import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { HELPER_BOOTSTRAP, HELPER_SCRIPT } from './helper-script';

/** 辅助进程对外只有这几样，测试里用假的替换 */
export interface HelperProcess {
  stdin: { write(data: string): unknown; end(): unknown; on(event: 'error', cb: (e: Error) => void): unknown };
  stdout: { on(event: 'data', cb: (chunk: Buffer) => void): unknown };
  on(event: 'exit' | 'error', cb: (arg?: unknown) => void): unknown;
  kill(): unknown;
}

export interface ComputerHelperOptions {
  spawn?: () => HelperProcess;
  /** 这么久没有请求就结束辅助进程，下次用到再启动 */
  idleMs?: number;
  /** 启动（含编译那段 C#）最多等多久 */
  startTimeoutMs?: number;
}

/** 辅助进程给出的错误代码（gone、minimized、changed…）；调用方按代码换成给模型看的话 */
export class HelperError extends Error {
  constructor(
    readonly code: string,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'HelperError';
  }
}

/** 与循环里取消时用的错误同名，上层据此当作「被停止」而不是「出错」 */
function cancelled(): Error {
  return Object.assign(new Error('cancelled'), { name: 'AbortError' });
}

const Reply = z.object({ id: z.number().optional(), ok: z.boolean().optional(), ready: z.boolean().optional(), error: z.string().nullish(), detail: z.string().optional() }).passthrough();

/** 系统自带的 Windows PowerShell。写绝对路径：不按 PATH 找，免得被同名的程序顶替 */
function systemPowerShell(): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function spawnPowerShell(): HelperProcess {
  // 启动参数里只有固定的引导命令；脚本和之后的请求都走标准输入
  return spawn(systemPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', HELPER_BOOTSTRAP], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

/** 请求只用 ASCII：标准输入那头按控制台的代码页解码，中文会坏 */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

interface Running {
  proc: HelperProcess;
  ready: Promise<void>;
  /** 启动没成时让 ready 以这个原因结束 */
  failStart(e: Error): void;
  waiters: Map<number, { resolve(v: Record<string, unknown>): void; reject(e: Error): void }>;
  dead: boolean;
}

/**
 * 常驻的辅助进程：一行一个 JSON 请求，一行一个 JSON 回应（ADR 0005 §3）。
 * 请求一个一个发；超时或进程没了就丢掉这个进程，下一次请求重新启动。
 */
export class ComputerHelper {
  private running: Running | null = null;
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly spawnHelper: () => HelperProcess;
  private readonly idleMs: number;
  private readonly startTimeoutMs: number;

  constructor(opts: ComputerHelperOptions = {}) {
    this.spawnHelper = opts.spawn ?? spawnPowerShell;
    this.idleMs = opts.idleMs ?? 5 * 60_000;
    this.startTimeoutMs = opts.startTimeoutMs ?? 30_000;
  }

  /**
   * 发一个请求，等它的回应。回应里 ok 不为真时抛 HelperError。
   * signal 取消时直接结束辅助进程，以 AbortError 结束：它正在输入文字的话，只有这样能马上断掉。
   * 每次发出去的按下和松开是成对的一批，不会留下按着不放的键。
   */
  request(op: string, args: Record<string, unknown> = {}, timeoutMs = 15_000, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const run = this.queue.then(() => this.send(op, args, timeoutMs, signal));
    this.queue = run.catch(() => undefined);
    return run;
  }

  dispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.drop(new Error('电脑操作的辅助进程已关闭'));
  }

  private async send(op: string, args: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw cancelled();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const r = this.running && !this.running.dead ? this.running : this.start();
    const onAbort = (): void => this.drop(cancelled(), r);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await r.ready;
      const id = this.nextId++;
      const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          r.waiters.delete(id);
          // 不知道它卡在哪一步，这个进程不能再用
          this.drop(new Error('电脑操作的辅助进程没有回应'), r);
          reject(new HelperError('timeout'));
        }, timeoutMs);
        r.waiters.set(id, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        });
        r.proc.stdin.write(`${asciiJson({ id, op, ...args })}\n`);
      });
      if (reply.ok !== true) throw new HelperError(typeof reply.error === 'string' ? reply.error : 'failed', typeof reply.detail === 'string' ? reply.detail : undefined);
      return reply;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.idleTimer = setTimeout(() => this.drop(new Error('idle')), this.idleMs);
      this.idleTimer.unref?.();
    }
  }

  private start(): Running {
    const proc = this.spawnHelper();
    const gate = { resolve: (): void => undefined, reject: (_e: Error): void => undefined };
    const ready = new Promise<void>((resolve, reject) => Object.assign(gate, { resolve, reject }));
    // 没人等的时候（启动失败发生在两次请求之间）不要变成未处理的拒绝
    ready.catch(() => undefined);
    const r: Running = { proc, ready, failStart: (e) => gate.reject(e), waiters: new Map(), dead: false };
    const startTimer = setTimeout(() => this.drop(new HelperError('start-timeout'), r), this.startTimeoutMs);
    startTimer.unref?.();
    const fail = (e: Error): void => {
      clearTimeout(startTimer);
      this.drop(e, r);
    };

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    proc.stdout.on('data', (chunk) => {
      buffer += decoder.write(chunk);
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg: z.infer<typeof Reply>;
        try {
          msg = Reply.parse(JSON.parse(line));
        } catch {
          continue;
        }
        if (msg.ready !== undefined) {
          clearTimeout(startTimer);
          if (msg.ready) gate.resolve();
          else fail(new HelperError('start-failed', msg.error ?? undefined));
          continue;
        }
        const w = msg.id === undefined ? undefined : r.waiters.get(msg.id);
        if (w && msg.id !== undefined) {
          r.waiters.delete(msg.id);
          w.resolve(msg);
        }
      }
    });
    proc.on('exit', () => fail(new HelperError('exited')));
    proc.on('error', (e) => fail(new HelperError('start-failed', e instanceof Error ? e.message : String(e))));
    // 进程已经没了还往里写会抛 EPIPE：当成进程退出处理
    proc.stdin.on('error', () => fail(new HelperError('exited')));

    proc.stdin.write(`${Buffer.from(HELPER_SCRIPT, 'utf8').toString('base64')}\n`);
    this.running = r;
    return r;
  }

  /** 丢掉一个辅助进程：等着它回应的请求全部以 reason 结束 */
  private drop(reason: Error, r: Running | null = this.running): void {
    if (!r || r.dead) return;
    r.dead = true;
    if (this.running === r) this.running = null;
    r.failStart(reason);
    for (const w of r.waiters.values()) w.reject(reason);
    r.waiters.clear();
    try {
      r.proc.stdin.end();
      r.proc.kill();
    } catch {
      // 已经退出了
    }
  }
}
