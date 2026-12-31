import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { absoluteCommand, resolveWindowsCommand } from './win-command';

it('其他系统上命令名原样返回', () => {
  expect(absoluteCommand('npx', {}, 'linux')).toBe('npx');
});

describe.runIf(process.platform === 'win32')('Windows', () => {
  let dir: string;
  let project: string;
  let bin: string;
  let windows: string;
  const cwd = process.cwd();
  const PATHEXT = '.COM;.EXE;.BAT;.CMD';

  const put = (d: string, ...names: string[]): void => {
    mkdirSync(d, { recursive: true });
    for (const n of names) writeFileSync(join(d, n), '');
  };
  const same = (a: string | undefined, b: string): void => expect(a?.toLowerCase()).toBe(b.toLowerCase());

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'huaye-cmd-')));
    project = join(dir, 'project');
    bin = join(dir, 'bin');
    windows = join(dir, 'windows');
    put(project, 'npm.cmd', 'npx.cmd', 'cmd.exe', 'evil.exe');
    put(join(project, 'System32'), 'cmd.exe');
    put(bin, 'npm.cmd', 'npx.cmd', 'node.exe');
    put(join(windows, 'System32'), 'cmd.exe');
    process.chdir(project);
  });
  afterEach(async () => {
    process.chdir(cwd);
    // rmSync 的 maxRetries 在 Windows 上遇到「被占用」不重试（Node 22 实测 1 毫秒就报错），异步的 rm 才会等
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('批处理用系统目录里的 cmd.exe，项目配置改不了它', () => {
    // 与 dev-servers 一样，env 里混有 launch.json 写的变量
    const env = { PATH: bin, PATHEXT, COMSPEC: join(project, 'evil.exe'), SystemRoot: project };
    const r = resolveWindowsCommand('npm', ['run', 'dev'], project, env, { SystemRoot: windows, COMSPEC: 'cmd.exe' });
    same(r?.file, join(windows, 'System32', 'cmd.exe'));
    expect(r?.verbatim).toBe(true);
  });

  it('系统目录里没有 cmd.exe 时从 PATH 找，再没有就报错，不退回程序名', () => {
    const env = { PATH: bin, PATHEXT };
    const other = join(dir, 'other');
    put(other, 'cmd.exe');
    same(resolveWindowsCommand('npm', [], project, env, { PATH: `.;${other}`, PATHEXT })?.file, join(other, 'cmd.exe'));
    expect(() => resolveWindowsCommand('npm', [], project, env, { PATH: '.', PATHEXT })).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('命令名不从当前目录找，PATH 里的相对条目也不算；带目录的写法仍相对项目', () => {
    const env = { PATH: `;.;${bin}`, PATHEXT };
    same(resolveWindowsCommand('node', [], project, env)?.file, join(bin, 'node.exe'));
    expect(resolveWindowsCommand('evil', [], project, env)).toBeNull();
    same(resolveWindowsCommand('./evil', [], project, env)?.file, join(project, 'evil.exe'));
  });

  it('MCP 服务的命令名换成 PATH 里的绝对路径，找不到时报错', () => {
    const env = { Path: `.;${bin}`, PATHEXT };
    same(absoluteCommand('npx', env), join(bin, 'npx.cmd'));
    expect(() => absoluteCommand('evil', env)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    expect(absoluteCommand('C:\\tools\\mcp.exe', env)).toBe('C:\\tools\\mcp.exe');
  });
});
