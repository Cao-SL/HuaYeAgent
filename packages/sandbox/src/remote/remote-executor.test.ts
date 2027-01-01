import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathViolationError, type ExecEvent, type ExecOptions } from '@huaye/shared';
import { MarkerFilter, RemoteExecutor, type RemoteExecutorOptions } from './remote-executor';
import { execScript } from './script';
import { RemoteSession } from './session';
import { findLocalShell, localShellTransport, runLocalScript } from './testing';
import type { RemoteTransport } from './transport';

const SH = findLocalShell();
const DASH = findLocalShell('dash');

interface Collected {
  stdout: string;
  stderr: string;
  exit: Extract<ExecEvent, { type: 'exit' }>;
}

async function collect(iter: AsyncIterable<ExecEvent>, onEvent?: (e: ExecEvent) => void): Promise<Collected> {
  let stdout = '';
  let stderr = '';
  let exit: Collected['exit'] | undefined;
  for await (const e of iter) {
    onEvent?.(e);
    if (e.type === 'stdout') stdout += e.data;
    else if (e.type === 'stderr') stderr += e.data;
    else exit = e;
  }
  if (!exit) throw new Error('没有 exit 事件');
  return { stdout, stderr, exit };
}

describe('MarkerFilter', () => {
  it('标记之前的内容不要，和后面的输出粘在一块、被切开都能处理', () => {
    const text = '横幅\nno newline\nMARK 12 12\n\nreal\nMARK 1 1\n';
    for (const size of [1, 3, 10, 100]) {
      const f = new MarkerFilter('MARK');
      let out = '';
      for (let i = 0; i < text.length; i += size) out += f.push(text.slice(i, i + size));
      expect(out + f.flush()).toBe('\nreal\nMARK 1 1\n');
    }
  });
  it('一直没有标记时原样交还', () => {
    const f = new MarkerFilter('MARK');
    expect(f.push('Permission denied\n')).toBe('');
    expect(f.flush()).toBe('Permission denied\n');
  });
});

describe('execScript', () => {
  it('只带调用方给的环境变量，名字不合规的跳过', () => {
    const s = execScript({ marker: 'm', cwd: '/w', env: { A: "x'y", 'ProgramFiles(x86)': 'z', 'B;id': '1' }, command: 'true', loginShell: false });
    expect(s).toContain(`export A='x'\\''y'`);
    expect(s).not.toMatch(/ProgramFiles|B;id/);
    expect(s.match(/export /g)).toHaveLength(1);
  });
});

describe.skipIf(!SH)('RemoteExecutor（本机 sh）', { timeout: 60_000 }, () => {
  let root: string;
  let session: RemoteSession;
  let transport: RemoteTransport;
  const never = new AbortController().signal;
  const opts = (extra: Partial<ExecOptions> = {}): ExecOptions => ({ cwd: `${root}/ws`, timeoutMs: 30_000, network: true, ...extra });
  const exec = (extra: Partial<RemoteExecutorOptions> = {}) => new RemoteExecutor({ transport, session, allowedRoots: [`${root}/ws`], loginShell: false, ...extra });
  const alive = (pid: string) => runLocalScript(SH!, `kill -s 0 ${pid} 2>/dev/null && echo alive || echo gone`).trim();
  const waitGone = (pid: string) => expect.poll(() => alive(pid), { timeout: 15_000, interval: 200 }).toBe('gone');

  beforeAll(() => {
    root = runLocalScript(SH!, 'd=$(mktemp -d) && cd "$d" && mkdir -p "ws/子 目录" outside && pwd -P').trim();
    transport = localShellTransport(SH!);
    session = new RemoteSession({ transport, caseInsensitive: false });
  }, 60_000);

  afterAll(async () => {
    await session.close();
    if (root) runLocalScript(SH!, `rm -rf '${root}'`);
  }, 60_000);

  it('标准输出和标准错误分开，退出码正确，没有进程号标记行', async () => {
    const r = await collect(exec().run('echo out; echo err >&2; exit 7', opts(), never));
    expect(r).toEqual({ stdout: 'out\n', stderr: 'err\n', exit: { type: 'exit', code: 7, signal: null, timedOut: false, truncated: false } });
  });

  it('默认用登录 shell，工作目录不受启动文件影响', async () => {
    const r = await collect(exec({ loginShell: undefined }).run('pwd; echo "中文 $X"', opts({ cwd: `${root}/ws/子 目录`, env: { X: 'a b' } }), never));
    expect(r.exit.code).toBe(0);
    expect(r.stdout).toBe(`${root}/ws/子 目录\n中文 a b\n`);
    expect(r.stderr).not.toMatch(/[0-9a-f]{64}/);
  });

  // 「本机的环境变量不带过去」在这里测不了：测试用本机的 sh 当远程，它本来就继承本机的环境
  it('带上固定的环境变量（关掉颜色、分页和交互提示），调用方给的优先', async () => {
    const r = await collect(exec().run('echo "$CI|$GIT_TERMINAL_PROMPT|$PAGER|$NO_COLOR"', opts({ env: { PAGER: 'less' } }), never));
    expect(r.stdout).toBe('1|0|less|1\n');
  });

  it.skipIf(!DASH)('远程的 sh 是 dash', async () => {
    const e = exec({ transport: localShellTransport(DASH!) });
    expect(await collect(e.run('echo "中文 $X"; echo err >&2; exit 3', opts({ env: { X: '文' } }), never))).toMatchObject({ stdout: '中文 文\n', stderr: 'err\n', exit: { code: 3 } });
    let pid = '';
    const r = await collect(e.run('echo $$; sleep 60', opts({ timeoutMs: 4000 }), never), (ev) => {
      if (ev.type === 'stdout') pid += ev.data;
    });
    expect(r.exit.timedOut).toBe(true);
    await waitGone(pid.trim());
  });

  it('流式返回：命令还没结束就能拿到前面的输出', async () => {
    let first = 0;
    await collect(exec().run('echo one; sleep 2; echo two', opts(), never), (e) => {
      if (e.type === 'stdout' && !first) first = Date.now();
    });
    expect(Date.now() - first).toBeGreaterThan(1000);
  });

  it('多行命令、引号、环境变量、标准输入为空', async () => {
    const cmd = `cat\nfor i in 1 2; do\n  echo "$i $V"\ndone\necho 'single $V' "it's"`;
    const r = await collect(exec().run(cmd, opts({ env: { V: "a'b\n$HOME `id`" } }), never));
    expect(r.stdout).toBe("1 a'b\n$HOME `id`\n2 a'b\n$HOME `id`\nsingle $V it's\n");
  });

  it('工作目录越界被拒，不存在时报错', async () => {
    const run = (cwd: string, e = exec()) => collect(e.run('echo no', opts({ cwd }), never));
    for (const cwd of [`${root}/outside`, `${root}/ws/../outside`, root, '/', 'ws', 'C:\\']) await expect(run(cwd)).rejects.toBeInstanceOf(PathViolationError);
    await expect(run(`${root}/ws`, exec({ allowedRoots: [] }))).rejects.toBeInstanceOf(PathViolationError);
    await expect(run(`${root}/ws/nope`)).rejects.toThrow('命令工作目录不存在');
  });

  it('输出上限：标记行不占额度', async () => {
    const r = await collect(exec().run('printf 中文中文中文; printf more', opts({ maxOutputBytes: 10 }), never));
    expect(r.stdout).toBe('中文中');
    expect(r.exit.truncated).toBe(true);
  });

  it('超时后远程进程不再运行', async () => {
    let pid = '';
    const r = await collect(exec().run('echo $$; sleep 60; echo late', opts({ timeoutMs: 5000 }), never), (e) => {
      if (e.type === 'stdout') pid += e.data;
    });
    expect(r.exit).toMatchObject({ code: null, timedOut: true });
    expect(r.stdout).not.toContain('late');
    expect(pid.trim()).toMatch(/^\d+$/);
    await waitGone(pid.trim());
  });

  it('取消后远程进程和它的子进程都不再运行', async () => {
    const ac = new AbortController();
    let out = '';
    const r = await collect(exec().run('sleep 60 & echo $$ $!; wait', opts(), ac.signal), (e) => {
      if (e.type !== 'stdout') return;
      out += e.data;
      if (out.includes('\n')) ac.abort();
    });
    expect(r.exit).toMatchObject({ code: null, timedOut: false });
    const pids = out.trim().split(' ');
    expect(pids).toHaveLength(2);
    for (const pid of pids) await waitGone(pid);
  });

  it('消费方提前退出时也结束远程进程', async () => {
    let pid = '';
    for await (const e of exec().run('echo $$; sleep 60', opts(), never)) {
      if (e.type === 'stdout') {
        pid = e.data.trim();
        break;
      }
    }
    await waitGone(pid);
  });

  it('本机断开不起作用时，靠会话按进程组结束；不理会 TERM 的稍后强制结束', async () => {
    // 上面几条里本机结束进程树就已经够了，这里单独启动一个不归执行器管的进程组
    const other = localShellTransport(SH!).spawnShell();
    other.stdin!.on('error', () => undefined);
    let out = '';
    other.stdout!.on('data', (b: Buffer) => (out += b.toString()));
    const exited = new Promise((r) => other.once('exit', r));
    other.stdin!.end(`trap '' TERM\nread -r l </proc/$$/stat 2>/dev/null && { l=\${l##*) }; set -- $l; g=$3; } || g=$(ps -o pgid= -p $$)\necho $$ $g\nsleep 60 </dev/null; sleep 60 </dev/null\n`);
    await expect.poll(() => out, { timeout: 15_000 }).toMatch(/^\d+ +\d+\n/);
    const [pid, pgid] = out.trim().split(/ +/);
    await session.call('hy_kill', [pid!, pgid!]);
    await exited;
    await waitGone(pid!);
  });

  it('连不上时退出码和原因都交给调用方', async () => {
    const broken: RemoteTransport = {
      ...transport,
      spawnShell: () => {
        const child = transport.spawnShell();
        child.stdin?.write('echo "devbox: Permission denied" >&2; exit 255\n');
        return child;
      },
    };
    const r = await collect(exec({ transport: broken }).run('echo no', opts(), never));
    expect(r).toMatchObject({ stdout: '', stderr: 'devbox: Permission denied\n', exit: { code: 255 } });
  });
});
