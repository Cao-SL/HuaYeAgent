import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import type { SpawnFn } from '../process-runner';
import { resolveProgram, system32 } from '../win-program';
import { interactiveCommandLine, remoteCommandLine, type RemoteTarget } from './target';

/** 怎样得到一个在目标上运行的 sh：标准输入输出都接成管道，脚本从标准输入送进去 */
export interface RemoteTransport {
  readonly kind: 'ssh' | 'wsl' | 'local';
  /** 报错时给人看的名字 */
  readonly label: string;
  /** 找不到本机的客户端程序时可能直接抛错，也可能由子进程的 error 事件报出来 */
  spawnShell(): ChildProcess;
}

export interface CreateTransportOptions {
  /** 测试注入 */
  spawn?: SpawnFn;
  platform?: NodeJS.Platform;
}

/** 只给名字时 Windows 会先在当前目录里找，所以先换成绝对路径（见 win-program.ts） */
function locate(program: 'ssh' | 'wsl', platform: NodeJS.Platform): string {
  if (platform !== 'win32') return program === 'wsl' ? 'wsl.exe' : 'ssh';
  if (program === 'wsl') return system32('wsl.exe');
  try {
    return resolveProgram('ssh', { platform });
  } catch (e) {
    // 系统自带的 OpenSSH 在单独的目录里，有的机器没把它放进 PATH
    const bundled = system32('OpenSSH\\ssh.exe');
    if (existsSync(bundled)) return bundled;
    throw e;
  }
}

export function createTransport(target: RemoteTarget, opts: CreateTransportOptions = {}): RemoteTransport {
  const line = remoteCommandLine(target);
  const platform = opts.platform ?? process.platform;
  const spawn = opts.spawn ?? nodeSpawn;
  return {
    kind: target.kind,
    label: target.kind === 'wsl' ? `WSL ${target.distro}` : target.host,
    spawnShell: () =>
      spawn(locate(line.program, platform), line.args, {
        // 本机的环境变量只给 ssh / wsl.exe 用（ssh-agent 的地址、主目录等），不会进到远程
        env: { ...process.env, ...line.env },
        // 不用应用的当前目录：它可能被删掉或占住，和远程也没有关系
        cwd: os.homedir(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        // POSIX 下自成进程组，结束时才能连同 ProxyCommand 之类的子进程一起结束
        detached: platform !== 'win32',
      }),
  };
}

/** 终端要启动的程序：本机的 ssh / wsl.exe 的绝对路径和参数（见 interactiveCommandLine） */
export function interactiveProgram(target: RemoteTarget, platform: NodeJS.Platform = process.platform): { file: string; args: string[]; env: Record<string, string> } {
  const line = interactiveCommandLine(target);
  return { file: locate(line.program, platform), args: line.args, env: line.env };
}
