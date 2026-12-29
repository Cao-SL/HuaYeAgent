import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExecutor } from '@huaye/sandbox';
import type { ExecEvent, ExecOptions, SandboxExecutor } from '@huaye/shared';
import { BackgroundTasks, BUFFER_CHARS, MAX_ENDED, MAX_RUNNING } from './background-tasks';

/** 由测试决定何时输出、何时结束；收到中止信号时像真正的执行器那样以 code null 结束 */
class FakeRun {
  private readonly queue: ExecEvent[] = [];
  private notify: (() => void) | null = null;
  constructor(
    readonly command: string,
    readonly opts: ExecOptions,
    readonly signal: AbortSignal,
  ) {
    signal.addEventListener('abort', () => this.emit({ type: 'exit', code: null, signal: 'SIGKILL' }));
  }
  emit(ev: ExecEvent): void {
    this.queue.push(ev);
    this.notify?.();
  }
  out(data: string): void {
    this.emit({ type: 'stdout', data });
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<ExecEvent> {
    for (;;) {
      while (!this.queue.length) await new Promise<void>((r) => (this.notify = r));
      const ev = this.queue.shift()!;
      yield ev;
      if (ev.type === 'exit') return;
    }
  }
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('BackgroundTasks', () => {
  let runs: FakeRun[];
  let exec: SandboxExecutor;
  let changed: ReturnType<typeof vi.fn<(cid: string) => void>>;
  let bg: BackgroundTasks;
  const start = (command = 'npm run dev', cid = 'c1') => bg.start({ conversationId: cid, command, exec, cwd: '/p' });

  beforeEach(() => {
    runs = [];
    exec = {
      level: 'host-restricted',
      run: (command, opts, signal) => {
        const r = new FakeRun(command, opts, signal);
        runs.push(r);
        return r;
      },
    };
    changed = vi.fn<(cid: string) => void>();
    bg = new BackgroundTasks(changed);
  });

  it('starts through the given executor and numbers tasks per conversation', () => {
    expect(start()).toMatchObject({ id: 'bg_1', status: 'running', command: 'npm run dev', tail: '' });
    expect(start('x').id).toBe('bg_2');
    expect(start('x', 'c2').id).toBe('bg_1');
    expect(runs[0]).toMatchObject({ command: 'npm run dev', opts: { cwd: '/p' } });
    expect(changed.mock.calls).toEqual([['c1'], ['c1'], ['c2']]);
    expect(bg.list('c1')).toHaveLength(2);
    expect(bg.list()).toHaveLength(3);
  });

  it('returns only new output on each read, and re-reads from since', async () => {
    const { id } = start();
    runs[0]!.out('一\n');
    runs[0]!.emit({ type: 'stderr', data: '二\n' });
    await flush();
    const first = bg.read('c1', id)!;
    expect(first).toMatchObject({ output: '一\n二\n', dropped: false, next: 4 });
    expect(bg.read('c1', id)!.output).toBe('');
    runs[0]!.out('三');
    await flush();
    // 界面读取不影响模型读到哪里
    expect(bg.output('c1', id)).toBe('一\n二\n三');
    expect(bg.read('c1', id)!.output).toBe('三');
    expect(bg.read('c1', id, { since: 2 })!.output).toBe('二\n三');
    expect(bg.read('c1', 'bg_9')).toBeNull();
    expect(bg.read('c2', id)).toBeNull();
  });

  it('strips ANSI sequences even when split across chunks', async () => {
    const { id } = start();
    runs[0]!.out('\x1b[32mok\x1b[0m \x1b]0;title\x07a\x1b[3');
    runs[0]!.emit({ type: 'stderr', data: 'E' });
    runs[0]!.out('1mb\r');
    runs[0]!.out('\nc');
    await flush();
    expect(bg.output('c1', id)).toBe('ok aEb\nc');
  });

  it('keeps only recent output and says when unread output was dropped', async () => {
    const { id } = start();
    runs[0]!.out('旧'.repeat(10));
    await flush();
    bg.read('c1', id);
    runs[0]!.out('a'.repeat(BUFFER_CHARS));
    runs[0]!.out('b'.repeat(BUFFER_CHARS));
    await flush();
    const r = bg.read('c1', id)!;
    expect(r.dropped).toBe(true);
    expect(r.output).toBe('b'.repeat(BUFFER_CHARS));
    expect(bg.list('c1')[0]!.tail).toHaveLength(4000);
    runs[0]!.out('c');
    await flush();
    expect(bg.read('c1', id)).toMatchObject({ output: 'c', dropped: false });
  });

  it.each([
    [{ type: 'exit', code: 0 }, 'exited', 0],
    [{ type: 'exit', code: 3 }, 'failed', 3],
    [{ type: 'exit', code: null, timedOut: true }, 'timed-out', null],
  ] as const)('maps %o to %s', async (ev, status, exitCode) => {
    const { id } = start();
    runs[0]!.emit(ev);
    await flush();
    expect(bg.get('c1', id)).toMatchObject({ status, exitCode, endedAt: expect.any(Number) as number });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('reports an executor that refuses to run as failed, with the reason as output', async () => {
    exec = {
      level: 'host-restricted',
      // eslint-disable-next-line require-yield -- 模拟启动前就抛错
      async *run() {
        throw new Error('目录不在允许范围内');
      },
    };
    const { id } = start();
    await flush();
    expect(bg.get('c1', id)).toMatchObject({ status: 'failed', exitCode: null, tail: '目录不在允许范围内\n' });
  });

  it('kill aborts once, waits for the end and is idempotent', async () => {
    const { id } = start();
    const abort = vi.fn();
    runs[0]!.signal.addEventListener('abort', abort);
    await Promise.all([bg.kill('c1', id), bg.kill('c1', id)]);
    expect(bg.get('c1', id)).toMatchObject({ status: 'killed', exitCode: null });
    await bg.kill('c1', id);
    await bg.kill('c1', 'bg_9');
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('limits how many run at once per conversation', async () => {
    for (let i = 0; i < MAX_RUNNING; i++) start();
    expect(() => start()).toThrow(/最多同时运行 8 个.*bg_1/);
    expect(start('x', 'c2').id).toBe('bg_1');
    await bg.kill('c1', 'bg_3');
    expect(start().id).toBe('bg_9');
  });

  it('stopAll stops one conversation or everything', async () => {
    start();
    start();
    start('x', 'c2');
    await bg.stopAll('c1');
    expect(bg.list().map((t) => t.status)).toEqual(['killed', 'killed', 'running']);
    await bg.stopAll();
    expect(bg.list('c2')[0]!.status).toBe('killed');
  });

  it('forget stops and drops the conversation without reusing ids', async () => {
    start();
    await bg.forget('c1');
    expect(runs[0]!.signal.aborted).toBe(true);
    expect(bg.list('c1')).toEqual([]);
    expect(start().id).toBe('bg_2');
  });

  it('keeps the most recent finished tasks and never drops running ones', async () => {
    start();
    for (let i = 0; i < MAX_ENDED + 2; i++) {
      start();
      runs.at(-1)!.emit({ type: 'exit', code: 0 });
      await flush();
    }
    const ids = bg.list('c1').map((t) => t.id);
    expect(ids).toHaveLength(MAX_ENDED + 1);
    expect(ids.slice(0, 2)).toEqual(['bg_1', 'bg_4']);
  });

  it('wait returns on output, on exit, on cancel, or after the time is up', async () => {
    const { id } = start();
    const settled = async (p: Promise<void>): Promise<boolean> => {
      let done = false;
      void p.then(() => (done = true));
      await flush();
      return done;
    };
    const output = bg.wait('c1', id, { ms: 60_000, output: true });
    const exit = bg.wait('c1', id, { ms: 60_000 });
    expect(await settled(output)).toBe(false);
    runs[0]!.out('x');
    await flush();
    expect(await settled(output)).toBe(true);
    expect(await settled(exit)).toBe(false);
    const ctrl = new AbortController();
    const cancelled = bg.wait('c1', id, { ms: 60_000, signal: ctrl.signal });
    ctrl.abort();
    expect(await settled(cancelled)).toBe(true);
    await bg.wait('c1', id, { ms: 5 });
    runs[0]!.emit({ type: 'exit', code: 0 });
    await flush();
    expect(await settled(exit)).toBe(true);
  });

  it('reminds about running tasks and ends the model has not seen', async () => {
    expect(bg.reminderFor('c1')).toBeNull();
    start('npm run dev');
    start('npm test');
    runs[1]!.emit({ type: 'exit', code: 1 });
    await flush();
    const text = bg.reminderFor('c1')!;
    expect(text).toContain('- bg_1（npm run dev）：正在运行');
    expect(text).toContain('- bg_2（npm test）：已失败，退出码 1');
    expect(bg.reminderFor('c1')).toBe(text);
    bg.read('c1', 'bg_2');
    expect(bg.reminderFor('c1')).not.toContain('bg_2');
    await bg.kill('c1', 'bg_1');
    expect(bg.reminderFor('c1')).toContain('- bg_1（npm run dev）：已被停止');
    bg.read('c1', 'bg_1');
    expect(bg.reminderFor('c1')).toBeNull();
  });
});

describe('BackgroundTasks with the real executor', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'huaye-bg-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // 起一个子进程，确认停止时连它一起结束。机器繁忙时启动很慢，时限放宽
  it('kill ends the whole process tree', { timeout: 90_000 }, async () => {
    const bg = new BackgroundTasks();
    const exec = createExecutor('host-restricted', { workspaceRoot: dir });
    const child = `require('fs').writeFileSync('child.pid',String(process.pid));setInterval(()=>{},1000)`;
    const js = `const c=require('child_process').spawn(process.execPath,['-e',Buffer.from('${Buffer.from(child).toString('base64')}','base64').toString()],{stdio:'ignore'});console.log('parent='+process.pid);setInterval(()=>{},1000)`;
    const { id } = bg.start({ conversationId: 'c', command: `node -e "${js}"`, exec, cwd: dir });
    const pids: number[] = [];
    try {
      await vi.waitFor(
        async () => {
          const parent = /parent=(\d+)/.exec(bg.output('c', id))?.[1];
          const kid = await readFile(join(dir, 'child.pid'), 'utf8');
          if (!parent || !kid) throw new Error(`还没启动：${bg.output('c', id)}`);
          pids.push(Number(parent), Number(kid));
        },
        { timeout: 40_000, interval: 200 },
      );
      expect(pids.map(alive)).toEqual([true, true]);
    } finally {
      await bg.kill('c', id);
    }
    expect(bg.get('c', id)?.status).toBe('killed');
    await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false]), { timeout: 30_000, interval: 200 });
  });
});
