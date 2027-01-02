import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { classifyConnectError, decodeClientOutput, spawnFailure } from './connect-error';
import { LINE_BREAKS, quoteLineArg, shellQuote } from './quote';
import { assertRemoteTarget, interactiveCommandLine, remoteCommandLine } from './target';
import { createTransport } from './transport';

describe('目标和启动参数', () => {
  it('ssh 的参数是固定的词加主机名', () => {
    const fixed = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3'];
    expect(remoteCommandLine({ kind: 'ssh', host: 'me@devbox' })).toEqual({ program: 'ssh', args: [...fixed, '--', 'me@devbox', 'sh'], env: {} });
    expect(remoteCommandLine({ kind: 'ssh', host: 'devbox', port: 2222 }).args).toEqual([...fixed, '-p', '2222', '--', 'devbox', 'sh']);
  });

  it('给终端用的：有终端，不加 BatchMode，也不指定远程命令（得到的是登录 shell）；名字同样要合规', () => {
    expect(interactiveCommandLine({ kind: 'ssh', host: 'me@devbox', port: 2222 })).toEqual({
      program: 'ssh',
      args: ['-tt', '-o', 'ServerAliveInterval=30', '-p', '2222', '--', 'me@devbox'],
      env: {},
    });
    expect(interactiveCommandLine({ kind: 'ssh', host: 'devbox' }).args).not.toContain('BatchMode=yes');
    expect(interactiveCommandLine({ kind: 'wsl', distro: 'Ubuntu-24.04' })).toEqual({ program: 'wsl', args: ['-d', 'Ubuntu-24.04'], env: {} });
    expect(() => interactiveCommandLine({ kind: 'ssh', host: '-oProxyCommand=calc' })).toThrow('不合规');
    expect(() => interactiveCommandLine({ kind: 'wsl', distro: '--exec' })).toThrow('不合规');
  });

  it('wsl.exe 的参数，并要求它输出 UTF-8', () => {
    expect(remoteCommandLine({ kind: 'wsl', distro: 'Ubuntu-24.04' })).toEqual({ program: 'wsl', args: ['-d', 'Ubuntu-24.04', '-e', 'sh'], env: { WSL_UTF8: '1' } });
  });

  it.each(['-oProxyCommand=calc', '-h', 'me@-oX', 'a b', 'a;b', 'a\nb', 'a$(id)', "a'b", 'host:22', '::1', 'a@b@c', '', '主机'])('拒绝不合规的主机名：%j', (host) => {
    expect(() => assertRemoteTarget({ kind: 'ssh', host })).toThrow('主机名不合规');
    expect(() => createTransport({ kind: 'ssh', host })).toThrow('主机名不合规');
  });

  it.each(['-e', '--exec', 'a b', 'a/b', 'a@b', '', 'Ubuntu\n'])('拒绝不合规的发行版名：%j', (distro) => {
    expect(() => assertRemoteTarget({ kind: 'wsl', distro })).toThrow('发行版名称不合规');
  });

  it.each([0, -1, 65536, 1.5, Number.NaN])('拒绝不合规的端口：%s', (port) => {
    expect(() => assertRemoteTarget({ kind: 'ssh', host: 'h', port })).toThrow('端口不合规');
  });

  it('传输用绝对路径启动 wsl.exe，环境变量只加给它自己', () => {
    const calls: Array<{ file: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const spawn = (file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ file, args, env: options.env });
      return new EventEmitter() as ChildProcess;
    };
    createTransport({ kind: 'wsl', distro: 'Debian' }, { spawn, platform: 'win32' }).spawnShell();
    createTransport({ kind: 'ssh', host: 'h' }, { spawn, platform: 'linux' }).spawnShell();
    expect(calls[0]!.file).toMatch(/^[A-Z]:\\.*\\System32\\wsl\.exe$/i);
    expect(calls[0]!.env?.WSL_UTF8).toBe('1');
    expect(calls[1]).toMatchObject({ file: 'ssh' });
    expect(calls[1]!.args.at(-1)).toBe('sh');
  });
});

describe('转义', () => {
  it('单引号转义', () => {
    expect(shellQuote('')).toBe("''");
    expect(shellQuote("a'b $x `y` \"z\" \\")).toBe("'a'\\''b $x `y` \"z\" \\'");
    expect(() => shellQuote('a\0b')).toThrow('NUL');
  });
  it('一行请求里的参数不允许换行', () => {
    for (const s of ['a\nb', 'a\rb', 'a\0b']) {
      expect(LINE_BREAKS.test(s)).toBe(true);
      expect(() => quoteLineArg(s)).toThrow('换行');
    }
  });
});

describe('连接失败的归类', () => {
  it.each([
    ['me@h: Permission denied (publickey,password).', 'auth'],
    ['Received disconnect from 10.0.0.5 port 22:2: Too many authentication failures', 'auth'],
    ['@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@\nHost key verification failed.', 'host-key'],
    ['No ED25519 host key is known for h and you have requested strict checking.\nHost key verification failed.', 'host-key'],
    ['ssh: Could not resolve hostname nope: Name or service not known', 'unreachable'],
    ['ssh: connect to host 10.0.0.5 port 22: Connection refused', 'unreachable'],
    ['ssh: connect to host 10.0.0.5 port 22: Connection timed out', 'unreachable'],
    ['ssh: connect to host 10.0.0.5 port 22: Unknown error', 'unreachable'],
    ['kex_exchange_identification: Connection closed by remote host', 'unreachable'],
    ["'sh' is not recognized as an internal or external command,", 'unknown'],
  ] as const)('ssh：%s', (text, kind) => {
    const r = classifyConnectError('ssh', `${text}\r\n`, 255);
    expect(r.kind).toBe(kind);
    expect(r.detail).toBe(text);
  });

  it.each([
    ['There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n', 'no-distro'],
    ['没有使用所提供名称的分发。\r\n错误代码: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n', 'no-distro'],
    ["Windows Subsystem for Linux has no installed distributions.\r\nUse 'wsl.exe --install' to install.\r\n", 'no-distro'],
    ["Windows Subsystem for Linux is not installed. You can install by running 'wsl.exe --install'.\r\n", 'no-client'],
    ['Some other failure\r\n', 'unknown'],
  ] as const)('wsl.exe：%j，UTF-8 和 UTF-16 都认得', (text, kind) => {
    for (const buf of [Buffer.from(text, 'utf8'), Buffer.from(text, 'utf16le'), Buffer.from(`\uFEFF${text}`, 'utf16le')]) {
      const r = classifyConnectError('wsl', decodeClientOutput(buf), 1);
      expect(r.kind).toBe(kind);
      expect(r.detail).toBe(text.replace(/\r\n/g, '\n').trim());
    }
  });

  it('没有任何输出时也有说明', () => {
    expect(classifyConnectError('ssh', '', 1)).toEqual({ kind: 'unknown', detail: '远程的 shell 没有启动（退出码 1）' });
  });

  it('本机没有客户端程序', () => {
    const enoent = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' });
    expect(spawnFailure('ssh', enoent)).toEqual({ kind: 'no-client', detail: '本机没有找到 ssh' });
    expect(spawnFailure('wsl', enoent).detail).toContain('wsl.exe');
    expect(spawnFailure('ssh', new Error('EPERM')).kind).toBe('unknown');
  });
});
