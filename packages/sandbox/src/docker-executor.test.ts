import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathViolationError, type ExecEvent, type ExecOptions } from '@huaye/shared';
import { DockerExecutor, detectDocker } from './docker-executor';
import { createExecutor } from './factory';
import { HostRestrictedExecutor } from './host-executor';
import type { SpawnFn } from './process-runner';

interface Call {
  file: string;
  args: string[];
  options: SpawnOptions;
}

interface FakeScript {
  stdout?: (string | Buffer)[];
  stderr?: string[];
  code?: number | null;
  /** 不自动退出，等待被 kill */
  hang?: boolean;
  error?: NodeJS.ErrnoException;
}

/** 假 spawn：pid 为 undefined，确保 killProcessTree 不会误杀真实进程 */
function fakeSpawn(script: (call: Call) => FakeScript) {
  const calls: Call[] = [];
  const spawn: SpawnFn = (file, args, options) => {
    const call = { file, args, options };
    calls.push(call);
    const s = script(call);
    const stream = () => Object.assign(new EventEmitter(), { destroy: () => undefined });
    const stdout = stream();
    const stderr = stream();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      pid: undefined,
      kill: () => {
        setImmediate(() => child.emit('close', null, 'SIGKILL'));
        return true;
      },
    });
    setImmediate(() => {
      if (s.error) {
        child.emit('error', s.error);
        return;
      }
      for (const d of s.stdout ?? []) stdout.emit('data', Buffer.isBuffer(d) ? d : Buffer.from(d));
      for (const d of s.stderr ?? []) stderr.emit('data', Buffer.from(d));
      if (!s.hang) child.emit('close', s.code ?? 0, null);
    });
    return child as unknown as ChildProcess;
  };
  return { spawn, calls };
}

async function drain(iter: AsyncIterable<ExecEvent>): Promise<ExecEvent[]> {
  const out: ExecEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

let ws: string;
beforeAll(async () => {
  ws = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-docker-')));
  await fsp.mkdir(path.join(ws, 'pkg', 'app'), { recursive: true });
});
afterAll(async () => {
  await fsp.rm(ws, { recursive: true, force: true });
});

const opts = (extra: Partial<ExecOptions> = {}): ExecOptions => ({ cwd: ws, timeoutMs: 10_000, network: false, ...extra });

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

describe('DockerExecutor（注入 spawn）', () => {
  it('生成的 docker run 参数', async () => {
    const { spawn, calls } = fakeSpawn(() => ({ stdout: ['ok\n'] }));
    const ex = new DockerExecutor({ workspaceRoot: ws, spawn, user: null });
    const events = await drain(ex.run('npm test', opts({ cwd: path.join(ws, 'pkg', 'app'), env: { FOO: 'bar' } }), new AbortController().signal));
    expect(events).toEqual([
      { type: 'stdout', data: 'ok\n' },
      { type: 'exit', code: 0, signal: null, timedOut: false, truncated: false },
    ]);
    const { file, args } = calls[0]!;
    expect(file).toBe('docker');
    expect(args.slice(0, 3)).toEqual(['run', '--rm', '--init']);
    expect(argValue(args, '--network')).toBe('none');
    expect(argValue(args, '--cpus')).toBe('2');
    expect(argValue(args, '--memory')).toBe('2g');
    expect(argValue(args, '--pids-limit')).toBe('512');
    expect(argValue(args, '-v')).toBe(`${ws}:/workspace`);
    expect(argValue(args, '-w')).toBe('/workspace/pkg/app');
    expect(args).toContain('FOO=bar');
    expect(args).toContain('CI=1');
    expect(args).not.toContain('--user');
    expect(args.slice(-4)).toEqual(['node:22-bookworm', 'bash', '-c', 'npm test']);
    expect(argValue(args, '--name')).toMatch(/^huaye-sbx-[0-9a-f]{12}$/);
  });

  it('network=true 用 bridge；自定义镜像与限额', async () => {
    const { spawn, calls } = fakeSpawn(() => ({}));
    const ex = new DockerExecutor({ workspaceRoot: ws, spawn, image: 'python:3.12', cpus: 1.5, memory: '512m', user: '1000:1000' });
    await drain(ex.run('ls', opts({ network: true }), new AbortController().signal));
    const { args } = calls[0]!;
    expect(argValue(args, '--network')).toBe('bridge');
    expect(argValue(args, '--cpus')).toBe('1.5');
    expect(argValue(args, '--memory')).toBe('512m');
    expect(argValue(args, '--user')).toBe('1000:1000');
    expect(argValue(args, '-w')).toBe('/workspace');
    expect(args).toContain('python:3.12');
  });

  it('不把宿主机环境变量带进容器', async () => {
    process.env.HUAYE_TEST_SECRET_TOKEN = 'leak';
    const { spawn, calls } = fakeSpawn(() => ({}));
    await drain(new DockerExecutor({ workspaceRoot: ws, spawn }).run('env', opts(), new AbortController().signal));
    expect(calls[0]!.args.join(' ')).not.toContain('leak');
    delete process.env.HUAYE_TEST_SECRET_TOKEN;
  });

  it('额外文件夹各自挂载，也可以作为 cwd', async () => {
    const extra = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-extra-')));
    await fsp.mkdir(path.join(extra, 'a'));
    await fsp.mkdir(path.join(extra, 'b', 'sub'), { recursive: true });
    try {
      const ex = createExecutor('docker', { workspaceRoot: ws, extraRoots: [path.join(extra, 'a'), path.join(extra, 'b')] }) as DockerExecutor;
      const args = await ex.buildRunArgs('ls', opts(), 'n');
      expect(args.filter((_, i) => args[i - 1] === '-v')).toEqual([
        `${ws}:/workspace`,
        `${path.join(extra, 'a')}:/extra/1`,
        `${path.join(extra, 'b')}:/extra/2`,
      ]);
      expect(await ex.containerCwd(path.join(extra, 'b', 'sub'))).toBe('/extra/2/sub');
      await expect(ex.containerCwd(extra)).rejects.toThrow(PathViolationError);
    } finally {
      await fsp.rm(extra, { recursive: true, force: true });
    }
  });

  it('cwd 在工作区外时拒绝', async () => {
    const { spawn, calls } = fakeSpawn(() => ({}));
    const ex = new DockerExecutor({ workspaceRoot: path.join(ws, 'pkg'), spawn });
    await expect(drain(ex.run('ls', opts({ cwd: ws }), new AbortController().signal))).rejects.toBeInstanceOf(PathViolationError);
    expect(calls).toHaveLength(0);
  });

  it('中止时 docker kill 容器', async () => {
    const { spawn, calls } = fakeSpawn((c) => (c.args[0] === 'run' ? { hang: true, stdout: ['started\n'] } : {}));
    const ex = new DockerExecutor({ workspaceRoot: ws, spawn });
    const ac = new AbortController();
    const events: ExecEvent[] = [];
    for await (const e of ex.run('sleep 100', opts(), ac.signal)) {
      events.push(e);
      if (e.type === 'stdout') ac.abort();
    }
    const name = argValue(calls[0]!.args, '--name');
    expect(calls.some((c) => c.args[0] === 'kill' && c.args[1] === name)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'exit', code: null, signal: 'SIGKILL' });
  });

  it('超时同样 docker kill 并标记 timedOut', async () => {
    const { spawn, calls } = fakeSpawn((c) => (c.args[0] === 'run' ? { hang: true } : {}));
    const events = await drain(new DockerExecutor({ workspaceRoot: ws, spawn }).run('sleep 100', opts({ timeoutMs: 50 }), new AbortController().signal));
    expect(calls.some((c) => c.args[0] === 'kill')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'exit', timedOut: true });
  });
});

describe('runProcess 解码（通过注入 spawn）', () => {
  it('多字节字符跨 chunk 不乱码', async () => {
    const bytes = Buffer.from('中文跨块', 'utf8');
    const chunks = [bytes.subarray(0, 1), bytes.subarray(1, 4), bytes.subarray(4, 8), bytes.subarray(8)];
    const { spawn } = fakeSpawn(() => ({ stdout: chunks }));
    const events = await drain(new DockerExecutor({ workspaceRoot: ws, spawn }).run('x', opts(), new AbortController().signal));
    const text = events.filter((e) => e.type === 'stdout').map((e) => (e as { data: string }).data).join('');
    expect(text).toBe('中文跨块');
    expect(text).not.toContain('�');
  });

  it('spawn 失败时输出错误并以 127 退出', async () => {
    const err = Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
    const { spawn } = fakeSpawn(() => ({ error: err }));
    const events = await drain(new DockerExecutor({ workspaceRoot: ws, spawn }).run('x', opts(), new AbortController().signal));
    expect(events[0]).toMatchObject({ type: 'stderr' });
    expect(events.at(-1)).toMatchObject({ type: 'exit', code: 127 });
  });
});

describe('detectDocker', () => {
  it('daemon 可用时返回版本', async () => {
    const { spawn, calls } = fakeSpawn(() => ({ stdout: ['27.3.1 linux\n'] }));
    expect(await detectDocker({ spawn })).toEqual({ available: true, version: '27.3.1' });
    expect(calls[0]!.args).toEqual(['version', '--format', '{{.Server.Version}} {{.Server.Os}}']);
    const old = fakeSpawn(() => ({ stdout: ['20.10.0\n'] }));
    expect(await detectDocker({ spawn: old.spawn })).toEqual({ available: true, version: '20.10.0' });
  });
  it('Windows 容器模式不可用：Linux 镜像跑不起来', async () => {
    const win = fakeSpawn(() => ({ stdout: ['27.3.1 windows\n'] }));
    expect(await detectDocker({ spawn: win.spawn })).toEqual({ available: false });
  });
  it('CLI 不存在或 daemon 未运行时不可用', async () => {
    const enoent = fakeSpawn(() => ({ error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }));
    expect(await detectDocker({ spawn: enoent.spawn })).toEqual({ available: false });
    const down = fakeSpawn(() => ({ stderr: ['Cannot connect to the Docker daemon'], code: 1 }));
    expect(await detectDocker({ spawn: down.spawn })).toEqual({ available: false });
  });
});

describe('createExecutor', () => {
  it('按级别创建', () => {
    const host = createExecutor('host-restricted', { workspaceRoot: ws });
    expect(host).toBeInstanceOf(HostRestrictedExecutor);
    expect(host.level).toBe('host-restricted');
    const docker = createExecutor('docker', { workspaceRoot: ws, docker: { image: 'alpine' } });
    expect(docker).toBeInstanceOf(DockerExecutor);
    expect(docker.level).toBe('docker');
    expect((docker as DockerExecutor).image).toBe('alpine');
  });
});

const docker = await detectDocker({ timeoutMs: 3000 });

describe.skipIf(!docker.available)('DockerExecutor（真实 Docker）', () => {
  it('在容器内执行并挂载工作区', async () => {
    await fsp.writeFile(path.join(ws, 'hello.txt'), 'from-host');
    const ex = new DockerExecutor({ workspaceRoot: ws, image: 'alpine:3', shell: 'sh' });
    const events = await drain(ex.run('cat /workspace/hello.txt', opts({ timeoutMs: 120_000 }), new AbortController().signal));
    const out = events.filter((e) => e.type === 'stdout').map((e) => (e as { data: string }).data).join('');
    expect(out).toBe('from-host');
  }, 180_000);

  it('额外挂载的文件夹在容器里可读可写，写的内容落在宿主机上', async () => {
    const extra = await fsp.mkdtemp(path.join(os.tmpdir(), 'huaye-docker-extra-'));
    try {
      await fsp.writeFile(path.join(extra, 'in.txt'), 'extra-from-host');
      await fsp.writeFile(path.join(ws, 'hello.txt'), 'from-host');
      const ex = new DockerExecutor({ workspaceRoot: ws, extraRoots: [extra], image: 'alpine:3', shell: 'sh' });
      // 工作目录也可以是额外文件夹：命令在哪个挂载点里跑由 cwd 决定
      const run = ex.run('cat in.txt && echo from-container > out.txt && cat /workspace/hello.txt', opts({ cwd: extra, timeoutMs: 120_000 }), new AbortController().signal);
      const events = await drain(run);
      const out = events.filter((e) => e.type === 'stdout').map((e) => (e as { data: string }).data).join('');
      expect(out).toBe('extra-from-hostfrom-host');
      expect((await fsp.readFile(path.join(extra, 'out.txt'), 'utf8')).trim()).toBe('from-container');
    } finally {
      await fsp.rm(extra, { recursive: true, force: true });
    }
  }, 180_000);
});
