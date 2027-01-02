import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RemoteTransport } from '@huaye/sandbox';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import { PathViolationError, type ExecEvent, type GuardedFs, type SandboxExecutor } from '@huaye/shared';
import {
  localProjectRoot,
  localProjectRootOrNull,
  RemoteChangeBatcher,
  remoteLabel,
  remoteLocationOf,
  RemoteProblemError,
  RemoteProjects,
  RemoteUnsupportedError,
  withChangeNotice,
  withRunNotice,
  wslWindowsSensitivePaths,
} from './remote-projects';

describe('项目在本机上的目录', () => {
  it('本机项目原样给出；远程项目不给位置串', () => {
    expect(localProjectRoot({ path: 'D:\\code\\app' })).toBe('D:\\code\\app');
    expect(localProjectRootOrNull({ path: '/home/me/app' })).toBe('/home/me/app');
    expect(() => localProjectRoot({ path: 'ssh://box/home/me/app' })).toThrow(RemoteUnsupportedError);
    expect(localProjectRootOrNull({ path: 'wsl://Ubuntu/home/me/app' })).toBeNull();
    expect(localProjectRootOrNull(undefined)).toBeNull();
  });
  it('位置和给人看的名字', () => {
    expect(remoteLocationOf({ path: 'ssh://me@box:2222/srv/app' })).toEqual({ kind: 'ssh', host: 'me@box', port: 2222, root: '/srv/app' });
    expect(remoteLocationOf({ path: 'C:\\x' })).toBeNull();
    expect(remoteLabel({ kind: 'ssh', host: 'me@box', port: 2222, root: '/' })).toBe('me@box:2222');
    expect(remoteLabel({ kind: 'wsl', distro: 'Ubuntu', root: '/' })).toBe('WSL Ubuntu');
  });
  it('Windows 用户目录下的敏感目录换算成 WSL 里的路径', () => {
    expect(wslWindowsSensitivePaths(['C:\\Users\\a\\.ssh', 'D:/Keys/x', '/home/a/.ssh'])).toEqual(['/mnt/c/Users/a/.ssh', '/mnt/d/Keys/x']);
  });
});

const sh = findLocalShell('sh');

/** 一个连不上的「主机」：进程打印 ssh 的报错后退出 */
function failing(stderr: string): RemoteTransport {
  return { kind: 'ssh', label: 'box', spawnShell: () => spawn(sh!, ['-c', `printf '%s\\n' "$1" >&2; exit 255`, 'sh', stderr], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) };
}

describe.skipIf(!sh)('RemoteProjects（本机 sh 当远程）', { timeout: 60_000 }, () => {
  let root: string;
  let remote: RemoteProjects;
  const problem = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(RemoteProblemError);
    return e as RemoteProblemError;
  };

  beforeAll(() => {
    root = runLocalScript(sh!, 'd=$(mktemp -d) && cd "$d" && pwd -P').trim();
    runLocalScript(sh!, `cd '${root}' && mkdir -p app/src other && printf hi >app/a.txt && printf x >file.txt`);
    remote = new RemoteProjects({ transportFor: () => localShellTransport(sh!) });
  });
  afterEach(() => undefined);
  afterAll(async () => {
    await remote.closeAll();
    if (root) runLocalScript(sh!, `rm -rf '${root}'`);
  });

  it('添加前的检查：文件夹存在才通过，~ 按远程的主目录展开', async () => {
    const ok = await remote.checkFolder({ kind: 'ssh', host: 'box' }, `${root}/app/`);
    expect(ok.root).toBe(`${root}/app`);
    expect(ok.runtime.location).toEqual({ kind: 'ssh', host: 'box', root: `${root}/app` });
    const home = await remote.checkFolder({ kind: 'ssh', host: 'box' }, '~');
    expect(home.root).toBe(home.runtime.info.home);
    expect(home.root.startsWith('/')).toBe(true);
  });

  it('文件夹不对时说明原因', async () => {
    expect((await problem(remote.checkFolder({ kind: 'ssh', host: 'box' }, `${root}/nope`))).problem).toBe('no-folder');
    expect((await problem(remote.checkFolder({ kind: 'ssh', host: 'box' }, `${root}/file.txt`))).problem).toBe('not-folder');
    expect((await problem(remote.checkFolder({ kind: 'ssh', host: 'box' }, 'relative/path'))).problem).toBe('invalid');
    const keys = await problem(remote.checkFolder({ kind: 'ssh', host: 'box' }, '~/.ssh'));
    expect(keys.problem).toBe('invalid');
    expect(keys.message).toContain('密钥');
  });

  it('同一台主机上的项目共用一条会话；文件接口只能写项目里面，执行器在项目目录里执行', async () => {
    const a = await remote.runtime({ kind: 'ssh', host: 'box', root: `${root}/app` });
    const b = await remote.runtime({ kind: 'ssh', host: 'box', root: `${root}/other` });
    const c = await remote.runtime({ kind: 'ssh', host: 'box', port: 2200, root: `${root}/other` });
    expect(b.session).toBe(a.session);
    expect(c.session).not.toBe(a.session);
    // 本机当远程：在 Mac 上跑，「远程」就是 Mac
    expect(a.platform).toBe(process.platform === 'darwin' ? 'darwin' : 'linux');
    expect(a.label).toBe('box');

    const fs = remote.fsOf(a);
    expect(await fs.readText('a.txt')).toBe('hi');
    await fs.writeText('src/new.ts', 'x');
    await expect(fs.writeText(`${root}/other/x.txt`, 'x')).rejects.toBeInstanceOf(PathViolationError);
    // 读取不限制在项目里
    expect(await fs.readText(`${root}/file.txt`)).toBe('x');

    const exec = remote.executorOf(a);
    expect(exec.level).toBe('remote');
    let out = '';
    for await (const ev of exec.run('pwd; ls src', { cwd: a.root, timeoutMs: 30_000, network: true }, new AbortController().signal)) {
      if (ev.type === 'stdout') out += ev.data;
    }
    expect(out).toBe(`${root}/app\nnew.ts\n`);
  });

  it('连不上时按原因归类，给出可以直接显示的话；下一次会重新连', async () => {
    let fail = true;
    const flaky = new RemoteProjects({ transportFor: () => (fail ? failing('me@box: Permission denied (publickey).') : localShellTransport(sh!)) });
    try {
      const e = await problem(flaky.runtime({ kind: 'ssh', host: 'box', root: '/' }));
      expect(e.problem).toBe('auth');
      expect(e.message).toContain('免密登录');
      expect(e.detail).toContain('Permission denied');
    } finally {
      await flaky.closeAll();
    }
    fail = false;
    const again = new RemoteProjects({ transportFor: () => (fail ? failing('x') : localShellTransport(sh!)) });
    try {
      expect((await again.runtime({ kind: 'ssh', host: 'box', root: '/' })).info.home).toMatch(/^\//);
    } finally {
      await again.closeAll();
    }

    const hostKey = new RemoteProjects({ transportFor: () => failing('Host key verification failed.') });
    const unreachable = new RemoteProjects({ transportFor: () => failing('ssh: connect to host box port 22: Connection refused') });
    try {
      expect((await problem(hostKey.runtime({ kind: 'ssh', host: 'box', root: '/' }))).problem).toBe('host-key');
      expect((await problem(unreachable.runtime({ kind: 'ssh', host: 'box', root: '/' }))).problem).toBe('unreachable');
    } finally {
      await hostKey.closeAll();
      await unreachable.closeAll();
    }
  });

  it('主机名不合规时不去启动进程', async () => {
    const real = new RemoteProjects();
    const e = await problem(real.runtime({ kind: 'ssh', host: '-oProxyCommand=calc', root: '/' }));
    expect(e.problem).toBe('invalid');
    await real.closeAll();
  });
});

describe('终端的启动参数', () => {
  it('连上后先进项目目录：路径加单引号，不进启动参数', () => {
    const r = new RemoteProjects({ platform: 'linux' });
    const l = r.terminalLaunch({ kind: 'ssh', host: 'me@box', port: 2200, root: "/srv/it's here" });
    expect(l.args).toEqual(['-tt', '-o', 'ServerAliveInterval=30', '-p', '2200', '--', 'me@box']);
    expect(l.args.join(' ')).not.toContain('/srv');
    expect(l.firstLine).toBe(" cd '/srv/it'\\''s here'");
    const test = new RemoteProjects({ terminalFor: () => ({ file: 'sh', args: ['-i'] }) }).terminalLaunch({ kind: 'wsl', distro: 'Ubuntu', root: '/home/me/app' });
    expect(test).toEqual({ file: 'sh', args: ['-i'], firstLine: " cd '/home/me/app'" });
  });
});

describe('远程项目的「文件变了」通知', () => {
  it('攒一小会儿再发一次；有一次说不清是哪些，整批就按「都可能变了」发', () => {
    vi.useFakeTimers();
    try {
      const sent: Array<[string, string[]]> = [];
      const b = new RemoteChangeBatcher((id, paths) => sent.push([id, paths]), 800);
      b.add('p1', ['a.ts']);
      vi.advanceTimersByTime(500);
      b.add('p1', ['b.ts', 'a.ts']);
      b.add('p2', ['x.ts']);
      vi.advanceTimersByTime(799);
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(sent).toEqual([
        ['p1', ['a.ts', 'b.ts']],
        ['p2', ['x.ts']],
      ]);

      b.add('p1', ['c.ts']);
      b.add('p1');
      vi.advanceTimersByTime(800);
      expect(sent.at(-1)).toEqual(['p1', []]);

      b.add('p1', ['d.ts']);
      b.dispose();
      vi.advanceTimersByTime(5000);
      expect(sent).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('文件接口：写操作成功后报出项目相对路径，失败的不报，读不报；没改写的方法原样可用', async () => {
    const calls: string[] = [];
    class Fake {
      cwd = '/srv/app';
      async writeText(p: string): Promise<void> {
        if (p === 'bad.ts') throw new Error('disk full');
        calls.push(`write ${p}`);
      }
      async writeBytes(): Promise<void> {}
      async mkdir(): Promise<void> {}
      async remove(): Promise<void> {}
      async rename(): Promise<void> {}
      async readText(p: string): Promise<string> {
        return `content of ${p}`;
      }
      async readMany(paths: string[]): Promise<Array<{ path: string; text: string | null }>> {
        return paths.map((path) => ({ path, text: 'x' }));
      }
    }
    const seen: Array<string[] | undefined> = [];
    const fs = withChangeNotice(new Fake() as unknown as GuardedFs, '/srv/app', (paths) => seen.push(paths));
    await fs.writeText('src/a.ts', 'x');
    await fs.writeText('/srv/app/src/b.ts', 'x');
    await fs.rename('old.ts', 'dir/new.ts');
    await fs.remove('gone.ts');
    await fs.mkdir('made');
    await expect(fs.writeText('bad.ts', 'x')).rejects.toThrow('disk full');
    expect(await fs.readText('src/a.ts')).toBe('content of src/a.ts');
    expect(await fs.readMany!(['q'], { maxBytes: 1 })).toEqual([{ path: 'q', text: 'x' }]);
    expect(fs.cwd).toBe('/srv/app');
    // 项目外的说不出相对路径：按「不知道哪些变了」报
    await fs.writeText('/tmp/elsewhere.txt', 'x');
    expect(seen).toEqual([['src/a.ts'], ['src/b.ts'], ['old.ts', 'dir/new.ts'], ['gone.ts'], ['made'], undefined]);
    expect(calls).toHaveLength(3);
  });

  it('执行器：每条命令结束后叫一声，出错、中途不读了也叫', async () => {
    let done = 0;
    const inner: SandboxExecutor = {
      level: 'remote',
      run: (command) =>
        (async function* (): AsyncGenerator<ExecEvent> {
          yield { type: 'stdout', data: command };
          if (command === 'boom') throw new Error('lost');
          yield { type: 'exit', code: 0 };
        })(),
    };
    const exec = withRunNotice(inner, () => done++);
    expect(exec.level).toBe('remote');
    const opts = { cwd: '/', timeoutMs: 1000, network: true };
    const events: ExecEvent[] = [];
    for await (const e of exec.run('ls', opts, new AbortController().signal)) events.push(e);
    expect(events).toEqual([{ type: 'stdout', data: 'ls' }, { type: 'exit', code: 0 }]);
    expect(done).toBe(1);
    await expect(
      (async () => {
        for await (const _ of exec.run('boom', opts, new AbortController().signal)) void _;
      })(),
    ).rejects.toThrow('lost');
    expect(done).toBe(2);
    for await (const _ of exec.run('ls', opts, new AbortController().signal)) break;
    expect(done).toBe(3);
  });
});
