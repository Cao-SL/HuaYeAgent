import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectDocker } from './docker-executor';
import { killProcessTree, type SpawnFn } from './process-runner';
import { detectShell } from './shell';
import { absolutePathDirs, resolveProgram, system32 } from './win-program';

const nodeSpawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), spawn: nodeSpawn }));

/** 相对的写法都会落到某个当前目录 */
const RELATIVE = ';.;bin;..\\bin;\\bin;C:bin;.\\Git\\cmd';

afterEach(() => {
  vi.unstubAllEnvs();
  nodeSpawn.mockReset();
});

describe('Windows 上只用绝对路径启动程序', () => {
  it('PATH 只留绝对目录，去掉引号', () => {
    expect(absolutePathDirs({ Path: `${RELATIVE};"C:\\My Tools";D:/x;\\\\srv\\bin` })).toEqual(['C:\\My Tools', 'D:/x', '\\\\srv\\bin']);
    expect(absolutePathDirs({})).toEqual([]);
  });

  it('系统程序取自 SystemRoot；没有或是相对路径时用默认位置', () => {
    expect(system32('taskkill.exe', { SYSTEMROOT: 'D:\\Win' })).toBe('D:\\Win\\System32\\taskkill.exe');
    expect(system32('taskkill.exe', {})).toBe('C:\\Windows\\System32\\taskkill.exe');
    expect(system32('taskkill.exe', { SystemRoot: '.' })).toBe('C:\\Windows\\System32\\taskkill.exe');
  });

  it('程序名换成 PATH 里的绝对路径，找不到时报 ENOENT', () => {
    const asked: string[] = [];
    const exists = (p: string) => {
      asked.push(p);
      return p === 'C:\\Docker\\docker.exe' || !/^[A-Z]:\\/.test(p);
    };
    expect(resolveProgram('docker', { platform: 'win32', env: { PATH: `${RELATIVE};C:\\Docker` }, exists })).toBe('C:\\Docker\\docker.exe');
    expect(asked).toEqual(['C:\\Docker\\docker.exe']);
    expect(() => resolveProgram('docker', { platform: 'win32', env: { PATH: RELATIVE }, exists })).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('已经带目录的、其他系统上的原样返回', () => {
    expect(resolveProgram('D:\\x\\docker.exe', { platform: 'win32', env: {} })).toBe('D:\\x\\docker.exe');
    expect(resolveProgram('docker', { platform: 'linux', env: {} })).toBe('docker');
  });

  it('PATH 里的相对条目不会让项目里的 bash.exe 成为执行命令的 shell', () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const exists = (p: string) => p === ps || !/^[A-Z]:\\/.test(p);
    expect(detectShell({ platform: 'win32', env: { PATH: RELATIVE, SystemRoot: 'C:\\Windows' }, exists })).toEqual({ kind: 'powershell', path: ps });
  });

  it('系统目录里没有 PowerShell 时从 PATH 找，都没有也不退回程序名', () => {
    const env = { PATH: `${RELATIVE};D:\\ps`, SystemRoot: 'C:\\Windows' };
    expect(detectShell({ platform: 'win32', env, exists: (p) => p.endsWith('powershell.exe') && !p.startsWith('C:\\Windows') }).path).toBe('D:\\ps\\powershell.exe');
    expect(detectShell({ platform: 'win32', env, exists: () => false }).path).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });
});

describe.runIf(process.platform === 'win32')('实际启动时用的程序（不真的启动）', () => {
  it('结束进程树用系统目录里的 taskkill', () => {
    vi.stubEnv('SystemRoot', 'D:\\Win');
    const spawn = vi.fn<SpawnFn>(() => new EventEmitter() as unknown as ChildProcess);
    killProcessTree({ pid: 1, kill: () => true } as unknown as ChildProcess, spawn);
    expect(spawn.mock.calls[0]?.[0]).toBe('D:\\Win\\System32\\taskkill.exe');
  });

  it('taskkill 报失败而进程还活着：再试一次，仍失败就结束直接子进程', () => {
    const killers: EventEmitter[] = [];
    const spawn = vi.fn<SpawnFn>(() => {
      const k = new EventEmitter();
      killers.push(k);
      return k as unknown as ChildProcess;
    });
    const kill = vi.fn(() => true);
    killProcessTree({ pid: 1, exitCode: null, signalCode: null, kill } as unknown as ChildProcess, spawn);
    killers[0]?.emit('exit', 1);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(kill).not.toHaveBeenCalled();
    killers[1]?.emit('exit', 1);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('taskkill 成功，或失败时进程已经退出：不重试', () => {
    for (const [code, exitCode] of [
      [0, null],
      [128, 1],
    ] as const) {
      const killer = new EventEmitter();
      const spawn = vi.fn<SpawnFn>(() => killer as unknown as ChildProcess);
      const kill = vi.fn(() => true);
      killProcessTree({ pid: 1, exitCode, signalCode: null, kill } as unknown as ChildProcess, spawn);
      killer.emit('exit', code);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(kill).not.toHaveBeenCalled();
    }
  });

  it('PATH 里没有 docker 时不启动任何程序，当作不可用', async () => {
    vi.stubEnv('PATH', '.');
    expect(await detectDocker()).toEqual({ available: false });
    expect(nodeSpawn).not.toHaveBeenCalled();
  });
});
