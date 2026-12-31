import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
