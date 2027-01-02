import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureSpawnHelperExecutable, terminalShell, TerminalService, type NodePtyModule } from './terminal-service';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), spawn }));

function fakeNodePty(base: string): { entry: string; helper: string } {
  const root = join(base, 'node_modules', 'node-pty');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'prebuilds', 'darwin-arm64'), { recursive: true });
  const helper = join(root, 'prebuilds', 'darwin-arm64', 'spawn-helper');
  writeFileSync(helper, '');
  return { entry: join(root, 'lib', 'index.js'), helper };
}

describe('ensureSpawnHelperExecutable', () => {
  it('没有 spawn-helper 时什么也不做', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-'));
    expect(ensureSpawnHelperExecutable(join(dir, 'lib', 'index.js'), 'darwin', 'arm64')).toEqual([]);
  });

  // Windows 不区分可执行位，只能在 macOS / Linux（CI）上验证
  it.skipIf(process.platform === 'win32')('补上缺失的可执行位；asar 路径映射到 app.asar.unpacked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-'));
    const unpacked = join(dir, 'app.asar.unpacked');
    const { helper } = fakeNodePty(unpacked);
    chmodSync(helper, 0o644);
    const asarEntry = join(dir, 'app.asar', 'node_modules', 'node-pty', 'lib', 'index.js');
    expect(ensureSpawnHelperExecutable(asarEntry, 'darwin', 'arm64')).toEqual([helper]);
    expect(statSync(helper).mode & 0o111).toBe(0o111);
    expect(ensureSpawnHelperExecutable(asarEntry, 'darwin', 'arm64')).toEqual([]);
  });
});

describe('终端用的 shell', () => {
  const SYSTEM_PS = 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

  it('Windows：用系统目录里的 PowerShell', () => {
    expect(terminalShell({ SystemRoot: 'D:\\Win' }, 'win32', (p) => p === SYSTEM_PS)).toEqual({ file: SYSTEM_PS, args: ['-NoLogo'] });
  });

  it('Windows：找不到时报错，不退回程序名', () => {
    expect(() => terminalShell({ SystemRoot: 'D:\\Win', PATH: '.' }, 'win32', () => false)).toThrow(/PowerShell/);
  });

  it('其他系统不变', () => {
    expect(terminalShell({ SHELL: '/bin/fish' }, 'darwin')).toEqual({ file: '/bin/fish', args: ['-l'] });
    expect(terminalShell({}, 'darwin')).toEqual({ file: '/bin/zsh', args: ['-l'] });
    expect(terminalShell({}, 'linux')).toEqual({ file: '/bin/bash', args: ['-i'] });
  });
});

describe('TerminalService 启动的程序（不真的启动）', () => {
  const { file } = terminalShell();
  const noop = (): void => undefined;

  beforeEach(() => {
    spawn.mockReset();
  });

  it.runIf(process.platform === 'win32')('这台机器上得到的是绝对路径', () => {
    expect(file).toMatch(/^[A-Z]:\\.+\\powershell\.exe$/i);
  });

  it('伪终端', () => {
    const ptySpawn = vi.fn<NodePtyModule['spawn']>(() => ({ write: noop, resize: noop, kill: noop, onData: noop, onExit: noop }));
    new TerminalService(noop, noop, { spawn: ptySpawn }).create('project');
    expect(ptySpawn.mock.calls[0]?.[0]).toBe(file);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('管道模式', () => {
    const stream = () => Object.assign(new EventEmitter(), { setEncoding: noop });
    spawn.mockReturnValue(Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream() }));
    new TerminalService(noop, noop, null).create('project');
    expect(spawn.mock.calls[0]?.[0]).toBe(file);
  });
});

describe('远程项目的终端：启动别的程序，就绪后送一行', () => {
  const noop = (): void => undefined;
  const launch = { file: 'C:\\ssh.exe', args: ['-tt', '--', 'devbox'], env: { X: '1' }, firstLine: " cd '/srv/app'" };

  /** 假的伪终端：记下写进去的内容，能模拟对方的输出 */
  function fakePty() {
    const written: string[] = [];
    let onData: (d: string) => void = noop;
    let onExit: (e: { exitCode: number }) => void = noop;
    const spawnPty = vi.fn<NodePtyModule['spawn']>(() => ({
      write: (d: string) => void written.push(d),
      resize: noop,
      kill: noop,
      onData: (cb) => void (onData = cb),
      onExit: (cb) => void (onExit = cb),
    }));
    return { written, spawnPty, say: (d: string) => onData(d), exit: (code: number) => onExit({ exitCode: code }) };
  }

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('启动的是给定的程序和参数，环境变量并上；对方安静下来之后才送那一行', () => {
    const pty = fakePty();
    const shown: string[] = [];
    new TerminalService((_id, d) => shown.push(d), noop, { spawn: pty.spawnPty }).create('home', launch);
    const [file, args, opts] = pty.spawnPty.mock.calls[0]!;
    expect([file, args, opts.cwd, opts.env.X, opts.env.TERM]).toEqual(['C:\\ssh.exe', ['-tt', '--', 'devbox'], 'home', '1', 'xterm-256color']);

    // 还没有任何输出（还在连接）：不送
    vi.advanceTimersByTime(5000);
    expect(pty.written).toEqual([]);

    pty.say('Welcome to Ubuntu\r\n');
    vi.advanceTimersByTime(200);
    pty.say('me@devbox:~$ ');
    vi.advanceTimersByTime(399);
    expect(pty.written).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(pty.written).toEqual([" cd '/srv/app'\r"]);
    // 对方的输出照常给界面
    expect(shown.join('')).toBe('Welcome to Ubuntu\r\nme@devbox:~$ ');

    // 只送一次
    pty.say('me@devbox:/srv/app$ ');
    vi.advanceTimersByTime(1000);
    expect(pty.written).toHaveLength(1);
  });

  it.each([
    "me@devbox's password: ",
    "Enter passphrase for key '/home/me/.ssh/id_ed25519': ",
    'Are you sure you want to continue connecting (yes/no/[fingerprint])? ',
    '\x1b[1mVerification code:\x1b[0m ',
  ])('ssh 在提问时不送（会被当成回答）：%j；用户答完、进了 shell 再送', (prompt) => {
    const pty = fakePty();
    const term = new TerminalService(noop, noop, { spawn: pty.spawnPty });
    const id = term.create('home', launch);
    pty.say(prompt);
    vi.advanceTimersByTime(10_000);
    expect(pty.written).toEqual([]);
    // 用户自己输入的照常转发
    term.write(id, 'secret\r');
    pty.say('\r\nLast login: today\r\nme@devbox:~$ ');
    vi.advanceTimersByTime(400);
    expect(pty.written).toEqual(['secret\r', " cd '/srv/app'\r"]);
  });

  it('连接没成就退出了：不再送', () => {
    const pty = fakePty();
    const exits: Array<number | null> = [];
    new TerminalService(noop, (_id, code) => exits.push(code), { spawn: pty.spawnPty }).create('home', launch);
    pty.say('ssh: connect to host devbox port 22: Connection refused\r\n');
    pty.exit(255);
    vi.advanceTimersByTime(1000);
    expect(pty.written).toEqual([]);
    expect(exits).toEqual([255]);
  });

  it('没有伪终端时远程终端用不了，直接说明；本机终端照旧退到管道模式', () => {
    expect(() => new TerminalService(noop, noop, null).create('home', launch)).toThrow('远程项目的终端用不了');
  });
});
