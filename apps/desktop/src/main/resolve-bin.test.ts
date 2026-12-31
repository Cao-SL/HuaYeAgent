import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGitRepo } from './git';
import { resolveBin, systemBin } from './resolve-bin';

it('其他系统直接返回名字', () => {
  expect(resolveBin('gh', {}, 'linux')).toBe('gh');
});

describe.runIf(process.platform === 'win32')('Windows', () => {
  let dir: string;
  let project: string;
  let bin: string;
  const cwd = process.cwd();

  const put = (d: string, ...names: string[]): void => {
    mkdirSync(d, { recursive: true });
    for (const n of names) writeFileSync(join(d, n), '');
  };
  const find = (name: string, path: string, ext = '.COM;.EXE;.BAT;.CMD'): string => resolveBin(name, { Path: path, PATHEXT: ext }, 'win32').toLowerCase();

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'huaye-bin-')));
    project = join(dir, 'project');
    bin = join(dir, 'bin');
    put(project, 'gh.cmd', 'gh.exe');
    put(bin);
    process.chdir(project);
  });
  afterEach(async () => {
    process.chdir(cwd);
    vi.unstubAllEnvs();
    // rmSync 的 maxRetries 在 Windows 上遇到「被占用」不重试（Node 22 实测 1 毫秒就报错），异步的 rm 才会等
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('不用当前目录里的同名程序，PATH 里的空条目和相对路径也不算', () => {
    put(bin, 'gh.exe');
    expect(find('gh', `;.;..\\project;\\project;"${bin}"`)).toBe(join(bin, 'gh.exe').toLowerCase());
  });

  it('只有当前目录里有时当作没安装，错误与 execFile 找不到程序时相同', async () => {
    let error: unknown;
    try {
      find('gh', `;.;${bin}`);
    } catch (e) {
      error = e;
    }
    const real = await new Promise<unknown>((done) => execFile('huaye-no-such-program', (e) => done(e)));
    expect(error).toMatchObject({ code: 'ENOENT', path: 'gh' });
    expect((error as NodeJS.ErrnoException).code).toBe((real as NodeJS.ErrnoException).code);
  });

  it('跳过不能直接启动的批处理，继续往后找', () => {
    const shims = join(dir, 'shims');
    put(shims, 'gh.cmd');
    put(bin, 'gh.exe');
    expect(find('gh', `${shims};${bin}`)).toBe(join(bin, 'gh.exe').toLowerCase());
  });

  it('PATH 变了或程序被移走后重新查找', () => {
    const other = join(dir, 'other');
    put(bin, 'tool.exe');
    put(other, 'tool.exe');
    expect(find('tool', bin)).toBe(join(bin, 'tool.exe').toLowerCase());
    expect(find('tool', other)).toBe(join(other, 'tool.exe').toLowerCase());
    rmSync(join(other, 'tool.exe'));
    expect(find('tool', `${other};${bin}`)).toBe(join(bin, 'tool.exe').toLowerCase());
  });

  it('系统程序取自 SystemRoot；没有时从 PATH 找，不看当前目录', () => {
    const windows = join(dir, 'windows');
    put(join(windows, 'System32'), 'cmd.exe');
    put(bin, 'cmd.exe');
    put(project, 'cmd.exe');
    put(join(project, 'System32'), 'cmd.exe');
    const sys = (root: string | undefined, path: string): string => systemBin('cmd.exe', { SystemRoot: root, PATH: path }).toLowerCase();
    expect(sys(windows, bin)).toBe(join(windows, 'System32', 'cmd.exe').toLowerCase());
    for (const root of [undefined, '.', join(dir, 'none')]) expect(sys(root, `.;${bin}`)).toBe(join(bin, 'cmd.exe').toLowerCase());
    expect(() => sys('.', '.')).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('项目根目录里的 git.exe 不会被执行', async () => {
    // 用 node 冒充：真被执行时会因为不认识 rev-parse 而失败，isGitRepo 就成了 false
    process.chdir(cwd);
    // 设了这个变量时系统本来就不查工作目录，测不出问题；有些终端和 CI 会设
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined);
    copyFileSync(process.execPath, join(project, 'git.exe'));
    await new Promise<void>((done, reject) => execFile(resolveBin('git'), ['init', '-q', project], (e) => (e ? reject(e) : done())));
    expect(await isGitRepo(project)).toBe(true);
    // 要复制 80 MB 的 node.exe 再启动两个进程，机器忙的时候默认的 5 秒不够
  }, 30_000);
});
