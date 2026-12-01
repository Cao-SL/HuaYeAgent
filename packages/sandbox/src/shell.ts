import { existsSync } from 'node:fs';
import path from 'node:path';

export type ShellKind = 'bash' | 'powershell' | 'sh';

export interface ShellInfo {
  kind: ShellKind;
  path: string;
}

export interface DetectShellOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
}

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** WSL 的 bash.exe 启动器会进入 Linux 子系统，路径与环境都不同，必须排除 */
function isWslLauncher(p: string): boolean {
  return /\\(system32|sysnative|syswow64)\\bash\.exe$/i.test(p) || /\\WindowsApps\\/i.test(p);
}

/**
 * 选择执行命令用的 shell：
 *  - Windows：优先 Git Bash（与 macOS/Linux 命令语法一致，模型最熟悉），否则 PowerShell
 *  - POSIX：/bin/bash，否则 /bin/sh
 */
export function detectShell(opts: DetectShellOptions = {}): ShellInfo {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;

  if (platform === 'win32') {
    const w = path.win32;
    const candidates: string[] = [];
    for (const base of [getEnv(env, 'ProgramFiles'), getEnv(env, 'ProgramW6432'), 'C:\\Program Files', getEnv(env, 'ProgramFiles(x86)')]) {
      if (base) candidates.push(w.join(base, 'Git', 'bin', 'bash.exe'));
    }
    const localAppData = getEnv(env, 'LOCALAPPDATA');
    if (localAppData) candidates.push(w.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'));
    const pathDirs = (getEnv(env, 'PATH') ?? '').split(';').filter(Boolean);
    for (const dir of pathDirs) {
      // PATH 里常只有 Git\cmd；同级的 bin\bash.exe 是会设置好 PATH 的包装器
      if (/\\git\\cmd\\?$/i.test(dir)) candidates.push(w.join(dir, '..', 'bin', 'bash.exe'));
      candidates.push(w.join(dir, 'bash.exe'));
    }
    for (const c of candidates) {
      if (!isWslLauncher(c) && exists(c)) return { kind: 'bash', path: w.normalize(c) };
    }
    const systemRoot = getEnv(env, 'SystemRoot') ?? 'C:\\Windows';
    const ps = w.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { kind: 'powershell', path: exists(ps) ? ps : 'powershell.exe' };
  }

  if (exists('/bin/bash')) return { kind: 'bash', path: '/bin/bash' };
  return { kind: 'sh', path: '/bin/sh' };
}

/** PowerShell 5.1 管道输出默认用系统代码页（中文系统是 GBK），强制 UTF-8 才能正确解码 */
const PS_PRELUDE =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";

export function shellArgs(shell: ShellInfo, command: string): string[] {
  if (shell.kind === 'powershell') {
    return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_PRELUDE + command];
  }
  return ['-c', command];
}
