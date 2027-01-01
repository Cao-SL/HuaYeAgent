import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RemoteTransport } from '@huaye/sandbox';
import { findLocalShell, localShellTransport, runLocalScript } from '@huaye/sandbox/testing';
import { PathViolationError } from '@huaye/shared';
import {
  localProjectRoot,
  localProjectRootOrNull,
  remoteLabel,
  remoteLocationOf,
  RemoteProblemError,
  RemoteProjects,
  RemoteUnsupportedError,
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
    expect(a.platform).toBe('linux');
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
