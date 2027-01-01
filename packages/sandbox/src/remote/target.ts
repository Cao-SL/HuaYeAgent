import { isValidPort, isValidSshHost, isValidWslDistro } from '@huaye/shared';

export type RemoteTarget = { kind: 'wsl'; distro: string } | { kind: 'ssh'; host: string; port?: number };

export interface RemoteCommandLine {
  program: 'ssh' | 'wsl';
  args: string[];
  /** 追加到本机环境变量上、只给 ssh / wsl.exe 自己用的变量 */
  env: Record<string, string>;
}

/**
 * 名字要成为启动参数，不合规的直接抛错，不去启动进程。
 * 主机名不支持直接写 IPv6 地址（不允许冒号），需要时在 ~/.ssh/config 里起一个别名。
 */
export function assertRemoteTarget(target: RemoteTarget): void {
  if (target.kind === 'wsl') {
    if (!isValidWslDistro(target.distro)) throw new Error(`WSL 发行版名称不合规：${target.distro}`);
    return;
  }
  if (!isValidSshHost(target.host)) throw new Error(`SSH 主机名不合规：${target.host}`);
  if (target.port !== undefined && !isValidPort(target.port)) throw new Error(`SSH 端口不合规：${target.port}`);
}

/**
 * 在目标上启动 sh 的命令行。参数里除了名字和端口都是固定的词：
 * 脚本、路径、内容全部走标准输入，就不用管本机、wsl.exe、远程登录 shell 各自的引号规则。
 */
export function remoteCommandLine(target: RemoteTarget): RemoteCommandLine {
  assertRemoteTarget(target);
  if (target.kind === 'wsl') {
    // 不设 WSL_UTF8 时 wsl.exe 自己的报错是 UTF-16
    return { program: 'wsl', args: ['-d', target.distro, '-e', 'sh'], env: { WSL_UTF8: '1' } };
  }
  return {
    program: 'ssh',
    args: [
      '-T',
      // 需要输密码或确认指纹时直接失败：这里没有终端，问了也没人能答
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      ...(target.port === undefined ? [] : ['-p', String(target.port)]),
      '--',
      target.host,
      'sh',
    ],
    env: {},
  };
}

/**
 * 给终端用的命令行：在本机的伪终端里启动，连上后是对方的登录 shell。
 * 和上面那条不同，这里不加 BatchMode——有终端，需要输密码、确认指纹时由用户自己对 ssh 输入。
 * 项目目录同样不进参数：连上后由终端送一行 cd。
 */
export function interactiveCommandLine(target: RemoteTarget): RemoteCommandLine {
  assertRemoteTarget(target);
  if (target.kind === 'wsl') return { program: 'wsl', args: ['-d', target.distro], env: {} };
  return {
    program: 'ssh',
    args: [
      // 强制分配终端：标准输入是伪终端时 ssh 自己也会分配，写明了不依赖它的判断
      '-tt',
      '-o',
      'ServerAliveInterval=30',
      ...(target.port === undefined ? [] : ['-p', String(target.port)]),
      '--',
      target.host,
    ],
    env: {},
  };
}
