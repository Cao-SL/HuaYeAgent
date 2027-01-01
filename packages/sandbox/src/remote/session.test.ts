import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { killProcessTree } from '../process-runner';
import { listWslDistros, probeRemote } from './probe';
import { remoteContext } from './script';
import { RemoteSession, type RemoteSessionOptions } from './session';
import { findLocalShell, localShellTransport, runLocalScript } from './testing';
import type { RemoteTransport } from './transport';

const SH = findLocalShell();
const open: RemoteSession[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

function make(opts: Partial<RemoteSessionOptions> = {}): RemoteSession {
  const s = new RemoteSession({ transport: localShellTransport(SH!), ...opts });
  open.push(s);
  return s;
}

/** 用一段 node 脚本假扮 ssh / wsl.exe */
function fakeClient(kind: RemoteTransport['kind'], js: string): RemoteTransport {
  return { kind, label: 'devbox', spawnShell: () => spawn(process.execPath, ['-e', js], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) };
}

const ctx = remoteContext({ sensitive: [], read: null, write: [], roots: [] });
const resolve = async (s: RemoteSession, p: string) => (await s.call('hy_resolve', [ctx.id, 'r', p], { context: ctx })).toString();

const waitExit = (pid: number) =>
  expect
    .poll(
      () => {
        try {
          process.kill(pid, 0);
          return 'alive';
        } catch {
          return 'gone';
        }
      },
      { timeout: 10_000 },
    )
    .toBe('gone');

describe.skipIf(!SH)('常驻会话（本机 sh）', { timeout: 60_000 }, () => {
  it('并发发出的请求按顺序排队，各自拿到自己的回应', async () => {
    const s = make();
    const paths = Array.from({ length: 8 }, (_, i) => `/nope-${i}/x`);
    expect(await Promise.all(paths.map((p) => resolve(s, p)))).toEqual(paths);
  });

  it('远程报错只影响那一个请求', async () => {
    const s = make();
    const [bad, good] = await Promise.allSettled([s.call('hy_read', [ctx.id, '/definitely/not/here'], { context: ctx }), resolve(s, '/a')]);
    expect(bad).toMatchObject({ status: 'rejected', reason: { code: 'ENOENT' } });
    expect(good).toMatchObject({ status: 'fulfilled', value: '/a' });
  });

  it('参数里有换行时只有这个请求失败', async () => {
    const s = make();
    await expect(s.call('hy_resolve', [ctx.id, 'r', '/a\nrm'], { context: ctx })).rejects.toThrow('换行');
    expect(await resolve(s, '/a')).toBe('/a');
  });

  it('会话进程被结束后，下一个请求自动恢复', async () => {
    const s = make();
    expect(await resolve(s, '/a')).toBe('/a');
    const pid = s.pid!;
    killProcessTree({ pid, kill: () => true, exitCode: null, signalCode: null } as unknown as ChildProcess);
    // 等会话自己发现断线；这里没有在途的请求，不应该有谁报错
    await expect.poll(() => s.pid, { timeout: 10_000 }).toBeUndefined();
    expect(await resolve(s, '/b')).toBe('/b');
    expect(s.pid).not.toBe(pid);
  });

  it('执行到一半断线：在途和排队的请求都报错，之后能恢复', async () => {
    const s = make();
    await resolve(s, '/a');
    const pid = s.pid!;
    const pending = Promise.allSettled([s.call('sleep', ['20']), resolve(s, '/queued')]);
    killProcessTree({ pid, kill: () => true, exitCode: null, signalCode: null } as unknown as ChildProcess);
    for (const r of await pending) expect(r).toMatchObject({ status: 'rejected', reason: { reason: 'disconnected' } });
    expect(await resolve(s, '/b')).toBe('/b');
  });

  it('请求超时后在途的请求报错、旧进程结束，之后能恢复', async () => {
    const s = make({ requestTimeoutMs: 3000 });
    await resolve(s, '/a');
    const pid = s.pid!;
    const pending = await Promise.allSettled([s.call('sleep', ['30']), resolve(s, '/queued')]);
    for (const r of pending) expect(r).toMatchObject({ status: 'rejected', reason: { reason: 'timeout' } });
    await waitExit(pid);
    expect(await resolve(s, '/b')).toBe('/b');
  });

  it('关闭后进程退出，新请求报错', async () => {
    const s = make();
    await resolve(s, '/a');
    const pid = s.pid!;
    await s.close();
    await waitExit(pid);
    await expect(resolve(s, '/b')).rejects.toMatchObject({ reason: 'closed' });
  });

  it('就绪之前的问候语不影响协议', async () => {
    const t = localShellTransport(SH!);
    const noisy: RemoteTransport = {
      ...t,
      spawnShell: () => {
        const child = t.spawnShell();
        child.stdin?.write("printf 'Welcome!\\nno newline at end'; echo warn >&2\n");
        return child;
      },
    };
    expect(await resolve(make({ transport: noisy }), '/a')).toBe('/a');
  });

  it('缺少必需的命令时明确报出缺哪个', async () => {
    const t = localShellTransport(SH!);
    // 用同名函数盖住 command，假装远程没有 stat
    const lacking: RemoteTransport = {
      ...t,
      spawnShell: () => {
        const child = t.spawnShell();
        child.stdin?.write(`command() { [ "$2" != stat ]; }\n`);
        return child;
      },
    };
    await expect(resolve(make({ transport: lacking }), '/a')).rejects.toThrow('缺少必需的命令：stat');
    expect(await probeRemote(lacking)).toMatchObject({ ok: true, info: { missing: ['stat'] } });
  });

  it('探测：报告系统、主目录、登录 shell', async () => {
    const r = await probeRemote(localShellTransport(SH!));
    if (!r.ok) throw new Error(r.error.detail);
    const [os, home] = runLocalScript(SH!, 'uname -s; printf "%s\\n" "$HOME"').split('\n');
    expect(r.info).toMatchObject({ os, home, missing: [] });
    expect(r.info.shell).toMatch(/^\//);
    for (const k of ['arch', 'user', 'hostname'] as const) expect(r.info[k]).not.toBe('');
  });
});

describe('连不上时的原因', { timeout: 30_000 }, () => {
  it('ssh 在标准错误里报认证失败', async () => {
    const t = fakeClient('ssh', "process.stderr.write('me@devbox: Permission denied (publickey).\\r\\n'); process.exitCode = 255;");
    expect(await probeRemote(t)).toEqual({ ok: false, error: { kind: 'auth', detail: 'me@devbox: Permission denied (publickey).' } });
    await expect(make({ transport: t }).call('hy_info', [])).rejects.toMatchObject({ name: 'RemoteConnectFailure', connect: { kind: 'auth' } });
  });

  it('wsl.exe 在标准输出里用 UTF-16 报发行版不存在', async () => {
    const t = fakeClient('wsl', "process.stdout.write(Buffer.from('没有使用所提供名称的分发。\\r\\n错误代码: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\\r\\n', 'utf16le')); process.exitCode = 1;");
    expect(await probeRemote(t)).toMatchObject({ ok: false, error: { kind: 'no-distro', detail: expect.stringContaining('没有使用所提供名称的分发') } });
  });

  it('一直没有就绪', async () => {
    const t = fakeClient('ssh', 'setTimeout(() => {}, 60000)');
    expect(await probeRemote(t, { timeoutMs: 1000 })).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
  });

  it('本机没有客户端程序：同步抛错和 error 事件两种方式', async () => {
    const sync: RemoteTransport = {
      kind: 'ssh',
      label: 'h',
      spawnShell: () => {
        throw Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' });
      },
    };
    const event: RemoteTransport = { kind: 'wsl', label: 'h', spawnShell: () => spawn('huaye-no-such-program', [], { stdio: 'pipe' }) };
    for (const t of [sync, event]) expect(await probeRemote(t)).toMatchObject({ ok: false, error: { kind: 'no-client' } });
  });
});

describe('listWslDistros', () => {
  const scripts = {
    utf16: "process.stdout.write(Buffer.from('Ubuntu-24.04\\r\\nDebian\\r\\n\\r\\n', 'utf16le'))",
    utf8: "process.stdout.write('Ubuntu\\r\\n带 空格\\r\\n')",
    missing: "process.stdout.write('not installed'); process.exitCode = 1",
  };
  const list = (js: string) => listWslDistros({ platform: 'win32', spawn: (_f, _a, o) => spawn(process.execPath, ['-e', js], o) });

  it('UTF-16 和 UTF-8 的输出都能解析，名字不合规的不列', async () => {
    expect(await list(scripts.utf16)).toEqual(['Ubuntu-24.04', 'Debian']);
    expect(await list(scripts.utf8)).toEqual(['Ubuntu']);
  });
  it('没装 WSL、不是 Windows、程序不存在时返回空数组', async () => {
    expect(await list(scripts.missing)).toEqual([]);
    expect(await listWslDistros({ platform: 'linux' })).toEqual([]);
    expect(await listWslDistros({ platform: 'win32', spawn: (_f, _a, o) => spawn('huaye-no-such-program', [], o) })).toEqual([]);
  });
});
