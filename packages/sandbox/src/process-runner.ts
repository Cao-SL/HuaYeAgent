import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { ExecEvent } from '@huaye/shared';
import { system32 } from './win-program';

export type SpawnFn = (file: string, args: string[], options: SpawnOptions) => ChildProcess;

export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
/** 杀进程后最多等这么久让 close 事件到来，之后强制结束（孙进程占住管道时） */
const KILL_GRACE_MS = 3000;

/** 杀掉整个进程树：Windows 用 taskkill /T，POSIX 杀 detached 进程组。 */
export function killProcessTree(child: ChildProcess, spawnFn: SpawnFn = nodeSpawn): void {
  const pid = child.pid;
  if (pid === undefined) {
    child.kill('SIGKILL');
    return;
  }
  if (process.platform === 'win32') {
    const alive = (): boolean => (child.exitCode ?? null) === null && (child.signalCode ?? null) === null;
    // taskkill 报失败而进程还活着时再试一次，仍不行至少结束直接子进程：原来只管它起没起来，不看结果，
    // 失败了整棵树就一直活着（开发服务器停不掉、端口和目录一直被占）。
    // Windows arm64 的 CI 上出过两次「停止之后目录还被占着」，没能重现、也没能确认就是这个原因，这里是按最可能的情形做的防备
    const attempt = (retries: number): void => {
      try {
        const killer = spawnFn(system32('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.once('error', () => child.kill('SIGKILL'));
        killer.once('exit', (code) => {
          if (code === 0 || !alive()) return;
          if (retries > 0) attempt(retries - 1);
          else child.kill('SIGKILL');
        });
      } catch {
        child.kill('SIGKILL');
      }
    };
    attempt(1);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export interface RunProcessOptions {
  file: string;
  args: string[];
  spawnOptions: SpawnOptions;
  timeoutMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
  spawn: SpawnFn;
  /** 终止进程（及其子孙）；默认 killProcessTree */
  kill?: (child: ChildProcess) => void;
}

/** 单生产者单消费者的异步队列 */
class EventQueue<T> {
  private items: T[] = [];
  private waiter: (() => void) | null = null;

  push(item: T): void {
    this.items.push(item);
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  async next(): Promise<T> {
    while (this.items.length === 0) {
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
    return this.items.shift()!;
  }
}

/**
 * 启动子进程并把输出转成 ExecEvent 流。
 * 关键点：stdin 关闭（交互式命令会立即读到 EOF 而不是挂住）；按 UTF-8 增量解码（多字节字符跨 chunk 不乱码）；
 * 超时 / 中止 / 消费方提前退出时都杀整个进程树。
 */
export async function* runProcess(o: RunProcessOptions): AsyncGenerator<ExecEvent> {
  if (o.signal.aborted) {
    yield { type: 'exit', code: null, signal: 'SIGKILL', timedOut: false, truncated: false };
    return;
  }

  const queue = new EventQueue<ExecEvent>();
  const kill = o.kill ?? ((c: ChildProcess) => killProcessTree(c));
  let child: ChildProcess;
  try {
    child = o.spawn(o.file, o.args, { ...o.spawnOptions, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (e) {
    yield { type: 'stderr', data: `无法启动进程：${e instanceof Error ? e.message : String(e)}\n` };
    yield { type: 'exit', code: 127, signal: null, timedOut: false, truncated: false };
    return;
  }

  let finished = false;
  let killed = false;
  let timedOut = false;
  let truncated = false;
  let bytes = 0;
  let timer: NodeJS.Timeout | undefined;
  let graceTimer: NodeJS.Timeout | undefined;

  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };

  const finish = (code: number | null, signal: string | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearTimeout(graceTimer);
    o.signal.removeEventListener('abort', onAbort);
    if (!truncated) {
      for (const type of ['stdout', 'stderr'] as const) {
        const rest = decoders[type].end();
        if (rest) queue.push({ type, data: rest });
      }
    }
    queue.push({
      type: 'exit',
      code: killed ? null : code,
      signal: killed ? 'SIGKILL' : signal,
      timedOut,
      truncated,
    });
  };

  const terminate = () => {
    if (finished || killed) return;
    killed = true;
    try {
      kill(child);
    } catch {
      child.kill('SIGKILL');
    }
    graceTimer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(null, 'SIGKILL');
    }, KILL_GRACE_MS);
  };

  function onAbort() {
    terminate();
  }

  const onData = (type: 'stdout' | 'stderr') => (chunk: Buffer) => {
    // 已发起终止后的输出丢弃：Windows 上 taskkill 逐个结束进程树，先死的子进程会让父 shell 短暂继续执行后续命令
    if (truncated || finished || killed) return;
    let buf = chunk;
    if (bytes + buf.length > o.maxOutputBytes) {
      buf = buf.subarray(0, Math.max(0, o.maxOutputBytes - bytes));
      truncated = true;
    }
    bytes += buf.length;
    const text = decoders[type].write(buf);
    if (text) queue.push({ type, data: text });
  };

  child.stdout?.on('data', onData('stdout'));
  child.stderr?.on('data', onData('stderr'));
  child.on('error', (err) => {
    queue.push({ type: 'stderr', data: `无法启动进程：${err.message}\n` });
    finish(127, null);
  });
  child.on('close', (code, signal) => finish(code, signal));

  if (o.timeoutMs > 0 && Number.isFinite(o.timeoutMs)) {
    timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, o.timeoutMs);
  }
  o.signal.addEventListener('abort', onAbort, { once: true });

  try {
    for (;;) {
      const ev = await queue.next();
      yield ev;
      if (ev.type === 'exit') return;
    }
  } finally {
    // 消费方提前 break / return 时不留下孤儿进程
    if (!finished) {
      terminate();
    }
  }
}
