import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { detectShell } from '../shell';
import { resolveProgram } from '../win-program';
import type { RemoteTransport } from './transport';

/**
 * 测试辅助：把本机的 sh 当远程用。开发机上没有 WSL 也没有 SSH 服务端，
 * 协议、远程脚本、文件接口、执行器都靠它实际跑通；ssh / wsl.exe 那一层它代替不了。
 */

function candidates(name: string): string[] {
  if (process.platform !== 'win32') return [name];
  const found: string[] = [];
  try {
    found.push(resolveProgram(name));
  } catch {
    // PATH 里没有，再看 Git 的安装目录
  }
  const bash = detectShell();
  if (bash.kind === 'bash') found.push(path.join(path.dirname(bash.path), `${name}.exe`));
  return found.filter((p) => existsSync(p));
}

/** 找一个能用的 POSIX shell，没有时返回 null，用例应当跳过 */
export function findLocalShell(name = 'sh'): string | null {
  return candidates(name).find((p) => spawnSync(p, ['-c', 'command -v base64 && command -v mktemp'], { stdio: 'ignore', windowsHide: true }).status === 0) ?? null;
}

export function localShellTransport(shell: string, env: Record<string, string> = {}): RemoteTransport {
  return {
    kind: 'local',
    label: '本机 sh',
    spawnShell: () =>
      spawn(shell, [], {
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      }),
  };
}

/** 在「远程」执行一段准备或检查用的脚本，返回标准输出。脚本走标准输入，避开 Windows 的命令行转义 */
export function runLocalScript(shell: string, script: string): string {
  const r = spawnSync(shell, [], { input: script, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`脚本执行失败（${r.status}）：${r.stderr}`);
  return r.stdout;
}
