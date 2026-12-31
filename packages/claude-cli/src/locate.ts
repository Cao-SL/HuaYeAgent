import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { sanitizeEnv } from '@huaye/sandbox';
import { installMethodOf, type CliInstallMethod } from './install-method';

/** hook 的 onFailure: "block" 从这个版本开始支持；更低的版本在闸门失联时会放行工具 */
export const MIN_CLI_VERSION = '2.1.295';

export interface CliCommand {
  path: string;
  /** 放在所有参数之前，用于「解释器 + 脚本」形式的启动（测试用假 CLI） */
  prefixArgs?: string[];
}

interface FoundCli {
  /** 启动时用它，不要换成 realPath：官方安装的链接指向带版本号的文件，用真实路径会在更新后仍启动旧版本 */
  command: CliCommand;
  version: string;
  /** 解析符号链接后的位置，用于显示和判断安装方式 */
  realPath?: string;
  installMethod?: CliInstallMethod;
}

export type CliDetection =
  | ({ ok: true } & FoundCli)
  | { ok: false; reason: 'not_found' }
  | ({ ok: false; reason: 'too_old' } & FoundCli)
  | { ok: false; reason: 'unusable'; detail: string };

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** 在 PATH 中查找 claude 的可执行文件。 */
export function findClaudeCli(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
): CliCommand | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const pathVar = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const raw of pathVar.split(p.delimiter).filter(Boolean)) {
    if (platform !== 'win32') {
      const file = p.join(raw, 'claude');
      if (exists(file)) return { path: file };
      continue;
    }
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    // CLI 以项目目录为工作目录启动，相对的条目（包括「\x」「C:x」）会让项目里的 claude.exe 被执行
    if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(dir)) continue;
    const exe = p.join(dir, 'claude.exe');
    if (exists(exe)) return { path: exe };
    // npm 全局安装只在 PATH 里放 .cmd 包装。直接用它指向的 exe：经 cmd.exe 启动需要转义，且多一层进程
    if (exists(p.join(dir, 'claude.cmd'))) {
      const real = p.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (exists(real)) return { path: real };
    }
  }
  return null;
}

function readVersion(cmd: CliCommand, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd.path,
      [...(cmd.prefixArgs ?? []), '--version'],
      { env: sanitizeEnv(env, { fixed: {} }), timeout: 15_000, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

const realPathOf = (p: string): Promise<string> => realpath(p).catch(() => p);

/** 查找 CLI 并检查版本；任何失败都以结果返回，不抛异常。 */
export async function detectClaudeCli(env: NodeJS.ProcessEnv = process.env, command = findClaudeCli(env)): Promise<CliDetection> {
  if (!command) return { ok: false, reason: 'not_found' };
  try {
    const out = await readVersion(command, env);
    const version = /\d+\.\d+\.\d+/.exec(out)?.[0];
    if (!version) return { ok: false, reason: 'unusable', detail: `无法识别版本：${out.trim().slice(0, 200)}` };
    const realPath = await realPathOf(command.path);
    // 主目录本身也可能是链接，要和 realPath 用同一种写法才比得上
    const installMethod = installMethodOf(realPath, process.platform, await realPathOf(homedir()));
    const found: FoundCli = { command, version, realPath, installMethod };
    return compareVersions(version, MIN_CLI_VERSION) < 0 ? { ok: false, reason: 'too_old', ...found } : { ok: true, ...found };
  } catch (e) {
    return { ok: false, reason: 'unusable', detail: e instanceof Error ? e.message : String(e) };
  }
}
